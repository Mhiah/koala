// Vibed's Cards API: asks for a price and a one-time address, and follows the
// payment. It never asks for card numbers.
const usdc = (usd) => BigInt(Math.round(usd * 1e6));
/** The most the run will pay for the card and its first $5: 15.60 USDC. */
export const MOST = 15_600_000n;

/** What an online card with this much on it costs, from Vibed's live price list. */
export function onlineCardPrice(pricing, load) {
  const p = pricing?.online_card;
  const parts = [p?.card_issue_usd, p?.topup_fee_percent, p?.topup_fixed_fee_usd];
  if (!parts.every((n) => typeof n === "number" && n >= 0)) throw new Error("Vibed's price list was not understood");
  if (p.topup_min_usd > load) throw new Error(`Vibed's smallest load is now $${p.topup_min_usd}`);
  return usdc(p.card_issue_usd + load * (1 + p.topup_fee_percent / 100) + p.topup_fixed_fee_usd);
}

/** Refuses anything that is not exactly the payment that was asked for. */
export function readPayment(reply, { price, now, live }) {
  const amount = typeof reply?.pay_amount === "number" ? usdc(reply.pay_amount) : 0n;
  const wrong =
    typeof reply?.id !== "string" ? "it has no id"
    : live && reply.livemode === false ? "it is a sandbox payment"
    : reply.pay_network !== "solana" || reply.pay_currency !== "USDC" ? "it is not USDC on Solana"
    : !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(reply.pay_address ?? "") ? "it has no Solana address"
    : reply.status !== "waiting" ? `its status is ${reply.status}`
    : amount <= 0n || amount > MOST ? `it asks for ${reply.pay_amount} USDC`
    // A cent of rounding is fine. Anything more is a price nobody agreed to.
    : amount > price + 10_000n || amount < price - 10_000n ? `it asks for ${reply.pay_amount} USDC, not the listed ${Number(price) / 1e6}`
    : !(Date.parse(reply.expires_at) > now + 15 * 60_000) ? "it expires too soon"
    : null;
  if (wrong) throw new Error(`Vibed's payment request was refused: ${wrong}`);
  return { id: reply.id, address: reply.pay_address, amount, expiresAt: reply.expires_at };
}

export function vibedSide({ key, url = "https://vibed.cards/api/v1", fetch = globalThis.fetch }) {
  const call = async (path, options = {}) => {
    const res = await fetch(url + path, { ...options, signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...options.headers } });
    const reply = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`Vibed answered ${res.status} ${reply?.error?.code ?? ""} ${reply?.error?.message ?? ""}`.trim());
    return reply;
  };
  return {
    pricing: () => call("/pricing"),
    // The price list is public. This needs a working key.
    checkKey: () => call("/balance"),
    // The same key gets the same payment back, so a retry never makes a second.
    askForPayment: (retryKey, load) => call("/payments", { method: "POST", headers: { "idempotency-key": retryKey },
      body: JSON.stringify({ type: "card", card_type: "online", amount_usd: load }) }),
    payment: (id) => call(`/payments/${encodeURIComponent(id)}`),
  };
}
