// Walks through the local site from run.mjs in a real browser and checks each step:
//
//   node tests/journey/run.mjs                      in one terminal, freshly started
//   PLAYWRIGHT=path/to/node_modules/ node tests/journey/check.mjs
//
// Playwright and axe-core are not dependencies of Koala, so their place is given here. CHROME can
// name the browser to use, and PICS a folder for a picture of every screen.
// It ends by saying how much of the page's own code the walk ran.
import { createRequire } from "node:module";
import fs from "node:fs";

const need = createRequire(process.env.PLAYWRIGHT ?? import.meta.url), { chromium } = need("playwright"), { source } = need("axe-core");
const OUT = process.env.PICS, URL_ = "http://localhost:8790/";
if (OUT) fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
page.setDefaultTimeout(25_000);
// The browser forgets what ran when a page is loaded again, so this is called before that.
const visits = [], watch = (p) => p.coverage.startJSCoverage(), collect = async (p) => { visits.push(...(await p.coverage.stopJSCoverage())); await watch(p); };
await watch(page);
const errors = []; page.on("console", (m) => m.type() === "error" && errors.push(m.text())); page.on("pageerror", (e) => errors.push(String(e)));
let bad = 0;
const check = (name, ok, more = "") => { if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", name, more); };
const text = () => page.locator("#app").innerText();
const see = (t) => page.getByText(t).first().waitFor();
const set = (c) => page.evaluate((x) => window.testWallet.set(x), c);
const press = (name, o = {}) => page.getByRole("button", { name, ...o }).first().click();
const pic = async (name, phone) => {
  await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); }); await page.waitForTimeout(150);
  if (OUT) await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 800 }); await page.waitForTimeout(150);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(`${name} fits a phone`, over <= 0, over);
  await page.evaluate(source);
  const faults = (await page.evaluate(() => window.axe.run(document))).violations.map((v) => `${v.id}: ${v.nodes[0].target}`);
  check(`${name} is accessible`, !faults.length, faults.join(", "));
  if (OUT) await page.screenshot({ path: `${OUT}/${name}-phone.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 860 }); await page.waitForTimeout(100);
};
const step = async (name, work) => { try { await work(); } catch (e) { check(name, false, String(e).split("\n")[0]); if (OUT) await page.screenshot({ path: `${OUT}/fail-${bad}.png`, fullPage: true }); console.log((await text()).slice(0, 900)); await browser.close(); process.exit(1); } };

await step("start", async () => {
  await page.goto(URL_); await see("Get test money"); await pic("1-start");
  await page.goto(`${URL_}#/open`); await see("Want a virtual card?");
  check("the card's cost shows with no wallet", /costs 10\.05 USDC once.*send at least 15\.50/s.test(await text()));
});
await step("connect", async () => {
  await set({ gas: false });
  await press("Connect your wallets");
  await page.getByRole("dialog").waitFor();
  await press("Test wallet for Base"); await see("Connected: 0x"); await press("Test wallet for Solana");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await see("Your wallet has no test ETH.");
  await page.fill("#amount", "12"); await page.waitForTimeout(1200);
  await press("Send 12.00 USDC");
  await page.getByRole("alert").waitFor();
  check("no test ETH stops it before a vault opens", /no test ETH to pay Base/.test(await page.getByRole("alert").innerText()));
  await pic("2-open-no-eth");
  // Koala gives on Base only, so Arbitrum points to the steps.
  await press("Arbitrum"); await page.getByRole("link", { name: "Get test money" }).click(); await see("Two wallets"); await page.waitForTimeout(500);
  check("the link lands on the steps", await page.evaluate(() => { const r = document.getElementById("money").getBoundingClientRect(); return r.top < innerHeight - 100 && r.bottom > 0; }));
  await page.goto(`${URL_}#/open`); await press("Base"); await see("Get test ETH from Koala");
  await set({ purse: false }); await press("Get test ETH from Koala"); await see(/Koala has no test ETH left/);
  check("that refusal is the only thing the console heard", errors.length === 1 && /400/.test(errors[0]), errors.join(" | ")); errors.length = 0;
  check("the button stays when Koala has none to give", await page.getByRole("button", { name: "Get test ETH from Koala" }).count() === 1);
  await set({ purse: true }); await press("Get test ETH from Koala"); await see("Sending test ETH…"); await pic("2-open-giving");
  await see("Koala sent you test ETH. You can send now.");
  check("the note goes once there is ETH", !/no test ETH/.test(await text()));
  await pic("2-open-given");
  await pic("2-open");
  await press("Send 15.50 instead"); await page.waitForTimeout(100);
  check("the suggestion fills the amount", await page.inputValue("#amount") === "15.50");
  await page.waitForTimeout(800); check("and says it is enough", /15\.50 is enough for one/.test(await text()));
  await page.fill("#amount", "12"); await page.waitForTimeout(900);
});
await step("open and gift", async () => {
  await press("Send 12.00 USDC"); await see("Arrived from Base");
  await set({ gift: 1 }); await see("Added on Solana");
  check("a Solana top-up is not called an arrival from Base", (await text()).match(/Arrived from Base/g).length === 1);
  await pic("3-vault");
});
await step("card short", async () => {
  await page.getByRole("link", { name: "Load virtual card" }).click(); await press("Show my card"); await see(/USDC short of this/);
  await page.waitForTimeout(500);
  check("the starting amount drops to what comes closest", /Leaves your vault\s+15\.34/.test(await text()));
  await pic("4-card-short");
  await page.getByRole("button", { name: /^Add [\d.]+ USDC$/ }).click();
  await see("It joins this vault"); check("the amount is filled in", Number(await page.inputValue("#amount")) >= 2.5, await page.inputValue("#amount"));
  await page.waitForTimeout(800); await pic("5-vault-add");
  await press("Send USDC"); await page.waitForFunction(() => (document.body.innerText.match(/Arrived from Base/g) ?? []).length === 2, null, { timeout: 40_000 });
});
await step("wallet waiting", async () => {
  await page.goto(`${URL_}#/card`); await page.getByRole("button", { name: "Approve 15.34 USDC" }).waitFor();
  await set({ silent: true }); await press("Approve 15.34 USDC"); await see(/^Approve in Test wallet for Solana$/);
  await page.waitForTimeout(300); await pic("6-waiting");
  check("every button is off while it works", await page.locator("main [data-do]:not([data-do=load]):enabled").count() === 0);
  await set({ silent: false }); await see("Loaded from your vault");
  check("the notice goes once answered", !(await page.locator(".ask").count()));
});
await step("test shop", async () => {
  const buy = page.getByRole("button", { name: "Buy something at the test shop, 2.50" });
  await buy.waitFor(); await page.waitForFunction(() => !document.querySelector("[data-do=purchase]")?.disabled);
  // What lost the press: the wallet says "change" with the same account, then the button is pressed.
  const me = await page.evaluate(async () => (await (await fetch("/test/address", { method: "POST" })).json()).result);
  await page.evaluate((a) => window.testWallet.fire("change", { accounts: [{ address: a }] }), me);
  check("the card stays on screen", await buy.count() === 1);
  // And a redraw between press and release.
  const box = await buy.boundingBox();
  await page.mouse.move(box.x + 40, box.y + 20); await page.mouse.down();
  await page.evaluate(() => { window.dispatchEvent(new HashChangeEvent("hashchange")); }); await page.waitForTimeout(900);
  await page.mouse.up(); await page.getByText("TEST SHOP", { exact: true }).waitFor(); await page.waitForTimeout(1500);
  check("one press, one purchase", (await text()).match(/TEST SHOP/g).length === 1);
  await pic("7-card");
});
await step("wallet that never answers", async () => {
  await page.clock.install(); await page.goto(`${URL_}#/vault`);
  await set({ held: 2_519_000 }); await see("In your vault"); await page.waitForTimeout(7000);
  await press("Add USDC"); await see("It joins this vault");
  check("adding starts from what the wallet holds", await page.inputValue("#amount") === "2.51", await page.inputValue("#amount"));
  await press("Not now"); await set({ held: 212_400_000, silent: true });
  await press("Send it home now"); await see(/^Approve in Test wallet for Solana$/);
  await page.clock.fastForward(91_000); await see(/did not answer in time/); await page.waitForTimeout(300);
  check("an expired request is no longer asked for", await page.locator(".ask").count() === 0);
  await set({ silent: false }); await page.waitForTimeout(1500);
  check("a late answer is not used", /did not answer in time/.test(await text()) && !/USDC is home/.test(await text()));
});
await step("home", async () => {
  await page.goto(`${URL_}#/vault`); await press("Send it home now"); await see(/USDC is home/); await page.waitForTimeout(500);
  const t = await text(), n = (label) => Number(new RegExp(`${label}\\s+[−+]?([\\d.]+)`).exec(t)?.[1]);
  const sum = n("You sent") - n("Circle's fee to Solana") + n("Added on Solana") - n("Put on your virtual card") - n("Vibed's card fees") - n("Circle's fee home");
  check("the final sum adds up", Math.abs(sum - n("Back on Base")) < 0.03, `${sum.toFixed(2)} and ${n("Back on Base")}`);
  await pic("8-home");
});
await step("no wallet", async () => {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
  await p.route("**/wallets-in-page.js", (r) => r.fulfill({ body: "", contentType: "text/javascript" }));
  await p.goto(`${URL_}#/open`); await p.getByRole("button", { name: "Connect wallet", exact: true }).click(); await p.getByRole("dialog").waitFor(); await p.waitForTimeout(300);
  if (OUT) await p.screenshot({ path: `${OUT}/9-no-wallet.png` });
  const d = await p.getByRole("dialog").innerText(); check("Rabby for Base, Phantom for Solana", /Rabby works for Base/.test(d) && /Phantom works for Solana/.test(d));
});
await step("demo", async () => {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage(), body = () => p.locator("#app").innerText(), asked = [];
  p.setDefaultTimeout(15_000); p.on("pageerror", (e) => errors.push(String(e))); p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  p.on("request", (r) => r.url().includes("/api/") && asked.push(r.url()));
  const tap = (name) => p.getByRole("button", { name }).first().click(), sees = (t) => p.getByText(t).first().waitFor();
  await watch(p);
  await p.goto(`${URL_}?demo`); await p.getByRole("link", { name: "Start with USDC" }).click(); await sees("Before you send");
  await tap("Pick a date"); await p.fill("#custom", "2099-01-01T10:00"); await tap("2 weeks");
  await tap("Send 50.00 USDC"); await sees("In your vault"); await sees("Arrived from Base");
  check("the demo takes Circle's fee on the way in", /49\s*\.92/.test(await body()));
  await p.getByRole("link", { name: "Load virtual card" }).click(); await tap("Approve 30.91 USDC"); await sees("Loaded from your vault"); await sees(/Made by Vibed as /);
  await tap("Buy something at the test shop"); await sees("−2.50");
  await tap("Show details"); await sees("4000 0000 0000 7101"); await tap("Hide details"); await sees(/•••• 7101/);
  await tap("Freeze"); await sees("Unfreeze"); await tap("Buy something at the test shop"); await sees(/card is frozen, so the test shop refused/);
  await tap("Unfreeze"); await sees("Freeze"); await collect(p); await p.reload(); await sees("−2.50");
  check("the demo's card keeps what was left after a reload", /On the card\s+17\s*\.50/.test(await body()), (/On the card\s+\S+\s*\S*/.exec(await body()) ?? [""])[0].replace(/\s+/g, " "));
  await p.goto(`${URL_}?demo#/vault`); await tap(/^Skip to/); await sees(/USDC is home/);
  check("the demo ends with what is left, sent home by itself", /18\.95 USDC is home/.test(await body()) && /You didn't have to do anything/.test(await body()));
  const proofs = await p.getByRole("link", { name: "Open", exact: true }).evaluateAll((all) => all.map((a) => a.href));
  check("it links to a real trip", proofs.length === 2 && /explorer\.solana\.com\/tx\//.test(proofs[0]) && /sepolia\.basescan\.org\/tx\//.test(proofs[1]));
  check("the demo asks the server for its virtual card only", asked.length > 0 && asked.every((u) => new URL(u).pathname.startsWith("/api/trial/")), asked.find((u) => !u.includes("/api/trial/")));
  await collect(p); await tap("Start over"); await p.goto(`${URL_}?demo#/vault`); await sees("You don't have a vault yet.");
  await collect(p);
});
check("no errors in the console", !errors.length, errors.slice(0, 3).join(" | "));
// A line counts as run if any visit ran some of it, as in Node's own report.
await collect(page);
const ran = new Map();
for (const { url, source, functions } of visits) {
  const file = new URL(url).pathname.slice(1);
  if (!source || !file.endsWith(".js") || file.includes("in-page")) continue;
  const hit = new Uint8Array(source.length);
  // Inner ranges come after the ones around them, so the last word is the finest.
  for (const { startOffset, endOffset, count } of functions.flatMap((f) => f.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)) hit.fill(count ? 1 : 0, startOffset, endOffset);
  const lines = ran.get(file) ?? ran.set(file, source.split("\n").map((line) => ({ code: /\S/.test(line) && !/^\s*(\/\/|\/?\*)/.test(line), run: false }))).get(file);
  let at = 0;
  source.split("\n").forEach((line, i) => { if (hit.subarray(at + line.search(/\S|$/), at + line.trimEnd().length).includes(1)) lines[i].run = true; at += line.length + 1; });
}
for (const [file, lines] of [...ran].sort()) {
  const code = lines.filter((l) => l.code), missed = lines.flatMap((l, i) => (l.code && !l.run ? [i + 1] : []));
  console.log(`lines run  ${file.padEnd(12)} ${((100 * (code.length - missed.length)) / code.length).toFixed(1)}%  not: ${missed.join(" ") || "none"}`);
}
console.log(bad ? `${bad} FAILED` : "all passed");
await browser.close(); process.exit(bad ? 1 : 0);
