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
# daemon / mcp 放进 Resources：Bun 1.1 编译产物自带无法重签的残留签名，
# 放在 Contents/MacOS 会让 app 的 codesign --deep 校验失败；放在 Resources 只作为资源封存即可。
cp daemon/dist/litebuddy-daemon app/src-tauri/resources/bin/litebuddy-daemon
cp daemon/dist/litebuddy-mcp app/src-tauri/resources/bin/litebuddy-mcp
chmod +x app/src-tauri/resources/bin/litebuddy-daemon app/src-tauri/resources/bin/litebuddy-mcp
cp helper/bin/litebuddy-helper "app/src-tauri/binaries/litebuddy-helper-$HOST"
rm -f "app/src-tauri/binaries/litebuddy-daemon-$HOST" "app/src-tauri/binaries/litebuddy-mcp-$HOST"
ls -lh app/src-tauri/binaries/ app/src-tauri/resources/bin/

echo "== [4/4] tauri build app =="
# /usr/bin 优先：本机 /usr/local/bin/xattr 可能是非 Apple 版本，缺少 -r 参数会让 Tauri 打包失败
(cd app && PATH="/usr/bin:$PATH" bunx tauri build --bundles app)

APP="app/src-tauri/target/release/bundle/macos/litebuddy.app"
echo "== [5/5] sign with stable designated requirement + build dmg =="
# ad-hoc 签名的默认 designated requirement 是 cdhash，每次重新打包都会变，导致 macOS TCC 旧授权失配。
# 这里嵌入仅基于 bundle id 的稳定 requirement，使重新打包后辅助功能/屏幕录制授权可继续沿用。
codesign --force --sign - --requirements '=designated => identifier "com.litebuddy.app"' "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

DMG="app/src-tauri/target/release/bundle/dmg/litebuddy_0.1.0_x64.dmg"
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
