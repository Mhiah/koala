// A vault's story, read from the chains: what came in, what was spent, and
// whether money sent home really arrived. Nothing here is remembered or assumed.
import { PublicKey } from "@solana/web3.js";
import { CIRCLE } from "../src/solana.mjs";

/** How one transaction changed the vault's USDC, or null if it did not. */
export function readMove(tx, token) {
  if (!tx || tx.meta?.err) return null;
  const { staticAccountKeys } = tx.transaction.message, loaded = tx.meta.loadedAddresses;
  const keys = [...staticAccountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])].map(String);
  const at = keys.indexOf(token);
  const amount = (list) => BigInt(list?.find((b) => b.accountIndex === at)?.uiTokenAmount.amount ?? 0);
  const change = Number(amount(tx.meta.postTokenBalances) - amount(tx.meta.preTokenBalances));
  if (!change) return null;
  const circle = keys.includes(CIRCLE.toBase58());
  return { kind: change > 0 ? "in" : circle ? "home" : "spent", amount: Math.abs(change), time: tx.blockTime,
    // False for USDC someone sent straight to the vault on Solana.
    ...(change > 0 && { bridged: circle }) };
}

export function history({ conn, circle, homes, loadOf }) {
  // Confirmed transactions never change, so each is read once.
  const seen = new Map(), trips = new Map();
  const remember = (map, key, value) => { if (map.size > 5000) map.delete(map.keys().next().value); map.set(key, value); return value; };

  const trip = async (signature, chain) => {
    if (trips.has(signature)) return trips.get(signature);
    const [m] = (await circle.messages(signature)) ?? [];
    // Only the home chain can say it arrived.
    if (!m?.nonce || !(await homes.received(chain, m.nonce))) return { arrived: false };
    const landed = m.forwardTx ? await homes.landed(chain, m.forwardTx, m.recipient) : null;
    return remember(trips, signature, { arrived: true, tx: landed ? m.forwardTx : null, amount: landed?.amount ?? null, time: landed?.time ?? null });
  };

  return async function read({ token, chain }) {
    const list = await conn.getSignaturesForAddress(new PublicKey(token), { limit: 40 });
    const moves = [];
    for (const { signature, err } of list) {
      if (err) continue;
      let move = seen.get(signature);
      if (move === undefined) {
        const tx = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
        // A node that has not caught up answers null. That is not "no change".
        if (!tx) continue;
        move = remember(seen, signature, readMove(tx, token));
      }
      if (!move) continue;
      const load = move.kind === "spent" ? loadOf(signature) : null;
      moves.push({ ...move, signature, ...(load && { kind: "card", load }),
        ...(move.kind === "home" && { trip: await trip(signature, chain).catch(() => ({ arrived: false })) }) });
    }
    return moves;
  };
}
