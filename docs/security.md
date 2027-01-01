# Vault security self-review

This is our own review, with a second pass by a separate AI reviewer that had not seen our conclusions. It is not an audit, and finding no theft bug does not prove there is none.

**Scope:** `contracts/vault`, and `job` and `web` without the second reviewer. Circle's programs, the token program and Solana itself are trusted, not reviewed.

## Findings

| Severity | Finding | Status |
| --- | --- | --- |
| Medium | After the date, a stranger can trigger the return with a fee too low for Circle to deliver. The money has left Solana for the right address, but someone must complete delivery on the home chain. | Accepted. Nothing is lost and the stranger gains nothing. Anyone can complete the delivery, and the return job does. The app must show "on its way" until the money arrives. |
| Medium | The first design kept SOL in each vault to pay Circle's message deposit. A stranger could drain it with tiny deposits and returns. | Fixed. The caller now pays the deposit. |
| Medium | Sending SOL to a vault's address before it opened would have blocked it with the usual way of creating accounts. | Fixed. Test: `sending_sol_first_cannot_block_a_vault` |
| Low | Circle moves at most 10 million USDC per message, so a larger balance cannot go home in one return. | Accepted. The owner can spend it below the limit. Test: `circles_message_limit` |
| Medium | Circle's program has a minimum fee, a share of the amount, which is 0 today. The vault's cap is at most a flat 0.20 USDC. If Circle set 0.01%, a vault holding over 2,000 USDC could not go home by itself. At 0.1%, the limit would be 200 USDC. The owner could still spend, but an owner who lost their wallet would have to wait for Circle to lower it. | Open, so the program stays unlocked for now. Test: `circle_minimum_fee_blocks_big_returns` |
| Medium | If Circle pauses USDC transfers or blocks a vault, returns stop until it relents. If it freezes the vault's USDC, spending stops too. If it retires this version of its program, returns stop for good. | Accepted. The vault depends on Circle. Test: `circle_pausing_or_blocking_stops_returns_not_spending` |
| Low | Nothing closes a vault. Its opening deposit, and any SOL or other token sent to it, stay there. | Accepted. |
| Low | Anyone can create a second USDC account in a vault's name and return its contents. The real balance is untouched. | Accepted. Apps must read the vault's main USDC account, not count returns. Test: `a_side_account_does_not_affect_the_vault` |
| Low | Someone could run down the job's wallets by refilling a due vault again and again. Users' money is safe, but automatic returns would stop. | Fixed with daily limits per vault and in total. Tests: `refilling a due vault cannot drain the job, and the money still gets home`, `many tiny vaults cannot drain the job or hold up real money` |
| Low | Someone moving 5 USDC or more through many vaults could use up the job's daily total, delaying other automatic returns by up to a day. | Accepted. Nothing is lost, and the owner or anyone else can still return a vault. An alert should fire when the limit is reached. |
| Medium | While Circle was still confirming a transfer, the return job took its short reply to mean there was nothing to deliver, and would have forgotten a stranger's return. | Fixed before first use. Test: `a transfer Circle has not signed yet is not forgotten` |
| Medium | Returns bundled in one transaction were handled as a group, so a stranger could hold up someone else's delivery by bundling one that fails. | Fixed before first use. Test: `bundling a bad return with someone else's does not hold theirs up` |
| Medium | Solana's public server refused some requests in the first live run. The job threw away what it had read each time, so it never caught up and returned nothing. | Fixed. It keeps what it has read and reads more slowly. Test: `history keeps successful returns only, oldest first, and moves the bookmark` |
| Low | The app accepted "constructor" as the name of a home chain. | Fixed before first use. Test: `bad terms are refused and the fee wallet signs nothing` |
| Low | The app's server could stop between taking a card payment and loading the card. | Handled. It keeps the order and tries again with the same retry key. Test: `if Vibed is down or the server restarts, a paid card still loads, once` |
| Low | After an oversized or refused request, the server left the rest of it on the connection, so the next request there waited about 5 seconds. Behind a host that shares connections, that could be another visitor. | Fixed. Test: `a connection with an unread request on it is closed` |
| Low | A request with a hidden origin was refused with the wrong reason, and an address that cannot be read counted as a fault of the server. | Fixed. Test: `requests that make no sense are refused, and none is a fault of the server` |
| Low | The live site did not tell browsers to always come back with encryption. The host already redirects them. | Fixed. Same test. |
| Low | The hosted program runs as the container's main user. | Accepted. The host attaches the disk for that user only. Nothing else runs in the container. |
| Low | `npm audit` flags `stream-json`, which arrives with Solana's library. | Accepted. The job never loads it. Other flagged libraries were updated or removed from the running job. |
| Low | The demo makes sandbox cards for anyone, so a script could use up the day's cards. | Fixed with limits of 12 loads for a connection and 200 for everyone each day. Past that, the demo shows a pretend card. No money is involved. Test: `the demo's cards are limited for a connection and for the day` |

## Must be done before real money

The program is on mainnet, but nobody should use it until these are done. On 1 January 2027 we decided to leave it unlocked during the hackathon. Koala runs on test networks only, and locking now would make the fee limit permanent.

1. Decide whether to keep the flat 0.20 USDC cap, given Circle's minimum fee in the findings. It cannot change later.
2. Make one small real trip on mainnet. So far only the deployment has happened there, and a trip simulated against mainnet's real accounts.
3. Publish a verified build, so anyone can confirm the deployed program matches this code. Do it before locking, because publishing the record uses the upgrade key.
4. Lock the program, by removing its upgrade key. Until then, whoever holds the key can replace the program and take every vault.
5. Run the return job somewhere reliable, with an alert when its wallets run low.

## Last check before locking

On 1 January 2027 a fresh build matched the programs on devnet and mainnet byte for byte. It used Solana's tools 4.5.0 with platform-tools 1.57. A second AI reviewer, working from the code before reading this page, tried about 15,500 returns with swapped accounts on each copy. Every one that went through was a correct return to the vault's own home. It found no way to take or redirect money, and the three open steps above.

## Test gaps the second review found

It made deliberate breaks that our tests missed: calling a supplied token or system program, accepting trailing data, treating payment as approval, and refusing large balances. Each now has a test and an entry in `scripts/removed_checks.py`.

## Not reviewed

- A real trip on mainnet
- Circle upgrading its programs
- The app by a second reviewer, or on a public server
