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
| Wallets | `job/tests/wallets.test.mjs` | The page says which wallet it is waiting for. An approval nobody answers, or one that comes too late, moves no money and says so. Each deposit is tracked on its own. |
| App journey | `job/tests/journey/run.mjs` with `check.mjs`, on every push | A browser walks through the whole app and the demo. Every step works together on a local Solana, with the real vault program and copies of Circle's. Base, Circle's delivery, Vibed and the wallets are pretend. |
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
(cd job && npm ci && npm run coverage && node tests/breaks.mjs)
```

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
- The job running for days, or with hundreds of vaults, on a live network.
- The proofs cover the date, fee and term rules, not the account handling. The rules, sequences and deliberate breaks cover that.
