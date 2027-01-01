# Koala

**Try Solana with USDC from another chain. What you don't spend goes home on the date you chose.**

On [the live site](https://koala-vault.up.railway.app), a vault was left alone until its return date. Koala sent the unspent test USDC home by itself. It left Solana 57 seconds after it was due and reached its wallet on Base 18 seconds later. [See every transaction](evidence/live/hosted-trip.json).

[**Open Koala**](https://koala-vault.up.railway.app) · [**Try the demo**](https://koala-vault.up.railway.app/?demo#/open), which needs no wallet · [How it works](docs/architecture.md) · [Tests](docs/testing.md) · [Security](docs/security.md) · [Judging points](docs/judging-criteria.md)

![A Koala vault holding 19.01 USDC, going home on 14 January](docs/images/vault.png)

> **Test networks only.** Don't send Koala real money. Its virtual cards are test cards and can't pay in real shops.

## The problem

Trying a new chain means moving money there, buying its coin for fees and remembering to bring back what is left. Small leftovers often stay behind.

Koala makes the trip a round one. You choose the return date before you leave. The way home is fixed from the start.

## How it works

1. **Send.** Pick an amount of USDC on Base or Arbitrum and a return date, from 35 minutes to 90 days away. Circle moves it into your own vault on Solana.
2. **Spend, if you like.** Load a virtual card from the vault. Each payment needs your approval. You need no SOL, because Koala pays the Solana fees.
3. **Do nothing.** When the date comes, what is left goes back to the wallet it came from. You can also send it home early.

```mermaid
flowchart LR
    A["Your wallet<br/>Base or Arbitrum"] -- "USDC through Circle" --> B["Your vault<br/>Solana"]
    B -- "only with your approval" --> C["Virtual card"]
    B -- "on your return date" --> A
```

| Load a virtual card | The rest goes home |
| --- | --- |
| ![The virtual card page, with a purchase at the test shop](docs/images/card.png) | ![The home page, showing where all the money went](docs/images/home.png) |

*Pictures are from the demo, which uses pretend money.*

## Try it

**In a minute, with no wallet:** open [the demo](https://koala-vault.up.railway.app/?demo#/open). It makes you a real test card in Vibed's sandbox, walks through every step and ends with links to a real trip on the test networks.

**With your own wallets:**

1. Get two wallets: one for Base, such as [Rabby](https://rabby.io) and one for Solana, such as [Phantom](https://phantom.com). Turn on Testnet Mode in Phantom's Developer Settings.
2. Get free test USDC on Base Sepolia from [Circle's faucet](https://faucet.circle.com).
3. Open [Koala](https://koala-vault.up.railway.app/#/open) and connect both. If your Base wallet has no test ETH for the network fee, Koala gives you some.
4. Choose **35 min** to see the whole trip. To load a card too, send at least 15.50, because Vibed charges 10.05 once for a first card.

## Why the money can't go astray

USDC leaves a vault in only two ways:

- **You sign for it,** for an exact amount.
- **The return date has passed.** Then all of it goes to the home address saved when the vault was opened.

The home address, home chain, return date and fee limit are written once. The program has no admin, no pause and no way to edit a vault. The trip home can never cost more than 0.20 USDC.

**Someone has to start the return,** because a blockchain does nothing by itself. Koala's return job checks every minute, sends due vaults home and then confirms on the home chain that the money arrived. If Circle doesn't deliver, the job does.

The job has no special power. After the return date anyone can do the same, so if it is offline or hacked, it still can't take vault money or change where it goes.

## Proof

**On live test networks**

| What happened | Record |
| --- | --- |
| On the live site, 5.80 USDC left Base and 5.00 went on a card. The return job sent the rest home by itself. | [hosted-trip.json](evidence/live/hosted-trip.json) |
| In an earlier trip, 17.00 USDC left Base, 15.34 paid for a card with 5.00 on it and 1.52 came home | [app-trip.json](evidence/live/app-trip.json) |
| The job rescued two returns that Circle would not deliver, one of them started with no fee by a second test wallet of ours, acting as a stranger | [return-job.json](evidence/live/return-job.json) |
| The card code loaded, spent, froze and topped up a card in Vibed's sandbox | [vibed-sandbox.json](evidence/live/vibed-sandbox.json) |
| Vibed's signed messages reached the live site after a card was loaded and after it was used | [vibed-updates.json](evidence/live/vibed-updates.json) |

In these records, test wallets approved each step automatically. Vibed's sandbox moves no USDC, so card payments went to Koala's own test account. We also made the trip by hand on the live site with Rabby and Phantom. That record is not published, because it would link a person's wallets to their name.

**In local tests**

| What was checked | Result |
| --- | --- |
| Mathematical proofs of the date, fee and term rules, for every possible input | [4 of 4 hold](evidence/synthetic/proofs.txt) |
| Random sequences of actions against copies of Circle's real programs | [10,200 run, no promise broken](evidence/synthetic/sequences.txt) |
| Safety checks removed from the vault on purpose, to see if a test fails | [41 of 41 caught](evidence/synthetic/deliberate-breaks.txt) |
| The same for the job and the app | [159 of 159 caught](evidence/synthetic/app-breaks.txt), tried on every push |
| The whole app and the demo, walked through in a browser | [On every push](job/tests/journey/check.mjs), with pretend wallets |
| The demo in Chrome, Firefox and Safari's engine, on four screen sizes, with accessibility rules | [All pass](evidence/synthetic/browsers.txt), tried on every push |
| 500 people at once, floods and stuck connections, with pretend services | [Within limits set beforehand](evidence/synthetic/load.txt) |
| The programs on chain, compared with a fresh build of this code | [Same, byte for byte](scripts/check-deployed.sh), checked on every push |
| Lines of code the tests run | [99.8% of the job and server](evidence/synthetic/coverage.txt), 99.4% of the page |

[![checks](https://github.com/Mhiah/koala/actions/workflows/ci.yml/badge.svg)](https://github.com/Mhiah/koala/actions/workflows/ci.yml)

## What to know before trusting it

- **It is not audited.** The [security review](docs/security.md) is our own.
- **The vault program is not locked.** We chose to leave it open during the hackathon, so whoever holds its upgrade key could replace it. The [security review](docs/security.md#must-be-done-before-real-money) says what has to happen first.
- **Nobody has used it on mainnet.** The program is [deployed there](deployments/mainnet.json), but the app uses test networks only.
- **Money on a card stays on the card.** Only what is still in the vault goes home.
- **The app has not been tried with Arbitrum on a live network.** The return job has delivered there.
- **Circle is trusted.** It can pause transfers or block an address.

## How it is built

| Part | What it is | Why |
| --- | --- | --- |
| Vault | Solana program in Rust with [pinocchio](https://github.com/anza-xyz/pinocchio) | Under 20 KB, so it is cheap to deploy and quick to read |
| Moving USDC | [Circle CCTP V2](https://developers.circle.com/cctp) with its Forwarding Service | USDC arrives as USDC, with no pool or price risk |
| Return job and server | Node.js | One small program runs both |
| Virtual cards | Vibed's sandbox | Real card steps with test money |
| Pages | Plain HTML, CSS and JavaScript | No outside scripts run beside your wallet |

The vault program has the same address on [devnet](https://explorer.solana.com/address/3Ttj2zmcur8raLMKfUL2k68H4gJW8naHxgRDSViZP9FF?cluster=devnet) and [mainnet](https://explorer.solana.com/address/3Ttj2zmcur8raLMKfUL2k68H4gJW8naHxgRDSViZP9FF): `3Ttj2zmcur8raLMKfUL2k68H4gJW8naHxgRDSViZP9FF`. The [design notes](docs/architecture.md) give the reason for each choice and what was rejected.

## Run it yourself

You need Rust, the [Solana tools](https://docs.anza.xyz/cli/install), Python 3 and Node 22.

**The tests:**

```sh
scripts/build.sh
(cd contracts/vault && cargo test)
(cd tests/vault && cargo test)
(cd job && npm ci && npm test)
```

**The app on your computer,** with pretend wallets and copies of Circle's programs, after `scripts/build.sh`:

```sh
cd job && npm ci && node tests/journey/run.mjs    # http://localhost:8790
```

**The app on the public test networks:**

```sh
cd job && npm ci
KOALA_SOLANA_KEY=fee-wallet.json KOALA_VIBED_KEY=vibed-test.key npm run app    # http://localhost:8787
```

Both keys are paths to files kept outside the repo. The fee wallet needs test SOL. The Vibed key must be a test key. Without it, virtual cards are switched off. To put your own copy online, see [hosting](docs/hosting.md).

## Layout

| Folder | What is in it |
| --- | --- |
| [`contracts/vault`](contracts/vault) | The Solana program |
| [`web`](web) | The app's pages |
| [`job`](job) | The return job, with the app's server in `job/app` and the tests for both |
| [`tests/vault`](tests/vault) | Tests against copies of Circle's real programs |
| [`scripts`](scripts) | Build, deliberate breaks and live runs |
| [`evidence`](evidence) | Results, with local and live runs kept apart |
| [`deployments`](deployments) | Deployed addresses |
| [`docs`](docs) | Design, testing, security and hosting |

## Licence

[MIT](LICENSE). It covers Koala's own code. The [font](web/fonts/LICENSE.txt) and the copies of Circle's programs in [`tests/vault/fixtures`](tests/vault/fixtures) keep their own licences.
