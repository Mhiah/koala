import assert from "node:assert/strict";
import { test } from "node:test";
import { sendOnce } from "../src/once.mjs";
import { onlineCardPrice, readPayment, vibedSide } from "../src/vibed.mjs";

// The example price list in Vibed's public API reference.
const PRICES = { card_issue_usd: 20.1, online_card: { card_issue_usd: 10.05, topup_fee_percent: 3.8, topup_fixed_fee_usd: 0.1, topup_min_usd: 5 } };
const NOW = Date.parse("2026-12-31T12:00:00Z");
const GOOD = { id: "8c1e", status: "waiting", pay_amount: 15.34, pay_currency: "USDC", pay_network: "solana",
  pay_address: "3Ttj2zmcur8raLMKfUL2k68H4gJW8naHxgRDSViZP9FF", expires_at: "2027-01-01T12:00:00Z" };
const read = (change) => readPayment({ ...GOOD, ...change }, { price: 15_340_000n, now: NOW, live: true });

test("an online card with $5 on it costs 15.34 USDC at the published prices", () => {
  assert.equal(onlineCardPrice(PRICES, 5), 15_340_000n);
  assert.throws(() => onlineCardPrice({}, 5), /not understood/);
  assert.throws(() => onlineCardPrice({ online_card: { ...PRICES.online_card, topup_min_usd: 9 } }, 5), /smallest load/);
});

test("only the exact payment that was asked for is accepted", () => {
  assert.deepEqual(read({}), { id: "8c1e", address: GOOD.pay_address, amount: 15_340_000n, expiresAt: GOOD.expires_at });
  for (const [change, why] of [
    [{ id: undefined }, /no id/], [{ livemode: false }, /sandbox/], [{ pay_network: "base" }, /not USDC on Solana/],
    [{ pay_currency: "USDT" }, /not USDC on Solana/], [{ pay_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }, /no Solana address/],
    [{ pay_address: undefined }, /no Solana address/], [{ status: "paid" }, /status is paid/], [{ pay_amount: 0 }, /asks for 0/],
    [{ pay_amount: "15.34" }, /asks for/], [{ pay_amount: 15.61 }, /asks for 15.61 USDC$/], [{ pay_amount: 15.36 }, /not the listed/],
    [{ pay_amount: 15.32 }, /not the listed/], [{ expires_at: "2026-12-31T12:14:00Z" }, /expires too soon/], [{ expires_at: undefined }, /expires too soon/],
  ]) assert.throws(() => read(change), why, JSON.stringify(change));
});

test("a retry reuses its key, and an error never shows the API key", async () => {
  const calls = [];
  const vibed = vibedSide({ key: "vbd_live_secret", fetch: async (url, options) => {
    calls.push({ url, ...options });
    return { ok: false, status: 401, json: async () => ({ error: { code: "UNAUTHORIZED", message: "bad key" } }) };
  } });
  await assert.rejects(vibed.askForPayment("same", 5), (e) => /401 UNAUTHORIZED/.test(e.message) && !e.message.includes("secret"));
  await assert.rejects(vibed.checkKey(), /401/);
  assert.match(calls[1].url, /\/balance$/);
  assert.equal(calls[0].headers["idempotency-key"], "same");
  assert.deepEqual(JSON.parse(calls[0].body), { type: "card", card_type: "online", amount_usd: 5 });
});

// A pretend Solana node. `statuses` and `heights` are read one per check, and
// the last one repeats.
const node = ({ statuses = [null], heights = [1], refuse } = {}) => {
  const log = { sends: 0 };
  const next = (list) => { const v = list.length > 1 ? list.shift() : list[0]; if (v instanceof Error) throw v; return v; };
  return { log, conn: {
    getBlockHeight: async () => next(heights),
    getSignatureStatuses: async () => ({ value: [next(statuses)] }),
    sendRawTransaction: async () => { log.sends++; if (refuse) throw refuse; },
  } };
};
const LANDED = { confirmationStatus: "confirmed", err: null };
const run = async (conn, sent) => {
  const saved = [];
  let built = 0;
  const result = await sendOnce({ conn, sent, name: "pay", gapMs: 0, save: () => saved.push(structuredClone(sent)),
    build: async () => ({ signature: `new${++built}`, lastValidBlockHeight: 10, raw: "bytes" }) }).catch((error) => error);
  return { result, saved, built };
};

test("the signature is saved before anything is sent", async () => {
  const { conn } = node({ statuses: [LANDED] });
  const sent = {};
  const original = conn.sendRawTransaction;
  conn.sendRawTransaction = async () => { assert.equal(sent.pay.signature, "new1"); return original(); };
  const { result, saved } = await run(conn, sent);
  assert.equal(result, "new1");
  assert.equal(saved[0].pay.signature, "new1");
});

test("after a restart, a payment that landed is never sent again", async () => {
  const { conn, log } = node({ statuses: [LANDED], heights: [999] });
  const { result, built } = await run(conn, { pay: { signature: "old", lastValidBlockHeight: 10 } });
  assert.equal(result, "old");
  assert.equal(built + log.sends, 0);
});

test("after a restart, an unknown payment is waited for, not repeated", async () => {
  // Not seen, then the node fails, then it is only processed, then it lands.
  const { conn, log } = node({ statuses: [null, new Error("429"), { confirmationStatus: "processed", err: null }, LANDED], heights: [5, 6, 99, 99] });
  const { result, built } = await run(conn, { pay: { signature: "old", lastValidBlockHeight: 10 } });
  assert.equal(result, "old");
  assert.equal(built + log.sends, 0);
});

test("a new payment is made only once the old one can no longer land", async () => {
  const { conn } = node({ statuses: [null, null, LANDED], heights: [10, 11, 12] });
  const { result, built } = await run(conn, { pay: { signature: "old", lastValidBlockHeight: 10 } });
  assert.equal(result, "new1");
  assert.equal(built, 1);
});

test("a refused or failed payment is reported and cleared", async () => {
  const refused = node({ refuse: Object.assign(new Error("Simulation failed"), { logs: [] }) });
  const a = {};
  assert.match((await run(refused.conn, a)).result.message, /nothing was sent/);
  assert.deepEqual(a, {});
  const failed = node({ statuses: [{ err: { InstructionError: [0, {}] }, confirmationStatus: "confirmed" }] });
  const b = {};
  assert.match((await run(failed.conn, b)).result.message, /failed, so no money moved/);
  assert.deepEqual(b, {});
});

test("losing the connection while sending does not count as a refusal", async () => {
  const { conn } = node({ statuses: [null, LANDED], heights: [5], refuse: new Error("fetch failed") });
  assert.equal((await run(conn, {})).result, "new1");
});
