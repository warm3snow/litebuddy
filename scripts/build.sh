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
mkdir -p app/src-tauri/binaries
cp daemon/dist/litebuddy-daemon "app/src-tauri/binaries/litebuddy-daemon-$HOST"
cp daemon/dist/litebuddy-mcp "app/src-tauri/binaries/litebuddy-mcp-$HOST"
cp helper/bin/litebuddy-helper "app/src-tauri/binaries/litebuddy-helper-$HOST"
ls -lh app/src-tauri/binaries/

echo "== [4/4] tauri build =="
(cd app && bunx tauri build)

echo
echo "Artifacts:"
ls -lh app/src-tauri/target/release/bundle/macos/ 2>/dev/null || true
ls -lh app/src-tauri/target/release/bundle/dmg/ 2>/dev/null || true
