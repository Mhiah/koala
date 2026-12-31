// The live app's rules around real wallets, with pretend wallets and a pretend
// server: who it waits for, how long, and what it says about money on its way.
import assert from "node:assert/strict";
import { test } from "node:test";

const page = new EventTarget();
globalThis.addEventListener = page.addEventListener.bind(page);
globalThis.dispatchEvent = page.dispatchEvent.bind(page);
const { live } = await import("../../web/live.js");
const { look, onAsking } = await import("../../web/wallets.js");

const ME = "0xd3c63f46760E01567AFc442bc92DA8c97765ccE6", OTHER = `0x${"22".repeat(20)}`, never = () => new Promise(() => {});
const HOMES = { 6: { name: "Base", chainId: 84532, network: "Base Sepolia", rpc: "", explorer: "https://scan.test" } };

let made = 0;
async function setup({ wait = async (ms) => (ms >= 60_000 ? never() : undefined), clock = Date.now } = {}) {
  const n = ++made, on = {}, kept = new Map(), w = { asked: [], calls: [], told: 0, moves: [], receipt: "0x1", order: { status: "done" }, sign: async (t) => t, gas: true };
  const provider = { on: (event, then) => { on[event] = then; }, request: async ({ method, params }) => {
    if (method === "eth_requestAccounts") return w.connect ? w.connect() : [ME];
    if (method === "eth_accounts") return [ME];
    if (method === "eth_chainId") return "0x14a34";
    if (method === "eth_sendTransaction") { w.calls.push(params[0].data); return `0x${w.calls.length}`; }
    if (method === "eth_getTransactionReceipt") return { status: params[0] === w.failing ? "0x0" : w.receipt };
  } };
  const solana = { name: `Sol ${n}`, features: {
    "standard:connect": { connect: async () => ({ accounts: [{ address: "SolanaMe" }] }) }, "standard:events": { on: (event, then) => { on[event] = then; } },
    "solana:signTransaction": { signTransaction: async ({ transaction }) => [{ signedTransaction: await w.sign(transaction) }] } } };
  dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: `evm-${n}`, name: `Evm ${n}` }, provider } }));
  dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: ({ register }) => register(solana) }));
  look();
  globalThis.fetch = async (path, options) => {
    const url = new URL(path, "http://koala"), body = options?.body && JSON.parse(options.body);
    w.asked.push([url.pathname, body ?? Object.fromEntries(url.searchParams)]);
    if (url.pathname === "/api/gift") { w.gas = w.giftFails ? w.gas : true; }
    const reply = { "/api/gift": { tx: "0x9" }, "/api/about": { cards: true, gift: { chain: 6 }, homes: HOMES }, "/api/order": w.order, "/api/submit": {}, "/api/balance": { usdc: 7, gas: w.gas },
      "/api/card/load": { id: "one", tx: "AAAA" }, "/api/card/price": { total: 1 }, "/api/vault": { address: "V", balance: 1, moves: w.moves },
      "/api/vault/deposit": { chainId: 84532, home: ME, calls: [{ to: "0x1", data: "allow" }, { to: "0x2", data: "send" }] } }[url.pathname];
    return { ok: true, status: 200, json: async () => structuredClone(reply) };
  };
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  w.app = await live({ store, onChange: () => { w.told++; }, wait, clock });
  w.names = [`evm-${n}`, `Sol ${n}`];
  w.enter = async () => { await w.app.connect("evm", w.names[0]); await w.app.connect("solana", w.names[1]); };
  w.fire = (event, value) => on[event](value);
  w.sent = () => w.asked.filter(([p]) => p === "/api/submit").length;
  return w;
}

test("a wallet repeating the same account does not disturb the page, and a new account does", async () => {
  // Real wallets announce "change" after an approval, even when nothing changed.
  const w = await setup();
  await w.enter();
  w.fire("accountsChanged", [ME.toLowerCase()]);
  w.fire("change", { accounts: [{ address: "SolanaMe" }] });
  assert.equal(w.told, 0);
  w.fire("accountsChanged", [OTHER]);
  w.fire("change", { accounts: [{ address: "SomeoneElse" }] });
  assert.deepEqual([w.told, w.app.me.evm, w.app.me.solana], [2, OTHER, "SomeoneElse"]);
  w.fire("accountsChanged", []);
  assert.deepEqual([w.told, w.app.me.evm], [3, null]);
});

test("the page is told which wallet it is waiting for, and when that ends", async () => {
  const w = await setup(), heard = [];
  onAsking((ask) => heard.push(ask && [ask.name, ask.what]));
  await w.enter();
  const [evm, sol] = [w.names[0].replace("evm-", "Evm "), w.names[1]];
  assert.deepEqual(heard, [[evm, "connect"], null, [sol, "connect"], null]);
  heard.length = 0;
  w.connect = async () => { throw Object.assign(new Error("no"), { code: 4001 }); };
  await assert.rejects(w.app.connect("evm", w.names[0]), /declined/);
  assert.deepEqual(heard, [[evm, "connect"], null]);
  heard.length = 0;
  await w.app.deposit("V", 5e6, () => {});
  await w.app.load(5, "V");
  assert.deepEqual(heard, [[evm, "send"], null, [evm, "send"], null, [sol, "approve"], null]);
  onAsking(() => {});
});

test("an older question ending does not hide a newer one", async () => {
  const w = await setup(), heard = [];
  let answer;
  w.connect = () => new Promise((done) => { answer = () => done([ME]); });
  onAsking((ask) => heard.push(ask?.name ?? null));
  const first = w.app.connect("evm", w.names[0]);
  w.sign = never;
  await w.app.connect("solana", w.names[1]);
  heard.length = 0;
  w.app.load(5, "V").catch(() => {});
  await new Promise((done) => setTimeout(done, 5));
  answer();
  await first;
  assert.deepEqual(heard, [w.names[1]]);
  onAsking(() => {});
});

test("an approval nobody answers is given up, and is not sent if it comes later", async () => {
  let late;
  const w = await setup({ wait: async () => {} });
  await w.enter();
  w.sign = () => new Promise((done) => { late = done; });
  await assert.rejects(w.app.load(5, "V"), /expired.*No money moved/);
  late("AAAA");
  await new Promise((done) => setTimeout(done, 5));
  assert.equal(w.sent(), 0);
});

test("an approval that came too late says so, and any other refusal does not", async () => {
  let time = 0, slow = 60_000;
  const w = await setup({ clock: () => time });
  await w.enter();
  w.order = { status: "expired" };
  w.sign = async (t) => { time += slow; return t; };
  await assert.rejects(w.app.load(5, "V"), /too late.*No money moved/);
  slow = 1000;
  await assert.rejects(w.app.load(5, "V"), /^Error: Solana did not accept it\. No money moved/);
});

test("adding money is tracked on its own, next to what was sent before", async () => {
  const w = await setup();
  await w.enter();
  await w.app.deposit("V", 12e6, () => {});
  assert.equal(w.app.pending("V").amount, 12e6);
  w.app.choose("V");
  const now = Math.floor(Date.now() / 1000), first = { kind: "in", amount: 11.9e6, time: now, bridged: true };
  // USDC someone added on Solana is not the money that left Base.
  w.moves = [{ kind: "in", amount: 1, time: now, bridged: false }];
  await w.app.vault();
  assert.equal(w.app.pending("V").amount, 12e6);
  w.moves = [first];
  assert.equal((await w.app.vault()).sent, 12e6);
  assert.equal(w.app.pending("V"), null);
  // The first arrival is seconds old, and must not be taken for the second.
  await w.app.deposit("V", 4e6, () => {});
  await w.app.vault();
  assert.equal(w.app.pending("V").amount, 4e6);
  w.moves = [{ ...first, amount: 3.9e6 }, first];
  assert.equal((await w.app.vault()).sent, 16e6);
  assert.equal(w.app.pending("V"), null);
  // One that fails leaves the record as it was.
  w.failing = `0x${w.calls.length + 2}`;
  await assert.rejects(w.app.deposit("V", 9e6, () => {}), /still in your wallet/);
  assert.equal(w.app.pending("V"), null);
  assert.equal((await w.app.vault()).sent, 16e6);
});

test("the card's price can be asked before any wallet is connected", async () => {
  const w = await setup();
  await w.app.price(5);
  assert.deepEqual(w.asked.at(-1), ["/api/card/price", { load: "5" }]);
  await w.enter();
  await w.app.price(5);
  assert.deepEqual(w.asked.at(-1), ["/api/card/price", { load: "5", owner: "SolanaMe" }]);
});

test("asking for test ETH waits until it is there, and says so if it is not", async () => {
  const w = await setup();
  await assert.rejects(w.app.askGift(), /Connect your Base wallet/);
  await w.enter();
  w.gas = false;
  await w.app.askGift();
  assert.deepEqual([w.app.me.gas, w.asked.filter(([p]) => p === "/api/gift").map(([, b]) => b)], [true, [{ address: ME }]]);
  w.gas = false; w.giftFails = true;
  await assert.rejects(w.app.askGift(), /taking longer than usual/);
  assert.equal(w.app.me.gas, false);
});

test("a wallet with no test ETH is stopped before anything is opened", async () => {
  const w = await setup();
  await w.enter();
  w.gas = false;
  assert.equal(await w.app.balance(6), 7);
  assert.equal(w.app.me.gas, false);
  await assert.rejects(w.app.start({ chain: 6, amount: 5e6, returnAt: 1 }, () => {}), /no test ETH/);
  assert.ok(!w.asked.some(([p]) => p === "/api/vault/open"));
  await assert.rejects(w.app.deposit("V", 5e6, () => {}), /no test ETH/);
  assert.equal(w.calls.length, 0);
  // Not knowing is no reason to stop someone.
  w.gas = null;
  await w.app.deposit("V", 5e6, () => {});
  assert.equal(w.calls.length, 2);
});
