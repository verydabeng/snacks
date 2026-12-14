#!/usr/bin/env bash
# Loads the demo seller into KV: the slug config, the sample Sheet data and the sample photos.
# Usage: scripts/seed-demo.sh --local   (for wrangler dev)
#        scripts/seed-demo.sh --remote  (for the deployed Worker)
set -euo pipefail
cd "$(dirname "$0")/.."
WHERE="${1:---local}"
kv() { npx wrangler kv key put --binding SHOP_KV "$WHERE" "$@"; }
kv "seller:demo" '{"mode":"demo"}'
kv "demo:data" --path demo/demo-shop.json
for f in demo/images/*.jpg; do
  sku="$(basename "$f" .jpg)"
  kv "demo:img:$sku" --path "$f" --metadata '{"mime":"image/jpeg"}'
done
echo "Demo seller loaded ($WHERE)."
