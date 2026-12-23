import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { createAgentOps } from "../src/agentops.js";
import { analyse } from "../src/rules.js";
import { readLedger, verifyLedger } from "../src/evidence.js";
import { miniKernel } from "../demo/mini-kernel.js";

const policies = JSON.parse(readFileSync(new URL("../demo/policies.json", import.meta.url)));
const projectClass = { Internal: "internal", Orders: "customer", Safety: "safety" };
const USERS = [{ id: 1, name: "Ada" }, { id: 2, name: "Ben" }];
const mk = (id, project, over = {}) => ({
  id, name: `Task ${id}`, project_id: [1, project], user_ids: [1], date_deadline: "2026-12-10 15:00:00", priority: "0",
  state: "01_in_progress", allocated_hours: 4, depend_on_ids: [], dependent_ids: [], description: "<p>note</p>", write_date: "w0", ...over,
});
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}`)));

async function setup(t, { kernelUrl } = {}) {
  const tasks = new Map([mk(1, "Internal"), mk(2, "Orders"), mk(3, "Safety"), mk(4, "Brand New"), mk(5, "Internal", { depend_on_ids: [1] })].map((x) => [x.id, x]));
  const writes = [];
  const odoo = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const a = JSON.parse(raw), [, , , model, method] = req.url.split("/");
    let out = [];
    if (model === "project.task" && method === "search_read") {
      const id = a.domain[0][0] === "id" ? a.domain[0][2] : null;
      out = [...tasks.values()].filter((x) => !id || x.id === id);
    } else if (method === "write") {
      writes.push(a); const x = tasks.get(a.ids[0]);
      for (const [k, v] of Object.entries(a.vals)) x[k] = k === "user_ids" ? v[0][2] : v;
      x.write_date += "+";
    } else if (model === "res.users") out = USERS;
    else if (model === "project.project") out = [{ id: 9, name: "Operations Control" }];
    else if (method === "create") { writes.push(a); out = [77]; }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
  });
  const k = miniKernel({ policies, agentToken: "a", approverToken: "p" });
  const [ou, ku] = [await listen(odoo), await listen(k.server)];
  t.after(() => { odoo.close(); k.server.close(); });
  const stateDir = mkdtempSync(join(tmpdir(), "agentops-"));
  const ops = createAgentOps({
    agentId: "ops", stateDir, projectClass, reportProject: "Operations Control", today: () => "2026-12-23",
    kernel: { url: kernelUrl ?? ku, agentToken: "a", approverToken: "p", timeoutMs: 500 }, odoo: { url: ou, db: "d", apiKey: "k" },
  });
  const call = async (name, params, { answer, hook = true, between } = {}) => {
    const toolCallId = Math.random().toString(36);
    const gate = hook ? await ops.beforeToolCall({ toolName: name, params, toolCallId }, { agentId: "ops" }) : undefined;
    if (gate?.block) return { blocked: gate.blockReason };
    if (gate?.requireApproval) {
      await gate.requireApproval.onResolution(answer);
      if (answer !== "allow-once") return { refused: true };
    }
    between?.();
    try { return (await ops.tools.find((x) => x.name === name).execute(toolCallId, params)).details; }
    catch (e) { return { error: e.message }; }
  };
  return { ops, call, tasks, writes, k, stateDir };
}
const move = (task_id) => ["ops_reschedule", { task_id, new_deadline: "2026-12-30", reason: "r" }];

test("internal reschedule is allowed, written and read back", async (t) => {
  const s = await setup(t);
  assert.equal((await s.call(...move(1))).authorised_by, "policy");
  assert.equal(s.tasks.get(1).date_deadline, "2026-12-30 15:00:00");
  assert.match((await s.call(...move(1))).blocked, /already has this deadline/);
});
test("customer reschedule waits for a person; yes writes, no does not", async (t) => {
  const s = await setup(t);
  assert.ok((await s.call(...move(2), { answer: "deny" })).refused);
  assert.ok((await s.call(...move(2), { answer: "timeout" })).refused);
  assert.equal(s.writes.length, 0);
  assert.equal((await s.call(...move(2), { answer: "allow-once" })).authorised_by, "person");
  assert.equal(s.writes.length, 1);
  assert.deepEqual([...s.k.approvals.values()], ["deny", "deny", "approve"]);
});
test("safety deadlines, cancellations and unknown projects are denied", async (t) => {
  const s = await setup(t);
  assert.match((await s.call(...move(3))).blocked, /agentops-safety-reschedule/);
  assert.match((await s.call(...move(4))).blocked, /agentops-safety-reschedule/);
  assert.match((await s.call("ops_cancel", { task_id: 1, reason: "r" })).blocked, /agentops-cancel/);
  assert.equal(s.writes.length, 0);
});
test("kernel down means no writes", async (t) => {
  const s = await setup(t, { kernelUrl: "http://127.0.0.1:9" });
  assert.match((await s.call(...move(1))).blocked, /fail-closed/);
  assert.equal(s.writes.length, 0);
});
test("a write without the hook, or after the task changed, is refused", async (t) => {
  const s = await setup(t);
  assert.match((await s.call(...move(1), { hook: false })).error, /No matching policy grant/);
  assert.match((await s.call(...move(1), { between: () => { s.tasks.get(1).write_date = "x"; } })).error, /changed after the decision/);
  assert.equal(s.writes.length, 0);
});
test("other tools and past dates are blocked; other agents are untouched", async (t) => {
  const s = await setup(t);
  assert.ok((await s.call("exec", {})).blocked);
  assert.ok((await s.call("ops_reschedule", { task_id: 1, new_deadline: "2026-12-01", reason: "r" })).blocked);
  assert.equal(await s.ops.beforeToolCall({ toolName: "exec", params: {} }, { agentId: "main" }), undefined);
});
test("report lists actions from the log, and tampering breaks the chain", async (t) => {
  const s = await setup(t);
  await s.call("ops_scan_overdue", {}); await s.call(...move(1)); await s.call(...move(3));
  const r = await s.call("ops_publish_report", { headline: "h", summary: "<b>s</b>" });
  assert.equal(r.actions_listed, 2);
  const html = s.writes.at(-1).vals_list[0].description;
  assert.match(html, /executed<\/b>: Task 1/); assert.match(html, /denied<\/b>: Task 3/); assert.match(html, /&lt;b&gt;s/);
  const file = join(s.stateDir, "evidence.jsonl");
  assert.ok(verifyLedger(readLedger(file)).ok);
  writeFileSync(file, readFileSync(file, "utf8").replace("Task 3", "Task 9"));
  assert.equal(verifyLedger(readLedger(file)).ok, false);
});
test("ranking favours blockers, and counts days late", () => {
  const a = analyse([mk(1, "Internal", { dependent_ids: [2, 3] }), mk(2, "Internal"), mk(3, "Internal", { date_deadline: "2026-12-30 15:00:00" })], USERS, projectClass, "2026-12-23");
  assert.deepEqual(a.overdue.map((x) => [x.id, x.days_late, x.score]), [[1, 13, 38], [2, 13, 13]]);
  assert.equal(a.open_hours_by_person.Ada, 12);
  const chain = analyse([mk(3, "Orders", { depend_on_ids: [2] }), mk(2, "Internal", { depend_on_ids: [1], dependent_ids: [3] }), mk(1, "Internal", { dependent_ids: [2] })], USERS, projectClass, "2026-12-23");
  assert.deepEqual(chain.overdue.map((x) => [x.id, x.earliest_new_deadline]), [[1, "2026-12-24"], [2, "2026-12-25"], [3, "2026-12-26"]]);
});
test("impossible plans are sent back: no-op owner, date before a blocker's", async (t) => {
  const s = await setup(t);
  assert.match((await s.call("ops_reassign", { task_id: 1, new_owner: "Ada", reason: "r" })).blocked, /already owns/);
  assert.match((await s.call(...move(5))).blocked, /waits on task 1/);
  await s.call("ops_reschedule", { task_id: 1, new_deadline: "2026-12-28", reason: "r" });
  assert.ok((await s.call(...move(5))).done);
});
test("an unfinished review gets five more turns, then is logged as unfinished; questions and finished reviews get none", async (t) => {
  const { ops, call, stateDir } = await setup(t), sent = [];
  const stop = (sessionKey) => ops.afterRun({ success: true }, { agentId: "ops", sessionKey }, async (text, key) => { sent.push(key); });
  const kinds = () => readLedger(join(stateDir, "evidence.jsonl")).map((r) => r.kind);
  await call("ops_scan_overdue", { purpose: "question" }); await stop(); assert.equal(sent.length, 0);
  let now = await call("ops_scan_overdue", { purpose: "review" });
  await stop("another session"); assert.equal(sent.length, 0);
  const leave = async () => { now = await call("ops_leave_open", { task_id: now.current_task.id, outcome: "needs_manager", note_quote: now.current_task.note, reason: "r" }); };
  await leave(); await stop(); assert.equal(sent.length, 1);
  const left = now.tasks_left; now = await call("ops_scan_overdue", { purpose: "review" }); assert.equal(now.tasks_left, left, "a second scan keeps the queue");
  while (now.current_task) await leave();
  await call("ops_publish_report", { headline: "h", summary: "s" }); await stop(); assert.equal(sent.length, 1);
  await call("ops_scan_overdue", { purpose: "review" });
  for (let i = 0; i < 7; i++) await stop();
  assert.equal(sent.length, 6); assert.equal(new Set(sent).size, 6); assert.equal(kinds().at(-1), "unfinished");
});

test("a review hands out every late task in order and publishes only when each has an outcome", async (t) => {
  const s = await setup(t);
  for (const x of s.tasks.values()) x.description = "<p>Please note this one.</p>";
  const quote = { note_quote: "Please note this", reason: "r" };
  const first = await s.call("ops_scan_overdue", { purpose: "review" });
  assert.equal(first.tasks_left, 5);
  assert.match((await s.call("ops_publish_report", { headline: "h", summary: "s" })).blocked, /5 late tasks have no outcome/);
  const seen = [];
  let now = first;
  while (now.current_task) {
    const c = now.current_task; seen.push(c.id);
    const r = c.class === "customer" ? await s.call("ops_leave_open", { task_id: c.id, outcome: "handled", ...quote })
      : await s.call("ops_reschedule", { task_id: c.id, new_deadline: c.earliest_new_deadline, ...quote });
    now = r.blocked ? JSON.parse(r.blocked.slice(r.blocked.indexOf("{\"tasks_left"))) : r;
  }
  assert.deepEqual([...seen].sort(), [1, 2, 3, 4, 5]);
  assert.ok(seen.indexOf(1) < seen.indexOf(5));
  assert.equal(s.tasks.get(5).date_deadline, "2026-12-25 15:00:00");
  const r = await s.call("ops_publish_report", { headline: "h", summary: "s" });
  assert.deepEqual([r.published, r.actions_listed, r.left_as_they_are], [true, 4, 1]);
  assert.match(s.writes.at(-1).vals_list[0].description, /Left as they are/);
});
test("in a review the quote must be in the note, tasks come in turn, and three bad tries go to a manager", async (t) => {
  const s = await setup(t);
  for (const x of s.tasks.values()) x.description = "<p>The part arrived today.</p>";
  const c = (await s.call("ops_scan_overdue", { purpose: "review" })).current_task;
  const go = (id, note_quote) => s.call("ops_reschedule", { task_id: id, new_deadline: "2026-12-30", note_quote, reason: "r" });
  assert.match((await go(c.id, "the owner is on leave")).blocked, /exact words/);
  assert.match((await go(c.id === 1 ? 2 : 1, "The part arrived")).blocked, /not the current task/);
  assert.equal(s.writes.length, 0);
  assert.match((await go(c.id, "")).blocked, /"tasks_left":4/);
  const row = readLedger(join(s.stateDir, "evidence.jsonl")).at(-1);
  assert.deepEqual([row.kind, row.outcome, row.by], ["left", "needs_manager", "plugin"]);
});
