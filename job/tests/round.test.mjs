// Runs the job against a small pretend world: vaults, Circle, two home chains,
// interfering strangers and services that fail at random.
import test from "node:test";
import assert from "node:assert/strict";
import { describe, newState, runRound } from "../src/round.mjs";

const QUOTE = 80_000n;

function world({ vaults, chance = () => false, limits }) {
  const w = {
    time: 10_000, vaults: vaults.map((v, i) => ({ address: `vault${i}`, returnAt: 0, home: `0xAB${i}`, feeCap: 200_000n, chain: 6, balance: 0n, ...v })),
    history: [], transfers: new Map(), landed: new Map(), log: [], delivered: 0, jobPaid: [], lostReplies: 0, feesPaid: 0n, state: newState(), saves: 0,
  };
  const flaky = (name) => { if (chance(name)) throw new Error(`${name} failed at https://rpc.example/?key=SECRET`); };
  w.history.push({ signature: "opening", time: 0, payer: "owner", accounts: [], opening: true });
  w.burn = (vault, fee, extra = {}, payer = "stranger") => {
    const signature = `sig${w.history.length}`, amount = vault.balance;
    vault.balance = 0n;
    w.history.push({ signature, time: w.time, payer, accounts: [payer, vault.address] });
    w.transfers.set(signature, { nonce: `n${signature}`, chain: vault.chain, sender: vault.address, recipient: vault.home.toLowerCase(),
      amount, fee, message: `m${signature}`, attestation: "a", at: w.time, ...extra });
    return signature;
  };
  const land = (t, paid) => {
    assert.ok(!w.landed.has(t.nonce), "the same transfer landed twice");
    w.landed.set(t.nonce, { to: t.recipient, amount: t.amount - paid });
  };
  // Circle delivers after a minute if the fee covers its price.
  w.circleWorks = () => {
    for (const t of w.transfers.values())
      if (!t.stuck && t.fee >= QUOTE && w.time - t.at >= 60 && !w.landed.has(t.nonce)) land(t, t.fee);
  };
  const lost = () => { if (chance("lost reply")) { w.lostReplies += 1; throw new Error("timed out"); } };
  w.solana = {
    me: "job",
    now: async () => { flaky("now"); return w.time; },
    vaults: async () => { flaky("vaults"); return w.vaults.map((v) => ({ ...v })); },
    returnHome: async (v, fee) => {
      flaky("return");
      const real = w.vaults.find((x) => x.address === v.address);
      assert.ok(w.time >= real.returnAt && fee <= real.feeCap, "the vault program would refuse this");
      if (real.balance <= fee) throw new Error("nothing to return");
      w.feesPaid += fee;
      const signature = w.burn(real, fee, {}, "job");
      w.jobPaid.push({ kind: "return", vault: v.address, time: w.time });
      // It went through, but the reply was lost.
      lost();
      return signature;
    },
    returnsSince: async (cursor) => {
      flaky("history");
      const from = cursor ? w.history.findIndex((h) => h.signature === cursor) + 1 : 0;
      const unread = w.history.slice(from);
      // A busy node may stop answering after a few.
      const some = unread.length > 1 && chance("partial") ? unread.slice(0, 1) : unread;
      return { returns: some.filter((h) => !h.opening), cursor: some.at(-1)?.signature ?? cursor, complete: some.length === unread.length };
    },
  };
  w.circle = {
    quote: async () => { flaky("quote"); return QUOTE; },
    messages: async (signature) => {
      flaky("circle");
      const t = w.transfers.get(signature);
      if (!t || w.time - t.at < 10) return null;
      if (w.time - t.at < 30) return [{ status: "pending_confirmations" }];
      const forwardState = w.landed.has(t.nonce) ? "COMPLETE" : t.fee < QUOTE ? "FAILED" : "PENDING";
      return [{ ...t, status: "complete", forwardState }];
    },
  };
  w.home = {
    received: async (_, nonce) => { flaky("home"); return w.landed.has(nonce); },
    deliver: async (_, message) => {
      flaky("deliver");
      const t = [...w.transfers.values()].find((x) => x.message === message);
      land(t, 0n);
      w.delivered += 1;
      w.jobPaid.push({ kind: "delivery", vault: t.sender, time: w.time });
      lost();
      return `0x${message}`;
    },
  };
  // The most the job paid for one vault in any 24 hours.
  w.worstDay = (kind) => Math.max(0, ...w.jobPaid.filter((p) => p.kind === kind).map((p) =>
    w.jobPaid.filter((q) => q.kind === kind && q.vault === p.vault && q.time >= p.time && q.time < p.time + 86_400).length));
  // The same across all vaults.
  w.worstTotal = (kind) => {
    const times = w.jobPaid.filter((p) => p.kind === kind).map((p) => p.time);
    return Math.max(0, ...times.map((from) => times.filter((t) => t >= from && t < from + 86_400).length));
  };
  // State goes through text, as it does on disk.
  w.round = async (seconds = 60) => {
    const result = await runRound({ ...w, limits, state: w.state, save: async (s) => { w.saved = JSON.stringify(s); w.saves += 1; }, log: (event, d) => w.log.push({ event, ...d }) });
    w.time += seconds;
    w.circleWorks();
    return result;
  };
  w.restart = () => { w.state = w.saved ? JSON.parse(w.saved) : newState(); };
  w.arrived = (i) => [...w.landed.values()].filter((l) => l.to === w.vaults[i].home.toLowerCase()).reduce((s, l) => s + l.amount, 0n);
  return w;
}
const rounds = async (w, n) => { for (let i = 0; i < n; i++) await w.round(); };

test("a due vault goes home through Circle and the job pays nothing", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n }, { balance: 5_000_000n, returnAt: 99_999_999 }] });
  await rounds(w, 5);
  assert.equal(w.arrived(0), 5_000_000n - 88_000n);
  assert.equal(w.vaults[1].balance, 5_000_000n);
  assert.equal(w.delivered, 0);
  assert.deepEqual(w.state.pending, {});
  assert.equal(w.log.filter((l) => l.event === "home").length, 1, "finished returns are not read again");
});

test("a stranger's zero-fee return is found and delivered in full, once", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n }] });
  w.burn(w.vaults[0], 0n);
  await rounds(w, 5);
  assert.equal(w.arrived(0), 5_000_000n);
  assert.equal(w.delivered, 1);
});

test("a cap below Circle's price costs the owner nothing", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n, feeCap: 10_000n }] });
  await rounds(w, 5);
  assert.equal(w.arrived(0), 5_000_000n);
  assert.equal(w.feesPaid, 0n);
});

test("if Circle takes the fee and stalls, the job delivers after 15 minutes", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n }] });
  w.burn(w.vaults[0], 88_000n, { stuck: true });
  await rounds(w, 15);
  assert.equal(w.delivered, 0);
  await rounds(w, 2);
  assert.equal(w.delivered, 1);
});

// Regression: Circle's reply has no details until it signs. The job once took
// that to mean the transaction held nothing of ours, and forgot about it.
test("a transfer Circle has not signed yet is not forgotten", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n }] });
  w.burn(w.vaults[0], 0n);
  w.time += 15;
  const { pending } = await w.round(1);
  assert.equal(pending, 1);
  assert.match(w.log.at(-1).why, /not signed/);
});

test("transfers that are not a vault's own are never paid for", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n }, { balance: 5_000_000n }, { balance: 5_000_000n }] });
  w.burn(w.vaults[0], 0n, { sender: "someone else" });
  w.burn(w.vaults[1], 0n, { recipient: "0xthief" });
  w.burn(w.vaults[2], 0n, { chain: 3 });
  await rounds(w, 30);
  assert.equal(w.delivered, 0);
  assert.deepEqual(w.state.pending, {});
});

test("a vault the node has not listed yet is waited for", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n }] });
  w.burn(w.vaults[0], 0n);
  const hidden = w.vaults.splice(0);
  await rounds(w, 3);
  w.vaults.push(...hidden);
  await rounds(w, 2);
  assert.equal(w.arrived(0), 5_000_000n);
});

test("one failing vault does not hold up the others", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n }, { balance: 5_000_000n }] });
  const real = w.solana.returnHome;
  w.solana.returnHome = async (v, fee) => { if (v.address === "vault0") throw new Error("boom"); return real(v, fee); };
  await rounds(w, 5);
  assert.equal(w.arrived(1), 5_000_000n - 88_000n);
});

test("failures wait longer each time, and web addresses never reach the log", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n }], chance: (name) => name === "circle" });
  w.burn(w.vaults[0], 0n);
  await rounds(w, 20);
  const errors = w.log.filter((l) => l.event === "error");
  assert.equal(errors.length, 5, "tries at 0, 1, 3, 7 and 15 minutes");
  assert.ok(errors.every((e) => !e.message.includes("SECRET") && e.message.includes("[address]")));
});

test("the log says why a payment failed, on one line", () => {
  const error = Object.assign(new Error("long"), { shortMessage: "The Paymaster reverted.", details: "transfer amount exceeds balance\nURL: https://a.b/key" });
  assert.equal(describe(error), "The Paymaster reverted. transfer amount exceeds balance");
  assert.equal(describe("plain"), "plain");
});

test("losing the bookmark repeats no delivery", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n }] });
  w.burn(w.vaults[0], 0n);
  await rounds(w, 5);
  w.state = newState();
  await rounds(w, 5);
  assert.equal(w.delivered, 1);
});

test("refilling a due vault cannot drain the job, and the money still gets home", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n, feeCap: 0n }, { balance: 0n }] });
  for (let i = 0; i < 1440; i++) {
    if (i < 1000 && w.vaults[0].balance === 0n) w.vaults[0].balance = 100_000n;
    if (i === 500) w.vaults[1].balance = 5_000_000n;
    await w.round();
  }
  assert.equal(w.worstDay("return"), 3);
  assert.equal(w.jobPaid.filter((p) => p.vault === "vault0").length, 6);
  assert.equal(w.arrived(1), 5_000_000n - 88_000n, "other vaults are not held up");
  assert.equal(w.log.filter((l) => l.event === "limit").length, 1, "said once, not every minute");
  await rounds(w, 60);
  assert.equal(w.vaults[0].balance, 0n);
  assert.equal(w.arrived(0), 5_000_000n + 3n * 100_000n);
});

test("a flood of small zero-fee returns delays a large delivery by a day at most", async () => {
  const w = world({ vaults: [{ balance: 0n }] });
  for (let i = 0; i < 50; i++) { w.vaults[0].balance = 100_000n; w.burn(w.vaults[0], 0n); }
  await rounds(w, 5);
  assert.equal(w.delivered, 3);
  w.vaults[0].balance = 50_000_000n;
  w.burn(w.vaults[0], 0n);
  await rounds(w, 1440);
  assert.equal(w.worstDay("delivery"), 3);
  assert.ok([...w.landed.values()].some((l) => l.amount === 50_000_000n));
});

test("a return whose reply was lost still counts towards the limit", async () => {
  let losing = true;
  const w = world({ vaults: [{ balance: 5_000_000n }], chance: (name) => losing && name === "lost reply" });
  for (let i = 0; i < 20; i++) { if (w.vaults[0].balance === 0n) w.vaults[0].balance = 1_000_000n; await w.round(); }
  assert.equal(w.worstDay("return"), 3);
  losing = false;
  // A restart does not reset the count, even without the saved state.
  w.state = newState();
  await rounds(w, 5);
  assert.equal(w.worstDay("return"), 3);
});

test("nothing is paid while today's payments cannot be read", async () => {
  let down = true;
  const w = world({ vaults: [{ balance: 5_000_000n }], chance: (name) => down && name === "history" });
  await rounds(w, 5);
  assert.equal(w.jobPaid.length, 0);
  down = false;
  await rounds(w, 5);
  assert.equal(w.arrived(0), 5_000_000n - 88_000n);
});

test("a stranger's own returns do not use up the vault's limit", async () => {
  const w = world({ vaults: [{ balance: 0n }] });
  for (let i = 0; i < 3; i++) { w.vaults[0].balance = 1_000_000n; w.burn(w.vaults[0], 88_000n); }
  await rounds(w, 3);
  w.vaults[0].balance = 1_000_000n;
  await w.round();
  assert.equal(w.jobPaid.length, 1);
});

test("old payments are forgotten, so the saved state stays small", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n, feeCap: 0n }] });
  await rounds(w, 5);
  assert.equal(Object.keys(w.state.paid).length, 1);
  w.time += 86_400;
  await w.round();
  assert.deepEqual(w.state.paid, {});
});

// Regression: one bad transfer used to hold up everything after it.
test("bundling a bad return with someone else's does not hold theirs up", async () => {
  for (const bad of ["undeliverable", "over its limit"]) {
    const w = world({ vaults: [{ balance: 0n }, { balance: 0n }] });
    if (bad === "over its limit") {
      for (let i = 0; i < 3; i++) { w.vaults[0].balance = 1_000_000n; w.burn(w.vaults[0], 0n); }
      await rounds(w, 5);
    }
    w.vaults[0].balance = 1_000_000n;
    w.vaults[1].balance = 5_000_000n;
    const first = w.burn(w.vaults[0], 0n);
    // Circle takes the second one's fee and stalls, so it has to wait a while.
    const second = w.burn(w.vaults[1], 88_000n, { stuck: true });
    w.history.pop();
    const single = w.circle.messages;
    w.circle.messages = async (s) => {
      if (s !== first) return single(s);
      const both = [await single(first), await single(second)];
      return both.includes(null) ? null : both.flat();
    };
    const deliver = w.home.deliver;
    w.home.deliver = async (c, message) => {
      if (bad === "undeliverable" && message === `m${first}`) throw new Error("this address cannot receive USDC");
      return deliver(c, message);
    };
    await rounds(w, 20);
    assert.equal(w.arrived(1), 5_000_000n, bad);
    assert.equal(Object.keys(w.state.pending).length, 1, `${bad}: the bad one is still being watched`);
  }
});

test("a long history read one piece at a time is caught up with, then the job pays", async () => {
  let slow = true;
  const w = world({ vaults: [{ balance: 5_000_000n }, { balance: 0n }], chance: (name) => slow && name === "partial" });
  for (let i = 0; i < 4; i++) { w.vaults[1].balance = 1_000_000n; w.burn(w.vaults[1], 88_000n); }
  await rounds(w, 4);
  assert.equal(w.jobPaid.length, 0, "not before it knows what was paid today");
  await rounds(w, 3);
  assert.equal(w.arrived(0), 5_000_000n - 88_000n);
});

test("three stuck deliveries can still be retried", async () => {
  let down = true;
  const w = world({ vaults: [{ balance: 0n }], chance: (name) => down && name === "deliver" });
  for (let i = 0; i < 3; i++) { w.vaults[0].balance = 1_000_000n; w.burn(w.vaults[0], 0n); }
  await rounds(w, 5);
  down = false;
  await rounds(w, 10);
  assert.equal(w.delivered, 3);
});

test("many tiny vaults cannot drain the job or hold up real money", async () => {
  const tiny = Array.from({ length: 80 }, () => ({ balance: 100_000n, feeCap: 0n }));
  const w = world({ vaults: [...tiny, { balance: 50_000_000n, feeCap: 0n, returnAt: 40_000 }] });
  for (let i = 0; i < 600; i++) {
    for (const v of w.vaults.slice(0, 80)) if (v.balance === 0n) v.balance = 100_000n;
    await w.round();
  }
  assert.equal(w.worstTotal("return"), 51);
  assert.equal(w.worstTotal("delivery"), 51);
  assert.equal(w.arrived(80), 50_000_000n, "the real vault went straight home");
  assert.ok(w.log.filter((l) => l.event === "limit").length <= 80, "each vault is mentioned once");
  for (let i = 0; i < 200; i++) await w.round(3600);
  assert.ok(w.vaults.every((v) => v.balance === 0n), "the rest gets home over the next days");
  assert.deepEqual(w.state.pending, {});
});

test("strangers returning many vaults with no fee cannot drain the delivery wallet", async () => {
  const w = world({ vaults: Array.from({ length: 80 }, () => ({ balance: 100_000n })) });
  for (const v of w.vaults) w.burn(v, 0n);
  await rounds(w, 60);
  assert.equal(w.delivered, 50);
  for (let i = 0; i < 40; i++) await w.round(3600);
  assert.equal(w.delivered, 80);
});

test("large vaults stop at the total limit too, largest first", async () => {
  const w = world({ vaults: Array.from({ length: 6 }, (_, i) => ({ balance: BigInt(i + 5) * 1_000_000n })), limits: { perVault: 3, total: 4, small: 2, large: 5_000_000n } });
  await rounds(w, 10);
  assert.deepEqual(w.jobPaid.map((p) => p.vault), ["vault5", "vault4", "vault3", "vault2"]);
  for (let i = 0; i < 30; i++) await w.round(3600);
  assert.equal(w.jobPaid.length, 6);
});

test("state saved before the limit existed still loads", async () => {
  const w = world({ vaults: [{ balance: 5_000_000n }] });
  w.state = { cursor: null, pending: {} };
  await rounds(w, 5);
  assert.equal(w.arrived(0), 5_000_000n - 88_000n);
});

// Small repeatable random number generator, so a failing seed can be rerun.
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test("whatever fails and whoever interferes, all the money gets home", async () => {
  const cases = Number(process.env.KOALA_CASES ?? 300);
  const seen = { failures: 0, restarts: 0, strangers: 0, refills: 0, limited: 0, byJob: 0, byCircle: 0 };
  for (let seed = 1; seed <= cases; seed++) {
    const r = random(seed);
    let broken = true;
    const chance = () => { const fail = broken && r() < 0.2; if (fail) seen.failures += 1; return fail; };
    const vaults = Array.from({ length: 1 + Math.floor(r() * 4) }, () => ({
      balance: 100_000n + BigInt(Math.floor(r() * 5e6)), chain: r() < 0.5 ? 6 : 3,
      feeCap: BigInt(Math.floor(r() * 200_000)), returnAt: 10_000 + Math.floor(r() * 1200),
    }));
    // Low limits, so that they are reached often.
    const limits = { perVault: 3, total: 8, small: 4, large: 2_500_000n };
    const w = world({ vaults, chance, limits });
    const deposited = w.vaults.map((v) => v.balance);
    for (let step = 0; step < 40; step++) {
      const v = w.vaults[Math.floor(r() * w.vaults.length)];
      if (r() < 0.15 && w.time >= v.returnAt && v.balance > 0n) {
        const fee = BigInt(Math.floor(r() * Number(v.feeCap)));
        if (v.balance > fee) { w.burn(v, fee, { stuck: r() < 0.3 }); seen.strangers += 1; }
      }
      if (r() < 0.3 && w.time >= v.returnAt && v.balance === 0n) {
        const extra = 100_000n + BigInt(Math.floor(r() * 1e5));
        v.balance += extra;
        deposited[w.vaults.indexOf(v)] += extra;
        seen.refills += 1;
      }
      if (r() < 0.1) { w.restart(); seen.restarts += 1; }
      // A whole-round failure is what main.mjs catches.
      await w.round().catch(() => {});
      w.time += w.time % 7;
    }
    broken = false;
    for (let i = 0; i < 400; i++) await w.round(3600);
    const lost = w.vaults.map((v, i) => deposited[i] - w.arrived(i));
    w.vaults.forEach((v, i) => {
      assert.equal(v.balance, 0n, `seed ${seed}: vault ${i} not emptied`);
      assert.ok(lost[i] >= 0n && lost[i] <= v.feeCap * BigInt(w.history.length), `seed ${seed}: vault ${i} is missing ${lost[i]}`);
    });
    assert.deepEqual(w.state.pending, {}, `seed ${seed}: still waiting`);
    for (const kind of ["return", "delivery"])
      assert.ok(w.worstDay(kind) <= 3 + w.lostReplies, `seed ${seed}: paid for ${w.worstDay(kind)} in a day`);
    for (const kind of ["return", "delivery"])
      assert.ok(w.worstTotal(kind) <= limits.total + w.lostReplies, `seed ${seed}: paid for ${w.worstTotal(kind)} in a day in total`);
    if (w.lostReplies === 0) seen.exact = (seen.exact ?? 0) + 1;
    seen.limited += w.log.filter((l) => l.event === "limit").length;
    seen.byJob += w.delivered;
    seen.byCircle += w.landed.size - w.delivered;
  }
  console.log(`${cases} worlds: ${JSON.stringify(seen)}`);
  assert.ok(Object.values(seen).every((n) => n > cases / 10), "every kind of event must really happen");
});

test("a return too small to be worth delivering is left, and said once", async () => {
  const w = world({ vaults: [{ balance: 99_999n }, { balance: 100_000n }] });
  w.burn(w.vaults[0], 0n);
  w.burn(w.vaults[1], 0n);
  await rounds(w, 20);
  assert.deepEqual([w.arrived(0), w.arrived(1), w.delivered], [0n, 100_000n, 1]);
  assert.deepEqual(w.log.filter((l) => l.event === "leave").map((l) => [l.vault, l.why]), [["vault0", "worth less than the cost of delivering it"]]);
  assert.deepEqual(w.state.pending, {});
});

test("a transaction Circle never sees is watched for a week, then let go", async () => {
  const w = world({ vaults: [] });
  w.history.push({ signature: "ghost", time: w.time, payer: "stranger", accounts: [] });
  await w.round(7 * 86_400);
  assert.equal((await w.round(1)).pending, 1);
  w.time += 3600; // Past the longest wait between two looks.
  assert.equal((await w.round()).pending, 0);
  assert.match(w.log.at(-1).why, /never seen/);
});

test("with a thousand vaults, the hundred that are due all get home and a round stays quick", async () => {
  const w = world({ vaults: Array.from({ length: 1000 }, (_, i) => ({ balance: 5_000_000n, returnAt: i % 10 ? 99_999_999 : 0 })) });
  const began = performance.now();
  await rounds(w, 5);
  const each = (performance.now() - began) / 5;
  for (const [i, v] of w.vaults.entries()) assert.equal(i % 10 ? v.balance : w.arrived(i), i % 10 ? 5_000_000n : 5_000_000n - 88_000n, `vault ${i}`);
  // Rounds start a minute apart.
  assert.ok(each < 1000, `${Math.round(each)} ms a round`);
});
