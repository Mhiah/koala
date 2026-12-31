import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import { evmKey, secret, solanaKey } from "../src/keys.mjs";

test("a key can come from a file or a setting, and a bad one is never quoted", () => {
  const good = Keypair.generate(), env = { A_VALUE: ` ${JSON.stringify([...good.secretKey])}\n`, BAD_VALUE: "SECRETWORDS", EMPTY_VALUE: " " };
  assert.ok(solanaKey("A", env).publicKey.equals(good.publicKey));
  assert.equal(evmKey("B", { B_VALUE: `0x${"11".repeat(32)}` }).address, "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A");
  for (const read of [solanaKey, evmKey]) assert.throws(() => read("BAD", env), (e) => /BAD is not a key/.test(e.message) && !/SECRET/.test(`${e.stack}${e.cause ?? ""}`));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "koala-key-")), "key.json");
  fs.writeFileSync(file, `${JSON.stringify([...good.secretKey])}\n`);
  assert.ok(solanaKey("F", { F: file }).publicKey.equals(good.publicKey));
  fs.rmSync(path.dirname(file), { recursive: true });
  for (const name of ["EMPTY", "MISSING"]) assert.throws(() => secret(name, env), /must be the path/);
});
