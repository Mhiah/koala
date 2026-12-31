// Runs the return job against the test networks.
//
//   KOALA_SOLANA_KEY=... KOALA_HOME_KEY=... node src/main.mjs [--once]
//
// Both variables are paths to key files kept outside the repo. The Solana
// wallet needs SOL and the home wallet needs USDC on Base and Arbitrum.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Keypair } from "@solana/web3.js";
import { privateKeyToAccount } from "viem/accounts";
import { circleSide } from "./circle.mjs";
import { homeSide } from "./home.mjs";
import { devnet as net } from "./networks.mjs";
import { describe, newState, runRound } from "./round.mjs";
import { solanaSide } from "./solana.mjs";

const EVERY_MS = 60_000;
const read = (name) => {
  if (!process.env[name]) throw new Error(`${name} must be the path to a key file`);
  return fs.readFileSync(process.env[name], "utf8").trim();
};
const file = process.env.KOALA_STATE ?? path.join(os.homedir(), ".koala-job", "devnet.json");
const log = (event, details) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...details }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

const load = () => {
  if (!fs.existsSync(file)) return newState();
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // Starting over is safe: everything is read back from the chains.
    log("state unreadable, starting over", { file });
    return newState();
  }
};
const save = async (state) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.new`, JSON.stringify(state));
  fs.renameSync(`${file}.new`, file);
};

const parts = {
  solana: solanaSide({ net, payer: Keypair.fromSecretKey(Uint8Array.from(JSON.parse(read("KOALA_SOLANA_KEY")))) }),
  circle: circleSide({ net }),
  home: homeSide({ net, wallet: privateKeyToAccount(read("KOALA_HOME_KEY")) }),
  state: load(), save, log,
};
for (;;) {
  try {
    log("round", await runRound(parts));
  } catch (error) {
    log("error", { step: "round", message: describe(error) });
  }
  if (process.argv.includes("--once")) break;
  await new Promise((done) => setTimeout(done, EVERY_MS));
}
