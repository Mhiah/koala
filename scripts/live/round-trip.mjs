// Runs the vault for real on Solana devnet, Base Sepolia and Arbitrum Sepolia.
// Test money only: every address below is a testnet address.
//
//   node round-trip.mjs open | deposit | arrived | early | due | settle | report
//
// Steps run in that order and save to evidence/live/round-trip.json, so an
// interrupted run picks up where it stopped. Throwaway keys are kept in
// ~/.config/koala-dev, outside the repo.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  ComputeBudgetProgram, sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { createPublicClient, encodePacked, erc20Abi, hexToBigInt, http, maxUint256, parseAbi, parseEventLogs } from "viem";
import { arbitrumSepolia, baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { createBundlerClient, toSimple7702SmartAccount } from "viem/account-abstraction";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(ROOT, "evidence/live/round-trip.json");
const KEYS = path.join(os.homedir(), ".config", "koala-dev");
const USDC = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const TMM = new PublicKey("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe");
const MT = new PublicKey("CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC");
const CIRCLE_API = "https://iris-api-sandbox.circle.com/v2";
const FORWARD_HOOK = `0x${Buffer.from("cctp-forward").toString("hex").padEnd(64, "0")}`;
const CHAINS = {
  6: { name: "Base Sepolia", chain: baseSepolia, usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", tx: "https://sepolia.basescan.org/tx/" },
  3: { name: "Arbitrum Sepolia", chain: arbitrumSepolia, usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", tx: "https://sepolia.arbiscan.io/tx/" },
};
const BASE_TOKEN_MESSENGER = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA";
const PAYMASTER = "0x3BA9A96eE3eFf3A69E2B18886AcF52027EFF8966";

const loadKey = (name, make = false) => {
  const file = path.join(KEYS, `${name}.json`);
  if (make && !fs.existsSync(file))
    fs.writeFileSync(file, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
};
const sponsor = loadKey("deployer"), stranger = loadKey("stranger");
// The owner never holds SOL. The sponsor pays every network fee.
const owner = loadKey("owner", true);
const program = loadKey("program").publicKey;
const baseWallet = privateKeyToAccount(fs.readFileSync(path.join(KEYS, "base-home.key"), "utf8").trim());
const home = baseWallet.address;

const conn = new Connection("https://api.devnet.solana.com", "confirmed");
const evm = (domain) => createPublicClient({ chain: CHAINS[domain].chain, transport: http() });
const pda = (seeds, id) => PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === "string" ? Buffer.from(s) : s)), id)[0];
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const solTx = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const run = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { checks: [] };
const save = () => { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(run, null, 2) + "\n"); };
const check = (name, pass, detail) => {
  run.checks = run.checks.filter((c) => c.name !== name).concat({ name, pass, detail });
  save();
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `\n      ${detail}` : ""}`);
  if (!pass) process.exitCode = 1;
};
const send = (ixs, signers) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers);
const units = async (sig) => (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 })).meta.computeUnitsConsumed;
const balance = async (token) => BigInt((await conn.getTokenAccountBalance(new PublicKey(token))).value.amount);
const chainTime = async () => Number((await conn.getAccountInfo(new PublicKey("SysvarC1ock11111111111111111111111111111111"))).data.readBigInt64LE(32));
const refusal = async (ixs, signers) => {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = signers[0].publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  tx.sign(...signers);
  return (await conn.simulateTransaction(tx)).value.err?.InstructionError?.[1]?.Custom;
};
const forwardFee = async (from, to, finality) => {
  const fees = await (await fetch(`${CIRCLE_API}/burn/USDC/fees/${from}/${to}?forward=true`)).json();
  const f = fees.find((x) => x.finalityThreshold === finality);
  return { forward: BigInt(f.forwardFee.high), basisPoints: f.minimumFee };
};

const openIx = (id, returnAt, chain, feeCap = 200_000) => {
  const vault = pda(["vault", owner.publicKey.toBuffer(), u64(id)], program);
  return { vault, ix: new TransactionInstruction({
    programId: program,
    data: Buffer.concat([Buffer.from([0]), u64(id), u64(returnAt), Buffer.from(home.slice(2), "hex"), u64(feeCap), Buffer.from([chain])]),
    keys: [
      { pubkey: sponsor.publicKey, isSigner: true, isWritable: true },
      { pubkey: owner.publicKey, isSigner: true, isWritable: false },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ] }) };
};
const spendIx = (v, to, amount, signer = owner.publicKey) => new TransactionInstruction({
  programId: program, data: Buffer.concat([Buffer.from([1]), u64(amount)]),
  keys: [[signer, true, false], [new PublicKey(v.vault), false, false], [new PublicKey(v.usdc), false, true],
    [USDC, false, false], [to, false, true], [TOKEN_PROGRAM_ID, false, false]]
    .map(([pubkey, isSigner, isWritable]) => ({ pubkey, isSigner, isWritable })),
});
const returnIx = (v, caller, message, fee, approver) => {
  const vault = new PublicKey(v.vault);
  const circle = [vault, caller, pda(["sender_authority"], TMM), new PublicKey(v.usdc),
    pda(["denylist_account", vault.toBuffer()], TMM), pda(["message_transmitter"], MT), pda(["token_messenger"], TMM),
    pda(["remote_token_messenger", String(v.chain)], TMM), pda(["token_minter"], TMM), pda(["local_token", USDC.toBuffer()], TMM),
    USDC, message, MT, TMM, TOKEN_PROGRAM_ID, SystemProgram.programId, pda(["__event_authority"], TMM), TMM];
  const writable = new Set([1, 3, 5, 9, 10, 11]);
  return new TransactionInstruction({
    programId: program, data: Buffer.concat([Buffer.from([2]), u64(fee)]),
    keys: [{ pubkey: approver ?? SystemProgram.programId, isSigner: !!approver, isWritable: false },
      ...circle.map((pubkey, i) => ({ pubkey, isSigner: i === 1 || i === 11, isWritable: writable.has(i) }))],
  });
};

const steps = {
  async open() {
    run.network = "devnet / Base Sepolia / Arbitrum Sepolia (test money)";
    run.startedAt = new Date().toISOString();
    run.commit = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
    run.program = program.toBase58();
    run.home = home;
    run.owner = owner.publicKey.toBase58();
    const now = await chainTime(), id = Date.now();
    const sponsorUsdc = getAssociatedTokenAddressSync(USDC, sponsor.publicKey);
    run.vaults = {};
    for (const [name, chain, funding] of [["deposit", 6, 0], ["base", 6, 2_000_000], ["arbitrum", 3, 2_000_000]]) {
      const { vault, ix } = openIx(id + chain + funding, now + 1_860, chain);
      const usdc = getAssociatedTokenAddressSync(USDC, vault, true);
      const ixs = [ix, createAssociatedTokenAccountIdempotentInstruction(sponsor.publicKey, usdc, vault, USDC)];
      if (funding) ixs.push(createTransferInstruction(sponsorUsdc, usdc, sponsor.publicKey, funding));
      const sig = await send(ixs, [sponsor, owner]);
      run.vaults[name] = { vault: vault.toBase58(), usdc: usdc.toBase58(), chain, returnAt: now + 1_860, openTx: solTx(sig) };
      check(`${name} vault opened`, true, solTx(sig));
    }
    const lamports = await conn.getBalance(owner.publicKey);
    check("the owner holds no SOL", lamports === 0);
    const tooSoon = openIx(id, now + 60, 6).ix;
    check("a return date one minute away is refused", (await refusal([tooSoon], [sponsor, owner])) === 106);
    const m = Keypair.generate();
    const early = returnIx(run.vaults.base, stranger.publicKey, m.publicKey, 0);
    check("a stranger cannot return before the date", (await refusal([early], [stranger, m])) === 100);
    const theft = spendIx(run.vaults.base, sponsorUsdc, 1_000_000, stranger.publicKey);
    check("a stranger cannot spend", (await refusal([theft], [stranger])) === 102);
  },

  // Burns USDC on Base Sepolia straight into the vault. The wallet has no ETH:
  // Circle's Paymaster takes the gas in USDC.
  async deposit() {
    if (run.deposit) throw new Error("already sent; run arrived");
    const client = evm(6), { chain, usdc } = CHAINS[6];
    check("the Base wallet holds no ETH", (await client.getBalance({ address: home })) === 0n);
    const account = await toSimple7702SmartAccount({ client, owner: baseWallet });
    const permitAmount = 400_000n;
    const amount = 1_000_000n;
    const { forward, basisPoints } = await forwardFee(6, 5, 1000);
    const maxFee = forward + (amount * BigInt(Math.ceil(basisPoints * 100))) / 1_000_000n + 1n;
    const paymaster = { async getPaymasterData() {
      const token = { address: usdc, abi: parseAbi(["function name() view returns (string)", "function version() view returns (string)", "function nonces(address) view returns (uint256)"]) };
      const read = (functionName, args) => client.readContract({ ...token, functionName, args });
      const signature = await account.signTypedData({
        types: { Permit: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
        primaryType: "Permit",
        domain: { name: await read("name"), version: await read("version"), chainId: chain.id, verifyingContract: usdc },
        message: { owner: home, spender: PAYMASTER, value: permitAmount, nonce: await read("nonces", [home]), deadline: maxUint256 },
      });
      return { paymaster: PAYMASTER, paymasterVerificationGasLimit: 200_000n, paymasterPostOpGasLimit: 35_000n, isFinal: true,
        paymasterData: encodePacked(["uint8", "address", "uint256", "bytes"], [0, usdc, permitAmount, signature]) };
    } };
    const bundler = createBundlerClient({ account, client, paymaster,
      transport: http(`https://public.pimlico.io/v2/${chain.id}/rpc`),
      userOperation: { async estimateFeesPerGas({ bundlerClient }) {
        const { standard } = await bundlerClient.request({ method: "pimlico_getUserOperationGasPrice" });
        return { maxFeePerGas: hexToBigInt(standard.maxFeePerGas), maxPriorityFeePerGas: hexToBigInt(standard.maxPriorityFeePerGas) };
      } } });
    const before = await client.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [home] });
    const authorization = await baseWallet.signAuthorization({ chainId: chain.id, contractAddress: account.authorization.address,
      nonce: await client.getTransactionCount({ address: home }) });
    const hash = await bundler.sendUserOperation({ account, authorization, calls: [
      { to: usdc, abi: erc20Abi, functionName: "approve", args: [BASE_TOKEN_MESSENGER, amount] },
      { to: BASE_TOKEN_MESSENGER, functionName: "depositForBurnWithHook",
        abi: parseAbi(["function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)"]),
        args: [amount, 5, `0x${new PublicKey(run.vaults.deposit.usdc).toBuffer().toString("hex")}`, usdc, `0x${"0".repeat(64)}`, maxFee, 1000, FORWARD_HOOK] },
    ] });
    run.deposit = { userOperation: hash, amount: Number(amount), maxFee: Number(maxFee), sentAt: Date.now() };
    save();
    const { receipt, success } = await bundler.waitForUserOperationReceipt({ hash, timeout: 90_000 });
    const after = await client.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [home] });
    Object.assign(run.deposit, { tx: receipt.transactionHash, gasPaidInUsdc: Number(before - after - amount) });
    check("deposit sent from Base with gas paid in USDC", success, `${CHAINS[6].tx}${receipt.transactionHash} (gas ${run.deposit.gasPaidInUsdc / 1e6} USDC)`);
  },

  async arrived() {
    const expected = BigInt(run.deposit.amount - run.deposit.maxFee);
    for (const end = Date.now() + 90_000; Date.now() < end; await wait(3000)) {
      const { messages: [m] = [] } = await (await fetch(`${CIRCLE_API}/messages/6?transactionHash=${run.deposit.tx}`)).json();
      const held = await balance(run.vaults.deposit.usdc);
      console.log(`status=${m?.status} forward=${m?.forwardState} vault=${held}`);
      if (held >= expected) {
        run.deposit.arrivedTx = solTx(m?.forwardTxHash);
        run.deposit.arrivedAmount = Number(held);
        return check("USDC from Base landed directly in the vault", true, `${Number(held) / 1e6} USDC ${run.deposit.arrivedTx}`);
      }
    }
    console.log("Not there yet. Run arrived again.");
    process.exitCode = 2;
  },

  // Pays a one-time address like Vibed's, then brings the rest home early.
  async early() {
    const v = run.vaults.deposit;
    const shop = Keypair.generate().publicKey, shopUsdc = getAssociatedTokenAddressSync(USDC, shop);
    const paid = await send([createAssociatedTokenAccountIdempotentInstruction(sponsor.publicKey, shopUsdc, shop, USDC), spendIx(v, shopUsdc, 150_001)], [sponsor, owner]);
    check("the owner's approval paid an exact amount to a one-time address", (await balance(shopUsdc)) === 150_001n, solTx(paid));
    await this.goHome("deposit", sponsor, owner);
  },

  async due() {
    for (const name of ["base", "arbitrum"]) {
      const left = run.vaults[name].returnAt - (await chainTime());
      if (left > 0) { console.log(`${name}: due in ${left} seconds`); process.exitCode = 2; return; }
      if (!run.vaults[name].returnTx) await this.goHome(name, stranger);
    }
  },

  async goHome(name, caller, approver) {
    const v = run.vaults[name], amount = await balance(v.usdc), m = Keypair.generate();
    const { forward } = await forwardFee(5, v.chain, 2000);
    const fee = (forward * 105n) / 100n;
    const sig = await send([ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }), returnIx(v, caller.publicKey, m.publicKey, fee, approver?.publicKey)],
      [caller, m, ...(approver ? [approver] : [])]);
    Object.assign(v, { returnTx: solTx(sig), returnSig: sig, returned: Number(amount), fee: Number(fee), returnedAt: Date.now(), units: await units(sig) });
    check(`${name} vault: ${approver ? "owner sent it home early" : "a stranger sent it home after the date"}`, (await balance(v.usdc)) === 0n, solTx(sig));
  },

  async settle() {
    const waiting = Object.entries(run.vaults).filter(([, v]) => v.returnSig && !v.arrivedTx);
    await Promise.all(waiting.map(async ([name, v]) => {
      const where = CHAINS[v.chain];
      for (const end = Date.now() + 75_000; Date.now() < end; await wait(3000)) {
        const { messages: [m] = [] } = await (await fetch(`${CIRCLE_API}/messages/5?transactionHash=${v.returnSig}`)).json();
        console.log(`${name}: ${m?.status} ${m?.forwardState}`);
        if (!m?.forwardTxHash) continue;
        const receipt = await evm(v.chain).waitForTransactionReceipt({ hash: m.forwardTxHash, timeout: 60_000 });
        const got = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs })
          .filter((l) => l.address.toLowerCase() === where.usdc.toLowerCase() && l.args.to.toLowerCase() === home.toLowerCase())
          .reduce((sum, l) => sum + l.args.value, 0n);
        Object.assign(v, { arrivedTx: where.tx + m.forwardTxHash, arrived: Number(got), secondsHome: Math.round((Date.now() - v.returnedAt) / 1000) });
        return check(`${name} vault: money reached home on ${where.name}`, receipt.status === "success" && got >= BigInt(v.returned - v.fee),
          `${v.returned / 1e6} left, ${Number(got) / 1e6} arrived ${v.arrivedTx}`);
      }
      process.exitCode = 2;
    }));
  },

  async report() {
    for (const c of run.checks) console.log(`${c.pass ? "PASS" : "FAIL"}  ${c.name}${c.detail ? `\n      ${c.detail}` : ""}`);
    console.log(`${run.checks.filter((c) => c.pass).length} of ${run.checks.length} passed`);
  },
};

const step = process.argv[2];
if (!["open", "deposit", "arrived", "early", "due", "settle", "report"].includes(step)) throw new Error("unknown step");
await steps[step]();
