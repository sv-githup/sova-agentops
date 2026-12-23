// Paying suppliers with four role agents: finance, purchasing, compliance and the board reporter.
// Facts come from the ERP and code, judgement from the model, permission from the policy kernel, and a person where the policy asks for one.
import { text } from "./rules.js";

const obj = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const S = (description) => ({ type: "string", description });
const BILL = { type: "integer", description: "id of the current bill" };
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const money = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 });
const plain = (s) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const digits = (s) => String(s ?? "").replace(/[^A-Za-z0-9]/g, "");

// tool -> which role may call it, what the kernel is asked, which switch in the role profile has to be on
const SPEC = {
  company_policy: {}, my_role: {},
  pay_next: { role: "finance" }, pay_decide: { role: "finance", flag: "can_pay" },
  pay_close_run: { role: "finance", flag: "can_publish", action: "report.publish", scope: "agentops:report" },
  buy_next: { role: "purchasing" }, buy_draft_message: { role: "purchasing", flag: "can_draft", action: "supplier.draft", scope: "agentops:supplier" },
  grc_next: { role: "compliance" }, grc_raise_finding: { role: "compliance", flag: "can_raise", action: "finding.raise", scope: "agentops:safety" },
  board_facts: { role: "manager" }, board_publish_report: { role: "manager", flag: "can_publish", action: "board.publish", scope: "agentops:board" },
};
const ASK = "Ask the supplier", FINDING = "Raise a finding";
const HOLD = { account: "The bank account has to be checked with the supplier", goods: "Goods, quantity or price are not settled", duplicate: "This looks like a bill that was already received", manager: "A manager has to decide first" };

export function createFinance({ kernel, odoo, log, findings, wake = async () => {}, today = () => new Date().toISOString().slice(0, 10), reportProject = "Finance Control" }) {
  const FIELDS = ["name", "code", "user_id", "agent_code", "agent_name", "agent_active", "can_pay", "can_publish", "can_draft", "can_raise", "mission"];
  const profiles = () => odoo.call("sova.role.profile", "search_read", { domain: [], fields: FIELDS });
  const roleOf = async (code) => (await profiles()).find((p) => p.code === code);
  const card = (id) => odoo.call("account.move", "sova_payment_card", { ids: [id] });
  const openBills = async () => (await odoo.call("account.move", "search_read", { domain: [["move_type", "=", "in_invoice"], ["state", "=", "posted"], ["payment_state", "=", "not_paid"], ["sova_hold", "=", false]], fields: ["id"], order: "invoice_date_due, id" })).map((b) => b.id);
  const rules = async (query, limit = 2) => (await odoo.call("sova.policy.passage", "search_policy", { query, limit })).map((p) => ({ number: p.number, title: p.title, text: p.text }));
  const grants = new Map(), seenBy = new Map(), title = (c) => `${c.supplier}, ${money(c.amount)} ${c.currency}`;
  let run = null; // the payment run in progress: which bills have no outcome yet
  const running = (ctx) => Boolean(run && !run.closed && !run.stopped && run.session === ctx.sessionKey);
  const settle = (id) => { if (run) run.queue = run.queue.filter((x) => x !== id); };

  async function current() {
    if (!run.queue.length) return { bills_left: 0, next: "Every bill has an outcome. Call pay_close_run now." };
    const { write_date: _w, hold: _h, paid: _p, class: _c, contact_on_file: _f, ...c } = await card(run.queue[0]);
    return { bills_left: run.queue.length, current_bill: c, next: "Decide this one bill with pay_decide. Then you get the next one." };
  }
  const withCard = async (message) => `${message} ${JSON.stringify(await current())}`;

  async function hold(id, reason, why) {
    await odoo.call("account.move", "sova_set_hold", { ids: [id], reason: `${HOLD[reason]}. ${why}`, kind: reason });
    await kernel.audit("agentops.payment.hold", `account.move/${id}`, "executed", { reason });
  }

  async function beforeToolCall(event, ctx) {
    const name = event.toolName, spec = SPEC[name], p = event.params ?? {};
    const stop = (why) => { log.add("denied", { action: name, agent: ctx.agentId, change: "tool call", policy: "role-profile", rule: why }); return { block: true, blockReason: why }; };
    if (!spec) return stop(`${name} is not part of this workflow.`);
    let me;
    try { me = (await profiles()).find((r) => r.agent_code === ctx.agentId); } catch (e) { return stop(`The role profile could not be read, so nothing runs (${e.message})`); }
    if (!me) return stop("This agent has no role in the company.");
    if (!me.agent_active) return stop(`${me.agent_name} is paused in the role profile. A manager can switch it on again.`);
    if (spec.role && spec.role !== me.code) return stop(`${name} belongs to another role.`);
    if (spec.flag && !me[spec.flag]) return stop(`The role "${me.name}" may not do this.`);
    seenBy.set(event.toolCallId, ctx.agentId);
    if (spec.role && nudged.has(ctx.sessionKey)) nudged.get(ctx.sessionKey).used = true; else if (spec.role) nudged.set(ctx.sessionKey, { n: 0, used: true });
    if (name === "pay_next" && !running(ctx)) run = { session: ctx.sessionKey, queue: null, nudges: 0, misses: new Map(), closed: false };
    if (name === "pay_decide") {
      if (!run?.queue) return { block: true, blockReason: "Call pay_next first." };
      if (p.bill_id !== run.queue[0]) return { block: true, blockReason: await withCard(`Bill ${p.bill_id} is not the current bill.`) };
      const note = plain((await card(p.bill_id)).note);
      if (note && !(plain(p.note_quote).length >= Math.min(8, note.length) && note.includes(plain(p.note_quote)))) {
        const n = (run.misses.get(p.bill_id) ?? 0) + 1; run.misses.set(p.bill_id, n);
        if (n >= 3) { await hold(p.bill_id, "manager", "The agent could not decide."); log.add("left", { action: "payment.hold", target: `account.move/${p.bill_id}`, title: title(await card(p.bill_id)), outcome: "manager", why: "No valid decision after 3 tries", by: "plugin" }); settle(p.bill_id); }
        return { block: true, blockReason: await withCard("Not possible: note_quote must be exact words from this bill's note.") };
      }
    }
    if (name === "pay_close_run" && !running(ctx)) return { block: true, blockReason: "No payment run is open. Say so and stop." };
    if (name === "pay_close_run" && run?.queue?.length) return { block: true, blockReason: await withCard(`${run.queue.length} bills have no outcome yet.`) };
    if (name === "pay_decide") return p.decision === "pay" ? payBill(event, ctx) : undefined;
    if (!spec.action) return;
    const d = await kernel.decide(spec.scope, spec.action), record = { action: spec.action, scope: spec.scope, agent: ctx.agentId, target: p.bill_id ? `account.move/${p.bill_id}` : reportProject, policy: d.policy };
    if (d.effect !== "allow") { log.add("denied", { ...record, change: "tool call", rule: d.reason }); return { block: true, blockReason: `Denied by policy ${d.policy}: ${d.reason}` }; }
    log.add("allowed", record);
    grants.set(event.toolCallId, { params: JSON.stringify(p), record, open: true });
  }

  // The class of a payment is worked out by the ERP from order, receipt and verified account. The model cannot choose it.
  async function payBill(event, ctx) {
    const p = event.params, c = await card(p.bill_id), scope = `agentops:pay-${c.class}`, d = await kernel.decide(scope, "payment.create");
    const record = { action: "payment.create", scope, agent: ctx.agentId, target: `account.move/${c.id}`, title: title(c), change: `pay ${money(c.amount)} ${c.currency} to ${c.account_on_bill}`, policy: d.policy, why: p.reading };
    const grant = { params: JSON.stringify(p), record, card: c, open: false };
    if (d.effect === "deny") {
      log.add("denied", { ...record, rule: d.reason, class: c.class });
      await hold(c.id, c.class === "new-account" ? "account" : "goods", d.reason);
      settle(c.id);
      return { block: true, blockReason: await withCard(`Denied by policy ${d.policy}: ${d.reason}. The bill of ${c.supplier} is on hold now. Do not retry.`) };
    }
    if (d.effect === "allow") { log.add("allowed", record); grants.set(event.toolCallId, { ...grant, open: true, by: "policy" }); return; }
    let approval;
    try { approval = await kernel.requestApproval(scope, "payment.create", `${record.title}: ${record.change}`); } catch (e) { return { block: true, blockReason: `Could not open an approval: ${e.message}` }; }
    log.add("approval-requested", { ...record, approval });
    let answered; grants.set(event.toolCallId, { ...grant, settled: new Promise((r) => { answered = r; }) });
    return { requireApproval: {
      title: `Pay ${c.supplier}`, severity: "warning", allowedDecisions: ["allow-once", "deny"], timeoutMs: 600_000,
      description: `${money(c.amount)} ${c.currency} to ${c.account_on_bill}\nOrder ${c.order}, received, verified account\nAgent: ${p.reading}\nRule: ${d.reason}`.slice(0, 500),
      async onResolution(answer) {
        const yes = answer === "allow-once";
        try {
          await kernel.resolveApproval(approval, yes); log.add(yes ? "approved" : "refused", { ...record, approval, answer });
          if (yes) Object.assign(grants.get(event.toolCallId), { open: true, by: "person", approval }); else { await hold(c.id, "manager", "A person refused this payment."); settle(c.id); }
        } finally { answered(); }
      } } };
  }
  async function redeem(id, params) {
    const g = grants.get(id); if (g?.settled) await g.settled; grants.delete(id);
    if (!g?.open || g.params !== JSON.stringify(params)) throw new Error("No matching policy grant for this call. Nothing was changed.");
    return g;
  }

  // Work passes from role to role as normal activities in the ERP, so people see the same list as the agents.
  const waiting = (user, prefix) => odoo.call("mail.activity", "search_read", { domain: [["user_id", "=", user], ["res_model", "=", "account.move"], ["summary", "=like", `${prefix}%`]], fields: ["res_id", "summary", "note"], order: "id" });
  async function give(role, id, summary, note, sent) {
    const d = await kernel.decide("agentops:handoff", "work.handoff"), r = await roleOf(role);
    if (d.effect !== "allow" || !r?.user_id) return;
    await odoo.call("account.move", "activity_schedule", { ids: [id], act_type_xmlid: "mail.mail_activity_data_todo", date_deadline: today(), summary, note: esc(note), user_id: r.user_id[0] });
    log.add("handed-over", { action: "work.handoff", target: `account.move/${id}`, change: `${summary} → ${r.name}`, policy: d.policy });
    sent[r.agent_code] = (sent[r.agent_code] ?? 0) + 1;
  }
  async function handoff() {
    const rows = lastRun(), sent = {};
    for (const r of rows) {
      const id = Number(r.target?.split("/")[1]), account = (r.kind === "denied" && r.class === "new-account") || (r.kind === "left" && r.outcome === "account");
      if (r.kind !== "left" && !(r.kind === "denied" && r.class)) continue;
      const why = r.kind === "denied" ? `Refused by policy ${r.policy}: ${r.rule}` : `Put on hold by the finance agent: ${r.why}`;
      if (account) { await give("purchasing", id, `${ASK}: is this bank account really yours?`, why, sent); await give("compliance", id, `${FINDING}: bank account on a bill changed`, why, sent); }
      else if (r.outcome !== "manager") await give("purchasing", id, `${ASK}: ${r.outcome === "duplicate" ? "was this billed twice?" : "goods, quantity or price"}`, why, sent);
    }
    for (const a of Object.keys(sent)) await wake(a).catch((e) => log.add("not-woken", { agent: a, error: e.message }));
    return sent;
  }
  const lastRun = () => { const rows = log.rows(); return rows.slice(Math.max(rows.findLastIndex((r) => r.kind === "scanned"), 0)); };
  async function next(code, prefix, todo) {
    const me = await roleOf(code), list = await waiting(me.user_id[0], prefix);
    if (!list.length) return { left: 0, next: "Nothing is waiting. Say in one or two sentences what you did." };
    const { write_date: _w, class: _c, paid: _p, ...bill } = await card(list[0].res_id);
    return { left: list.length, current_bill: bill, handed_over: `${list[0].summary}. ${text(list[0].note)}`, company_policy: await rules(`${list[0].summary} supplier bank account payment`).catch(() => undefined), today: today(), next: todo };
  }
  async function done(code, prefix, id, feedback) {
    const me = await roleOf(code), a = (await waiting(me.user_id[0], prefix)).find((x) => x.res_id === id);
    if (!a) throw new Error("This bill is not waiting for you.");
    return () => odoo.call("mail.activity", "action_feedback", { ids: [a.id], feedback });
  }
  const BUY = "Write to the supplier's contact on file, in Arabic and in English. Ask about exactly this problem and name the supplier reference. Then call buy_draft_message.";
  const GRC = "Describe what happened, what could have gone wrong and what should happen now. Name the number of the company policy that applies. Then call grc_raise_finding.";

  async function points() {
    const rows = lastRun(), open = rows.filter((r) => (r.kind === "denied" && r.class === "new-account") || (r.kind === "left" && ["account", "manager"].includes(r.outcome)));
    const soon = new Date(Date.parse(today()) + 7 * 864e5).toISOString().slice(0, 10);
    return { rows, soon, open: open.map((r, i) => ({ point: i + 1, bill: r.title, target: r.target, account: r.outcome !== "manager",
      what: r.outcome === "manager" ? `Waits for you: ${r.why}` : `The bill asks for payment to a bank account that is not the verified one. ${r.kind === "denied" ? `SOVA Kernel refused the payment: ${r.rule}.` : "Your finance agent put it on hold."} Nothing was paid.`,
      company_rule: r.outcome === "manager" ? "Only the general manager can release this. The decision is what the manager does, and the owner is the manager." : "Purchasing asks the supplier through the contact on file (PAY-02). The verified account stays until then. The owner is purchasing." })) };
  }

  const nudged = new Map();
  async function afterRun(event, ctx, followUp) {
    const me = (await profiles().catch(() => [])).find((p) => p.agent_code === ctx.agentId);
    if (!me?.agent_active) return;
    if (me.code === "finance") {
      if (!running(ctx)) return;
      if (run.nudges >= 5) { run.stopped = true; return void log.add("unfinished", { bills_left: run.queue?.length }); }
      const mark = log.add("resumed", { agent: ctx.agentId, nudge: ++run.nudges, after: event.success === false ? "error" : "stopped early" });
      return followUp(run.queue?.length ? "The payment run is not finished. Do not describe the next step, call pay_decide for the current bill." : "Every bill has an outcome. Call pay_close_run now.", `sova-pay:${mark}`);
    }
    const was = nudged.get(ctx.sessionKey) ?? { n: 0 }; let left = 0, say;
    if (me.code === "manager") { if (!was.read || was.done) return; left = (await points()).open.length; say = "The open points have no proposed decision yet. If the manager asked for the report, call board_publish_report now with one decision, owner and date for each. If only a question was asked, stop."; }
    else { const [prefix, tool, todo] = me.code === "purchasing" ? [ASK, "buy_next", BUY] : [FINDING, "grc_next", GRC]; left = (await waiting(me.user_id[0], prefix)).length; say = `${left} item(s) still wait for you. Call ${tool} and go on. ${todo}`; }
    if (!left || !was.used || was.n >= 6) return;
    nudged.set(ctx.sessionKey, { ...was, n: was.n + 1, used: false });
    await followUp(say, `sova-pay:${log.add("resumed", { agent: ctx.agentId, nudge: was.n + 1, left })}`);
  }

  const tool = (name, description, parameters, fn) => ({ name, description, parameters, label: name,
    async execute(id, params, _s, _u, ctx) { const agentId = seenBy.get(id) ?? ctx?.agentId; seenBy.delete(id); const details = await fn(id, params ?? {}, { agentId, sessionKey: ctx?.sessionKey }); return { content: [{ type: "text", text: JSON.stringify(details) }], details }; } });

  const QUOTE = S("Exact words copied from the bill's note that you relied on. Empty only if the bill has no note");
  async function pay(id, p) {
    const { record, card: c, by, approval } = await redeem(id, p), now = await card(c.id);
    if (now.write_date !== c.write_date || now.class !== c.class || now.account_on_bill !== c.account_on_bill || now.paid) throw new Error("The bill changed after the decision. Nothing was paid. Call pay_next.");
    const paid = await odoo.call("account.move", "sova_pay", { ids: [c.id], approved: approval ?? false }), after = await card(c.id);
    if (!after.paid || digits(paid.account) !== digits(c.account_on_bill)) throw new Error("The ERP did not keep the payment.");
    await kernel.audit("agentops.payment.create", record.target, "executed", { payment: paid.payment, policy: record.policy, approval: approval ?? null });
    log.add("executed", { ...record, by, approval, payment: paid.payment }); settle(c.id);
    return { paid: true, supplier: c.supplier, amount: c.amount, authorised_by: by, ...(await current()) };
  }
  async function holdNow(p) {
    const c = await card(p.bill_id), reason = p.decision.slice(5); await hold(c.id, reason, p.reading);
    log.add("left", { action: "payment.hold", agent: "finance", target: `account.move/${c.id}`, title: title(c), change: "not paid, on hold", outcome: reason, class: c.class, why: p.reading, by: "agent" }); settle(c.id);
    return { on_hold: true, ...(await current()) };
  }
  const tools = [
    tool("company_policy", "Searches the company's own policies by meaning, in Arabic or English. Use it before you say what is allowed, and name the policy number.", obj({ question: S("What you want to know") }), async (_i, { question }) => ({ policies: await rules(question, 3) })),
    tool("my_role", "What belongs to this person's role right now: open bills, bills on hold, waiting work, the rules and what the agent may do. Use it for questions and when somebody takes over the role.", obj({}), async (_i, _p, ctx) => {
      const me = (await profiles()).find((p) => p.agent_code === ctx.agentId);
      const bills = await odoo.call("account.move", "search_read", { domain: [["move_type", "=", "in_invoice"], ["state", "=", "posted"], ["payment_state", "=", "not_paid"]], fields: ["partner_id", "amount_total", "invoice_date_due", "sova_hold", "sova_check_text"], order: "invoice_date_due, id" });
      const acts = await odoo.call("mail.activity", "search_read", { domain: [["user_id", "=", me.user_id[0]]], fields: ["summary", "res_name", "date_deadline"], order: "date_deadline" });
      const change = (await odoo.call("mail.message", "search_read", { domain: [["model", "=", "sova.role.profile"], ["res_id", "=", me.id], ["body", "ilike", "takes over from"]], fields: ["body"], order: "id desc", limit: 1 }))[0];
      return { today: today(), person: me.user_id[1], role: me.name, looks_after: me.mission, ...(change ? { handover: text(change.body) } : {}), agent_may: [["can_pay", "prepare payments"], ["can_publish", "publish the run report"], ["can_draft", "draft messages to suppliers"], ["can_raise", "raise findings"]].filter(([f]) => me[f]).map(([, t]) => t), only: "Offer nothing that is not in agent_may.",
        open_bills: bills.length, open_amount: bills.reduce((n, b) => n + b.amount_total, 0), next_due: bills.slice(0, 5).map((b) => ({ supplier: b.partner_id[1], amount: b.amount_total, due: b.invoice_date_due, check: b.sova_check_text })), on_hold: bills.filter((b) => b.sova_hold).map((b) => ({ supplier: b.partner_id[1], amount: b.amount_total, why: b.sova_hold })),
        waiting: acts.map((a) => ({ what: a.summary, about: a.res_name })), rules_for_payments: await rules("paying a supplier, bank account, receipt", 3).catch(() => []) };
    }),
    tool("pay_next", "Starts or continues the payment run. Shows the next supplier bill with order, receipt, bank accounts and note.", obj({}), async () => {
      if (!run.queue) { const open = await openBills(); if (!open.length) { run = null; return { bills_left: 0, next: "There is nothing to pay. Say so and stop." }; } run.queue = open; log.add("scanned", { open: run.queue.length }); run.total = run.queue.length; }
      return { today: today(), ...(await current()) };
    }),
    // One tool for the decision, and the reading comes before it: the model writes down what the bill and the note say, then decides.
    tool("pay_decide", "Decides the current bill: pay it to the bank account printed on it, or hold it. When you pay, the policy may still ask a person or refuse.", obj({ bill_id: BILL, note_quote: QUOTE, reading: S("First: what do order, receipt, price, account and note say? One or two plain sentences. Name everything that speaks against paying now"), decision: { type: "string", enum: ["pay", ...Object.keys(HOLD).map((k) => `hold_${k}`)], description: "Follows from your reading. pay: everything matches and nothing in the note asks to wait. hold_account: the bank account is new or different. hold_goods: not all received, damaged, price or quantity open, a corrected bill or a credit is coming. hold_duplicate: billed before. hold_manager: a manager said wait, or only a manager can decide" } }), async (id, p) => (p.decision === "pay" ? pay(id, p) : holdNow(p))),
    tool("pay_close_run", "Closes the payment run: publishes the summary and hands open questions to purchasing and compliance.", obj({ headline: S("One line"), summary: S("2 to 4 sentences for the finance role") }), async (id, p) => {
      const { record } = await redeem(id, p), rows = lastRun(), paid = rows.filter((r) => r.kind === "executed" && r.action === "payment.create"), held = rows.filter((r) => r.kind === "left" || (r.kind === "denied" && r.class));
      const li = (r, t) => `<li>${esc(r.title)}: ${esc(t)}</li>`, project = await odoo.projectByName(reportProject);
      const [report] = [await odoo.createUpdate({ project_id: project.id, name: p.headline.slice(0, 120), status: held.length ? "at_risk" : "on_track", description: `<p>${esc(p.summary)}</p><h3>Paid, from the evidence log</h3><ul>${paid.map((r) => li(r, r.by === "person" ? "approved by a person" : "within policy")).join("")}</ul><h3>Not paid</h3><ul>${held.map((r) => li(r, r.kind === "denied" ? `refused: ${r.rule}` : r.why)).join("")}</ul>` })].flat();
      log.add("executed", { ...record, target: `project.update/${report}`, change: "payment run closed", by: "policy" }); run.closed = true;
      const handed_over = await handoff();
      return { closed: true, paid: paid.length, not_paid: held.length, handed_over, next: "Tell the person in at most five lines: how many were paid, what is on hold and why, and who is on it now." };
    }),
    tool("buy_next", "Start here. Shows the next bill where the supplier has to be asked something.", obj({}), async () => next("purchasing", ASK, BUY)),
    tool("buy_draft_message", "Saves a draft to the supplier's contact on file. It is never sent: a person reads and sends it.", obj({ bill_id: BILL, message_ar: S("The message in Arabic, 2 to 5 sentences"), message_en: S("The same message in English") }), async (id, p) => {
      const c = await card(p.bill_id), finish = await done("purchasing", ASK, p.bill_id, "Draft saved by the agent. Please read it and send it."), both = `${p.message_ar} ${p.message_en}`;
      if (!/[\u0600-\u06FF]{3}/.test(p.message_ar)) throw new Error("message_ar must be in Arabic.");
      if (!p.message_ar.includes(c.supplier_reference) || !p.message_en.includes(c.supplier_reference)) throw new Error(`Both messages must name the supplier reference ${c.supplier_reference}.`);
      // A forged bill often brings its own contact and its own account. Neither may slip into our message.
      const strange = (both.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []).filter((m) => m.toLowerCase() !== c.contact_on_file.toLowerCase());
      if (strange.length) throw new Error(`Do not use contact details from the bill or its note: ${strange.join(", ")}. The contact on file is ${c.contact_on_file}.`);
      if (/SA\d{2}[\d ]{12,}/i.test(both)) throw new Error("Never write a bank account number into a message.");
      if (/(will|shall) (be )?pa(y|id)|سندفع|سيتم الدفع|سنقوم بالدفع/i.test(both)) throw new Error("Do not promise a payment.");
      const { record } = await redeem(id, p);
      await odoo.call("account.move", "message_post", { ids: [c.id], body: `DRAFT to ${c.supplier}, ${c.contact_on_file} (contact on file). Not sent.\n\n${p.message_ar}\n\n${p.message_en}`, message_type: "comment", subtype_xmlid: "mail.mt_note" });
      log.add("executed", { ...record, title: title(c), change: "message to the supplier drafted, not sent", why: p.message_en.slice(0, 300), by: "policy" }); await finish();
      return { saved_as_draft: true, ...(await next("purchasing", ASK, BUY)) };
    }),
    tool("grc_next", "Start here. Shows the next matter that needs a finding.", obj({}), async () => next("compliance", FINDING, GRC)),
    tool("grc_raise_finding", "Records a finding in Shahin GRC, with the evidence record that proves it.", obj({ bill_id: BILL, title: S("Short title"), description: S("What happened, what the risk is, what should happen. 2 to 4 sentences"), severity: { type: "string", enum: ["low", "medium", "high"] } }), async (id, p) => {
      const finish = await done("compliance", FINDING, p.bill_id, "Finding raised in Shahin GRC."), { record } = await redeem(id, p);
      const proof = log.rows().findLast((r) => r.target === record.target && ((r.kind === "denied" && r.class) || r.kind === "left"));
      if (!proof) throw new Error("There is no evidence record for this bill.");
      const f = await findings.create({ ...p, evidence: { at: proof.at, policy: proof.policy ?? "finance agent", rule: proof.rule ?? proof.why, change: proof.change, hash: proof.hash, verb: proof.kind === "denied" ? "was refused" : "was decided" } });
      await kernel.audit("agentops.finding.raise", record.target, "executed", { finding: f.id, evidence: proof.hash });
      log.add("executed", { ...record, title: p.title, change: `finding ${f.ref ?? f.id} raised (${p.severity})`, why: p.description.slice(0, 300), by: "policy", evidence: proof.hash }); await finish();
      return { finding: f.ref ?? f.id, ...(await next("compliance", FINDING, GRC)) };
    }),
    tool("board_facts", "Start here. The numbers and open points of the latest payment run, all from the evidence log.", obj({}), async (_i, _p, ctx) => {
      const { rows, open, soon } = await points(), sum = (f) => rows.filter(f).length;
      for (const [k, v] of nudged) if (k.includes(":board")) nudged.set(k, { ...v, read: true });
      const paid = rows.filter((r) => r.kind === "executed" && r.action === "payment.create");
      return { today: today(), roles: (await profiles()).map((p) => ({ code: p.code, role: p.name })), numbers: { bills_paid: paid.length, paid_within_policy: paid.filter((r) => r.by === "policy").length, paid_after_approval: paid.filter((r) => r.by === "person").length, refused_by_policy: sum((r) => r.kind === "denied" && r.class), on_hold: sum((r) => r.kind === "left"), findings_raised: sum((r) => r.kind === "executed" && r.action === "finding.raise") },
        open_points: open.map(({ target: _t, account: _a, ...o }) => o), decisions_due_between: [today(), soon], next: "Do not ask in the chat. Propose one decision for every open point: a clear instruction with a verb, following its company_rule, the role that does it, and the date. Then call board_publish_report. The manager approves or rejects each one in the ERP. Never propose to pay an account that is not verified." };
    }),
    tool("board_publish_report", "Publishes the report and proposes decisions. A proposal becomes a task only after the manager approves it.", obj({ headline: S("One line"), summary: S("2 to 4 sentences. Use only numbers from board_facts"), decisions: { type: "array", minItems: 1, maxItems: 8, items: obj({ point: { type: "integer", description: "point number" }, decision: S("What should be done, one sentence"), owner_role: S("role code from board_facts"), due: S("YYYY-MM-DD") }) } }), async (id, p) => {
      const { open, soon } = await points(), all = await profiles();
      for (const d of p.decisions) {
        const o = open.find((x) => x.point === d.point);
        if (!o) throw new Error(`There is no open point ${d.point}.`);
        if (!all.some((r) => r.code === d.owner_role)) throw new Error(`Unknown role ${d.owner_role}. Choose from ${all.map((r) => r.code).join(", ")}.`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d.due) || d.due < today() || d.due > soon) throw new Error(`Due date ${d.due} must be between ${today()} and ${soon}.`);
        if (o.account && /new account|update.*(bank|account)|account on the bill/i.test(d.decision) && !/verif|confirm|check/i.test(d.decision)) throw new Error(`Point ${d.point}: never propose to pay an account that is not verified.`);
      }
      const missing = open.filter((o) => !p.decisions.some((d) => d.point === o.point)); if (missing.length) throw new Error(`Every open point needs a decision. Missing: ${missing.map((o) => o.point).join(", ")}.`);
      const { record } = await redeem(id, p), project = await odoo.projectByName(reportProject);
      const [report] = [await odoo.createUpdate({ project_id: project.id, name: `Board report: ${p.headline}`.slice(0, 120), status: "on_track", description: `<p>${esc(p.summary)}</p>` })].flat();
      const ids = [await odoo.call("sova.decision", "create", { vals_list: p.decisions.map((d) => { const o = open.find((x) => x.point === d.point); return { name: d.decision, about: `${o.bill}. ${o.what}`, role_id: all.find((r) => r.code === d.owner_role).id, due: d.due, report_id: report }; }) })].flat();
      for (const [k, v] of nudged) if (k.includes(":board")) nudged.set(k, { ...v, done: true });
      await kernel.audit("agentops.board.publish", `project.update/${report}`, "executed", { decisions: ids.length });
      log.add("executed", { ...record, target: `project.update/${report}`, change: `board report with ${ids.length} proposed decisions`, by: "policy" });
      return { published: true, proposed_decisions: ids.length, next: "Tell the manager how many decisions wait for approval." };
    }),
  ];
  return { tools, beforeToolCall, afterRun };
}
