# Vault security self-review

This is our own review, with a second pass by a separate AI reviewer that had not seen our conclusions. It is not an audit, and finding no theft bug does not prove there is none.

**Scope:** `contracts/vault`. Circle's programs, the token program and Solana itself are trusted, not reviewed.

## Findings

| Severity | Finding | Status |
| --- | --- | --- |
| Medium | After the date, a stranger can trigger the return with a fee too low for Circle to deliver. The money has left Solana for the right address, but someone must complete delivery on the home chain. | Accepted. Nothing is lost and the stranger gains nothing. Anyone can complete the delivery, and the planned return job must do so. The app must show "on its way" until the money arrives. |
| Medium | The first design kept SOL in each vault to pay Circle's message deposit. A stranger could drain it with tiny deposits and returns. | Fixed. The caller now pays the deposit. |
| Medium | Sending SOL to a vault's address before it opened would have blocked it with the usual way of creating accounts. | Fixed. Test: `sending_sol_first_cannot_block_a_vault` |
| Low | Circle moves at most 10 million USDC per message, so a larger balance cannot go home in one return. | Accepted. The owner can spend it below the limit. Test: `circles_message_limit` |
| Low | If Circle introduces a minimum fee above a vault's saved cap, that vault's return stops working. The owner can still spend. | Accepted. The app should not offer very low caps. |
| Low | Anyone can create a second USDC account in a vault's name and return its contents. The real balance is untouched. | Accepted. Apps must read the vault's main USDC account, not count returns. Test: `a_side_account_does_not_affect_the_vault` |

## Must be done before real money

1. Lock the program, by removing its upgrade key. Until then, whoever holds the key can replace the program and take every vault.
2. Publish a verified build, so anyone can confirm the deployed program matches this code.
3. Have the return job complete deliveries that Circle does not make.

## Test gaps the second review found

It made deliberate breaks that our tests missed: calling a supplied token or system program, accepting trailing data, treating payment as approval, and refusing large balances. Each now has a test and an entry in `scripts/removed_checks.py`.

## Not reviewed

- Live mainnet behaviour
- Circle pausing, blocking an address or upgrading its programs
- The app, return job and fee sponsor, which are not built yet
