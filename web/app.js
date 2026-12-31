// Draws the screens. `world` is either the demo or the live app, and both
// answer the same calls, so every screen is written once.
import { demo } from "./demo.js";
import { live } from "./live.js";
import { atHour, change, countdown, inFull, onDay, parse, short, show, stage, when, whereItWent } from "./money.js";
import { found, look, onWallets, Stop } from "./wallets.js";

const DAY = 86_400, isDemo = new URLSearchParams(location.search).has("demo");
const TERMS = [["35 min", 35 * 60], ["1 week", 7 * DAY], ["2 weeks", 14 * DAY], ["1 month", 30 * DAY]].slice(isDemo ? 1 : 0);
const STEPS = ["Open your vault on Solana", "Allow Circle to move this USDC", "Send the USDC"];
// One finished trip on the public test networks, from evidence/live/round-trip.json.
const REAL = { left: "https://explorer.solana.com/tx/24o8VgB71Ygo1ewqhi1ReBwRsR8w4c896CQTtA5qHeatZwcrZZpq8mujqM6WKy61S9XxUE7i9LE8T9ikThkMsp7c?cluster=devnet",
  home: "https://sepolia.basescan.org/tx/0x79c383f5b061cad124ae8348f707417e0225aad47a193a0a841a9a713cbf56f0" };

let world = null;
const ui = { chain: 6, amount: "50.00", term: 14 * DAY, custom: "", load: 20, quote: null, price: null, held: null, vault: undefined, pending: null, card: undefined, details: null, busy: null, error: null, progress: null, wallets: false, down: null };

// Everything put into a page is escaped, unless it was built by this function.
class Html { constructor(text) { this.text = text; } }
const safe = (v) => (v instanceof Html ? v.text : Array.isArray(v) ? v.map(safe).join("") : v == null || v === false ? "" : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`));
const h = (parts, ...values) => new Html(parts.reduce((text, part, i) => text + safe(values[i - 1]) + part));
const icon = (name) => h`<svg class="i" aria-hidden="true"><use href="#${name}"/></svg>`;
const big = (micros) => { const [a, b] = show(micros).split("."); return h`${a}<i>.${b}</i>`; };
const link = (href, text) => h`<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const solTx = (id) => `https://explorer.solana.com/tx/${id}?cluster=devnet`;
const place = (chain) => world.homes[chain].name;

const page = () => (/^#\/(open|vault|card)$/.exec(location.hash)?.[1] ?? "start");
const ready = () => !!(world.me.evm && world.me.solana);
const chosen = () => {
  const now = world.now();
  return ui.term ? now + ui.term : Math.floor(new Date(ui.custom).getTime() / 1000) || null;
};
const choices = (name, list, current) => h`<div class="pick" role="group" aria-label="${name}">${list.map(([text, value]) =>
  h`<button data-do="${name}" data-value="${value}" aria-pressed="${value === current}">${text}</button>`)}</div>`;
const rows = (list) => h`<dl>${list.filter(Boolean).map(([name, value, sum]) => h`<div class="${sum ? "sum" : ""}"><dt>${name}</dt><dd>${value}</dd></div>`)}</dl>`;
const trouble = () => ui.error && h`<p class="error" role="alert">${ui.error}</p>`;
const doing = (name, text, busy) => h`<button class="btn wide" data-do="${name}" ${ui.busy ? new Html("disabled") : ""}>${ui.busy === name ? busy : text}</button>`;
const trip = (dark, at, [a, b, c]) => h`<ol class="trip ${dark ? "ink" : ""} ${at}">${[a, b, c].map(([title, text]) => h`<li><b>${title}</b><span class="soft">${text}</span></li>`)}</ol>`;

const amountField = (label, side) => h`<div class="field"><label for="amount">${label}</label><div class="row between">
  <input id="amount" class="big" inputmode="decimal" autocomplete="off" value="${ui.amount}" aria-describedby="side">${side}</div></div>`;
const chains = () => Object.entries(world.homes).sort(([a]) => (a === "6" ? -1 : 1)).map(([id, c]) => [c.name, Number(id)]);

const screens = {
  start: () => h`
    <div class="grid hero"><div>
      <h1>Try Solana. What you don't spend goes home.</h1>
      <p class="lead">Send USDC from Base or Arbitrum and pick a return date. Load a virtual card if you like. When the date comes, the rest goes back where it came from.</p>
      <div class="row stackm"><a class="btn" href="#/open">Start with USDC</a>${!isDemo && h`<a class="btn plain" href="/?demo#/open">${icon("play")}Try the demo</a>`}</div>
      <p class="small soft gap">${isDemo ? "You are in the demo. The money is pretend." : "The demo needs no wallet and uses pretend money."}</p>
    </div>
    <div class="panel stack t">
      ${amountField("You send", h`<span id="side" class="row strong"><span class="coin">${place(ui.chain)[0]}</span>USDC on ${place(ui.chain)}</span>`)}
      <div><p class="small soft under">Send home after</p>${choices("term", TERMS.slice(-3), ui.term)}</div>
      <p class="field home row">${icon("house")}<span>Unspent money returns to ${place(ui.chain)} on <b id="date">${chosen() ? onDay(chosen()) : "the day you pick"}</b></span></p>
      <a class="btn wide" href="#/open">Continue</a>
    </div></div>
    <div class="panel how">${trip(false, "half", [["Leaves Base", "You send USDC once."], ["Waits in your vault", "Only you can spend it."], ["Goes home", "You don't need to remember."]])}</div>`,

  open: () => {
    const amount = parse(ui.amount), at = chosen(), q = ui.quote;
    return h`<h2>Open your vault</h2><div class="grid two">
    <div class="panel stack">
      <div><h3>Send from</h3>${choices("chain", chains(), ui.chain)}</div>
      ${amountField("Amount", h`<span id="side" class="soft">${ui.held == null ? "" : `You have ${show(ui.held)} USDC`}</span>`)}
      <div><h3>Return date</h3>${choices("term", [...TERMS, ["Pick a date", 0]], ui.term)}
        ${!ui.term && h`<input class="field" type="datetime-local" id="custom" aria-label="Return date and time" value="${ui.custom}">`}
        <p class="row soft gap">${icon("cal")}<span>${at ? inFull(at) : "Pick a day within the next 90 days."}</span></p></div>
      <div><h3>Your wallets</h3><div class="stack s">
        ${wallet("evm", world.me.evm && `${short(world.me.evm)} on ${place(ui.chain)}`, "Unspent money goes here", `Connect a ${place(ui.chain)} wallet`)}
        ${wallet("solana", world.me.solana && `${short(world.me.solana)} on Solana`, "Approves spending", "Connect a Solana wallet")}</div>
      <p class="row soft small gap top">${icon("lock")}<span>Check the date and home address. They are fixed once the vault opens. Don't use an exchange address.</span></p></div>
    </div>
    <div class="stack">
      <div class="panel"><h3>Before you send</h3>
        ${rows([["You send", amount == null ? "–" : `${show(amount)} USDC`], ["Circle's fee to Solana, at most", q ? `${show(q.depositFee)} USDC` : "…"], ["Solana fees", "Paid by Koala"], [`${place(ui.chain)} network fee`, isDemo ? "None in the demo" : "Shown in your wallet"],
          ["Reaches your vault, at least", q && amount > q.depositFee ? `${show(amount - q.depositFee)} USDC` : "–", true]])}
        ${ui.progress != null ? steps() : ready() ? doing("start", `Send ${amount == null ? "" : show(amount)} USDC`, "Sending…") : h`<button class="btn wide" data-do="wallets">Connect your wallets</button>`}
        ${trouble()}
        ${ui.progress == null && h`<p class="small soft gap mid">${isDemo ? "This is pretend money. Nothing is sent." : "Your wallets ask you to approve three steps."}</p>`}</div>
      <div class="panel done"><p class="row top">${icon("house")}<span><b>Going home costs about ${q ? show(q.homeFee) : "0.06"} USDC.</b> It comes out of what's left and is never more than ${show(q?.homeFeeCap ?? 200_000)}.</span></p></div>
    </div></div>`;
  },

  vault: () => {
    if (ui.vault === undefined) return waiting("Looking for your vault…");
    const v = ui.vault, at = stage(v), now = world.now();
    if (at === "none") return empty(ready() || isDemo ? "You don't have a vault yet." : "Connect your wallets to see your vault.", h`<a class="btn" href="#/open">Open a vault</a>${!ready() && h`<button class="btn plain" data-do="wallets">Connect wallets</button>`}`);
    if (at === "home") return home(v);
    const due = v.balance || (at === "leaving" ? v.moves.find((m) => m.kind === "home").amount : 0), back = due > (v.homeFee ?? 0) ? `about ${show(due - (v.homeFee ?? 0))} USDC` : "nothing yet";
    const first = v.moves.findLast((m) => m.kind === "in"), chain = place(v.chain);
    const label = { holding: countdown(v.returnAt, now), leaving: "On its way home", empty: ui.pending ? `On its way from ${chain}` : "Empty", spent: "All spent" }[at];
    return h`<h2 class="hidden">Your vault</h2><div class="grid vault"><div class="stack">
      <div class="panel dark"><div class="row between top"><div><p class="soft">In your vault</p><p class="huge">${big(v.balance)}</p><p class="soft">USDC on Solana</p></div><span class="tag home" role="status">${label}</span></div>
        ${trip(true, at === "leaving" ? "far" : first ? "half" : "unsent", [[first ? onDay(first.time) : "Next", first ? `${show(v.sent ?? first.amount)} USDC left ${chain}` : `USDC leaves ${chain}`], ["Today", at === "leaving" ? "It left your vault" : "Spend it or leave it"], [at === "leaving" ? "Next" : onDay(v.returnAt), at === "leaving" ? `Arriving on ${chain}` : `The rest goes to ${chain}`]])}</div>
      <div class="panel"><h3>Activity</h3>
        ${ui.pending && move("in", `Leaving ${chain}`, h`Usually under a minute. ${link(ui.pending.link, "See it")}`, `${show(ui.pending.amount)}`)}
        ${v.moves.map((m) => activity(m, now, chain))}
        ${!v.moves.length && !ui.pending && h`<p class="soft">Nothing has happened yet.</p>`}</div>
    </div><div class="stack">
      ${at === "empty" && !ui.pending ? h`<div class="panel"><h3>Finish sending</h3><p class="soft under">Your vault is open, but no USDC has reached it.</p>${amountField("Amount", h`<span id="side"></span>`)}${ui.progress != null ? steps() : world.me.evm ? doing("deposit", "Send USDC", "Sending…") : h`<button class="btn wide" data-do="wallets">Connect your wallets</button>`}</div>`
        : at === "holding" && h`<div class="panel"><h3>Spend it</h3><p class="soft under">Every payment from the vault needs your approval.</p><a class="btn wide" href="#/card">${icon("card")}Load virtual card</a></div>`}
      <div class="panel"><h3>Going home</h3>${rows([["To", short(v.home)], ["On", at === "leaving" ? "On its way now" : when(v.returnAt, now)], ["You get back", back]])}
        ${at === "holding" && h`<div class="stack s">${isDemo && h`<button class="btn wide" data-do="skip">Skip to ${onDay(v.returnAt)}</button>`}<button class="btn wash wide" data-do="home" ${ui.busy ? new Html("disabled") : ""}>${icon("house")}${ui.busy === "home" ? "Sending…" : "Send it home now"}</button></div>`}
        ${trouble()}</div>
      <p class="small soft side">After the date, anyone can start the return. It can only go to your address.</p>
    </div></div>`;
  },

  card: () => {
    const title = h`<div class="row between wrap"><h2>Virtual card</h2><span class="tag white">Test card. It can't pay in real shops.</span></div>`;
    if (!world.cards) return h`${title}${empty("Virtual cards are switched off in this copy of Koala.", h`<a class="btn" href="/?demo#/card">See it in the demo</a>`)}`;
    if (!world.me.solana) return h`${title}${empty("Connect your Solana wallet to see your card.", h`<button class="btn" data-do="wallets">Connect wallets</button>`)}`;
    if (!world.signedIn) return h`${title}${empty("Only you can see your card. Sign a short message to prove it's you. It moves no money.", h`<button class="btn" data-do="signin">Show my card</button>${trouble()}`)}`;
    if (ui.card === undefined || ui.vault === undefined) return h`${title}${waiting("Getting your card…")}`;
    const c = ui.card, v = ui.vault, p = ui.price, held = v?.balance ?? 0, short_ = p && p.total > held;
    const purchases = c?.purchases ?? [];
    return h`${title}<div class="grid cardg"><div class="stack">
      <div class="vcard ${c ? "" : "none"} ${c?.frozen ? "frozen" : ""}"><svg class="bg" aria-hidden="true" viewBox="0 0 72 60"><use href="#koala"/></svg>
        <div class="row between"><b>Koala</b><span>${c?.frozen ? "Frozen" : c?.starting ? "Switching on…" : "Online only"}</span></div>
        <div><p class="num">${ui.details ? ui.details.number.replace(/(.{4})(?=.)/g, "$1 ") : `•••• •••• •••• ${c?.last4 ?? "••••"}`}</p>
        <div class="row between low"><span>${ui.details ? `Expires ${ui.details.expiry}, code ${ui.details.cvv}` : c?.expiry ? `Expires ${c.expiry}` : c ? "" : "Not made yet"}</span><span>Virtual card by Vibed</span></div></div></div>
      ${c && h`<div class="row"><button class="btn sm plain grow" data-do="details">${ui.details ? "Hide details" : "Show details"}</button><button class="btn sm plain grow" data-do="freeze" aria-pressed="${c.frozen}">${c.frozen ? "Unfreeze" : "Freeze"}</button></div>
      <div class="panel"><div class="row between"><span class="soft">On the card</span><span class="big">${c.balance == null ? "…" : big(c.balance)}</span></div>
        ${purchases.slice(0, 5).map((b) => move("shop", b.what, `${when(Date.parse(b.time) / 1000, world.now())}${b.status === "declined" ? ", declined" : ""}`, change(b.amount)))}
        ${(v?.moves ?? []).filter((m) => m.kind === "card").slice(0, 5).map((m) => move("in", "Loaded from your vault", when(m.time, world.now()), `+${show(m.load * 1e6)}`))}
        <button class="btn sm wash wide gap" data-do="purchase" ${ui.busy ? new Html("disabled") : ""}>Buy something at the test shop, 2.50</button></div>`}
      </div>
      <div class="panel"><h3>${c ? "Load more from your vault" : "Get your virtual card"}</h3>
        <div class="field gap"><p class="small soft">Put on the card</p><div class="row between"><span class="big">${big(ui.load * 1e6)}</span><span class="soft">${show(held)} USDC in your vault</span></div></div>
        <div class="gap">${choices("load", [5, 10, 20].map((n) => [String(n), n]), ui.load)}</div>
        ${rows([["On the card", `${show(ui.load * 1e6)} USDC`], p?.issue > 0 && ["The card itself, once", `${show(p.issue)} USDC`], ["Vibed's fee, 3.8% + 0.10", p ? `${show(p.fee)} USDC` : "…"], ["Leaves your vault", p ? `${show(p.total)} USDC` : "…", true], ["Still going home", p && !short_ ? `${show(held - p.total)} USDC` : "–"]])}
        <p class="field home"><b>Money on the card stays on the card.</b> Only what's in the vault goes home${v ? ` on ${onDay(v.returnAt)}` : ""}.</p>
        ${!v || !held ? h`<a class="btn wide" href="#/${v ? "vault" : "open"}">Add USDC first</a>` : short_ ? h`<button class="btn wide" disabled>Not enough in your vault</button>` : doing("load", p ? `Approve ${show(p.total)} USDC` : "Getting the price…", "Loading your card…")}
        ${trouble()}</div></div>`;
  },
};

const wallet = (kind, text, use, ask) => (text ? h`<div class="field row between"><span>${text}</span><span class="small soft">${use}</span></div>` : h`<button class="field row between press" data-do="wallets"><span>${ask}</span><span class="small soft">${use}</span></button>`);
const waiting = (text) => h`<div class="panel empty" role="status"><p class="soft">${text}</p></div>`;
const empty = (text, actions) => h`<div class="panel empty"><p class="lead">${text}</p><div class="row wrap">${actions}</div></div>`;
const move = (name, title, note, amount) => h`<div class="act"><span class="ic ${name === "house" ? "h" : ""}">${icon(name)}</span><div><b>${title}</b><p class="small soft">${note}</p></div><b>${amount}</b></div>`;
const steps = () => h`<ol class="steps" aria-live="polite">${STEPS.map((text, i) => h`<li class="${i < ui.progress ? "past" : i === ui.progress ? "now" : ""}">${i < ui.progress ? icon("ok") : h`<span class="dot"></span>`}${text}<span class="small soft">${i < ui.progress ? "Done" : i === ui.progress ? "Waiting" : ""}</span></li>`)}</ol>`;

function activity(m, now, chain) {
  const seen = isDemo ? "" : link(solTx(m.signature), "See it on Solana");
  if (m.kind === "in") return move("in", `Arrived from ${chain}`, h`${when(m.time, now)}. ${seen}`, `+${show(m.amount)}`);
  if (m.kind === "card") return move("card", "Loaded your virtual card", h`${when(m.time, now)}. ${seen}`, `−${show(m.amount)}`);
  if (m.kind === "spent") return move("shop", "Paid from your vault", h`${when(m.time, now)}. ${seen}`, `−${show(m.amount)}`);
  return move("house", m.trip?.arrived ? `Home on ${chain}` : `On its way to ${chain}`, h`${when(m.time, now)}. ${seen}`, `−${show(m.amount)}`);
}

function home(v) {
  const sum = whereItWent(v.moves), last = v.moves.find((m) => m.kind === "home"), chain = place(v.chain), explorer = world.homes[v.chain].explorer;
  const wayIn = v.sent && v.sent >= sum.arrived && v.sent - sum.arrived < 600_000 ? v.sent - sum.arrived : null;
  return h`<div class="grid vault"><div class="panel done tall">
      <div><p class="date">${onDay(last.trip.time ?? last.time)}, ${atHour(last.trip.time ?? last.time)}</p><h1>${show(sum.home ?? sum.left)} USDC is home.</h1><p class="lead">It's back in your wallet on ${chain}.${last.time >= v.returnAt ? " You didn't have to do anything." : ""}</p></div>
      <div class="row between low"><div class="row stackm">${last.trip.tx ? h`<a class="btn" target="_blank" rel="noopener" href="${explorer}/tx/${last.trip.tx}">See it on ${chain}</a>` : ""}<button class="btn plain" data-do="again">Start again</button></div><svg class="koala" aria-hidden="true" viewBox="0 0 72 60"><use href="#koala"/></svg></div>
    </div><div class="stack">
      <div class="panel"><h3>Where it all went</h3>${rows([
        wayIn != null ? ["You sent", show(v.sent)] : ["Reached your vault", show(sum.arrived)], wayIn != null && ["Circle's fee to Solana", `−${show(wayIn)}`],
        sum.loaded > 0 && ["Put on your virtual card", `−${show(sum.loaded)}`], sum.cardFees > 0 && ["Vibed's card fees", `−${show(sum.cardFees)}`], sum.spent > 0 && ["Paid from your vault", `−${show(sum.spent)}`],
        sum.homeFee != null && ["Circle's fee home", `−${show(sum.homeFee)}`], [`Back on ${chain}`, `${show(sum.home ?? sum.left)} USDC`, true]])}</div>
      <div class="panel"><h3>${isDemo ? "See a real trip" : "Check it yourself"}</h3>${isDemo && h`<p class="small soft">This demo was pretend. Here is a real trip on the public test networks. 2.00 left the vault and 1.94 arrived.</p>`}
        ${proof("ok", "Left the vault", isDemo ? "On Solana's test network" : `${atHour(last.time)} on Solana`, isDemo ? REAL.left : solTx(last.signature))}
        ${proof("house", isDemo ? "Reached the wallet" : "Reached your wallet", isDemo ? "On Base's test network" : `${last.trip.time ? `${atHour(last.trip.time)} on ` : "On "}${chain}`, isDemo ? REAL.home : last.trip.tx && `${explorer}/tx/${last.trip.tx}`)}</div>
    </div></div>`;
}
const proof = (name, title, note, href) => h`<div class="act"><span class="ic ${name === "house" ? "h" : ""}">${icon(name)}</span><div><b>${title}</b><p class="small soft">${note}</p></div>${href ? link(href, "Open") : ""}</div>`;

const header = () => {
  const now = page(), tab = (id, text) => h`<a href="#/${id}" ${now === id || (id === "start" && now === "open") ? new Html('aria-current="page"') : ""}>${text}</a>`;
  return h`${isDemo && h`<div class="demo"><span><b>Demo.</b> The money and the clock are pretend.</span><span class="row"><button data-do="reset">Start over</button><a href="/">Leave the demo</a></span></div>`}
  <header><a class="brand" href="#/start"><svg aria-hidden="true"><use href="#koala"/></svg>Koala</a><nav aria-label="Main">${tab("start", "Start")}${tab("vault", "Vault")}${tab("card", "Card")}</nav>
  ${isDemo ? h`<span class="btn sm plain">${short(world.me.evm)}</span>` : h`<button class="btn sm ${ready() ? "plain" : ""}" data-do="wallets">${ready() ? short(world.me.evm) : "Connect wallet"}</button>`}</header>`;
};
const footer = () => !isDemo && h`<footer class="small soft">Koala runs on test networks. Use test USDC only, free from ${link("https://faucet.circle.com", "Circle's faucet")}. Never send real money here.</footer>`;

const picker = () => {
  if (!ui.wallets) return "";
  const list = found(), group = (kind, title, note, wallets) => h`<div><h3>${title}</h3><p class="small soft under">${world.me[kind] ? `Connected: ${short(world.me[kind])}` : note}</p><div class="stack s">
    ${wallets.map((w) => h`<button class="field press" data-do="connect" data-kind="${kind}" data-value="${w.id}">${w.name}</button>`)}
    ${!wallets.length && h`<p class="small">No wallet found in this browser. ${link("https://phantom.com/download", "Phantom")} works for Base and Solana. Turn on its testnet mode.</p>`}</div></div>`;
  return h`<div class="veil"><div class="panel stack dialog" role="dialog" aria-modal="true" aria-label="Connect your wallets">
    ${group("evm", "Base or Arbitrum", "Your USDC starts here and comes back here.", list.evm)}${group("solana", "Solana", "This one approves spending from your vault.", list.solana)}${trouble()}
    <button class="btn ${ready() ? "" : "wash"} wide" data-do="close">${ready() ? "Done" : "Close"}</button></div></div>`;
};

const root = document.getElementById("app");
let drawn = "", opener = null;
function draw() {
  const text = (world ? h`${header()}<main>${screens[page()]()}</main>${footer()}${picker()}` : h`<main>${ui.down ? empty(ui.down, h`<a class="btn" href="/?demo#/open">Try the demo</a>`) : waiting("Starting Koala…")}</main>`).text;
  if (text === drawn) return;
  // A redraw must not take the cursor away from someone who is typing.
  const on = document.activeElement, key = on?.id ? `#${on.id}` : on?.dataset?.do ? `[data-do="${on.dataset.do}"]${on.dataset.value ? `[data-value="${CSS.escape(on.dataset.value)}"]` : ""}` : null;
  const at = on?.id === "amount" ? [on.selectionStart, on.selectionEnd] : null;
  root.innerHTML = drawn = text;
  const dialog = root.querySelector(".dialog");
  const next = key && root.querySelector(key);
  if (dialog && !dialog.contains(next)) dialog.querySelector("button").focus();
  else if (next) { next.focus(); if (at) next.setSelectionRange(...at); }
  for (const el of root.querySelectorAll("header, main, footer")) el.inert = !!dialog;
}

let asked = 0;
async function refresh() {
  if (!world) return;
  const mine = ++asked, now = page(), amount = parse(ui.amount) ?? 0, set = (values) => { if (mine === asked) { Object.assign(ui, values); draw(); } };
  const quiet = (work) => work.catch((error) => { if (!(error instanceof Stop)) console.error(error); });
  const jobs = [];
  if (now === "open") jobs.push(world.quote(ui.chain, amount).then((quote) => set({ quote })), world.balance(ui.chain).then((held) => set({ held })));
  if (now === "vault" || now === "card") jobs.push(world.vault().then((vault) => set({ vault, pending: vault && world.pending(vault.address) }), (error) => { if (ui.vault === undefined) set({ vault: null, error: error.message }); }));
  if (now === "card" && world.cards && world.signedIn) jobs.push(world.card().then((card) => set({ card })), world.price(ui.load).then((price) => set({ price })));
  await Promise.all(jobs.map(quiet));
}

async function act(name, work) {
  if (ui.busy) return;
  Object.assign(ui, { busy: name, error: null });
  draw();
  try { await work(); } catch (error) {
    if (!(error instanceof Stop)) console.error(error);
    ui.error = error instanceof Stop ? error.message : "Something went wrong. Check your vault before you try again.";
  }
  Object.assign(ui, { busy: null, progress: null });
  draw();
  await refresh();
}
const step = (n) => { ui.progress = n; draw(); };
const go = (to) => { location.hash = `#/${to}`; };

const actions = {
  term: (v) => { ui.term = Number(v); }, chain: (v) => { ui.chain = Number(v); Object.assign(ui, { quote: null, held: null }); },
  load: (v, el) => (el.closest(".pick") ? Object.assign(ui, { load: Number(v), price: null }) : act("load", async () => { await world.load(ui.load, ui.vault.address); ui.details = null; })),
  wallets: (_, el) => { opener = el.dataset.do; look(); Object.assign(ui, { wallets: true, error: null }); },
  close: () => { Object.assign(ui, { wallets: false, error: null }); draw(); root.querySelector(`[data-do="${opener}"]`)?.focus(); },
  connect: (id, el) => act("connect", async () => { await world.connect(el.dataset.kind, id); forget(); if (ready()) ui.wallets = false; }),
  start: () => act("start", async () => {
    const amount = parse(ui.amount), returnAt = chosen(), left = (returnAt ?? 0) - world.now();
    if (amount == null) throw new Stop("Type an amount, like 50.");
    if (amount < 1e6) throw new Stop("Send at least 1 USDC.");
    if (left < 34 * 60 || left > 90 * DAY - 600) throw new Stop("Choose a return date between 35 minutes and 90 days from now.");
    if (ui.held != null && amount > ui.held) throw new Stop("Your wallet does not hold that much USDC.");
    ui.vault = undefined;
    try { await world.start({ chain: ui.chain, amount, returnAt }, step); } catch (error) {
      // Sending again from this page would open a second vault.
      if (error.opened) { ui.keep = true; go("vault"); }
      throw error;
    }
    go("vault");
  }),
  deposit: () => act("deposit", async () => { const amount = parse(ui.amount); if (!(amount >= 1e6)) throw new Stop("Send at least 1 USDC."); await world.deposit(ui.vault.address, amount, step); }),
  home: () => act("home", () => world.sendHome(ui.vault.address)),
  skip: () => act("skip", () => world.skip()),
  signin: () => act("signin", () => world.signIn()),
  details: () => (ui.details ? (ui.details = null) : act("details", async () => { ui.details = await world.details(); })),
  freeze: () => act("freeze", () => world.freeze(!ui.card.frozen)),
  purchase: () => act("purchase", () => world.purchase()),
  again: () => { if (isDemo) return actions.reset(); go("open"); },
  reset: () => { world.reset(); location.hash = "#/open"; location.reload(); },
};
const forget = () => Object.assign(ui, { vault: undefined, card: undefined, details: null, held: null, pending: null });

root.addEventListener("click", (event) => {
  const el = event.target.closest("[data-do]");
  if (!el || el.disabled || !Object.hasOwn(actions, el.dataset.do)) return;
  actions[el.dataset.do](el.dataset.value, el);
  draw();
  if (["term", "chain", "load"].includes(el.dataset.do) && !ui.busy) refresh();
});
let typing;
root.addEventListener("input", ({ target }) => {
  if (target.id !== "amount" && target.id !== "custom") return;
  ui[target.id] = target.value;
  ui.error = null;
  clearTimeout(typing);
  typing = setTimeout(() => { drawn = ""; draw(); refresh(); }, 350);
});
addEventListener("keydown", (event) => { if (event.key === "Escape" && ui.wallets) actions.close(); });
addEventListener("hashchange", () => { Object.assign(ui, { error: ui.keep ? ui.error : null, keep: false, details: null, wallets: false }); draw(); scrollTo(0, 0); refresh(); });
onWallets(() => draw());

draw();
try {
  world = isDemo ? demo() : await live({ onChange: () => { forget(); draw(); refresh(); } });
  look();
} catch (error) {
  ui.down = error instanceof Stop ? error.message : "Koala could not start.";
}
draw();
await refresh();
// The live app looks again every few seconds, but not in a tab nobody is watching.
setInterval(() => { if (!document.hidden && !ui.busy && (page() === "vault" || page() === "card")) refresh(); }, isDemo ? 30_000 : 6_000);
