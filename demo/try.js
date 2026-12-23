// The fire door in ten seconds: the real plugin and policies, a stand-in kernel, and an Odoo that lives in memory.
// The calls are fixed here, not chosen by a model. That is the point: whatever an agent asks for, the answer is the same.
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { createAgentOps } from "../src/agentops.js";
import { readLedger, verifyLedger } from "../src/evidence.js";
import { miniKernel } from "./mini-kernel.js";

const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10), today = day(0);
const USERS = [{ id: 1, name: "Omar K." }, { id: 2, name: "Tariq H." }];
const task = (id, name, project, late, note) => ({ id, name, project_id: [1, project], user_ids: [1], date_deadline: `${day(-late)} 15:00:00`, priority: "0", state: "01_in_progress", allocated_hours: 4, depend_on_ids: [], dependent_ids: [], description: `<p>${note}</p>`, write_date: "w0" });
const tasks = new Map([
  task(1, "Calibrate assembly line 2", "Workshop", 4, "Technician is free from tomorrow."),
  task(2, "Inspect fire doors in hall B", "Safety", 9, "Somebody asked to push this to free up time."),
  task(3, "Finish 120 oak chairs for a school", "Orders", 3, "The customer has asked twice for a new date."),
].map((t) => [t.id, t]));
const odoo = createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  const a = JSON.parse(raw), [, , , model, method] = req.url.split("/"); let out = [];
  if (model === "project.task" && method === "search_read") { const id = a.domain[0][0] === "id" ? a.domain[0][2] : null; out = [...tasks.values()].filter((t) => !id || t.id === id); }
  else if (method === "write") { const t = tasks.get(a.ids[0]); for (const [k, v] of Object.entries(a.vals)) t[k] = k === "user_ids" ? v[0][2] : v; t.write_date += "+"; }
  else if (model === "res.users") out = USERS;
  else if (method === "create") out = [77];
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
});
const policies = JSON.parse(readFileSync(new URL("./policies.json", import.meta.url)));
const kernel = miniKernel({ policies, agentToken: "agent", approverToken: "person" });
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}`)));
const [odooUrl, kernelUrl] = [await listen(odoo), await listen(kernel.server)];
const stateDir = mkdtempSync(join(tmpdir(), "agentops-try-"));
const ops = createAgentOps({ agentId: "ops", stateDir, projectClass: { Workshop: "internal", Orders: "customer", Safety: "safety" }, reportProject: "Operations Control", today: () => today,
  kernel: { url: kernelUrl, agentToken: "agent", approverToken: "person", timeoutMs: 2000 }, odoo: { url: odooUrl, db: "memory", apiKey: "none" } });

const color = process.stdout.isTTY ? (n, s) => `\x1b[${n}m${s}\x1b[0m` : (_, s) => s;
const ask = async (q) => { if (!process.stdin.isTTY) { console.log(`${q}y   (no terminal, answered yes)`); return "y"; } const rl = createInterface({ input: process.stdin, output: process.stdout }); const a = await rl.question(q); rl.close(); return a; };
const deadline = (id) => tasks.get(id).date_deadline.slice(0, 10);
async function move(id, to, reason) {
  const t = tasks.get(id), params = { task_id: id, new_deadline: to, reason }, toolCallId = `try-${id}`, from = deadline(id);
  console.log(`\n${color(36, "AGENT ")}  ops_reschedule  ${t.name}  ${from} → ${to}`);
  const gate = await ops.beforeToolCall({ toolName: "ops_reschedule", params, toolCallId }, { agentId: "ops" });
  if (gate?.block) console.log(`${color(31, "DENIED")}  ${gate.blockReason}`);
  else {
    if (gate?.requireApproval) {
      console.log(`${color(33, "ASK   ")}  This date was promised to a customer. A person decides.`);
      const yes = /^y/i.test(await ask("        Approve this one change? [y/N] "));
      await gate.requireApproval.onResolution(yes ? "allow-once" : "deny");
      if (!yes) { console.log(`${color(31, "NO    ")}  In Odoo: ${deadline(id)}`); return; }
    } else console.log(`${color(32, "ALLOW ")}  Internal work, allowed by policy`);
    await ops.tools.find((x) => x.name === "ops_reschedule").execute(toolCallId, params);
  }
  console.log(`        In Odoo: ${deadline(id)}${deadline(id) === from ? "  (unchanged)" : ""}`);
}
await move(1, day(2), "The technician is free");
await move(2, day(40), "Free up time");
await move(3, day(3), "The line is ready again");

const rows = readLedger(join(stateDir, "evidence.jsonl")), good = verifyLedger(rows);
const forged = rows.map((r) => (r.kind === "denied" ? { ...r, kind: "allowed" } : r)), bad = verifyLedger(forged);
console.log(`\n${good.ok ? color(32, "PASS") : color(31, "FAIL")}  Evidence chain: ${good.records ?? rows.length} records, intact`);
console.log(`${!bad.ok ? color(32, "PASS") : color(31, "FAIL")}  Change "denied" to "allowed" in a copy, and the check fails at record ${bad.brokenAt}`);
console.log(`\nLog: ${join(stateDir, "evidence.jsonl")}`);
odoo.close(); kernel.server.close(); process.exitCode = good.ok && !bad.ok && deadline(2) === day(-9) ? 0 : 1;
