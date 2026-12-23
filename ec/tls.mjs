// A local HTTPS front door for the SOVA-EC demo (its sign-in needs HTTPS). Loopback only.
// Every request then goes through the policy gate when EC_UPSTREAM points at it.
import https from "node:https"; import http from "node:http"; import { readFileSync } from "node:fs";
const up = new URL(process.env.EC_UPSTREAM), dir = process.env.EC_CERTS;
const opt = (q) => ({ host: up.hostname, port: up.port, method: q.method, path: q.url, headers: q.headers });
const srv = https.createServer({ key: readFileSync(`${dir}/key.pem`), cert: readFileSync(`${dir}/cert.pem`) }, (q, r) => {
  const u = http.request(opt(q), (a) => { r.writeHead(a.statusCode, a.headers); a.pipe(r); });
  u.on("error", () => { if (!r.headersSent) r.writeHead(502); r.end(); }); r.on("close", () => u.destroy()); q.pipe(u);
});
srv.on("upgrade", (q, s, head) => { const u = http.request(opt(q)); u.on("upgrade", (a, us, h) => { s.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(a.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`); if (h.length) s.write(h); us.write(head); us.pipe(s).pipe(us); const x = () => { s.destroy(); us.destroy(); }; s.on("error", x); us.on("error", x); }); u.on("error", () => s.destroy()); u.on("response", () => s.destroy()); u.end(); });
srv.listen(Number(process.env.EC_PORT), "127.0.0.1");
