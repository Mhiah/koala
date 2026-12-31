// Sets up and checks the return job on the test networks. The job itself is run
// separately with src/main.mjs, so what is checked here is its real output.
//
//   node live.mjs open | fund | grief | check | limit
//
// Throwaway keys live in ~/.config/koala-dev, outside the repo.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { createPublicClient, erc20Abi, http, parseEventLogs } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { homeSide } from "./src/home.mjs";
import { devnet as net } from "./src/networks.mjs";
import { returnInstruction } from "./src/solana.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "evidence/live/return-job.json");
const LOG = path.join(ROOT, "evidence/live/return-job.log");
const KEYS = path.join(os.homedir(), ".config", "koala-dev");
const key = (name) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(KEYS, `${name}.json`), "utf8"))));
const evmKey = (name) => {
  const file = path.join(KEYS, `${name}.key`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, generatePrivateKey(), { mode: 0o600 });
  return privateKeyToAccount(fs.readFileSync(file, "utf8").trim());
};
const sponsor = key("deployer"), owner = key("owner"), stranger = key("stranger");
const homeWallet = evmKey("base-home"), jobWallet = evmKey("job-home");
const program = new PublicKey(net.program), usdc = new PublicKey(net.usdc);
const conn = new Connection(net.solanaRpc, "confirmed");
const solTx = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const homeTx = { 6: "https://sepolia.basescan.org/tx/", 3: "https://sepolia.arbiscan.io/tx/" };
const run = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { checks: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(run, null, 2) + "\n");
const check = (name, pass, detail) => {
  run.checks = run.checks.filter((c) => c.name !== name).concat({ name, pass, detail });
  save();
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `\n      ${detail}` : ""}`);
  if (!pass) process.exitCode = 1;
};
const evm = (domain) => createPublicClient({ chain: net.homes[domain].chain, transport: http(net.homes[domain].rpc) });
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const usdcOf = (domain, address) => evm(domain).readContract({ address: net.homes[domain].usdc, abi: erc20Abi, functionName: "balanceOf", args: [address] });

const steps = {
  // ordinary: the job returns it and Circle delivers.
  // low cap:  the saved cap is below Circle's price, so the job must deliver.
  // griefed:  a stranger returns it with a zero fee, so the job must find that
  //           return by itself and deliver it.
  async open() {
    run.network = "devnet / Base Sepolia / Arbitrum Sepolia (test money)";
    run.startedAt = new Date().toISOString();
    run.vaults = {};
    const returnAt = Math.floor(Date.now() / 1000) + 1_860;
    const from = getAssociatedTokenAddressSync(usdc, sponsor.publicKey);
    let id = Date.now();
    for (const [name, chain, feeCap] of [["ordinary", 3, 200_000], ["low cap", 3, 10_000], ["griefed", 6, 200_000]]) {
      const seed = u64(id++);
      const vault = PublicKey.findProgramAddressSync([Buffer.from("vault"), owner.publicKey.toBuffer(), seed], program)[0];
      const token = getAssociatedTokenAddressSync(usdc, vault, true);
      const open = new TransactionInstruction({ programId: program,
        data: Buffer.concat([Buffer.from([0]), seed, u64(returnAt), Buffer.from(homeWallet.address.slice(2), "hex"), u64(feeCap), Buffer.from([chain])]),
        keys: [
          { pubkey: sponsor.publicKey, isSigner: true, isWritable: true }, { pubkey: owner.publicKey, isSigner: true, isWritable: false },
          { pubkey: vault, isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ] });
      const sig = await sendAndConfirmTransaction(conn, new Transaction().add(open,
        createAssociatedTokenAccountIdempotentInstruction(sponsor.publicKey, token, vault, usdc),
        createTransferInstruction(from, token, sponsor.publicKey, 1_000_000)), [sponsor, owner]);
      run.vaults[name] = { vault: vault.toBase58(), chain, feeCap, returnAt, amount: 1_000_000, openTx: solTx(sig) };
      check(`${name} vault opened with 1 USDC`, true, solTx(sig));
    }
  },

  // The job's own wallet gets test USDC for gas, and never any ETH.
  async fund() {
    const from = homeSide({ net, wallet: homeWallet });
    for (const domain of [6, 3]) {
      if ((await usdcOf(domain, jobWallet.address)) >= 400_000n) continue;
      const tx = await from.send(domain, [{ to: net.homes[domain].usdc, abi: erc20Abi, functionName: "transfer", args: [jobWallet.address, 450_000n] }]);
      console.log(`funded the job on ${domain}: ${homeTx[domain]}${tx}`);
    }
    run.jobWallet = jobWallet.address;
    save();
  },

  async grief() {
    const v = run.vaults.griefed, message = Keypair.generate();
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }),
      returnInstruction({ program, usdc, vault: { address: v.vault, chain: v.chain }, caller: stranger.publicKey, message: message.publicKey, fee: 0n }),
    ), [stranger, message]);
    v.griefTx = solTx(sig);
    check("a stranger returned the griefed vault with a zero fee", true, v.griefTx);
  },

  async check() {
    run.commit = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
    const events = fs.readFileSync(LOG, "utf8").split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
    for (const [name, v] of Object.entries(run.vaults)) {
      const about = (event) => events.find((e) => e.event === event && e.vault === v.vault);
      const byJob = about("delivered"), arrived = byJob ?? about("home"), returned = about("returned");
      if (!arrived?.tx) { check(`${name}: reached home`, false, "no delivery in the job's log"); continue; }
      const receipt = await evm(v.chain).getTransactionReceipt({ hash: arrived.tx });
      const got = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs })
        .filter((l) => l.address.toLowerCase() === net.homes[v.chain].usdc.toLowerCase() && l.args.to.toLowerCase() === homeWallet.address.toLowerCase())
        .reduce((sum, l) => sum + l.args.value, 0n);
      Object.assign(v, { returnTx: returned ? solTx(returned.tx) : v.griefTx, fee: returned?.fee ?? "0", deliveredBy: byJob ? "job" : "Circle",
        arrivedTx: homeTx[v.chain] + arrived.tx, arrived: Number(got) });
      const least = v.amount - Number(v.fee);
      check(`${name}: reached home, delivered by ${name === "ordinary" ? "Circle" : "the job"}`,
        receipt.status === "success" && got >= BigInt(least) && !!byJob === (name !== "ordinary"), `${Number(got) / 1e6} USDC ${v.arrivedTx}`);
    }
    const eth = await Promise.all([6, 3].map((d) => evm(d).getBalance({ address: jobWallet.address })));
    check("the job's wallet held no ETH", eth.every((b) => b === 0n));
  },

  // Refills a vault the job has already returned once today, until the job
  // should stop paying for it. Uses the job's own saved state.
  async limit() {
    const v = run.vaults["low cap"], LIMIT_LOG = LOG.replace(".log", "-limit.log");
    const token = getAssociatedTokenAddressSync(usdc, new PublicKey(v.vault), true);
    const from = getAssociatedTokenAddressSync(usdc, sponsor.publicKey);
    const held = async () => Number((await conn.getTokenAccountBalance(token)).value.amount);
    const round = () => {
      const out = spawnSync("node", ["src/main.mjs", "--once"], { encoding: "utf8", env: process.env, timeout: 300_000 }).stdout;
      fs.appendFileSync(LIMIT_LOG, out);
      return out.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).filter((e) => e.vault === v.vault);
    };
    fs.writeFileSync(LIMIT_LOG, "");
    let paid = 1;
    for (let i = 0; i < 3; i++) {
      const refill = await sendAndConfirmTransaction(conn, new Transaction().add(createTransferInstruction(from, token, sponsor.publicKey, 100_000)), [sponsor]);
      const events = round();
      const returned = events.find((e) => e.event === "returned"), stopped = events.find((e) => e.event === "limit");
      console.log(`refill ${i + 1} ${solTx(refill)}: ${returned ? `returned ${solTx(returned.tx)}` : stopped ? "limit" : JSON.stringify(events)}`);
      if (returned) paid += 1;
      if (i < 2 || !stopped) continue;
      check("after three paid returns in a day, the job stops paying for that vault", paid === 3 && (await held()) === 100_000,
        `0.1 USDC waits in the vault until ${new Date(stopped.until * 1000).toISOString()}`);
      return;
    }
    check("after three paid returns in a day, the job stops paying for that vault", false, `${paid} paid`);
  },
};
if (!Object.hasOwn(steps, process.argv[2])) throw new Error("unknown step");
await steps[process.argv[2]]();
