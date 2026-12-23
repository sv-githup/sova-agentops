// SOVA gate: a small reverse proxy that puts the policy kernel in front of a web app.
// Reading passes through. Every write needs a person, a kernel decision and an audit entry first.
// No decision, no audit entry, or no matching rule means the write does not reach the app.
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";

const READS = new Set(["GET", "HEAD", "OPTIONS"]);
const DROP = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-server", "x-original-host", "forwarded"];

export function classify(app, method, path) {
  for (const r of app.rules) {
    if ((r.method === "*" || r.method.split("|").includes(method)) && new RegExp(r.path).test(path)) return r;
  }
  return { action: "write.unlisted" };
}

const pick = (obj, dotted) => dotted.split(".").reduce((o, k) => o?.[k], obj);

export function createGate(app, { kernel, log = () => {}, approverKey, fetchImpl = fetch, now = Date.now }) {
  const pending = new Map(); // approval id -> request waiting for a person
  const upstream = new URL(app.upstream);
  // An app can have a second server, such as an API behind /api/. "strip" removes the prefix on the way.
  const target = (url) => { const r = (app.routes ?? []).find((x) => url.startsWith(x.prefix)); return r ? { to: new URL(r.upstream), path: r.strip ? url.slice(r.strip.length) || "/" : url } : { to: upstream, path: url }; };

  async function who(req) {
    try {
      const headers = {};
      for (const h of ["cookie", "authorization", "x-api-key"]) if (req.headers[h]) headers[h] = req.headers[h];
      if (!Object.keys(headers).length) return null;
      const r = await fetchImpl((app.whoami.upstream ?? app.upstream) + app.whoami.path, { headers, signal: AbortSignal.timeout(5000), redirect: "manual" });
      if (!r.ok) return null;
      const me = await r.json();
      const name = pick(me, app.whoami.name);
      return name ? { name: String(name), role: String(pick(me, app.whoami.role ?? "") ?? "") } : null;
    } catch { return null; }
  }

  const answer = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  function forward(req, res, body, done = () => {}) {
    const headers = { ...req.headers };
    for (const h of DROP) delete headers[h];
    if (body) { headers["content-length"] = String(body.length); delete headers["transfer-encoding"]; }
    const { to, path: at } = target(req.url), out = http.request({ host: to.hostname, port: to.port, method: req.method, path: at, headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
      done(r.statusCode);
    });
    out.on("error", () => { done(502); if (!res.headersSent) answer(res, 502, { error: "The app did not answer" }); else res.destroy(); });
    res.on("close", () => out.destroy());
    body ? out.end(body) : req.pipe(out);
  }

  const read = (req, max = 10 * 1024 * 1024) => new Promise((ok, no) => {
    const parts = []; let n = 0;
    req.on("data", (c) => { n += c.length; if (n > max) { no(new Error("too large")); req.destroy(); } else parts.push(c); });
    req.on("end", () => ok(Buffer.concat(parts))); req.on("error", no);
  });

  async function approvals(req, res, path) {
    if (!approverKey || req.headers["x-approver-key"] !== approverKey) return answer(res, 403, { error: "Approver key needed" });
    if (req.method === "GET") return answer(res, 200, [...pending.values()].map(({ print, ...p }) => p));
    const m = path.match(/^\/__gate\/approvals\/([\w-]+)\/(approve|deny)$/);
    const p = m && pending.get(m[1]);
    if (!p || p.state !== "waiting") return answer(res, 404, { error: "Nothing waiting under this id" });
    try { await kernel.resolveApproval(p.id, m[2] === "approve"); } catch (e) { return answer(res, 502, { error: e.message }); }
    if (m[2] === "approve") p.state = "approved"; else pending.delete(p.id);
    log({ app: app.name, event: m[2] === "approve" ? "approved" : "denied-by-person", action: p.action, path: p.path, user: p.user, approval: p.id });
    answer(res, 200, { id: p.id, state: m[2] === "approve" ? "approved" : "denied" });
  }

  async function write(req, res, path) {
    const rule = classify(app, req.method, path);
    if (rule.open) return forward(req, res); // sign-in and sign-out: the app checks these itself
    const body = await read(req).catch(() => null);
    if (!body) return res.headersSent || answer(res, 413, { error: "Request too large" });
    const scope = `${app.scope}`, action = rule.action, id = randomUUID().slice(0, 8);
    const user = await who(req);
    const base = { app: app.name, id, action, method: req.method, path, user: user?.name ?? null, role: user?.role ?? null };
    if (!user) { log({ ...base, event: "refused", reason: "no signed-in person" }); return answer(res, 401, { error: "Sign in first" }); }

    // An approval is for this exact request by this person, and is used once.
    const print = createHash("sha256").update([user.name, req.method, req.url, ""].join("\n")).update(body).digest("hex");
    let ok = [...pending.values()].find((p) => p.print === print);
    if (ok && now() - ok.at > 3600_000) { pending.delete(ok.id); ok = undefined; }
    const d = await kernel.decide(scope, action);
    if (d.effect === "deny" || (d.effect !== "allow" && d.effect !== "approval")) {
      log({ ...base, event: "denied", policy: d.policy, reason: d.reason });
      await kernel.audit(`${scope}:${action}`, path, "deny", { user: user.name, policy: d.policy, request: id }).catch(() => {});
      return answer(res, 403, { error: `Blocked by policy: ${d.reason || d.policy}`, policy: d.policy });
    }
    if (d.effect === "approval" && ok?.state !== "approved") {
      if (!ok) {
        try {
          const aid = await kernel.requestApproval(scope, action, `${user.name}: ${req.method} ${path}`);
          ok = { id: aid, state: "waiting", at: now(), print, action, path, method: req.method, user: user.name, reason: d.reason };
          pending.set(aid, ok);
          log({ ...base, event: "approval-requested", policy: d.policy, approval: aid });
        } catch (e) { log({ ...base, event: "refused", reason: e.message }); return answer(res, 503, { error: "No approval could be requested" }); }
      }
      return answer(res, 403, { error: `A person has to approve this first: ${d.reason}`, policy: d.policy, approval: ok.id });
    }
    if (d.effect === "approval") pending.delete(ok.id);
    try { await kernel.audit(`${scope}:${action}`, path, "allow", { user: user.name, policy: d.policy, request: id, approval: ok?.id, sha256: print }); }
    catch (e) { log({ ...base, event: "refused", reason: `audit: ${e.message}` }); return answer(res, 503, { error: "The audit log did not answer, so nothing was changed" }); }
    forward(req, res, body, (status) => log({ ...base, event: "forwarded", policy: d.policy, approval: ok?.id, status }));
  }

  const server = http.createServer((req, res) => {
    const path = req.url.split("?")[0];
    if (path.startsWith("/__gate/approvals")) return void approvals(req, res, path);
    if (READS.has(req.method)) return forward(req, res);
    write(req, res, path).catch(() => res.headersSent || answer(res, 500, { error: "Gate error; nothing was changed" }));
  });
  // A live socket could carry writes the gate cannot see, so only listed ones are joined (e.g. a dev server's reload channel).
  server.on("upgrade", (req, socket, head) => {
    const path = req.url.split("?")[0];
    socket.on("error", () => socket.destroy());
    if (!(app.sockets ?? []).some((x) => new RegExp(x).test(path))) { log({ app: app.name, event: "refused", path, reason: "live socket" }); return void socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); }
    const out = http.request({ host: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers: req.headers });
    out.on("upgrade", (r, up, first) => {
      up.on("error", () => socket.destroy()); socket.on("close", () => up.destroy()); up.on("close", () => socket.destroy());
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
      if (first.length) socket.write(first); if (head.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    out.on("response", () => socket.destroy()); out.on("error", () => socket.destroy()); out.end();
  });
  return server;
}
