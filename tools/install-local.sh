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
if running; then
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
    run sqlite3 -readonly "$data/royal.db" ".backup '$backup'"
  fi
  run mkdir -p "$apps"
  if [ -d "$apps/Royal.app" ]; then
    run rm -rf "$apps/Royal.prev.app"
    run mv "$apps/Royal.app" "$apps/Royal.prev.app"
  fi
  say "copying $new to $apps/Royal.app"
  run ditto "$new" "$apps/Royal.app"
else
  [ -d "$apps/Royal.prev.app" ] || { say "no $apps/Royal.prev.app to put back"; exit 1; }
  run rm -rf "$apps/Royal.undone.app"
  if [ -d "$apps/Royal.app" ]; then run mv "$apps/Royal.app" "$apps/Royal.undone.app"; fi
  run mv "$apps/Royal.prev.app" "$apps/Royal.app"
  last=$(ls -t "$data/backups"/royal-*.db 2>/dev/null | head -1 || true)
  if [ -n "$last" ]; then
    say "the data stays as the newer app left it. To put back the copy from before it: quit Royal, copy $last over $data/royal.db, and remove royal.db-wal and royal.db-shm."
  fi
fi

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
if [ -n "$open_after" ]; then run open_clean "$apps/Royal.app"; fi
say "done"
