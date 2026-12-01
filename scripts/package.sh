#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
bash "$ROOT/scripts/build.sh"
IINA_PLUGIN="${IINA_PLUGIN_CLI:-/Applications/IINA.app/Contents/MacOS/iina-plugin}"
if [ ! -x "$IINA_PLUGIN" ]; then
  printf 'IINA plugin CLI not found. Set IINA_PLUGIN_CLI to its executable path.\n' >&2
  exit 1
fi
cd "$ROOT/dist"
VERSION="$(/usr/bin/plutil -extract version raw -o - "$ROOT/plugin/Info.json")"
# IINA's CLI otherwise prompts and can exit successfully without repacking.
rm -f "$ROOT/dist/DLNA.iinaplugin-$VERSION.iinaplgz"
"$IINA_PLUGIN" pack DLNA.iinaplugin
mv "$ROOT/dist/DLNA.iinaplugin-$VERSION.iinaplgz" "$ROOT/dist/DLNA.iinaplgz"
