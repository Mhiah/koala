#!/usr/bin/env bash
# Copies Circle's CCTP V2 programs, their settings and the USDC mint from a live
# Solana network, so tests run against the real code offline.
# Usage: scripts/fetch-fixtures.sh devnet|mainnet
set -euo pipefail
NET="${1:?devnet or mainnet}"
case "$NET" in
  devnet)  URL=https://api.devnet.solana.com;       USDC=4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU ;;
  mainnet) URL=https://api.mainnet-beta.solana.com; USDC=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v ;;
  *) echo "unknown network $NET"; exit 1 ;;
esac
TMM=CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe
MT=CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC
OUT="$(cd "$(dirname "$0")/.." && pwd)/tests/vault/fixtures/$NET"
mkdir -p "$OUT"
pda() { solana find-program-derived-address "$@"; }
solana program dump -u "$URL" "$TMM" "$OUT/token_messenger_minter_v2.so" >/dev/null
solana program dump -u "$URL" "$MT" "$OUT/message_transmitter_v2.so" >/dev/null
save() { solana account -u "$URL" "$2" --output json --output-file "$OUT/$1.json" >/dev/null; }
save message_transmitter "$(pda "$MT" string:message_transmitter)"
save token_messenger "$(pda "$TMM" string:token_messenger)"
save token_minter "$(pda "$TMM" string:token_minter)"
save remote_base "$(pda "$TMM" string:remote_token_messenger string:6)"
save remote_arbitrum "$(pda "$TMM" string:remote_token_messenger string:3)"
save local_token "$(pda "$TMM" string:local_token pubkey:"$USDC")"
save usdc_mint "$USDC"
{ echo "network: $NET"; echo "copied: $(date -u +%FT%TZ)"; echo "slot: $(solana -u "$URL" slot)"; echo "sha256:"; (cd "$OUT" && sha256sum ./*.so ./*.json); } > "$OUT/SOURCE.txt"
cat "$OUT/SOURCE.txt"
