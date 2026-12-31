// Says whether this copy of Koala needs its owner. Asked by a scheduled check on
// GitHub, which emails the owner when the answer is no.
export const ENOUGH = { sol: 100_000_000, usdc: 500_000n, quietMs: 10 * 60_000 };

/**
 * sol():   what the fee wallet holds
 * usdc:    one function for each home chain, for what the job's wallet holds there
 * heard(): when the return job last finished reading the chain, in milliseconds
 */
export function health({ sol, usdc = {}, heard, clock = Date.now, keepMs = 60_000 }) {
  let last, at = -Infinity;
  const ask = async (work, good) => { try { return good(await work()) ? "ok" : "low"; } catch { return "unknown"; } };
  const look = async () => {
    const parts = {
      feeWallet: await ask(sol, (n) => n >= ENOUGH.sol),
      ...Object.fromEntries(await Promise.all(Object.entries(usdc).map(async ([name, read]) => [`delivery${name}`, await ask(read, (n) => n >= ENOUGH.usdc)]))),
      ...(heard && { returnJob: (await ask(heard, (t) => clock() - t < ENOUGH.quietMs)).replace("low", "stopped") }),
    };
    return { ok: Object.values(parts).every((v) => v === "ok"), ...parts };
  };
  // Kept for a minute, so visitors cannot use it to flood the chains.
  return () => {
    if (clock() - at >= keepMs) [last, at] = [look(), clock()];
    return last;
  };
}
