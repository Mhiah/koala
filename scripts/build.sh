#!/usr/bin/env bash
# Builds the vault for devnet and mainnet. They differ only in the USDC address.
set -euo pipefail
cd "$(dirname "$0")/../contracts/vault"
# On a new machine this downloads the compiler once, before the parallel builds.
cargo build-sbf --install-only
build() { cargo build-sbf --sbf-out-dir "target/$1" -- --target-dir "target/build-$1" --locked "${@:2}"; }
build devnet --features devnet & d=$!
build mainnet & m=$!
wait "$d"; wait "$m"
sha256sum target/devnet/koala_vault.so target/mainnet/koala_vault.so
wc -c target/devnet/koala_vault.so target/mainnet/koala_vault.so
