// Finds the wallets in this browser and talks to them. Two open standards are
// used, so any wallet that follows them works: EIP-6963 for Base and Arbitrum,
// and the Wallet Standard for Solana.
const evm = new Map(), solana = new Map();
let changed = () => {};
export const onWallets = (then) => { changed = then; };

addEventListener("eip6963:announceProvider", ({ detail }) => {
  if (!detail?.info?.uuid || !detail.provider) return;
  evm.set(detail.info.uuid, { id: detail.info.uuid, name: detail.info.name, provider: detail.provider });
  changed();
});
const register = (...wallets) => {
  for (const w of wallets) if (w.features?.["solana:signTransaction"] && w.features["standard:connect"]) solana.set(w.name, { id: w.name, name: w.name, wallet: w });
  changed();
  return () => {};
};
addEventListener("wallet-standard:register-wallet", ({ detail }) => detail({ register }));
export function look() {
  dispatchEvent(new Event("eip6963:requestProvider"));
  dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register } }));
}
export const found = () => ({ evm: [...evm.values()], solana: [...solana.values()] });

/** Something the person decided or must fix. The words are shown as they are. */
export class Stop extends Error {}
const declined = (error) => error?.code === 4001 || /reject|declin|denied|cancel/i.test(error?.message ?? "");
// The page is told while a wallet has a question open, because its window can
// be hidden and some wallets never answer.
let asked = 0, hear = () => {};
export const onAsking = (then) => { hear = then; };
const asking = async (name, what, work) => {
  const mine = ++asked;
  hear({ name, what });
  try { return await work(); } catch (error) { throw declined(error) ? new Stop("You declined in your wallet, so nothing was sent.") : error; } finally { if (mine === asked) hear(null); }
};
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export async function connectEvm(id, onChange) {
  const { provider, name } = evm.get(id);
  const [address] = await asking(name, "connect", () => provider.request({ method: "eth_requestAccounts" }));
  if (!address) throw new Stop("That wallet shared no address.");
  // Wallets also announce this when nothing changed, often after an approval.
  let known = address.toLowerCase();
  provider.on?.("accountsChanged", ([next = ""]) => {
    if (next.toLowerCase() === known) return;
    known = next.toLowerCase();
    onChange(next || null);
  });
  return {
    address,
    async use({ chainId, network, rpc, explorer }) {
      const hex = `0x${chainId.toString(16)}`;
      if (Number(await provider.request({ method: "eth_chainId" })) === chainId) return;
      try {
        await asking(name, "switch", () => provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] }));
      } catch (error) {
        if (error instanceof Stop) throw new Stop(`Koala needs your wallet on ${network}. Nothing was sent.`);
        await asking(name, "switch", () => provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: hex, chainName: network, rpcUrls: [rpc], blockExplorerUrls: [explorer], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 } }] }));
      }
      if (Number(await provider.request({ method: "eth_chainId" })) !== chainId) throw new Stop(`Switch your wallet to ${network}, then try again.`);
    },
    async send(from, { to, data }) {
      const [current] = await provider.request({ method: "eth_accounts" });
      if (current?.toLowerCase() !== from.toLowerCase()) throw new Stop("Your wallet is on a different account now. Switch back, then try again. Nothing was sent.");
      return asking(name, "send", () => provider.request({ method: "eth_sendTransaction", params: [{ from, to, data }] }));
    },
    /** True if it worked, false if it failed, null if that is not known yet. */
    async outcome(hash, seconds = 120) {
      for (let i = 0; i < seconds / 2; i++) {
        const receipt = await provider.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null);
        if (receipt) return Number(receipt.status) === 1;
        await pause(2000);
      }
      return null;
    },
  };
}

const toBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const toText = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));

export async function connectSolana(id, onChange) {
  const { wallet, name } = solana.get(id);
  const { accounts } = await asking(name, "connect", () => wallet.features["standard:connect"].connect());
  let account = accounts[0];
  if (!account) throw new Stop("That wallet shared no address.");
  wallet.features["standard:events"]?.on("change", ({ accounts }) => {
    if (!accounts) return;
    const next = accounts[0] ?? {};
    if (next.address === account.address) return;
    account = next;
    onChange(account.address ?? null);
  });
  return {
    address: account.address,
    async sign(tx) {
      const [{ signedTransaction }] = await asking(name, "approve", () => wallet.features["solana:signTransaction"].signTransaction({ account, chain: "solana:devnet", transaction: toBytes(tx) }));
      return toText(signedTransaction);
    },
    async signMessage(text) {
      const feature = wallet.features["solana:signMessage"];
      if (!feature) throw new Stop("That wallet cannot sign messages, so your card cannot be shown.");
      const [{ signature }] = await asking(name, "sign", () => feature.signMessage({ account, message: new TextEncoder().encode(text) }));
      return toText(signature);
    },
  };
}
