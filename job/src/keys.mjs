// Reads the secret keys. On a computer NAME is the path to a file. On a host,
// NAME_VALUE holds the key itself. A key never appears in an error.
import fs from "node:fs";
import { Keypair } from "@solana/web3.js";
import { privateKeyToAccount } from "viem/accounts";

export function secret(name, env = process.env) {
  const text = env[`${name}_VALUE`] ?? (env[name] ? fs.readFileSync(env[name], "utf8") : "");
  if (!text.trim()) throw new Error(`${name} must be the path to a key file, or ${name}_VALUE the key itself`);
  return text.trim();
}
const parsed = (name, env, how) => {
  const text = secret(name, env);
  // The original error can quote part of the key, so it is dropped.
  try { return how(text); } catch { throw new Error(`${name} is not a key this app can read`); }
};
export const solanaKey = (name, env) => parsed(name, env, (text) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(text))));
export const evmKey = (name, env) => parsed(name, env, privateKeyToAccount);
