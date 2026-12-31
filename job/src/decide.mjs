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

/** Seconds to wait before trying again: 1, 2, 4 minutes and so on, up to an hour. */
export const retryDelay = (failures) => Math.min(60 * 2 ** (failures - 1), 3600);
