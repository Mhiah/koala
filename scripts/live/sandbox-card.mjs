// Checks the app's card code against Vibed's real sandbox. No money moves.
//
//   KOALA_VIBED_KEY=path/to/test.key node scripts/live/sandbox-card.mjs
import fs from "node:fs";
import { vibedSandbox } from "../../job/app/sandbox.mjs";

const vibed = vibedSandbox({ key: fs.readFileSync(process.env.KOALA_VIBED_KEY, "utf8").trim() });
const run = `koala-check-${Date.now()}`, checks = [];
const check = (name, pass, detail) => { checks.push({ name, pass: !!pass, ...(detail && { detail }) }); console.log(pass ? "pass" : "FAIL", name, detail ?? ""); };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function load(retryKey, amount, card) {
  const asked = await vibed.askForPayment(retryKey, { owner: run, load: amount, card });
  if (asked.livemode !== false) throw new Error("this was not a test payment");
  const again = await vibed.askForPayment(retryKey, { owner: run, load: amount, card });
  check(`the same retry key gives the same payment (${retryKey.split("-").at(-1)})`, again.id === asked.id);
  const before = await vibed.payment(asked.id);
  await vibed.pretendToPay(asked.id);
  let after = await vibed.payment(asked.id);
  for (let i = 0; i < 15 && !["completed", "failed", "expired", "underpaid"].includes(after.status); i++) { await pause(2000); after = await vibed.payment(asked.id); }
  check(`the payment completes (${retryKey.split("-").at(-1)})`, before.status === "waiting" && after.status === "completed", `${before.status} to ${after.status}`);
}
try {
  await load(`${run}-first`, 20);
  let found = await vibed.cards(run);
  for (let i = 0; i < 15 && !found.length; i++) { await pause(2000); found = await vibed.cards(run); }
  check("one card is found by its owner", found.length === 1, `${found.length} found`);
  check("a stranger finds none", (await vibed.cards(`${run}-other`)).length === 0);
  const id = found[0].id;
  let card = await vibed.card(id);
  for (let i = 0; i < 40 && card.activation_pending; i++) { await pause(2000); card = await vibed.card(id); }
  check("the card holds 20.00", card.balance_usd === 20, String(card.balance_usd));
  const shown = await vibed.reveal(id).catch((error) => ({ error: error.message }));
  check("the card details can be shown", /^\d{12,19}$/.test(String(shown.number ?? "").replace(/\s/g, "")) && shown.cvv, shown.error ?? Object.keys(shown).join(","));
  await vibed.pretendPurchase(id, 2.5, "TEST SHOP");
  const bought = await vibed.purchases(id);
  check("a test purchase is listed", bought[0].type === "purchase" && bought[0].amount_usd === -2.5 && bought[0].status === "success", `${bought[0].amount_usd}`);
  check("the load is listed too, as a top-up", bought.some((p) => p.type === "topup" && p.amount_usd === 20));
  check("the purchase came off the balance", (await vibed.card(id)).balance_usd === 17.5, String((await vibed.card(id)).balance_usd));
  await vibed.freeze(id, true);
  const cold = await vibed.card(id);
  check("the card freezes", cold.frozen === true || cold.status === "frozen", cold.status);
  await vibed.freeze(id, false);
  const warm = await vibed.card(id);
  check("the card unfreezes", !(warm.frozen === true || warm.status === "frozen"), warm.status);
  await load(`${run}-topup`, 5, id);
  check("a top-up goes to the same card", (await vibed.cards(run)).length === 1 && (await vibed.card(id)).balance_usd === 22.5, String((await vibed.card(id)).balance_usd));
} catch (error) { check("finished", false, error.message); }
if (process.argv[2]) fs.writeFileSync(process.argv[2], `${JSON.stringify({ mode: "live, Vibed sandbox", date: new Date().toISOString(), checks }, null, 2)}\n`);
process.exitCode = checks.every((c) => c.pass) ? 0 : 1;
