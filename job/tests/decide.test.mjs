import test from "node:test";
import assert from "node:assert/strict";
import { chooseFee, decideDelivery, decideReturn, forgettable, nextAllowed, retryDelay } from "../src/decide.mjs";

const due = { now: 1000, returnAt: 1000, balance: 5_000_000n, feeCap: 200_000n, quote: 80_000n };

test("the fee is 10% over the quote, rounded up, and never above the cap", () => {
  assert.equal(chooseFee(80_000n, 200_000n), 88_000n);
  assert.equal(chooseFee(80_001n, 200_000n), 88_002n);
  assert.equal(chooseFee(80_000n, 88_000n), 88_000n);
  assert.equal(chooseFee(80_000n, 87_999n), 87_999n);
  assert.equal(chooseFee(80_000n, 80_000n), 80_000n);
});

test("a cap below the quote means a zero fee, not a wasted one", () => {
  assert.equal(chooseFee(80_000n, 79_999n), 0n);
  assert.equal(chooseFee(80_000n, 0n), 0n);
});

test("nothing is returned before the date, to the second", () => {
  assert.equal(decideReturn({ ...due, now: 999 }).act, "wait");
  assert.deepEqual(decideReturn(due), { act: "return", fee: 88_000n });
});

test("small balances go home free when that is worth it, and stay put when not", () => {
  assert.equal(decideReturn({ ...due, balance: 0n }).act, "nothing");
  assert.equal(decideReturn({ ...due, balance: 88_000n }).act, "leave");
  assert.deepEqual(decideReturn({ ...due, balance: 88_001n }), { act: "return", fee: 88_000n });
  assert.deepEqual(decideReturn({ ...due, balance: 100_000n, quote: 150_000n }), { act: "return", fee: 0n });
  assert.equal(decideReturn({ ...due, balance: 99_999n, quote: 150_000n }).act, "leave");
});

const sent = { received: false, status: "complete", forwardState: "PENDING", amount: 1_000_000n, age: 60 };

test("only the home chain can say money arrived", () => {
  assert.equal(decideDelivery({ ...sent, forwardState: "COMPLETE" }).act, "wait");
  assert.equal(decideDelivery({ ...sent, forwardState: "COMPLETE", age: 900 }).act, "deliver");
  assert.equal(decideDelivery({ ...sent, received: true, forwardState: "FAILED" }).act, "done");
});

test("the job steps in when Circle refuses, or after 15 minutes", () => {
  assert.equal(decideDelivery({ ...sent, forwardState: "FAILED", age: 0 }).act, "deliver");
  assert.equal(decideDelivery({ ...sent, age: 899 }).act, "wait");
  assert.equal(decideDelivery({ ...sent, age: 900 }).act, "deliver");
  assert.equal(decideDelivery({ ...sent, forwardState: undefined, age: 900 }).act, "deliver");
});

test("an unsigned transfer always waits, however old", () => {
  assert.equal(decideDelivery({ ...sent, status: "pending_confirmations", forwardState: "FAILED", age: 1e9 }).act, "wait");
});

test("dust is not worth delivering", () => {
  assert.equal(decideDelivery({ ...sent, forwardState: "FAILED", amount: 99_999n }).act, "leave");
  assert.equal(decideDelivery({ ...sent, forwardState: "FAILED", amount: 100_000n }).act, "deliver");
});

const limit = (vault, now, all = [], amount = 1n) => nextAllowed({ vault, all, amount, now });

test("the job pays three times per vault in any 24 hours", () => {
  assert.equal(limit([], 1000), 1000);
  assert.equal(limit([990, 995], 1000), 1000);
  assert.equal(limit([995, 100, 990], 1000), 100 + 86_400);
  assert.equal(limit([995, 100, 990, 50], 1000), 100 + 86_400, "older payments do not extend the wait");
  assert.equal(limit([1, 2, 3], 86_400), 86_401);
  assert.equal(limit([1, 2, 3], 86_401), 86_401);
  assert.equal(forgettable(1, 86_400), false);
  assert.equal(forgettable(1, 86_401), true);
});

test("the job pays 100 times a day in total, and small transfers only get the first 50", () => {
  const paid = (n) => Array.from({ length: n }, (_, i) => 100 + i);
  assert.equal(limit([], 1000, paid(49), 4_999_999n), 1000);
  assert.equal(limit([], 1000, paid(50), 4_999_999n), 100 + 86_400);
  assert.equal(limit([], 1000, paid(50), 5_000_000n), 1000);
  assert.equal(limit([], 1000, paid(99), 5_000_000n), 1000);
  assert.equal(limit([], 1000, paid(100), 5_000_000n), 100 + 86_400);
  assert.equal(limit([500, 600, 700], 1000, paid(50), 1n), 500 + 86_400, "the longer wait wins");
});

test("retries slow down to once an hour", () => {
  assert.deepEqual([1, 2, 3, 6, 7, 500].map(retryDelay), [60, 120, 240, 1920, 3600, 3600]);
});
