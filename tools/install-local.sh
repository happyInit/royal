#!/bin/bash
# Puts the app that `npm run package` made into an Applications folder on this
# Mac, and keeps the one before it so it can be put back. Unsigned: for this Mac only.
#
#   tools/install-local.sh              install out/Royal-darwin-<arch>/Royal.app, then open it
#   tools/install-local.sh --rollback   put the app before it back, then open it
#
#   --dry-run  say what it would do and change nothing
#   --no-open  do not open the app at the end
#   --force    go on while a board is still working (quitting cuts it off)
#
#   ROYAL_APPS_DIR   where the app goes (default ~/Applications)
#   ROYAL_USER_DATA  the data folder to back up first (default ~/Library/Application Support/Royal)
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

if [ -n "$open_after" ]; then run open "$apps/Royal.app"; fi
say "done"
