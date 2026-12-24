#!/bin/bash
# Checks this Mac can make a release iPhone or iPad build, and generates the Xcode project.
# Never signs, builds, installs on a device or changes Xcode settings.
# usage: scripts/ios-release.sh [check|prepare]
#   check    (default) report every missing prerequisite. Changes nothing.
#   prepare  check, then generate the ignored ios/ folder. Downloads CocoaPods dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
mode=${1:-check}
case $mode in check|prepare) ;; *) echo "usage: scripts/ios-release.sh [check|prepare]" >&2; exit 2 ;; esac

missing=0
need() { # need "what" "how to fix it" command...
  local what=$1 fix=$2; shift 2
  if "$@" >/dev/null 2>&1; then echo "ok       $what"; else echo "missing  $what. $fix"; missing=1; fi
}
node26() { [ "$(node -p 'process.versions.node.split(".")[0]')" = 26 ]; }
xcode() { xcodebuild -version | awk 'NR == 1 { split($2, v, "."); exit !(v[1] > 16 || (v[1] == 16 && v[2] >= 1)) }'; }

need "macOS" "Run this on a Mac." test "$(uname -s)" = Darwin
need "Node 26" "Install Node 26 and put it on PATH." node26
need "npm packages" "Run: npm ci --ignore-scripts" npm ls --depth=0
need "Xcode 16.1 or later" "Install Xcode, open it once, then run: sudo xcode-select -s /Applications/Xcode.app" xcode
need "Xcode setup" "Run: sudo xcodebuild -runFirstLaunch" xcodebuild -checkFirstLaunchStatus
need "iOS SDK" "Add the iOS platform in Xcode Settings > Components." xcrun --sdk iphoneos --show-sdk-path
need "CocoaPods" "Install it with: brew install cocoapods" pod --version
[ "$missing" = 0 ] || exit 1
[ "$mode" = prepare ] || exit 0

export CI=1 EXPO_NO_TELEMETRY=1
# --no-clean keeps a signing team already chosen in ios/.
npx --no-install expo prebuild --platform ios --no-clean --no-install
(cd ios && pod install)
cat <<'NEXT'

Ready. The remaining steps sign and install the app, so run them yourself:
  1. Open the .xcworkspace in ios/, select the app target and choose your team under Signing & Capabilities.
  2. Connect and unlock the device, with Developer Mode on.
  3. npx --no-install expo run:ios --configuration Release --device
NEXT
