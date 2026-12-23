import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRoles, names } from "../src/roles.js";
import { ledger } from "../src/evidence.js";

function setup({ effect = () => "allow", profiles = {} } = {}) {
  const all = { can_reschedule: true, can_reassign: true, can_publish: true, can_draft: true, can_raise: true, agent_active: true };
  const P = [["ops", "operations", 1], ["care", "care", 2], ["compliance", "compliance", 3], ["board", "manager", 4]].map(([agent_code, code, id]) => ({ id, name: code, code, user_id: [id, code], agent_code, agent_name: agent_code, ...all, ...profiles[agent_code] }));
  const acts = [], notes = [], made = [], decisions = [], woken = [], log = ledger(join(mkdtempSync(join(tmpdir(), "roles-")), "e.jsonl"));
  const task = { 7: { id: 7, name: "Chairs", project_id: [1, "Orders"], date_deadline: "2026-12-25 15:00:00", description: "n" }, 8: { id: 8, name: "Doors", project_id: [2, "Safety"], date_deadline: "2026-12-13 15:00:00", description: "n" } };
  const odoo = {
    task: async (id) => task[id], note: async (...a) => notes.push(a), projectByName: async () => ({ id: 9 }), createUpdate: async () => [77],
    call: async (model, method, a) => {
      if (model === "sova.role.profile") return P;
      if (model === "sova.decision") { decisions.push(...a.vals_list); return a.vals_list.map((_, i) => i + 1); }
      if (method === "activity_schedule") return void acts.push({ id: acts.length + 1, res_id: a.ids[0], user: a.user_id, summary: a.summary, note: a.note });
      if (method === "action_feedback") return void acts.splice(acts.findIndex((x) => x.id === a.ids[0]), 1);
      const [[, , user], , [, , like]] = a.domain; return acts.filter((x) => x.user === user && x.summary.startsWith(like.slice(0, -1)));
    },
  };
  const kernel = { decide: async (scope, action) => ({ effect: effect(scope, action), policy: "p", reason: "because" }), audit: async () => {} };
  const roles = createRoles({ kernel, odoo, log, findings: { create: async (f) => { made.push(f); return { id: "f1", ref: "SOVA-1" }; } }, wake: async (a) => woken.push(a), today: () => "2026-12-23" });
  const call = async (agentId, toolName, params = {}) => {
    const toolCallId = String(Math.random()), stop = await roles.beforeToolCall({ toolName, params, toolCallId }, { agentId });
    if (stop?.block) return { blocked: stop.blockReason };
    try { return (await roles.tools.find((t) => t.name === toolName).execute(toolCallId, params)).details; } catch (e) { return { error: e.message }; }
  };
  log.add("scanned", {});
  log.add("executed", { action: "task.reschedule", scope: "agentops:customer", target: "project.task/7", title: "Chairs", change: "deadline a → 2026-12-25", why: "w" });
  log.add("denied", { action: "task.reschedule", scope: "agentops:safety", target: "project.task/8", title: "Doors", change: "deadline x → y", policy: "safety", rule: "never" });
  return { call, roles, log, acts, notes, made, decisions, woken };
}
const draft = { task_id: 7, message_ar: "نعتذر عن التأخير. موعد التسليم الجديد هو 25 ديسمبر.", message_en: "Sorry for the delay. The new date is 25 December." };

test("a report hands customer and safety work to the right roles and wakes their agents", async () => {
  const s = setup(); await s.roles.handoff(s.log.rows());
  assert.deepEqual(s.acts.map((a) => [a.res_id, a.user]), [[7, 2], [8, 3]]); assert.deepEqual(s.woken, ["care", "compliance"]);
});
test("a customer draft needs both languages and the real date, promises no money, and is never sent", async () => {
  const s = setup(); await s.roles.handoff(s.log.rows());
  assert.match((await s.call("care", "care_draft_message", { ...draft, message_en: "The new date is 26 December." })).error, /2026-12-25/);
  assert.match((await s.call("care", "care_draft_message", { ...draft, message_ar: "New date 25 December" })).error, /Arabic/);
  assert.match((await s.call("care", "care_draft_message", { ...draft, message_en: draft.message_en + " We offer a 10% discount." })).error, /money/);
  assert.equal(s.notes.length, 0);
  assert.equal((await s.call("care", "care_draft_message", draft)).left, 0); assert.match(s.notes[0][1], /not sent/); assert.equal(s.acts.length, 1);
  assert.ok(names("موعدنا ٢٥ ديسمبر", "2026-12-25", "ar"));
});
test("a paused agent, a missing permission, another role's tool and a denied policy all stop before anything happens", async () => {
  const s = setup({ profiles: { care: { agent_active: false }, compliance: { can_raise: false } } });
  assert.match((await s.call("care", "care_next")).blocked, /paused/);
  assert.match((await s.call("compliance", "grc_raise_finding", { task_id: 8 })).blocked, /may not/);
  assert.match((await s.call("ops", "care_draft_message", draft)).blocked, /another role/);
  assert.match((await s.call("stranger", "ops_scan_overdue")).blocked, /no role/);
  const d = setup({ effect: () => "deny" }); assert.match((await d.call("care", "care_draft_message", draft)).blocked, /Denied by policy/); assert.equal(d.notes.length, 0);
});
test("a finding carries the hash of the refusal that caused it", async () => {
  const s = setup(); await s.roles.handoff(s.log.rows());
  const r = await s.call("compliance", "grc_raise_finding", { task_id: 8, title: "Doors late", description: "d", severity: "high" });
  assert.equal(r.finding, "SOVA-1"); assert.equal(s.made[0].evidence.hash, s.log.rows()[2].hash);
});
test("a board report covers every open point, invents no numbers, and only proposes", async () => {
  const s = setup(), good = { headline: "Late work", summary: "1 change was made.", decisions: [{ point: 1, decision: "Book the inspector", owner_role: "compliance", due: "2026-12-29" }] };
  assert.equal((await s.call("board", "board_facts")).open_points.length, 1);
  assert.match((await s.call("board", "board_publish_report", { ...good, summary: "We saved 45000 riyals." })).error, /45000/);
  assert.match((await s.call("board", "board_publish_report", { ...good, decisions: [{ ...good.decisions[0], due: "2026-12-01" }] })).error, /Due date/);
  assert.equal((await s.call("board", "board_publish_report", good)).proposed_decisions, 1); assert.equal(s.decisions[0].source_task_id, 8);
});
test("a board agent that reads the facts but proposes nothing is reminded once", async () => {
  const s = setup(), sent = [], stop = () => s.roles.afterRun({}, { agentId: "board" }, async (t) => sent.push(t));
  await stop(); assert.equal(sent.length, 0);
  await s.call("board", "board_facts"); await stop(); await stop(); assert.equal(sent.length, 1); assert.match(sent[0], /1 open point/);
  const t = setup(); await t.call("board", "board_facts");
  await t.call("board", "board_publish_report", { headline: "Late work", summary: "One point is open.", decisions: [{ point: 1, decision: "Book the inspection.", owner_role: "compliance", due: "2026-12-24" }] });
  await t.roles.afterRun({}, { agentId: "board" }, async (x) => sent.push(x)); assert.equal(sent.length, 1);
});
test("a board proposal cannot bring back a date the policy refused", async () => {
  const s = setup(), report = (decision, due) => s.call("board", "board_publish_report", { headline: "Late work", summary: "One point is open.", decisions: [{ point: 1, decision, owner_role: "compliance", due }] });
  assert.match((await report("Set the inspection deadline to 2027-02-01.", "2027-02-01")).error, /its date does not move/);
  assert.match((await report("Postpone the inspection.", "2026-12-24")).error, /its date does not move/);
  assert.equal(s.decisions.length, 0); assert.equal((await report("Book the inspector for hall B.", "2026-12-24")).published, true);
});
