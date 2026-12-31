// Amounts are millionths of a USDC, as whole numbers. No page or network code
// here, so all of it can be tested alone.
export const show = (micros) => (micros / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Money in or out, with its sign. */
export const change = (micros) => `${micros < 0 ? "−" : "+"}${show(Math.abs(micros))}`;

/** What a person typed, or null if it is not an amount. Never rounds. */
export function parse(text) {
  const m = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(String(text).trim());
  return m ? Number(m[1]) * 1e6 + Number((m[2] ?? "").padEnd(6, "0")) : null;
}

/** What to send so that `need` reaches the vault: Circle's fee on top, rounded up to 0.10. Koala sends at least 1. */
export const toSend = (need, fee) => Math.max(1e6, Math.ceil((need + fee) / 100_000) * 100_000);

export const short = (address) => (address ? `${address.slice(0, 6)}…${address.slice(-4)}` : "");

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });
const full = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const hour = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const of = (seconds) => new Date(seconds * 1000);
export const onDay = (seconds) => day.format(of(seconds));
export const atHour = (seconds) => hour.format(of(seconds));
export const inFull = (seconds) => `${full.format(of(seconds)).replace(/^(\w+),/, "$1")}, ${atHour(seconds)}`;
export const when = (seconds, now) => `${onDay(seconds) === onDay(now) ? "Today" : onDay(seconds)}, ${atHour(seconds)}`;

/** "Home in 11 days". Rounds down, so it never promises more time than there is. */
export function countdown(returnAt, now) {
  const left = returnAt - now, some = (n, word) => `Home in ${n} ${word}${n === 1 ? "" : "s"}`;
  if (left <= 0) return "Going home now";
  if (left < 3600) return some(Math.max(1, Math.floor(left / 60)), "minute");
  if (left < 86_400) return some(Math.floor(left / 3600), "hour");
  return some(Math.floor(left / 86_400), "day");
}

/** Where everything a vault received ended up. Fees Circle took on the way in are not in the vault's own history. */
export function whereItWent(moves) {
  const sum = (kind, pick = (m) => m.amount) => moves.filter((m) => m.kind === kind).reduce((total, m) => total + pick(m), 0);
  const trips = moves.filter((m) => m.kind === "home");
  const known = trips.length > 0 && trips.every((m) => m.trip?.arrived && m.trip.amount != null);
  const loaded = sum("card", (m) => m.load * 1e6);
  return { arrived: sum("in"), added: sum("in", (m) => (m.bridged === false ? m.amount : 0)), loaded, cardFees: sum("card") - loaded, spent: sum("spent"), left: sum("home"),
    home: known ? trips.reduce((total, m) => total + m.trip.amount, 0) : null, homeFee: known ? trips.reduce((total, m) => total + m.amount - m.trip.amount, 0) : null };
}

/** What stage a vault is at. A trip counts as home only when the home chain has said so. */
export function stage(vault) {
  if (!vault) return "none";
  const trips = vault.moves.filter((m) => m.kind === "home");
  if (vault.balance > 0) return "holding";
  if (trips.some((m) => !m.trip?.arrived)) return "leaving";
  if (trips.length) return "home";
  return vault.moves.some((m) => m.kind === "in") ? "spent" : "empty";
}
