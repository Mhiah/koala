// Goes through the whole demo in Chrome, Firefox and Safari's engine, on a phone,
// a tablet and a desktop, and checks every screen for accessibility problems:
//
//   PLAYWRIGHT=path/to/node_modules/ node tests/journey/demo.mjs [chromium firefox webkit]
//
// Playwright and axe-core are not dependencies of Koala, so their place is given
// here. The demo needs no wallet, network or Solana, so neither does this. Its
// virtual card comes from a stand-in for Vibed, and once from no one at all.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Keypair } from "@solana/web3.js";
import { website } from "../../app/http.mjs";
import { vibedSandbox } from "../../app/sandbox.mjs";
import { service } from "../../app/service.mjs";
import { trials } from "../../app/trial.mjs";
import { devnet as net } from "../../src/networks.mjs";
import { pretendVibed } from "../pretend-vibed.mjs";

const need = createRequire(process.env.PLAYWRIGHT ?? import.meta.url), playwright = need("playwright"), { source } = need("axe-core");
const vibed = vibedSandbox({ key: "vbd_test_x", url: "http://vibed.test", fetch: pretendVibed().fetch });
const app = service({ net, conn: {}, sponsor: Keypair.generate(), circle: {}, homes: {}, vibed, state: {}, save: () => {} });
// Every trip here comes from one connection, so each one asks as a new visitor.
let visitors = 0;
const real = trials({ vibed, app }), trial = { ...real, load: (b) => real.load({ ...b, from: `visitor ${visitors++}` }) };
const server = website({ app, trial, about: {}, vaultView: null, signin: null, root: fileURLToPath(new URL("../../../web", import.meta.url)) });
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const SITE = `http://127.0.0.1:${server.address().port}/`;
const SIZES = { phone: [390, 800], tablet: [820, 1180], desktop: [1280, 860] };
// Everything in WCAG 2.2 at levels A and AA that a program can judge.
const RULES = { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] };

let bad = 0;
const check = (name, ok, more = "") => { if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : more); };

async function look(p, where) {
  await p.waitForTimeout(150);
  const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(`${where}: nothing runs off the side`, over <= 0, `${over}px`);
  await p.evaluate(source);
  const found = (await p.evaluate((rules) => window.axe.run(document, rules), RULES)).violations;
  check(`${where}: accessible`, !found.length, "\n" + found.map((v) => `       ${v.id} (${v.impact}): ${v.help}\n${v.nodes.slice(0, 4).map((n) => `         ${n.target} ${n.any[0]?.message ?? ""}`).join("\n")}`).join("\n"));
}

/** `use` presses a button or link by its name: with a pointer, or with the Tab and Enter keys alone. */
async function trip(p, where, use, { screens = true, made = true } = {}) {
  const sees = (t) => p.getByText(t).first().waitFor(), seen = (name) => screens && look(p, `${where}, ${name}`);
  await p.goto(`${SITE}?demo`); await sees("Start with USDC"); await seen("start");
  await use("Start with USDC"); await sees("Before you send"); await seen("open");
  await use(/^Send 50\.00 USDC/); await sees("Arrived from Base"); await seen("vault");
  await use("Load virtual card"); await sees(/Approve 30\.91 USDC/); await seen("load a card");
  await use(/^Approve 30\.91 USDC/); await sees("Loaded from your vault"); await sees(made ? /Made by Vibed as pp_test_/ : /so this card is pretend/); await use("Buy something at the test shop"); await sees("−2.50"); await seen("card");
  await use("Show details"); await sees("4000 0000 0000 7101"); await seen("card details");
  await use("Vault"); await use(/^Skip to/); await sees(/18\.95 USDC is home/); await seen("home");
}

for (const name of process.argv.length > 2 ? process.argv.slice(2) : ["chromium", "firefox", "webkit"]) {
  const browser = await playwright[name].launch(name === "chromium" ? { executablePath: process.env.CHROME } : {});
  const open = async (size) => {
    const p = await (await browser.newContext({ viewport: { width: size[0], height: size[1] } })).newPage(), errors = [];
    p.setDefaultTimeout(15_000); p.on("pageerror", (e) => errors.push(String(e))); p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    return [p, errors];
  };
  const attempt = async (where, size, work, expected = null) => {
    const [p, errors] = await open(size);
    try { await work(p); } catch (e) { check(`${where}: finishes`, false, `${String(e).split("\n")[0]}\n${(await p.locator("body").innerText()).slice(0, 500)}`); }
    const odd = errors.filter((e) => !expected?.test(e));
    check(`${where}: no errors in the console`, !odd.length, odd[0]);
    await p.close();
  };
  for (const [size, px] of Object.entries(SIZES))
    await attempt(`${name} ${size}`, px, (p) => trip(p, `${name} ${size}`, (what) => p.getByRole("button", { name: what }).or(p.getByRole("link", { name: what })).first().click()));
  // The narrowest screen the guidelines ask for, which is also a desktop zoomed to 400%.
  await attempt(`${name} zoomed in`, [320, 640], (p) => trip(p, `${name} zoomed in`, (what) => p.getByRole("button", { name: what }).or(p.getByRole("link", { name: what })).first().click()));
  // Koala's server or Vibed can be down. The lost request itself is the one error a browser should report.
  await attempt(`${name} without Vibed`, SIZES.desktop, async (p) => {
    await p.route("**/api/trial/**", (route) => route.fulfill({ status: 503, json: { error: "down" } }));
    await trip(p, `${name} without Vibed`, (what) => p.getByRole("button", { name: what }).or(p.getByRole("link", { name: what })).first().click(), { made: false });
  }, /503/);
  // Safari leaves links out of the Tab order unless its user asks for them, so the keys are tried in Chrome.
  if (name === "chromium") await attempt("keyboard only", SIZES.desktop, async (p) => {
    let unseen = null;
    await trip(p, "keyboard only", async (what) => {
      const target = p.getByRole("button", { name: what }).or(p.getByRole("link", { name: what })).first();
      await target.waitFor();
      for (let i = 0; i < 60; i++) {
        await p.keyboard.press("Tab");
        if (await p.evaluate(() => document.activeElement !== document.body && getComputedStyle(document.activeElement).outlineStyle === "none")) unseen ??= await p.evaluate(() => document.activeElement.outerHTML.slice(0, 120));
        if (await target.evaluate((el) => el === document.activeElement)) return p.keyboard.press("Enter");
      }
      throw new Error(`the Tab key never reaches ${what}`);
    }, { screens: false });
    check("keyboard only: the whole trip, home included", true);
    check("keyboard only: what has focus is always marked", !unseen, unseen);
  });
  await browser.close();
}
server.close(); server.closeAllConnections();
console.log(bad ? `${bad} failed` : "all passed");
process.exit(bad ? 1 : 0);
