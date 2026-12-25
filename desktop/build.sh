#!/bin/bash
# Builds "Glyph OS.app", ad hoc signed for this Mac only. Never installs or launches it.
# usage: desktop/build.sh
#   GLYPH_INPUT  folder holding host/, contracts/, package.json and dist/web (default: repository root)
#   GLYPH_OUT    output folder (default: $GLYPH_INPUT/dist)
# Needs cargo on PATH, Apple command line tools and Node 26. CARGO_HOME, CARGO_TARGET_DIR and
# CARGO_NET_OFFLINE=true are honored.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
input=$(cd "${GLYPH_INPUT:-$here/..}" && pwd)
out=${GLYPH_OUT:-$input/dist}
node=${GLYPH_NODE:-/opt/homebrew/bin/node}
die() { echo "build: $*" >&2; exit 1; }

command -v cargo >/dev/null || die "cargo is not on PATH"
[ -x "$node" ] || die "Node 26 not found at $node (set GLYPH_NODE)"
"$node" -e 'process.exit(+process.versions.node.split(".")[0] >= 26 ? 0 : 1)' || die "Node 26 or later is required"
for need in host/main.ts contracts package.json dist/web/index.html; do
  [ -e "$input/$need" ] || die "missing $input/$need"
done
"$node" -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1])).type === "module" ? 0 : 1)' \
  "$input/package.json" || die 'package.json needs "type": "module"'

export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$here/target}
(cd "$here" && cargo build --release --locked --bin glyph-os)

mkdir -p "$out"
out=$(cd "$out" && pwd)
stage=$(mktemp -d "$out/.glyph-build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
app="$stage/Glyph OS.app"
resources="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS" "$resources/web" "$stage/icon.iconset"
cp "$here/Info.plist" "$app/Contents/Info.plist"
cp "$CARGO_TARGET_DIR/release/glyph-os" "$app/Contents/MacOS/glyph-os"
strip -x "$app/Contents/MacOS/glyph-os"
cp "$input/package.json" "$resources/package.json"
cp "$input/node_modules/marked/LICENSE" "$resources/marked-LICENSE"
mkdir -p "$resources/scripts"
cp "$input/scripts/paseo.mjs" "$resources/scripts/"
for dir in host contracts; do
  rsync -a --exclude='.*' --exclude=node_modules --exclude=data --exclude='*.test.ts' \
    --exclude='*.sqlite*' --exclude='*.log' "$input/$dir" "$resources/"
done
mcp='[name="@modelcontextprotocol/client"]'
(cd "$input" && npm query "$mcp, $mcp *, [name^=\"@napi-rs/canvas\"]") | "$node" -e '
  for (const { location } of JSON.parse(require("fs").readFileSync(0))) console.log(location)' > "$stage/modules"
[ -s "$stage/modules" ] || die "run npm ci first"
rsync -ar --files-from="$stage/modules" --exclude='*.map' --exclude='*.d.ts' --exclude='*.d.mts' --exclude='*.d.cts' "$input/" "$resources/"
(
  probe=$(mktemp -d)
  trap 'rm -rf "$probe"' EXIT
  cp -R "$resources/package.json" "$resources/node_modules" "$probe/"
  cd "$probe"
  "$node" --input-type=module -e '(await import("@napi-rs/canvas")).createCanvas(1,1); await import("@modelcontextprotocol/client"); await import("@modelcontextprotocol/client/stdio")'
)
rsync -a --exclude=.DS_Store --exclude='*.map' "$input/dist/web/" "$resources/web/"

for size in 16 32 128 256 512; do
  sips -z $size $size "$here/icons/icon.png" --out "$stage/icon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) "$here/icons/icon.png" --out "$stage/icon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$stage/icon.iconset" -o "$resources/icon.icns"

plutil -lint -s "$app/Contents/Info.plist"
xattr -cr "$app"
codesign --force --sign - "$app"
GLYPH_NODE="$node" "$node" "$here/smoke.mjs" "$app"
# Runs last: it also proves the host did not write into the signed bundle.
codesign --verify --strict --deep "$app"

rm -rf "$out/Glyph OS.app"
mv "$app" "$out/"
echo "build: $out/Glyph OS.app"
