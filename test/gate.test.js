import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createGate } from "../gate/gate.js";

async function setup(effect, over = {}) {
  const hits = [], audits = [], log = []; let n = 0;
  const up = http.createServer((q, s) => {
    if (q.url === "/me") { s.writeHead(q.headers.cookie === "s=1" ? 200 : 401); return s.end(JSON.stringify({ user: { username: "sara", role: "operator" } })); }
    let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { hits.push([q.method, q.url, b]); s.end("{}"); });
  });
  await new Promise((r) => up.listen(0, "127.0.0.1", r));
  const kernel = { decide: async () => ({ effect, policy: "p", reason: "because" }), requestApproval: async () => `a${++n}`, resolveApproval: async () => {}, audit: async (...a) => { audits.push(a); }, ...over };
  const gate = createGate({ name: "t", scope: "agentops:t", upstream: `http://127.0.0.1:${up.address().port}`, whoami: { path: "/me", name: "user.username", role: "user.role" },
    rules: [{ method: "POST", path: "^/login$", open: true }, { method: "POST", path: "^/tasks$", action: "task.create" }] }, { kernel, log: (e) => log.push(e), approverKey: "k" });
  await new Promise((r) => gate.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${gate.address().port}`;
  const send = (method, path, body, headers = { cookie: "s=1" }) => fetch(base + path, { method, headers, body });
  return { hits, audits, log, send, stop: () => { gate.closeAllConnections(); gate.close(); up.closeAllConnections(); up.close(); } };
}

test("reads and sign-in pass, an allowed write is audited first", async () => {
  const t = await setup("allow");
  assert.equal((await t.send("GET", "/x", undefined, {})).status, 200);
  assert.equal((await t.send("POST", "/login", "u", {})).status, 200);
  assert.equal((await t.send("POST", "/tasks", "one")).status, 200);
  assert.deepEqual(t.hits.at(-1), ["POST", "/tasks", "one"]);
  assert.equal(t.audits[0][3].user, "sara");
  t.stop();
});
test("denied, unsigned and unaudited writes never reach the app", async () => {
  const d = await setup("deny"); assert.equal((await d.send("POST", "/tasks", "x")).status, 403); assert.equal(d.hits.length, 0); d.stop();
  const u = await setup("allow"); assert.equal((await u.send("POST", "/tasks", "x", {})).status, 401); assert.equal(u.hits.length, 0); u.stop();
  const a = await setup("allow", { audit: async () => { throw new Error("down"); } }); assert.equal((await a.send("POST", "/tasks", "x")).status, 503); assert.equal(a.hits.length, 0); a.stop();
  const n = await setup("maybe"); assert.equal((await n.send("POST", "/tasks", "x")).status, 403); assert.equal(n.hits.length, 0); n.stop();
});
test("an unlisted write asks the kernel under its own name", async () => {
  let asked; const t = await setup("deny", { decide: async (s, a) => { asked = a; return { effect: "deny", policy: "p", reason: "" }; } });
  await t.send("DELETE", "/anything"); assert.equal(asked, "write.unlisted"); t.stop();
});
test("an approval covers one exact request, once", async () => {
  const t = await setup("approval"), key = { "x-approver-key": "k" };
  const first = await (await t.send("POST", "/tasks", "x")).json(); assert.equal(first.approval, "a1");
  assert.equal((await t.send("POST", "/__gate/approvals/a1/approve")).status, 403, "a user cannot approve");
  assert.equal((await t.send("POST", "/__gate/approvals/a1/approve", undefined, key)).status, 200);
  assert.equal((await t.send("POST", "/tasks", "changed")).status, 403);
  assert.equal((await t.send("POST", "/tasks", "x")).status, 200);
  assert.equal((await t.send("POST", "/tasks", "x")).status, 403);
  assert.equal(t.hits.length, 1); t.stop();
});
