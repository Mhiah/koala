# Koala

A time-boxed Solana card for people whose USDC is on another chain. Money you don't spend goes home on the date you chose.

**Try it:** [koala-vault.up.railway.app](https://koala-vault.up.railway.app). It runs on test networks, and [the demo](https://koala-vault.up.railway.app/?demo#/open) needs no wallet.

**Status:** the vault program and the return job are built and tested on public test networks. The vault program is also [deployed on Solana mainnet](deployments/mainnet.json), but it has not been used there, is not locked and is not audited. Do not send it real money.

![A Koala vault holding 19.01 USDC, going home on 14 January](docs/images/vault.png)

## The app

Send USDC from Base or Arbitrum and pick a return date. Load a virtual card if you like. When the date comes, what is left goes back to the wallet it came from. You need no SOL, because Koala pays the Solana fees.

The app runs on test networks only. Its virtual cards come from Vibed's sandbox, so they cannot pay in real shops. A [full trip through the app](evidence/live/app-trip.json) ran on the public test networks: 17.00 USDC left Base, 16.91 reached the vault, 15.34 paid for a virtual card with 5.00 on it and 1.52 came home. On the live site, [another trip](evidence/live/hosted-trip.json) was left alone until its return date, and the return job sent the rest back to Base by itself 57 seconds after it was due. **Try the demo** needs no wallet and uses pretend money, and it ends with links to a real trip on the public test networks.

## The vault

USDC leaves a vault in only two ways: the owner signs for it, or the return date has passed and all of it goes to the home address saved when the vault was opened. After that date anyone can trigger the return, and nobody can change where it goes.

## The return job

Someone has to trigger the return, so a small program does it. Every minute it sends due vaults home, then checks on the home chain that the money really arrived. If Circle does not deliver, the job delivers it.

The job has no special power. It can only do what any stranger can, so if it is offline or hacked it cannot take or redirect vault money. Anyone can run a copy.

- [How it works and why](docs/architecture.md)
- [What is tested, and what is not](docs/testing.md)
- [Security self-review](docs/security.md)
- [How to host it](docs/hosting.md)

## Run the tests

You need Rust, the [Solana tools](https://docs.anza.xyz/cli/install), Python 3 and Node 22.

```sh
scripts/build.sh
(cd contracts/vault && cargo test)
(cd tests/vault && cargo test)
(cd job && npm ci && npm test)
```

## Run the app

To try every step with no test money, on a local Solana with copies of Circle's programs, after `scripts/build.sh`:

```sh
cd job && npm ci && node tests/journey/run.mjs    # http://localhost:8790
```

To run it on the public test networks:

```sh
KOALA_SOLANA_KEY=fee-wallet.json KOALA_VIBED_KEY=vibed-test.key npm run app    # http://localhost:8787
```

Both are paths to files kept outside the repo. The fee wallet needs test SOL. The Vibed key must be a test key. Without it, virtual cards are switched off.

## Layout

| Folder | What is in it |
| --- | --- |
| `contracts/vault` | The Solana program |
| `web` | The app's pages |
| `job/app` | The app's server |
| `job` | The return job, with the tests for both |
| `tests/vault` | Tests against copies of Circle's real programs |
| `scripts` | Build, fixtures, deliberate breaks and live runs |
| `evidence` | Results, with local and live runs kept apart |
| `deployments` | Deployed addresses |
