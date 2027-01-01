// Puts the website's server under load on this computer, never on the live site:
//
//   node tests/load.mjs
//
// The limits below were set before the first run. The services Koala asks, such
// as Solana, are pretend and take 50 ms to answer, so this measures the server
// itself. It runs in its own process, as it does on the host.
import { fork } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";

const LIMITS = { expectedP95: 300, busyP95: 1000, duringAttackP95: 1000, memoryMb: 200 };

if (process.argv[2] === "server") {
  const { website } = await import("../app/http.mjs");
  const { signIn } = await import("../app/signin.mjs");
  const slow = async () => { await new Promise((done) => setTimeout(done, 50)); return { usdc: 1, gas: true }; };
  const server = website({ app: { balance: slow, submit: slow }, about: { ok: true }, vaultView: slow, behindProxy: true, signin: signIn(), root: fileURLToPath(new URL("../../web", import.meta.url)) });
  server.listen(0, "127.0.0.1", () => process.send({ port: server.address().port }));
  process.on("message", () => process.send({ memory: process.memoryUsage().rss / 1e6 }));
} else {
  const child = fork(fileURLToPath(import.meta.url), ["server"]), hear = () => new Promise((done) => child.once("message", done));
  const { port } = await hear();
  const memory = async () => { const answer = hear(); child.send("memory"); return (await answer).memory; };
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2000 });
  let bad = 0;
  const check = (name, ok, more) => { if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", name, more); };
  const ask = (path, { from = "203.0.113.1", body, headers = {} } = {}) => new Promise((done) => {
    const began = performance.now(), end = (status) => done({ status, ms: performance.now() - began });
    http.request({ port, path, agent, method: body ? "POST" : "GET", headers: { host: "koala.test", "x-real-ip": from, ...(body && { origin: "https://koala.test" }), ...headers } }, (res) => { res.resume(); res.on("end", () => end(res.statusCode)).on("error", () => end(0)); }).on("error", () => end(0)).end(body);
  });
  const p95 = (all) => Math.round(all.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(all.length * 0.95)]);
  const ip = (n) => `198.51.${n >> 8}.${n & 255}`;
  // What a browser asks for when a person opens Koala and looks at a vault.
  const person = async (n) => {
    const all = await Promise.all(["/", "/style.css", "/app.js", "/live.js", "/money.js", "/wallets.js", "/fonts/schibsted-grotesk-latin-wght-normal.woff2", "/api/about"].map((path) => ask(path, { from: ip(n) })));
    for (let i = 0; i < 10; i++) all.push(await ask(i % 2 ? "/api/vault?address=x" : "/api/balance?chain=6&address=x", { from: ip(n) }));
    return all;
  };
  const crowd = async (size) => { const began = performance.now(), all = (await Promise.all(Array.from({ length: size }, (_, n) => person(n)))).flat(); return { all, rate: Math.round(all.length / (performance.now() - began) * 1000) }; };
  const wrong = (all) => all.filter((r) => r.status !== 200).length;

  const few = await crowd(50);
  check("50 people at once", !wrong(few.all) && p95(few.all) < LIMITS.expectedP95, `${few.all.length} requests, ${wrong(few.all)} failed, 95% within ${p95(few.all)} ms (limit ${LIMITS.expectedP95}), ${few.rate} a second`);
  const many = await crowd(500);
  check("500 people at once", !wrong(many.all) && p95(many.all) < LIMITS.busyP95, `${many.all.length} requests, ${wrong(many.all)} failed, 95% within ${p95(many.all)} ms (limit ${LIMITS.busyP95}), ${many.rate} a second`);

  // One visitor floods the site while fifty others use it.
  const flood = Promise.all(Array.from({ length: 5000 }, () => ask("/api/about", { from: "203.0.113.66" })));
  const others = await Promise.all(Array.from({ length: 50 }, (_, n) => ask("/api/vault?address=x", { from: ip(1000 + n) })));
  const flooded = await flood, let_ = flooded.filter((r) => r.status === 200).length;
  check("a flood from one visitor is cut off", let_ <= 240 && flooded.every((r) => [200, 429].includes(r.status)), `${let_} of 5000 answered, the rest refused`);
  check("the others are served during it", !wrong(others) && p95(others) < LIMITS.duringAttackP95, `${wrong(others)} failed, 95% within ${p95(others)} ms (limit ${LIMITS.duringAttackP95})`);

  // A thousand connections that start a request and never finish it.
  const stuck = await Promise.all(Array.from({ length: 1000 }, () => new Promise((done) => { const s = net.connect(port, "127.0.0.1", () => { s.write("POST /api/submit HTTP/1.1\r\nHost: koala.test\r\nOrigin: https://koala.test\r\nContent-Length: 9000\r\n\r\n{"); done(s); }); s.on("error", () => done(s)); })));
  const meanwhile = await Promise.all(Array.from({ length: 50 }, (_, n) => ask("/", { from: ip(2000 + n) })));
  check("1000 stuck connections do not block others", !wrong(meanwhile) && p95(meanwhile) < LIMITS.duringAttackP95, `${wrong(meanwhile)} failed, 95% within ${p95(meanwhile)} ms`);
  for (const s of stuck) s.destroy();

  // 200 requests of 2 MB each. The server stops reading at 10 KB, so it may hang up first.
  const big = "x".repeat(2_000_000), huge = await Promise.all(Array.from({ length: 200 }, (_, n) => ask("/api/submit", { from: ip(3000 + n), body: big })));
  check("oversized requests are refused", huge.every((r) => r.status === 400 || r.status === 0), `${huge.filter((r) => r.status === 200).length} accepted of 200`);
  const after = await crowd(50), used = Math.round(await memory());
  check("it is as quick afterwards", !wrong(after.all) && p95(after.all) < LIMITS.expectedP95, `95% within ${p95(after.all)} ms`);
  check("memory stays small", used < LIMITS.memoryMb, `${used} MB (limit ${LIMITS.memoryMb})`);
  console.log(bad ? `${bad} failed` : "all passed");
  child.kill(); process.exit(bad ? 1 : 0);
}
