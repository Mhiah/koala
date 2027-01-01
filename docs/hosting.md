# Hosting

The live copy is at [koala-vault.up.railway.app](https://koala-vault.up.railway.app), on Railway.

One program, `job/host.mjs`, runs the website and the return job. The `Dockerfile` packages it. If either part stops, the whole program stops and the host starts it again. It runs on the public test networks only.

## Settings

| Setting | What it is |
| --- | --- |
| `KOALA_SOLANA_KEY_VALUE` | The fee wallet's key. It pays Solana fees and needs test SOL |
| `KOALA_HOME_KEY_VALUE` | The delivery wallet's key. It needs test USDC on Base Sepolia and Arbitrum Sepolia |
| `KOALA_VIBED_KEY_VALUE` | A Vibed test key. Live keys are refused |
| `KOALA_VIBED_WEBHOOK_VALUE` | Optional. The secret Vibed shows once when its updates are pointed at `/api/vibed`. Without it that address does not exist |
| `KOALA_SOLANA_RPC` | Optional. Another Solana test network connection, if the public one is busy |

Visitors on Base get a little test ETH from a separate gift wallet. The server makes its key on the disk (`gift.key`) the first time it starts, and `/api/about` shows its address, so test ETH can be sent there. It holds nothing else and has no part in vaults, cards or returns.

Use wallets made only for hosting, and hide all three keys in the host's settings. None of them can take money out of a vault.

A disk is required and the program refuses to start without one. It remembers which cards were paid for. The host must put the visitor's address in `X-Real-IP` and replace any the visitor sent, or the request limit does not work. Railway does: 300 requests to the live copy, each claiming a different address, were counted as one visitor.

## Knowing when something is wrong

`/api/health` answers 200 when all is well and 503 when it is not. It checks that the fee wallet has 0.1 SOL, that the delivery wallet has 0.50 USDC on each network and that the return job has read the chain in the last ten minutes. It also says whether test ETH for visitors is running low, which does not count as unwell. `.github/workflows/watch.yml` asks it twice an hour once the repository variable `KOALA_URL` is set, and GitHub emails the owner if it fails.

Do not use `/api/health` as the host's own start-up check. A low wallet would then stop a new version from starting. Use `/` instead.
