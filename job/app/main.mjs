// Runs the website on the test networks.
//
//   KOALA_SOLANA_KEY=... KOALA_VIBED_KEY=... node app/main.mjs
//
// Both are paths to files kept outside the repo. The Solana wallet pays the
// fees and needs test SOL. The Vibed key must be a test key. Without it the
// site runs with virtual cards switched off.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair } from "@solana/web3.js";
import { circleSide } from "../src/circle.mjs";
import { homeSide } from "../src/home.mjs";
import { devnet as net } from "../src/networks.mjs";
import { describe } from "../src/round.mjs";
import { chooseFee } from "../src/decide.mjs";
import { history } from "./history.mjs";
import { website } from "./http.mjs";
import { vibedSandbox } from "./sandbox.mjs";
import { FEE_CAP, service } from "./service.mjs";
import { signIn } from "./signin.mjs";

const read = (name) => fs.readFileSync(process.env[name], "utf8").trim();
const log = (event, details) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...details }));
const file = process.env.KOALA_APP_STATE ?? path.join(os.homedir(), ".koala-job", "app.json");
if (!process.env.KOALA_SOLANA_KEY) throw new Error("KOALA_SOLANA_KEY must be the path to a key file");

const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
const save = () => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.new`, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(`${file}.new`, file);
};
const conn = new Connection(process.env.KOALA_SOLANA_RPC ?? net.solanaRpc, "confirmed");
if ((await conn.getGenesisHash()) !== net.genesis) throw new Error("this is not Solana's test network");

const circle = circleSide({ net }), homes = homeSide({ net });
const vibed = process.env.KOALA_VIBED_KEY ? vibedSandbox({ key: read("KOALA_VIBED_KEY"), url: process.env.KOALA_VIBED_URL }) : null;
const app = service({ net, conn, circle, homes, vibed, state, save, log, sponsor: Keypair.fromSecretKey(Uint8Array.from(JSON.parse(read("KOALA_SOLANA_KEY")))) });
const story = history({ conn, circle, homes, loadOf: (id) => state.orders?.[id]?.load ?? null });

const vaultView = async (address) => {
  const vault = await app.readVault(address);
  const [moves, quote] = await Promise.all([story(vault), circle.quote(vault.chain).catch(() => null)]);
  return { ...vault, feeCap: Number(vault.feeCap), homeFee: quote === null ? null : Number(chooseFee(quote, vault.feeCap)), moves };
};
const about = { cards: !!vibed, feeCap: Number(FEE_CAP), homes: Object.fromEntries(Object.entries(net.homes).map(([domain, { chain }]) =>
  [domain, { name: { 6: "Base", 3: "Arbitrum" }[domain], chainId: chain.id, network: chain.name, rpc: chain.rpcUrls.default.http[0], explorer: chain.blockExplorers.default.url }])) };

const port = Number(process.env.PORT ?? 8787);
website({ app, about, vaultView, log, signin: signIn(), secure: process.env.KOALA_HTTPS === "1", root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web") })
  .listen(port, process.env.HOST ?? "127.0.0.1", () => log("ready", { port, cards: !!vibed }));
for (;;) {
  await app.sweep().catch((error) => log("error", { step: "sweep", message: describe(error) }));
  await new Promise((done) => setTimeout(done, 2500));
}
