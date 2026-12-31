#!/usr/bin/env bash
# Builds the vault for devnet and mainnet. They differ only in the USDC address.
set -euo pipefail
cd "$(dirname "$0")/../contracts/vault"
# One after the other: on a new machine, two at once collide while setting up
# the compiler.
build() { cargo build-sbf --sbf-out-dir "target/$1" -- --target-dir "target/build-$1" --locked "${@:2}"; }
build devnet --features devnet
build mainnet
sha256sum target/devnet/koala_vault.so target/mainnet/koala_vault.so
wc -c target/devnet/koala_vault.so target/mainnet/koala_vault.so
