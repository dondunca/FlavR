#!/usr/bin/env bash
#
# Render the iOS app icon and launch image from the SVG sources in design/.
#
# Two macOS-native steps, no image-processing dependency to install:
#   1. qlmanage renders the SVG through QuickLook at the size we ask for.
#   2. flatten-png.swift redraws the result into an opaque RGB bitmap, because
#      App Store Connect rejects an icon with an alpha channel and the renderer
#      always emits one.
#
# Run after editing design/icon.svg or design/splash.svg, then `npx cap sync ios`.

set -euo pipefail
cd "$(dirname "$0")/.."

ASSETS="ios/App/App/Assets.xcassets"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

render() {           # render <svg> <size> <out.png>
  local svg=$1 size=$2 out=$3
  rm -f "$WORK/$(basename "$svg").png"
  qlmanage -t -s "$size" -o "$WORK" "$svg" >/dev/null 2>&1
  local raw="$WORK/$(basename "$svg").png"
  [[ -f "$raw" ]] || { echo "error: QuickLook produced nothing for $svg" >&2; exit 1; }
  swift scripts/flatten-png.swift "$raw" "$out" "$size" >/dev/null
}

echo "app icon  → $ASSETS/AppIcon.appiconset/AppIcon-512@2x.png"
render design/icon.svg 1024 "$ASSETS/AppIcon.appiconset/AppIcon-512@2x.png"

echo "launch    → $ASSETS/Splash.imageset/ (3 scales, same 2732px source)"
render design/splash.svg 2732 "$WORK/splash.png"
for name in splash-2732x2732.png splash-2732x2732-1.png splash-2732x2732-2.png; do
  cp "$WORK/splash.png" "$ASSETS/Splash.imageset/$name"
done

echo
echo "done. Verify with: sips -g hasAlpha -g pixelWidth $ASSETS/AppIcon.appiconset/AppIcon-512@2x.png"
