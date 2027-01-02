# Koala

[![Tests](https://github.com/Mhiah/koala/actions/workflows/ci.yml/badge.svg)](https://github.com/Mhiah/koala/actions/workflows/ci.yml) [![Live site](https://github.com/Mhiah/koala/actions/workflows/watch.yml/badge.svg)](https://github.com/Mhiah/koala/actions/workflows/watch.yml)

**Try Solana without getting your money stuck there. What you don't spend goes home on the date you chose.**

Koala is a Solana app for people whose USDC is on another chain. It brings their USDC into a vault of their own on Solana, where they can load a virtual card from it. On the date they picked at the start, whatever is left goes back to the wallet it came from. They need no SOL.

Built for the [Vibed Hackathon](https://vibed.cards/hackathon), in the track **Bring users to Solana**.

| | |
| --- | --- |
| **Try it now** | [The demo](https://koala-vault.up.railway.app/?demo#/open) takes a minute and needs no wallet |
| **Use it with your wallets** | [koala-vault.up.railway.app](https://koala-vault.up.railway.app) |
| **Main result** | On the live site, a vault was left alone until its date. Koala sent the unspent test USDC home by itself. It left Solana 57 seconds after it was due and arrived 18 seconds later. [See every transaction](evidence/live/hosted-trip.json) |
| **Tests** | [211 tests, all passing](#tests), with 4 mathematical proofs and 200 deliberate breaks, all caught |
| **For judges** | [Each judging point and its proof](docs/judging-criteria.md) |

![A Koala vault holding 19.01 USDC, going home on 14 January](docs/images/vault.png)

> **Test networks only.** Don't send Koala real money. Its virtual cards are test cards and can't pay in real shops.

**Contents:** [The problem](#the-problem) · [What Koala does](#what-koala-does) · [Who it is for](#who-it-is-for) · [How it works](#how-it-works) · [Try it](#try-it) · [Why the money can't go astray](#why-the-money-cant-go-astray) · [How Koala uses Vibed](#how-koala-uses-vibed) · [Results on live test networks](#results-on-live-test-networks) · [Tests](#tests) · [Limits](#limits) · [How it is built](#how-it-is-built) · [Run it yourself](#run-it-yourself)

## The problem

Someone with USDC on another chain may be curious about Solana. To try it, they have to:

- move their money across and trust that it arrives
- buy SOL first, because every action on Solana has a fee
- remember to bring back what is left, which means doing all of it again in reverse

The last step is easy to put off. The leftover is small, the way back is work and the money stays behind. Anyone who expects that has a good reason not to try Solana at all.

## What Koala does

Koala makes the trip a round one. You choose the return date **before** the money leaves. The way home is written into the vault when it opens. The program has no action that changes it, for you or for Koala.

- **It removes the first step's cost.** Koala pays the Solana fees, so you need no SOL.
- **It gives you something to do there.** You can load a virtual card from your vault and use it.
- **It removes the last step.** When the date comes you do nothing and the rest goes home.

## Who it is for

- **People new to Solana** who already hold USDC somewhere else and want to look around without committing.
- **People who have left small amounts behind** on other chains and don't want to do it again.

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

## How Koala uses Vibed

Koala uses Vibed's Cards API in its sandbox. It sets the price, makes the card, loads it, tops it up, shows its details, freezes it and runs test purchases. Every visitor to the demo gets a real sandbox card of their own.

Vibed also sends Koala a signed message when a card is loaded or used. Koala checks the signature and shows it on the page. A message without Vibed's signature is refused.

## Results on live test networks

These happened on public test networks and in Vibed's sandbox. The records of trips link their transactions.

| What happened | Record |
| --- | --- |
| On the live site, 5.80 USDC left Base and 5.00 went on a card. The return job sent the rest home by itself. | [hosted-trip.json](evidence/live/hosted-trip.json) |
| In an earlier trip, 17.00 USDC left Base, 15.34 paid for a card with 5.00 on it and 1.52 came home | [app-trip.json](evidence/live/app-trip.json) |
| The job rescued two returns that Circle would not deliver, one of them started with no fee by a second test wallet of ours, acting as a stranger | [return-job.json](evidence/live/return-job.json) |
| The card code loaded, spent, froze and topped up a card in Vibed's sandbox | [vibed-sandbox.json](evidence/live/vibed-sandbox.json) |
| Vibed's signed messages reached the live site after a card was loaded and after it was used | [vibed-updates.json](evidence/live/vibed-updates.json) |

In these records, test wallets approved each step automatically. Vibed's sandbox moves no USDC, so card payments went to Koala's own test account. We also made the trip by hand on the live site with Rabby and Phantom. That record is not published, because it would link a person's wallets to their name.

## Tests

**211 tests, all passing** in [GitHub's last full run](https://github.com/Mhiah/koala/actions/runs/53194440388): 66 for the vault and 145 for the return job, the server and the pages. They run again on every push.

**The vault, which holds the money**

| What is tested | How | Result |
| --- | --- | --- |
| Nobody can take money from a vault that is not theirs, send it to another address or send it home early | 54 tests against copies of Circle's real programs, from devnet and mainnet. Each refusal must give the exact error and move nothing | [All pass](evidence/synthetic/rules.txt) |
| Every limit on dates and fees | 6 tests, one below, at and one above each limit | All pass |
| The date, fee and term rules hold for **every possible input** | Mathematical proof with Kani | [4 of 4 hold](evidence/synthetic/proofs.txt) |
| No money is lost in orders nobody planned | Random sequences of actions, with all the USDC added up and checked against a separate model | [10,200 run, no promise broken](evidence/synthetic/sequences.txt) |
| The tests themselves work | Each safety check removed on purpose, to see if a test fails | [41 of 41 caught](evidence/synthetic/deliberate-breaks.txt) |
| The program on chain is this code | A fresh build compared with devnet and mainnet | [Same, byte for byte](scripts/check-deployed.sh) |

**The return job, the server and the pages**

| What is tested | How | Result |
| --- | --- | --- |
| Money gets home when things go wrong | Simulated worlds where services fail, replies are lost, strangers interfere and the job restarts | [All of it gets home](job/tests/round.test.mjs) |
| Nothing is paid or loaded twice | Interrupted at every step, then repeated | [Once only](job/tests/real-run.test.mjs) |
| Only Vibed's own messages are believed | Unsigned, altered and repeated messages | [Refused](job/tests/trial.test.mjs) |
| People see only their own cards and hostile requests fail | Wrong owners, false sign-ins and 600 random requests | [Refused, no faults](job/tests/app.test.mjs) |
| The tests themselves work | The code damaged on purpose, one rule at a time | [159 of 159 caught](evidence/synthetic/app-breaks.txt) |
| Lines of code the tests run | Coverage | [99.8% of the job and server](evidence/synthetic/coverage.txt), 99.4% of the page |

**The app, as a person uses it**

| What is tested | How | Result |
| --- | --- | --- |
| Every step works together | A browser walks through the whole app and the demo, with pretend wallets | [All pass](job/tests/journey/check.mjs) |
| It works on different devices | The demo in Chrome, Firefox and Safari's engine, on a phone, a tablet, a desktop and zoomed in to 400% | [All pass](evidence/synthetic/browsers.txt) |
| It can be used with a keyboard and read by assistive tools | Keyboard only, with automatic accessibility rules on every screen | [All pass](evidence/synthetic/browsers.txt) |
| It holds up when busy | 500 people at once, floods and 1,000 stuck connections, with pretend services | [Within limits set beforehand](evidence/synthetic/load.txt) |
| No known weak packages, unsafe patterns or leaked keys | Scans of the code, its packages and the full history | Clean |

Almost all of this runs on every push. The full 10,200 sequences and the vault's 41 breaks run weekly, with a shorter set of sequences on every push. The load test is run by hand.

**Run them yourself:**

```sh
scripts/build.sh
(cd contracts/vault && cargo test)      # the vault's limits
(cd tests/vault && cargo test)          # the vault against Circle's programs
(cd job && npm ci && npm test)          # the return job, server and pages
```

[The testing page](docs/testing.md) has the rest: the biggest risks, every kind of test, what does not apply and what is **not tested**.

## Limits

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

The commands for the tests are [above](#tests).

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
