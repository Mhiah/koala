// The website's server, against a pretend chain and a pretend Vibed.
import assert from "node:assert/strict";
import { sign as edSign, createPrivateKey } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { connect } from "node:net";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { decodeFunctionData, erc20Abi, parseAbi } from "viem";
import { ENOUGH, health } from "../app/health.mjs";
import { history, readMove } from "../app/history.mjs";
import { website } from "../app/http.mjs";
import { vibedSandbox } from "../app/sandbox.mjs";
import { cardPrice, LIMITS, Refused, service } from "../app/service.mjs";
import { signIn, signInText } from "../app/signin.mjs";
import { devnet as net } from "../src/networks.mjs";
import { decodeVault, makeUsdcAccount, usdcAccount } from "../src/solana.mjs";
import { pretendVibed, PRICES } from "./pretend-vibed.mjs";

const NOW = 1_800_000_000, HOME = "0xd3c63f46760E01567AFc442bc92DA8c97765ccE6";
const program = new PublicKey(net.program), usdc = new PublicKey(net.usdc);
const key = (n) => Keypair.fromSeed(new Uint8Array(32).fill(n));
const refused = (work, words) => assert.rejects(work, (e) => e instanceof Refused && words.test(e.message));

function world({ vibed = pretendVibed(), balance = 50_000_000 } = {}) {
  const w = { time: NOW, height: 100, sol: 1e9, accounts: new Map(), statuses: new Map(), sent: [], held: 100_000_000n, vibed, saves: 0, state: {}, refuse: null };
  w.sponsor = key(1); w.owner = key(2);
  const conn = {
    getBalance: async () => w.sol,
    getLatestBlockhash: async () => ({ blockhash: bs58.encode(new Uint8Array(32).fill(w.height)), lastValidBlockHeight: w.height + 150 }),
    getBlockHeight: async () => w.height,
    getAccountInfo: async (k) => w.accounts.get(k.toBase58()) ?? null,
    getMultipleAccountsInfo: async (keys) => keys.map((k) => w.accounts.get(k.toBase58()) ?? null),
    // Filters as a real node does.
    getProgramAccounts: async (owner, { filters: [{ dataSize }, { memcmp }] }) => [...w.accounts].filter(([, a]) => a.owner?.equals(owner) && a.data.length === dataSize && a.data.subarray(memcmp.offset).indexOf(bs58.decode(memcmp.bytes)) === 0).map(([k, account]) => ({ pubkey: new PublicKey(k), account })),
    getSignatureStatuses: async (ids) => ({ value: ids.map((id) => w.statuses.get(id) ?? null) }),
    sendRawTransaction: async (raw) => { if (w.refuse) throw w.refuse; w.sent.push(raw); },
  };
  const circle = { depositQuote: async () => ({ forward: w.forward ?? 75_768, basisPoints: 1.3 }), quote: async () => 55_109n };
  const homes = { usdcOf: async () => w.held, gasOf: async () => { if (w.gas === undefined) throw new Error("no answer"); return w.gas; } };
  w.make = () => service({ net, conn, sponsor: w.sponsor, circle, homes, state: w.state, save: () => { w.saves++; }, clock: () => w.time * 1000,
    vibed: w.vibed && vibedSandbox({ key: "vbd_test_x", url: "https://vibed.test", fetch: w.vibed.fetch }) });
  w.app = w.make();
  w.addVault = (owner = w.owner, amount = balance, returnAt = NOW + 86_400) => {
    const id = Buffer.alloc(8, w.accounts.size + 1);
    const [vault, bump] = PublicKey.findProgramAddressSync([Buffer.from("vault"), owner.publicKey.toBuffer(), id], program);
    const data = Buffer.alloc(78);
    owner.publicKey.toBuffer().copy(data); data.writeBigInt64LE(BigInt(returnAt), 32); Buffer.from(HOME.slice(2), "hex").copy(data, 40);
    data.writeBigUInt64LE(200_000n, 60); data[68] = 6; id.copy(data, 69); data[77] = bump;
    const token = Buffer.alloc(165); token.writeBigUInt64LE(BigInt(amount), 64);
    w.accounts.set(vault.toBase58(), { owner: program, data });
    w.accounts.set(usdcAccount(usdc, vault).toBase58(), { data: token });
    return vault.toBase58();
  };
  w.approve = ({ tx }, signer = w.owner) => { const t = Transaction.from(Buffer.from(tx, "base64")); t.partialSign(signer); return t.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"); };
  w.land = (id, extra = {}) => w.statuses.set(id, { err: null, confirmationStatus: "confirmed", ...extra });
  return w;
}
const terms = (w, extra) => ({ owner: w.owner.publicKey.toBase58(), home: HOME, chain: 6, returnAt: NOW + 14 * 86_400, amount: 50_000_000, ...extra });

test("opening a vault builds exactly the terms that were asked for", async () => {
  const w = world(), made = await w.app.openVault(terms(w));
  const tx = Transaction.from(Buffer.from(made.tx, "base64"));
  assert.equal(tx.instructions.length, 3);
  const [, open, account] = tx.instructions, vault = new PublicKey(made.vault);
  assert.ok(open.programId.equals(program));
  // Read back with the job's own decoder, by placing the bytes as the program does.
  const [, bump] = PublicKey.findProgramAddressSync([Buffer.from("vault"), w.owner.publicKey.toBuffer(), open.data.subarray(1, 9)], program);
  const stored = Buffer.concat([w.owner.publicKey.toBuffer(), open.data.subarray(9, 46), open.data.subarray(1, 9), Buffer.from([bump])]);
  assert.deepEqual(decodeVault(vault, stored, program), { address: made.vault, owner: w.owner.publicKey.toBase58(), returnAt: NOW + 14 * 86_400, home: HOME.toLowerCase(), feeCap: 200_000n, chain: 6 });
  // The token instruction matches the one from Solana's own library.
  const official = createAssociatedTokenAccountIdempotentInstruction(w.sponsor.publicKey, getAssociatedTokenAddressSync(usdc, vault, true), vault, usdc);
  const mine = makeUsdcAccount({ usdc, payer: w.sponsor.publicKey, holder: vault });
  assert.deepEqual([mine.data, mine.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])], [official.data, official.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])]);
  assert.ok(account.programId.equals(official.programId));
});

test("bad terms are refused and the fee wallet signs nothing", async () => {
  const w = world();
  for (const [bad, words] of [
    [{ home: "0x0000000000000000000000000000000000000000" }, /home address/], [{ home: "0x12" }, /home address/], [{ home: undefined }, /home address/],
    [{ chain: 0 }, /Base and Arbitrum/], [{ chain: "constructor" }, /Base and Arbitrum/],
    [{ returnAt: NOW + 30 * 60 }, /return date/], [{ returnAt: NOW + 91 * 86_400 }, /return date/], [{ returnAt: 1.5 }, /return date/], [{ returnAt: "x" }, /return date/],
    [{ amount: 999_999 }, /at least 1/], [{ amount: 1e6 + 0.5 }, /at least 1/], [{ amount: 100_000_001 }, /enough USDC/],
    [{ owner: "nope" }, /Solana address/], [{ owner: usdcAccount(usdc, w.owner.publicKey).toBase58() }, /ordinary/],
  ]) await refused(w.app.openVault(terms(w, bad)), words);
  assert.deepEqual(w.state.orders, {});
  w.sol = 9_999_999;
  await refused(w.app.openVault(terms(w)), /fee wallet is empty/);
});

test("the deposit calls send the exact amount to the vault's own USDC account", async () => {
  const w = world(), vault = w.addVault(), plan = await w.app.depositPlan({ vault, amount: 50_000_000 });
  const approve = decodeFunctionData({ abi: erc20Abi, data: plan.calls[0].data });
  assert.equal(plan.calls[0].to, net.homes[6].usdc);
  assert.deepEqual(approve.args, [net.messenger, 50_000_000n]);
  const burn = decodeFunctionData({ data: plan.calls[1].data, abi: parseAbi(["function depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)"]) });
  assert.equal(plan.calls[1].to, net.messenger);
  const recipient = getAssociatedTokenAddressSync(usdc, new PublicKey(vault), true).toBuffer().toString("hex");
  assert.deepEqual(burn.args.slice(0, 5), [50_000_000n, 5, `0x${recipient}`, net.homes[6].usdc, `0x${"0".repeat(64)}`]);
  assert.equal(burn.args[5], 89_845n); // 75,768 + 10%, plus 1.3 hundredths of a percent of 50 USDC, plus 1
  assert.equal(Buffer.from(burn.args[7].slice(2), "hex").toString().replace(/\0+$/, ""), "cctp-forward");
  assert.equal(plan.home, HOME);
});

test("no deposit is offered for a vault that is missing, unfinished or due", async () => {
  const w = world();
  await refused(w.app.depositPlan({ vault: key(9).publicKey.toBase58(), amount: 5e6 }), /no vault/);
  const unready = w.addVault();
  w.accounts.delete(usdcAccount(usdc, new PublicKey(unready)).toBase58());
  await refused(w.app.depositPlan({ vault: unready, amount: 5e6 }), /cannot receive/);
  await refused(w.app.depositPlan({ vault: w.addVault(w.owner, 0, NOW + 300), amount: 5e6 }), /return date/);
  // The right shape, but owned by another program.
  const fake = w.addVault();
  w.accounts.get(fake).owner = SystemProgram.programId;
  await refused(w.app.depositPlan({ vault: fake, amount: 5e6 }), /no vault/);
});

test("only the exact transaction Koala prepared is ever sent", async () => {
  const w = world(), made = await w.app.openVault(terms(w));
  await refused(w.app.submit({ id: "constructor", tx: made.tx }), /did not prepare/);
  await refused(w.app.submit({ id: made.id, tx: "????" }), /could not be read/);
  await refused(w.app.submit({ id: made.id, tx: made.tx }), /does not match/); // not signed by the owner
  const changed = Transaction.from(Buffer.from(made.tx, "base64"));
  changed.instructions[1].data[10] ^= 1;
  changed.partialSign(w.owner);
  await refused(w.app.submit({ id: made.id, tx: changed.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64") }), /does not match/);
  const other = await w.app.openVault(terms(w));
  await refused(w.app.submit({ id: made.id, tx: w.approve(other) }), /does not match/);
  assert.equal(w.sent.length, 0);
  assert.equal((await w.app.submit({ id: made.id, tx: w.approve(made) })).status, "sent");
  await w.app.submit({ id: made.id, tx: w.approve(made) });
  assert.equal(w.sent.length, 1);
});

test("an order is done only when the chain says so", async () => {
  const w = world(), made = await w.app.openVault(terms(w)), status = async () => { await w.app.sweep(); return (await w.app.order(made)).status; };
  await w.app.submit({ id: made.id, tx: w.approve(made) });
  assert.equal(await status(), "sent");
  w.statuses.set(made.id, { err: null, confirmationStatus: "processed" });
  assert.equal(await status(), "sent");
  w.statuses.delete(made.id);
  w.height = 250; // the last block it could land in
  assert.equal(await status(), "sent");
  w.land(made.id);
  w.height = 251;
  assert.equal(await status(), "done");
  const late = await w.app.openVault(terms(w));
  w.height += 151;
  await w.app.sweep();
  assert.equal((await w.app.order(late)).status, "expired");
});

test("limits hold, and an order nobody used is given back", async () => {
  const w = world(), made = [];
  for (let i = 0; i < LIMITS.open.each; i++) made.push(await w.app.openVault(terms(w)));
  await refused(w.app.openVault(terms(w)), /most Koala pays/);
  await refused(w.app.openVault(terms(w, { home: HOME.toLowerCase() })), /most Koala pays/);
  w.height += 151;
  await w.app.sweep();
  await w.app.openVault(terms(w));
  const all = world();
  const everyone = await Promise.allSettled(Array.from({ length: LIMITS.open.all + 5 }, (_, i) => all.app.openVault(terms(all, { home: `0x${(i + 1).toString(16).padStart(40, "0")}` }))));
  assert.equal(everyone.filter((r) => r.status === "fulfilled").length, LIMITS.open.all);
});

test("a card costs what Vibed's price list says", () => {
  // Vibed's own examples: 10 costs 10.48, 100 costs 103.90, 500 costs 519.10.
  for (const [load, total] of [[10, 10.48], [100, 103.9], [500, 519.1]]) assert.equal(cardPrice(PRICES, load, false).total, Math.round(total * 1e6));
  assert.deepEqual(cardPrice(PRICES, 5, true), { load: 5e6, issue: 10_050_000, fee: 290_000, total: 15_340_000 });
  for (const load of [4, 501, 5.5, "10", NaN]) assert.throws(() => cardPrice(PRICES, load, false), Refused);
  assert.throws(() => cardPrice({}, 10, false), /not understood/);
});

test("the card's price is known before anyone connects, with the one-off cost of a first card", async () => {
  const w = world(), owner = w.owner.publicKey.toBase58();
  assert.equal((await w.app.loadPrice({ owner: null, load: 5 })).total, 15_340_000);
  assert.equal((await w.app.loadPrice({ owner, load: 5 })).total, 15_340_000);
  w.vibed.cards.push({ id: "pp_test_1", status: "active", client_ref: owner, last4: "7101", balance_usd: 0, bought: [] });
  assert.equal((await w.app.loadPrice({ owner, load: 5 })).total, 5_290_000);
});

test("a balance says whether the wallet can pay a network fee, and never guesses", async () => {
  const w = world(), ask = () => w.app.balance({ chain: 6, address: HOME });
  assert.deepEqual(await ask(), { usdc: 100_000_000, gas: null });
  w.gas = 0n;
  assert.deepEqual(await ask(), { usdc: 100_000_000, gas: false });
  w.gas = 1n;
  assert.deepEqual(await ask(), { usdc: 100_000_000, gas: true });
});

test("a card is loaded once, and only after the vault's payment lands", async () => {
  const w = world(), vault = w.addVault();
  const made = await w.app.prepareLoad({ vault, load: 20 });
  const spend = Transaction.from(Buffer.from(made.tx, "base64")).instructions[1];
  assert.equal(spend.data[0], 1);
  assert.equal(spend.data.readBigUInt64LE(1), 30_910_000n);
  assert.ok(spend.keys[4].pubkey.equals(usdcAccount(usdc, w.sponsor.publicKey)));
  // Prepared and even sent, but nothing has landed.
  await w.app.sweep();
  await w.app.submit({ id: made.id, tx: w.approve(made) });
  await w.app.sweep();
  assert.equal(w.vibed.cards.length, 0);
  await refused(w.app.prepareLoad({ vault, load: 5 }), /still open/);
  w.land(made.id);
  await w.app.sweep(); await w.app.sweep(); await w.app.sweep();
  assert.equal((await w.app.order(made)).status, "done");
  assert.equal(w.vibed.cards.length, 1);
  assert.equal(w.vibed.cards[0].balance_usd, 20);
  const more = await w.app.prepareLoad({ vault, load: 10 });
  assert.equal(more.price.total, 10_480_000);
  w.land(more.id);
  await w.app.sweep();
  assert.deepEqual([w.vibed.cards.length, w.vibed.cards[0].balance_usd], [1, 30]);
});

test("a payment that failed on chain never loads a card", async () => {
  const w = world(), made = await w.app.prepareLoad({ vault: w.addVault(), load: 5 });
  w.land(made.id, { err: { InstructionError: [1, "x"] } });
  await w.app.sweep();
  assert.equal((await w.app.order(made)).status, "failed");
  assert.equal(w.vibed.payments.size, 0);
});

test("if Vibed is down or the server restarts, a paid card still loads, once", async () => {
  const w = world(), made = await w.app.prepareLoad({ vault: w.addVault(), load: 5 });
  w.land(made.id);
  w.vibed.down = true;
  await w.app.sweep();
  assert.equal((await w.app.order(made)).status, "loading");
  w.vibed.down = false;
  // Stopped straight after Vibed made the payment, before its ID was saved.
  await w.vibed.fetch("https://vibed.test/payments", { method: "POST", headers: { "idempotency-key": made.id }, body: JSON.stringify({ type: "card", amount_usd: 5, client_ref: w.owner.publicKey.toBase58() }) });
  w.state = JSON.parse(JSON.stringify(w.state));
  w.app = w.make();
  await w.app.sweep(); await w.app.sweep();
  assert.equal((await w.app.order(made)).status, "done");
  assert.deepEqual([w.vibed.payments.size, w.vibed.cards.length], [1, 1]);
});

test("a refused or live payment is never shown as a loaded card", async () => {
  const bad = world({ vibed: pretendVibed({ payStatus: "failed" }) }), made = await bad.app.prepareLoad({ vault: bad.addVault(), load: 5 });
  bad.land(made.id);
  await bad.app.sweep();
  assert.deepEqual([(await bad.app.order(made)).status, bad.vibed.cards.length], ["stuck", 0]);
  const live = world({ vibed: pretendVibed({ livemode: true }) }), paid = await live.app.prepareLoad({ vault: live.addVault(), load: 5 });
  live.land(paid.id);
  await live.app.sweep();
  assert.equal((await live.app.order(paid)).status, "loading");
  assert.ok(!live.vibed.calls.some((c) => c.includes("/sandbox/")));
  for (const wrong of ["vbd_live_abc", "", undefined]) assert.throws(() => vibedSandbox({ key: wrong }), /test key/);
});

test("the vault must hold enough, and cards can be switched off", async () => {
  const w = world({ balance: 15_339_999 });
  await refused(w.app.prepareLoad({ vault: w.addVault(), load: 5 }), /not hold enough/);
  const off = world({ vibed: null });
  await refused(off.app.prepareLoad({ vault: off.addVault(), load: 5 }), /switched off/);
  await refused(off.app.card(off.owner.publicKey.toBase58()), /switched off/);
});

test("sending home early needs the owner, and nobody else", async () => {
  const w = world(), vault = w.addVault(), made = await w.app.prepareHome({ vault });
  const home = Transaction.from(Buffer.from(made.tx, "base64")).instructions[1];
  assert.equal(home.data[0], 2);
  assert.equal(home.data.readBigUInt64LE(1), 60_620n); // Circle's 55,109 plus 10%
  assert.ok(home.keys[0].pubkey.equals(w.owner.publicKey) && home.keys[0].isSigner);
  await refused(w.app.submit({ id: made.id, tx: w.approve({ tx: made.tx }, w.owner).slice(0, 40) }), /could not be read|does not match/);
  await refused(w.app.prepareHome({ vault: w.addVault(w.owner, 60_620) }), /not enough/);
});

const sol = (pair, text) => edSign(null, Buffer.from(text), createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), pair.secretKey.subarray(0, 32)]), format: "der", type: "pkcs8" })).toString("base64");

test("signing in proves the wallet, the site and the time", () => {
  let now = NOW * 1000;
  const s = signIn({ clock: () => now }), owner = key(2).publicKey.toBase58(), host = "koala.test", time = new Date(now).toISOString();
  const good = { host, owner, time, signature: sol(key(2), signInText({ host, owner, time })) };
  const session = s.start(good);
  assert.equal(s.owner(session), owner);
  assert.equal(s.start({ ...good, signature: sol(key(3), signInText({ host, owner, time })) }), null);
  assert.equal(s.start({ ...good, owner: key(3).publicKey.toBase58() }), null);
  assert.equal(s.start({ ...good, host: "evil.test" }), null);
  assert.equal(s.start({ ...good, time: "never" }), null);
  for (const bad of [{ owner: "not an address" }, { owner: undefined }, { signature: undefined }, { signature: "????" }]) assert.equal(s.start({ ...good, ...bad }), null);
  for (const forged of [session.replace(owner, key(3).publicKey.toBase58()), session.slice(0, -2), `${owner}.${now + 1e9}.`, "", undefined, "a.b.c"]) assert.equal(s.owner(forged), null);
  now += 31 * 60_000;
  assert.equal(s.owner(session), null);
  assert.equal(s.start(good), null);
});

test("history tells money in, card payments and trips home apart", async () => {
  const token = usdcAccount(usdc, key(5).publicKey).toBase58(), circleKey = "CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe";
  const tx = (before, after, extra = [], err = null) => ({ blockTime: 7, transaction: { message: { staticAccountKeys: ["x", token, ...extra] } },
    meta: { err, preTokenBalances: before === null ? [] : [{ accountIndex: 1, uiTokenAmount: { amount: String(before) } }], postTokenBalances: [{ accountIndex: 1, uiTokenAmount: { amount: String(after) } }] } });
  const chain = { in: tx(null, 50, [circleKey]), card: tx(50, 20), other: tx(20, 15), home: tx(15, 0, [circleKey]), nothing: tx(5, 5), late: null };
  assert.equal(readMove(tx(5, 9, [], { bad: 1 }), token), null);
  // Money sent straight to the vault on Solana did not come from Base.
  assert.deepEqual([readMove(tx(5, 9), token).bridged, readMove(tx(5, 9, [circleKey]), token).bridged], [false, true]);
  let delivered = false;
  const read = history({ loadOf: (id) => (id === "card" ? 20 : null),
    conn: { getSignaturesForAddress: async () => Object.keys(chain).map((signature) => ({ signature, err: null })), getTransaction: async (id) => chain[id] },
    circle: { messages: async () => [{ nonce: "0x1", forwardTx: "0xabc", recipient: HOME }] }, homes: { received: async () => delivered, landed: async () => ({ amount: 14, time: 9 }) } });
  const kinds = (list) => list.map((m) => [m.kind, m.amount]);
  const first = await read({ token, chain: 6 });
  assert.deepEqual(kinds(first), [["in", 50], ["card", 30], ["spent", 5], ["home", 15]]);
  // Circle naming a transaction is not proof. Only the home chain's answer is.
  assert.deepEqual(first[3].trip, { arrived: false });
  delivered = true;
  assert.deepEqual((await read({ token, chain: 6 }))[3].trip, { arrived: true, tx: "0xabc", amount: 14, time: 9 });
});

test("the web server guards cards, other sites and files", async (t) => {
  const w = world(), vault = w.addVault(), signin = signIn();
  const load = await w.app.prepareLoad({ vault, load: 5 });
  w.land(load.id);
  await w.app.sweep();
  const root = fileURLToPath(new URL("../../web", import.meta.url));
  const server = website({ app: w.app, about: {}, vaultView: w.app.readVault, signin, root });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const { port } = server.address(), host = `127.0.0.1:${port}`;
  const ask = (path, { body, headers = {} } = {}) => new Promise((done, fail) => http.request({ port, path, method: body ? "POST" : "GET", headers: { host, ...(body && { origin: `http://${host}` }), ...headers } }, async (res) => {
    let text = ""; for await (const part of res) text += part;
    done({ status: res.statusCode, headers: res.headers, text });
  }).on("error", fail).end(body));

  assert.equal((await ask("/api/card")).status, 401);
  assert.equal((await ask("/api/card/details", { body: "{}" })).status, 401);
  const enter = async (n) => {
    const owner = key(n).publicKey.toBase58(), time = new Date().toISOString();
    const res = await ask("/api/signin", { body: JSON.stringify({ owner, time, signature: sol(key(n), signInText({ host, owner, time })) }) });
    assert.match(res.headers["set-cookie"][0], /HttpOnly; SameSite=Strict/);
    return { cookie: res.headers["set-cookie"][0].split(";")[0] };
  };
  const mine = await enter(2), stranger = await enter(3);
  const details = await ask("/api/card/details", { body: "{}", headers: mine });
  assert.equal(JSON.parse(details.text).number, "4000000000007101");
  assert.equal(details.headers["cache-control"], "no-store");
  assert.equal((await ask("/api/card", { headers: stranger })).text, "null");
  assert.equal((await ask("/api/card/details", { body: JSON.stringify({ owner: key(2).publicKey.toBase58(), id: "pp_test_1" }), headers: stranger })).status, 400);
  for (const origin of ["https://evil.test", ""]) assert.equal((await ask("/api/card/freeze", { body: `{"on":true}`, headers: { ...mine, origin } })).status, 403);
  assert.equal(w.vibed.cards[0].frozen, false);
  assert.equal(JSON.parse((await ask("/api/card/freeze", { body: `{"on":true}`, headers: mine })).text).frozen, true);
  assert.equal(JSON.parse((await ask("/api/card/freeze", { body: `{"on":false}`, headers: mine })).text).frozen, false);

  const page = await ask("/");
  assert.equal(page.status, 200);
  assert.match(page.headers["content-security-policy"], /script-src 'self'/);
  for (const path of ["/../job/package.json", "/%2e%2e/job/package.json", "/constructor", "/api/constructor", "/.env"]) assert.equal((await ask(path)).status, 404, path);
  assert.equal((await ask("/api/submit", { body: "[1]" })).status, 400);
  assert.equal((await ask("/api/submit", { body: `{"a":"${"x".repeat(11_000)}"}` })).status, 400);
  w.vibed.down = true;
  const down = await ask("/api/card", { headers: mine });
  assert.deepEqual([down.status, /vbd_test|vibed\.test/.test(down.text)], [502, false]);
  let last;
  for (let i = 0; i < 250; i++) last = await ask("/api/about");
  assert.equal(last.status, 429);
});

test("a declined card payment does not block the next one, and only the newest is sent", async () => {
  const w = world(), vault = w.addVault();
  const first = await w.app.prepareLoad({ vault, load: 20 });
  const second = await w.app.prepareLoad({ vault, load: 5 });
  await refused(w.app.submit({ id: first.id, tx: w.approve(first) }), /newer card payment/);
  assert.equal(w.sent.length, 0);
  assert.equal((await w.app.submit({ id: second.id, tx: w.approve(second) })).status, "sent");
  // Once one is really on its way, the next has to wait.
  await refused(w.app.prepareLoad({ vault, load: 5 }), /still open/);
  // The owner holds a signed copy of the first and could send it alone. If the
  // vault paid, the card is still loaded.
  w.land(second.id); w.land(first.id);
  await w.app.sweep();
  assert.deepEqual([w.state.orders[first.id].status, w.state.orders[second.id].status], ["done", "done"]);
});

test("a payment Vibed is still working on is not called done", async () => {
  const vibed = pretendVibed({ payStatus: "processing" }), w = world({ vibed }), vault = w.addVault();
  const order = await w.app.prepareLoad({ vault, load: 20 });
  await w.app.submit({ id: order.id, tx: w.approve(order) });
  w.land(order.id);
  await w.app.sweep();
  assert.equal((await w.app.order({ id: order.id })).status, "loading");
  for (const payment of vibed.payments.values()) payment.status = "completed";
  await w.app.sweep();
  assert.equal((await w.app.order({ id: order.id })).status, "done");
});

test("a card is never shown to someone else, even if Vibed ignores who asked", async () => {
  const vibed = pretendVibed(), w = world({ vibed }), owner = w.owner.publicKey.toBase58(), stranger = key(9).publicKey.toBase58();
  vibed.cards.push({ id: "pp_test_1", status: "active", client_ref: owner, last4: "7101", expiry: "12/29", balance_usd: 20, frozen: false, bought: [] });
  const honest = vibed.fetch;
  vibed.fetch = async (url, options) => (url.includes("client_ref=") ? { ok: true, status: 200, json: async () => ({ data: vibed.cards.map(({ bought, ...c }) => c) }) } : honest(url, options));
  w.app = w.make();
  assert.equal((await w.app.card(owner)).last4, "7101");
  assert.equal(await w.app.card(stranger), null);
  await refused(w.app.cardDetails(stranger), /do not have a card/);
});

test("the card's list shows purchases with their sign, and not the loads", async () => {
  // Vibed's real sandbox lists loads among the purchases and sends purchases as negative amounts.
  const w = world(), vault = w.addVault(), owner = w.owner.publicKey.toBase58();
  const order = await w.app.prepareLoad({ vault, load: 20 });
  await w.app.submit({ id: order.id, tx: w.approve(order) });
  w.land(order.id);
  await w.app.sweep();
  assert.deepEqual((await w.app.card(owner)).purchases, []);
  const { balance, purchases } = await w.app.testPurchase(owner);
  assert.deepEqual([balance, purchases.map((p) => [p.what, p.amount, p.status])], [17_500_000, [["TEST SHOP", -2_500_000, "success"]]]);
});

const visit = async (options, work) => {
  const server = website({ app: {}, about: { cards: true }, vaultView: null, signin: signIn(), root: fileURLToPath(new URL("../../web", import.meta.url)), ...options });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try { await work((path, headers) => fetch(`http://127.0.0.1:${server.address().port}${path}`, { headers })); } finally { server.close(); server.closeAllConnections(); }
};

test("behind a host, one busy visitor does not lock out the others", async () => {
  await visit({ behindProxy: true }, async (ask) => {
    let last;
    for (let i = 0; i < 250; i++) last = await ask("/api/about", { "x-real-ip": "203.0.113.1" });
    assert.equal(last.status, 429);
    assert.equal((await ask("/api/about", { "x-real-ip": "203.0.113.2" })).status, 200);
  });
});

test("without a host in front, a visitor cannot pretend to be someone new", async () => {
  await visit({}, async (ask) => {
    let last;
    for (let i = 0; i < 250; i++) last = await ask("/api/about", { "x-real-ip": `203.0.113.${i}` });
    assert.equal(last.status, 429);
  });
});

test("the site says when it needs its owner, and never guesses", async () => {
  let time = 1e12, sol = ENOUGH.sol, usdc = ENOUGH.usdc, heard = time, reads = 0;
  const well = health({ clock: () => time, sol: async () => { reads++; return sol; }, usdc: { Base: async () => usdc }, heard: () => { if (heard === null) throw new Error("no file"); return heard; } });
  const later = async (ms = 60_000) => { time += ms; return well(); };
  assert.deepEqual(await well(), { ok: true, feeWallet: "ok", deliveryBase: "ok", returnJob: "ok" });
  await Promise.all([well(), well()]);
  assert.equal(reads, 1);
  sol = ENOUGH.sol - 1; heard = time;
  assert.deepEqual(await later(), { ok: false, feeWallet: "low", deliveryBase: "ok", returnJob: "ok" });
  sol = ENOUGH.sol; usdc = ENOUGH.usdc - 1n;
  assert.deepEqual(await later(), { ok: false, feeWallet: "ok", deliveryBase: "low", returnJob: "ok" });
  usdc = ENOUGH.usdc;
  assert.equal((await later(ENOUGH.quietMs)).returnJob, "stopped");
  heard = null;
  assert.deepEqual(await later(), { ok: false, feeWallet: "ok", deliveryBase: "ok", returnJob: "unknown" });
  await visit({ health: well }, async (ask) => {
    assert.equal((await ask("/api/health")).status, 503);
    heard = time += 60_000;
    assert.equal((await ask("/api/health")).status, 200);
  });
});

test("little test ETH left is said, and does not make the site unwell", async () => {
  const good = { sol: async () => ENOUGH.sol }, ask = (gift) => health({ ...good, gift })();
  assert.deepEqual(await ask(async () => ENOUGH.gift), { ok: true, feeWallet: "ok", gift: "ok" });
  assert.deepEqual(await ask(async () => ENOUGH.gift - 1n), { ok: true, feeWallet: "ok", gift: "low" });
  assert.deepEqual(await ask(async () => { throw new Error("no answer"); }), { ok: true, feeWallet: "ok", gift: "unknown" });
});

test("a gift is asked for from the site itself, as the visitor the host names", async () => {
  const asked = [], gift = { give: async (who) => { asked.push(who); return { tx: "0x1" }; } };
  const post = (port, headers) => fetch(`http://127.0.0.1:${port}/api/gift`, { method: "POST", headers, body: JSON.stringify({ address: HOME, from: "someone else" }) });
  const run = async (options, headers, own = true) => {
    const server = website({ app: {}, gift, about: {}, vaultView: null, signin: signIn(), root: fileURLToPath(new URL("../../web", import.meta.url)), ...options });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address();
    try { return (await post(port, { origin: own ? `http://127.0.0.1:${port}` : "https://evil.test", ...headers })).status; } finally { server.close(); server.closeAllConnections(); }
  };
  assert.equal(await run({ behindProxy: true }, { "x-real-ip": "203.0.113.9" }), 200);
  assert.deepEqual(asked, [{ address: HOME, from: "203.0.113.9" }]);
  assert.equal(await run({}, { "x-real-ip": "203.0.113.9" }), 200);
  assert.equal(asked[1].from, "127.0.0.1");
  assert.equal(await run({}, {}, false), 403);
  assert.equal(await run({ gift: null }, {}), 404);
  assert.equal(asked.length, 2);
});

test("the account card payments go to is made once", async () => {
  const w = world(), till = usdcAccount(usdc, w.sponsor.publicKey);
  assert.equal(await w.app.prepareTill(), true);
  const [made] = Transaction.from(w.sent[0]).instructions;
  assert.deepEqual([w.sent.length, made.keys[1].pubkey.equals(till), Transaction.from(w.sent[0]).verifySignatures()], [1, true, true]);
  w.accounts.set(till.toBase58(), { data: Buffer.alloc(165) });
  assert.equal(await w.app.prepareTill(), false);
  assert.equal(w.sent.length, 1);
});

test("the cost of the trip is quoted both ways, and a strange price stops it", async () => {
  const w = world();
  // In: 75,768 + 10%, plus 1.3 hundredths of a percent of 50 USDC, plus 1. Home: 55,109 + 10%.
  assert.deepEqual(await w.app.quote({ chain: 6, amount: 50_000_000 }), { depositFee: 89_845, homeFee: 60_620, homeFeeCap: 200_000 });
  for (const amount of [-1, 1.5, "5", undefined, 2 ** 53]) await refused(w.app.quote({ chain: 6, amount }), /not an amount/);
  await refused(w.app.quote({ chain: 1, amount: 5 }), /Base and Arbitrum/);
  w.forward = 454_544; // With 10% and the rest, this is exactly 0.50.
  assert.equal((await w.app.quote({ chain: 6, amount: 0 })).depositFee, 499_999);
  w.forward = 454_546;
  await refused(w.app.quote({ chain: 6, amount: 0 }), /unusually high/);
  await refused(w.app.depositPlan({ vault: w.addVault(), amount: 5e6 }), /unusually high/);
});

test("a wallet sees its own vaults only, newest first", async () => {
  const w = world(), early = w.addVault(w.owner, 1, NOW + 5_000), late = w.addVault(w.owner, 1, NOW + 9_000);
  w.addVault(key(3));
  // Anyone can make a record that names an owner. Its address gives it away.
  const copied = Buffer.from(w.accounts.get(early).data);
  w.accounts.set(key(8).publicKey.toBase58(), { owner: program, data: copied });
  assert.deepEqual(await w.app.vaults({ owner: w.owner.publicKey.toBase58() }), [{ address: late, returnAt: NOW + 9_000, chain: 6 }, { address: early, returnAt: NOW + 5_000, chain: 6 }]);
  assert.deepEqual(await w.app.vaults({ owner: key(4).publicKey.toBase58() }), []);
  await refused(w.app.vaults({ owner: "nope" }), /Solana address/);
});

test("an order Solana refuses, or never answers about, is watched until it can no longer land", async () => {
  for (const [fault, note] of [[Object.assign(new Error("bad"), { logs: [] }), "Solana refused it"], [new Error("Simulation failed"), "Solana refused it"], [new Error("timed out"), undefined]]) {
    const w = world(), made = await w.app.openVault(terms(w));
    w.refuse = fault;
    assert.deepEqual(await w.app.submit({ id: made.id, tx: w.approve(made) }), { id: made.id, kind: "open", vault: made.vault, status: "sent", note });
    w.refuse = null;
    await w.app.sweep();
    assert.equal(w.sent.length, 1, "it is sent again while it could still land");
    w.height += 150;
    await w.app.sweep();
    assert.equal((await w.app.order(made)).status, "sent");
    w.height += 1;
    await w.app.sweep();
    assert.equal((await w.app.order(made)).status, "expired");
  }
});

// Regression: a hidden origin was reported as a service Koala could not reach, and an
// address that cannot be read as a fault of the server.
test("requests that make no sense are refused, and none is a fault of the server", async () => {
  const faults = [], server = website({ app: { submit: async () => ({}) }, about: {}, vaultView: null, signin: signIn(), behindProxy: true, secure: true, log: (...what) => faults.push(what), root: fileURLToPath(new URL("../../web", import.meta.url)) });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const raw = (text) => new Promise((done) => {
    let got = ""; const line = connect(server.address().port, "127.0.0.1", () => line.write(text));
    line.on("data", (part) => { got += part; }).on("error", () => {}).on("close", () => done({ status: Number(got.split(" ")[1]), got }));
  });
  const post = (headers, body = "{}") => raw(`POST /api/submit HTTP/1.1\r\nHost: koala\r\n${headers}Content-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
  try {
    assert.equal((await post("Origin: https://koala\r\n")).status, 200);
    for (const origin of ["Origin: null\r\n", "Origin: https://evil.test\r\n", "Origin: koala\r\n", ""]) assert.equal((await post(origin)).status, 403, origin);
    const odd = await raw("GET // HTTP/1.1\r\nHost: koala\r\nConnection: close\r\n\r\n");
    assert.equal(odd.status, 400);
    assert.match(odd.got, /strict-transport-security: max-age=31536000/i);
    for (const path of ["/../job/package.json", "/%2e%2e/job/package.json", "/..%2fjob/package.json", "/api/constructor", "/api/__proto__"]) assert.equal((await raw(`GET ${path} HTTP/1.1\r\nHost: koala\r\nConnection: close\r\n\r\n`)).status, 404, path);

    // The same sequence every time: numbers from a fixed start.
    let n = 7; const pick = (from) => from[(n = (n * 48271) % 2147483647) % from.length];
    for (let i = 0; i < 600; i++) {
      const text = Array.from({ length: 1 + (n % 30) }, () => pick(["/", ".", "%2e", "%00", "?", "#", "&", "=", "a", "api", "{", '"', "null", "[", "-1", "é", "//", ":", "@", "1e999"])).join("");
      const sent = pick([() => raw(`GET /${Buffer.from(text).toString("latin1")} HTTP/1.1\r\nHost: koala\r\nX-Real-IP: ${i}\r\nConnection: close\r\n\r\n`), () => post(`Origin: https://koala\r\nX-Real-IP: ${i}\r\n`, encodeURI(text)), () => post(`Origin: ${encodeURI(text)}\r\nX-Real-IP: ${i}\r\n`)]);
      assert.ok([200, 400, 403, 404].includes((await sent()).status), text);
    }
    assert.deepEqual(faults, []);
  } finally { server.close(); server.closeAllConnections(); }
});

// Regression: the rest of an oversized request stayed on the connection, so the next request on it waited for seconds.
test("a connection with an unread request on it is closed", async () => {
  const server = website({ app: {}, about: {}, vaultView: null, signin: signIn(), root: fileURLToPath(new URL("../../web", import.meta.url)) });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const ask = (origin, size) => new Promise((done) => {
    const line = connect(server.address().port, "127.0.0.1", () => line.write(`POST /api/submit HTTP/1.1\r\nHost: koala\r\nOrigin: ${origin}\r\nContent-Length: 50000\r\n\r\n${"x".repeat(size)}`));
    line.once("data", (part) => { done(String(part)); line.destroy(); }).on("error", () => {});
  });
  try {
    for (const [origin, size, status] of [["https://koala", 20_000, 400], ["https://evil.test", 10, 403]]) {
      const answer = await ask(origin, size);
      assert.match(answer, new RegExp(`^HTTP/1.1 ${status} `));
      assert.match(answer, /\r\nconnection: close\r\n/i);
    }
  } finally { server.close(); server.closeAllConnections(); }
});
