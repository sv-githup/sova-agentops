import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { join } from "node:path";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { createAgentOps } from "./agentops.js";
import { createRoles } from "./roles.js";
import { createFinance } from "./finance.js";
import { ledger } from "./evidence.js";
import { kernelClient } from "./kernel.js";
import { odooClient } from "./odoo.js";
import { findingsClient } from "./findings.js";
import { tracer } from "./trace.js";
import { observer } from "./observe.js";

export default definePluginEntry({
  id: "sova-agentops",
  name: "SOVA AgentOps",
  description: "Recover overdue work in Odoo under a policy kernel.",
  register(api) {
    const cfg = api.pluginConfig ?? {};
    const env = process.env;
    const stateDir = cfg.stateDir ?? join(homedir(), ".sova-agentops"), trace = cfg.trace ? tracer(stateDir) : null;
    const kernel = { url: env.AGENTOPS_KERNEL_URL, agentToken: env.AGENTOPS_KERNEL_TOKEN, approverToken: env.AGENTOPS_APPROVER_TOKEN, fetchImpl: trace?.kernel };
    const odoo = { url: env.AGENTOPS_ODOO_URL, db: env.AGENTOPS_ODOO_DB, apiKey: env.AGENTOPS_ODOO_KEY, fetchImpl: trace?.odoo };
    const wake = async (agentId) => {
      const res = await fetch(`${env.AGENTOPS_GATEWAY_URL}/hooks/agent`, {
        method: "POST", headers: { authorization: `Bearer ${env.AGENTOPS_HOOK_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ agentId, name: "Work handed over", message: "New work was handed over to your role. Handle every waiting item.", deliver: false }),
      });
      if (!res.ok) throw new Error(`hooks/agent answered ${res.status}`);
    };
    const system = api.runtime?.system;
    // Every run of every agent as a trace in Langfuse, if one is set. A failure here never stops an agent.
    const watch = env.LANGFUSE_URL && observer({
      url: env.LANGFUSE_URL, publicKey: env.LANGFUSE_PUBLIC_KEY, secretKey: env.LANGFUSE_SECRET_KEY,
      person: async (agent) => (await odooClient(odoo).call("sova.role.profile", "search_read", { domain: [["agent_code", "=", agent]], fields: ["user_id"] }))[0]?.user_id[1],
    });
    const follow = (ctx) => async (text, idempotencyKey) => {
      const to = { agentId: ctx.agentId, sessionKey: ctx.sessionKey };
      const expectedTarget = await system.captureSessionEventTarget(to.agentId, to.sessionKey);
      const admitted = await system.enqueueSessionEvent(text, { ...to, expectedTarget, idempotencyKey, presentation: "internal" }).accepted;
      if (!admitted.ok) throw new Error(admitted.error);
    };
    if (watch) {
      api.on("after_tool_call", (event, ctx) => watch.tool(event, ctx));
      api.on("llm_output", (event) => watch.model(event));
      api.on("agent_end", (event, ctx) => watch.end(event, ctx).catch((e) => api.logger?.warn?.(`trace not sent: ${e.message}`)));
    }
    // Workflow 2: supplier payments. One rule for people and agents, checked here and again inside the ERP.
    if (cfg.workflow === "payments") {
      const finance = createFinance({ kernel: kernelClient(kernel), odoo: odooClient(odoo), log: ledger(join(stateDir, "evidence.jsonl")), wake, reportProject: cfg.reportProject,
        findings: findingsClient({ url: env.AGENTOPS_GRC_URL, token: env.AGENTOPS_GRC_TOKEN, assessment: env.AGENTOPS_GRC_ASSESSMENT }) });
      const guide = readFileSync(new URL("../skills/payment-run/SKILL.md", import.meta.url), "utf8").split("---\n").slice(2).join("---\n");
      for (const tool of finance.tools) api.registerTool(tool, { name: tool.name, ...(tool.name === "pay_next" ? { promptGuidance: guide } : {}) });
      api.on("before_tool_call", finance.beforeToolCall, { priority: 100 });
      api.on("agent_end", (event, ctx) => finance.afterRun(event, ctx, follow(ctx)));
      return;
    }
    const ops = createAgentOps({
      agentId: cfg.agentId ?? "ops",
      stateDir,
      team: cfg.team,
      projectClass: cfg.projectClass ?? {},
      reportProject: cfg.reportProject ?? "Operations Control",
      kernel, odoo,
      lessons: cfg.roles ? async () => (await odooClient(odoo).call("sova.lesson", "search_read", { domain: [["role_id.code", "=", "operations"]], fields: ["name"] })).map((l) => l.name) : undefined,
    });
    // The playbook has one source, the skill file. It rides along with the first tool, so small models see it too.
    const playbook = readFileSync(new URL("../skills/ops-review/SKILL.md", import.meta.url), "utf8").split("---\n").slice(2).join("---\n");
    // With role profiles in Odoo, three more agents work next to the operations agent, and each one is bound to its role.
    const roles = cfg.roles && createRoles({
      kernel: kernelClient(kernel), odoo: odooClient(odoo), log: ops.log,
      findings: findingsClient({ url: env.AGENTOPS_GRC_URL, token: env.AGENTOPS_GRC_TOKEN, assessment: env.AGENTOPS_GRC_ASSESSMENT }),
      wake,
    });
    if (roles) {
      const publish = ops.tools.find((t) => t.name === "ops_publish_report"), run = publish.execute;
      publish.execute = async (id, params) => {
        const from = ops.log.rows().findLastIndex((x) => x.kind === "scanned"), out = await run(id, params);
        const handed_over = await roles.handoff(ops.log.rows().slice(from));
        const details = { ...out.details, handed_over };
        return { content: [{ type: "text", text: JSON.stringify(details) }], details };
      };
      for (const tool of roles.tools) api.registerTool(tool, { name: tool.name });
      api.on("before_tool_call", roles.beforeToolCall, { priority: 200 });
    }
    for (const tool of ops.tools) {
      api.registerTool(tool, { name: tool.name, ...(tool.name === "ops_scan_overdue" ? { promptGuidance: playbook } : {}) });
    }
    api.on("before_tool_call", (event, ctx) => {
      trace?.add("openclaw", `before_tool_call ${event.toolName}`, { params: event.params });
      return ops.beforeToolCall(event, ctx);
    }, { priority: 100 });
    api.on("agent_end", async (event, ctx) => {
      const followUp = follow(ctx);
      await ops.afterRun(event, ctx, followUp);
      await roles?.afterRun(event, ctx, followUp);
    });
  },
});
