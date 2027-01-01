// Test ETH for visitors: who gets it, how often, and that nobody gets it twice.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { keccak256, parseTransaction, recoverTransactionAddress } from "viem";
import { connection, GIFT, giftKey, gifts, GIFTS, giftSide } from "../app/gift.mjs";
import { Refused } from "../app/service.mjs";
import { devnet as net } from "../src/networks.mjs";

const wallet = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const refused = (work, words) => assert.rejects(work, (e) => e instanceof Refused && words.test(e.message));

/** A pretend chain that mines only when told to. */
function world(state = {}) {
  const w = { time: 1_800_000_000, usdc: 20_000_000n, gas: 0n, funds: 10n ** 16n, state, saves: 0, seen: [], mined: new Map(), used: 0, listed: true };
  const side = {
    address: wallet(999), funds: async () => w.funds, nonce: async () => (w.listed ? Math.max(w.used, ...w.seen.map((s) => s.nonce + 1)) : w.used), used: async () => w.used, price: async () => 60_000_000n,
    sign: async ({ to, nonce }) => `0x${Buffer.from(JSON.stringify({ to, nonce })).toString("hex")}`,
    broadcast: async (raw) => { w.onSend?.(); if (w.deaf) throw new Error("no answer"); const t = JSON.parse(Buffer.from(raw.slice(2), "hex")); if (!w.seen.some((s) => s.nonce === t.nonce)) w.seen.push({ ...t, hash: keccak256(raw) }); if (w.mute) throw new Error("no answer"); },
    outcome: async (hash) => { if (w.dark) throw new Error("no answer"); return w.mined.get(hash) ?? null; },
  };
  const homes = { usdcOf: async () => { if (w.dark) throw new Error("no answer"); return w.usdc; }, gasOf: async () => w.gas };
  w.make = () => gifts({ side, homes, state: w.state, save: () => { w.saves++; w.disk = JSON.stringify(w.state); }, clock: () => w.time * 1000 });
  w.restart = () => { w.state = JSON.parse(w.disk); w.app = w.make(); };
  w.mine = (ok = true) => { for (const s of w.seen) if (!w.mined.has(s.hash)) { w.mined.set(s.hash, ok); w.used = s.nonce + 1; } };
  w.app = w.make();
  return w;
}

test("a wallet with test USDC and no ETH gets one gift", async () => {
  const w = world(), { tx } = await w.app.give({ address: wallet(1), from: "a" });
  assert.deepEqual([w.seen.length, w.seen[0].to, w.seen[0].hash], [1, wallet(1), tx]);
  await refused(w.app.give({ address: wallet(1), from: "a" }), /already on its way/);
  w.mine();
  await w.app.sweep();
  await refused(w.app.give({ address: wallet(1), from: "b" }), /already gave/);
  w.time += 365 * 86_400;
  await refused(w.app.give({ address: wallet(1), from: "c" }), /already gave/);
  assert.equal(w.seen.length, 1);
});

test("one wallet written two ways is still one wallet", async () => {
  const w = world(), mixed = "0x71C4e09bA2f64D1c83b05E7746c2F80a51d39aF2";
  await w.app.give({ address: mixed, from: "a" });
  await refused(w.app.give({ address: mixed.toLowerCase(), from: "b" }), /already on its way/);
  assert.equal(w.seen.length, 1);
});

test("nobody else gets one, and nothing is sent", async () => {
  const w = world();
  for (const address of ["", undefined, null, 5, ["x"], "0x12", wallet(0), "constructor"]) await refused(w.app.give({ address, from: "a" }), /not a wallet address/);
  w.gas = 1n;
  await refused(w.app.give({ address: wallet(1), from: "a" }), /already has test ETH/);
  w.gas = 0n; w.usdc = 999_999n;
  await refused(w.app.give({ address: wallet(1), from: "a" }), /test USDC first/);
  // Not knowing what the wallet holds is not a yes.
  w.usdc = 1_000_000n; w.dark = true;
  await assert.rejects(w.app.give({ address: wallet(1), from: "a" }), /no answer/);
  w.dark = false; w.funds = GIFT;
  await refused(w.app.give({ address: wallet(1), from: "a" }), /no test ETH left/);
  assert.deepEqual([w.seen.length, w.state.gifts], [0, {}]);
  // None of those used up the wallet's one gift.
  w.funds = 10n ** 16n;
  await w.app.give({ address: wallet(1), from: "a" });
});

test("limits hold for one connection and for everyone, and end after a day", async () => {
  const w = world();
  for (let i = 1; i <= GIFTS.connection; i++) await w.app.give({ address: wallet(i), from: "a" });
  await refused(w.app.give({ address: wallet(50), from: "a" }), /one connection/);
  for (let i = GIFTS.connection + 1; i <= GIFTS.all; i++) await w.app.give({ address: wallet(i), from: `other-${i}` });
  await refused(w.app.give({ address: wallet(200), from: "new" }), /today's test ETH/);
  // The total outlives a restart.
  w.restart();
  await refused(w.app.give({ address: wallet(200), from: "new" }), /today's test ETH/);
  w.time += 86_401;
  await w.app.give({ address: wallet(200), from: "a" });
  assert.equal(w.seen.length, GIFTS.all + 1);
});

test("asking many times at once gives one gift, and never two for one place in line", async () => {
  const w = world();
  w.listed = false; // the node has not caught up with what was just sent
  const same = await Promise.allSettled(Array.from({ length: 8 }, () => w.app.give({ address: wallet(1), from: "a" })));
  assert.equal(same.filter((r) => r.status === "fulfilled").length, 1);
  const burst = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => w.app.give({ address: wallet(i + 10), from: "b" })));
  assert.equal(burst.filter((r) => r.status === "fulfilled").length, GIFTS.connection);
  assert.deepEqual(w.seen.map((s) => s.nonce), [0, 1, 2, 3]);
});

test("a restart in the middle does not give twice", async () => {
  const w = world();
  // Saved before the chain hears of it.
  w.onSend = () => assert.equal(JSON.parse(w.disk).gifts[wallet(1)].status, "sent");
  w.deaf = true;
  const { tx } = await w.app.give({ address: wallet(1), from: "a" });
  assert.equal(w.seen.length, 0);
  w.restart(); w.deaf = false;
  await refused(w.app.give({ address: wallet(1), from: "a" }), /on its way/);
  await w.app.sweep();
  assert.deepEqual(w.seen.map((s) => s.hash), [tx]);
  w.mine();
  await w.app.sweep();
  assert.equal(w.state.gifts[wallet(1)].status, "done");
});

test("no answer from the chain is neither a yes nor a no", async () => {
  const w = world();
  w.mute = true; // it arrived, but the reply was lost
  await w.app.give({ address: wallet(1), from: "a" });
  await w.app.sweep(); await w.app.sweep();
  assert.deepEqual([w.seen.length, w.state.gifts[wallet(1)].status], [1, "sent"]);
  w.dark = true;
  await assert.rejects(w.app.sweep(), /no answer/);
  assert.equal(w.state.gifts[wallet(1)].status, "sent");
});

test("a gift that failed on chain can be asked for again, and still counts for the day", async () => {
  const w = world();
  await w.app.give({ address: wallet(1), from: "a" });
  w.mine(false);
  await w.app.sweep();
  assert.equal(Object.values(w.state.gifts).filter((g) => g.time).length, 1);
  await w.app.give({ address: wallet(1), from: "a" });
  assert.deepEqual(w.seen.map((s) => s.nonce), [0, 1]);
});

test("a visitor's connection is never written down", async () => {
  const w = world();
  await w.app.give({ address: wallet(1), from: "203.0.113.77" });
  assert.ok(!w.disk.includes("203.0.113"));
});

test("one IPv6 home counts as one connection", () => {
  assert.equal(connection("2001:db8:1:2:aaaa::1"), connection("2001:0db8:1:2:bbbb:cccc:dddd:2"));
  assert.notEqual(connection("2001:db8:1:2::1"), connection("2001:db8:1:3::1"));
  assert.equal(connection("::ffff:203.0.113.7"), "203.0.113.7");
  assert.notEqual(connection("203.0.113.7"), connection("203.0.113.8"));
});

test("the wallet's key is made once, kept private and never quoted", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "koala-gift-")), file = path.join(dir, "gift.key");
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const first = giftKey(file);
  assert.equal(giftKey(file).address, first.address);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // What it signs is the gift and nothing else, on the test network.
  const raw = await giftSide({ net, account: first }).sign({ to: wallet(7), nonce: 3, price: 60_000_000n }), tx = parseTransaction(raw);
  assert.deepEqual([tx.to, tx.value, tx.nonce, tx.chainId, tx.data], [wallet(7), GIFT, 3, 84532, undefined]);
  assert.equal(await recoverTransactionAddress({ serializedTransaction: raw }), first.address);
  fs.writeFileSync(file, "0xsecret-part");
  assert.throws(() => giftKey(file), (e) => !e.message.includes("secret-part"));
});

test("only the chain's own receipt says a gift arrived", async (t) => {
  const answers = { [`0x${"a1".repeat(32)}`]: { result: "0x1" }, [`0x${"a2".repeat(32)}`]: { result: "0x0" }, [`0x${"a3".repeat(32)}`]: { result: null }, [`0x${"a4".repeat(32)}`]: { error: { code: -32602, message: "no" } } };
  const node = http.createServer((req, res) => {
    let body = "";
    req.on("data", (part) => { body += part; }).on("end", () => {
      const { id, params: [hash] } = JSON.parse(body), { result, error } = answers[hash];
      const receipt = result && { status: result, transactionHash: hash, blockNumber: "0x1", blockHash: hash, transactionIndex: "0x0", logs: [], from: wallet(1), to: wallet(2), gasUsed: "0x5208", cumulativeGasUsed: "0x5208", effectiveGasPrice: "0x1", type: "0x2", contractAddress: null };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id, ...(error ? { error } : { result: receipt }) }));
    });
  });
  await new Promise((done) => node.listen(0, "127.0.0.1", done));
  t.after(() => { node.closeAllConnections(); node.close(); });
  const side = giftSide({ net: { homes: { 6: { ...net.homes[6], rpc: `http://127.0.0.1:${node.address().port}` } } }, account: { address: wallet(9) } });
  const [landed, failed, unseen, broken] = Object.keys(answers);
  assert.deepEqual([await side.outcome(landed), await side.outcome(failed), await side.outcome(unseen)], [true, false, null]);
  await assert.rejects(side.outcome(broken));
});
