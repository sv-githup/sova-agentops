// The other role agents: customer care, safety and compliance, and the board reporter.
// Each works for one role in Odoo ("sova.role.profile"). The profile says who the person is, whether the agent may work,
// and what it may do. It is read before every write, so a change made by a manager counts from the next call.
import { dayOf, text } from "./rules.js";

const obj = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const S = (description) => ({ type: "string", description });
const TASK = { type: "integer", description: "task_id from the current item" };

// tool -> who may call it, what the kernel is asked, and which switch in the role profile has to be on
const SPEC = {
  company_policy: {}, my_work: {},
  care_next: { role: "care" }, grc_next: { role: "compliance" }, board_facts: { role: "manager" },
  care_draft_message: { role: "care", action: "customer.draft", scope: "agentops:customer", flag: "can_draft" },
  grc_raise_finding: { role: "compliance", action: "finding.raise", scope: "agentops:safety", flag: "can_raise" },
  board_publish_report: { role: "manager", action: "board.publish", scope: "agentops:board", flag: "can_publish" },
};
const FLAG = { ops_reschedule: "can_reschedule", ops_reassign: "can_reassign", ops_publish_report: "can_publish" };
const TELL = "Tell the customer", FINDING = "Raise a finding";
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const western = (s) => String(s).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
const MONTHS = { en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  ar: ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"] };

export function names(message, day, lang) {
  const [y, m, d] = day.split("-").map(Number), s = western(message);
  return s.includes(day) || (s.includes(MONTHS[lang][m - 1]) && new RegExp(`(^|\\D)0?${d}(\\D|$)`).test(s.replaceAll(String(y), "")));
}

export function createRoles({ kernel, odoo, log, findings, wake = async () => {}, today = () => new Date().toISOString().slice(0, 10) }) {
  const grants = new Map(), seenBy = new Map();
  const FIELDS = ["name", "code", "user_id", "agent_code", "agent_name", "agent_active", "handoff_id", "can_reschedule", "can_reassign", "can_publish", "can_draft", "can_raise"];
  const profiles = () => odoo.call("sova.role.profile", "search_read", { domain: [], fields: FIELDS });
  const profileOf = async (agentId) => (await profiles()).find((p) => p.agent_code === agentId);

  const facts = new Map(); // board reports: session -> read, reminded or done

  // Runs before every tool call of every role agent, the operations agent included.
  async function beforeToolCall(event, ctx) {
    const spec = SPEC[event.toolName], flag = spec?.flag ?? FLAG[event.toolName];
    const stop = (why) => { log.add("denied", { action: event.toolName, agent: ctx.agentId, change: "tool call", policy: "role-profile", rule: why }); return { block: true, blockReason: why }; };
    let me;
    try { me = await profileOf(ctx.agentId); } catch (e) { return stop(`The role profile could not be read, so nothing runs (${e.message})`); }
    if (!me) return stop("This agent has no role in the company.");
    if (!me.agent_active) return stop(`${me.agent_name} is paused in the role profile. A manager can switch it on again.`);
    if (spec?.role && spec.role !== me.code) return stop(`${event.toolName} belongs to another role.`);
    if (flag && !me[flag]) return stop(`The role "${me.name}" may not do this.`);
    if (PREFIX[me.code] && spec?.role) nudged.set(ctx.sessionKey, { n: nudged.get(ctx.sessionKey)?.n ?? 0, used: true });
    if (event.toolName === "board_facts" && facts.get(ctx.sessionKey) !== "reminded") facts.set(ctx.sessionKey, "read");
    if (event.toolName === "board_publish_report") facts.set(ctx.sessionKey, "done");
    seenBy.set(event.toolCallId, ctx.agentId);
    if (!spec?.action) return;
    const d = await kernel.decide(spec.scope, spec.action), record = { action: spec.action, scope: spec.scope, agent: ctx.agentId, target: `project.task/${event.params.task_id ?? "-"}`, policy: d.policy };
    if (d.effect !== "allow") { log.add("denied", { ...record, change: "tool call", rule: d.reason }); return { block: true, blockReason: `Denied by policy ${d.policy}: ${d.reason}` }; }
    log.add("allowed", record);
    grants.set(event.toolCallId, { params: JSON.stringify(event.params), record, me });
  }
  function redeem(id, params) {
    const g = grants.get(id); grants.delete(id);
    if (!g || g.params !== JSON.stringify(params)) throw new Error("No matching policy grant for this call. Nothing was changed.");
    return g;
  }

  // Work passes from role to role as normal Odoo activities, so people see the same list as the agents.
  const waiting = (user, prefix) => odoo.call("mail.activity", "search_read", { domain: [["user_id", "=", user], ["res_model", "=", "project.task"], ["summary", "=like", `${prefix}%`]], fields: ["res_id", "summary", "note"], order: "id" });
  async function handoff(rows) {
    const all = await profiles(), by = (code) => all.find((p) => p.code === code), sent = {};
    const give = async (role, id, summary, note) => {
      if (!role?.user_id) return;
      const d = await kernel.decide("agentops:handoff", "work.handoff");
      if (d.effect !== "allow") return void log.add("denied", { action: "work.handoff", target: `project.task/${id}`, change: summary, policy: d.policy, rule: d.reason });
      await odoo.call("project.task", "activity_schedule", { ids: [id], act_type_xmlid: "mail.mail_activity_data_todo", date_deadline: today(), summary, note, user_id: role.user_id[0] });
      log.add("handed-over", { action: "work.handoff", target: `project.task/${id}`, change: `${summary} → ${role.name}`, policy: d.policy });
      sent[role.agent_code] = (sent[role.agent_code] ?? 0) + 1;
    };
    for (const r of rows) {
      const id = Number(r.target?.split("/")[1]);
      if (r.kind === "executed" && r.scope === "agentops:customer" && r.action === "task.reschedule") await give(by("care"), id, `${TELL}: new date`, esc(`${r.change}. Reason: ${r.why}`));
      if (r.kind === "denied" && r.scope === "agentops:safety") await give(by("compliance"), id, `${FINDING}: late safety work`, esc(`${r.change} was refused by policy ${r.policy}: ${r.rule}`));
    }
    for (const agent of Object.keys(sent)) await wake(agent).catch((e) => log.add("not-woken", { agent, error: e.message }));
    return sent;
  }
  const taskOf = async (id) => { const t = await odoo.task(id); return { task_id: t.id, task: t.name, project: t.project_id[1], deadline: dayOf(t.date_deadline), note: text(t.description).slice(0, 400) }; };
  // The company's own rules, found by meaning in the same database (pgvector). Agents quote the number of the rule.
  const rules = async (query, limit = 2) => (await odoo.call("sova.policy.passage", "search_policy", { query, limit })).map((p) => ({ number: p.number, title: p.title, text: p.text, text_ar: p.text_ar }));
  async function next(me, prefix, todo) {
    const list = await waiting(me.user_id[0], prefix);
    if (!list.length) return { left: 0, next: "Nothing is waiting. Say in one or two sentences what you did." };
    const current = { ...(await taskOf(list[0].res_id)), handed_over: text(list[0].note) };
    const company_policy = await rules(`${current.task}. ${current.note}`).catch(() => undefined);
    return { left: list.length, current, company_policy, today: today(), next: todo };
  }
  async function done(me, prefix, id, feedback) {
    const a = (await waiting(me.user_id[0], prefix)).find((x) => x.res_id === id);
    if (a) await odoo.call("mail.activity", "action_feedback", { ids: [a.id], feedback });
  }
  const CARE = "Write the message for this customer in Arabic and in English. Name the new deadline. Then call care_draft_message.";
  const GRC = "Describe what is late and why it matters, name the number of the company policy that applies, then call grc_raise_finding.";

  async function points() {
    const rows = log.rows(), from = rows.findLastIndex((r) => r.kind === "scanned"), run = rows.slice(Math.max(from, 0));
    const open = run.filter((r) => (r.kind === "denied" && r.title) || (r.kind === "left" && r.outcome === "needs_manager"));
    const soon = new Date(Date.parse(today()) + 7 * 864e5).toISOString().slice(0, 10);
    return { run, open: open.map((r, i) => ({ point: i + 1, task: r.title, target: r.target, ...(r.kind === "denied"
      ? { what: `Refused by policy: ${r.rule}. Asked for: ${r.change}`, proposal_must: `get the work done, not move its date. Due from today to ${soon}.`, latest: soon }
      : { what: `Needs a decision: ${r.why}` }) })) };
  }

  const tool = (name, description, parameters, run) => ({
    name, description, parameters, label: name,
    async execute(id, params, _signal, _update, ctx) { const agentId = seenBy.get(id) ?? ctx?.agentId; seenBy.delete(id); const details = await run(id, params ?? {}, { agentId }); return { content: [{ type: "text", text: JSON.stringify(details) }], details }; },
  });
  const mine = async (code) => (await profiles()).find((p) => p.code === code);

  const PREFIX = { care: [TELL, CARE], compliance: [FINDING, GRC] };
  // An agent that stops while handed-over work is still waiting is asked to go on, four times at most and only if it moves.
  const nudged = new Map();
  async function afterRun(_event, ctx, followUp) {
    const me = await profileOf(ctx.agentId).catch(() => null), [prefix, todo] = PREFIX[me?.code] ?? [];
    if (me?.code === "manager" && me.agent_active) return boardAfterRun(ctx, followUp);
    if (!prefix || !me.agent_active) return;
    const left = (await waiting(me.user_id[0], prefix)).length, was = nudged.get(ctx.sessionKey) ?? { n: 0 };
    if (!left || !was.used || was.n >= 4) return;
    const mark = log.add("resumed", { agent: ctx.agentId, nudge: was.n + 1, left });
    nudged.set(ctx.sessionKey, { n: was.n + 1, used: false });
    await followUp(`${left} item(s) still wait for you. Call ${me.code === "care" ? "care_next" : "grc_next"} and go on. ${todo}`, `sova-roles:${mark}`);
  }

  // The board agent reads the facts and then sometimes asks its questions in the chat, where they get lost. Reminded once per report.
  async function boardAfterRun(ctx, followUp) {
    if (facts.get(ctx.sessionKey) !== "read") return;
    facts.set(ctx.sessionKey, "reminded");
    const { open } = await points();
    if (!open.length) return;
    const mark = log.add("resumed", { agent: ctx.agentId, nudge: 1, left: open.length });
    await followUp(`${open.length} open point(s) have no proposed decision yet. If the manager asked for the board report, call board_publish_report now with one proposed decision, owner and date for each. The manager approves or rejects them in the ERP. If only a question was asked, answer it and stop.`, `sova-roles:${mark}`);
  }

  const tools = [
    tool("company_policy", "Searches the company's own policies by meaning, in Arabic or English. Use it before you say what is allowed, and name the policy number.",
      obj({ question: S("What you want to know") }), async (_id, { question }) => ({ policies: await rules(question, 3) })),
    tool("my_work", "Shows the open tasks this person can see, with owner, project and deadline. For questions, not for a review.", obj({}), async (_id, _p, ctx) => {
      const me = await profileOf(ctx?.agentId) , all = await odoo.openTasks(), users = new Map((await odoo.users()).map((u) => [u.id, u.name]));
      const seen = new Set((await odoo.call("project.project", "search_read", { domain: me ? [["allowed_internal_user_ids", "in", me.user_id[0]]] : [["id", "=", 0]], fields: ["id"] })).map((p) => p.id));
      const mineOnly = all.filter((t) => seen.has(t.project_id[0])).map((t) => ({ task_id: t.id, task: t.name, project: t.project_id[1], owner: t.user_ids.map((u) => users.get(u)).join(", "), deadline: dayOf(t.date_deadline), late: dayOf(t.date_deadline) < today() }));
      return { person: me?.user_id[1], role: me?.name, today: today(), open: mineOnly.length, late: mineOnly.filter((t) => t.late), next_10: mineOnly.filter((t) => !t.late).sort((a, b) => a.deadline.localeCompare(b.deadline)).slice(0, 10) };
    }),
    tool("care_next", "Start here. Shows the next customer who has to hear about a new date.", obj({}), async () => next(await mine("care"), TELL, CARE)),
    tool("care_draft_message", "Saves a draft for the customer in Odoo. It is never sent: a person reads and sends it.",
      obj({ task_id: TASK, message_ar: S("The message in Arabic, 2 to 4 sentences"), message_en: S("The same message in English") }),
      async (id, p) => {
        const { record, me } = redeem(id, p), t = await odoo.task(p.task_id), day = dayOf(t.date_deadline);
        if (!(await waiting(me.user_id[0], TELL)).some((a) => a.res_id === p.task_id)) throw new Error("This task is not waiting for a customer message.");
        if (!/[\u0600-\u06FF]{3}/.test(p.message_ar) || !names(p.message_ar, day, "ar")) throw new Error(`message_ar must be in Arabic and name the new date, ${day}.`);
        if (!names(p.message_en, day, "en")) throw new Error(`message_en must name the new date, ${day}.`);
        if (/%|discount|refund|compensat|خصم|تعويض|استرداد/i.test(p.message_ar + p.message_en)) throw new Error("Do not promise money. Only a manager can.");
        await odoo.note(p.task_id, `DRAFT for the customer, not sent.\n\n${p.message_ar}\n\n${p.message_en}`);
        await kernel.audit(`agentops.${record.action}`, record.target, "executed", { policy: record.policy });
        log.add("executed", { ...record, title: t.name, change: "customer message drafted, not sent", why: p.message_en.slice(0, 300), by: "policy" });
        await done(me, TELL, p.task_id, "Draft saved by the agent. Please read it and send it.");
        return { saved_as_draft: true, ...(await next(me, TELL, CARE)) };
      }),
    tool("grc_next", "Start here. Shows the next safety matter that needs a finding.", obj({}), async () => next(await mine("compliance"), FINDING, GRC)),
    tool("grc_raise_finding", "Records a finding in Shahin GRC, with the evidence record that proves it.",
      obj({ task_id: TASK, title: S("Short title"), description: S("What is wrong, what the risk is, what should happen. 2 to 4 sentences"), severity: { type: "string", enum: ["low", "medium", "high"] } }),
      async (id, p) => {
        const { record, me } = redeem(id, p);
        if (!(await waiting(me.user_id[0], FINDING)).some((a) => a.res_id === p.task_id)) throw new Error("This task is not waiting for a finding.");
        const proof = log.rows().findLast((r) => r.kind === "denied" && r.target === record.target && r.title);
        if (!proof) throw new Error("There is no evidence record for this task.");
        const f = await findings.create({ ...p, evidence: { at: proof.at, policy: proof.policy, rule: proof.rule, change: proof.change, hash: proof.hash } });
        await kernel.audit(`agentops.${record.action}`, record.target, "executed", { policy: record.policy, finding: f.id, evidence: proof.hash });
        log.add("executed", { ...record, title: p.title, change: `finding ${f.ref ?? f.id} raised (${p.severity})`, why: p.description.slice(0, 300), by: "policy", evidence: proof.hash });
        await done(me, FINDING, p.task_id, `Finding ${f.ref ?? f.id} raised in Shahin GRC.`);
        return { finding: f.ref ?? f.id, ...(await next(me, FINDING, GRC)) };
      }),
    tool("board_facts", "Start here. The numbers and the open points of the latest operations review. All numbers come from the evidence log.", obj({}), async () => {
      const { run, open } = await points(), n = (f) => run.filter(f).length;
      return {
        today: today(), roles: (await profiles()).map((p) => ({ code: p.code, role: p.name })),
        numbers: { changes_made: n((r) => r.kind === "executed" && r.action?.startsWith("task.")), approved_by_a_person: n((r) => r.kind === "approved"), refused_by_policy: n((r) => r.kind === "denied" && r.title), customer_drafts: n((r) => r.kind === "executed" && r.action === "customer.draft"), findings_raised: n((r) => r.kind === "executed" && r.action === "finding.raise") },
        open_points: open.map(({ target: _t, ...o }) => o),
        next: "Do not ask the manager in the chat. Write your own proposal for every open point (what to do, which role, which date) and call board_publish_report now. The manager approves or rejects each proposal in the ERP.",
      };
    }),
    tool("board_publish_report", "Publishes the board report and proposes decisions. A proposal becomes a task only after the manager approves it.",
      obj({
        headline: S("One line"), summary: S("3 to 5 sentences for the board. Use only numbers from board_facts"),
        decisions: { type: "array", minItems: 1, maxItems: 6, items: obj({ point: { type: "integer", description: "point number from open_points" }, decision: S("What should be done, one sentence"), owner_role: S("role code from board_facts"), due: S("YYYY-MM-DD") }) },
      }),
      async (id, p) => {
        const { record } = redeem(id, p), [{ open }, all] = [await points(), await profiles()];
        for (const d of p.decisions) {
          if (!open.some((o) => o.point === d.point)) throw new Error(`There is no open point ${d.point}.`);
          if (!all.some((r) => r.code === d.owner_role)) throw new Error(`Unknown role ${d.owner_role}. Choose from ${all.map((r) => r.code).join(", ")}.`);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(d.due) || d.due < today()) throw new Error(`Due date ${d.due} is not a date from today on.`);
          const o = open.find((x) => x.point === d.point); // a proposal may not bring back what the policy refused
          if (o.latest && (d.due > o.latest || /deadline|postpon|reschedul|new date/i.test(d.decision))) throw new Error(`Point ${d.point} was refused by policy: its date does not move. Propose who gets the work done, due from ${today()} to ${o.latest}.`);
        }
        const missing = open.filter((o) => !p.decisions.some((d) => d.point === o.point));
        if (missing.length) throw new Error(`Every open point needs a decision. Missing: ${missing.map((o) => o.point).join(", ")}.`);
        const used = new Set((`${p.headline} ${p.summary}`.match(/\d+/g) ?? []).map(Number)), known = new Set();
        const collect = (v) => { if (typeof v === "number") known.add(v); else if (typeof v === "string") (v.match(/\d+/g) ?? []).forEach((x) => known.add(Number(x))); else if (v && typeof v === "object") Object.values(v).forEach(collect); };
        const facts = await tools.find((x) => x.name === "board_facts").execute("", {}); collect(facts.details); known.add(open.length); known.add(p.decisions.length);
        const invented = [...used].filter((x) => !known.has(x));
        if (invented.length) throw new Error(`These numbers are not in board_facts: ${invented.join(", ")}.`);
        const project = await odoo.projectByName("Operations Control"), num = facts.details.numbers;
        const [report] = [await odoo.createUpdate({ project_id: project.id, name: `Board report: ${p.headline}`.slice(0, 120), status: "on_track",
          description: `<p>${esc(p.summary)}</p><h3>Numbers, from the evidence log</h3><ul>${Object.entries(num).map(([k, v]) => `<li>${k.replaceAll("_", " ")}: <b>${v}</b></li>`).join("")}</ul>` })].flat();
        const ids = [await odoo.call("sova.decision", "create", { vals_list: p.decisions.map((d) => { const o = open.find((x) => x.point === d.point); return { name: d.decision, about: `${o.task}. ${o.what}`, source_task_id: Number(o.target.split("/")[1]) || false, role_id: all.find((r) => r.code === d.owner_role).id, due: d.due, report_id: report }; }) })].flat();
        await kernel.audit(`agentops.${record.action}`, `project.update/${report}`, "executed", { decisions: ids.length });
        log.add("executed", { ...record, target: `project.update/${report}`, change: `board report with ${ids.length} proposed decisions`, by: "policy" });
        return { published: true, report_id: report, proposed_decisions: ids.length, next: "Tell the manager the report is ready and how many decisions wait for approval." };
      }),
  ];
  return { tools, beforeToolCall, afterRun, handoff };
}
