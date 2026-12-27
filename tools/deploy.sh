#!/usr/bin/env bash
# Builds the registry, deploys it to testnet and writes the new address to lib/config.ts.
#   tools/deploy.sh <stellar key alias>
set -euo pipefail
cd "$(dirname "$0")/.."
key="$1"
# Reflector's oracle for crypto prices on testnet, see https://reflector.network/docs
oracle=CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63
echo "wasm sha256 $(tools/make-spec.sh)"
id="$(stellar contract deploy --wasm "${CARGO_TARGET_DIR:-target}/wasm32v1-none/release/tradora_registry.wasm" \
  --source-account "$key" --network testnet -- --oracle "$oracle" 2>/dev/null | tail -1)"
[ "${#id}" = 56 ] || { echo "Deploy failed" >&2; exit 1; }
sed -i -E "s/registry: '[A-Z0-9_]+'/registry: '$id'/" lib/config.ts
KEEPER_SECRET="$(stellar keys secret "$key" 2>/dev/null)" node tools/renew.ts
echo "registry $id"
