// Every choice the job makes, with no network code. Amounts are USDC with 6
// decimals, as bigint. Times are seconds.

/** Below this, the job will not pay to deliver a return itself: 0.10 USDC. */
export const SMALLEST_RESCUE = 100_000n;
/** How long Circle gets to deliver before the job steps in. */
export const PATIENCE_SECONDS = 15 * 60;

/** Offers 10% over Circle's quote, since the price can move before it lands. */
export function chooseFee(quote, feeCap) {
  const wanted = (quote * 110n + 99n) / 100n;
  if (wanted <= feeCap) return wanted;
  // Tight, but Circle should still accept it.
  if (quote <= feeCap) return feeCap;
  // Circle keeps the whole offer even if it does not deliver, so offer nothing
  // and deliver it ourselves.
  return 0n;
}

export function decideReturn({ now, returnAt, balance, feeCap, quote }) {
  if (balance === 0n) return { act: "nothing", why: "empty" };
  if (now < returnAt) return { act: "wait", why: "not due" };
  const fee = chooseFee(quote, feeCap);
  if (fee > 0n && balance > fee) return { act: "return", fee };
  if (balance >= SMALLEST_RESCUE) return { act: "return", fee: 0n };
  return { act: "leave", why: "worth less than the cost of sending it" };
}

/** `received` comes from the home chain itself and outranks what Circle says. */
export function decideDelivery({ received, status, forwardState, amount, age }) {
  if (received) return { act: "done" };
  if (status !== "complete") return { act: "wait", why: "Circle has not signed it yet" };
  if (forwardState !== "FAILED" && age < PATIENCE_SECONDS) return { act: "wait", why: "Circle is delivering it" };
  if (amount < SMALLEST_RESCUE) return { act: "leave", why: "worth less than the cost of delivering it" };
  return { act: "deliver" };
}

/**
 * What the job will pay for in any 24 hours. Returns and deliveries are counted
 * separately. Transfers under `large` may only use the first `small` of the
 * total, so filling it with tiny vaults cannot hold up real money.
 */
export const LIMITS = { perVault: 3, total: 100, small: 50, large: 5_000_000n };
const DAY = 24 * 3600;

const nextFree = (paidAt, limit, now) => {
  const latest = [...paidAt].sort((a, b) => b - a);
  return latest.length < limit ? now : Math.max(now, latest[limit - 1] + DAY);
};

/**
 * When the job may pay for this, given when it paid for this vault and for all
 * vaults. Anything over a limit waits. Nothing is refused for good.
 */
export const nextAllowed = ({ vault, all, amount, now, limits = LIMITS }) =>
  Math.max(nextFree(vault, limits.perVault, now), nextFree(all, amount >= limits.large ? limits.total : limits.small, now));

/** Payments too old to matter to the limit. */
export const forgettable = (paidAt, now) => paidAt + DAY <= now;

/** Seconds to wait before trying again: 1, 2, 4 minutes and so on, up to an hour. */
export const retryDelay = (failures) => Math.min(60 * 2 ** (failures - 1), 3600);
