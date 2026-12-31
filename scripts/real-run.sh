#!/usr/bin/env bash
# One small run with real money on Solana mainnet and Base. A person runs it.
#
#   real-run.sh setup   make the wallets and save your Vibed key. Spends nothing
#   real-run.sh check   check everything. Spends nothing
#   real-run.sh go      check, ask, move USDC into a vault, ask again, pay Vibed
#   real-run.sh home    after the return date, send what is left back to Base
#
# KOALA_REHEARSE=1 uses the test networks instead.
set -euo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
export NODE_NO_WARNINGS=1
cd "$(dirname "$0")/../job"
if [ "${KOALA_REHEARSE:-}" = 1 ]; then
  KEYS=$HOME/.config/koala-rehearsal RPC=https://api.devnet.solana.com SOL=0.0043
else
  KEYS=$HOME/.config/koala-mainnet RPC=https://api.mainnet-beta.solana.com SOL=0.008
fi
stop() { echo "STOP: $1" >&2; exit 1; }
[ -f "$KEYS/deployer.json" ] || stop "there is no deploy wallet in $KEYS"
KOALA_FUNDER=$(solana-keygen pubkey "$KEYS/deployer.json")
export KOALA_FUNDER

case "${1:-}" in
  setup)
    node real-run.mjs setup
    if [ ! -f "$KEYS/vibed.key" ]; then
      echo
      read -rsp "Paste your Vibed live key and press Enter. It stays hidden: " key; echo
      [[ "$key" == vbd_* ]] || stop "that does not look like a Vibed key. Run setup again"
      [[ "$key" == vbd_live_* || "${KOALA_REHEARSE:-}" == 1 ]] || stop "that is a test key. Make a live one, then run setup again"
      (umask 077; printf '%s\n' "$key" >"$KEYS/vibed.key")
      echo "Vibed key saved."
    fi
    ;;
  check) node real-run.mjs check ;;
  go)
    node real-run.mjs check
    payer=$(node -e 'const k=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(new (require("@solana/web3.js").PublicKey)(Buffer.from(k.slice(32))).toBase58())' "$KEYS/payer.json")
    if [ "$(solana balance -u "$RPC" --lamports "$payer" | cut -d' ' -f1)" = 0 ]; then
      echo; echo "This moves USDC from your Base wallet into a new vault, and $SOL SOL from the deploy wallet to a fee wallet."
      echo "It asks again before paying Vibed."
      read -r -p "Type go to start: " answer
      [ "$answer" = go ] || stop "nothing was spent"
      # The run gets a little SOL of its own, so it never touches the deploy key.
      solana transfer -u "$RPC" -k "$KEYS/deployer.json" --allow-unfunded-recipient "$payer" "$SOL" >/dev/null || stop "the SOL transfer did not finish. Run this again"
    fi
    node real-run.mjs go
    ;;
  home) node real-run.mjs home ;;
  *) stop "use setup, check, go or home" ;;
esac
