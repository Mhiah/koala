// Reads vaults from Solana and triggers returns.
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";

export const CIRCLE = new PublicKey("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe");
const TRANSMITTER = new PublicKey("CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC");
const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const CLOCK = new PublicKey("SysvarC1ock11111111111111111111111111111111");
export const VAULT_SIZE = 78;
const pda = (seeds, program) =>
  PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === "string" ? Buffer.from(s) : s)), program)[0];

/** The one standard USDC account of a wallet or vault. */
export const usdcAccount = (usdc, holder) => pda([holder.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), usdc.toBuffer()], ASSOCIATED_TOKEN);

/** Null for an account that is not a vault opened by the program. */
export function decodeVault(address, data, program) {
  if (data.length !== VAULT_SIZE) return null;
  // Anyone can create a blank account owned by the program. A real vault's
  // address comes from the owner and id it stores.
  const real = pda(["vault", data.subarray(0, 32), data.subarray(69, 77)], program);
  if (!real.equals(address)) return null;
  return {
    address: address.toBase58(),
    owner: new PublicKey(data.subarray(0, 32)).toBase58(),
    returnAt: Number(data.readBigInt64LE(32)),
    home: `0x${data.subarray(40, 60).toString("hex")}`,
    feeCap: data.readBigUInt64LE(60),
    chain: data[68],
  };
}

const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const account = (pubkey, isWritable, isSigner = false) => ({ pubkey, isSigner, isWritable });

export const vaultAddress = (program, owner, id) => pda(["vault", owner.toBuffer(), id], program);

/** Fixes a vault's terms for good. `id` is any 8 bytes the owner has not used. */
export const openInstruction = ({ program, payer, owner, vault, id, returnAt, home, feeCap, chain }) => new TransactionInstruction({
  programId: program,
  data: Buffer.concat([Buffer.from([0]), id, u64(returnAt), Buffer.from(home.slice(2), "hex"), u64(feeCap), Buffer.from([chain])]),
  keys: [account(payer, true, true), account(owner, false, true), account(vault, true), account(SystemProgram.programId, false)],
});

/** Moves an exact amount from the vault. The owner must sign. */
export const spendInstruction = ({ program, usdc, owner, vault, to, amount }) => new TransactionInstruction({
  programId: program,
  data: Buffer.concat([Buffer.from([1]), u64(amount)]),
  keys: [account(owner, false, true), account(vault, false), account(usdcAccount(usdc, vault), true), account(usdc, false), account(to, true), account(TOKEN_PROGRAM_ID, false)],
});

/** Makes the standard USDC account of a wallet or vault, unless it exists. */
export const makeUsdcAccount = ({ usdc, payer, holder }) => new TransactionInstruction({
  programId: ASSOCIATED_TOKEN,
  data: Buffer.from([1]),
  keys: [account(payer, true, true), account(usdcAccount(usdc, holder), true), account(holder, false), account(usdc, false), account(SystemProgram.programId, false), account(TOKEN_PROGRAM_ID, false)],
});

export function returnInstruction({ program, usdc, vault, caller, message, fee, approver }) {
  const v = new PublicKey(vault.address);
  const read = (pubkey) => ({ pubkey, isSigner: false, isWritable: false });
  const write = (pubkey) => ({ pubkey, isSigner: false, isWritable: true });
  const data = Buffer.alloc(9);
  data[0] = 2;
  data.writeBigUInt64LE(fee, 1);
  return new TransactionInstruction({ programId: program, data, keys: [
    approver ? { pubkey: approver, isSigner: true, isWritable: false } : read(SystemProgram.programId),
    read(v),
    { pubkey: caller, isSigner: true, isWritable: true },
    read(pda(["sender_authority"], CIRCLE)),
    write(usdcAccount(usdc, v)),
    read(pda(["denylist_account", v.toBuffer()], CIRCLE)),
    write(pda(["message_transmitter"], TRANSMITTER)),
    read(pda(["token_messenger"], CIRCLE)),
    read(pda(["remote_token_messenger", String(vault.chain)], CIRCLE)),
    read(pda(["token_minter"], CIRCLE)),
    write(pda(["local_token", usdc.toBuffer()], CIRCLE)),
    write(usdc),
    { pubkey: message, isSigner: true, isWritable: true },
    read(TRANSMITTER), read(CIRCLE), read(TOKEN_PROGRAM_ID), read(SystemProgram.programId),
    read(pda(["__event_authority"], CIRCLE)), read(CIRCLE),
  ] });
}

export function solanaSide({ net, payer, conn = new Connection(net.solanaRpc, "confirmed"), readGapMs = 300 }) {
  const program = new PublicKey(net.program), usdc = new PublicKey(net.usdc);
  return {
    me: payer?.publicKey.toBase58(),

    async now() {
      return Number((await conn.getAccountInfo(CLOCK)).data.readBigInt64LE(32));
    },

    async vaults() {
      const accounts = await conn.getProgramAccounts(program, { filters: [{ dataSize: VAULT_SIZE }] });
      const vaults = accounts.map(({ pubkey, account }) => decodeVault(pubkey, account.data, program)).filter(Boolean);
      const tokens = vaults.map((v) => usdcAccount(usdc, new PublicKey(v.address)));
      const balances = [];
      for (let i = 0; i < tokens.length; i += 100) balances.push(...(await conn.getMultipleAccountsInfo(tokens.slice(i, i + 100))));
      return vaults.map((v, i) => ({ ...v, balance: balances[i] ? balances[i].data.readBigUInt64LE(64) : 0n }));
    },

    // If this times out, nothing is assumed: the next round reads the balance
    // again, and a vault that did go home is empty.
    async returnHome(vault, fee) {
      const message = Keypair.generate();
      const tx = new Transaction().add(
        ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }),
        returnInstruction({ program, usdc, vault, caller: payer.publicKey, message: message.publicKey, fee }),
      );
      return sendAndConfirmTransaction(conn, tx, [payer, message]);
    },

    /**
     * Finalized transactions that used both the vault program and Circle's,
     * oldest first. If the node stops answering partway, this returns what it
     * has with `complete: false`, and the next call carries on from there.
     */
    async returnsSince(cursor) {
      const all = [];
      for (let before; ; ) {
        const page = await conn.getSignaturesForAddress(program, { until: cursor ?? undefined, before, limit: 1000 }, "finalized");
        all.push(...page);
        if (page.length < 1000) break;
        before = page.at(-1).signature;
      }
      const returns = [];
      let reached = cursor;
      for (const { signature, err, blockTime } of all.reverse()) {
        if (!err) {
          let tx;
          try {
            // Public nodes refuse bursts.
            await new Promise((done) => setTimeout(done, readGapMs));
            tx = await conn.getTransaction(signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
            if (!tx) throw new Error(`could not read ${signature}`);
          } catch (error) {
            // No progress at all is a failure. Otherwise keep what was read.
            if (reached === cursor) throw error;
            return { returns, cursor: reached, complete: false };
          }
          const { staticAccountKeys } = tx.transaction.message;
          const loaded = tx.meta.loadedAddresses;
          const keys = [...staticAccountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])];
          if (keys.some((k) => k.equals(CIRCLE))) {
            const accounts = keys.map((k) => k.toBase58());
            returns.push({ signature, time: blockTime ?? tx.blockTime, payer: accounts[0], accounts });
          }
        }
        reached = signature;
      }
      return { returns, cursor: reached, complete: true };
    },
  };
}
