#!/bin/bash
# Puts the app that `npm run package` made into an Applications folder on this
# Mac, and keeps the one before it so it can be put back. Unsigned: for this Mac only.
#
#   tools/install-local.sh              install out/Royal-darwin-<arch>/Royal.app, then open it
#   tools/install-local.sh --rollback   put the app before it back, then open it
#
#   --dry-run  say what it would do and change nothing
#   --no-open  do not open the app at the end
#   --force    go on while a board is still working or a command runs in a
#              terminal tab (quitting cuts the board off; Royal asks about the command)
#
#   ROYAL_APPS_DIR   where the app goes (default ~/Applications)
#   ROYAL_USER_DATA  the data folder to back up first (default ~/Library/Application Support/Royal);
#                    the app opened at the end uses it too
#
# Before the app is changed, the data is backed up and the copy checked: whole,
# the same layout version, and as many rows in each table as the data. If it is
# not, nothing is changed, and the app this script quit opens again. Once the
# new app is in, older backups go: the newest two and the last of each of the
# past seven days stay, and so does one that holds a board or record lines the
# data no longer has (it is named).
set -euo pipefail

cd "$(dirname "$0")/.."
apps="${ROYAL_APPS_DIR:-$HOME/Applications}"
data="${ROYAL_USER_DATA:-$HOME/Library/Application Support/Royal}"
arch="$(uname -m)"
[ "$arch" = x86_64 ] && arch=x64
new="out/Royal-darwin-$arch/Royal.app"
mode=install
dry=
open_after=1
force=
for a in "$@"; do
  case "$a" in
    --rollback) mode=rollback ;;
    --dry-run) dry=1 ;;
    --no-open) open_after= ;;
    --force) force=1 ;;
    *) echo "install-local: unknown option $a" >&2; exit 2 ;;
  esac
done

say() { echo "install-local: $*"; }
run() { if [ -n "$dry" ]; then say "would run: $*"; else "$@"; fi; }

# Opened as the Dock opens it. \`open\` hands its own environment to the app
# ("Opened applications inherit environment variables just as if you had
# launched the application directly through its full path", man open), and this
# script may run inside an editor or an agent session: a fresh login's values only.
open_clean() {
  env -i HOME="$HOME" USER="${USER:-$(id -un)}" LOGNAME="${LOGNAME:-${USER:-$(id -un)}}" SHELL="${SHELL:-/bin/zsh}" \
    TMPDIR="${TMPDIR:-/tmp}" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
    ${SSH_AUTH_SOCK:+"SSH_AUTH_SOCK=$SSH_AUTH_SOCK"} ${__CF_USER_TEXT_ENCODING:+"__CF_USER_TEXT_ENCODING=$__CF_USER_TEXT_ENCODING"} \
    ${ROYAL_USER_DATA:+"ROYAL_USER_DATA=$ROYAL_USER_DATA"} /usr/bin/open "$@"
}

# The backup is checked before the app is touched: the copy is whole
# (integrity_check), has the same layout version (user_version) and as many rows
# in each table as the data it was made from, which stays still once the app has
# quit. The copy is read as a file that does not change (immutable): a backup
# keeps the data's WAL mode, and a read-only open would need -wal and -shm files
# beside it, which it does not have.
sqlite_uri() {
  local p="$1"
  p=${p//%/%25}; p=${p// /%20}; p=${p//\?/%3f}; p=${p//#/%23}
  printf 'file:%s?immutable=1' "$p"
}
ROWS_SQL="SELECT group_concat('SELECT ' || quote(name || ':') || ' || count(*) FROM \"' || replace(name, '\"', '\"\"') || '\"', ' UNION ALL ') FROM sqlite_master WHERE type = 'table'"
# What a database holds: its layout version, then "table:rows" for each table, sorted.
holds() {
  local sql
  sql=$(sqlite3 "$@" "$ROWS_SQL") || return 1
  sqlite3 "$@" "PRAGMA user_version;" || return 1
  if [ -n "$sql" ]; then sqlite3 "$@" "$sql" | LC_ALL=C sort; fi
}
check_backup() {
  local copy="$1" whole had has
  whole=$(sqlite3 "$(sqlite_uri "$copy")" "PRAGMA integrity_check;" 2>&1 | head -3 || true)
  if [ "$whole" != ok ]; then say "the backup is not whole: $whole"; return 1; fi
  had=$(holds -readonly "$data/royal.db" 2>&1) || { say "the data could not be read to compare: $had"; return 1; }
  has=$(holds "$(sqlite_uri "$copy")" 2>&1) || { say "the backup could not be read to compare: $has"; return 1; }
  if [ "$had" != "$has" ]; then
    say "the backup does not hold what the data holds (< data, > backup):"
    diff <(echo "$had") <(echo "$has") | grep '^[<>]' | head -6 | sed 's/^/  /' || true
    return 1
  fi
  say "the backup is whole: layout version $(echo "$has" | head -1), $(($(echo "$has" | wc -l) - 1)) tables with as many rows as the data"
}

# Older backups go once a new one has passed its check, the way tools that keep
# such copies clean up as they make new ones (Homebrew: "brew install, brew
# upgrade and brew reinstall will cleanup all formulae when this number of days
# has passed", docs.brew.sh/Manpage). Kept: the newest two (the roll back's hint
# takes the newest), and the last of each of the past seven days, so a board
# deleted by mistake can still be found in one: many near, fewer far, as Time
# Machine keeps its backups (support.apple.com/en-us/104984). A copy that holds
# a board the data no longer has, or more record lines for a board than the
# data, stays and is named: the person decides. Only royal-<time>.db copies are
# looked at; a failed-* copy and any other file stay.
KEEP_NEWEST=2
KEEP_DAYS=7
# The name of the copy made as the app of now was put in: the one a roll back is
# about. The app copies its data once a day too (src/core/backups.ts, which
# keeps this one), so the newest copy may be the newer app's own.
before="$data/backup-before-install"
BOARDS_SQL="SELECT 'b ' || id FROM boards UNION ALL SELECT 'l ' || board_id || ' ' || count(*) FROM board_log GROUP BY board_id"
# What a copy holds that the data does not, in words (nothing printed: nothing more).
holds_more() {
  local ours theirs
  ours=$(sqlite3 -readonly "$data/royal.db" "$BOARDS_SQL" 2>/dev/null) || { echo "the data could not be read to compare"; return 0; }
  theirs=$(sqlite3 "$(sqlite_uri "$1")" "$BOARDS_SQL" 2>/dev/null) || { echo "it could not be compared with the data"; return 0; }
  awk 'NR == FNR { if ($1 == "b") b[$2] = 1; else l[$2] = $3; next }
    $1 == "b" && !($2 in b) { gone = gone " " $2 }
    $1 == "l" && $3 > ($2 in l ? l[$2] : 0) { more = more " " $2 " (" $3 " > " ($2 in l ? l[$2] : 0) ")" }
    END { if (gone != "") printf "board%s gone from the data", gone; if (gone != "" && more != "") printf "; "; if (more != "") printf "more record lines for board%s", more }' \
    <(echo "$ours") <(echo "$theirs")
}
prune_backups() {
  local newest="$1" cutoff f d n=0 seen=" " why kept=0 gone=0
  cutoff=$(date -v-"$((KEEP_DAYS - 1))"d +%Y%m%d)
  # Newest first by name, the time each was made. A dry run makes no new copy: it counts by its name.
  for f in $({ ls "$data/backups" 2>/dev/null || true; if [ -n "$dry" ]; then basename "$newest"; fi; } | grep -E '^royal-[0-9]{8}-[0-9]{6}[.]db$' | LC_ALL=C sort -ru || true); do
    n=$((n + 1))
    d=${f:6:8}
    if [ "$n" -le "$KEEP_NEWEST" ] || [ "$f" = "$(cat "$before" 2>/dev/null || true)" ]; then seen="$seen$d "; kept=$((kept + 1)); continue; fi
    case "$seen" in
      *" $d "*) ;;
      *) if [[ ! "$d" < "$cutoff" ]]; then seen="$seen$d "; kept=$((kept + 1)); continue; fi ;;
    esac
    why=$(holds_more "$data/backups/$f")
    if [ -n "$why" ]; then say "kept the older backup $f: $why"; kept=$((kept + 1)); continue; fi
    if [ -n "$dry" ]; then
      say "would remove the older backup $f"
    elif rm -f "$data/backups/$f"; then
      say "removed the older backup $f"
    else
      say "could not remove the older backup $f"; kept=$((kept + 1)); continue
    fi
    gone=$((gone + 1))
  done
  if [ -n "$dry" ]; then say "backups: would keep $kept, remove $gone"; else say "backups: kept $kept, removed $gone"; fi
}

# A board still working would be cut off when the app quits.
if [ -f "$data/royal.db" ] && [ -z "$force" ]; then
  going=$(sqlite3 -readonly "$data/royal.db" "SELECT count(*) FROM boards WHERE state = 'going'" 2>/dev/null || echo 0)
  if [ "${going:-0}" -gt 0 ]; then
    say "$going board(s) still working. Try again when they are done, or add --force."
    exit 1
  fi
fi

# A command running in a shell tab would stop with the app. A shell tab is a
# child of the app's core with a terminal of its own; a command runs in it when
# the terminal's foreground group is not the shell's own (what Royal asks about
# before it quits, src/core/loginshell.ts).
busy_shells() {
  local core s pg tp n=0
  core=$(pgrep -f "^$apps/Royal.app/Contents/MacOS/Royal .*/dist/core/main[.]js\$" | head -1 || true)
  if [ -n "$core" ]; then
    for s in $(pgrep -P "$core" || true); do
      read -r pg tp <<<"$(ps -o pgid=,tpgid= -p "$s" 2>/dev/null || true)"
      if [ -n "${tp:-}" ] && [ "$tp" -gt 0 ] && [ "$tp" != "${pg:-}" ]; then n=$((n + 1)); fi
    done
  fi
  echo "$n"
}
if [ -z "$force" ]; then
  busy=$(busy_shells)
  if [ "$busy" -gt 0 ]; then
    say "a command is still running in $busy terminal tab(s). Try again when it is done, or add --force (Royal then asks before it quits)."
    exit 1
  fi
fi

# The installed app ends on a quit signal (SIGTERM), and its core and agents end with it.
# (No AppleScript: macOS may ask first whether this terminal may control the app.)
main_pid() { pgrep -f "^$apps/Royal.app/Contents/MacOS/Royal\$" | head -1; }
running() { pgrep -f "$apps/Royal.app/Contents/MacOS/Royal" >/dev/null 2>&1; }
was_running=
if running; then
  was_running=1
  say "quitting the installed Royal"
  pid=$(main_pid || true)
  if [ -n "$pid" ]; then run kill -TERM "$pid"; fi
  if [ -z "$dry" ]; then
    for _ in $(seq 1 40); do running || break; sleep 0.5; done
    if running; then say "Royal did not quit. Quit it by hand and run this again."; exit 1; fi
  fi
fi

if [ "$mode" = install ]; then
  [ -d "$new" ] || { say "no $new: run npm run package first"; exit 1; }
  # The new app may change the data's layout when it first opens: keep a copy from before.
  if [ -f "$data/royal.db" ]; then
    backup="$data/backups/royal-$(date +%Y%m%d-%H%M%S).db"
    say "backing up the data to $backup"
    run mkdir -p "$data/backups"
    if [ -n "$dry" ]; then
      run sqlite3 -readonly "$data/royal.db" ".backup '$backup'"
      say "would check the backup (whole, the same layout version, as many rows in each table) and stop before changing the app if it is not"
    elif ! sqlite3 -readonly "$data/royal.db" ".backup '$backup'" || ! check_backup "$backup"; then
      # Aside under a name the roll back's hint does not take, with any file of its own beside it.
      failed="$data/backups/failed-$(basename "$backup")"
      for x in "$backup-wal" "$backup-shm" "$backup-journal"; do if [ -f "$x" ]; then mv "$x" "$failed${x#"$backup"}"; fi; done
      if [ -f "$backup" ]; then mv "$backup" "$failed"; say "the copy that failed is kept as $failed"; fi
      say "stopped before changing the app: $apps/Royal.app is as it was"
      if [ -n "$was_running" ] && [ -n "$open_after" ]; then say "opening it again"; open_clean "$apps/Royal.app"; fi
      exit 1
    fi
    if [ -z "$dry" ]; then basename "$backup" > "$before"; fi
  fi
  run mkdir -p "$apps"
  if [ -d "$apps/Royal.app" ]; then
    run rm -rf "$apps/Royal.prev.app"
    run mv "$apps/Royal.app" "$apps/Royal.prev.app"
  fi
  say "copying $new to $apps/Royal.app"
  run ditto "$new" "$apps/Royal.app"
  if [ -n "${backup:-}" ]; then prune_backups "$backup"; fi
else
  [ -d "$apps/Royal.prev.app" ] || { say "no $apps/Royal.prev.app to put back"; exit 1; }
  run rm -rf "$apps/Royal.undone.app"
  if [ -d "$apps/Royal.app" ]; then run mv "$apps/Royal.app" "$apps/Royal.undone.app"; fi
  run mv "$apps/Royal.prev.app" "$apps/Royal.app"
  last=$(cat "$before" 2>/dev/null || true)
  if [ -n "$last" ]; then last="$data/backups/$last"; else last=$(ls -t "$data/backups"/royal-*.db 2>/dev/null | head -1 || true); fi
  if [ -f "$last" ]; then
    say "the data stays as the newer app left it. To put back the copy from before it: quit Royal, copy $last over $data/royal.db, and remove royal.db-wal and royal.db-shm."
  fi
fi

if [ -n "$open_after" ]; then run open_clean "$apps/Royal.app"; fi
say "done"
