#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$ROOT/helper/bin/litebuddy-helper"
[ -x "$BIN" ] || "$ROOT/helper/build.sh"

echo "== ping =="
printf '{"id":1,"method":"ping"}\n' | "$BIN"

echo "== --check =="
"$BIN" --check

echo "== listWindows (count) =="
count=$(printf '{"id":2,"method":"listWindows"}\n' | "$BIN" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const o=JSON.parse(s);console.log((o.result||[]).length)})')
echo "windows: $count"

echo "== screenshot =="
shot=$(printf '{"id":3,"method":"screenshot","params":{}}\n' | "$BIN")
echo "$shot"
path=$(printf '%s' "$shot" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const o=JSON.parse(s);console.log(o.ok?o.result.path:"")})')
if [ -n "$path" ] && [ -f "$path" ]; then echo "screenshot ok: $path"; else echo "screenshot not available (screen recording permission?)"; fi

echo "== uiTree (node count) =="
nodes=$(printf '{"id":4,"method":"uiTree","params":{"maxNodes":50}}\n' | "$BIN" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const o=JSON.parse(s);console.log(o.ok?(o.result.nodes||[]).length:"ERR "+o.error)})')
echo "nodes: $nodes"
