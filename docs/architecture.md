# Design

## The promise

USDC leaves a vault in only two ways:

1. The owner signs for it.
2. The return date has passed, and all of it goes to the home address saved when the vault was opened.

The program has no admin, no pause and no way to edit a vault. Until the program is locked, whoever holds its upgrade key could replace it, so it must be locked before it holds other people's money.

Only money still in the vault goes home. Money already spent on a card or moved to a wallet does not come back.

## Actions

| Action | Who | What it does |
| --- | --- | --- |
| Open | The owner signs. Anyone may pay. | Saves the home address, home chain, return date and fee cap for good |
| Spend | Only the owner | Sends an exact amount of USDC to any USDC account |
| Return home | Anyone from the return date on, the owner at any time | Sends the whole balance home through Circle |

Limits: the return date is 30 minutes to 90 days away, the fee cap is at most 0.20 USDC, and home is on Base or Arbitrum.

A vault is one program-derived account, from the owner's address and an id. It stores its terms and owns its USDC account. The terms are written once.

## Decisions

| Choice | Why | Rejected |
| --- | --- | --- |
| Rust with pinocchio 0.8 | Under 20 KB, so cheap to deploy. Proven with Circle's live program first. | Anchor: larger. Every check is written by hand here, and each has a test that fails without it. |
| Circle CCTP V2 with its Forwarding Service | USDC arrives as USDC, and Circle pays gas on the home chain | Liquidity bridges: pool and price risk |
| The caller pays Circle's message deposit | A vault needs no SOL, so there is no reserve for a stranger to drain. Circle lets the payer reclaim the deposit later. | Vault pays, as in the first design |
| The caller picks the fee, up to the saved cap | A fixed fee fails when Circle's price rises | The program cannot read Circle's current price |
| Fund, size and assign the account separately | The usual single step fails if someone sends the address SOL first, which would let anyone block a vault | System program CreateAccount |
| Separate devnet and mainnet builds | The USDC address is fixed in the program | Passing it in, which adds something to get wrong |

## The return job

One round, every minute:

1. Read every vault from Solana. Send home each one that is due and holds money.
2. Read the program's transaction history since the last round, and note every return, whoever made it.
3. For each return, ask the home chain whether the money arrived. If it did, stop watching it. If Circle refused, or took over 15 minutes, deliver it from the job's own wallet.

| Choice | Why | Rejected |
| --- | --- | --- |
| Reads returns from Solana's history | Catches a stranger's return with a fee Circle refuses | Remembering only its own returns |
| Asks the home chain, not Circle, if money arrived | It is the only proof | Trusting Circle's "complete" |
| Offers 10% over Circle's price, up to the cap | The price can move before the return lands | The exact price |
| Offers nothing if the cap is below the price | Circle keeps the fee even when it refuses to deliver | Offering the cap |
| Leaves amounts under 0.10 USDC | Sending them can cost more than they are worth | Always sending |
| Pays for at most 3 returns and 3 deliveries per vault per day | Refilling one vault over and over cannot empty the job's wallets. Later money waits and is never refused. | No limit, or a lifetime limit that could strand money |
| Pays for at most 100 returns and 100 deliveries a day in total, and transfers under 5 USDC only get the first 50 | Caps what the job can lose in a day, however many vaults someone opens. Tiny vaults cannot use up the part kept for real money. | One plain total, which tiny vaults could fill to delay everyone |
| Handles the largest first | A flood of small ones cannot hold up a large one for more than a day | Oldest first |
| Keeps only a bookmark and today's payments on disk | Losing it repeats some reading. Paid returns are counted again from Solana, but delivery counts start over. | A database |

The job's Solana wallet needs SOL and its home wallet needs USDC, but no ETH. Both should hold small amounts, because the job is always online.

## The app

The pages in `web` talk to a small server in `job/app`. The person's own wallets approve everything that moves money.

- **Opening a vault:** the server builds the transaction and signs it as the fee payer. The Solana wallet signs it as the owner. Then the Base or Arbitrum wallet sends the USDC through Circle, straight to the vault. The deposit is never offered before the vault exists.
- **Loading a card:** the owner signs an exact payment from the vault. When Solana confirms it, the server loads the card in Vibed's sandbox. The sandbox moves no USDC, so the payment goes to Koala's own test account.
- **The demo's card:** the demo's money is pretend, but the server makes each visitor a real test card in Vibed's sandbox. The browser keeps a random secret, and Vibed is given only its fingerprint. If the sandbox cannot be reached or is busy, the demo makes up a card and says so.
- **Vibed's updates:** when switched on, Vibed tells the server about each change to a card. The signature is checked, then the server asks Vibed again before it acts.
- **One request at a time:** in our tests on 1 January 2027, Vibed's sandbox sometimes confirmed a change and then lost it when two requests overlapped. The server therefore sends them one after another.
- **Going home:** the return job does it on the date. The owner can also do it early. The app says "home" only when the home chain confirms the money arrived.

| Choice | Why | Rejected |
| --- | --- | --- |
| The server signs only transactions it built | A browser cannot make the fee wallet pay for anything else | Signing what a browser sends |
| Each payment is named by its own signature, known before it is sent | The same name is Vibed's retry key, so one payment loads a card once, even after a restart | A new ID per attempt, which could load twice |
| A new card payment replaces one that was never approved | Declining in a wallet must not lock anyone out | Waiting for the old one to expire |
| Daily limits per wallet and in total, and the home wallet must hold the USDC first | A stranger cannot empty the fee wallet | Open to all |
| Only `vbd_test_` keys are accepted | The app can never make a real card or charge | A setting someone could get wrong |
| Card details need a signed message that names the site and lasts 30 minutes | A wallet address is public, so it proves nothing | Looking cards up by address alone |
| Plain HTML, CSS and JavaScript, with no outside scripts | Little to load, and nothing from elsewhere can run beside a wallet | A framework and wallet kits |

## What is trusted

- **Circle:** it can pause transfers, block an address, change its programs or freeze USDC.
- **Solana:** the return date is compared with the network's clock.
- **The owner's wallet:** whoever controls it can spend the vault.

- **Koala's server, for the card only:** it takes the card payment and then loads the card. It cannot spend from a vault without the owner.

## Known limits

- The app keeps its card orders in one file, so it runs as one copy.
- After a page reload, wallets have to be connected again.

- Someone must trigger the return. The network does not do it alone. If the job is offline, money waits safely in the vault until anyone returns it.
- A stranger can choose the highest fee the cap allows. They gain nothing.
- If the fee is below Circle's price, Circle does not deliver and keeps the fee. Anyone can then complete the delivery on the home chain, and the job does.
- The program cannot refuse USDC sent straight to its account, so any limit per person belongs in the app.
- The program cannot check that the owner controls the home address. A smart contract wallet may not exist at the same address on another chain.
- Tokens other than USDC sent to a vault cannot be recovered.
- The job pays for some deliveries itself, and a SOL deposit for each return it makes. Daily limits per vault and in total cap that. At the total limit, a return can use at most about 0.15 SOL a day, most of it a deposit Circle holds. 100 deliveries cost about 0.70 USDC at the gas prices seen on the test networks.
- Someone willing to move at least 5 USDC through each of many vaults could still use up the whole daily total. Automatic returns would then wait up to a day. Money stays in the vault, and its owner or anyone else can still send it home.
- After three paid returns in a day, more money sent to a vault that is already due waits up to a day, unless its owner or anyone else returns it.
- The SOL Circle holds as a deposit for each return, about 0.0018, can be reclaimed by the job's wallet. The job does not do that yet.
- The SOL used to open a vault, about 0.0013, is not refunded.
