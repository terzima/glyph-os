#!/bin/bash
# Builds "Glyph Remote.app", ad hoc signed. It needs no Node, host or web export. Never installs or launches it.
# usage: desktop/build-remote.sh
#   GLYPH_OUT    output folder (default: dist)
# Needs cargo on PATH and Apple command line tools. CARGO_HOME, CARGO_TARGET_DIR and CARGO_NET_OFFLINE=true are honored.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${GLYPH_OUT:-$here/../dist}
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$here/target}
(cd "$here" && cargo build --release --locked --bin glyph-remote)

mkdir -p "$out"
out=$(cd "$out" && pwd)
stage=$(mktemp -d "$out/.glyph-build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
app="$stage/Glyph Remote.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$stage/icon.iconset"
cp "$CARGO_TARGET_DIR/release/glyph-remote" "$app/Contents/MacOS/glyph-remote"
strip -x "$app/Contents/MacOS/glyph-remote"

plist="$app/Contents/Info.plist"
cp "$here/Info.plist" "$plist"
set_plist() { plutil -replace "$1" -string "$2" "$plist"; }
set_plist CFBundleDisplayName "Glyph Remote"
set_plist CFBundleName "Glyph Remote"
set_plist CFBundleExecutable glyph-remote
set_plist CFBundleIdentifier local.glyph.remote
set_plist NSMicrophoneUsageDescription "Glyph records only while you dictate. Your paired Mac turns the recording into text."
plutil -remove NSAppTransportSecurity "$plist"

for size in 16 32 128 256 512; do
  sips -z $size $size "$here/icons/icon.png" --out "$stage/icon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) "$here/icons/icon.png" --out "$stage/icon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$stage/icon.iconset" -o "$app/Contents/Resources/icon.icns"

plutil -lint -s "$plist"
xattr -cr "$app"
codesign --force --sign - "$app"
codesign --verify --strict --deep "$app"
rm -rf "$out/Glyph Remote.app"
mv "$app" "$out/"
echo "build: $out/Glyph Remote.app"
