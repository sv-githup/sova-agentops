// Sits between OpenClaw and a local model server and logs how long every answer took. When the caller gives up,
// the request is cancelled, so an answer nobody waits for does not keep the model busy.
// node gate/model.js PORT UPSTREAM [LOG]
import http from "node:http";
import { appendFileSync } from "node:fs";
const [port, upstream, file] = process.argv.slice(2), to = new URL(upstream);

http.createServer((req, res) => {
  const start = Date.now();
  const note = (o) => { if (req.method !== "POST") return; const l = JSON.stringify({ at: new Date().toISOString(), path: req.url, ms: Date.now() - start, ...o }); console.log(l); if (file) appendFileSync(file, l + "\n"); };
  const out = http.request({ host: to.hostname, port: to.port, method: req.method, path: req.url, headers: { ...req.headers, host: to.host }, agent: false }, (r) => {
    res.writeHead(r.statusCode, r.headers); r.pipe(res);
    r.on("end", () => note({ status: r.statusCode }));
  });
  out.on("error", (e) => { if (res.writableEnded || res.destroyed) return; note({ error: e.code }); if (!res.headersSent) res.writeHead(502); res.end(); });
  res.on("close", () => { if (!res.writableFinished) { note({ cancelled: true }); out.destroy(); } });
  req.pipe(out);
}).listen(Number(port), "127.0.0.1");
