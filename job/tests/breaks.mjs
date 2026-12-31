// Breaks the job on purpose, one line at a time, and checks that a test fails
// each time. Run with: node tests/breaks.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const JOB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BREAKS = [
  ["offer Circle the bare quote", "decide", "quote * 110n + 99n", "quote * 100n + 99n"],
  ["go over the saved cap", "decide", "if (wanted <= feeCap) return wanted;", "return wanted;"],
  ["waste a fee Circle will refuse", "decide", "  return 0n;\n}", "  return feeCap;\n}"],
  ["return before the date", "decide", "if (now < returnAt)", "if (now + 1 < returnAt)"],
  ["let the fee take the whole balance", "decide", "balance > fee)", "balance >= fee)"],
  ["ignore what the home chain says", "decide", 'if (received) return { act: "done" };', ""],
  ["trust Circle's word that it arrived", "decide", "if (received)", 'if (received || forwardState === "COMPLETE")'],
  ["deliver before Circle signs", "decide", 'if (status !== "complete")', "if (false)"],
  ["wait forever for a refused delivery", "decide", 'forwardState !== "FAILED" && age', "age"],
  ["never step in when Circle stalls", "decide", '&& age < PATIENCE_SECONDS) return { act: "wait"', ') return { act: "wait"'],
  ["pay to deliver dust", "decide", "if (amount < SMALLEST_RESCUE)", "if (false)"],
  ["retry with no limit on the wait", "decide", "Math.min(60 * 2 ** (failures - 1), 3600)", "60 * 2 ** (failures - 1)"],
  ["allow a fourth payment a day", "decide", "perVault: 3", "perVault: 4"],
  ["allow one more a day in total", "decide", "total: 100", "total: 101"],
  ["let small transfers use more of the total", "decide", "small: 50", "small: 51"],
  ["treat every transfer as large", "decide", "amount >= limits.large ? limits.total : limits.small", "limits.total"],
  ["treat every transfer as small", "decide", "amount >= limits.large ? limits.total : limits.small", "limits.small"],
  ["forget other vaults in the total for returns", "round", 'allPayments(state, "returns")', "[]"],
  ["forget other vaults in the total for deliveries", "round", 'allPayments(state, "deliveries")', "[]"],
  ["return in any order", "round", "of largestFirst", "of vaults"],
  ["forget what was already said", "round", " && !(paid.told > now)", ""],
  ["count a day as an hour", "decide", "DAY = 24 * 3600", "DAY = 3600"],
  ["no limit on returns", "round", "if (allowed > now) {\n        // Said once", "if (false) {\n        // Said once"],
  ["no limit on deliveries", "round", "if (allowed > now) {\n    entry.amount", "if (false) {\n    entry.amount"],
  ["do not count deliveries", "round", "  deliveries[m.nonce] = now;\n", ""],
  ["ignore lost replies to returns", "round", "returns[signature] ??= time;", "returns;"],
  ["count strangers' returns against a vault", "round", "payer !== solana.me || ", ""],
  ["never forget old payments", "round", "  forgetOldPayments(state, now);\n", ""],
  ["pay before reading today's payments", "round", "if (!state.caughtUp) break;", ""],
  ["let one stuck transfer use up the limit", "round", "m.nonce in deliveries ? now\n    : ", ""],
  ["let one failed transfer stop the rest of its transaction", "round", "failure ??= error;", "throw error;"],
  ["let one limited transfer delay the rest", "round", "next = Math.min(next,", "next = Math.max(next === Infinity ? 0 : next,"],
  ["call a failed transfer finished", "round", "  if (failure) throw failure;\n", ""],
  ["deliver oldest first", "round", "size(a) === size(b) ? 0 : size(b) - size(a)", "0"],
  ["repeat the limit message every minute", "round", "if (paid.told !== allowed) ", ""],
  ["forget unsigned transfers", "round", "if (!m.sender) {", "if (!m.sender) { return Infinity;"],
  ["forget vaults the node has not listed", "round", "if (!vault && age < PATIENCE_SECONDS) return now;", ""],
  ["pay for a stranger's own transfer", "round", "vault.home.toLowerCase() !== m.recipient.toLowerCase()", "false"],
  ["pay for a transfer to another chain", "round", "vault.chain !== m.chain ||", ""],
  ["compare home addresses by letter case", "round", "vault.home.toLowerCase() !==", "vault.home !=="],
  ["let one failure stop the round", "round", "    return false;\n  }\n}", "    throw error;\n  }\n}"],
  ["put web addresses in the log", "round", '.replace(/\\w+:\\/\\/\\S+/g, "[address]")', ""],
  ["retry at once after a failure", "round", "entry.retryAt = now + retryDelay(entry.failures);", ""],
  ["skip returns made by strangers", "round", "of found.returns) {", "of []) {"],
  ["never move the bookmark", "round", "state.cursor = found.cursor;", ""],
  ["accept forged vault records", "solana", "if (!real.equals(address)) return null;", ""],
  ["skip a transaction it could not read", "solana", "if (!tx) throw new Error(`could not read ${signature}`);", "if (!tx) { reached = signature; continue; }"],
  ["watch failed transactions", "solana", "if (!err) {", "{"],
  ["watch transactions Circle had no part in", "solana", "if (keys.some((k) => k.equals(CIRCLE))) {", "{"],
  ["read history newest first", "solana", "all.reverse()", "all"],
  ["throw away a partial read", "solana", "if (reached === cursor) throw error;", "throw error;"],
  ["call a partial read complete", "round", "if (found.complete) state", "state"],
  ["take a Circle outage for an answer", "circle", "if (!res.ok)", "if (false)"],
  ["accept a nonsense price", "circle", "if (!Number.isSafeInteger(high) || high <= 0)", "if (false)"],
];

const passes = (dir) => spawnSync("node", ["--test", ...fs.readdirSync(path.join(dir, "tests")).filter((f) => f.endsWith(".test.mjs")).map((f) => `tests/${f}`)],
  { cwd: dir, env: { ...process.env, KOALA_CASES: "100" }, timeout: 120_000 }).status === 0;
const copy = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "koala-job-"));
  for (const part of ["src", "tests", "package.json"]) fs.cpSync(path.join(JOB, part), path.join(dir, part), { recursive: true });
  fs.symlinkSync(path.join(JOB, "node_modules"), path.join(dir, "node_modules"));
  return dir;
};
let missed = 0;
const dir = copy();
if (!passes(dir)) throw new Error("the undamaged job fails its tests");
for (const [name, file, from, to] of BREAKS) {
  const target = path.join(dir, "src", `${file}.mjs`), source = fs.readFileSync(target, "utf8");
  if (source.split(from).length !== 2) { console.log(`BAD ENTRY  ${name}`); missed += 1; continue; }
  fs.writeFileSync(target, source.replace(from, () => to));
  const caught = !passes(dir);
  fs.writeFileSync(target, source);
  if (!caught) missed += 1;
  console.log(`${caught ? "caught    " : "NOT CAUGHT"} ${name}`);
}
fs.rmSync(dir, { recursive: true });
console.log(`${BREAKS.length - missed} of ${BREAKS.length} deliberate breaks caught; undamaged control passed`);
process.exitCode = missed ? 1 : 0;
