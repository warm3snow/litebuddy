#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "== [1/4] build helper =="
./helper/build.sh

echo "== [2/4] compile daemon & litebuddy-mcp =="
(
  cd daemon
  mkdir -p dist
  bun build --compile --outfile dist/litebuddy-daemon src/main.ts
  bun build --compile --outfile dist/litebuddy-mcp src/mcp-server.ts
)

HOST="$(cd app/src-tauri && rustc -vV | awk '/^host:/{print $2}')"
echo "== [3/4] stage sidecar binaries for $HOST =="
mkdir -p app/src-tauri/binaries app/src-tauri/resources/bin
# Put daemon / mcp under Resources: Bun 1.1 compiled binaries carry a stale signature
# that cannot be re-signed; in Contents/MacOS app codesign --deep validation fails, while
# under Resources they are sealed as plain resources.
cp daemon/dist/litebuddy-daemon app/src-tauri/resources/bin/litebuddy-daemon
cp daemon/dist/litebuddy-mcp app/src-tauri/resources/bin/litebuddy-mcp
chmod +x app/src-tauri/resources/bin/litebuddy-daemon app/src-tauri/resources/bin/litebuddy-mcp
# Cross-compile the Swift helper for both macOS architectures so one release can ship both DMGs
for pair in "x86_64:x86_64-apple-macosx13.0" "arm64:arm64-apple-macosx13.0"; do
  arch="${pair%%:*}"
  target="${pair#*:}"
  xcrun swiftc -O -target "$target" helper/Sources/*.swift -o "app/src-tauri/binaries/litebuddy-helper-$arch-apple-darwin" \
    -framework ApplicationServices -framework AppKit -framework CoreGraphics -framework ImageIO
done
rm -f "app/src-tauri/binaries/litebuddy-daemon-$HOST" "app/src-tauri/binaries/litebuddy-mcp-$HOST"
ls -lh app/src-tauri/binaries/ app/src-tauri/resources/bin/

echo "== [4/4] tauri build app =="
# Prefer /usr/bin: local /usr/local/bin/xattr may be a non-Apple build lacking -r, which breaks Tauri bundling
(cd app && PATH="/usr/bin:$PATH" bunx tauri build --bundles app)

APP="app/src-tauri/target/release/bundle/macos/litebuddy.app"
echo "== [5/5] sign with stable designated requirement + build dmg =="
# An ad-hoc signature's default designated requirement is the cdhash, which changes on every
# rebuild and breaks macOS TCC grants. Embed a stable bundle-id requirement so Accessibility
# and Screen Recording permissions survive rebuilds.
codesign --force --sign - --requirements '=designated => identifier "com.litebuddy.app"' "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

DMG="app/src-tauri/target/release/bundle/dmg/litebuddy_0.1.1_x64.dmg"
mkdir -p "$(dirname "$DMG")"
rm -f "$DMG"
STAGE="$(mktemp -d)"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "litebuddy" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
rm -rf "$STAGE"

echo
echo "Artifacts:"
ls -lh app/src-tauri/target/release/bundle/macos/ 2>/dev/null || true
ls -lh app/src-tauri/target/release/bundle/dmg/ 2>/dev/null || true
