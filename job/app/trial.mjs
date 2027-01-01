// Cards for the demo: real ones in Vibed's sandbox, for visitors with no wallet.
// The demo's money is pretend, so nothing is paid for them, here or at Vibed.
//
// A visitor's browser makes up a secret and sends it each time. Only its
// fingerprint goes to Vibed, as the card's owner, so nothing is stored here.
import { createHash } from "node:crypto";
import { connection } from "./gift.mjs";
import { Refused } from "./service.mjs";

/** In a day: loads and other presses for one connection, and loads for everyone. `line` is how many requests
 * may be waiting for Vibed, about ten seconds' worth, before the demo steps aside for people with a vault. */
export const TRIALS = { loads: 12, presses: 100, all: 200, line: 15 };
const DAY = 24 * 3600_000;
const refuse = (why) => { throw new Refused(why); };

export function trials({ vibed, app, clock = Date.now, wait = (ms) => new Promise((done) => setTimeout(done, ms)) }) {
  // Kept in memory only: who asked, and the loads already counted.
  const loads = new Map(), presses = new Map();
  const notBusy = () => { if (vibed.waiting() > TRIALS.line) refuse("Vibed's sandbox is busy. Try again in a minute."); };
  const ownerOf = (token) => (/^[0-9a-f]{32}$/.test(token) ? `demo-${createHash("sha256").update(token).digest("hex").slice(0, 32)}` : refuse("Start the demo again."));
  const fresh = (all) => { for (const [key, { time }] of all) if (time <= clock() - DAY) all.delete(key); return [...all.values()]; };
  const press = (token, from) => {
    const owner = ownerOf(token), who = connection(from);
    notBusy();
    fresh(presses);
    const now = presses.get(who) ?? { time: clock(), count: 0 };
    if (now.count >= TRIALS.presses) refuse("That is all the demo allows from one connection in a day.");
    presses.set(who, { ...now, count: now.count + 1 });
    return owner;
  };

  return {
    /** The first order makes the card. Asking for the same order again never loads twice. */
    async load({ token, order, load, from }) {
      const owner = ownerOf(token), name = `${owner}-${order}`, who = connection(from);
      if (!Number.isInteger(order) || order < 1 || order > 50) refuse("Start the demo again.");
      if (![5, 10, 20].includes(load)) refuse("Choose 5, 10 or 20.");
      notBusy();
      if (!loads.has(name)) {
        const today = fresh(loads);
        if (today.length >= TRIALS.all || today.filter((l) => l.who === who).length >= TRIALS.loads) refuse("The demo has made all the test cards it can today.");
        loads.set(name, { who, time: clock() });
      }
      const card = order > 1 ? ((await vibed.cards(owner))[0] ?? refuse("This demo card is gone. Start over.")) : null;
      const payment = await vibed.askForPayment(name, { owner, load, card: card?.id });
      if (payment.livemode !== false) throw new Error("Vibed answered with a live payment, so nothing more was done");
      // If this is a second try, it may be paid already. Vibed says so below.
      let status = await vibed.pretendToPay(payment.id).then((paid) => paid.status, () => null);
      for (let i = 0; i < 8 && !["completed", "failed", "expired", "underpaid"].includes(status); i++) {
        if (i) await wait(700);
        status = (await vibed.payment(payment.id)).status;
      }
      if (status !== "completed") throw new Error(`Vibed says the demo's payment is ${status}`);
      return app.card(owner);
    },
    card: async ({ token }) => { const owner = ownerOf(token); notBusy(); return app.card(owner); },
    details: async ({ token, from }) => app.cardDetails(press(token, from)),
    freeze: async ({ token, on, from }) => app.freeze(press(token, from), on === true),
    purchase: async ({ token, from }) => app.testPurchase(press(token, from)),
  };
}
