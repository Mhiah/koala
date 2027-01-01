// The parts of the website that run without a browser: amounts, dates, what a
// vault's history means, and the demo's rules.
import assert from "node:assert/strict";
import { test } from "node:test";

// wallets.js listens for browser events as it loads.
globalThis.addEventListener ??= () => {};
const { change, countdown, parse, show, stage, toSend, whereItWent } = await import("../../web/money.js");
const { demo } = await import("../../web/demo.js");

test("an amount is read exactly or not at all", () => {
  for (const [text, micros] of [["50", 50e6], ["50.00", 50e6], ["0.1", 100_000], ["1.000001", 1_000_001], [" 7 ", 7e6]]) assert.equal(parse(text), micros);
  for (const text of ["", ".", "5.", ".5", "-5", "1e3", "1,000", "1.0000001", "5 5", "abc", null, undefined]) assert.equal(parse(text), null, String(text));
  assert.equal(show(1_234_560_000), "1,234.56");
  assert.deepEqual([change(-2_500_000), change(2_500_000)], ["−2.50", "+2.50"]);
});

test("USDC added on Solana is counted apart from what crossed", () => {
  const sum = whereItWent([{ kind: "in", amount: 4e6, bridged: false }, { kind: "in", amount: 11e6, bridged: true }, { kind: "in", amount: 1e6 }]);
  assert.deepEqual([sum.arrived, sum.added], [16e6, 4e6]);
});

test("the amount to send always covers the price and Circle's fee", () => {
  assert.equal(toSend(15_340_000, 89_845), 15_500_000);
  assert.equal(toSend(15_400_000, 100_000), 15_500_000);
  assert.equal(toSend(15_400_001, 100_000), 15_600_000);
  assert.equal(toSend(10_000, 90_000), 1_000_000); // the least Koala sends
});

test("the countdown never promises more time than there is", () => {
  for (const [left, text] of [[14 * 86_400, "Home in 14 days"], [2 * 86_400 - 1, "Home in 1 day"], [86_399, "Home in 23 hours"], [3599, "Home in 59 minutes"], [30, "Home in 1 minute"], [0, "Going home now"], [-5, "Going home now"]]) assert.equal(countdown(1000 + left, 1000), text);
});

test("money is called home only when the home chain has said so", () => {
  const inn = { kind: "in", amount: 50 }, leaving = { kind: "home", amount: 50, trip: { arrived: false } }, home = { kind: "home", amount: 50, trip: { arrived: true, amount: 49 } };
  assert.equal(stage(null), "none");
  assert.equal(stage({ balance: 0, moves: [] }), "empty");
  assert.equal(stage({ balance: 50, moves: [inn] }), "holding");
  assert.equal(stage({ balance: 0, moves: [leaving, inn] }), "leaving");
  assert.equal(stage({ balance: 0, moves: [{ kind: "home", amount: 50 }, inn] }), "leaving");
  assert.equal(stage({ balance: 0, moves: [leaving, home, inn] }), "leaving");
  assert.equal(stage({ balance: 0, moves: [home, inn] }), "home");
  assert.equal(stage({ balance: 5, moves: [home, inn] }), "holding");
  assert.equal(whereItWent([leaving, inn]).home, null);
  assert.equal(whereItWent([{ kind: "home", amount: 50, trip: { arrived: true, amount: null } }]).home, null);
});

const world = () => {
  const kept = new Map(); let time = 1_800_000_000_000;
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  return { store, make: () => demo({ store, wait: async () => {}, clock: () => time, server: async () => { throw new Error("offline"); } }) };
};

test("the demo's money always adds up, and the date sends it home", async () => {
  const { make } = world(), d = make(), start = await d.balance(), returnAt = d.now() + 14 * 86_400, steps = [];
  await d.start({ chain: 6, amount: 50e6, returnAt }, (n) => steps.push(n));
  assert.deepEqual(steps, [0, 1, 2, 3]);
  await d.load(20);
  assert.equal((await d.vault()).balance, 19_010_000); // the figures on the approved design
  assert.equal((await d.card()).balance, 20e6);
  await d.purchase();
  assert.equal((await d.card()).purchases[0].amount, -2_500_000);
  await assert.rejects(d.load(20), /not hold enough/);
  const later = make(); // the page was reloaded
  later.skip();
  const v = await later.vault(), sum = whereItWent(v.moves);
  assert.equal(stage(v), "home");
  assert.ok(later.now() >= returnAt);
  assert.deepEqual(sum, { arrived: 49_920_000, added: 0, loaded: 20e6, cardFees: 10_910_000, spent: 0, left: 19_010_000, home: 18_950_000, homeFee: 60_000 });
  assert.equal(await later.balance(), start - 50e6 + 18_950_000);
  later.skip();
  assert.equal(await later.balance(), start - 50e6 + 18_950_000);
});

test("the demo can add to a vault, and still adds up", async () => {
  const d = world().make(), start = await d.balance();
  await assert.rejects(d.deposit("DemoVault", 5e6, () => {}), /no vault/);
  await d.start({ chain: 6, amount: 12e6, returnAt: d.now() + 86_400 }, () => {});
  await assert.rejects(d.load(5), /not hold enough/);
  await assert.rejects(d.deposit("DemoVault", 500e6, () => {}), /not have that much/);
  await d.deposit("DemoVault", 4e6, () => {});
  const v = await d.vault();
  assert.deepEqual([v.balance, v.sent, await d.balance()], [15_840_000, 16e6, start - 16e6]);
  await d.load(5);
});

test("the demo refuses what the real app refuses", async () => {
  const d = world().make();
  await assert.rejects(d.load(5), /nothing in your vault/);
  await assert.rejects(d.start({ chain: 6, amount: 500e6, returnAt: d.now() + 86_400 }, () => {}), /not have that much/);
  await d.start({ chain: 6, amount: 50e6, returnAt: d.now() + 86_400 }, () => {});
  await assert.rejects(d.start({ chain: 6, amount: 50e6, returnAt: d.now() + 86_400 }, () => {}), /still holds money/);
  await d.load(5);
  await d.freeze(true);
  await assert.rejects(d.purchase(), /frozen/);
});
