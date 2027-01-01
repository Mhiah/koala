// The demo: a pretend world inside this browser tab, with its own clock. It
// follows the same rules as the real vault, with fees like the ones measured on
// the test networks. Only the virtual card is not pretend: Koala's server makes
// it in Vibed's sandbox. If that fails, the demo makes one up and says so.
import { Stop } from "./wallets.js";

const HOME_FEE = 60_000, DEPOSIT_FEE = 80_000, KEY = "koala-demo";
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const price = (load, first) => {
  const fee = Math.round(load * 3.8 + 10), issue = first ? 1005 : 0;
  return { load: load * 1e6, issue: issue * 1e4, fee: fee * 1e4, total: (load * 100 + fee + issue) * 1e4 };
};

/** Asks Koala's server. Anything but a clear answer is a `Stop`. */
export async function koala(path, body) {
  let res, reply;
  try {
    res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
    reply = await res.json();
  } catch { throw new Stop("Koala's server did not answer. Try again."); }
  if (!res.ok) throw new Stop(reply?.error ?? "Koala's server did not answer. Try again.");
  return reply;
}

export function demo({ store = sessionStorage, wait = pause, clock = Date.now, server = koala } = {}) {
  let saved = null;
  try { saved = JSON.parse(store.getItem(KEY)); } catch { /* start again */ }
  const w = saved ?? { ahead: 0, money: 212_400_000, vault: null, card: null };
  const now = () => Math.floor(clock() / 1000) + w.ahead;
  const keep = () => store.setItem(KEY, JSON.stringify(w));
  const move = (kind, amount, more) => w.vault.moves.unshift({ kind, amount, time: now(), ...more });
  const goHome = () => {
    const amount = w.vault.balance;
    if (amount <= HOME_FEE) return;
    w.vault.balance = 0;
    w.money += amount - HOME_FEE;
    move("home", amount, { trip: { arrived: true, amount: amount - HOME_FEE, time: now() + 180 } });
  };
  // A card with an ID is one of Vibed's. The secret is what makes it this visitor's.
  const ask = async (what, more) => server(`/api/trial/${what}`, { token: w.token, ...more });
  let askedAt = 0;
  const heard = (card) => { askedAt = clock(); w.card = card; };
  const change = async (what, more) => { heard(await ask(what, more)); keep(); };
  const needVault = () => { if (!w.vault?.balance) throw new Stop("There is nothing in your vault."); };

  return {
    demo: true, cards: true, signedIn: true, now,
    homes: { 6: { name: "Base" }, 3: { name: "Arbitrum" } },
    me: { evm: "0x71C4e09bA2f64D1c83b05E7746c2F80a51d39aF2", solana: "8vKq2nRdT5xYc1HsJ7mPzU3eLbG9wDfQ4aXkV6tNWm4T" },
    balance: async () => w.money,
    quote: async () => ({ depositFee: DEPOSIT_FEE, homeFee: HOME_FEE, homeFeeCap: 200_000 }),
    vault: async () => w.vault && structuredClone(w.vault),
    vaults: async () => [],
    pending: () => null,
    card: async () => {
      // Every change answers with the card, so this asks only now and then. If it fails, the last known one will do.
      if (w.card?.id && clock() - askedAt > 20_000) await ask("card").then((card) => { if (card) { heard(card); keep(); } }, () => {});
      return w.card && structuredClone(w.card);
    },
    price: async (load) => price(load, !w.card),

    async start({ chain, amount, returnAt }, step) {
      if (amount > w.money) throw new Stop("You do not have that much.");
      if (w.vault?.balance) throw new Stop("Your demo vault still holds money. Send it home first.");
      for (const i of [0, 1, 2]) { step(i); await wait(700); }
      w.money -= amount;
      w.vault = { address: "DemoVault", chain, home: this.me.evm, returnAt, balance: amount - DEPOSIT_FEE, feeCap: 200_000, homeFee: HOME_FEE, sent: amount, moves: [] };
      move("in", amount - DEPOSIT_FEE);
      step(3);
      keep();
    },
    async deposit(_, amount, step) {
      if (!w.vault) throw new Stop("There is no vault to add to.");
      if (amount > w.money) throw new Stop("You do not have that much.");
      for (const i of [1, 2]) { step(i); await wait(700); }
      w.money -= amount;
      w.vault.balance += amount - DEPOSIT_FEE;
      w.vault.sent += amount;
      move("in", amount - DEPOSIT_FEE);
      step(3);
      keep();
    },
    async load(load) {
      needVault();
      const cost = price(load, !w.card);
      if (cost.total > w.vault.balance) throw new Stop("Your vault does not hold enough for that.");
      let card = null;
      if (!w.card || w.card.id) {
        w.token ??= crypto.randomUUID().replaceAll("-", "");
        keep();
        // The same order number until it works, so trying again never loads twice.
        const order = (w.orders ?? 0) + 1;
        card = await ask("load", { order, load }).catch((error) => { if (w.card) throw error; return null; });
        if (card) w.orders = order;
      } else await wait(900);
      w.vault.balance -= cost.total;
      move("card", cost.total, { load });
      if (card) heard(card);
      else { w.card ??= { last4: "7101", expiry: "12/29", balance: 0, frozen: false, purchases: [] }; w.card.balance += cost.load; }
      keep();
    },
    details: async () => (w.card.id ? ask("details") : { number: "4000000000007101", cvv: "123", expiry: "12/29" }),
    async freeze(on) { if (w.card.id) return change("freeze", { on }); w.card.frozen = on; keep(); },
    async purchase() {
      // Vibed refuses a frozen card itself, and lists the refusal.
      if (w.card.id && (w.card.frozen || w.card.balance >= 2_500_000)) {
        await change("purchase");
        if (w.card.purchases[0]?.status === "declined") throw new Stop(w.card.frozen ? "The card is frozen, so the test shop refused it." : "Vibed refused this purchase.");
        return;
      }
      if (w.card.frozen) throw new Stop("The card is frozen, so the test shop refused it.");
      if (w.card.balance < 2_500_000) throw new Stop("There is not enough on the card.");
      w.card.balance -= 2_500_000;
      w.card.purchases.unshift({ what: "Test shop", amount: -2_500_000, status: "success", time: new Date(now() * 1000).toISOString() });
      keep();
    },
    async sendHome() { needVault(); await wait(900); goHome(); keep(); },
    /** Moves the demo's clock on. The vault does the rest by itself. */
    skip() { if (w.vault && w.vault.returnAt > now()) w.ahead += w.vault.returnAt - now(); if (w.vault) goHome(); keep(); },
    reset() { store.removeItem(KEY); },
  };
}
