// Breaks the job and the website on purpose, one line at a time, and checks that a test fails
// each time. Run with: node tests/breaks.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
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
  // The website's server.
  ["send a transaction that was changed", "app/service", "if (!tx.signature || bs58.encode(tx.signature) !== id || !tx.verifySignatures())", "if (false)"],
  ["send a card payment that was replaced", "app/service", "if (order.replaced)", "if (false)"],
  ["let a declined card payment block the next", "app/service", '["sent", "loading"].includes(o.status))) refuse', '["prepared", "sent", "loading"].includes(o.status))) refuse'],
  ["allow two card payments at once", "app/service", 'if (earlier.some((o) => ["sent", "loading"].includes(o.status)))', "if (false)"],
  ["load the card before the vault pays", "app/service", 'if (o.status === "loading") await self', 'if (["sent", "loading"].includes(o.status)) await self'],
  ["trust a failed payment", "app/service", 'if (seen?.err) o.status = "failed";\n          else if', "if"],
  ["take a live payment for a test one", "app/service", "if (payment.livemode !== false)", "if (false)"],
  ["call an unfinished payment done", "app/service", 'if (payment.status === "completed") o.status = "done";', 'o.status = "done"; if (false) {}'],
  ["list a load as a purchase", "app/service", '.filter((p) => p.type !== "topup")', ""],
  ["show a purchase as money in", "web/money", 'micros < 0 ? "−" : "+"', '"+"'],
  ["no daily limits", "app/service", "    allow(kind, who);\n", ""],
  ["open a vault for an empty wallet", "app/service", "if (Number(await homes.usdcOf(chain, home)) < amount)", "if (false)"],
  ["accept any home chain", "app/service", "Number.isInteger(chain) && Object.hasOwn(net.homes, chain)", "net.homes[chain]"],
  ["accept an old sign-in", "app/signin", "age < FRESH_MS", "true"],
  ["accept a signature made by another wallet", "app/signin", "if (!verify(", "if (false && !verify("],
  ["accept a forged session", "app/signin", "timingSafeEqual(given, right)", "true"],
  ["believe any visitor's own address", "app/http", "(behindProxy && req.headers", "(req.headers"],
  ["count every visitor as one behind a host", "app/http", '(behindProxy && req.headers["x-real-ip"]) || ', ""],
  ["call an unwell site well", "app/http", "!value.ok ? 503", "false ? 503"],
  ["call an unknown answer fine", "app/health", 'return "unknown"', 'return "ok"'],
  ["miss a stopped return job", "app/health", "clock() - t < ENOUGH.quietMs", "true"],
  ["quote a bad key in the log", "keys", "catch { throw new Error(`${name} is not a key this app can read`); }", "catch (e) { throw e; }"],
  ["make the payment account every time", "app/service", "if (await conn.getAccountInfo(till)) return false;", ""],
  ["answer requests from other sites", "app/http", "if (!req.headers.origin || URL.parse(req.headers.origin)?.host !== req.headers.host)", "if (false)"],
  ["say it is home before the home chain does", "app/history", "if (!m?.nonce || !(await homes.received(chain, m.nonce)))", "if (!m?.nonce)"],
  ["accept a live Vibed key", "app/sandbox", 'if (!/^vbd_test_/.test(key ?? ""))', "if (false)"],
  ["show a card that belongs to someone else", "app/sandbox", ".filter((c) => c.client_ref === owner)", ""],
  // The pages.
  ["round what someone typed", "web/money", '(?:\\.(\\d{1,6}))?$', '(?:\\.(\\d{1,6}))?'],
  ["say USDC added on Solana came from Base", "app/history", "bridged: circle", "bridged: true"],
  ["call an unknown fee balance empty", "app/service", ".catch(() => null)", ".catch(() => 0n)"],
  ["suggest too little for a card", "web/money", "Math.ceil((need", "Math.floor((need"],
  ["count money added on Solana as crossed", "web/money", "m.bridged === false ? m.amount : 0", "0"],
  ["disturb the page when nothing changed", "web/wallets", "if (next.address === account.address) return;", ""],
  ["disturb the page when the letters change case", "web/wallets", "if (next.toLowerCase() === known) return;", ""],
  ["let an old question hide a new one", "web/wallets", "if (mine === asked)", "if (true)"],
  ["wait for a wallet for ever", "web/live", "wait(PATIENCE)", "new Promise(() => {})"],
  ["blame Solana for a late approval", "web/live", "clock() - from > LATE", "false"],
  ["take an earlier arrival for the new one", "web/live", "arrivals(vault.moves) > left.before", "arrivals(vault.moves) > 0"],
  ["forget what was sent before", "web/live", "(earlier?.sent ?? earlier?.amount ?? 0) + amount", "amount"],
  ["lose the record when a deposit fails", "web/live", "put(key, earlier); throw", "put(key, null); throw"],
  ["open a vault that cannot be filled", "web/live", "if (me.gas === false)", "if (false)"],
  ["give test ETH twice to one wallet", "app/gift", "if (given[to]) refuse(", "if (false) refuse("],
  ["treat another spelling as another wallet", "app/gift", "const to = address.toLowerCase(),", "const to = address,"],
  ["check the limits only before waiting", "app/gift", "const mine = line.then(async () => {\n        allow(to, who);", "const mine = line.then(async () => {"],
  ["no limit for one connection", "app/gift", ">= GIFTS.connection)", ">= Infinity)"],
  ["no daily limit on gifts", "app/gift", ">= GIFTS.all)", ">= Infinity)"],
  ["give to a wallet that has ETH", "app/gift", "if (gas > 0n)", "if (false)"],
  ["give to a wallet with no USDC", "app/gift", "if (held < 1_000_000n)", "if (false)"],
  ["promise ETH the wallet does not have", "app/gift", "if (funds < GIFT + GAS * price)", "if (false)"],
  ["send a gift before saving it", "app/gift", "        save();\n        // No answer", "        // No answer"],
  ["trust the node's count alone", "app/gift", "Math.max(next, ...Object", "Math.max(next, ...[] ?? Object"],
  ["never send a lost gift again", "app/gift", "if (used <= gift.nonce)", "if (false)"],
  ["take a failed gift for a good one", "app/gift", "if (outcome === true)", "if (outcome !== null)"],
  ["count every address of an IPv6 home", "app/gift", "all.slice(0, 4)", "all"],
  ["leave the gift key readable", "app/gift", "mode: 0o600", "mode: 0o644"],
  ["call the site unwell when gifts run low", "app/health", '...parts, ...(gift &&', '...parts, ...(gift && (await gift()) < ENOUGH.gift && { ok: false }), ...(gift &&'],
  ["let a visitor name another connection", "app/http", "address: b.address, from: visitor(req)", "address: b.address, from: b.from"],
  ["let a demo visitor name another connection", "app/http", "token: String(b.token), from: visitor(req)", "token: String(b.token), from: b.from"],
  ["say test ETH came when it did not", "web/live", "if (me.gas) return;", "return;"],
  ["send from the wrong network", "web/wallets", "if (Number(await provider.request({ method: \"eth_chainId\" })) !== chainId) throw", "if (false) throw"],
  ["ask again after someone declined", "web/wallets", "if (error instanceof Stop) throw new Stop(`Koala needs", "if (false) throw new Stop(`Koala needs"],
  ["take silence for an approval", "web/wallets", "      return null;\n    },\n  };", "      return true;\n    },\n  };"],
  ["sign in for another site", "web/live", "Site: ${location.host}", "Site: koala"],
  ["keep a new account signed in", "web/live", "me.solana = a; signedIn = false; onChange();", "me.solana = a; onChange();"],
  ["stay signed in after the server says no", "web/live", "if (error.status === 401) signedIn = false;", ""],
  ["call a slow payment done", "web/live", 'throw new Stop("This is taking longer than usual and may', 'return; new Stop("This is taking longer than usual and may'],
  ["hide a card that was paid for and not loaded", "web/live", 'if (status === "stuck")', "if (false)"],
  ["lose a vault that was opened but not filled", "web/live", "      put(place(), order.vault);\n", ""],
  ["accept any deposit price", "app/service", "if (most > 500_000n)", "if (false)"],
  ["show a made-up vault", "app/service", ".map(({ pubkey, account }) => decodeVault(pubkey, account.data, program)).filter(Boolean)\n        .map(", ".map(({ pubkey, account }) => ({ ...decodeVault(new PublicKey(account.data.subarray(0, 32)), account.data, program), address: pubkey.toBase58(), returnAt: Number(account.data.readBigInt64LE(32)), chain: account.data[68] }))\n        .map("],
  ["call a lost answer a refusal", "app/service", "order.note = error.logs || /simulation failed/i.test(error.message ?? \"\") ?", "order.note = true ?"],
  ["crash on a broken sign-in", "app/signin", "      } catch {\n        return null;", "      } catch (e) {\n        throw e;"],
  ["call an unseen gift failed", "app/gift", 'if (error.name === "TransactionReceiptNotFoundError") return null;', 'if (error.name === "TransactionReceiptNotFoundError") return false;'],
  ["accept a nonsense deposit price", "circle", "if (!Number.isSafeInteger(forward) || forward <= 0 || !(fast.minimumFee >= 0))", "if (false)"],
  ["price the wrong direction", "circle", "fees/${chain}/${SOLANA}", "fees/${SOLANA}/${chain}"],
  ["give a vault its neighbour's balance", "solana", "tokens.slice(i, i + 100)", "tokens.slice(i, i + 99)"],
  ["read only the first hundred vaults", "solana", "i < tokens.length; i += 100", "i < 100; i += 100"],
  ["watch a transaction Circle never saw for ever", "round", "if (!messages && age > GIVE_UP_SECONDS)", "if (false)"],
  ["give up on a transfer in a day", "round", "7 * 24 * 3600", "24 * 3600"],
  ["blame a service for a hidden origin", "app/http", "URL.parse(req.headers.origin)?.host", "new URL(req.headers.origin).host"],
  ["fail on an address that cannot be read", "app/http", 'URL.parse(req.url, "http://koala") ?? {}', 'new URL(req.url, "http://koala")'],
  ["leave an unread request on the connection", "app/http", "!req.complete &&", "false &&"],
  ["let a browser come back without encryption", "app/http", "if (secure) res", "if (false) res"],
  ["accept any signature", "app/updates", "if (!given || !timingSafeEqual(right, given)) return false;", ""],
  ["believe an update about a real card", "app/updates", "livemode !== false ||", ""],
  ["use an update twice", "app/updates", "|| seen.has(id)", ""],
  ["forget an update whose work failed", "app/updates", 'if (typeof payment?.id === "string") await', 'seen.add(id); if (typeof payment?.id === "string") await'],
  ["finish every open order on one message", "app/service", "o.payment === payment && o.status", "o.status"],
  ["tell Vibed the visitor's secret", "app/trial", '`demo-${createHash("sha256").update(token).digest("hex").slice(0, 32)}`', "`demo-${token}`"],
  ["let requests to Vibed overlap", "app/sandbox", "line.then(() => send(...request))", "send(...request)"],
  ["let one lost request stop all the others", "app/sandbox", "line = mine.catch(() => {});", "line = mine;"],
  ["let the demo hold up people with a vault", "app/trial", "if (vibed.waiting() > TRIALS.line)", "if (false)"],
  ["ask Vibed about the demo card all the time", "web/demo", "&& clock() - askedAt > 20_000", ""],
  ["load twice when asked twice", "app/trial", "askForPayment(name,", "askForPayment(crypto.randomUUID(),"],
  ["let one connection take every demo card", "app/trial", "|| today.filter((l) => l.who === who).length >= TRIALS.loads", ""],
  ["let everyone together take too many", "app/trial", "today.length >= TRIALS.all ||", ""],
  ["count a retry as a new card", "app/trial", "if (!loads.has(name))", "if (true)"],
  ["let one connection press for ever", "app/trial", "if (now.count >= TRIALS.presses)", "if (false)"],
  ["show a demo card that was not loaded", "app/trial", 'if (status !== "completed") throw', "if (false) throw"],
  ["go on with a live payment in the demo", "app/trial", "if (payment.livemode !== false)", "if (false)"],
  ["pass off a made-up card as Vibed's", "web/demo", 'w.card ??= { last4: "7101"', 'w.card ??= { id: "pp_test_1", last4: "7101"'],
  ["take the money though the load failed", "web/demo", "if (w.card) throw error; return null;", "return null;"],
  ["load a demo card twice", "web/demo", "(w.orders ?? 0) + 1", "(w.orders = (w.orders ?? 0) + 1)"],
  ["hide that the card was refused", "web/demo", 'w.card.purchases[0]?.status === "declined"', "false"],
  ["call it home while it is on the way", "web/money", "!m.trip?.arrived)) return", "false)) return"],
];

// Each worker has its own copy, laid out as in the repo, so breaks never meet.
const copy = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "koala-job-"));
  for (const part of ["src", "app", "tests", "package.json"]) fs.cpSync(path.join(JOB, part), path.join(root, "job", part), { recursive: true });
  fs.cpSync(path.join(JOB, "../web"), path.join(root, "web"), { recursive: true });
  fs.symlinkSync(path.join(JOB, "node_modules"), path.join(root, "job/node_modules"));
  return root;
};
const TESTS = fs.readdirSync(path.join(JOB, "tests")).filter((f) => f.endsWith(".test.mjs")).map((f) => `tests/${f}`);
// A break has to be caught by the tests of its own part: the website or the job.
const SITE = ["tests/app.test.mjs", "tests/gift.test.mjs", "tests/trial.test.mjs", "tests/wallets.test.mjs", "tests/web.test.mjs"];
const testsOf = (file) => TESTS.filter((t) => SITE.includes(t) === file.includes("/"));
const passes = (root, tests = TESTS) => new Promise((done) => {
  spawn("node", ["--test", ...tests], { cwd: path.join(root, "job"), env: { ...process.env, KOALA_CASES: "100" }, timeout: 120_000, stdio: "ignore" }).on("exit", (code) => done(code === 0));
});
const place = (root, file) => path.join(root, file.startsWith("web/") ? `${file}.js` : `job/${file.includes("/") ? file : `src/${file}`}.mjs`);

let missed = 0;
const left = [...BREAKS], control = copy();
if (!(await passes(control))) throw new Error("the undamaged copy fails its tests");
fs.rmSync(control, { recursive: true });
await Promise.all(Array.from({ length: Math.min(4, os.availableParallelism()) }, async () => {
  const root = copy();
  for (let entry; (entry = left.shift()); ) {
    const [name, file, from, to] = entry, target = place(root, file), source = fs.readFileSync(target, "utf8");
    if (source.split(from).length !== 2) { console.log(`BAD ENTRY  ${name}`); missed += 1; continue; }
    fs.writeFileSync(target, source.replace(from, () => to));
    const caught = !(await passes(root, testsOf(file)));
    fs.writeFileSync(target, source);
    if (!caught) missed += 1;
    console.log(`${caught ? "caught    " : "NOT CAUGHT"} ${name}`);
  }
  fs.rmSync(root, { recursive: true });
}));
console.log(`${BREAKS.length - missed} of ${BREAKS.length} deliberate breaks caught; undamaged control passed`);
process.exitCode = missed ? 1 : 0;
