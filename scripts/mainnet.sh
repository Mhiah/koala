#!/usr/bin/env bash
# Deploys the vault to Solana mainnet. This spends real SOL, so a person runs it.
#
#   mainnet.sh wallet   make the deploy wallet and show its address
#   mainnet.sh check    check everything and spend nothing
#   mainnet.sh deploy   check again, ask, then deploy
#
# KOALA_REHEARSE=1 runs the same steps on a local test network instead.
set -euo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/.."

# The mainnet build that the tests ran against. GitHub's checks build the same bytes.
TESTED=bb3c47edb82181a7c19e61ca0d27a918f3629da7ee6bdb80b4879e3946c41aff
SO=contracts/vault/target/mainnet/koala_vault.so
PROGRAM_KEY=$HOME/.config/koala-dev/program.json
if [ "${KOALA_REHEARSE:-}" = 1 ]; then
  NET=rehearsal RPC=http://127.0.0.1:8899 KEYS=$HOME/.config/koala-rehearsal
else
  NET=mainnet RPC=https://api.mainnet-beta.solana.com KEYS=$HOME/.config/koala-mainnet
fi
WALLET=$KEYS/deployer.json BUFFER=$KEYS/upload.json
stop() { echo "STOP: $1" >&2; exit 1; }
ok() { echo "ok    $1"; }
rent() { solana rent -u "$RPC" --lamports "$1" --output json | python3 -c 'import json,sys; print(json.load(sys.stdin)["rentExemptMinimumLamports"])'; }

wallet() {
  mkdir -p "$KEYS"; chmod 700 "$KEYS"
  if [ ! -f "$WALLET" ]; then
    echo "Write down the words below on paper. Do not share them or paste them anywhere."
    solana-keygen new --no-bip39-passphrase -o "$WALLET"
    chmod 600 "$WALLET"
  fi
  echo; echo "Deploy wallet address: $(solana-keygen pubkey "$WALLET")"
}

check() {
  local genesis program balance size needed
  genesis=$(solana genesis-hash -u "$RPC")
  if [ $NET = mainnet ]; then
    [ "$genesis" = 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d ] || stop "this is not Solana mainnet"
  fi
  ok "network is $NET"
  [ -z "$(git status --porcelain -- contracts scripts)" ] || stop "the program or scripts have unsaved changes"
  scripts/build.sh >/dev/null 2>&1 || stop "the program did not build"
  [ "$(sha256sum "$SO" | cut -d' ' -f1)" = "$TESTED" ] || stop "this build is not the one that was tested"
  ok "build matches the tested one"
  program=$(solana-keygen pubkey "$PROGRAM_KEY")
  if solana account -u "$RPC" "$program" >/dev/null 2>&1; then stop "$program already exists on $NET"; fi
  ok "program address $program is free"
  [ -f "$WALLET" ] || stop "there is no deploy wallet yet. Run: mainnet.sh wallet"
  balance=$(solana balance -u "$RPC" --lamports "$(solana-keygen pubkey "$WALLET")" | cut -d' ' -f1)
  # Storage for the program at today's price, the least a wallet may hold, and
  # room for about 100 transactions. A deploy takes about 22.
  size=$(wc -c < "$SO")
  needed=$(($(rent $((size + 45))) + $(rent 36) + $(rent 0) + 500000))
  # A stopped upload has already paid for part of this.
  if [ -f "$BUFFER" ] && solana account -u "$RPC" "$(solana-keygen pubkey "$BUFFER")" >/dev/null 2>&1; then
    ok "carrying on from an upload that stopped partway"
  else
    [ "$balance" -ge $needed ] || stop "the deploy wallet holds $balance lamports and needs at least $needed. One SOL is 1000000000 lamports"
  fi
  ok "deploy wallet $(solana-keygen pubkey "$WALLET") holds enough"
}

deploy() {
  local program answer out sig before after
  check
  program=$(solana-keygen pubkey "$PROGRAM_KEY")
  needed_sol=$(python3 -c 'import sys; print(f"{(int(sys.argv[1]) + int(sys.argv[2]) + 120000) / 1e9:.4f}")' "$(rent $(($(wc -c < "$SO") + 45)))" "$(rent 36)")
  echo; echo "This deploys the vault to $NET and spends about $needed_sol SOL."
  read -r -p "Type deploy to go ahead: " answer
  [ "$answer" = deploy ] || stop "nothing was spent"
  # A saved upload account means a stopped deploy can be run again without paying twice.
  [ -f "$BUFFER" ] || solana-keygen new --no-bip39-passphrase --silent -o "$BUFFER" >/dev/null
  before=$(solana balance -u "$RPC" --lamports "$(solana-keygen pubkey "$WALLET")" | cut -d' ' -f1)
  out=$(solana program deploy -u "$RPC" --use-rpc -k "$WALLET" --upgrade-authority "$WALLET" --program-id "$PROGRAM_KEY" \
    --buffer "$BUFFER" --max-sign-attempts 30 --output json "$SO") \
    || stop "the deploy did not finish. Run it again to carry on; do not delete $KEYS"
  sig=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["signature"])' "$out")
  after=$(solana balance -u "$RPC" --lamports "$(solana-keygen pubkey "$WALLET")" | cut -d' ' -f1)
  local copy; copy=$(mktemp)
  for _ in 1 2 3 4 5 6; do solana program dump -u "$RPC" "$program" "$copy" >/dev/null 2>&1 && break; sleep 5; done
  cmp -s "$copy" "$SO" || stop "deployed, but the program on chain does not match the tested build. Do not use it"
  rm "$copy"
  ok "the program on chain matches the tested build"
  [ $NET = rehearsal ] || python3 - "$program" "$sig" "$TESTED" "$(git rev-parse HEAD)" "$(solana-keygen pubkey "$WALLET")" "$((before - after))" <<'EOF'
import json, sys
program, sig, sha, commit, authority, spent = sys.argv[1:]
record = {"network": "solana-mainnet", "program": program, "deployTx": f"https://explorer.solana.com/tx/{sig}",
          "sourceCommit": commit, "sha256": sha, "upgradeable": True, "upgradeAuthority": authority, "lamportsSpent": int(spent)}
with open("deployments/mainnet.json", "w") as f: f.write(json.dumps(record, indent=2) + "\n")
EOF
  echo; echo "DONE  $program"; echo "      transaction $sig"; echo "      spent $((before - after)) lamports"
}

case "${1:-}" in wallet | check | deploy) "$1" ;; *) stop "use wallet, check or deploy" ;; esac
