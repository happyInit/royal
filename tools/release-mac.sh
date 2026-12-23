#!/bin/bash
# A release candidate of Royal for macOS, made from a commit in a clean clone:
# Royal.app in a zip and a dmg, their SHA-256 sums, and a note of what went in.
# Nothing is uploaded, and the app is not signed with a Developer ID nor
# notarized (only the ad-hoc signature Electron comes with).
#
#   tools/release-mac.sh [commit]      default HEAD; this Mac's chip (arm64)
#
#   ROYAL_RELEASE_OVERLAY="a b"        files of the work tree laid over the clone
#                                      first, to try packaging changes before they
#                                      are committed; NOTE.txt names them
#
# The bundle is checked before anything is made of it (tools/leak-scan.mjs --dir,
# with the private list when royal.scanList names one): no file may hold this
# computer's home folder or user name, and Royal's own files (dist, package.json,
# LICENSE) nothing at all. Words of the list found in Electron itself or in npm
# packages are their public text: counted by rule and place in scan-summary.txt,
# they do not stop the release. The findings themselves stay in scan.log.
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
commit=$(git -C "$repo" rev-parse --verify "${1:-HEAD}^{commit}")
short=${commit:0:7}
version=$(git -C "$repo" show "$commit:package.json" | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).version)')
arch=$(uname -m)
name="Royal-$version-$short-mac-$arch"
work="$repo/out/release-work/$name"
dest="$repo/out/release/$name"
list=$(git -C "$repo" config --get royal.scanList || true)

say() { printf '%s  %s\n' "$(date +%H:%M:%S)" "$*"; }

rm -rf "$work" "$dest"
mkdir -p "$work" "$dest"
say "clone $short into $work"
git clone --quiet --no-hardlinks "$repo" "$work/royal"
git -C "$work/royal" checkout --quiet --detach "$commit"
overlay=()
for f in ${ROYAL_RELEASE_OVERLAY:-}; do
  mkdir -p "$work/royal/$(dirname "$f")"
  cp -p "$repo/$f" "$work/royal/$f"
  overlay+=("$f")
done
[ -n "$list" ] && git -C "$work/royal" config royal.scanList "$list"

cd "$work/royal"
say "npm ci"
npm ci --no-audit --no-fund --loglevel=error
say "build and package (node-pty's prebuilt binary, no rebuild)"
npm run package --silent >/dev/null
app="$work/royal/out/Royal-darwin-$arch/Royal.app"
[ -d "$app" ] || { echo "release-mac: no Royal.app made" >&2; exit 1; }
# node-pty brings its prebuilt binaries for every system (Windows ones about 65 MB
# with their debug symbols); the app keeps this Mac's. Electron's own license and
# Chromium's notices are put beside the packaged app; they go inside it, so the zip
# and the dmg carry them. Both are done before any signing would be.
find "$app/Contents/Resources/app/node_modules/node-pty/prebuilds" -mindepth 1 -maxdepth 1 ! -name "darwin-$arch" -exec rm -rf {} +
rm -rf "$app/Contents/Resources/app/node_modules/node-pty/third_party/conpty"   # Windows' console host, 4 MB
cp "$work/royal/out/Royal-darwin-$arch/LICENSE" "$app/Contents/Resources/LICENSE.electron.txt"
cp "$work/royal/out/Royal-darwin-$arch/LICENSES.chromium.html" "$app/Contents/Resources/LICENSES.chromium.html"
# The bundle no longer matches the ad-hoc signature Electron came with (its name,
# icon and the files above changed), and a Mac that downloads it would call it
# damaged ("code has no resources but signature indicates they must be present").
# It is signed again ad hoc as a whole, so the person gets macOS's usual way to
# open an app it cannot verify. A Developer ID signature (osxSign) takes this place.
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"

say "check the bundle"
ROYAL_SCAN_ALL=1 node tools/leak-scan.mjs --dir "$app" 2>"$dest/scan.log" || true
node - "$dest/scan.log" "$dest/scan-summary.txt" <<'EOF'
// Reads the findings (never printing what matched) and decides.
const fs = require('fs');
const [log, out] = process.argv.slice(2);
const here = /^this computer's /;
const counts = new Map();
let stop = 0;
for (const line of fs.readFileSync(log, 'utf8').split('\n')) {
  const m = /^  (.+):(\d+)  (.+?)  "(.*)"$/.exec(line);
  if (!m) continue;
  const where = m[1].replace(/^path /, '');
  const rule = /^list line /.test(m[3]) ? 'private list' : m[3];
  const pkg = /\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(where);
  const own = where.startsWith('Contents/Resources/app/') && !pkg;
  const place = pkg ? `node_modules/${pkg[1]}` : own ? 'Royal (app)' : where.startsWith('Contents/Frameworks/') ? 'Electron' : where.split('/').slice(0, 3).join('/');
  if (here.test(rule) || own) stop++;
  const k = `${rule} | ${place}`;
  counts.set(k, (counts.get(k) ?? 0) + 1);
}
const files = (/leak-scan: (\d+) files/.exec(fs.readFileSync(log, 'utf8')) ?? [])[1] ?? '?';
const rows = [...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${String(n).padStart(6)}  ${k}`);
fs.writeFileSync(out, [`files scanned: ${files}`, `stopping findings (this computer's names anywhere, anything in Royal's own files): ${stop}`, 'findings by rule | place:', ...rows, ''].join('\n'));
process.stdout.write(fs.readFileSync(out, 'utf8'));
process.exit(stop ? 1 : 0);
EOF
[ -n "$list" ] || echo "release-mac: no royal.scanList; checked with the built-in rules and this computer's names only" >&2

say "zip and dmg"
ditto -c -k --sequesterRsrc --keepParent "$app" "$dest/$name.zip"
mkdir -p "$work/dmg"
ditto "$app" "$work/dmg/Royal.app"
ln -s /Applications "$work/dmg/Applications"
hdiutil create -quiet -volname "Royal $version" -srcfolder "$work/dmg" -ov -format UDZO "$dest/$name.dmg"
(cd "$dest" && shasum -a 256 "$name.zip" "$name.dmg" >SHA256SUMS)

sign=$(codesign -dv "$app" 2>&1 | grep -E '^Signature=' || echo 'Signature=none')
{
  echo "Royal $version for macOS ($arch), release candidate"
  echo "commit: $commit"
  [ ${#overlay[@]} -gt 0 ] && echo "uncommitted files laid over it: ${overlay[*]}"
  echo "made: $(date '+%Y-%m-%d %H:%M %z')"
  echo "electron: $(node -p 'require("electron/package.json").version')"
  echo "node-pty: $(node -p 'require("node-pty/package.json").version'), prebuilt binary for darwin-$arch only (no build folder: $([ -d "$app/Contents/Resources/app/node_modules/node-pty/build" ] && echo no || echo yes))"
  echo "licenses: Royal's in Contents/Resources/app/LICENSE, Electron's and Chromium's in Contents/Resources, each npm package's in its folder"
  echo "app size: $(du -sh "$app" | cut -f1)"
  echo "signature: ${sign#Signature=}, signed again after packaging, no Developer ID, not notarized"
  echo "files: $name.zip, $name.dmg (see SHA256SUMS)"
} >"$dest/NOTE.txt"

say "made $dest"
ls -l "$dest"
echo "the app checked: $app"
