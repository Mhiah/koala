// Vibed's sandbox: test cards that cannot pay in real shops. A live key is
// refused, so the website can never make a real card or a real charge.
export function vibedSandbox({ key, url = "https://vibed.cards/api/v1", fetch = globalThis.fetch }) {
  if (!/^vbd_test_/.test(key ?? "")) throw new Error("the website needs a Vibed test key, which starts with vbd_test_");
  const send = async (path, { body, retryKey } = {}) => {
    const res = await fetch(url + path, { method: body ? "POST" : "GET", signal: AbortSignal.timeout(20_000), body: body && JSON.stringify(body),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(retryKey && { "idempotency-key": retryKey }) } });
    const reply = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`Vibed answered ${res.status} ${reply?.error?.code ?? ""}`.trim());
    return reply;
  };
  // One request at a time. Seen on 1 January 2027: when two overlapped, the
  // sandbox sometimes answered that a change was made and then lost it.
  let line = Promise.resolve(), waiting = 0;
  const call = (...request) => {
    waiting += 1;
    const mine = line.then(() => send(...request)).finally(() => { waiting -= 1; });
    line = mine.catch(() => {});
    return mine;
  };
  const card = (id) => `/cards/${encodeURIComponent(id)}`;
  let prices, readAt = 0;
  return {
    /** How many requests are not answered yet. */
    waiting: () => waiting,
    async pricing() {
      if (Date.now() - readAt > 60_000) [prices, readAt] = [await call("/pricing"), Date.now()];
      return prices;
    },
    // Asked for by owner, then checked again here in case the filter is ignored.
    cards: async (owner) => ((await call(`/cards?client_ref=${encodeURIComponent(owner)}`))?.data ?? []).filter((c) => c.client_ref === owner),
    card: async (id) => { const r = await call(card(id)); return r.card ?? r; },
    purchases: async (id) => (await call(`${card(id)}/transactions`))?.data ?? [],
    reveal: async (id) => { const r = await call(`${card(id)}?reveal=true`); return r.card ?? r; },
    freeze: (id, on) => call(`${card(id)}/${on ? "freeze" : "unfreeze"}`, { body: {}, retryKey: crypto.randomUUID() }),
    askForPayment: (retryKey, { owner, load, card: id }) => call("/payments", { retryKey, body: {
      ...(id ? { type: "topup", card_id: id } : { type: "card", card_type: "online" }), amount_usd: load, client_ref: owner } }),
    payment: (id) => call(`/payments/${encodeURIComponent(id)}`),
    pretendToPay: (id) => call(`/sandbox/payments/${encodeURIComponent(id)}/pay`, { body: {}, retryKey: `pay-${id}` }),
    pretendPurchase: (id, usd, merchant) => call(`/sandbox${card(id)}/transactions`, { body: { amount_usd: usd, merchant, outcome: "approved" }, retryKey: crypto.randomUUID() }),
  };
}
