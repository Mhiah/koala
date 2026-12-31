// One round of the job: send due vaults home, then make sure every return ever
// made, by us or by a stranger, was really delivered.
//
// The job holds no power over any vault. The chains are the source of truth and
// `state` is only a bookmark, so losing it costs time and nothing else.
import { LIMITS, PATIENCE_SECONDS, decideDelivery, decideReturn, forgettable, nextAllowed, retryDelay } from "./decide.mjs";

/** Only transactions that carry no transfer at all are ever dropped this way. */
const GIVE_UP_SECONDS = 7 * 24 * 3600;

export const newState = () => ({ cursor: null, pending: {}, paid: {} });

/**
 * solana: me, now(), vaults(), returnHome(vault, fee), returnsSince(cursor),
 *         which may stop early with complete: false
 * circle: quote(chain), messages(signature), null when Circle has not seen it
 * home:   received(chain, nonce), deliver(chain, message, attestation, nonce)
 */
export async function runRound({ solana, circle, home, state, save, log, limits = LIMITS }) {
  const now = await solana.now();
  const vaults = await solana.vaults();
  forgetOldPayments(state, now);
  const quotes = new Map();
  const quoteFor = (chain) => {
    if (!quotes.has(chain)) quotes.set(chain, circle.quote(chain));
    return quotes.get(chain);
  };

  // Reading history back, rather than remembering our own returns, is what
  // catches a stranger's return with a fee Circle will not accept.
  await attempt(log, "history", {}, async () => {
    const found = await solana.returnsSince(state.cursor);
    for (const { signature, time, payer, accounts } of found.returns) {
      state.pending[signature] ??= { time, failures: 0, retryAt: 0 };
      // Counts returns we paid for but never heard back about.
      if (payer !== solana.me || forgettable(time, now)) continue;
      for (const v of vaults) if (accounts.includes(v.address)) paymentsFor(state, v.address).returns[signature] ??= time;
    }
    state.cursor = found.cursor;
    if (found.complete) state.caughtUp = true;
    else log("wait", { step: "history", why: "still reading" });
    await save(state);
  });

  const largestFirst = [...vaults].sort((a, b) => (a.balance < b.balance ? 1 : a.balance > b.balance ? -1 : 0));
  for (const vault of largestFirst) {
    // Until history has been read once, today's payments are unknown.
    if (!state.caughtUp) break;
    // Skip the fee lookup for vaults that cannot be returned yet.
    if (vault.balance === 0n || now < vault.returnAt) continue;
    await attempt(log, "return", { vault: vault.address }, async () => {
      const choice = decideReturn({ ...vault, now, quote: await quoteFor(vault.chain) });
      if (choice.act !== "return") return log(choice.act, { vault: vault.address, why: choice.why });
      const paid = paymentsFor(state, vault.address);
      const allowed = nextAllowed({ vault: Object.values(paid.returns), all: allPayments(state, "returns"), amount: vault.balance, now, limits });
      if (allowed > now) {
        // Said once, not every minute.
        if (paid.told !== allowed) log("limit", { vault: vault.address, amount: vault.balance, until: allowed });
        paid.told = allowed;
        return;
      }
      const tx = await solana.returnHome(vault, choice.fee);
      paid.returns[tx] = now;
      await save(state);
      log("returned", { vault: vault.address, amount: vault.balance, fee: choice.fee, tx });
    });
  }

  const known = new Map(vaults.map((v) => [v.address, v]));
  // Largest first, so small transfers cannot use up a vault's daily limit while
  // a large one waits.
  const size = ([, entry]) => entry.amount ?? Infinity;
  const queue = Object.entries(state.pending).sort((a, b) => (size(a) === size(b) ? 0 : size(b) - size(a)));
  for (const [signature, entry] of queue) {
    if (now < entry.retryAt) continue;
    const ok = await attempt(log, "delivery", { signature }, async () => {
      if (await settle({ circle, home, log, known, signature, entry, state, save, now, limits })) delete state.pending[signature];
    });
    if (!ok) {
      entry.failures += 1;
      entry.retryAt = now + retryDelay(entry.failures);
    }
    await save(state);
  }
  return { due: vaults.filter((v) => v.balance > 0n && now >= v.returnAt).length, pending: Object.keys(state.pending).length };
}

/** True once nothing in this transaction needs watching any more. */
async function settle({ circle, entry, signature, log, now, ...rest }) {
  const age = now - entry.time;
  const messages = await circle.messages(signature);
  if (!messages && age > GIVE_UP_SECONDS) {
    log("leave", { signature, why: "Circle has never seen a transfer in it" });
    return true;
  }
  if (!messages) {
    log("wait", { signature, why: "Circle has not seen it yet" });
    return false;
  }
  // One transaction can carry several people's returns. Each is handled alone,
  // so nobody can hold up someone else's by bundling a bad one with it.
  let next = Infinity, failure;
  for (const m of messages) {
    try {
      next = Math.min(next, await settleOne({ m, age, signature, entry, log, now, ...rest }));
    } catch (error) {
      failure ??= error;
    }
  }
  // Look again next round if anything is moving, even if something else failed.
  if (next <= now) {
    if (failure) log("error", { step: "delivery", signature, message: describe(failure) });
    return false;
  }
  if (failure) throw failure;
  if (next === Infinity) return true;
  entry.retryAt = next;
  return false;
}

/** When to look at this transfer again, or Infinity once it is finished. */
async function settleOne({ m, age, signature, entry, home, log, known, state, save, now, limits }) {
  // Circle leaves out the details until it has signed.
  if (!m.sender) {
    log("wait", { signature, why: "Circle has not signed it yet" });
    return now;
  }
  const vault = known.get(m.sender);
  // A node that is behind may not list a new vault yet.
  if (!vault && age < PATIENCE_SECONDS) return now;
  // Other people's transfers are not ours to pay for.
  if (!vault || vault.chain !== m.chain || vault.home.toLowerCase() !== m.recipient.toLowerCase()) return Infinity;
  const received = await home.received(m.chain, m.nonce);
  const choice = decideDelivery({ ...m, received, age });
  const about = { vault: m.sender, signature, amount: m.amount };
  if (choice.act === "done") {
    // Said once, even while something else in the transaction is waiting.
    if (!entry.home?.includes(m.nonce)) log("home", { ...about, tx: m.forwardTx });
    entry.home = [...new Set([...(entry.home ?? []), m.nonce])];
    return Infinity;
  }
  if (choice.act === "leave") {
    log("leave", { ...about, why: choice.why });
    return Infinity;
  }
  if (choice.act === "wait") {
    log("wait", { ...about, why: choice.why });
    return now;
  }
  // Trying the same transfer again does not count twice: it can only land once.
  const { deliveries } = paymentsFor(state, m.sender);
  const allowed = m.nonce in deliveries ? now
    : nextAllowed({ vault: Object.values(deliveries), all: allPayments(state, "deliveries"), amount: m.amount, now, limits });
  if (allowed > now) {
    entry.amount = Math.max(entry.amount ?? 0, Number(m.amount));
    log("limit", { ...about, until: allowed });
    return allowed;
  }
  // Counted first, in case it lands and we never hear back.
  deliveries[m.nonce] = now;
  await save(state);
  const tx = await home.deliver(m.chain, m.message, m.attestation, m.nonce);
  // Only the home chain can say it arrived.
  if (!(await home.received(m.chain, m.nonce))) throw new Error(`delivery ${tx} did not register`);
  log("delivered", { ...about, reason: m.forwardError ?? "Circle took too long", tx });
  entry.home = [...(entry.home ?? []), m.nonce];
  return Infinity;
}

function paymentsFor(state, vault) {
  state.paid ??= {};
  return (state.paid[vault] ??= { returns: {}, deliveries: {} });
}

const allPayments = (state, kind) => Object.values(state.paid ?? {}).flatMap((paid) => Object.values(paid[kind]));

function forgetOldPayments(state, now) {
  for (const [vault, paid] of Object.entries(state.paid ?? {})) {
    for (const kind of [paid.returns, paid.deliveries])
      for (const [id, time] of Object.entries(kind)) if (forgettable(time, now)) delete kind[id];
    if (!Object.keys(paid.returns).length && !Object.keys(paid.deliveries).length && !(paid.told > now)) delete state.paid[vault];
  }
}

/** Runs one piece of work. A failure is logged and never stops the others. */
async function attempt(log, step, about, work) {
  try {
    await work();
    return true;
  } catch (error) {
    log("error", { step, ...about, message: describe(error) });
    return false;
  }
}

/** One short line. Web addresses are removed because they can hold API keys. */
export const describe = (error) =>
  [error?.shortMessage ?? error?.message ?? String(error), error?.details].filter(Boolean).join(" ").split("\n")[0].replace(/\w+:\/\/\S+/g, "[address]").slice(0, 300);
