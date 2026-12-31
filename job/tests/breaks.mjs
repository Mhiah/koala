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
  ["forget unsigned transfers", "round", "if (!m.sender) {", "if (!m.sender) { continue;"],
  ["forget vaults the node has not listed", "round", "if (!vault && age < PATIENCE_SECONDS) {", "if (false) {"],
  ["pay for a stranger's own transfer", "round", "vault.home.toLowerCase() !== m.recipient.toLowerCase()", "false"],
  ["pay for a transfer to another chain", "round", "vault.chain !== m.chain ||", ""],
  ["compare home addresses by letter case", "round", "vault.home.toLowerCase() !==", "vault.home !=="],
  ["let one failure stop the round", "round", "    return false;\n  }\n}", "    throw error;\n  }\n}"],
  ["put web addresses in the log", "round", '.replace(/\\w+:\\/\\/\\S+/g, "[address]")', ""],
  ["retry at once after a failure", "round", "entry.retryAt = now + retryDelay(entry.failures);", ""],
  ["skip returns made by strangers", "round", "for (const { signature, time } of found.returns)", "for (const { signature, time } of [])"],
  ["never move the bookmark", "round", "state.cursor = found.cursor;", ""],
  ["accept forged vault records", "solana", "if (!real.equals(address)) return null;", ""],
  ["skip a transaction it could not read", "solana", "if (!tx) throw new Error(`could not read ${signature}`);", "if (!tx) continue;"],
  ["watch failed transactions", "solana", "if (err) continue;", ""],
  ["watch transactions Circle had no part in", "solana", "if (keys.some((k) => k.equals(CIRCLE)))", ""],
  ["read history newest first", "solana", "all.reverse()", "all"],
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
