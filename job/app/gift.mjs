// Gives a visitor enough test ETH to pay Base's network fee, since the public
// faucets are often empty or want real ETH first. The wallet used here holds
// test ETH and nothing else, and has no part in vaults, cards or returns.
import fs from "node:fs";
import { createPublicClient, http, isAddress, keccak256 } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Refused } from "./service.mjs";

/** The one chain gifts are given on. */
const BASE = 6, DAY = 24 * 3600;
/** In wei. One deposit cost a real wallet about 0.000001 ETH, so this pays for about 50. */
export const GIFT = 50_000_000_000_000n;
/** One gift for each address, ever. In a day: this many for one connection, and for everyone. */
export const GIFTS = { connection: 3, all: 50 };
/** The wallet can be a contract, so more than a plain transfer's 21,000. */
const GAS = 60_000n;
const refuse = (why) => { throw new Refused(why); };

/** The gift wallet's key, made on the server the first time and kept on its disk. */
export function giftKey(file) {
  if (!fs.existsSync(file)) fs.writeFileSync(file, generatePrivateKey(), { mode: 0o600, flag: "wx" });
  // The original error could quote the key.
  try { return privateKeyToAccount(fs.readFileSync(file, "utf8").trim()); } catch { throw new Error("the gift wallet's key file is damaged"); }
}

/** What the gift wallet needs from the chain. */
export function giftSide({ net, account }) {
  const { chain, rpc } = net.homes[BASE], client = createPublicClient({ chain, transport: http(rpc) });
  return {
    address: account.address,
    funds: () => client.getBalance({ address: account.address }),
    nonce: () => client.getTransactionCount({ address: account.address, blockTag: "pending" }),
    used: () => client.getTransactionCount({ address: account.address, blockTag: "latest" }),
    /** Room for the price to rise tenfold before the gift is mined. Only the going price is paid. */
    async price() { const { baseFeePerGas } = await client.getBlock(); return baseFeePerGas * 10n + 1_000_000n; },
    sign: ({ to, nonce, price }) => account.signTransaction({ type: "eip1559", chainId: chain.id, to, value: GIFT, nonce, gas: GAS, maxFeePerGas: price, maxPriorityFeePerGas: 1_000_000n }),
    broadcast: (raw) => client.sendRawTransaction({ serializedTransaction: raw }),
    /** True, false if it failed, or null if the chain has no answer yet. */
    async outcome(hash) {
      try { return (await client.getTransactionReceipt({ hash })).status === "success"; } catch (error) {
        if (error.name === "TransactionReceiptNotFoundError") return null;
        throw error;
      }
    },
  };
}

/** One visitor's connection. An IPv6 home has a whole /64 of addresses. */
export const connection = (ip = "") => {
  if (!ip.includes(":") || /^::ffff:[\d.]+$/i.test(ip)) return ip.replace(/^::ffff:/i, "");
  const [front, back] = ip.toLowerCase().split("::").map((part) => (part ? part.split(":") : []));
  const all = back ? [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back] : front;
  return all.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, "")).join(":");
};

export function gifts({ side, homes, state, save, log = () => {}, clock = Date.now }) {
  const given = (state.gifts ??= {});
  const now = () => Math.floor(clock() / 1000);
  // Who asked is kept in memory only, never written to the disk.
  const asked = new Map();
  let line = Promise.resolve();

  const allow = (to, from) => {
    if (given[to]) refuse(given[to].status === "done" ? "Koala already gave this wallet test ETH." : "Your test ETH is already on its way. It usually takes a few seconds.");
    const today = now() - DAY;
    for (const [who, times] of asked) { const kept = times.filter((t) => t > today); kept.length ? asked.set(who, kept) : asked.delete(who); }
    if ((asked.get(from)?.length ?? 0) >= GIFTS.connection) refuse("That is the most test ETH Koala gives one connection in a day.");
    if (Object.values(given).filter((g) => g.time > today).length >= GIFTS.all) refuse("Koala has given out today's test ETH. Try again tomorrow, or use another faucet.");
  };

  const self = {
    chain: BASE, address: side.address,

    async give({ address, from }) {
      if (typeof address !== "string" || !isAddress(address, { strict: false }) || /^0x0+$/.test(address)) refuse("That is not a wallet address.");
      const to = address.toLowerCase(), who = connection(from);
      allow(to, who);
      const [held, gas] = await Promise.all([homes.usdcOf(BASE, to), homes.gasOf(BASE, to)]);
      if (gas > 0n) refuse("Your wallet already has test ETH.");
      if (held < 1_000_000n) refuse("Get test USDC first, then ask Koala for test ETH.");
      // One at a time, so two gifts never share a place in the wallet's order.
      const mine = line.then(async () => {
        allow(to, who);
        const [funds, next, price] = await Promise.all([side.funds(), side.nonce(), side.price()]);
        if (funds < GIFT + GAS * price) refuse("Koala has no test ETH left to give. Use another faucet.");
        // The node may not have heard of the last one yet.
        const nonce = Math.max(next, ...Object.values(given).filter((g) => g.status === "sent").map((g) => g.nonce + 1));
        const raw = await side.sign({ to, nonce, price }), tx = keccak256(raw);
        // Saved before it is sent, so a restart cannot give twice.
        given[to] = { status: "sent", tx, raw, nonce, time: now() };
        asked.set(who, [...(asked.get(who) ?? []), now()]);
        save();
        // No answer is not a refusal. The sweep finds out, and sends the same one again.
        await side.broadcast(raw).catch((error) => log("gift", { tx, note: error.shortMessage ?? error.message }));
        return { tx };
      });
      line = mine.catch(() => {});
      return mine;
    },

    /** Finds out what became of the gifts on their way. */
    async sweep() {
      const open = Object.entries(given).filter(([, g]) => g.status === "sent");
      if (!open.length) return;
      // Read first: a gift mined after this is not mistaken for one that lost its place.
      const used = await side.used();
      for (const [to, gift] of open) {
        const outcome = await side.outcome(gift.tx);
        if (outcome === true) Object.assign(gift, { status: "done", raw: undefined });
        else if (outcome === false) { log("gift", { tx: gift.tx, note: "failed" }); given[`failed-${gift.tx}`] = { status: "failed", tx: gift.tx, nonce: gift.nonce, time: gift.time }; delete given[to]; }
        else { if (used <= gift.nonce) await side.broadcast(gift.raw).catch(() => {}); continue; }
        save();
      }
    },
  };
  return self;
}
