# Koala

A time-boxed Solana card for people whose USDC is on another chain. Money you don't spend goes home on the date you chose.

**Status:** the vault program and the return job are built and tested on public test networks. The vault program is also [deployed on Solana mainnet](deployments/mainnet.json), but it has not been used there, is not locked and is not audited. Do not send it real money.

## The vault

USDC leaves a vault in only two ways: the owner signs for it, or the return date has passed and all of it goes to the home address saved when the vault was opened. After that date anyone can trigger the return, and nobody can change where it goes.

## The return job

Someone has to trigger the return, so a small program does it. Every minute it sends due vaults home, then checks on the home chain that the money really arrived. If Circle does not deliver, the job delivers it.

The job has no special power. It can only do what any stranger can, so if it is offline or hacked it cannot take or redirect vault money. Anyone can run a copy.

- [How it works and why](docs/architecture.md)
- [What is tested, and what is not](docs/testing.md)
- [Security self-review](docs/security.md)

## Run the tests

You need Rust, the [Solana tools](https://docs.anza.xyz/cli/install), Python 3 and Node 22.

```sh
scripts/build.sh
(cd contracts/vault && cargo test)
(cd tests/vault && cargo test)
(cd job && npm ci && npm test)
```

## Layout

| Folder | What is in it |
| --- | --- |
| `contracts/vault` | The Solana program |
| `job` | The return job, with its tests |
| `tests/vault` | Tests against copies of Circle's real programs |
| `scripts` | Build, fixtures, deliberate breaks and live runs |
| `evidence` | Results, with local and live runs kept apart |
| `deployments` | Deployed addresses |
