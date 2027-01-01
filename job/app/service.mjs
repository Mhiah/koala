// What the website can ask for. Koala's wallet pays the Solana fees, so this
// file decides what that wallet signs: only transactions built here, never one
// sent in by a browser. It cannot spend from a vault without the owner.
//
// Every transaction is an "order", named by its own signature, which is known
// before the owner signs. A virtual card is loaded only for an order that the
// chain says landed, and only once.
import { randomBytes } from "node:crypto";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { encodeFunctionData, erc20Abi, getAddress, isAddress, parseAbi, toHex } from "viem";
import { chooseFee } from "../src/decide.mjs";
import { decodeVault, makeUsdcAccount, openInstruction, returnInstruction, spendInstruction, usdcAccount, vaultAddress, VAULT_SIZE } from "../src/solana.mjs";

const DAY = 24 * 3600;
export const FEE_CAP = 200_000n;
export const TERMS = { shortest: 31 * 60, longest: 90 * DAY - 600, smallest: 1_000_000 };
/** What Koala's wallet will pay for in any 24 hours. */
export const LIMITS = { open: { each: 5, all: 60 }, load: { each: 10, all: 200 }, home: { each: 3, all: 60 } };
/** Below this the fee wallet stops, rather than failing halfway: 0.01 SOL. */
const RESERVE = 10_000_000;
const MESSENGER_ABI = parseAbi(["function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)"]);

/** A refusal the person should read. Anything else is shown as a plain fault. */
export class Refused extends Error {}
const refuse = (why) => { throw new Refused(why); };

const solAddress = (text) => {
  try { return new PublicKey(text); } catch { return refuse("That is not a Solana address."); }
};
const cents = (usd) => Math.round(usd * 100);

/** What Vibed charges, in millionths of a USDC, from its live price list. */
export function cardPrice(pricing, load, first) {
  const p = pricing?.online_card;
  const parts = [p?.card_issue_usd, p?.topup_fee_percent, p?.topup_fixed_fee_usd, p?.topup_min_usd];
  if (!parts.every((n) => typeof n === "number" && n >= 0)) throw new Error("Vibed's price list was not understood");
  if (!Number.isInteger(load) || load < p.topup_min_usd || load > 500) refuse(`Choose a whole amount from ${p.topup_min_usd} to 500.`);
  const fee = cents((load * p.topup_fee_percent) / 100 + p.topup_fixed_fee_usd);
  const issue = first ? cents(p.card_issue_usd) : 0;
  return { load: load * 1e6, issue: issue * 1e4, fee: fee * 1e4, total: (load * 100 + fee + issue) * 1e4 };
}

export function service({ net, conn, sponsor, circle, homes, vibed, heard = () => null, state, save, log = () => {}, clock = Date.now }) {
  const program = new PublicKey(net.program), usdc = new PublicKey(net.usdc);
  // Card payments go to Koala's own test account. Vibed's sandbox moves no
  // USDC, so there is nobody else to pay.
  const till = usdcAccount(usdc, sponsor.publicKey);
  const orders = (state.orders ??= {});
  const now = () => Math.floor(clock() / 1000);
  const open = (o) => ["prepared", "sent", "loading"].includes(o.status);
  const homeOf = (chain) => (Number.isInteger(chain) && Object.hasOwn(net.homes, chain) ? net.homes[chain] : refuse("Koala works with Base and Arbitrum."));

  const readVault = async (address) => {
    const key = solAddress(address), token = usdcAccount(usdc, key);
    const [account, money] = await conn.getMultipleAccountsInfo([key, token]);
    const terms = account?.owner.equals(program) ? decodeVault(key, account.data, program) : null;
    if (!terms) return refuse("There is no vault at that address.");
    return { ...terms, ready: !!money, token: token.toBase58(), balance: money ? Number(money.data.readBigUInt64LE(64)) : 0 };
  };

  /** Counted from orders that could still cost something, so an unused one is given back. */
  const allow = (kind, who) => {
    const recent = Object.values(orders).filter((o) => o.kind === kind && o.time > now() - DAY && o.status !== "expired");
    if (recent.filter((o) => o.who === who).length >= LIMITS[kind].each) refuse("That is the most Koala pays for in one day. Try again tomorrow.");
    if (recent.length >= LIMITS[kind].all) refuse("Koala has reached its limit for today. Try again tomorrow.");
  };

  /** Builds and part-signs a transaction. It does nothing until the owner signs too. */
  const prepare = async (kind, who, details, owner, instructions, signers = [], units = 120_000) => {
    if ((await conn.getBalance(sponsor.publicKey)) < RESERVE) refuse("Koala's fee wallet is empty, so nothing can be sent right now.");
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
    // Checked last, with nothing awaited after it, so two requests at once
    // cannot both slip under a limit.
    allow(kind, who);
    const earlier = kind === "load" ? Object.values(orders).filter((o) => o.kind === "load" && o.owner === details.owner) : [];
    if (earlier.some((o) => ["sent", "loading"].includes(o.status))) refuse("Another card payment is still open. Wait a minute, then try again.");
    // One that was declined, or left waiting in the wallet, gives way to this
    // one. The chain is still watched for it, in case the owner sends it alone.
    for (const o of earlier) if (o.status === "prepared") o.replaced = true;
    const tx = new Transaction({ feePayer: sponsor.publicKey, blockhash, lastValidBlockHeight })
      .add(ComputeBudgetProgram.setComputeUnitLimit({ units }), ...instructions);
    tx.partialSign(sponsor, ...signers);
    const others = tx.signatures.filter((s) => !s.signature).map((s) => s.publicKey.toBase58());
    if (others.length !== 1 || others[0] !== owner) throw new Error("this transaction does not need exactly the owner's approval");
    const id = bs58.encode(tx.signature);
    orders[id] = { kind, who, ...details, status: "prepared", time: now(), lastValidBlockHeight };
    save();
    return { id, tx: tx.serialize({ requireAllSignatures: false }).toString("base64") };
  };

  /** What Circle may take from a deposit, with 10% of room for its price to move. */
  const depositFee = async (chain, amount) => {
    const { forward, basisPoints } = await circle.depositQuote(chain);
    const most = (BigInt(forward) * 11n) / 10n + BigInt(Math.ceil((amount * basisPoints) / 10_000)) + 1n;
    if (most > 500_000n) refuse("Circle's fee is unusually high right now. Try again later.");
    return Number(most);
  };
  const firstCard = async (owner) => (await vibed.cards(owner))[0] ?? null;
  const needCards = () => vibed ?? refuse("Virtual cards are switched off in this copy of Koala.");

  const self = {
    /** Makes the account that card payments go to, once. True if it had to. */
    async prepareTill() {
      if (await conn.getAccountInfo(till)) return false;
      const tx = new Transaction({ feePayer: sponsor.publicKey, ...(await conn.getLatestBlockhash()) }).add(makeUsdcAccount({ usdc, payer: sponsor.publicKey, holder: sponsor.publicKey }));
      tx.sign(sponsor);
      await conn.sendRawTransaction(tx.serialize());
      return true;
    },

    /** A wallet's USDC on Base or Arbitrum, and whether it can pay a network fee there. Null if that is not known. */
    async balance({ chain, address }) {
      homeOf(chain);
      if (!isAddress(address ?? "", { strict: false })) refuse("That is not a wallet address.");
      const [held, gas] = await Promise.all([homes.usdcOf(chain, address), homes.gasOf(chain, address).catch(() => null)]);
      return { usdc: Number(held), gas: gas === null ? null : gas > 0n };
    },

    async quote({ chain, amount }) {
      homeOf(chain);
      if (!Number.isSafeInteger(amount) || amount < 0) refuse("That is not an amount.");
      const [fee, back] = await Promise.all([depositFee(chain, amount), circle.quote(chain)]);
      return { depositFee: fee, homeFee: Number(chooseFee(back, FEE_CAP)), homeFeeCap: Number(FEE_CAP) };
    },

    async openVault({ owner, home, chain, returnAt, amount }) {
      homeOf(chain);
      const who = solAddress(owner);
      if (!PublicKey.isOnCurve(who.toBytes())) refuse("Use an ordinary Solana wallet.");
      if (!isAddress(home ?? "", { strict: false }) || /^0x0+$/.test(home)) refuse("That is not a home address.");
      if (!Number.isInteger(returnAt) || returnAt < now() + TERMS.shortest || returnAt > now() + TERMS.longest)
        refuse("Choose a return date between 35 minutes and 90 days from now.");
      if (!Number.isSafeInteger(amount) || amount < TERMS.smallest) refuse("Send at least 1 USDC.");
      // Also what stops a stranger from using up the fee wallet for free.
      if (Number(await homes.usdcOf(chain, home)) < amount) refuse("That wallet does not hold enough USDC.");
      const id = randomBytes(8);
      const vault = vaultAddress(program, who, id);
      const order = await prepare("open", home.toLowerCase(), { vault: vault.toBase58(), owner }, owner, [
        openInstruction({ program, payer: sponsor.publicKey, owner: who, vault, id, returnAt, home, feeCap: FEE_CAP, chain }),
        makeUsdcAccount({ usdc, payer: sponsor.publicKey, holder: vault }),
      ]);
      return { ...order, vault: vault.toBase58() };
    },

    /** The two calls a wallet makes to send USDC to a vault that already exists. */
    async depositPlan({ vault: address, amount }) {
      const vault = await readVault(address);
      if (!vault.ready) refuse("That vault cannot receive USDC yet.");
      if (!Number.isSafeInteger(amount) || amount < TERMS.smallest) refuse("Send at least 1 USDC.");
      if (vault.returnAt < now() + 10 * 60) refuse("That vault's return date is here. Open a new one.");
      const { usdc: token, chain } = homeOf(vault.chain);
      const fee = await depositFee(vault.chain, amount);
      return { chainId: chain.id, home: getAddress(vault.home), fee, calls: [
        { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [net.messenger, BigInt(amount)] }) },
        { to: net.messenger, data: encodeFunctionData({ abi: MESSENGER_ABI, functionName: "depositForBurnWithHook", args: [
          BigInt(amount), 5, toHex(new PublicKey(vault.token).toBuffer()), token, toHex(0, { size: 32 }), BigInt(fee), 1000,
          `0x${Buffer.from("cctp-forward").toString("hex").padEnd(64, "0")}`] }) },
      ] };
    },

    async prepareLoad({ vault: address, load }) {
      needCards();
      const vault = await readVault(address);
      const [pricing, card] = await Promise.all([vibed.pricing(), firstCard(vault.owner)]);
      const price = cardPrice(pricing, load, !card);
      if (vault.balance < price.total) refuse("Your vault does not hold enough for that.");
      const order = await prepare("load", vault.owner, { vault: address, owner: vault.owner, load, price: price.total, card: card?.id }, vault.owner, [
        spendInstruction({ program, usdc, owner: new PublicKey(vault.owner), vault: new PublicKey(address), to: till, amount: price.total }),
      ]);
      return { ...order, price };
    },

    /** Without an owner, the price of a first card. */
    async loadPrice({ owner, load }) {
      needCards();
      return cardPrice(await vibed.pricing(), load, !owner || !(await firstCard(solAddress(owner).toBase58())));
    },

    /** The owner may send everything home at any time. */
    async prepareHome({ vault: address }) {
      const vault = await readVault(address);
      const fee = chooseFee(await circle.quote(vault.chain), vault.feeCap);
      if (BigInt(vault.balance) <= fee) refuse("There is not enough in the vault to send home.");
      const message = Keypair.generate();
      return prepare("home", address, { vault: address, owner: vault.owner }, vault.owner, [
        returnInstruction({ program, usdc, vault, caller: sponsor.publicKey, message: message.publicKey, fee, approver: new PublicKey(vault.owner) }),
      ], [message]);
    },

    /** Sends an order the owner has signed, if nothing in it was changed. */
    async submit({ id, tx: text }) {
      const order = Object.hasOwn(orders, id ?? "") ? orders[id] : refuse("Koala did not prepare that transaction.");
      let tx;
      try { tx = Transaction.from(Buffer.from(text ?? "", "base64")); } catch { return refuse("That transaction could not be read."); }
      // Our own signature covers the whole message, so checking it proves that
      // the message is exactly the one that was prepared.
      if (!tx.signature || bs58.encode(tx.signature) !== id || !tx.verifySignatures()) refuse("The signed transaction does not match what Koala prepared.");
      if (order.status !== "prepared") return self.order({ id });
      if (order.replaced) refuse("A newer card payment replaced this one, so it was not sent.");
      const raw = tx.serialize();
      Object.assign(order, { status: "sent", raw: raw.toString("base64") });
      save();
      try {
        await conn.sendRawTransaction(raw, { maxRetries: 0 });
      } catch (error) {
        // Refused in a dry run. It is watched until it can no longer land.
        order.note = error.logs || /simulation failed/i.test(error.message ?? "") ? "Solana refused it" : undefined;
        log("send", { id, message: error.message });
      }
      return self.order({ id });
    },

    async order({ id }) {
      const o = Object.hasOwn(orders, id ?? "") ? orders[id] : refuse("Koala does not know that transaction.");
      return { id, kind: o.kind, vault: o.vault, status: o.status, note: o.note };
    },

    /** Asks the chain about every open order. Unknown stays unknown. */
    async sweep() {
      const waiting = Object.entries(orders).filter(([, o]) => ["prepared", "sent"].includes(o.status)).slice(0, 200);
      if (waiting.length) {
        // The height comes first, so an order that lands in between is still seen.
        const height = await conn.getBlockHeight("finalized");
        const { value } = await conn.getSignatureStatuses(waiting.map(([id]) => id), { searchTransactionHistory: true });
        for (const [i, [id, o]] of waiting.entries()) {
          const seen = value[i];
          if (seen?.err) o.status = "failed";
          else if (["confirmed", "finalized"].includes(seen?.confirmationStatus)) o.status = o.kind === "load" ? "loading" : "done";
          else if (!seen && height > o.lastValidBlockHeight) o.status = "expired";
          else if (!seen && o.raw) await conn.sendRawTransaction(Buffer.from(o.raw, "base64"), { skipPreflight: true, maxRetries: 0 }).catch(() => {});
          if (!["prepared", "sent"].includes(o.status)) { delete o.raw; log(o.status, { id, kind: o.kind }); }
        }
        save();
      }
      for (const [id, o] of Object.entries(orders)) {
        if (o.status === "loading") await self.loadCard(id, o).catch((error) => log("card", { id, message: error.message }));
        else if (!open(o) && o.time < now() - 2 * DAY) { delete orders[id]; save(); }
      }
    },

    /** The vault has paid. The order's name is the retry key, so this can run any number of times. */
    async loadCard(id, o) {
      if (!vibed) return;
      if (!o.payment) {
        const payment = await vibed.askForPayment(id, { owner: o.owner, load: o.load, card: o.card });
        if (payment.livemode !== false) throw new Error("Vibed answered with a live payment, so nothing more was done");
        o.payment = payment.id;
        save();
      }
      let payment = await vibed.payment(o.payment);
      if (payment.status === "waiting") {
        await vibed.pretendToPay(o.payment);
        payment = await vibed.payment(o.payment);
      }
      if (payment.status === "completed") o.status = "done";
      else if (["failed", "expired", "underpaid"].includes(payment.status)) Object.assign(o, { status: "stuck", note: `Vibed says ${payment.status}` });
      if (o.status !== "loading") log(o.status, { id, kind: "load" });
      save();
    },

    /** Vibed says a payment changed. Looked up again there, since a message is not proof. */
    async paymentHeard(payment) {
      const found = Object.entries(orders).find(([, o]) => o.payment === payment && o.status === "loading");
      if (found) await self.loadCard(...found);
    },

    readVault,

    async vaults({ owner }) {
      const found = await conn.getProgramAccounts(program, { filters: [{ dataSize: VAULT_SIZE }, { memcmp: { offset: 0, bytes: solAddress(owner).toBase58() } }] });
      return found.map(({ pubkey, account }) => decodeVault(pubkey, account.data, program)).filter(Boolean)
        .map(({ address, returnAt, chain }) => ({ address, returnAt, chain })).sort((a, b) => b.returnAt - a.returnAt);
    },

    // The callers below have already proved they are `owner`. A card is always
    // looked up from the owner, never from an ID a browser sends.
    async card(owner) {
      needCards();
      const found = await firstCard(owner);
      if (!found) return null;
      const [card, purchases] = await Promise.all([vibed.card(found.id), vibed.purchases(found.id)]);
      return { id: found.id, update: heard(found.id), last4: card.last4 ?? null, expiry: card.expiry ?? null, balance: card.balance_usd == null ? null : Math.round(card.balance_usd * 1e6), frozen: !!card.frozen || card.status === "frozen",
        starting: !!card.activation_pending, // Vibed lists loads here too. They are already shown from the vault's side.
        purchases: purchases.filter((p) => p.type !== "topup").map((p) => ({ what: p.description, amount: Math.round(p.amount_usd * 1e6), status: p.status, time: p.date })) };
    },
    async cardDetails(owner) {
      const found = (await needCards() && (await firstCard(owner))) ?? refuse("You do not have a card yet.");
      const { number, cvv, expiry } = await vibed.reveal(found.id);
      if (!number) refuse("Vibed is not ready to show this card yet.");
      return { number, cvv, expiry };
    },
    async freeze(owner, on) {
      const found = (await needCards() && (await firstCard(owner))) ?? refuse("You do not have a card yet.");
      await vibed.freeze(found.id, on);
      return self.card(owner);
    },
    async testPurchase(owner) {
      const found = (await needCards() && (await firstCard(owner))) ?? refuse("You do not have a card yet.");
      await vibed.pretendPurchase(found.id, 2.5, "TEST SHOP");
      return self.card(owner);
    },
  };
  return self;
}
