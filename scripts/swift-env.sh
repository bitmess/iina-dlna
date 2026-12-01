#!/bin/bash
# Source from the other scripts after ROOT is set. Keep compiler caches in the workspace.
export CLANG_MODULE_CACHE_PATH="$ROOT/.build/module-cache"
export SWIFTPM_MODULECACHE_OVERRIDE="$ROOT/.build/module-cache"
mkdir -p "$CLANG_MODULE_CACHE_PATH" "$ROOT/.build/swiftpm-cache" "$ROOT/.build/swiftpm-config" "$ROOT/.build/swiftpm-security"
SWIFT_OPTIONS=(--disable-sandbox --cache-path "$ROOT/.build/swiftpm-cache" --config-path "$ROOT/.build/swiftpm-config" --security-path "$ROOT/.build/swiftpm-security")
