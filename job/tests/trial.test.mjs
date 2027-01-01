// The demo's real sandbox cards, and the updates Vibed sends by itself.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { website } from "../app/http.mjs";
import { vibedSandbox } from "../app/sandbox.mjs";
import { service } from "../app/service.mjs";
import { signIn } from "../app/signin.mjs";
import { trials, TRIALS } from "../app/trial.mjs";
import { updates } from "../app/updates.mjs";
import { devnet as net } from "../src/networks.mjs";
import { Keypair } from "@solana/web3.js";
import { pretendVibed } from "./pretend-vibed.mjs";

// The pages listen for wallets as they load, which Node has no window for.
globalThis.addEventListener ??= () => {};
globalThis.dispatchEvent ??= () => {};
const { demo, koala } = await import("../../web/demo.js");

const ME = "a".repeat(32), OTHER = "b".repeat(32), SECRET = "whsec_0123456789abcdef";
function world(options) {
  const fake = pretendVibed(options), w = { fake, time: Date.parse("2027-01-02T10:00:00Z"), state: {}, heard: null };
  const vibed = vibedSandbox({ key: "vbd_test_x", url: "https://vibed.test", fetch: (...a) => fake.fetch(...a) });
  w.app = service({ net, conn: {}, sponsor: Keypair.generate(), circle: {}, homes: {}, vibed, heard: (id) => w.heard?.about(id) ?? null, state: w.state, save: () => {}, clock: () => w.time });
  w.trial = trials({ vibed, app: w.app, clock: () => w.time, wait: async () => {} });
  w.load = (order = 1, load = 20, token = ME, from = "203.0.113.1") => w.trial.load({ token, order, load, from });
  return w;
}

test("the demo's card is made once in Vibed's sandbox, loaded again, and is nobody else's", async () => {
  const w = world(), card = await w.load();
  assert.deepEqual([card.id, card.balance, card.last4], ["pp_test_1", 20e6, "7101"]);
  // The answer was lost, so the browser asks for the same order again.
  assert.equal((await w.load()).balance, 20e6);
  assert.equal((await w.load(2, 10)).balance, 30e6);
  assert.equal((await w.load(2, 10)).balance, 30e6);
  assert.deepEqual([w.fake.cards.length, w.fake.payments.size], [1, 2]);
  assert.equal(await w.trial.card({ token: OTHER }), null);
  await assert.rejects(w.trial.details({ token: OTHER, from: "1" }), /do not have a card/);
  assert.equal((await w.trial.details({ token: ME, from: "1" })).number, "4000000000007101");
  // Vibed is told a fingerprint, never the visitor's secret.
  assert.match(w.fake.cards[0].client_ref, /^demo-[0-9a-f]{32}$/);
  assert.ok(!JSON.stringify([w.fake.cards, [...w.fake.payments.values()]]).includes(ME));
});

test("a frozen demo card is refused by Vibed itself, and the refusal is listed", async () => {
  const w = world(), from = "1";
  await w.load();
  assert.equal((await w.trial.freeze({ token: ME, on: true, from })).frozen, true);
  const cold = await w.trial.purchase({ token: ME, from });
  assert.deepEqual([cold.balance, cold.purchases[0].status], [20e6, "declined"]);
  await w.trial.freeze({ token: ME, on: false, from });
  const warm = await w.trial.purchase({ token: ME, from });
  assert.deepEqual([warm.balance, warm.purchases[0].status], [17_500_000, "success"]);
});

test("the demo refuses nonsense, and asks Vibed for nothing", async () => {
  const w = world();
  for (const token of ["", "undefined", "a".repeat(31), "A".repeat(32), `${ME}x`]) await assert.rejects(w.load(1, 20, token), /Start the demo again/);
  for (const order of [0, 51, 1.5, "1", undefined]) await assert.rejects(w.trial.load({ token: ME, order, load: 20, from: "1" }), /Start the demo again/);
  for (const load of [0, 15, 500, "20"]) await assert.rejects(w.load(1, load), /Choose 5, 10 or 20/);
  assert.equal(w.fake.calls.length, 0);
  await assert.rejects(w.load(2), /gone/);
  assert.equal(w.fake.payments.size, 0);
});

test("the demo's cards are limited for a connection and for the day, and a retry is not counted", async () => {
  const w = world(), token = (n) => n.toString(16).padStart(32, "0");
  for (let i = 0; i < TRIALS.loads; i++) { await w.load(1, 5, token(i)); await w.load(1, 5, token(i)); }
  await assert.rejects(w.load(1, 5, token(900)), /all the test cards/);
  for (let i = TRIALS.loads; i < TRIALS.all; i++) await w.load(1, 5, token(i), `198.51.100.${i}`);
  await assert.rejects(w.load(1, 5, token(901), "192.0.2.1"), /all the test cards/);
  assert.equal(w.fake.cards.length, TRIALS.all);
  for (let i = 0; i < TRIALS.presses; i++) await w.trial.freeze({ token: token(0), on: false, from: "9" });
  await assert.rejects(w.trial.freeze({ token: token(0), on: false, from: "9" }), /one connection in a day/);
  await w.trial.freeze({ token: token(0), on: false, from: "10" });
  w.time += 86_400_000;
  await w.load(1, 5, token(902));
  await w.trial.freeze({ token: token(0), on: false, from: "9" });
});

test("a card that was not loaded, or a live one, is never shown as loaded", async () => {
  await assert.rejects(world({ payStatus: "processing" }).load(), /is processing/);
  await assert.rejects(world({ payStatus: "failed" }).load(), /is failed/);
  const live = world({ livemode: true });
  await assert.rejects(live.load(), /live payment/);
  assert.ok(!live.fake.calls.some((c) => c.includes("/sandbox/")));
});

test("Vibed gets one request at a time, since its sandbox loses changes that overlap", async () => {
  const fake = pretendVibed(); let open = 0, most = 0, fail = true;
  const vibed = vibedSandbox({ key: "vbd_test_x", url: "https://vibed.test", fetch: async (...a) => {
    most = Math.max(most, ++open);
    await new Promise((done) => setTimeout(done, 2));
    open -= 1;
    if (fail) { fail = false; throw new Error("lost"); }
    return fake.fetch(...a);
  } });
  // The first one fails, and the rest still go through.
  const all = await Promise.allSettled([vibed.pricing(), ...["a", "b", "c"].map((owner) => vibed.askForPayment(owner, { owner, load: 5 })), vibed.cards("a")]);
  assert.deepEqual([all.map((r) => r.status).join(), most, vibed.waiting()], ["rejected,fulfilled,fulfilled,fulfilled,fulfilled", 1, 0]);
});

test("when Vibed has a long line, the demo steps aside before it asks for anything", async () => {
  let line = TRIALS.line + 1;
  const asked = [], any = (name) => async () => { asked.push(name); return {}; };
  const trial = trials({ vibed: { waiting: () => line }, app: { card: any("card"), cardDetails: any("details"), freeze: any("freeze"), testPurchase: any("purchase") } });
  for (const what of ["load", "card", "details", "freeze", "purchase"]) await assert.rejects(trial[what]({ token: ME, order: 1, load: 5, from: "1" }), /busy/);
  assert.deepEqual(asked, []);
  line = TRIALS.line;
  await trial.card({ token: ME });
  assert.deepEqual(asked, ["card"]);
});

test("the demo asks about its card again only after a while, and keeps the last one if that fails", async () => {
  let down = false;
  const w = world(), t = tab(w, { broken: (what) => down && what === "card" && "before" }), d = await t.open();
  await d.load(20);
  await d.card(); await d.card();
  assert.deepEqual(t.asked, ["load"]);
  w.time += 21_000; down = true;
  assert.equal((await d.card()).balance, 20e6);
  down = false;
  await w.trial.purchase({ token: JSON.parse(t.kept()).token, from: "1" });
  assert.equal((await d.card()).balance, 17_500_000);
});

const sign = (raw, secret = SECRET) => createHmac("sha256", secret).update(raw).digest("hex");
const event = (more = {}) => JSON.stringify({ id: "evt_1", type: "card.transaction", livemode: false, created_at: "2027-01-02T10:00:00Z", data: { card_id: "pp_test_1" }, ...more });

test("only Vibed's own signature is believed", async () => {
  const u = updates({ secret: SECRET, clock: () => Date.parse("2027-01-02T10:00:05Z") }), raw = event();
  for (const bad of [undefined, "", "00", sign(raw, "another secret, also long"), sign(event({ id: "evt_2" })), `${sign(raw)}00`, "z".repeat(64)]) assert.equal(await u.take(Buffer.from(raw), bad), false);
  assert.equal(await u.take(Buffer.from("not json"), sign("not json")), false);
  assert.equal(u.about("pp_test_1"), null);
  assert.equal(await u.take(Buffer.from(raw), sign(raw)), true);
  assert.deepEqual(u.about("pp_test_1"), { what: "was used", time: "2027-01-02T10:00:05.000Z" });
  for (const secret of [undefined, "", "short"]) assert.throws(() => updates({ secret }), /secret/);
});

test("an update is used once, and a real card's or an unknown one is ignored", async () => {
  const paid = [], u = updates({ secret: SECRET, onPayment: async (id) => { paid.push(id); if (paid.length === 1) throw new Error("down"); } });
  const send = (more) => { const raw = event(more); return u.take(Buffer.from(raw), sign(raw)); };
  const payment = { id: "evt_9", type: "payment.completed", data: { payment: { id: "pay_1", card_id: "pp_test_2" } } };
  // Work that failed is done again when Vibed tries again, and then no more.
  await assert.rejects(send(payment), /down/);
  assert.equal(await send(payment), true);
  assert.equal(await send(payment), true);
  assert.deepEqual(paid, ["pay_1", "pay_1"]);
  assert.equal(u.about("pp_test_2").what, "was loaded");
  for (const more of [{ id: "x1", livemode: true }, { id: "x2", type: "constructor" }, { id: "x3", type: "test.ping" }, { id: 7 }, { id: "x4", livemode: undefined }]) assert.equal(await send({ ...more, data: { card_id: "pp_test_3" } }), true);
  assert.equal(u.about("pp_test_3"), null);
});

test("news of a payment finishes that order only, and Vibed is asked again first", async () => {
  const w = world();
  const ask = async (id) => JSON.parse(JSON.stringify(await (await w.fake.fetch("https://vibed.test/payments", { method: "POST", headers: { "idempotency-key": id }, body: JSON.stringify({ type: "card", amount_usd: 5, client_ref: id }) })).json())).id;
  w.state.orders.one = { status: "loading", payment: await ask("one"), load: 5, owner: "one" };
  w.state.orders.two = { status: "loading", payment: await ask("two"), load: 5, owner: "two" };
  w.fake.down = true;
  await assert.rejects(w.app.paymentHeard(w.state.orders.one.payment));
  assert.equal(w.state.orders.one.status, "loading");
  w.fake.down = false;
  await w.app.paymentHeard(w.state.orders.one.payment);
  await w.app.paymentHeard("pay_unknown");
  assert.deepEqual([w.state.orders.one.status, w.state.orders.two.status], ["done", "loading"]);
});

test("the server passes both on: the demo for browsers, the updates for Vibed", async () => {
  const w = world();
  w.heard = updates({ secret: SECRET });
  const serve = async (options, work) => {
    const server = website({ app: w.app, about: {}, vaultView: null, signin: signIn(), root: fileURLToPath(new URL("../../web", import.meta.url)), ...options });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${server.address().port}`;
    try { await work((path, body, headers = { origin: url }) => fetch(url + path, { method: "POST", headers, body })); } finally { server.close(); server.closeAllConnections(); }
  };
  await serve({ trial: w.trial, updates: w.heard }, async (post) => {
    const made = await post("/api/trial/load", JSON.stringify({ token: ME, order: 1, load: 20, from: "pretend" }));
    assert.deepEqual([made.status, (await made.json()).update], [200, null]);
    assert.equal((await post("/api/trial/load", JSON.stringify({ token: ME, order: 1, load: 20 }), { origin: "https://evil.test" })).status, 403);
    const raw = event({ note: "é, as bytes" });
    assert.equal((await post("/api/vibed", raw, { "x-vibed-signature": sign(raw) })).status, 200);
    assert.equal((await post("/api/vibed", raw, { "x-vibed-signature": sign("other") })).status, 401);
    assert.equal((await post("/api/vibed", "x".repeat(20_000), {})).status, 400);
    assert.equal((await (await post("/api/trial/card", JSON.stringify({ token: ME }))).json()).update.what, "was used");
  });
  // Whatever a browser claims, its limit is counted for the connection it came from.
  const from = [];
  await serve({ trial: { card: async (b) => { from.push(b.from); return null; } } }, async (post) => { for (const claim of ["pretend", "other"]) await post("/api/trial/card", JSON.stringify({ token: ME, from: claim })); });
  assert.deepEqual(from.map((ip) => ip.replace("::ffff:", "")), ["127.0.0.1", "127.0.0.1"]);
  await serve({}, async (post) => {
    assert.equal((await post("/api/trial/load", "{}")).status, 404);
    assert.equal((await post("/api/vibed", "{}")).status, 404);
  });
});

/** The demo in a browser tab, talking to the same server code. */
function tab(w, { broken = () => false } = {}) {
  const kept = new Map(), asked = [];
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  const server = async (path, body) => {
    const what = path.split("/").at(-1); asked.push(what);
    if (broken(what) === "before") throw new Error("no answer");
    const reply = structuredClone(await w.trial[what]({ ...body, from: "1" }));
    if (broken(what) === "after") throw new Error("no answer");
    return reply;
  };
  return { asked, kept: () => kept.get("koala-demo"), open: async () => { const d = demo({ store, wait: async () => {}, clock: () => w.time, server }); if (!(await d.vault())) await d.start({ chain: 6, amount: 100e6, returnAt: d.now() + 86_400 }, () => {}); return d; } };
}

test("the demo uses Vibed's card, keeps it after a reload, and takes the same from the vault as before", async () => {
  const w = world(), t = tab(w), d = await t.open();
  assert.deepEqual(t.asked, []);
  await d.load(20);
  assert.equal((await d.vault()).balance, 69_010_000);
  await d.purchase();
  assert.deepEqual([(await d.card()).id, (await d.card()).balance], ["pp_test_1", 17_500_000]);
  const later = await t.open();
  await later.load(10);
  assert.deepEqual([(await later.card()).balance, (await later.vault()).balance], [27_500_000, 69_010_000 - 10_480_000]);
  assert.equal((await later.details()).number, "4000000000007101");
  await later.freeze(true);
  await assert.rejects(later.purchase(), /frozen, so the test shop refused/);
  const card = await later.card();
  assert.deepEqual([card.purchases[0].status, card.balance], ["declined", 27_500_000]);
  assert.equal(w.fake.cards.length, 1);
});

test("without Vibed the demo makes a card up, without an ID, and never mixes the two", async () => {
  const w = world(), t = tab(w, { broken: () => "before" }), d = await t.open();
  await d.load(20);
  assert.deepEqual([(await d.card()).id, (await d.card()).balance, (await d.vault()).balance], [undefined, 20e6, 69_010_000]);
  await d.load(10); await d.purchase(); await d.details(); await d.freeze(true);
  await assert.rejects(d.purchase(), /frozen/);
  assert.deepEqual(t.asked, ["load"]);
});

test("if the answer to a second load is lost, nothing leaves the vault and trying again loads once", async () => {
  let fail = false;
  const w = world(), t = tab(w, { broken: (what) => fail && what === "load" && "after" }), d = await t.open();
  await d.load(20);
  fail = true;
  await assert.rejects(d.load(10), /no answer/);
  assert.equal((await d.vault()).balance, 69_010_000);
  fail = false;
  await d.load(10);
  assert.deepEqual([(await d.card()).balance, (await d.vault()).balance], [30e6, 69_010_000 - 10_480_000]);
});

test("the demo says so when Koala's server refuses or is not there", async (t) => {
  let reply = { ok: false, json: async () => ({ error: "Not today." }) };
  t.mock.method(globalThis, "fetch", async () => reply);
  await assert.rejects(koala("/api/trial/load", {}), /Not today/);
  reply = { ok: true, json: async () => { throw new Error("not json"); } };
  await assert.rejects(koala("/api/trial/load", {}), /did not answer/);
  reply = { ok: true, json: async () => ({ id: "x" }) };
  assert.deepEqual(await koala("/api/trial/card", {}), { id: "x" });
});
