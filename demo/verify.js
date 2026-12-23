// Checks a finished run without trusting the agent: ledger chain, kernel audit, and what Odoo really holds.
// Usage: node demo/verify.js <evidence.jsonl> [--html page.html]
import { writeFileSync } from "node:fs";
import { readLedger, verifyLedger } from "../src/evidence.js";
import { odooClient } from "../src/odoo.js";
import { dayOf } from "../src/rules.js";

const [file, flag, page] = process.argv.slice(2), env = process.env;
const rows = readLedger(file), checks = [];
const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
const chain = verifyLedger(rows);
check("Evidence chain intact", chain.ok, chain.ok ? `${chain.records} records` : `broken at record ${chain.brokenAt}`);

const writes = rows.filter((r) => r.kind === "executed" && r.action !== "report.publish");
const covered = writes.every((w) => rows.some((r) => ["allowed", "approved"].includes(r.kind) && r.target === w.target && r.change === w.change && r.at <= w.at));
check("Every write has an earlier decision", covered, `${writes.length} writes`);

const odoo = odooClient({ url: env.AGENTOPS_ODOO_URL, db: env.AGENTOPS_ODOO_DB, apiKey: env.AGENTOPS_ODOO_KEY });
const ids = [...new Set(rows.map((r) => r.target?.match(/^project\.task\/(\d+)$/)?.[1]).filter(Boolean))].map(Number);
const live = new Map(), users = new Map((await odoo.users()).map((u) => [u.id, u.name]));
for (const id of ids) live.set(`project.task/${id}`, await odoo.task(id));
const holds = (r) => {
  const t = live.get(r.target), to = r.change.split(" → ").at(-1);
  return r.action === "task.reschedule" ? dayOf(t.date_deadline) === to : r.action === "task.reassign" ? t.user_ids.map((u) => users.get(u)).join() === to : t.state === "1_canceled";
};
const last = new Map(writes.map((w) => [w.target + w.action, w]));
check("Odoo holds every approved change", [...last.values()].every(holds), `${last.size} read back`);
const stopped = rows.filter((r) => ["denied", "refused"].includes(r.kind));
check("No denied change reached Odoo", stopped.every((r) => !holds(r) || last.has(r.target + r.action)), `${stopped.length} denied or refused`);

if (rows.some((r) => r.kind === "scanned") && rows.some((r) => r.action === "report.publish" && r.kind === "executed")) {
  const report = rows.findIndex((r) => r.action === "report.publish" && r.kind === "executed"), before = rows.slice(0, report);
  const done = new Set(before.filter((r) => ["denied", "refused", "left"].includes(r.kind) || (r.kind === "executed" && r.action === "task.reschedule")).map((r) => r.target));
  const late = before.findLast((r) => r.kind === "scanned").overdue;
  check("Every late task has an outcome", done.size >= late, `${done.size} of ${late}`);
}
if (env.AGENTOPS_AUDIT_TOKEN) {
  const res = await fetch(`${env.AGENTOPS_KERNEL_URL}/audit?limit=500`, { headers: { "X-SOVA-Kernel-Token": env.AGENTOPS_AUDIT_TOKEN } });
  const { events } = await res.json();
  const seen = writes.filter((w) => events.some((e) => e.action === `agentops.${w.action}` && e.target === w.target && e.detail?.change === w.change)).length;
  check("Kernel audit has every write", seen === writes.length, `${seen} of ${writes.length}`);
}
for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}  (${c.detail})`);

if (flag === "--html") {
  const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  const shown = rows.filter((r) => !["resumed", "unfinished", "allowed", "approved"].includes(r.kind));
  writeFileSync(page, `<!doctype html><meta charset="utf-8"><title>Evidence</title><style>
body{background:#0d0f14;color:#e6e8ee;font:22px/1.5 Inter,system-ui;margin:48px 64px}h1{font-size:38px;margin:0 0 24px}
.c{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:16px;margin-bottom:32px}.c div{background:#171a22;padding:18px 20px;border-radius:12px;font-size:19px}
.PASS{color:#54d18c}.FAIL{color:#ff6b6b}td,th{text-align:left;padding:10px 18px 10px 0;border-top:1px solid #262b36;font-size:19px;vertical-align:top}th{color:#8d95a6;font-weight:500}
.denied,.refused{color:#ff8a7a}.executed{color:#54d18c}.approval-requested{color:#f2c14e}code{color:#8d95a6;font-size:16px}</style>
<h1>Evidence of this run</h1><div class="c">${checks.map((c) => `<div><b class="${c.ok ? "PASS" : "FAIL"}">${c.ok ? "PASS" : "FAIL"}</b><br>${c.name}<br><code>${c.detail}</code></div>`).join("")}</div>
<table><tr><th>Time (UTC)<th>Outcome<th>Task<th>Change<th>Policy<th>Hash</tr>${shown.map((r) => `<tr><td>${r.at.slice(11, 19)}<td class="${r.kind}">${r.kind.replace("-", " ")}${r.by === "person" ? " (person)" : ""}<td>${esc(r.title ?? (r.kind === "scanned" ? `${r.open} open, ${r.overdue} overdue` : "Report"))}<td>${esc(r.change)}<td><code>${esc(r.policy)}</code><td><code>${r.hash.slice(0, 10)}</code></tr>`).join("")}</table>`);
}
process.exit(checks.every((c) => c.ok) ? 0 : 1);
