// One small run with real money: USDC goes from Base into a vault, the owner
// pays Vibed for a virtual card from it, and the rest goes home after the
// return date. Started by scripts/real-run.sh, which a person runs.
//
//   node real-run.mjs setup | check | go | home
//
// Each step is saved before it is sent, so a stopped run can be started again
// without paying twice. KOALA_REHEARSE=1 uses the test networks and a pretend
// Vibed at KOALA_PRETEND_VIBED.
import { randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import bs58 from "bs58";
import { createPublicClient, erc20Abi, http, parseAbi, parseEventLogs, toHex } from "viem";
import { english, generateMnemonic, mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { circleSide } from "./src/circle.mjs";
import { homeSide } from "./src/home.mjs";
import { devnet, mainnet } from "./src/networks.mjs";
import { sendOnce } from "./src/once.mjs";
import { returnInstruction } from "./src/solana.mjs";
import { onlineCardPrice, readPayment, vibedSide } from "./src/vibed.mjs";

const REHEARSE = process.env.KOALA_REHEARSE === "1";
const net = REHEARSE ? devnet : mainnet;
const BASE = 6;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KEYS = path.join(os.homedir(), ".config", REHEARSE ? "koala-rehearsal" : "koala-mainnet");
const STATE = path.join(KEYS, "real-run.json");
const OUT = REHEARSE ? path.join(KEYS, "evidence.json") : path.join(ROOT, "evidence/live/real-run.json");
/** Left in the vault after the card is paid for, so there is something to return. */
const TO_RETURN = 1_000_000n;
/** Base needs this much spare: Circle's Paymaster sets it aside for gas. */
const GAS_ROOM = 400_000n;
const FEE_CAP = 200_000n;
const WAIT_SECONDS = REHEARSE ? 1_860 : 2_700;
/** Dollars on the card. Test money is scarce, so a rehearsal loads less. */
const LOAD_USD = REHEARSE ? 0.5 : 5;
const SOL_NEEDED = 4_200_000;

const usd = (n) => (Number(n) / 1e6).toString();
const say = (line) => console.log(line);
const ok = (line) => say(`ok    ${line}`);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const file = (name) => path.join(KEYS, name);
const solKey = (name) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file(`${name}.json`), "utf8"))));
const writeNew = (name, text) => fs.writeFileSync(file(name), text, { mode: 0o600, flag: "wx" });
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { sent: {} };
const save = () => { fs.writeFileSync(`${STATE}.new`, JSON.stringify(state, null, 2), { mode: 0o600 }); fs.renameSync(`${STATE}.new`, STATE); };
const again = async (work) => {
  for (let i = 0; ; i++) try { return await work(); } catch (error) { if (i === 5) throw error; await pause(1000 * 2 ** i); }
};
const ask = async (question) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim(); } finally { rl.close(); }
};

const conn = new Connection(net.solanaRpc, { commitment: "confirmed", disableRetryOnRateLimit: true });
const base = createPublicClient({ chain: net.homes[BASE].chain, transport: http(net.homes[BASE].rpc) });
const program = new PublicKey(net.program), usdcMint = new PublicKey(net.usdc);
const solTx = (sig) => `https://explorer.solana.com/tx/${sig}${REHEARSE ? "?cluster=devnet" : ""}`;
const baseTx = (hash) => `${net.homes[BASE].chain.blockExplorers.default.url}/tx/${hash}`;
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const onBase = (address) => again(() => base.readContract({ address: net.homes[BASE].usdc, abi: erc20Abi, functionName: "balanceOf", args: [address] }));
const chainTime = async () => Number((await again(() => conn.getAccountInfo(new PublicKey("SysvarC1ock11111111111111111111111111111111")))).data.readBigInt64LE(32));
const held = async (token) => {
  const account = await again(() => conn.getAccountInfo(token));
  return account ? account.data.readBigUInt64LE(64) : 0n;
};
const toBase = (receipt, address) => parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs })
  .filter((l) => l.address.toLowerCase() === net.homes[BASE].usdc.toLowerCase() && l.args.to.toLowerCase() === address.toLowerCase())
  .reduce((sum, l) => sum + l.args.value, 0n);

const load = () => {
  for (const name of ["payer.json", "owner.json", "base-home.key", "vibed.key"])
    if (!fs.existsSync(file(name))) throw new Error(`${name} is missing. Run setup first`);
  const wallet = privateKeyToAccount(fs.readFileSync(file("base-home.key"), "utf8").trim());
  const vibed = vibedSide({ key: fs.readFileSync(file("vibed.key"), "utf8").trim(), url: REHEARSE ? process.env.KOALA_PRETEND_VIBED : undefined });
  return { payer: solKey("payer"), owner: solKey("owner"), wallet, vibed, home: homeSide({ net, wallet }), circle: circleSide({ net }) };
};

const send = (name, instructions, signers) => sendOnce({ conn, sent: state.sent, save, name, build: async () => {
  const { blockhash, lastValidBlockHeight } = await again(() => conn.getLatestBlockhash());
  const tx = new Transaction({ feePayer: signers[0].publicKey, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 150_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }), ...instructions);
  tx.sign(...signers);
  return { signature: bs58.encode(tx.signature), lastValidBlockHeight, raw: tx.serialize() };
} });

const openInstructions = ({ payer, owner, wallet }, { id, returnAt }) => {
  const vault = PublicKey.findProgramAddressSync([Buffer.from("vault"), owner.publicKey.toBuffer(), u64(id)], program)[0];
  const token = getAssociatedTokenAddressSync(usdcMint, vault, true);
  return { vault, token, instructions: [
    new TransactionInstruction({ programId: program,
      data: Buffer.concat([Buffer.from([0]), u64(id), u64(returnAt), Buffer.from(wallet.address.slice(2), "hex"), u64(FEE_CAP), Buffer.from([BASE])]),
      keys: [
        { pubkey: payer, isSigner: true, isWritable: true }, { pubkey: owner.publicKey, isSigner: true, isWritable: false },
        { pubkey: vault, isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ] }),
    createAssociatedTokenAccountIdempotentInstruction(payer, token, vault, usdcMint),
  ] };
};

/** What Circle may take from the deposit, with room for its price to move. */
const depositFee = async () => {
  const fees = await again(async () => (await fetch(`${net.circleApi}/burn/USDC/fees/${BASE}/5?forward=true`, { signal: AbortSignal.timeout(15_000) })).json());
  const fast = fees?.find?.((f) => f.finalityThreshold === 1000);
  if (!Number.isSafeInteger(fast?.forwardFee?.high) || !(fast.minimumFee >= 0)) throw new Error("Circle's fee quote was not understood");
  const most = (BigInt(fast.forwardFee.high) * 11n) / 10n + BigInt(Math.ceil(20 * fast.minimumFee * 100)) + 1n;
  if (most > 300_000n) throw new Error(`Circle's fee is unusually high today: ${usd(most)} USDC`);
  return most;
};

const record = () => {
  const s = state;
  fs.writeFileSync(OUT, JSON.stringify({
    network: REHEARSE ? "devnet / Base Sepolia, with a pretend Vibed (test money)" : "Solana mainnet / Base (real money)",
    date: new Date().toISOString(), commit: s.commit, program: net.program, vault: s.vault?.address, returnAt: s.vault?.returnAt,
    openTx: s.vault?.tx && solTx(s.vault.tx),
    deposit: s.deposit?.tx && { tx: baseTx(s.deposit.tx), sent: s.deposit.amount, arrived: s.deposit.arrived, arrivedTx: s.deposit.arrivedTx && solTx(s.deposit.arrivedTx) },
    card: s.payment?.tx && { paid: s.payment.amount, tx: solTx(s.payment.tx), vibedStatus: s.payment.status },
    home: s.home?.tx && { returned: s.home.amount, fee: s.home.fee, tx: solTx(s.home.tx), ownerSigned: false, arrived: s.home.arrived, arrivedTx: s.home.arrivedTx && baseTx(s.home.arrivedTx), deliveredBy: s.home.deliveredBy },
  }, null, 2) + "\n");
};

/** Follows Vibed's side for a while. True once the card is paid for and loaded. */
const followCard = async (vibed, ms) => {
  for (const end = Date.now() + ms; ; await pause(5000)) {
    const reply = await again(() => vibed.payment(state.payment.id));
    if (reply.status !== state.payment.status) say(`      Vibed says: ${reply.status}`);
    state.payment.status = reply.status;
    save(); record();
    if (reply.status === "completed") return true;
    if (["failed", "expired", "underpaid"].includes(reply.status)) {
      say(`NOTE  Vibed says ${reply.status}. Your payment is ${solTx(state.payment.tx)}`);
      return false;
    }
    if (Date.now() > end) return false;
  }
};

const steps = {
  // Makes the run's own wallets. The deploy wallet's key is never read here.
  async setup() {
    for (const name of ["payer", "owner"])
      if (!fs.existsSync(file(`${name}.json`))) writeNew(`${name}.json`, JSON.stringify([...Keypair.generate().secretKey]));
    if (!fs.existsSync(file("base-home.key"))) {
      const words = generateMnemonic(english);
      writeNew("base-home.key", toHex(mnemonicToAccount(words).getHdKey().privateKey));
      say("Write down these words on paper. They open the wallet your money starts from and returns to.");
      say("Do not share them or paste them anywhere.\n");
      say(`  ${words}\n`);
    }
    say(`Base wallet address: ${privateKeyToAccount(fs.readFileSync(file("base-home.key"), "utf8").trim()).address}`);
  },

  // Spends nothing and signs nothing that is sent.
  async check() {
    const keys = load();
    const genesis = await again(() => conn.getGenesisHash());
    if (genesis !== net.genesis) throw new Error("this is not the expected Solana network");
    ok(`network is ${REHEARSE ? "the test network" : "Solana mainnet and Base"}`);
    await keys.vibed.checkKey();
    const price = onlineCardPrice(await keys.vibed.pricing(), LOAD_USD);
    ok(`Vibed accepts your key. An online card with $${LOAD_USD} on it costs ${usd(price)} USDC`);
    const fee = await depositFee();
    const back = await keys.circle.quote(BASE);
    if ((back * 11n) / 10n > FEE_CAP) throw new Error("Circle's fee to go home is above the vault's cap today");
    ok(`Circle's fees: at most ${usd(fee)} USDC in, about ${usd(back)} USDC home`);
    if (state.deposit) return ok("the deposit was already started, so this carries on from there");
    const needed = price + fee + TO_RETURN + GAS_ROOM, has = await onBase(keys.wallet.address);
    if (has < needed) throw new Error(`the Base wallet ${keys.wallet.address} holds ${usd(has)} USDC and needs ${usd(needed)}`);
    ok(`Base wallet holds ${usd(has)} USDC and needs ${usd(needed)}`);
    // Asks the network what opening a vault would do, without sending it.
    const funder = new PublicKey(process.env.KOALA_FUNDER);
    const { instructions } = openInstructions({ ...keys, payer: funder }, { id: Date.now(), returnAt: (await chainTime()) + WAIT_SECONDS });
    const tx = new Transaction().add(...instructions);
    tx.feePayer = funder;
    const { value } = await again(() => conn.simulateTransaction(tx));
    if (value.err) throw new Error(`opening a vault would fail: ${JSON.stringify(value.err)}`);
    ok("opening a vault would work");
  },

  async go() {
    const keys = load(), { payer, owner, wallet, vibed, home, circle } = keys;
    state.commit ??= execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();

    // Vibed names its exact price and address before any money moves.
    if (!state.payment?.tx && !state.sent.pay && !(Date.parse(state.payment?.expiresAt) > Date.now() + 15 * 60_000)) {
      if (state.payment) delete state.retryKey;
      state.retryKey ??= randomUUID();
      save();
      const price = onlineCardPrice(await vibed.pricing(), LOAD_USD);
      const p = readPayment(await again(() => vibed.askForPayment(state.retryKey, LOAD_USD)), { price, now: Date.now(), live: !REHEARSE });
      state.payment = { ...p, amount: Number(p.amount), status: "waiting" };
      save();
    }
    const price = BigInt(state.payment.amount);
    ok(`Vibed asks for ${usd(price)} USDC at ${state.payment.address}`);

    if (!state.vault?.tx) {
      if (!state.sent.open && (await again(() => conn.getBalance(payer.publicKey))) < SOL_NEEDED) throw new Error("the fee wallet does not have enough SOL");
      // The terms stay the same while an earlier attempt could still land.
      if (!state.vault || !state.sent.open) state.vault = { id: Date.now(), returnAt: (await chainTime()) + WAIT_SECONDS };
      save();
      const { vault, token, instructions } = openInstructions({ payer: payer.publicKey, owner, wallet }, state.vault);
      state.vault.tx = await send("open", instructions, [payer, owner]);
      Object.assign(state.vault, { address: vault.toBase58(), token: token.toBase58() });
      save(); record();
    }
    ok(`vault opened, return date ${new Date(state.vault.returnAt * 1000).toLocaleTimeString()} ${solTx(state.vault.tx)}`);

    const token = new PublicKey(state.vault.token);
    const deposit = state.deposit;
    if (deposit && !deposit.tx) {
      // An earlier attempt stopped before its answer came back.
      const found = deposit.id && (await again(() => home.lookUp(BASE, deposit.id)));
      if (found?.success) deposit.tx = found.tx;
      else if ((await onBase(wallet.address)) + BigInt(deposit.amount) <= BigInt(deposit.before)) throw new Error("the USDC has left Base, but its record is not available yet. Nothing is lost. Run this again in a few minutes");
      else if (deposit.id && !found && Date.now() < deposit.startedAt + 10 * 60_000) throw new Error("the deposit may still be on its way. Wait ten minutes, then run this again");
      else delete state.deposit;
      save();
    }
    if (!state.deposit) {
      const fee = await depositFee(), amount = price + fee + TO_RETURN;
      const before = await onBase(wallet.address);
      if (before < amount + GAS_ROOM) throw new Error(`the Base wallet needs ${usd(amount + GAS_ROOM)} USDC`);
      state.deposit = { amount: Number(amount), fee: Number(fee), startedAt: Date.now(), before: Number(before) };
      save();
      state.deposit.tx = await home.send(BASE, [
        { to: net.homes[BASE].usdc, abi: erc20Abi, functionName: "approve", args: [net.messenger, amount] },
        { to: net.messenger, functionName: "depositForBurnWithHook",
          abi: parseAbi(["function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)"]),
          args: [amount, 5, toHex(token.toBuffer()), net.homes[BASE].usdc, toHex(0, { size: 32 }), fee, 1000, `0x${Buffer.from("cctp-forward").toString("hex").padEnd(64, "0")}`] },
      ], (id) => { state.deposit.id = id; save(); });
      save(); record();
    }
    ok(`${usd(state.deposit.amount)} USDC left Base ${baseTx(state.deposit.tx)}`);

    for (const end = Date.now() + 5 * 60_000; !state.deposit.arrived; await pause(4000)) {
      const got = await held(token);
      if (got >= BigInt(state.deposit.amount - state.deposit.fee)) {
        const reply = await fetch(`${net.circleApi}/messages/${BASE}?transactionHash=${state.deposit.tx}`).then((r) => r.json()).catch(() => null);
        Object.assign(state.deposit, { arrived: Number(got), arrivedTx: reply?.messages?.[0]?.forwardTxHash });
        save(); record();
      } else if (Date.now() > end) throw new Error("the USDC has not reached the vault yet. Nothing is lost. Run this again in a few minutes");
    }
    ok(`${usd(state.deposit.arrived)} USDC reached the vault`);

    if (!state.payment.tx) {
      const shop = new PublicKey(state.payment.address);
      const shopToken = getAssociatedTokenAddressSync(usdcMint, shop);
      if (!state.sent.pay) {
        // Look again: the address must still be waiting for this exact amount.
        const now = readPayment(await again(() => vibed.payment(state.payment.id)), { price, now: Date.now(), live: !REHEARSE });
        if (now.address !== state.payment.address || now.amount !== price) throw new Error("Vibed's payment request changed. Nothing was paid");
        const account = await again(() => conn.getAccountInfo(shop));
        if (account && !account.owner.equals(SystemProgram.programId)) throw new Error("Vibed's address is not an ordinary wallet. Nothing was paid");
        if ((await ask(`\nPay Vibed ${usd(price)} USDC from the vault? This cannot be undone. Type pay: `)) !== "pay") throw new Error("nothing was paid. Your USDC stays in the vault and can go home after the return date");
      }
      state.payment.tx = await send("pay", [
        createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, shopToken, shop, usdcMint),
        new TransactionInstruction({ programId: program, data: Buffer.concat([Buffer.from([1]), u64(price)]), keys: [
          { pubkey: owner.publicKey, isSigner: true, isWritable: false }, { pubkey: new PublicKey(state.vault.address), isSigner: false, isWritable: false },
          { pubkey: token, isSigner: false, isWritable: true }, { pubkey: usdcMint, isSigner: false, isWritable: false },
          { pubkey: shopToken, isSigner: false, isWritable: true }, { pubkey: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), isSigner: false, isWritable: false },
        ] }),
      ], [payer, owner]);
      save(); record();
    }
    ok(`the vault paid Vibed ${usd(price)} USDC ${solTx(state.payment.tx)}`);
    const done = state.payment.status === "completed" || (await followCard(vibed, 5 * 60_000));
    say(done ? "\nDONE  Vibed took the payment and loaded the card." : "\nPAID  The payment is on Solana, but Vibed has not finished the card yet.");
    say(`      Run home any time after ${new Date(state.vault.returnAt * 1000).toLocaleTimeString()}.`);
  },

  // Sends back what is left, with no approval from the owner.
  async home() {
    const { payer, wallet, vibed, home, circle } = load();
    if (!state.vault?.tx) throw new Error("no vault has been opened yet");
    if (state.payment?.tx && state.payment.status !== "completed") await followCard(vibed, 0);
    const token = new PublicKey(state.vault.token);
    if (!state.home?.tx) {
      if (!state.sent.return) {
        const left = state.vault.returnAt - (await chainTime());
        if (left > 0) throw new Error(`the return date is in ${Math.ceil(left / 60)} minutes. The vault refuses to send money home before then`);
        const amount = await held(token);
        if (amount === 0n) throw new Error("the vault is empty");
        const quote = ((await again(() => circle.quote(BASE))) * 11n) / 10n;
        state.home = { amount: Number(amount), fee: Number(quote < FEE_CAP ? quote : FEE_CAP) };
        save();
      }
      const message = Keypair.generate();
      state.home.tx = await send("return", [returnInstruction({ program, usdc: usdcMint, vault: { address: state.vault.address, chain: BASE },
        caller: payer.publicKey, message: message.publicKey, fee: BigInt(state.home.fee) })], [payer, message]);
      state.home.sentAt = Date.now();
      save(); record();
    }
    ok(`${usd(state.home.amount)} USDC left the vault without the owner's approval ${solTx(state.home.tx)}`);
    for (const end = Date.now() + 8 * 60_000; !state.home.arrivedTx; await pause(4000)) {
      const m = (await circle.messages(state.home.tx).catch(() => null))?.[0];
      let hash = m?.forwardTx, by = "Circle";
      // Circle refused, or has had 15 minutes: deliver it from the home wallet.
      if (!hash && m?.status === "complete" && (m.forwardError || Date.now() > state.home.sentAt + 15 * 60_000) && !(await home.received(BASE, m.nonce)))
        [hash, by] = [await home.deliver(BASE, m.message, m.attestation, m.nonce), "the home wallet"];
      if (hash) {
        const receipt = await again(() => base.waitForTransactionReceipt({ hash, timeout: 60_000 }));
        const got = toBase(receipt, wallet.address);
        if (receipt.status !== "success" || got < BigInt(state.home.amount - state.home.fee)) throw new Error(`the delivery does not look right: ${baseTx(hash)}`);
        Object.assign(state.home, { arrivedTx: hash, arrived: Number(got), deliveredBy: by });
        save(); record();
      } else if (Date.now() > end) throw new Error("it is still on its way home. Nothing is lost. Run this again in a few minutes");
    }
    say(`\nDONE  ${usd(state.home.arrived)} USDC is back in your Base wallet ${baseTx(state.home.arrivedTx)}`);
  },
};

if (!Object.hasOwn(steps, process.argv[2])) throw new Error("use setup, check, go or home");
try {
  await steps[process.argv[2]]();
} catch (error) {
  console.error(`STOP: ${error.shortMessage ?? error.message}`);
  process.exit(1);
}
