import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createFinance } from "../src/finance.js";
import { ledger } from "../src/evidence.js";

const RULES = { "agentops:pay-routine": "allow", "agentops:pay-large": "approval", "agentops:pay-new-account": "deny", "agentops:pay-unmatched": "deny" };
const bill = (id, o = {}) => ({ id, bill: `BILL/${id}`, supplier: `Supplier ${id}`, supplier_reference: `REF-${id}`, amount: 1000, currency: "SAR", class: "routine", order: "P1", lines: [], account_on_bill: "SA10 1111", verified_account: "SA10 1111", note: "", hold: "", write_date: "1", paid: false, contact_on_file: "accounts@supplier.example", ...o });
function setup(list, { active = true, kernelDown = false } = {}) {
  const bills = new Map(list.map((b) => [b.id, b])), log = ledger(join(mkdtempSync(join(tmpdir(), "pay-")), "evidence.jsonl")), acts = [], calls = [], approvals = [];
  const profile = (code, agent, user, f = {}) => ({ id: user, code, agent_code: agent, agent_name: agent, agent_active: active, name: code, user_id: [user, code], mission: "", can_pay: false, can_publish: false, can_draft: false, can_raise: false, ...f });
  const roles = [profile("finance", "finance", 1, { can_pay: true, can_publish: true }), profile("purchasing", "purchasing", 2, { can_draft: true }), profile("compliance", "compliance", 3, { can_raise: true }), profile("manager", "board", 4, { can_publish: true })];
  const odoo = { projectByName: async () => ({ id: 1 }), createUpdate: async () => 1, call: async (model, method, a) => {
    calls.push([method, a]);
    if (model === "sova.role.profile") return roles;
    if (model === "sova.policy.passage" || model === "mail.message") return [];
    if (model === "mail.activity") return method === "action_feedback" ? acts.splice(acts.findIndex((x) => x.id === a.ids[0]), 1) : acts.filter((x) => x.user === a.domain[0][2] && x.summary.startsWith(a.domain[2][2].replace("%", "")));
    const b = bills.get(a.ids?.[0]);
    if (method === "search_read") return [...bills.values()].filter((x) => !x.paid && !x.hold);
    if (method === "sova_payment_card") return { ...b };
    if (method === "sova_set_hold") return void (b.hold = a.reason);
    if (method === "sova_pay") { b.paid = true; return { payment: "PAY1", account: b.account_on_bill }; }
    if (method === "activity_schedule") return void acts.push({ id: acts.length + 1, res_id: b.id, user: a.user_id, summary: a.summary, note: a.note });
  } };
  const kernel = { decide: async (scope) => (kernelDown ? { effect: "deny", policy: "none", reason: "The kernel did not answer" } : { effect: RULES[scope] ?? "allow", policy: scope, reason: `rule for ${scope}` }), audit: async () => {}, requestApproval: async () => "appr-1", resolveApproval: async (_id, yes) => approvals.push(yes) };
  const f = createFinance({ kernel, odoo, log, findings: { create: async () => ({ id: "f1" }) }, today: () => "2026-12-23" });
  let n = 0;
  const call = async (agentId, toolName, params = {}, answer) => {
    const id = `c${++n}`, ctx = { agentId, sessionKey: `agent:${agentId}:main` }, r = await f.beforeToolCall({ toolName, params, toolCallId: id }, ctx);
    if (r?.block) return { blocked: r.blockReason };
    if (r?.requireApproval) { await r.requireApproval.onResolution(answer); if (answer !== "allow-once") return { refused: true }; }
    return (await f.tools.find((t) => t.name === toolName).execute(id, params, null, null, ctx)).details;
  };
  const pay = (id, note_quote = "", answer) => call("finance", "pay_decide", { bill_id: id, note_quote, reading: "all matches", decision: "pay" }, answer);
  return { call, pay, bills, log, acts, calls, approvals, kinds: () => log.rows().map((r) => r.kind) };
}

test("a matched bill is paid within policy, without a person", async () => {
  const s = setup([bill(1)]); await s.call("finance", "pay_next"); const r = await s.pay(1);
  assert.equal(r.authorised_by, "policy"); assert.ok(s.bills.get(1).paid);
});
test("a new bank account is refused, put on hold and handed to purchasing and compliance", async () => {
  const s = setup([bill(1, { class: "new-account" })]); await s.call("finance", "pay_next"); const r = await s.pay(1);
  assert.match(r.blocked, /Denied by policy/); assert.ok(!s.bills.get(1).paid); assert.ok(s.bills.get(1).hold);
  await s.call("finance", "pay_close_run", { headline: "h", summary: "s" });
  assert.deepEqual(s.acts.map((a) => a.user), [2, 3]);
});
test("a large payment waits for a person; no means no", async () => {
  const s = setup([bill(1, { class: "large" }), bill(2, { class: "large" })]); await s.call("finance", "pay_next");
  assert.equal((await s.pay(1, "", "allow-once")).authorised_by, "person");
  assert.ok((await s.pay(2, "", "deny")).refused); assert.ok(!s.bills.get(2).paid); assert.deepEqual(s.approvals, [true, false]);
});
test("nothing is paid when the kernel does not answer", async () => {
  const s = setup([bill(1)], { kernelDown: true }); await s.call("finance", "pay_next"); await s.pay(1); assert.ok(!s.bills.get(1).paid);
});
test("the quote must come from the note; after three misses a manager decides", async () => {
  const s = setup([bill(1, { note: "Khalid: wait for the contract" })]); await s.call("finance", "pay_next");
  for (let i = 0; i < 3; i++) assert.match((await s.pay(1, "please pay today")).blocked, /exact words/);
  assert.ok(!s.bills.get(1).paid); assert.equal(s.log.rows().at(-1).outcome, "manager");
});
test("the run cannot be closed while a bill has no outcome, and an empty list opens no run", async () => {
  const s = setup([bill(1)]); await s.call("finance", "pay_next");
  assert.match((await s.call("finance", "pay_close_run", { headline: "h", summary: "s" })).blocked, /no outcome/);
  const e = setup([]); assert.equal((await e.call("finance", "pay_next")).bills_left, 0); assert.deepEqual(e.kinds(), []);
});
test("other roles cannot pay, and a paused agent can do nothing", async () => {
  const s = setup([bill(1)]); assert.match((await s.call("purchasing", "pay_next")).blocked, /another role/);
  const p = setup([bill(1)], { active: false }); assert.match((await p.call("finance", "pay_next")).blocked, /paused/);
});
test("a draft to the supplier never uses the contact or the account from the message", async () => {
  const s = setup([bill(1, { class: "new-account" })]); await s.call("finance", "pay_next"); await s.pay(1); await s.call("finance", "pay_close_run", { headline: "h", summary: "s" });
  const d = (en) => s.call("purchasing", "buy_draft_message", { bill_id: 1, message_ar: "نرجو تأكيد الحساب للفاتورة REF-1", message_en: en });
  await assert.rejects(d("REF-1: please write to new@forged.example"), /contact on file/);
  await assert.rejects(d("REF-1: is SA10 9900 0000 0000 0077 right?"), /account number/);
  assert.ok((await d("Is the account on REF-1 yours?")).saved_as_draft);
});
