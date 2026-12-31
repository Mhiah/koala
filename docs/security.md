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
| Low | If Circle introduces a minimum fee above a vault's saved cap, that vault's return stops working. The owner can still spend. | Accepted. The app should not offer very low caps. |
| Low | Anyone can create a second USDC account in a vault's name and return its contents. The real balance is untouched. | Accepted. Apps must read the vault's main USDC account, not count returns. Test: `a_side_account_does_not_affect_the_vault` |
| Low | Someone could run down the job's wallets by refilling a due vault again and again. Users' money is safe, but automatic returns would stop. | Fixed with daily limits per vault and in total. Tests: `refilling a due vault cannot drain the job, and the money still gets home`, `many tiny vaults cannot drain the job or hold up real money` |
| Low | Someone moving 5 USDC or more through many vaults could use up the job's daily total, delaying other automatic returns by up to a day. | Accepted. Nothing is lost, and the owner or anyone else can still return a vault. An alert should fire when the limit is reached. |
| Medium | While Circle was still confirming a transfer, the return job took its short reply to mean there was nothing to deliver, and would have forgotten a stranger's return. | Fixed before first use. Test: `a transfer Circle has not signed yet is not forgotten` |
| Medium | Returns bundled in one transaction were handled as a group, so a stranger could hold up someone else's delivery by bundling one that fails. | Fixed before first use. Test: `bundling a bad return with someone else's does not hold theirs up` |
| Medium | Solana's public server refused some requests in the first live run. The job threw away what it had read each time, so it never caught up and returned nothing. | Fixed. It keeps what it has read and reads more slowly. Test: `history keeps successful returns only, oldest first, and moves the bookmark` |
| Low | The app accepted "constructor" as the name of a home chain. | Fixed before first use. Test: `bad terms are refused and the fee wallet signs nothing` |
| Low | The app's server could stop between taking a card payment and loading the card. | Handled. It keeps the order and tries again with the same retry key. Test: `if Vibed is down or the server restarts, a paid card still loads, once` |
| Low | `npm audit` flags `stream-json`, which arrives with Solana's library. | Accepted. The job never loads it. Other flagged libraries were updated or removed from the running job. |

## Must be done before real money

The program is on mainnet, but nobody should use it until these are done.

1. Lock the program, by removing its upgrade key. Until then, whoever holds the key can replace the program and take every vault.
2. Publish a verified build, so anyone can confirm the deployed program matches this code.
3. Run the return job somewhere reliable, with an alert when its wallets run low.

## Test gaps the second review found

It made deliberate breaks that our tests missed: calling a supplied token or system program, accepting trailing data, treating payment as approval, and refusing large balances. Each now has a test and an entry in `scripts/removed_checks.py`.

## Not reviewed

- Live mainnet behaviour
- Circle pausing, blocking an address or upgrading its programs
- The app by a second reviewer, or on a public server
