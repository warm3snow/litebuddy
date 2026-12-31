#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

BUN_BIN="${BUN_BIN:-bun}"
BUN_VER="$("$BUN_BIN" --version)"
case "$BUN_VER" in
  1.[4-9]*|1.[1-9][0-9]*)
    echo "note: Bun $BUN_VER produces a much larger compiled daemon; releases pin Bun 1.3.3 (set BUN_BIN to override)"
    ;;
esac

echo "== [1/5] build helper =="
./helper/build.sh

echo "== [2/5] compile daemon (includes stdio MCP via --mcp) =="
(
  cd daemon
  mkdir -p dist
  "$BUN_BIN" build --compile --minify --outfile dist/litebuddy-daemon src/entry.ts
)

echo "== [3/5] stage sidecar binaries =="
mkdir -p app/src-tauri/binaries app/src-tauri/resources/bin
# Put the Bun-compiled daemon under Resources: Bun 1.1 compiled binaries carry a stale signature
# that cannot be re-signed; in Contents/MacOS app codesign --deep validation fails, while
# under Resources they are sealed as plain resources.
cp daemon/dist/litebuddy-daemon app/src-tauri/resources/bin/litebuddy-daemon
chmod +x app/src-tauri/resources/bin/litebuddy-daemon
# Cross-compile the Swift helper for both macOS architectures so one release can ship both DMGs
for pair in "x86_64-apple-macosx13.0:x86_64-apple-darwin" "arm64-apple-macosx13.0:aarch64-apple-darwin"; do
  target="${pair%%:*}"
  triple="${pair#*:}"
  xcrun swiftc -O -target "$target" helper/Sources/*.swift -o "app/src-tauri/binaries/litebuddy-helper-$triple" \
    -framework ApplicationServices -framework AppKit -framework CoreGraphics -framework ImageIO
done
ls -lh app/src-tauri/binaries/ app/src-tauri/resources/bin/

echo "== [4/5] tauri build app =="
# Prefer /usr/bin: local /usr/local/bin/xattr may be a non-Apple build lacking -r, which breaks Tauri bundling
(cd app && PATH="/usr/bin:$PATH" bunx tauri build --bundles app)

APP="app/src-tauri/target/release/bundle/macos/litebuddy.app"
echo "== [5/5] sign with stable designated requirement + build dmg =="
# An ad-hoc signature's default designated requirement is the cdhash, which changes on every
# rebuild and breaks macOS TCC grants. Embed a stable bundle-id requirement so Accessibility
# and Screen Recording permissions survive rebuilds.
codesign --force --sign - --requirements '=designated => identifier "com.litebuddy.app"' "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

DMG="app/src-tauri/target/release/bundle/dmg/litebuddy_0.1.10_x64.dmg"
mkdir -p "$(dirname "$DMG")"
rm -f "$DMG"
STAGE="$(mktemp -d)"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
ERR="$(mktemp)"
for attempt in 1 2 3; do
  if hdiutil create -volname "litebuddy" -fs HFS+ -srcfolder "$STAGE" -ov -format ULMO "$DMG" >"$ERR" 2>&1; then
    break
  fi
  cat "$ERR" >&2
  if [ "$attempt" -ge 3 ] || ! grep -q "Resource busy" "$ERR"; then
    rm -f "$ERR"
    exit 1
  fi
  # hdiutil create can transiently return "Resource busy" on macOS when XProtect
  # or Spotlight scans the freshly created images; clean up and retry with backoff.
  rm -f "$ERR" "$DMG"
  sleep "$((attempt + 1))"
  ERR="$(mktemp)"
done
rm -f "$ERR"
rm -rf "$STAGE"

echo
echo "Artifacts:"
ls -lh app/src-tauri/target/release/bundle/macos/ 2>/dev/null || true
ls -lh app/src-tauri/target/release/bundle/dmg/ 2>/dev/null || true
