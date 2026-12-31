// Sends a Solana transaction at most once, even if the program is stopped and
// started again. The signature is saved before anything is sent, and a new
// transaction is made only when the old one can no longer land.
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * `sent` holds the saved record under `name`, and `save` writes it to disk.
 * `build` returns a signed transaction: { signature, lastValidBlockHeight, raw }.
 */
export async function sendOnce({ conn, sent, save, name, build, gapMs = 2000 }) {
  // "landed", "failed", or "expired" once it is certain. Never a guess.
  const outcome = async ({ signature, lastValidBlockHeight }, raw) => {
    for (;;) {
      try {
        // The height is read first, so a transaction that lands in between is
        // still seen by the status check that follows.
        const height = await conn.getBlockHeight("finalized");
        const { value: [status] } = await conn.getSignatureStatuses([signature], { searchTransactionHistory: true });
        if (status?.err) return "failed";
        if (status && status.confirmationStatus !== "processed") return "landed";
        if (!status && height > lastValidBlockHeight) return "expired";
        if (raw) await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
      } catch {
        // The node did not answer. The outcome is still unknown, so keep asking.
      }
      await pause(gapMs);
    }
  };

  if (sent[name]) {
    const before = await outcome(sent[name]);
    if (before === "landed") return sent[name].signature;
    delete sent[name];
    save();
  }
  const { raw, ...record } = await build();
  sent[name] = record;
  save();
  // The node tries it out first and refuses it here if it would fail.
  try {
    await conn.sendRawTransaction(raw, { maxRetries: 0 });
  } catch (error) {
    if (error.logs || /simulation failed/i.test(error.message ?? "")) {
      delete sent[name];
      save();
      throw new Error(`Solana refused the ${name} transaction, and nothing was sent: ${error.message}`);
    }
  }
  const result = await outcome(record, raw);
  if (result === "landed") return record.signature;
  delete sent[name];
  save();
  throw new Error(`the ${name} transaction ${result === "failed" ? "failed" : "was never accepted"}, so no money moved. Run this again`);
}
