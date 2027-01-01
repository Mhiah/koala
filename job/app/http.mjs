// The website's server: the files in web/ and a small JSON API.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Refused } from "./service.mjs";
import { describe } from "../src/round.mjs";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };
const HEADERS = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cross-origin-opener-policy": "same-origin-allow-popups",
};
const PER_MINUTE = 240;

/** `behindProxy` only where a host puts the visitor's address in X-Real-IP. Anyone could write it themselves elsewhere. */
export function website({ app, gift = null, trial = null, updates = null, about, vaultView, health = () => ({ ok: true }), behindProxy = false, signin, root, log = () => {}, secure = false }) {
  // Read once at the start, so a request can only ever name one of these files.
  const files = new Map(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && TYPES[path.extname(f.name)]).map((f) => {
    const full = path.join(f.parentPath, f.name), type = path.extname(f.name);
    return [`/${path.relative(root, full).split(path.sep).join("/")}`, { bytes: fs.readFileSync(full), type: TYPES[type], keep: type === ".woff2" ? "max-age=31536000" : "no-cache" }];
  }));
  const visits = new Map();
  setInterval(() => visits.clear(), 60_000).unref();

  const visitor = (req) => (behindProxy && req.headers["x-real-ip"]) || req.socket.remoteAddress;
  const owner = (req) => signin.owner(/(?:^|;\s*)koala=([^;]+)/.exec(req.headers.cookie ?? "")?.[1]) ?? (() => { throw Object.assign(new Refused("Sign in with your Solana wallet first."), { status: 401 }); })();
  const num = (q, name) => Number(q.get(name));
  const reads = {
    "/api/about": () => about,
    "/api/health": () => health(),
    "/api/balance": (q) => app.balance({ chain: num(q, "chain"), address: q.get("address") }),
    "/api/quote": (q) => app.quote({ chain: num(q, "chain"), amount: num(q, "amount") }),
    "/api/vaults": (q) => app.vaults({ owner: q.get("owner") }),
    "/api/vault": (q) => vaultView(q.get("address")),
    "/api/order": (q) => app.order({ id: q.get("id") }),
    "/api/card/price": (q) => app.loadPrice({ owner: q.get("owner"), load: num(q, "load") }),
    "/api/card": (_, req) => app.card(owner(req)),
  };
  const writes = {
    "/api/vault/open": (b) => app.openVault(b),
    "/api/vault/deposit": (b) => app.depositPlan(b),
    "/api/vault/home": (b) => app.prepareHome(b),
    "/api/card/load": (b) => app.prepareLoad(b),
    ...(gift && { "/api/gift": (b, req) => gift.give({ address: b.address, from: visitor(req) }) }),
    ...(trial && Object.fromEntries(Object.keys(trial).map((what) => [`/api/trial/${what}`, (b, req) => trial[what]({ ...b, token: String(b.token), from: visitor(req) })]))),
    "/api/submit": (b) => app.submit(b),
    "/api/card/details": (_, req) => app.cardDetails(owner(req)),
    "/api/card/freeze": (b, req) => app.freeze(owner(req), b.on === true),
    "/api/card/purchase": (_, req) => app.testPurchase(owner(req)),
    "/api/signin": (b, req, res) => {
      const session = signin.start({ host: req.headers.host, owner: String(b.owner), time: String(b.time), signature: String(b.signature) });
      if (!session) throw Object.assign(new Refused("That signature was not accepted. Try again."), { status: 401 });
      res.setHeader("set-cookie", `koala=${session}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=1800${secure ? "; Secure" : ""}`);
      return { ok: true };
    },
  };

  const read = async (req) => {
    const parts = []; let size = 0;
    for await (const part of req) { if ((size += part.length) > 10_000) throw new Refused("That request is too large."); parts.push(part); }
    return Buffer.concat(parts);
  };
  const body = async (req) => {
    const text = await read(req);
    try {
      const value = JSON.parse(text);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch { /* refused below */ }
    throw new Refused("That request could not be read.");
  };

  const answer = async (req, res) => {
    const { pathname, searchParams } = URL.parse(req.url, "http://koala") ?? {};
    if (!pathname) return res.writeHead(400, { "content-type": "text/plain" }).end("Bad address");
    if (!pathname.startsWith("/api/")) {
      const file = files.get(pathname === "/" ? "/index.html" : pathname);
      if (!file || !["GET", "HEAD"].includes(req.method)) return res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return res.writeHead(200, { "content-type": file.type, "cache-control": file.keep }).end(file.bytes);
    }
    // After an answer to a request that was not read to its end, the next one on that connection would wait for the rest.
    const send = (status, value) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...(req.method !== "GET" && !req.complete && { connection: "close" }) }).end(JSON.stringify(value));
    try {
      const from = visitor(req), count = (visits.get(from) ?? 0) + 1;
      visits.set(from, count);
      if (count > PER_MINUTE) return send(429, { error: "Too many requests. Wait a minute." });
      // From Vibed's server, not a browser. Its signature says so, where a browser has its origin.
      if (updates && pathname === "/api/vibed" && req.method === "POST") return (await updates.take(await read(req), req.headers["x-vibed-signature"])) ? send(200, { ok: true }) : send(401, { error: "That signature was not accepted." });
      const table = req.method === "GET" ? reads : req.method === "POST" ? writes : {};
      if (!Object.hasOwn(table, pathname)) return send(404, { error: "Not found" });
      if (req.method === "GET") {
        const value = await reads[pathname](searchParams, req);
        return send(pathname === "/api/health" && !value.ok ? 503 : 200, value);
      }
      // Another website may not act through a visitor's session.
      if (!req.headers.origin || URL.parse(req.headers.origin)?.host !== req.headers.host) return send(403, { error: "This request came from another site." });
      return send(200, await writes[pathname](await body(req), req, res));
    } catch (error) {
      if (error instanceof Refused) return send(error.status ?? 400, { error: error.message });
      log("error", { path: pathname, message: describe(error) });
      return send(502, { error: "Koala could not reach a service it needs. Nothing was sent. Try again." });
    }
  };
  return http.createServer((req, res) => {
    for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
    if (secure) res.setHeader("strict-transport-security", "max-age=31536000");
    answer(req, res).catch((error) => { log("error", { message: describe(error) }); if (!res.headersSent) res.writeHead(500); res.end(); });
  });
}
