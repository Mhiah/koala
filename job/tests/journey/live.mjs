// Runs the real app on the public test networks with two test wallets:
//
//   KOALA_VIBED_KEY=path/to/test.key node tests/journey/live.mjs
//   then use http://localhost:8791 in a browser
//   node tests/journey/live.mjs proof VAULT    checks the finished trip on both chains
//
// With KOALA_SITE=https://... both commands use a hosted copy instead of
// starting one here, and the proof expects the return job to have sent the
// money home by itself.
//
// Real: app/main.mjs and the pages, Solana's devnet, Base Sepolia, Circle's
// delivery and Vibed's sandbox. Stand-in: only the wallets' buttons. They hold
// throwaway keys from ~/.config/koala-dev and approve everything. The Base one
// has no ETH, so it pays gas in USDC through Circle's Paymaster.
import { spawn } from "node:child_process";
import { createPrivateKey, sign } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { createPublicClient, erc20Abi, http as rpc, parseEventLogs, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { homeSide } from "../../src/home.mjs";
import { devnet as net } from "../../src/networks.mjs";
import { decodeVault, usdcAccount } from "../../src/solana.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), KEYS = path.join(os.homedir(), ".config/koala-dev");
const STATE = path.join(os.homedir(), ".koala-job/app-journey.json"), SENT = path.join(os.homedir(), ".koala-job/app-journey-sent.json");
const APP = 8792, PORT = 8791, BASE = 6;
const SITE = process.env.KOALA_SITE && new URL(process.env.KOALA_SITE), WHERE = SITE ? SITE.origin : `http://127.0.0.1:${APP}`;
const secretOf = (name) => Uint8Array.from(JSON.parse(fs.readFileSync(path.join(KEYS, `${name}.json`), "utf8")));
const owner = Keypair.fromSecretKey(secretOf("owner")), homeWallet = privateKeyToAccount(fs.readFileSync(path.join(KEYS, "base-home.key"), "utf8").trim());
const base = createPublicClient({ chain: net.homes[BASE].chain, transport: rpc(net.homes[BASE].rpc) });

if (process.argv[2] === "proof") await proof(process.argv[3]);
else serve();

function serve() {
  const app = !SITE && spawn(process.execPath, [path.join(HERE, "../../app/main.mjs")], { stdio: "inherit",
    env: { ...process.env, PORT: String(APP), KOALA_SOLANA_KEY: path.join(KEYS, "deployer.json"), KOALA_APP_STATE: STATE } });
  if (app) {
    process.on("SIGINT", () => app.kill()).on("SIGTERM", () => { app.kill(); process.exit(); });
    app.on("exit", (code) => process.exit(code ?? 0));
  }

  const side = homeSide({ net, wallet: homeWallet }), allowed = [net.homes[BASE].usdc, net.messenger].map((a) => a.toLowerCase());
  const evm = {
    eth_requestAccounts: () => [homeWallet.address], eth_accounts: () => [homeWallet.address], eth_chainId: () => toHex(net.homes[BASE].chain.id),
    eth_getTransactionReceipt: ([hash]) => base.request({ method: "eth_getTransactionReceipt", params: [hash] }),
    async eth_sendTransaction([{ from, to, data }]) {
      if (from.toLowerCase() !== homeWallet.address.toLowerCase() || !allowed.includes(to.toLowerCase())) throw new Error("this test wallet only sends USDC through Circle");
      const tx = await side.send(BASE, [{ to, data }]);
      const sent = fs.existsSync(SENT) ? JSON.parse(fs.readFileSync(SENT, "utf8")) : [];
      fs.writeFileSync(SENT, JSON.stringify([...sent, { to, tx, time: new Date().toISOString() }]));
      console.log(`Base Sepolia ${tx}`);
      return tx;
    },
  };
  const secret = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(owner.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
  const wallet = {
    "/test/evm": ({ method, params }) => evm[method]?.(params) ?? null,
    "/test/address": () => owner.publicKey.toBase58(),
    "/test/sign": ({ tx }) => { const t = Transaction.from(Buffer.from(tx, "base64")); t.partialSign(owner); return t.serialize().toString("base64"); },
    // A hosted copy wants its own name in the message, not this stand-in's.
    "/test/message": ({ text }) => sign(null, Buffer.from(Buffer.from(text, "base64").toString().replace(`Site: localhost:${PORT}\n`, `Site: ${SITE ? SITE.host : `localhost:${PORT}`}\n`)), secret).toString("base64"),
  };
  http.createServer(async (req, res) => {
    const json = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/wallets-in-page.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(fs.readFileSync(path.join(HERE, "wallets-in-page.js")));
    if (Object.hasOwn(wallet, req.url)) {
      // These wallets approve everything, so no other website may reach them.
      if (req.method !== "POST" || req.headers.host !== `localhost:${PORT}` || req.headers.origin !== `http://localhost:${PORT}`) return res.writeHead(403).end();
      let text = "";
      for await (const part of req) text += part;
      try { return json({ result: (await wallet[req.url](JSON.parse(text || "{}"))) ?? null }); } catch (error) { console.log("wallet", error.message); return json({ error: { message: error.shortMessage ?? error.message, code: error.code } }); }
    }
    // Everything else is the app itself. The page only gains the wallets' script.
    const headers = SITE ? { ...req.headers, host: SITE.host, ...(req.headers.origin === `http://localhost:${PORT}` && { origin: SITE.origin }), "accept-encoding": "identity" } : req.headers;
    const onward = (SITE ? https : http).request(new URL(req.url, WHERE), { method: req.method, headers }, async (reply) => {
      if (req.url.startsWith("/api/balance?") && reply.statusCode === 200) {
        // This wallet has no ETH and pays its fees in USDC, so the page need not stop it.
        let text = "";
        for await (const part of reply) text += part;
        return json({ ...JSON.parse(text), gas: true });
      }
      if (!reply.headers["content-type"]?.startsWith("text/html")) { res.writeHead(reply.statusCode, reply.headers); return reply.pipe(res); }
      let html = "";
      for await (const part of reply) html += part;
      delete reply.headers["content-length"];
      res.writeHead(reply.statusCode, reply.headers).end(html.replace('<script type="module"', '<script src="wallets-in-page.js"></script>\n<script type="module"'));
    });
    onward.on("error", () => res.writeHead(502).end());
    req.pipe(onward);
  }).listen(PORT, "127.0.0.1", () => console.log(`ready at http://localhost:${PORT}`));
}

/** Reads the finished trip back from the chains, not from the app's word for it. */
async function proof(address) {
  const conn = new Connection(net.solanaRpc, "confirmed"), usdc = new PublicKey(net.usdc), checks = [];
  const check = (name, pass, detail) => { checks.push({ name, pass: !!pass, detail }); console.log(pass ? "pass" : "FAIL", name, detail ?? ""); };
  const solTx = (id) => `https://explorer.solana.com/tx/${id}?cluster=devnet`, baseTx = (id) => `https://sepolia.basescan.org/tx/${id}`;
  const key = new PublicKey(address), token = usdcAccount(usdc, key);
  const orders = SITE ? [] : Object.entries(JSON.parse(fs.readFileSync(STATE, "utf8")).orders).filter(([, o]) => o.vault === address);
  const view = await (await fetch(`${WHERE}/api/vault?address=${address}`)).json();
  const terms = decodeVault(key, (await conn.getAccountInfo(key)).data, new PublicKey(net.program));
  check("the vault belongs to the test wallet and returns to its Base address", terms.owner === owner.publicKey.toBase58() && terms.home.toLowerCase() === homeWallet.address.toLowerCase() && terms.chain === BASE, `https://explorer.solana.com/address/${address}?cluster=devnet`);
  check("the vault is empty", (await conn.getTokenAccountBalance(token)).value.amount === "0");

  const moves = [];
  for (const { signature } of (await conn.getSignaturesForAddress(token)).reverse()) {
    const tx = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses });
    const held = (list) => Number(list.find((b) => keys.get(b.accountIndex).equals(token))?.uiTokenAmount.amount ?? 0);
    moves.push({ signature, change: tx.meta.err ? 0 : held(tx.meta.postTokenBalances) - held(tx.meta.preTokenBalances), feePayer: keys.get(0).toBase58(), signers: tx.transaction.signatures.map((_, i) => keys.get(i).toBase58()), time: tx.blockTime });
  }
  const by = (kind) => orders.find(([, o]) => o.kind === kind && o.status === "done"), moved = (id) => moves.find((m) => m.signature === id)?.change;
  // A hosted copy keeps its orders to itself, so its price is worked out here:
  // Vibed's 3.8% and 0.10, and 10.05 more if the card had to be made.
  const seen = view.moves.find((m) => m.kind === "card"), fee = seen && Math.round(seen.load * 1_038_000) + 100_000;
  const [openId] = SITE ? [moves[0].signature] : by("open"), [homeId] = SITE ? [moves.at(-1).signature] : by("home");
  const [loadId, load] = SITE ? [seen.signature, { load: seen.load, price: moved(seen.signature) === -fee ? fee : fee + 10_050_000, status: view.moves.includes(seen) && "done" }] : by("load");
  if (SITE) {
    const last = moves.at(-1);
    check("the return job sent it home by itself, after the date", last.time >= terms.returnAt && !last.signers.includes(owner.publicKey.toBase58()), `${last.time - terms.returnAt} seconds after it was due`);
  }
  const deposit = JSON.parse(fs.readFileSync(SENT, "utf8")).filter((s) => s.to.toLowerCase() === net.messenger.toLowerCase()).at(-1);
  const receipt = await base.getTransactionReceipt({ hash: deposit.tx });
  const usdcLogs = (r) => parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: r.logs }).filter((l) => l.address.toLowerCase() === net.homes[BASE].usdc.toLowerCase());
  const burned = Number(usdcLogs(receipt).filter((l) => /^0x0+$/.test(l.args.to)).reduce((n, l) => n + l.args.value, 0n));
  const arrived = moves.filter((m) => m.change > 0).reduce((n, m) => n + m.change, 0);
  check("the vault was opened", moved(openId) === 0, solTx(openId));
  check("the deposit left Base", receipt.status === "success" && burned > 0, `${burned / 1e6} USDC, ${baseTx(deposit.tx)}`);
  check("it reached the vault, less Circle's fee", arrived > 0 && arrived <= burned && burned - arrived < 500_000, `${arrived / 1e6} USDC, ${solTx(moves.find((m) => m.change > 0)?.signature)}`);
  check("loading the card took exactly the price shown", moved(loadId) === -load.price, `${load.price / 1e6} USDC for ${load.load} on the card, ${solTx(loadId)}`);
  check("everything left went home", moved(homeId) === -(arrived - load.price), `${-moved(homeId) / 1e6} USDC, ${solTx(homeId)}`);
  const back = view.moves.find((m) => m.signature === homeId)?.trip;
  const landing = back?.tx && await base.getTransactionReceipt({ hash: back.tx });
  const got = landing ? Number(usdcLogs(landing).filter((l) => l.args.to.toLowerCase() === homeWallet.address.toLowerCase()).reduce((n, l) => n + l.args.value, 0n)) : 0;
  check("it reached the home address on Base", landing?.status === "success" && got > 0 && got >= -moved(homeId) - 200_000, `${got / 1e6} USDC, ${back?.tx && baseTx(back.tx)}`);
  const out = { mode: "live, public test networks and Vibed's sandbox", ...(SITE && { site: SITE.origin }), date: new Date().toISOString(), wallets: "test wallets that approve automatically", vault: address, ...(!SITE && { vibedPayment: "completed" }), checks };
  if (load.status !== "done") throw new Error("Vibed did not complete the payment");
  fs.writeFileSync(path.join(HERE, `../../../evidence/live/${SITE ? "hosted-trip" : "app-trip"}.json`), `${JSON.stringify(out, null, 2)}\n`);
  process.exitCode = checks.every((c) => c.pass) ? 0 : 1;
}
