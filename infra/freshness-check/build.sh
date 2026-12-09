#!/usr/bin/env bash
# Assemble the Lambda code directory (handler + the canary + generate.js, so the AWS check
# can't drift from the GitHub canary). The nodejs22.x runtime already includes the AWS SDK v3.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/infra/freshness-check/.build"
rm -rf "$OUT"
mkdir -p "$OUT/scripts"
cp "$ROOT/infra/freshness-check/handler.js" "$OUT/handler.js"
cp "$ROOT/generate.js" "$OUT/generate.js"
cp "$ROOT/scripts/canary.js" "$OUT/scripts/canary.js"
echo "Built $OUT"
