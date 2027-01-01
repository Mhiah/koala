# How Koala meets the judging points

For the [Vibed Hackathon](https://vibed.cards/hackathon), in the track "Bring users to Solana". Judges look at five things.

| Point | What Koala has | Check it |
| --- | --- | --- |
| Real users and usage | **The weakest point.** The site is live and open to anyone, on test networks. We have made full trips on it ourselves. We do not count visitors, so we claim no users. | [Live site](https://koala-vault.up.railway.app), [live trip](../evidence/live/hosted-trip.json) |
| Product quality | The whole trip works: open, spend, go home. A demo needs no wallet. On every push, the demo is tried in three browsers and four screen sizes, with accessibility rules. | [Demo](https://koala-vault.up.railway.app/?demo#/open), [browsers](../evidence/synthetic/browsers.txt), [full checklist](testing.md#the-full-checklist), [coverage](../evidence/synthetic/coverage.txt) |
| How deeply it uses Vibed | The Cards API sets the price, makes the card, loads it, freezes it, shows its details, lists purchases and makes test purchases. The demo does the same with a real sandbox card for each visitor. Vibed's signed messages tell Koala when a card is loaded or used. All of it runs in Vibed's sandbox with test money. | [Code](../job/app/sandbox.mjs), [run in the sandbox](../evidence/live/vibed-sandbox.json), [Vibed's messages on the live site](../evidence/live/vibed-updates.json) |
| Use of Solana | Our own vault program holds the money and enforces the return date. Koala pays the Solana fees, so a newcomer needs no SOL. USDC arrives and leaves through Circle's programs. | [Program](../contracts/vault/src/lib.rs), [design](architecture.md), [tests](testing.md) |
| Originality | The way home is fixed before the money leaves. After the date anyone can start the return, but nobody can redirect it. | [Why the money can't go astray](../README.md#why-the-money-cant-go-astray) |

## The track

"The best way to move people and money from other chains onto Solana and into a card or a terminal." Koala moves USDC from Base or Arbitrum to Solana and into a virtual card. The trip has been made from Base on the live site. The app has not been tried from Arbitrum on a live network.

## What a judge should know

- Everything uses test money. The virtual cards are test cards.
- The vault program is not audited and not locked. The [security review](security.md) lists what has to happen before real money.
