#!/usr/bin/env bash
# Re-record CodeBuddy stream-json output fixtures
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/daemon/fixtures/codebuddy"
mkdir -p "$OUT"

printf 'LITEBUDDY_FIXTURE_OK\n' > /tmp/lb-fixture.txt

codebuddy -p "Reply with OK only" --output-format stream-json --verbose --tools "" --max-turns 1 \
  > "$OUT/read-only.jsonl"

codebuddy -p "Read /tmp/lb-fixture.txt and reply with only its contents" --output-format stream-json --verbose \
  --allowedTools Read --max-turns 3 > "$OUT/basic-tool.jsonl"

echo "fixtures refreshed in $OUT"
