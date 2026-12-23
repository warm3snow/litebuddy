#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p bin
swiftc -O Sources/*.swift -o bin/litebuddy-helper \
  -framework ApplicationServices -framework AppKit -framework CoreGraphics -framework ImageIO
echo "built helper/bin/litebuddy-helper"
