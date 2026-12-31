// One round of the job: send due vaults home, then make sure every return ever
// made, by us or by a stranger, was really delivered.
//
// The job holds no power over any vault. The chains are the source of truth and
// `state` is only a bookmark, so losing it costs time and nothing else.
import { PATIENCE_SECONDS, decideDelivery, decideReturn, retryDelay } from "./decide.mjs";

/** Only transactions that carry no transfer at all are ever dropped this way. */
const GIVE_UP_SECONDS = 7 * 24 * 3600;

export const newState = () => ({ cursor: null, pending: {} });

/**
 * solana: now(), vaults(), returnHome(vault, fee), returnsSince(cursor)
 * circle: quote(chain), messages(signature), null when Circle has not seen it
 * home:   received(chain, nonce), deliver(chain, message, attestation, nonce)
 */
export async function runRound({ solana, circle, home, state, save, log }) {
  const now = await solana.now();
  const vaults = await solana.vaults();
  const quotes = new Map();
  const quoteFor = (chain) => {
    if (!quotes.has(chain)) quotes.set(chain, circle.quote(chain));
    return quotes.get(chain);
  };

  for (const vault of vaults) {
    // Skip the fee lookup for vaults that cannot be returned yet.
    if (vault.balance === 0n || now < vault.returnAt) continue;
    await attempt(log, "return", { vault: vault.address }, async () => {
      const choice = decideReturn({ ...vault, now, quote: await quoteFor(vault.chain) });
      if (choice.act !== "return") return log(choice.act, { vault: vault.address, why: choice.why });
      const tx = await solana.returnHome(vault, choice.fee);
      log("returned", { vault: vault.address, amount: vault.balance, fee: choice.fee, tx });
    });
  }

  // Reading history back, rather than remembering our own returns, is what
  // catches a stranger's return with a fee Circle will not accept.
  await attempt(log, "history", {}, async () => {
    const found = await solana.returnsSince(state.cursor);
    for (const { signature, time } of found.returns) state.pending[signature] ??= { time, failures: 0, retryAt: 0 };
    state.cursor = found.cursor;
    await save(state);
  });

  const known = new Map(vaults.map((v) => [v.address, v]));
  for (const [signature, entry] of Object.entries(state.pending)) {
    if (now < entry.retryAt) continue;
    const ok = await attempt(log, "delivery", { signature }, async () => {
      if (await settle({ circle, home, log, known, signature, age: now - entry.time })) delete state.pending[signature];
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
async function settle({ circle, home, log, known, signature, age }) {
  const messages = await circle.messages(signature);
  if (!messages && age > GIVE_UP_SECONDS) {
    log("leave", { signature, why: "Circle has never seen a transfer in it" });
    return true;
  }
  if (!messages) {
    log("wait", { signature, why: "Circle has not seen it yet" });
    return false;
  }
  let finished = true;
  for (const m of messages) {
    // Circle leaves out the details until it has signed.
    if (!m.sender) {
      log("wait", { signature, why: "Circle has not signed it yet" });
      finished = false;
      continue;
    }
    const vault = known.get(m.sender);
    // A node that is behind may not list a new vault yet.
    if (!vault && age < PATIENCE_SECONDS) {
      finished = false;
      continue;
    }
    // A transaction can carry other people's transfers. Those are not ours to
    // pay for.
    if (!vault || vault.chain !== m.chain || vault.home.toLowerCase() !== m.recipient.toLowerCase()) continue;
    const received = await home.received(m.chain, m.nonce);
    const choice = decideDelivery({ ...m, received, age });
    const about = { vault: m.sender, signature, amount: m.amount };
    if (choice.act === "done") {
      log("home", { ...about, tx: m.forwardTx });
    } else if (choice.act === "leave") {
      log("leave", { ...about, why: choice.why });
    } else if (choice.act === "wait") {
      log("wait", { ...about, why: choice.why });
      finished = false;
    } else {
      const tx = await home.deliver(m.chain, m.message, m.attestation, m.nonce);
      // Only the home chain can say it arrived.
      if (!(await home.received(m.chain, m.nonce))) throw new Error(`delivery ${tx} did not register`);
      log("delivered", { ...about, reason: m.forwardError ?? "Circle took too long", tx });
    }
  }
  return finished;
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
