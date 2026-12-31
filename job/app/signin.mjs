// Proves that a browser controls a Solana wallet before it may see that
// wallet's card. The wallet signs a short message. No transaction is involved.
import { createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { PublicKey } from "@solana/web3.js";

const FRESH_MS = 5 * 60_000, LASTS_MS = 30 * 60_000;
const ED25519 = Buffer.from("302a300506032b6570032100", "hex");

// The site's name is part of the message, so a signature given to another site is useless here.
export const signInText = ({ host, owner, time }) => `Show my Koala virtual card.\n\nSite: ${host}\nWallet: ${owner}\nTime: ${time}\n\nThis does not move any money.`;

export function signIn({ secret = randomBytes(32), clock = Date.now } = {}) {
  const seal = (text) => createHmac("sha256", secret).update(text).digest();
  return {
    /** A session, or null. */
    start({ host, owner, time, signature }) {
      const age = clock() - Date.parse(time);
      if (!(age > -60_000 && age < FRESH_MS)) return null;
      try {
        const key = createPublicKey({ key: Buffer.concat([ED25519, new PublicKey(owner).toBuffer()]), format: "der", type: "spki" });
        if (!verify(null, Buffer.from(signInText({ host, owner, time })), key, Buffer.from(signature, "base64"))) return null;
      } catch {
        return null;
      }
      const body = `${owner}.${clock() + LASTS_MS}`;
      return `${body}.${seal(body).toString("hex")}`;
    },
    /** The owner this session belongs to, or null. */
    owner(session) {
      const [owner, until, mark] = String(session ?? "").split(".");
      const given = Buffer.from(mark ?? "", "hex"), right = seal(`${owner}.${until}`);
      return given.length === right.length && timingSafeEqual(given, right) && Number(until) > clock() ? owner : null;
    },
  };
}
