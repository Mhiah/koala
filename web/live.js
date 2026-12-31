// The real thing, on the test networks. The server prepares transactions and
// the person's own wallets approve them. Keys never leave the wallets.
import { connectEvm, connectSolana, Stop } from "./wallets.js";

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const api = async (path, body) => {
  let res;
  try {
    res = await fetch(path, body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new Stop("Koala's server did not answer. Check your connection, then try again.");
  }
  const reply = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Stop(reply.error ?? "Something went wrong. Try again."), { status: res.status });
  return reply;
};
const query = (path, values) => api(`${path}?${new URLSearchParams(values)}`);

export async function live({ store = localStorage, onChange }) {
  const about = await api("/api/about");
  const me = { evm: null, solana: null };
  let evm, solana, signedIn = false;
  const recall = (key) => { try { return JSON.parse(store.getItem(key)); } catch { return null; } };
  const put = (key, value) => (value == null ? store.removeItem(key) : store.setItem(key, JSON.stringify(value)));
  const place = () => `koala-vault-${me.solana}`;

  /** Signs with the owner's wallet, sends, and waits for the chain's answer. */
  const approve = async (order) => {
    const tx = await solana.sign(order.tx);
    await api("/api/submit", { id: order.id, tx });
    for (let i = 0; i < 90; i++) {
      const { status, note } = await query("/api/order", { id: order.id }).catch(() => ({}));
      if (status === "done") return;
      if (status === "failed" || status === "expired") throw new Stop(`${note ?? "Solana did not accept it"}. No money moved. Try again.`);
      if (status === "stuck") throw new Stop(`The vault paid, but the card was not loaded. ${note ?? ""} Keep this reference: ${order.id}`);
      await pause(2000);
    }
    throw new Stop("This is taking longer than usual and may still go through. Do not repeat it. Check your vault in a few minutes.");
  };

  const self = {
    demo: false, cards: about.cards, homes: about.homes, me, now: () => Math.floor(Date.now() / 1000),
    get signedIn() { return signedIn; },
    async connect(kind, id) {
      if (kind === "evm") { evm = await connectEvm(id, (a) => { me.evm = a; onChange(); }); me.evm = evm.address; }
      else { solana = await connectSolana(id, (a) => { me.solana = a; signedIn = false; onChange(); }); me.solana = solana.address; signedIn = false; }
    },
    balance: async (chain) => (me.evm ? (await query("/api/balance", { chain, address: me.evm })).usdc : null),
    quote: (chain, amount) => query("/api/quote", { chain, amount }),
    vaults: async () => (me.solana ? query("/api/vaults", { owner: me.solana }) : []),
    choose: (address) => put(place(), address),
    async vault() {
      if (!me.solana) return null;
      const address = recall(place()) ?? (await self.vaults())[0]?.address;
      if (!address) return null;
      const vault = await query("/api/vault", { address });
      const left = recall(`koala-sent-${address}`);
      if (left && vault.moves.some((m) => m.kind === "in" && m.time >= left.time - 60)) put(`koala-sent-${address}`, { ...left, landed: true });
      return { ...vault, sent: left?.amount };
    },
    /** A deposit that left Base or Arbitrum and has not reached the vault yet. */
    pending(address) { const left = recall(`koala-sent-${address}`); return left && !left.landed ? left : null; },

    async start({ chain, amount, returnAt }, step) {
      if (!evm || !solana) throw new Stop("Connect both wallets first.");
      step(0);
      const order = await api("/api/vault/open", { owner: me.solana, home: me.evm, chain, returnAt, amount });
      await approve(order);
      put(place(), order.vault);
      try { await self.deposit(order.vault, amount, step); } catch (error) { throw Object.assign(error, { opened: true }); }
    },
    async deposit(address, amount, step) {
      const plan = await api("/api/vault/deposit", { vault: address, amount });
      if (!evm || plan.home.toLowerCase() !== me.evm?.toLowerCase()) throw new Stop("Connect the wallet this vault returns to, then try again.");
      const home = Object.values(about.homes).find((h) => h.chainId === plan.chainId);
      await evm.use(home);
      step(1);
      const allowed = await evm.send(me.evm, plan.calls[0]);
      const ok = await evm.outcome(allowed);
      if (ok !== true) throw new Stop(ok === null ? "The approval is still waiting. No USDC has left your wallet. Try again in a minute." : "The approval failed. No USDC has left your wallet.");
      step(2);
      const time = self.now(), tx = await evm.send(me.evm, plan.calls[1]);
      // Saved before anything else, so a closed tab does not lose track of it.
      put(`koala-sent-${address}`, { tx, amount, time, link: `${home.explorer}/tx/${tx}` });
      if ((await evm.outcome(tx)) === false) { put(`koala-sent-${address}`, null); throw new Stop("The deposit failed, so your USDC is still in your wallet."); }
      step(3);
    },
    price: (load) => query("/api/card/price", { owner: me.solana, load }),
    async load(load, vault) { await approve(await api("/api/card/load", { vault, load })); },
    async sendHome(vault) { await approve(await api("/api/vault/home", { vault })); },

    async signIn() {
      const time = new Date().toISOString();
      const text = `Show my Koala virtual card.\n\nSite: ${location.host}\nWallet: ${me.solana}\nTime: ${time}\n\nThis does not move any money.`;
      await api("/api/signin", { owner: me.solana, time, signature: await solana.signMessage(text) });
      signedIn = true;
    },
    card: () => api("/api/card").catch((error) => { if (error.status === 401) signedIn = false; throw error; }),
    details: () => api("/api/card/details", {}),
    freeze: (on) => api("/api/card/freeze", { on }),
    purchase: () => api("/api/card/purchase", {}),
  };
  return self;
}
