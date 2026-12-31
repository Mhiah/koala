// Checks how the job reads Solana and Circle, using replies captured from the
// live test networks (see fixtures/SOURCE.txt).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { circleSide } from "../src/circle.mjs";
import { devnet as net } from "../src/networks.mjs";
import { decodeVault, returnInstruction, solanaSide } from "../src/solana.mjs";

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const program = new PublicKey(net.program);
const reply = (body, status = 200) => async () => ({ status, ok: status === 200, json: async () => body });

test("a real vault record is read correctly", () => {
  const { pubkey, data, expected } = fixture("vault");
  const v = decodeVault(new PublicKey(pubkey), Buffer.from(data, "base64"), program);
  assert.deepEqual({ ...v, feeCap: Number(v.feeCap) }, { address: pubkey, ...expected });
});

test("records the program did not open are ignored", () => {
  const { pubkey, data } = fixture("vault");
  const real = Buffer.from(data, "base64");
  assert.equal(decodeVault(new PublicKey(pubkey), Buffer.alloc(78), program), null);
  assert.equal(decodeVault(Keypair.generate().publicKey, real, program), null);
  assert.equal(decodeVault(new PublicKey(pubkey), real.subarray(0, 77), program), null);
});

test("a real return transaction is rebuilt exactly", () => {
  const { accounts, data, vault, chain, fee } = fixture("return-instruction");
  const ix = returnInstruction({ program, usdc: new PublicKey(net.usdc), vault: { address: vault, chain }, fee: BigInt(fee),
    caller: new PublicKey(accounts[2]), message: new PublicKey(accounts[12]) });
  assert.deepEqual(ix.keys.map((k) => k.pubkey.toBase58()), accounts);
  assert.equal(ix.data.toString("hex"), data);
  assert.deepEqual(ix.keys.flatMap((k, i) => (k.isSigner ? [i] : [])), [2, 12]);
});

test("history keeps successful returns only, oldest first, and moves the bookmark", async () => {
  const circle = new PublicKey("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe");
  const tx = (keys) => ({ blockTime: 5, meta: { loadedAddresses: { writable: [], readonly: [] } }, transaction: { message: { staticAccountKeys: keys } } });
  const known = { new: tx([program, circle]), spend: tx([program]), old: tx([program, circle]) };
  const conn = {
    getSignaturesForAddress: async (_, { until }) => {
      assert.equal(until, "start");
      return [{ signature: "new", blockTime: 9 }, { signature: "bad", err: {} }, { signature: "spend", blockTime: 7 }, { signature: "old", blockTime: 6 }];
    },
    getTransaction: async (s) => known[s] ?? null,
  };
  const side = solanaSide({ net, payer: null, conn, readGapMs: 0 });
  const paid = { payer: net.program, accounts: [net.program, circle.toBase58()] };
  assert.deepEqual(await side.returnsSince("start"), { returns: [{ signature: "old", time: 6, ...paid }, { signature: "new", time: 9, ...paid }], cursor: "new", complete: true });
  // Regression: a refusal partway used to throw away everything already read,
  // so a slow public node kept the job from ever catching up.
  const last = known.new;
  delete known.new;
  assert.deepEqual(await side.returnsSince("start"), { returns: [{ signature: "old", time: 6, ...paid }], cursor: "bad", complete: false });
  known.new = last;
  // An unreadable transaction must not be skipped over.
  delete known.old;
  await assert.rejects(side.returnsSince("start"), /could not read old/);
});

test("Circle's real refusal is understood", async () => {
  const [m] = await circleSide({ net, fetch: reply(fixture("circle-refused")) }).messages("x");
  assert.equal(m.status, "complete");
  assert.equal(m.forwardState, "FAILED");
  assert.equal(m.forwardError, "INSUFFICIENT_FEE");
  assert.equal(m.amount, 1_000_000n);
  assert.equal(m.chain, 6);
  assert.equal(m.sender, "2YRav2gPZobdjLMPaLDEJHyypvxJPhKHiLxDJEECkiEi");
  assert.equal(m.recipient, "0xd3c63f46760e01567afc442bc92da8c97765cce6");
  assert.ok(m.message.length > 700 && m.attestation.length === 262);
});

test("unsigned, unseen and broken replies are kept apart", async () => {
  const ask = (body, status) => circleSide({ net, fetch: reply(body, status) }).messages("x");
  assert.deepEqual(await ask({ messages: [{ status: "pending_confirmations", decodedMessage: null }] }), [{ status: "pending_confirmations" }]);
  assert.equal(await ask({ error: "Message not found for provided parameters" }, 404), null);
  assert.equal(await ask({ messages: [] }), null);
  await assert.rejects(ask({}, 429), /429/);
  await assert.rejects(ask({}, 500), /500/);
});

test("the price comes from Circle's real quote, and nonsense is refused", async () => {
  const quote = (body) => circleSide({ net, fetch: reply(body) }).quote(6);
  const real = fixture("circle-fees");
  assert.equal(await quote(real), BigInt(real.find((f) => f.finalityThreshold === 2000).forwardFee.high));
  for (const bad of [[], {}, null, [{ finalityThreshold: 2000 }], [{ finalityThreshold: 2000, forwardFee: { high: 0 } }], [{ finalityThreshold: 2000, forwardFee: { high: "9" } }]])
    await assert.rejects(quote(bad), /not understood/);
});
