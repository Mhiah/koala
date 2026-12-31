// Two pretend wallets, announced the way real ones are. Used only by run.mjs.
(() => {
  const ask = async (path, body = {}) => {
    const { result, error } = await (await fetch(path, { method: "POST", body: JSON.stringify(body) })).json();
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return result;
  };
  const listeners = {};
  const provider = { request: ({ method, params }) => ask("/test/evm", { method, params }), on: (event, then) => { listeners[event] = then; } };
  const announce = () => dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: "test-evm", name: "Test wallet for Base", rdns: "test.koala" }, provider } }));
  addEventListener("eip6963:requestProvider", announce);
  announce();

  const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const text = (b) => btoa(String.fromCharCode(...b));
  const wallet = { name: "Test wallet for Solana", version: "1.0.0", icon: "data:,", chains: ["solana:devnet"], accounts: [], features: {
    "standard:connect": { connect: async () => ({ accounts: [{ address: await ask("/test/address") }] }) },
    "standard:events": { on: (event, then) => { listeners[event] = then; } },
    "solana:signTransaction": { signTransaction: async ({ transaction }) => [{ signedTransaction: bytes(await ask("/test/sign", { tx: text(transaction) })) }] },
    "solana:signMessage": { signMessage: async ({ message }) => [{ signature: bytes(await ask("/test/message", { text: text(message) })) }] },
  } };
  const register = ({ register: add }) => add(wallet);
  addEventListener("wallet-standard:app-ready", ({ detail }) => register(detail));
  dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }));
  window.testWallet = { set: (change) => ask("/test/set", change), fire: (event, value) => listeners[event]?.(value) };
})();
