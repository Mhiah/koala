// Updates Vibed sends by itself when something happens to a card. Each one is
// signed. Even then it is only a hint: Koala asks Vibed again before it acts.
import { createHmac, timingSafeEqual } from "node:crypto";

const KINDS = { "card.issued": "was made", "card.failed": "could not be made", "card.transaction": "was used", "topup.completed": "was loaded", "topup.failed": "could not be loaded", "payment.completed": "was loaded", "payment.failed": "could not be loaded" };
const KEEP = 2000;

/** `onPayment` hears the ID of a payment that Vibed says has changed. */
export function updates({ secret, onPayment = async () => {}, clock = Date.now }) {
  if (!secret || secret.length < 16) throw new Error("the secret for Vibed's updates is missing or too short");
  const seen = new Set(), latest = new Map();
  const trim = (all) => { while (all.size > KEEP) all.delete(all.keys().next().value); };

  return {
    /** True if it was really from Vibed. A repeat is accepted and ignored. */
    async take(raw, signature) {
      const right = createHmac("sha256", secret).update(raw).digest(), given = /^[0-9a-f]{64}$/i.test(signature ?? "") ? Buffer.from(signature, "hex") : null;
      if (!given || !timingSafeEqual(right, given)) return false;
      let event;
      try { event = JSON.parse(raw); } catch { return false; }
      const { id, type, data, livemode } = event ?? {};
      // Koala only makes test cards, so a real one is none of its business.
      if (livemode !== false || typeof id !== "string" || !Object.hasOwn(KINDS, type) || seen.has(id)) return true;
      const payment = data?.payment, card = data?.card_id ?? payment?.card_id;
      if (typeof payment?.id === "string") await onPayment(payment.id);
      // Only now, so that Vibed's next try is not ignored if the work above failed.
      seen.add(id); trim(seen);
      if (typeof card === "string") { latest.delete(card); latest.set(card, { what: KINDS[type], time: new Date(clock()).toISOString() }); trim(latest); }
      return true;
    },
    /** The last thing Vibed said about a card, or null. */
    about: (card) => latest.get(card) ?? null,
  };
}
