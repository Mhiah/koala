# Testing

## Biggest risks, in order

1. Someone takes money from a vault they do not own.
2. Money goes to the wrong address or chain.
3. Money cannot get home after the date.
4. Money leaves before the date without approval.

## What runs

| Kind | Where | What it proves |
| --- | --- | --- |
| Unit | `contracts/vault/src/rules.rs` | Each date, fee and term limit, one below, at and one above |
| Proofs | `cargo kani` in `contracts/vault` | For every possible input: no early return without the owner, never above the cap, always possible once due |
| Rules | `tests/vault/tests/rules.rs` | Every action and refusal against copies of Circle's real programs, with the exact error and unchanged balances |
| Random sequences | `tests/vault/tests/sequences.rs` | The promise holds across orders nobody planned, checked against a separate model after every action |
| Deliberate breaks | `scripts/removed_checks.py` | Removing any check makes a test fail |
| Compute budget | `rules.rs`, `compute_budgets` | Each action fits well inside Solana's limits |
| Job rules | `job/tests/decide.test.mjs` | Dates, fees, dust and patience, exactly at each limit |
| Job against real replies | `job/tests/adapters.test.mjs` | Reads replies captured from Solana and Circle correctly, and refuses broken ones |
| Simulated worlds | `job/tests/round.test.mjs` | All money gets home while strangers interfere, services fail, replies are lost and the job restarts |
| Job breaks | `job/tests/breaks.mjs` | Damaging any rule of the job or the app makes a test fail |
| Live job | `job/live.mjs` | The real job returns and rescues money on public test networks |
| Real run | `job/tests/real-run.test.mjs` | A payment is sent at most once after any interruption, and only Vibed's exact price is paid |
| App server | `job/tests/app.test.mjs` | Only unchanged transactions are sent, cards load once and only after the vault pays, limits hold, and cards are shown only to their owner |
| Keys | `job/tests/keys.test.mjs` | A key is read from a file or a setting, and a bad one never appears in an error |
| Hosting | `job/tests/app.test.mjs`, and the package is built on every push | One busy visitor does not lock out others, the site reports a low wallet or a stopped job, and it refuses to run without a disk |
| App pages | `job/tests/web.test.mjs` | Amounts are never rounded, and money is called home only when the home chain says so |
| Test ETH gifts | `job/tests/gift.test.mjs` | One gift for each wallet, ever. Limits hold for a connection and for the day, also when many ask at once. A restart or a lost answer never gives twice. |
| The demo's card and Vibed's updates | `job/tests/trial.test.mjs` | A demo card is made once, limits hold for a connection and for the day, and a visitor sees only their own. If Vibed is down, the card is pretend and has no Vibed ID. Only updates with Vibed's signature are used, once each. |
| Wallets | `job/tests/wallets.test.mjs` | The page says which wallet it is waiting for. An approval nobody answers, or one that comes too late, moves no money and says so. Each deposit is tracked on its own. |
| App journey | `job/tests/journey/run.mjs` with `check.mjs`, on every push | A browser walks through the whole app and the demo. Every step works together on a local Solana, with the real vault program and copies of Circle's. Base, Circle's delivery, Vibed and the wallets are pretend. |
| Browsers and accessibility | `job/tests/journey/demo.mjs`, on every push | The whole demo works in Chrome, Firefox and Safari's engine, on a phone, a tablet, a desktop and zoomed in to 400%. Every screen passes the axe accessibility rules. The Tab and Enter keys are enough to finish it. It also finishes when Vibed cannot be reached. |
| Load | `job/tests/load.mjs`, run by hand | The server stays within limits set before the first run, with 500 people at once, a flood from one visitor, 1,000 stuck connections and oversized requests |
| Odd requests | `job/tests/app.test.mjs` | 600 random requests and the usual tricks are refused. None causes a fault. |
| Many vaults | `job/tests/round.test.mjs` | With 1,000 pretend vaults, the 100 that are due get home and each round stays far below a minute |
| The program on chain | `scripts/check-deployed.sh`, on every push | The programs on devnet and mainnet are this code, byte for byte |
| Code and package scans | `.github/workflows/ci.yml`, on every push | Semgrep finds no unsafe pattern, no package has a known serious fault and no secret is in the history |
| Live app | `job/tests/journey/live.mjs`, by hand in a browser | The real app opens a vault, receives USDC from Base, loads a card and sends the rest home on public test networks. The result is read back from both chains. Only the wallets' approval buttons are stand-ins. With `KOALA_SITE` it does the same on the live site, where the return job has to send the rest home by itself. |
| Vibed's sandbox | `scripts/live/sandbox-card.mjs` | The card code works with Vibed's real sandbox: paying, loading, buying, freezing and topping up |
| Live | `scripts/live/round-trip.mjs` | The deployed program works on public test networks |

The rules and sequences run twice, against the devnet copy and the mainnet copy of Circle's programs, settings and USDC mint. `SOURCE.txt` in each fixtures folder records when it was copied and its hashes. Only the USDC balances are made up.

## Success, failure and not known yet

| Action | Success | Failure | Not known yet |
| --- | --- | --- | --- |
| Spend | The exact amount arrives | Refused, nothing changes | |
| Return | Circle records the whole balance for the saved address and chain | Refused, nothing changes | Left Solana but not delivered: keep checking, never call it home |
| Deposit | The vault balance rises | Nothing leaves Base | Sent but not arrived: keep checking |
| Card | Vibed says the payment is complete | Refused, or the vault never paid | The vault paid but Vibed has not answered: keep trying with the same retry key |

## Run it

```sh
scripts/build.sh
(cd contracts/vault && cargo test && cargo kani)
(cd tests/vault && cargo test)
(cd tests/vault && KOALA_CASES=1700 cargo test --test sequences -- --nocapture)
python3 scripts/removed_checks.py
scripts/check-deployed.sh
(cd job && npm ci && npm run coverage && node tests/breaks.mjs && npm run load)
```

A fresh copy of the repo was built and tested this way on 1 January 2027, except for the proofs, the long sequences and the deliberate breaks. GitHub runs the proofs and the 137 breaks in the job and app from its own fresh copy on every push. It runs the long sequences and the 41 breaks in the vault weekly and on request. The new build was the same as the programs on chain.

## The full checklist

Every kind of test we hold a project to, and where Koala stands.

| Kind | Koala |
| --- | --- |
| Unit, boundary, negative, authorization | Yes. Rules, job and server tests. |
| Integration, cross-contract, atomicity | Yes. The vault runs against copies of Circle's real programs. A refusal changes no balance. |
| End to end | Yes. The browser walk locally, and full trips on test networks. |
| Specification | Yes. [The promise](architecture.md#the-promise) is what the sequences and proofs check. |
| Property, invariant, fuzz, simulation | Yes. Random sequences for the vault, simulated worlds for the job and random requests for the server. |
| Formal verification | Partly. The date, fee and term rules are proved. The account handling is only tested. |
| Regression | Yes. Faults found in the job or server have a test marked "Regression" or are named in [the security review](security.md). |
| Mutation | Yes. 41 breaks in the vault and 137 in the job and app. |
| Differential | Yes. A separate model checks the vault after every action. |
| Reconciliation, asset conservation | Yes. Every sequence adds up all the USDC. The demo and the job's worlds do the same. |
| Failure injection, recovery, idempotency | Yes. Services fail, replies are lost and the job restarts. Nothing is paid or loaded twice. |
| Concurrency | Yes. Many gift requests at the same moment, and retries of one card payment. |
| Replay protection | Yes. A sign-in names the site and the time. The server sends only transactions it built, once. Circle accepts each transfer once. |
| Performance, gas and fees | Yes. Each vault action has a compute budget, and the server has time limits. |
| Load and stress | Yes, on one computer with pretend services. The live site is not put under load, because it shares public servers with others. |
| Browser and responsive | Partly. The demo runs in three browsers and four sizes. The app with wallets runs in Chrome only, where the wallets are. |
| Accessibility | Partly. Automatic rules and the keyboard. Nobody who uses a screen reader has tried it. |
| Live environment, on-chain verification | Partly. Trips from Base on the live site. Arbitrum has not been tried live. |
| Real-world data, fork testing | Yes. Real replies, and copies of real devnet and mainnet state. Koala reads no past prices, so there is no history to test against. |
| Reproducibility | Yes. See above. |
| Evidence verification | Partly. The records in `evidence` link every transaction. We checked the claims ourselves. |
| Static, dependency and secret scans | Yes, on every push. |
| Dynamic security test | Partly. Our own hostile requests, not a full scanner. |
| Threat model | Yes. [Biggest risks](#biggest-risks-in-order) and [what is trusted](architecture.md#what-is-trusted). |
| Coverage | Yes. See below. |
| Deployed code matches the source | Yes, on every push. |
| Build attestation | No. A public verified build comes before the vault is locked. |
| Independent security review | Partly. A separate AI reviewer, not a person or an audit. |
| Reentrancy | Does not apply. Solana does not let another program call back into the vault while it runs. |
| Cryptographic test vectors | Does not apply. Koala has no cryptography of its own. It uses Solana's and Node's. |

## Coverage

Coverage shows which lines ran, not whether they are right. The deliberate breaks check that.

| Part | Lines run | How |
| --- | --- | --- |
| Vault rules, `rules.rs` | 100% | `cargo llvm-cov` in `contracts/vault` |
| Return job, server and the pages' helpers | 99.8% | `npm run coverage` in `job`. A push fails below 95%. |
| The page itself, `web/app.js` | 99.4% | Counted by the browser walk |

The tool cannot measure `lib.rs`, the rest of the vault program, because the tests run it as built for Solana. Its checks are covered by the 41 deliberate breaks. The files that only start the job and the server, `main.mjs` and `host.mjs`, are not in these numbers. [The full report](../evidence/synthetic/coverage.txt) lists every line that did not run.

Results are in `evidence/synthetic` for local runs and `evidence/live` for public test networks. They are never mixed.

## Not tested

- Real wallets, in any automatic test. Rabby and Phantom were tried by hand on the live site, from Base. In the published live trips, test wallets approved every step and paid Base's gas in USDC.
- The app with Arbitrum on the public test networks. The live trip used Base.
- Mainnet. The mainnet copy is Circle's real code, but it runs locally.
- Whether Vibed credits a payment sent by a program.
- Circle upgrading its programs. Pausing, blocking an address and a minimum fee are tested on local copies.
- The job running for days, or with hundreds of vaults, on a live network. A thousand vaults are only simulated.
- Koala with a screen reader, by someone who uses one.
- The proofs cover the date, fee and term rules, not the account handling. The rules, sequences and deliberate breaks cover that.
