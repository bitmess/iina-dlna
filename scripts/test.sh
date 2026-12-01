#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$ROOT/scripts/swift-env.sh"
cd "$ROOT"
node --test tests/*.test.js
python3 tests/privacy_audit_test.py
python3 scripts/build-icons.py --check
python3 scripts/privacy-audit.py
node --check plugin/global.js
node --check plugin/ui/app.js
swift test "${SWIFT_OPTIONS[@]}" --package-path "$ROOT/helper" --scratch-path "$ROOT/.build/tests"
BIN_PATH="$(swift build "${SWIFT_OPTIONS[@]}" --package-path "$ROOT/helper" --scratch-path "$ROOT/.build/tests" --show-bin-path)"
python3 tests/integration.py "$BIN_PATH/dlna-helper"
python3 tests/service_integration.py "$BIN_PATH/dlna-helper"
