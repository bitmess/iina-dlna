#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$ROOT/scripts/swift-env.sh"
# Embed the manifest version so the UI always identifies its actual package.
PLUGIN_VERSION="$(/usr/bin/plutil -extract version raw -o - "$ROOT/plugin/Info.json")"
if [[ ! "$PLUGIN_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$ ]]; then
  printf 'Invalid plugin version in Info.json.\n' >&2
  exit 1
fi
printf '// Generated from plugin/Info.json by scripts/build.sh.\nwindow.DLNAPluginVersion = "%s";\n' "$PLUGIN_VERSION" > "$ROOT/plugin/ui/version.js"
DEST="$ROOT/dist/DLNA.iinaplugin"
mkdir -p "$DEST/bin"
for ARCH in arm64 x86_64; do
  swift build "${SWIFT_OPTIONS[@]}" --package-path "$ROOT/helper" \
    --scratch-path "$ROOT/.build/$ARCH" --configuration release --arch "$ARCH" -debug-info-format none
  BIN_PATH="$(swift build "${SWIFT_OPTIONS[@]}" --package-path "$ROOT/helper" \
    --scratch-path "$ROOT/.build/$ARCH" --configuration release --arch "$ARCH" -debug-info-format none --show-bin-path)"
  cp "$BIN_PATH/dlna-helper" "$ROOT/.build/dlna-helper-$ARCH"
done
cp -R "$ROOT/plugin/." "$DEST/"
lipo -create "$ROOT/.build/dlna-helper-arm64" "$ROOT/.build/dlna-helper-x86_64" -output "$DEST/bin/dlna-helper"
chmod 755 "$DEST/bin/dlna-helper"
codesign --force --sign - --identifier io.github.iina.dlna.helper "$DEST/bin/dlna-helper"
printf 'Built: %s\n' "$DEST"
lipo -archs "$DEST/bin/dlna-helper"
