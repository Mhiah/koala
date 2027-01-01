#!/usr/bin/env bash
# Is the program on chain the one in this repo? Builds it and compares every byte.
#
#   scripts/check-deployed.sh          needs only the Solana tools and Rust
set -euo pipefail
cd "$(dirname "$0")/.."
PROGRAM=3Ttj2zmcur8raLMKfUL2k68H4gJW8naHxgRDSViZP9FF
chain=$(mktemp -d); trap 'rm -rf "$chain"' EXIT
scripts/build.sh > /dev/null
for network in devnet mainnet; do
  url=https://api.$network.solana.com; [ $network = mainnet ] && url=https://api.mainnet-beta.solana.com
  # The public servers are often busy.
  for _ in 1 2 3 4 5; do solana program dump -u $url $PROGRAM "$chain/$network.so" > /dev/null 2>&1 && break; sleep 5; done
  [ -s "$chain/$network.so" ] || { echo "$network: could not be read"; exit 1; }
  cmp "$chain/$network.so" contracts/vault/target/$network/koala_vault.so
  echo "$network: same $(wc -c < "$chain/$network.so") bytes, sha256 $(sha256sum < "$chain/$network.so" | cut -c1-64)"
done
