# Koala

A time-boxed Solana card for people whose USDC is on another chain. Money you don't spend goes home on the date you chose.

**Status:** the vault program is built and tested. It is not audited and not on mainnet. Do not send it real money.

## The vault

USDC leaves a vault in only two ways: the owner signs for it, or the return date has passed and all of it goes to the home address saved when the vault was opened. After that date anyone can trigger the return, and nobody can change where it goes.

- [How it works and why](docs/architecture.md)
- [What is tested, and what is not](docs/testing.md)
- [Security self-review](docs/security.md)

## Run the tests

You need Rust, the [Solana tools](https://docs.anza.xyz/cli/install) and Python 3.

```sh
scripts/build.sh
(cd contracts/vault && cargo test)
(cd tests/vault && cargo test)
```

## Layout

| Folder | What is in it |
| --- | --- |
| `contracts/vault` | The Solana program |
| `tests/vault` | Tests against copies of Circle's real programs |
| `scripts` | Build, fixtures, deliberate breaks and live runs |
| `evidence` | Results, with local and live runs kept apart |
| `deployments` | Deployed addresses |
