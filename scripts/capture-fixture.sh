#!/usr/bin/env bash
# 重新录制 CodeBuddy 的 stream-json 输出样本（fixture）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/daemon/fixtures/codebuddy"
mkdir -p "$OUT"

printf 'LITEBUDDY_FIXTURE_OK\n' > /tmp/lb-fixture.txt

codebuddy -p "只回复 OK" --output-format stream-json --verbose --tools "" --max-turns 1 \
  > "$OUT/read-only.jsonl"

codebuddy -p "读取 /tmp/lb-fixture.txt 并只回复其中内容" --output-format stream-json --verbose \
  --allowedTools Read --max-turns 3 > "$OUT/basic-tool.jsonl"

echo "fixtures refreshed in $OUT"
