// A small stand-in for the SOVA Kernel, so anyone can run the workflow. Same four endpoints, policies from a file.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

export function miniKernel({ policies, agentToken, approverToken, erpToken }) {
  const approvals = new Map(), audit = [];
  const find = (scope, action) => policies.find((p) => p.action === action && p.scope === scope) ??
    policies.find((p) => p.action === action && p.scope === `${scope.split(":")[0]}:*`) ??
    { id: "default", effect: "approval", reason: "No policy: a person decides" };
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const url = new URL(req.url, "http://x"), token = req.headers["x-sova-kernel-token"];
    const who = token === agentToken ? "agent" : token === approverToken ? "approver" : erpToken && token === erpToken ? "erp" : null;
    const send = (code, body) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (!who) return send(401, { error: "unauthorized" });
    const body = raw ? JSON.parse(raw) : {};
    const log = (action, target, effect, detail) => audit.unshift({ ts: new Date().toISOString(), actor: who, action, target, effect, detail });
    if (req.method === "GET" && url.pathname === "/policy/check") {
      const p = find(url.searchParams.get("scope"), url.searchParams.get("action"));
      log("policy.check", url.searchParams.get("scope"), p.effect, { action: url.searchParams.get("action") });
      return send(200, p);
    }
    if (req.method === "POST" && url.pathname === "/policy/approvals") {
      const id = `appr-${randomBytes(6).toString("hex")}`;
      approvals.set(id, "pending"); log("policy.approval.request", body.scope, "pending", { action: body.action });
      return send(200, { approval_id: id, status: "pending" });
    }
    const m = url.pathname.match(/^\/policy\/approvals\/([^/]+)\/(approve|deny)$/);
    if (req.method === "POST" && m) {
      if (who !== "approver") return send(403, { error: "the agent cannot approve its own request" });
      if (approvals.get(m[1]) !== "pending") return send(404, { status: "not-pending" });
      approvals.set(m[1], m[2]); log(`policy.approval.${m[2]}`, m[1], m[2], {});
      return send(200, { approval_id: m[1], status: m[2] });
    }
    if (url.pathname === "/audit" && req.method === "POST") { log(body.action, body.target, body.effect, body.detail); return send(200, { audited: true }); }
    if (url.pathname === "/audit") return send(200, { events: audit.slice(0, 200) });
    return send(404, { error: "not found" });
  });
  return { server, audit, approvals };
}

if (process.argv[1]?.endsWith("mini-kernel.js")) {
  const { AGENTOPS_KERNEL_TOKEN: agentToken, AGENTOPS_APPROVER_TOKEN: approverToken, AGENTOPS_ERP_TOKEN: erpToken } = process.env;
  if (!agentToken || !approverToken) throw new Error("Set AGENTOPS_KERNEL_TOKEN and AGENTOPS_APPROVER_TOKEN");
  const policies = JSON.parse(readFileSync(new URL("./policies.json", import.meta.url)));
  miniKernel({ policies, agentToken, approverToken, erpToken }).server.listen(19100, "127.0.0.1", () => console.log("mini kernel on 127.0.0.1:19100"));
}
