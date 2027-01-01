// A stand-in for Vibed's sandbox, written from its public docs. It proves how
// our code behaves, not how Vibed does. Run it alone to serve it on a port:
//
//   node tests/pretend-vibed.mjs 8799
import http from "node:http";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

export const PRICES = { online_card: { card_issue_usd: 10.05, topup_fee_percent: 3.8, topup_fixed_fee_usd: 0.1, topup_min_usd: 5 } };

export function pretendVibed({ livemode = false, payStatus = "completed" } = {}) {
  const cards = [], payments = new Map(), byKey = new Map(), calls = [];
  const world = { cards, payments, calls, livemode, payStatus, down: false };
  const handle = (method, path, body, key) => {
    const url = new URL(path, "http://vibed"), p = url.pathname.replace(/^\/api\/v1/, "");
    calls.push(`${method} ${p}`);
    if (world.down) return [503, { error: { code: "UNAVAILABLE" } }];
    if (key && byKey.has(key)) return [200, payments.get(byKey.get(key)) ?? {}];
    if (p === "/pricing") return [200, PRICES];
    if (p === "/payments" && method === "POST") {
      const id = `pay_${payments.size + 1}`;
      payments.set(id, { id, livemode: world.livemode, status: "waiting", ...body });
      if (key) byKey.set(key, id);
      return [201, payments.get(id)];
    }
    let m;
    if ((m = /^\/payments\/(\w+)$/.exec(p))) return payments.has(m[1]) ? [200, payments.get(m[1])] : [404, {}];
    if ((m = /^\/sandbox\/payments\/(\w+)\/pay$/.exec(p))) {
      const pay = payments.get(m[1]);
      if (pay.status !== "waiting") return [409, { error: { code: "ALREADY_PAID" } }];
      pay.status = world.payStatus;
      if (pay.status !== "completed") return [200, pay];
      if (pay.type === "card") cards.unshift({ id: `pp_test_${cards.length + 1}`, status: "active", client_ref: pay.client_ref, last4: "7101", expiry: "12/29", balance_usd: pay.amount_usd, frozen: false, bought: [] });
      else cards.find((c) => c.id === pay.card_id).balance_usd += pay.amount_usd;
      // Seen in the real sandbox: a load is listed with the purchases, as a positive amount.
      (cards.find((c) => c.id === pay.card_id) ?? cards[0]).bought.unshift({ id: randomUUID(), description: "Top up", amount_usd: pay.amount_usd, type: "topup", status: "success", date: new Date().toISOString() });
      return [200, pay];
    }
    if (p === "/cards") return [200, { data: cards.filter((c) => c.client_ref === url.searchParams.get("client_ref")).map(({ bought, ...c }) => c) }];
    if ((m = /^\/(sandbox\/)?cards\/(\w+)(?:\/(\w+))?$/.exec(p))) {
      const card = cards.find((c) => c.id === m[2]);
      if (!card) return [404, { error: { code: "CARD_NOT_FOUND" } }];
      // Seen in the real sandbox: a frozen card refuses by itself, and lists it.
      if (m[1] && card.frozen) body.outcome = "declined";
      if (m[1]) { if (body.outcome === "approved") card.balance_usd -= body.amount_usd; card.bought.unshift({ id: randomUUID(), description: body.merchant, amount_usd: -body.amount_usd, type: "purchase", status: body.outcome === "approved" ? "success" : "declined", date: new Date().toISOString() }); return [200, {}]; }
      if (m[3] === "transactions") return [200, { data: card.bought }];
      if (m[3]) { card.frozen = m[3] === "freeze"; return [200, { id: card.id }]; }
      const { bought, ...shown } = card;
      return [200, url.searchParams.has("reveal") ? { ...shown, number: "4000000000007101", cvv: "123" } : shown];
    }
    return [404, {}];
  };
  world.fetch = async (url, { method = "GET", body, headers = {} } = {}) => {
    const [status, reply] = handle(method, url.replace(/^https?:\/\/[^/]+/, ""), body && JSON.parse(body), headers["idempotency-key"]);
    return { ok: status < 300, status, json: async () => structuredClone(reply) };
  };
  world.handle = handle;
  return world;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const world = pretendVibed();
  http.createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    const [status, reply] = world.handle(req.method, req.url, text && JSON.parse(text), req.headers["idempotency-key"]);
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply));
  }).listen(Number(process.argv[2] ?? 8799), "127.0.0.1");
}
