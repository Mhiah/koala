// Circle's public API: the price of delivery, and the state of each transfer.
const SOLANA = 5;

export function circleSide({ net, fetch = globalThis.fetch }) {
  const get = async (path) => {
    const res = await fetch(`${net.circleApi}${path}`, { signal: AbortSignal.timeout(15_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Circle API returned ${res.status}`);
    return res.json();
  };
  return {
    async quote(chain) {
      const fees = await get(`/burn/USDC/fees/${SOLANA}/${chain}?forward=true`);
      const high = fees?.find?.((f) => f.finalityThreshold === 2000)?.forwardFee?.high;
      if (!Number.isSafeInteger(high) || high <= 0) throw new Error("Circle's fee quote was not understood");
      return BigInt(high);
    },

    /** What Circle charges to bring USDC from `chain` into a vault. */
    async depositQuote(chain) {
      const fees = await get(`/burn/USDC/fees/${chain}/${SOLANA}?forward=true`);
      const fast = fees?.find?.((f) => f.finalityThreshold === 1000);
      const forward = fast?.forwardFee?.high;
      if (!Number.isSafeInteger(forward) || forward <= 0 || !(fast.minimumFee >= 0)) throw new Error("Circle's fee quote was not understood");
      return { forward, basisPoints: fast.minimumFee };
    },

    async messages(signature) {
      const reply = await get(`/messages/${SOLANA}?transactionHash=${signature}`);
      if (!reply?.messages?.length) return null;
      return reply.messages.map((m) => {
        const body = m.decodedMessage?.decodedMessageBody;
        if (!body) return { status: m.status };
        return {
          status: m.status,
          forwardState: m.forwardState,
          forwardError: m.forwardErrorCode,
          forwardTx: m.forwardTxHash,
          nonce: m.eventNonce,
          chain: Number(m.decodedMessage.destinationDomain),
          sender: body.messageSender,
          recipient: body.mintRecipient,
          amount: BigInt(body.amount),
          message: m.message,
          attestation: m.attestation,
        };
      });
    },
  };
}
