# Fictional trading company with supplier orders, receipts and bills. Runs in the Odoo shell of an empty demo database.
# BILL_SET=a|b. Prints the API key of the agents' own account once.
import json, os
from datetime import date, timedelta
env = self.env(context=dict(self.env.context, lang="en_US", mail_create_nolog=True, tracking_disable=True))  # noqa: F821
AR = {"lang": "ar_001"}
HERE = os.environ["AGENTOPS_SRC"]
SET, DATA = os.environ.get("BILL_SET", "a"), json.load(open(f"{HERE}/demo/bills.json"))
today = date.today()
co = env.company
sar = env.ref("base.SAR")
sar.active = True
co.write({"name": "Najd Trading (demo)", "country_id": env.ref("base.sa").id})
if co.chart_template != "sa":
    env["account.chart.template"].try_loading("sa", company=co, install_demo=False)
co.currency_id = sar
for l in ("en_US", "ar_001"):
    env["res.lang"]._activate_lang(l)
Users = env["res.users"].with_context(no_reset_password=True)
G = lambda *x: [(4, env.ref(i).id) for i in x]
staff, invoice, buyer = "base.group_user", "account.group_account_invoice", "purchase.group_purchase_user"
people = {"Khalid M.": ("khalid", G(staff, "project.group_project_manager", "account.group_account_manager", "account.group_validate_bank_account", buyer)), "Omar K.": ("omar", G(staff, invoice, "project.group_project_user")),
          "Sara N.": ("sara", G(staff, invoice, "project.group_project_user")), "Tariq H.": ("tariq", G(staff, buyer, "account.group_account_readonly", "stock.group_stock_user", "project.group_project_user")),
          "Bandar M.": ("bandar", G(staff, "account.group_account_readonly", "project.group_project_user"))}
u = {}
for n, (login, groups) in people.items():
    u[n] = Users.search([("login", "=", login)]) or Users.create({"name": n, "login": login, "email": f"{login}@najd.example"})
    u[n].write({"group_ids": groups, "tz": "Asia/Riyadh", "lang": "en_US", "tour_enabled": False, "password": os.environ["AGENTOPS_ODOO_ADMIN_PW"]})
svc = Users.search([("login", "=", "agentops.service")]) or Users.create({"name": "AgentOps Service", "login": "agentops.service"})
svc.write({"group_ids": G(staff, invoice, buyer, "project.group_project_manager", "hr.group_hr_user"), "lang": "en_US", "tz": "Asia/Riyadh"})

def tr(rec, **ar):
    rec.with_context(**AR).write(ar)
    return rec
Dep, Emp, emp = env["hr.department"], env["hr.employee"], {}
def dep(n, ar, parent=False):
    return tr(Dep.search([("name", "=", n)], limit=1) or Dep.create({"name": n, "parent_id": parent and parent.id}), name=ar)
gm = dep("General Management", "الإدارة العامة"); fin, buy, risk = dep("Finance", "المالية", gm), dep("Purchasing", "المشتريات", gm), dep("Compliance", "الالتزام", gm)
Dep.search([("name", "=", "Administration")]).active = False
for n, job, d in (("Khalid M.", "General Manager", gm), ("Omar K.", "Accountant, left the company", fin), ("Sara N.", "Accountant, first day", fin), ("Tariq H.", "Purchasing Lead", buy), ("Bandar M.", "Compliance Lead", risk)):
    emp[n] = Emp.search([("user_id", "=", u[n].id)], limit=1) or Emp.create({"name": n, "user_id": u[n].id})
    emp[n].write({"department_id": d.id, "job_title": job, "parent_id": emp["Khalid M."].id if n != "Khalid M." else False})
for d, n in ((gm, "Khalid M."), (fin, "Khalid M."), (buy, "Tariq H."), (risk, "Bandar M.")):
    d.manager_id = emp[n]

Role = env["sova.role.profile"].sudo(); role = {}
for i, (code, n, name, ar, mission, mar, d, agent, an, aar, can) in enumerate((
    ("manager", "Khalid M.", "General Manager", "المدير العام", "Decides and answers for the company", "يقرر ويتحمل المسؤولية", gm, "board", "Board Reporter", "وكيل تقارير الإدارة", ("publish",)),
    ("finance", "Omar K.", "Accountant", "المحاسب", "Pays suppliers correctly and on time", "دفع مستحقات الموردين بشكل صحيح وفي موعدها", fin, "finance", "Finance Agent", "وكيل المالية", ("pay", "publish")),
    ("purchasing", "Tariq H.", "Purchasing Lead", "قائد المشتريات", "Knows the suppliers and what was agreed", "يعرف الموردين وما اتُّفق عليه", buy, "purchasing", "Purchasing Agent", "وكيل المشتريات", ("draft",)),
    ("compliance", "Bandar M.", "Compliance Lead", "قائد الالتزام", "Keeps the proof and closes the gaps", "يحفظ الأدلة ويعالج الثغرات", risk, "compliance", "Compliance Agent", "وكيل الالتزام", ("raise",)))):
    v = {"name": name, "mission": mission, "department_id": d.id, "agent_code": agent, "agent_name": an, "agent_active": True, "sequence": i + 1, **{f"can_{f}": f in can for f in ("pay", "publish", "draft", "raise", "reschedule", "reassign")}}
    r = Role.search([("code", "=", code)])
    if not r:
        r = Role.create({"code": code, "user_id": u[n].id, **v})
    r.write(v); env.cr.execute("UPDATE sova_role_profile SET user_id=%s WHERE id=%s", (u[n].id, r.id)); r.invalidate_recordset()
    role[code] = tr(r, name=ar, mission=mar, agent_name=aar)
role["finance"].handoff_id, role["purchasing"].handoff_id, role["compliance"].handoff_id = role["purchasing"], role["finance"], role["manager"]

Pol = env["sova.policy.passage"]
for code, r, name, ar, en, art in (
    ("PAY-01", "finance", "Paying suppliers", "الدفع للموردين", "A supplier is paid when the order, the receipt and the bill match. Goods that have not arrived are not paid.", "يُدفع للمورد عندما يتطابق أمر الشراء والاستلام والفاتورة. ولا يُدفع ثمن بضاعة لم تصل."),
    ("PAY-02", "purchasing", "Changed bank accounts", "تغيير الحساب البنكي", "A new bank account is never paid because a message or a bill says so. Purchasing asks the supplier through the contact on file, never through the contact in the message.", "لا يُدفع إلى حساب بنكي جديد لمجرد أن رسالة أو فاتورة تطلب ذلك. تسأل المشتريات المورد عبر جهة الاتصال المسجلة، لا عبر الجهة المذكورة في الرسالة."),
    ("PAY-03", "finance", "Large payments", "المدفوعات الكبيرة", "An agent may pay matched bills up to 100,000. Above that a person in finance approves each payment.", "يجوز للوكيل دفع الفواتير المطابقة حتى 100,000. وما زاد عن ذلك يعتمده شخص في المالية."),
    ("PAY-04", "finance", "Bills received twice", "الفواتير المكررة", "The same goods are paid once. A second bill for the same delivery is held until the supplier explains it.", "تُدفع قيمة البضاعة مرة واحدة. وتوقف الفاتورة الثانية للتسليم نفسه حتى يوضح المورد."),
    ("AI-01", "manager", "What an AI agent may do", "ما يجوز لوكيل الذكاء الاصطناعي", "An agent works for one role and never beyond that role's rights. The same rules hold for people and agents. An agent never sends a message outside the company.", "يعمل الوكيل لدور واحد ولا يتجاوز صلاحياته. وتسري القواعد نفسها على الناس والوكلاء. ولا يرسل الوكيل رسالة إلى خارج الشركة."),
    ("AI-02", "compliance", "Evidence", "الأدلة", "Every refusal and every approval leaves a record. A finding names the record that proves it.", "يترك كل رفض وكل موافقة سجلاً. وتذكر كل ملاحظة السجل الذي يثبتها.")):
    rec = Pol.search([("code", "=", code)]) or Pol.create({"code": code, "name": name, "body_en": en, "body_ar": art, "role_id": role[r].id})
    tr(rec, name=ar)
Proj = env["project.project"]
for n, ar in (("Finance Control", "متابعة المالية"), ("Operations Control", "متابعة العمليات")):
    p = Proj.search([("name", "=", n)], limit=1) or Proj.create({"name": n})
    p.write({"sova_class": "internal", "privacy_visibility": "employees", "user_id": u["Khalid M."].id}); tr(p, name=ar)
for n in ("New", "In Progress", "Done"):
    if not env["project.task.type"].search([("name", "=", n)]):
        env["project.task.type"].create({"name": n, "project_ids": [(6, 0, Proj.search([("name", "in", ["Finance Control", "Operations Control"])]).ids)]})

def iban(seed):  # correct check digits, bank code 99 does not exist
    body = "99" + f"{seed:018d}"
    return f"SA{98 - int(body + '281000') % 97:02d}{body}"
journal = env["account.journal"].search([("type", "=", "bank"), ("company_id", "=", co.id)], limit=1)
journal.write({"name": "Main bank (demo)"})
for j in env["account.journal"].search([("type", "=", "purchase"), ("company_id", "=", co.id)]):
    j.write({"name": "Vendor bills", "code": "BILL"})
Partner, Bank, Product = env["res.partner"], env["res.partner.bank"], env["product.product"]
# Decision numbers never repeat, because the durable workflow of a decision is named after its number.
env.cr.execute("SELECT setval('sova_decision_id_seq', %s)", (int(__import__("time").time()) - 1_790_000_000,))
bills = {}
for k, b in enumerate(DATA[SET]):
    slug = b["supplier"].lower().split()[0]
    s = Partner.search([("name", "=", b["supplier"])], limit=1) or Partner.create({"name": b["supplier"], "is_company": True, "supplier_rank": 1, "email": f"accounts@{slug}.example", "country_id": env.ref("base.sa").id})
    good = s.bank_ids.filtered("allow_out_payment")[:1]
    if not good:
        good = Bank.sudo().create({"partner_id": s.id, "account_number": iban(4000 + s.id)})
        env.cr.execute("UPDATE res_partner_bank SET allow_out_payment = true WHERE id = %s", (good.id,)); good.invalidate_recordset()
    account = good
    if b.get("account") == "new":
        account = Bank.sudo().create({"partner_id": s.id, "account_number": iban(770000 + k)})
    price, billed = b["price"], b.get("billed_price", b["price"])
    if b.get("again"):
        line = bills[b["again"]].invoice_line_ids.purchase_line_id
    else:
        product = Product.create({"name": b["item"], "is_storable": True, "standard_price": price, "supplier_taxes_id": [(5,)], "taxes_id": [(5,)]})
        po = env["purchase.order"].create({"partner_id": s.id, "currency_id": sar.id, "user_id": u["Tariq H."].id, "order_line": [(0, 0, {"product_id": product.id, "product_qty": b["qty"], "price_unit": price, "tax_ids": [(5,)]})]})
        po.button_confirm()
        got = b.get("received", b["qty"])
        if got:
            for mv in po.picking_ids.move_ids:
                mv.quantity = got; mv.picked = True
            po.picking_ids.with_context(skip_backorder=True)._action_done()
        line = po.order_line
    m = env["account.move"].create({"move_type": "in_invoice", "partner_id": s.id, "ref": b["ref"], "invoice_date": today - timedelta(days=20), "invoice_date_due": today + timedelta(days=1 + k // 3), "currency_id": sar.id, "invoice_user_id": u["Omar K."].id, "partner_bank_id": account.id, "sova_note": b["note"],
        "invoice_line_ids": [(0, 0, {"product_id": line.product_id.id, "name": b["item"], "quantity": b["qty"], "price_unit": billed, "purchase_line_id": line.id, "tax_ids": [(5,)]})]})
    m.partner_bank_id = account
    m.action_post()
    bills[b["ref"]] = m
env.cr.commit()
key = env["res.users.apikeys"].with_user(svc).sudo()._generate("rpc", "agentops", None) if not os.environ.get("KEEP_KEY") else None
env.cr.commit()
if key:
    print(f"AGENTOPS_ODOO_KEY={key}")
for ref, m in bills.items():
    print("BILL", m.id, ref, m.amount_total, m.sova_class, m.sova_check_text)
