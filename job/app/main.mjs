// Runs the website on the test networks.
//
//   KOALA_SOLANA_KEY=... KOALA_VIBED_KEY=... node app/main.mjs
//
// Both are paths to files kept outside the repo. The Solana wallet pays the
// fees and needs test SOL. The Vibed key must be a test key. Without it the
// site runs with virtual cards switched off. KOALA_GIFT_KEY, the path where the
// gift wallet's key is or will be kept, switches on test ETH for visitors.
// KOALA_VIBED_WEBHOOK, the secret Vibed shows once, switches on its updates.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Connection } from "@solana/web3.js";
import { circleSide } from "../src/circle.mjs";
import { homeSide } from "../src/home.mjs";
import { evmKey, secret, solanaKey } from "../src/keys.mjs";
import { devnet as net } from "../src/networks.mjs";
import { describe } from "../src/round.mjs";
import { chooseFee } from "../src/decide.mjs";
import { giftKey, gifts, giftSide } from "./gift.mjs";
import { health } from "./health.mjs";
import { history } from "./history.mjs";
import { website } from "./http.mjs";
import { vibedSandbox } from "./sandbox.mjs";
import { FEE_CAP, service } from "./service.mjs";
import { signIn } from "./signin.mjs";
import { trials } from "./trial.mjs";
import { updates as fromVibed } from "./updates.mjs";

const has = (name) => !!(process.env[name] || process.env[`${name}_VALUE`]);
const log = (event, details) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...details }));
const file = process.env.KOALA_APP_STATE ?? path.join(os.homedir(), ".koala-job", "app.json");
const sponsor = solanaKey("KOALA_SOLANA_KEY");

const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
const save = () => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.new`, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(`${file}.new`, file);
};
const conn = new Connection(process.env.KOALA_SOLANA_RPC ?? net.solanaRpc, "confirmed");
if ((await conn.getGenesisHash()) !== net.genesis) throw new Error("this is not Solana's test network");

const circle = circleSide({ net }), homes = homeSide({ net });
const vibed = has("KOALA_VIBED_KEY") ? vibedSandbox({ key: secret("KOALA_VIBED_KEY"), url: process.env.KOALA_VIBED_URL }) : null;
const updates = vibed && has("KOALA_VIBED_WEBHOOK") ? fromVibed({ secret: secret("KOALA_VIBED_WEBHOOK"), onPayment: (id) => app.paymentHeard(id) }) : null;
const app = service({ net, conn, circle, homes, vibed, heard: updates?.about, state, save, log, sponsor });
if (await app.prepareTill()) log("till", { made: true });
const purse = has("KOALA_GIFT_KEY") ? giftSide({ net, account: giftKey(process.env.KOALA_GIFT_KEY) }) : null;
const gift = purse && gifts({ side: purse, homes, state, save, log });
const story = history({ conn, circle, homes, loadOf: (id) => state.orders?.[id]?.load ?? null });

const vaultView = async (address) => {
  const vault = await app.readVault(address);
  const [moves, quote] = await Promise.all([story(vault), circle.quote(vault.chain).catch(() => null)]);
  return { ...vault, feeCap: Number(vault.feeCap), homeFee: quote === null ? null : Number(chooseFee(quote, vault.feeCap)), moves };
};
const about = { cards: !!vibed, gift: gift && { chain: gift.chain, address: gift.address }, feeCap: Number(FEE_CAP), homes: Object.fromEntries(Object.entries(net.homes).map(([domain, { chain }]) =>
  [domain, { name: { 6: "Base", 3: "Arbitrum" }[domain], chainId: chain.id, network: chain.name, rpc: chain.rpcUrls.default.http[0], explorer: chain.blockExplorers.default.url }])) };

// Also watches the return job when it runs next to this one, as on a host.
const well = health({
  sol: () => conn.getBalance(sponsor.publicKey),
  ...(purse && { gift: purse.funds }),
  ...(has("KOALA_HOME_KEY") && { usdc: Object.fromEntries(Object.keys(net.homes).map((domain) => [about.homes[domain].name, () => homes.usdcOf(domain, evmKey("KOALA_HOME_KEY").address)])),
    heard: () => fs.statSync(process.env.KOALA_STATE).mtimeMs }),
});

const port = Number(process.env.PORT ?? 8787);
website({ app, gift, trial: vibed && trials({ vibed, app }), updates, about, vaultView, health: well, behindProxy: process.env.KOALA_BEHIND_PROXY === "1", log, signin: signIn(), secure: process.env.KOALA_HTTPS === "1", root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web") })
  .listen(port, process.env.HOST ?? "127.0.0.1", () => log("ready", { port, cards: !!vibed }));
for (;;) {
  await app.sweep().catch((error) => log("error", { step: "sweep", message: describe(error) }));
  await gift?.sweep().catch((error) => log("error", { step: "gift", message: describe(error) }));
  await new Promise((done) => setTimeout(done, 2500));
}
