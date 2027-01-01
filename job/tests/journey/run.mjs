// Runs the whole website on this computer, to try every step without test funds:
//
//   node tests/journey/run.mjs        then open http://localhost:8790
//
// Real: the pages, the server, the vault program and copies of Circle's Solana
// programs, on a local Solana. Pretend: Base, Circle's delivery between chains,
// Vibed and the two wallets. So this proves the site works, not the bridge.
import { spawn } from "node:child_process";
import { createPrivateKey, sign } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMintToInstruction } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, Transaction } from "@solana/web3.js";
import { decodeFunctionData, erc20Abi, keccak256, parseAbi, toHex } from "viem";
import { GIFT, gifts } from "../../app/gift.mjs";
import { history } from "../../app/history.mjs";
import { website } from "../../app/http.mjs";
import { vibedSandbox } from "../../app/sandbox.mjs";
import { FEE_CAP, service } from "../../app/service.mjs";
import { signIn } from "../../app/signin.mjs";
import { trials } from "../../app/trial.mjs";
import { devnet } from "../../src/networks.mjs";
import { CIRCLE, makeUsdcAccount } from "../../src/solana.mjs";
import { pretendVibed } from "../pretend-vibed.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, "../../..");
const FIX = path.join(REPO, "tests/vault/fixtures/devnet"), PORT = Number(process.env.PORT ?? 8790), RPC = 18899;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "koala-journey-"));
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (...words) => console.log(...words);

// Fresh keys, used only on this local chain.
const sponsor = Keypair.generate(), owner = Keypair.generate(), printer = Keypair.generate();
const HOME = "0x71C4e09bA2f64D1c83b05E7746c2F80a51d39aF2".toLowerCase(), OTHER = `0x${"22".repeat(20)}`;

const accounts = fs.readdirSync(FIX).filter((f) => f.endsWith(".json")).flatMap((f) => {
  const saved = JSON.parse(fs.readFileSync(path.join(FIX, f), "utf8"));
  saved.account.rentEpoch = 0; // the real value is too large for JavaScript to keep exactly
  if (f === "usdc_mint.json") {
    // The one change: this runner may print USDC, to stand in for Circle's delivery.
    const data = Buffer.from(saved.account.data[0], "base64");
    printer.publicKey.toBuffer().copy(data, 4);
    saved.account.data[0] = data.toString("base64");
  }
  const file = path.join(dir, f);
  fs.writeFileSync(file, JSON.stringify(saved));
  return ["--account", saved.pubkey, file];
});
const chain = spawn("solana-test-validator", ["--ledger", path.join(dir, "ledger"), "--rpc-port", String(RPC), "--faucet-port", "19900", "--gossip-port", "18001", "--dynamic-port-range", "18002-18040", "--quiet", "--reset",
  "--bpf-program", devnet.program, path.join(REPO, "contracts/vault/target/devnet/koala_vault.so"),
  "--bpf-program", CIRCLE.toBase58(), path.join(FIX, "token_messenger_minter_v2.so"),
  "--bpf-program", "CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC", path.join(FIX, "message_transmitter_v2.so"), ...accounts], { stdio: "inherit" });
const stop = () => { chain.kill(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(); };
process.on("SIGINT", stop).on("SIGTERM", stop);
chain.on("exit", (code) => { log("the local Solana stopped", code); process.exit(1); });

const conn = new Connection(`http://127.0.0.1:${RPC}`, "confirmed");
for (let i = 0; ; i++) {
  try { await conn.getLatestBlockhash(); break; } catch (error) { if (i > 60) throw error; await pause(500); }
}
for (const who of [sponsor, printer]) {
  const id = await conn.requestAirdrop(who.publicKey, 5e9);
  while (!(await conn.getSignatureStatus(id)).value?.confirmationStatus?.match(/confirmed|finalized/)) await pause(300);
}
const usdc = new PublicKey(devnet.usdc);
await sendAndConfirmTransaction(conn, new Transaction().add(makeUsdcAccount({ usdc, payer: sponsor.publicKey, holder: sponsor.publicKey })), [sponsor]);

// The pretend home chain: one balance, and what each transaction did.
const base = { held: 212_400_000n, approved: 0n, chainId: 1, account: HOME, receipts: new Map(), trips: new Map(), decline: false, silent: false, gas: true, failNext: false, holdBack: false, count: 0 };
const TMM = parseAbi(["function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)"]);
const FORWARD = 75_768n, HOME_FEE = 55_109n;

async function send({ from, to, data }) {
  if (base.decline) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
  if (from.toLowerCase() !== base.account || base.chainId !== 84532) throw new Error("wrong account or network");
  const hash = toHex(++base.count, { size: 32 });
  if (base.failNext) { base.failNext = false; base.receipts.set(hash, "0x0"); return hash; }
  if (to.toLowerCase() === devnet.homes[6].usdc.toLowerCase()) {
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
    if (functionName !== "approve" || args[0] !== devnet.messenger) throw new Error("unexpected call");
    base.approved = args[1];
  } else if (to === devnet.messenger) {
    const [amount, domain, recipient, token, , maxFee, , hook] = decodeFunctionData({ abi: TMM, data }).args;
    if (amount > base.approved || amount > base.held || domain !== 5 || token !== devnet.homes[6].usdc || maxFee < FORWARD || !hook.startsWith(toHex("cctp-forward"))) throw new Error("this deposit would not work");
    base.approved -= amount;
    base.held -= amount;
    const arrive = async () => {
      while (base.holdBack) await pause(500);
      const mint = createMintToInstruction(usdc, new PublicKey(Buffer.from(recipient.slice(2), "hex")), printer.publicKey, amount - FORWARD - (amount * 13n) / 100_000n);
      // Real deliveries go through Circle's program, which is how the history knows them.
      mint.keys.push({ pubkey: CIRCLE, isSigner: false, isWritable: false });
      await sendAndConfirmTransaction(conn, new Transaction().add(mint), [printer]);
    };
    setTimeout(() => arrive().catch((e) => log("delivery", e.message)), 5000);
  } else throw new Error("unexpected address");
  setTimeout(() => base.receipts.set(hash, "0x1"), 1200);
  return hash;
}
const evm = {
  eth_requestAccounts: () => { if (base.decline) throw Object.assign(new Error("User rejected the request."), { code: 4001 }); return [base.account]; },
  eth_accounts: () => [base.account],
  eth_chainId: () => toHex(base.chainId),
  wallet_switchEthereumChain: ([{ chainId }]) => { if (base.decline) throw Object.assign(new Error("User rejected the request."), { code: 4001 }); base.chainId = Number(chainId); return null; },
  eth_sendTransaction: ([tx]) => send(tx),
  eth_getTransactionReceipt: ([hash]) => (base.receipts.has(hash) ? { status: base.receipts.get(hash) } : null),
};

// Circle and the home chain, as Koala's server sees them.
const circle = {
  depositQuote: async () => ({ forward: Number(FORWARD), basisPoints: 1.3 }), quote: async () => HOME_FEE,
  messages: async (signature) => {
    if (!base.trips.has(signature)) {
      const tx = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      const sum = (list) => list.reduce((n, b) => n + (b.mint === devnet.usdc ? BigInt(b.uiTokenAmount.amount) : 0n), 0n);
      base.trips.set(signature, { at: Date.now() + 8000, amount: sum(tx.meta.preTokenBalances) - sum(tx.meta.postTokenBalances) - HOME_FEE, paid: false });
    }
    return [{ nonce: signature, forwardTx: toHex(signature.length, { size: 32 }), recipient: HOME }];
  },
};
const homes = {
  usdcOf: async (_, address) => (address.toLowerCase() === HOME ? base.held : 0n),
  gasOf: async () => (base.gas ? 1n : 0n),
  received: async (_, nonce) => { const t = base.trips.get(nonce); if (Date.now() < t.at) return false; if (!t.paid) { t.paid = true; base.held += t.amount; } base.last = t; return true; },
  landed: async () => ({ amount: Number(base.last.amount), time: Math.floor(Date.now() / 1000) }),
};

const purse = { address: OTHER, funds: async () => (base.purse === false ? 0n : 10n ** 16n), nonce: async () => base.gifts ?? 0, used: async () => 0, price: async () => 60_000_000n,
  sign: async ({ to, nonce }) => toHex(JSON.stringify({ to, nonce, value: String(GIFT) })), broadcast: async (raw) => { base.gifts = (base.gifts ?? 0) + 1; setTimeout(() => { base.gas = true; base.gave = keccak256(raw); }, 3000); }, outcome: async (hash) => (base.gave === hash ? true : null) };
const net = devnet, world = pretendVibed(), state = {};
const app = service({ net, conn, sponsor, circle, homes, state, save: () => {}, log: (event, details) => log(event, JSON.stringify(details)), vibed: vibedSandbox({ key: "vbd_test_journey", url: "http://vibed.test", fetch: world.fetch }) });
const story = history({ conn, circle, homes, loadOf: (id) => state.orders?.[id]?.load ?? null });
const vaultView = async (address) => { const v = await app.readVault(address); return { ...v, feeCap: Number(v.feeCap), homeFee: Number(HOME_FEE), moves: await story(v) }; };
const gift = gifts({ side: purse, homes, state, save: () => {}, log });
const about = { cards: true, gift: { chain: 6, address: OTHER }, feeCap: Number(FEE_CAP), homes: { 6: { name: "Base", chainId: 84532, network: "Base Sepolia", rpc: "https://sepolia.base.org", explorer: "https://sepolia.basescan.org" }, 3: { name: "Arbitrum", chainId: 421614, network: "Arbitrum Sepolia", rpc: "https://sepolia-rollup.arbitrum.io/rpc", explorer: "https://sepolia.arbiscan.io" } } };

// The site's own files, plus the pretend wallets as one more script.
const root = path.join(dir, "web");
fs.cpSync(path.join(REPO, "web"), root, { recursive: true });
fs.copyFileSync(path.join(HERE, "wallets-in-page.js"), path.join(root, "wallets-in-page.js"));
fs.writeFileSync(path.join(root, "index.html"), fs.readFileSync(path.join(root, "index.html"), "utf8").replace('<script type="module"', '<script src="wallets-in-page.js"></script>\n<script type="module"'));
const site = website({ app, gift, trial: trials({ vibed: vibedSandbox({ key: "vbd_test_journey", url: "http://vibed.test", fetch: world.fetch }), app }), about, vaultView, signin: signIn(), root, log: (event, details) => log(event, JSON.stringify(details)) });

const secret = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(owner.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
const wallet = {
  "/test/evm": async ({ method, params }) => evm[method]?.(params) ?? null,
  "/test/address": () => owner.publicKey.toBase58(),
  "/test/sign": async ({ tx }) => {
    while (base.silent) await pause(300);
    if (base.decline) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
    const t = Transaction.from(Buffer.from(tx, "base64"));
    t.partialSign(owner);
    return t.serialize().toString("base64");
  },
  "/test/message": ({ text }) => sign(null, Buffer.from(text, "base64"), secret).toString("base64"),
  // Lets a tester make things go wrong: {"decline":true}, {"failNext":true}, {"holdBack":true}, {"silent":true}, {"gas":false}, {"account":"other"}.
  // {"gift":5} puts USDC straight into the newest vault on Solana.
  "/test/set": async (change) => { if (change.account) change.account = change.account === "other" ? OTHER : HOME; if ("vibedDown" in change) world.down = change.vibedDown; if ("held" in change) change.held = BigInt(change.held); if (change.gift) { const [v] = await app.vaults({ owner: owner.publicKey.toBase58() }); const { token } = await app.readVault(v.address); await sendAndConfirmTransaction(conn, new Transaction().add(createMintToInstruction(usdc, new PublicKey(token), printer.publicKey, change.gift * 1e6)), [printer]); } Object.assign(base, change); return Object.fromEntries(["held", "approved", "account", "chainId", "count"].map((k) => [k, String(base[k])])); },
};
http.createServer(async (req, res) => {
  if (!wallet[req.url]) return site.emit("request", req, res);
  let text = "";
  for await (const part of req) text += part;
  const reply = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
  try { reply({ result: (await wallet[req.url](text ? JSON.parse(text) : {})) ?? null }); } catch (error) { reply({ error: { message: error.message, code: error.code } }); }
}).listen(PORT, "127.0.0.1", () => log(`ready at http://localhost:${PORT}`));
for (;;) { await app.sweep().catch((error) => log("sweep", error.message)); await gift.sweep(); await pause(1500); }
