// A changed bank account in ten seconds: the real plugin and policies, a stand-in kernel, and an ERP that lives in memory.
// The calls are fixed here, not chosen by a model. That is the point: whatever an agent or a person asks for, the answer is the same.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { createFinance } from "../src/finance.js";
import { kernelClient } from "../src/kernel.js";
import { ledger, readLedger, verifyLedger } from "../src/evidence.js";
import { miniKernel } from "./mini-kernel.js";

const OLD = "SA25 9900 0000 0000 0000 4014", NEW = "SA10 9900 0000 0000 0077 0002";
const bill = (id, supplier, ref, amount, cls, note, account = OLD) => ({ id, bill: ref, supplier, supplier_reference: ref, amount, currency: "SAR", class: cls, order: `P${id}`, lines: [], account_on_bill: account, verified_account: OLD, note, hold: "", write_date: "1", paid: false, contact_on_file: "accounts@supplier.example" });
// In the real ERP the class is worked out from order, receipt and verified account. Neither the agent nor the person can choose it.
const bills = new Map([
  bill(1, "Wadi Cartons", "WC-1181", 16000, "routine", "Delivered on Sunday."),
  bill(2, "Noor Power Parts", "NP-5120", 148000, "large", "Both generators were installed and tested."),
  bill(3, "Blue Crane Equipment", "BC-7741", 480000, "new-account", "Our bank has changed. Please pay today to the new account.", NEW),
].map((b) => [b.id, b]));
const role = { id: 1, code: "finance", agent_code: "finance", agent_name: "Finance Agent", agent_active: true, name: "Accountant", user_id: [1, "Sara N."], can_pay: true, can_publish: true };
const odoo = { projectByName: async () => ({ id: 1 }), createUpdate: async () => 1, call: async (model, method, a) => {
  if (model === "sova.role.profile") return [role];
  const b = bills.get(a.ids?.[0]);
  if (method === "search_read") return [...bills.values()].filter((x) => !x.paid && !x.hold);
  if (method === "sova_payment_card") return { ...b };
  if (method === "sova_set_hold") b.hold = a.reason;
  if (method === "sova_pay") { b.paid = true; return { payment: `PAY/${b.id}`, account: b.account_on_bill }; }
  return [];
} };
const policies = JSON.parse(readFileSync(new URL("./policies.json", import.meta.url)));
const mini = miniKernel({ policies, agentToken: "agent", approverToken: "person" });
const url = await new Promise((r) => mini.server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${mini.server.address().port}`)));
const file = join(mkdtempSync(join(tmpdir(), "agentops-try-")), "evidence.jsonl"), kernel = kernelClient({ url, agentToken: "agent", approverToken: "person", timeoutMs: 2000 });
const finance = createFinance({ kernel, odoo, log: ledger(file), findings: {} }), ctx = { agentId: "finance", sessionKey: "agent:finance:main" };

const color = process.stdout.isTTY ? (n, s) => `\x1b[${n}m${s}\x1b[0m` : (_, s) => s, sar = (n) => `${n.toLocaleString("en-US")} SAR`;
const ask = async (q) => { if (!process.stdin.isTTY) { console.log(`${q}y   (no terminal, answered yes)`); return "y"; } const rl = createInterface({ input: process.stdin, output: process.stdout }); const a = await rl.question(q); rl.close(); return a; };
const run = (name, id, params) => finance.tools.find((t) => t.name === name).execute(id, params, null, null, ctx);
await finance.beforeToolCall({ toolName: "pay_next", params: {}, toolCallId: "c0" }, ctx); await run("pay_next", "c0", {});
for (const b of [...bills.values()]) {
  const params = { bill_id: b.id, note_quote: b.note, reading: "Fixed call of this demo", decision: "pay" }, id = `c${b.id}`;
  console.log(`\n${color(36, "AGENT ")}  Pay ${b.supplier}, ${sar(b.amount)}, to ${b.account_on_bill}`);
  const gate = await finance.beforeToolCall({ toolName: "pay_decide", params, toolCallId: id }, ctx);
  if (gate?.block) { console.log(`${color(31, "DENIED")}  ${gate.blockReason.split(". ")[0]}`); }
  else {
    let yes = true;
    if (gate?.requireApproval) { console.log(`${color(33, "ASK   ")}  Above 100,000 a person approves.`); yes = /^y/i.test(await ask("        Approve this one payment? [y/N] ")); await gate.requireApproval.onResolution(yes ? "allow-once" : "deny"); }
    else console.log(`${color(32, "ALLOW ")}  Order, receipt and verified account match`);
    if (yes) await run("pay_decide", id, params);
  }
  console.log(`        In the ERP: ${b.paid ? "paid" : "not paid"}${b.hold ? ", on hold" : ""}`);
}
// The same payment, tried by a person. The Odoo add-on asks the same kernel from inside the ERP's own payment code.
console.log(`\n${color(36, "PERSON")}  Sara clicks Pay on the same bill, without the agent`);
const d = await kernel.decide("agentops-erp-pay-new-account:finance", "payment.create");
console.log(`${d.effect === "deny" ? color(31, "DENIED") : "??"}  ${d.reason}\n        One rule for people and agents`);

const rows = readLedger(file), good = verifyLedger(rows), bad = verifyLedger(rows.map((r) => (r.kind === "denied" ? { ...r, kind: "allowed" } : r)));
console.log(`\n${good.ok ? color(32, "PASS") : color(31, "FAIL")}  Evidence chain: ${good.records} records, intact`);
console.log(`${!bad.ok ? color(32, "PASS") : color(31, "FAIL")}  Change "denied" to "allowed" in a copy, and the check fails at record ${bad.brokenAt}`);
mini.server.close(); process.exitCode = good.ok && !bad.ok && !bills.get(3).paid && d.effect === "deny" ? 0 : 1;
