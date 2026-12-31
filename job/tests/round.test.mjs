// Runs the job against a small pretend world: vaults, Circle, two home chains,
// interfering strangers and services that fail at random.
import test from "node:test";
import assert from "node:assert/strict";
import { describe, newState, runRound } from "../src/round.mjs";

const QUOTE = 80_000n;

function world({ vaults, chance = () => false }) {
  const w = {
    time: 10_000, vaults: vaults.map((v, i) => ({ address: `vault${i}`, returnAt: 0, home: `0xAB${i}`, feeCap: 200_000n, chain: 6, balance: 0n, ...v })),
    history: [], transfers: new Map(), landed: new Map(), log: [], delivered: 0, feesPaid: 0n, state: newState(), saves: 0,
  };
  const flaky = (name) => { if (chance(name)) throw new Error(`${name} failed at https://rpc.example/?key=SECRET`); };
  w.burn = (vault, fee, extra = {}) => {
    const signature = `sig${w.history.length}`, amount = vault.balance;
    vault.balance = 0n;
    w.history.push({ signature, time: w.time });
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
  w.solana = {
    now: async () => { flaky("now"); return w.time; },
    vaults: async () => { flaky("vaults"); return w.vaults.map((v) => ({ ...v })); },
    returnHome: async (v, fee) => {
      flaky("return");
      const real = w.vaults.find((x) => x.address === v.address);
      assert.ok(w.time >= real.returnAt && fee <= real.feeCap, "the vault program would refuse this");
      if (real.balance <= fee) throw new Error("nothing to return");
      w.feesPaid += fee;
      const signature = w.burn(real, fee);
      // It went through, but the reply was lost.
      if (chance("lost reply")) throw new Error("timed out");
      return signature;
    },
    returnsSince: async (cursor) => {
      flaky("history");
      const from = cursor ? w.history.findIndex((h) => h.signature === cursor) + 1 : 0;
      return { returns: w.history.slice(from), cursor: w.history.at(-1)?.signature ?? cursor };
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
      if (chance("lost reply")) throw new Error("timed out");
      return `0x${message}`;
    },
  };
  // State goes through text, as it does on disk.
  w.round = async (seconds = 60) => {
    const result = await runRound({ ...w, state: w.state, save: async (s) => { w.saved = JSON.stringify(s); w.saves += 1; }, log: (event, d) => w.log.push({ event, ...d }) });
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

// Small repeatable random number generator, so a failing seed can be rerun.
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test("whatever fails and whoever interferes, all the money gets home", async () => {
  const cases = Number(process.env.KOALA_CASES ?? 300);
  const seen = { failures: 0, restarts: 0, strangers: 0, byJob: 0, byCircle: 0 };
  for (let seed = 1; seed <= cases; seed++) {
    const r = random(seed);
    let broken = true;
    const chance = () => { const fail = broken && r() < 0.2; if (fail) seen.failures += 1; return fail; };
    const vaults = Array.from({ length: 1 + Math.floor(r() * 4) }, () => ({
      balance: 100_000n + BigInt(Math.floor(r() * 5e6)), chain: r() < 0.5 ? 6 : 3,
      feeCap: BigInt(Math.floor(r() * 200_000)), returnAt: 10_000 + Math.floor(r() * 1200),
    }));
    const w = world({ vaults, chance });
    const deposited = w.vaults.map((v) => v.balance);
    for (let step = 0; step < 40; step++) {
      const v = w.vaults[Math.floor(r() * w.vaults.length)];
      if (r() < 0.15 && w.time >= v.returnAt && v.balance > 0n) {
        const fee = BigInt(Math.floor(r() * Number(v.feeCap)));
        if (v.balance > fee) { w.burn(v, fee, { stuck: r() < 0.3 }); seen.strangers += 1; }
      }
      if (r() < 0.1) { w.restart(); seen.restarts += 1; }
      // A whole-round failure is what main.mjs catches.
      await w.round().catch(() => {});
      w.time += w.time % 7;
    }
    broken = false;
    for (let i = 0; i < 150; i++) await w.round();
    const lost = w.vaults.map((v, i) => deposited[i] - w.arrived(i));
    w.vaults.forEach((v, i) => {
      assert.equal(v.balance, 0n, `seed ${seed}: vault ${i} not emptied`);
      assert.ok(lost[i] >= 0n && lost[i] <= v.feeCap, `seed ${seed}: vault ${i} is missing ${lost[i]}`);
    });
    assert.deepEqual(w.state.pending, {}, `seed ${seed}: still waiting`);
    seen.byJob += w.delivered;
    seen.byCircle += w.landed.size - w.delivered;
  }
  console.log(`${cases} worlds: ${JSON.stringify(seen)}`);
  assert.ok(Object.values(seen).every((n) => n > cases / 10), "every kind of event must really happen");
});
