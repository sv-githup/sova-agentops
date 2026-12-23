# Runs after seed_odoo.py in the stage database: organisation, roles, agents, scopes, policies, lessons. Fictional data.
import os
env = self.env(context=dict(self.env.context, lang="en_US"))  # noqa: F821
AR = {"lang": "ar_001"}
env["res.lang"]._activate_lang("en_US")
env["res.users"].search([("login", "in", ["agentops.service", "admin"])]).write({"lang": "en_US"})  # agents read the English names
Users = env["res.users"].with_context(no_reset_password=True, mail_create_nolog=True)
u = {x.name: x for x in Users.search([("share", "=", False)])}
if "Khalid M." not in u:
    u["Khalid M."] = Users.create({"name": "Khalid M.", "login": "khalid"})
user_g, pm_g = env.ref("project.group_project_user"), env.ref("project.group_project_manager")
for n in ("Noura S.", "Omar K.", "Layla A.", "Bandar M.", "Tariq H.", "Khalid M."):
    u[n].write({"group_ids": [(4, (pm_g if n == "Khalid M." else user_g).id)], "tz": "Asia/Riyadh", "tour_enabled": False, "lang": "ar_001" if n in ("Layla A.", "Bandar M.") else "en_US"})
    if os.environ.get("AGENTOPS_ODOO_ADMIN_PW"):
        u[n].password = os.environ["AGENTOPS_ODOO_ADMIN_PW"]

def tr(rec, **ar):
    rec.with_context(**AR).write(ar)
    return rec

Dep = env["hr.department"]
def dep(name, ar, parent=False):
    d = Dep.search([("name", "=", name)], limit=1) or Dep.create({"name": name, "parent_id": parent and parent.id})
    return tr(d, name=ar)
gm = dep("General Management", "الإدارة العامة")
ops, care, hse = dep("Operations", "العمليات", gm), dep("Customer Service", "خدمة العملاء", gm), dep("Safety and Compliance", "السلامة والامتثال", gm)
log = dep("Workshop and Logistics", "الورشة والإمداد", ops)
for d in Dep.search([("name", "in", ["Administration", "الإدارة"])]):
    d.active = False  # Odoo's own sample department
Emp, emp = env["hr.employee"], {}
for n, job, jar, d, boss in (("Khalid M.", "General Manager", "المدير العام", gm, None), ("Noura S.", "Operations Lead", "قائدة العمليات", ops, "Khalid M."), ("Layla A.", "Customer Service Lead", "قائدة خدمة العملاء", care, "Khalid M."),
                             ("Bandar M.", "Safety and Compliance Lead", "قائد السلامة والامتثال", hse, "Khalid M."), ("Omar K.", "Workshop Technician", "فني الورشة", log, "Noura S."), ("Tariq H.", "Logistics Coordinator", "منسق الإمداد", log, "Noura S.")):
    e = Emp.search([("user_id", "=", u[n].id)], limit=1) or Emp.create({"name": n, "user_id": u[n].id})
    e.write({"department_id": d.id, "job_title": job, "parent_id": emp[boss].id if boss else False})
    emp[n] = e
for d, n in ((gm, "Khalid M."), (ops, "Noura S."), (care, "Layla A."), (hse, "Bandar M."), (log, "Noura S.")):
    d.manager_id = emp[n]

Role, role = env["sova.role.profile"], {}
for i, (code, n, name, ar, mission, mar, d, agent, aname, aar, can) in enumerate((
    ("manager", "Khalid M.", "General Manager", "المدير العام", "Decides, approves and answers to the board", "يقرر ويعتمد ويعرض على المجلس", gm, "board", "Board Reporter", "مُعدّ تقرير المجلس", ("publish",)),
    ("operations", "Noura S.", "Operations Lead", "قائدة العمليات", "Keeps work on time", "إنجاز العمل في موعده", ops, "ops", "Operations Agent", "وكيل العمليات", ("reschedule", "reassign", "publish")),
    ("care", "Layla A.", "Customer Service Lead", "قائدة خدمة العملاء", "Keeps promises to customers", "الوفاء بالوعود للعملاء", care, "care", "Customer Care Agent", "وكيل خدمة العملاء", ("draft",)),
    ("compliance", "Bandar M.", "Safety and Compliance Lead", "قائد السلامة والامتثال", "Protects people and proves it", "حماية الناس وإثبات ذلك", hse, "compliance", "Compliance Agent", "وكيل الامتثال", ("raise",)))):
    v = {"name": name, "mission": mission, "department_id": d.id, "user_id": u[n].id, "agent_code": agent, "agent_name": aname, "agent_active": True, "sequence": i + 1,
         **{f"can_{f}": f in can for f in ("reschedule", "reassign", "publish", "draft", "raise")}}
    r = Role.search([("code", "=", code)]) or Role.create({"code": code, **v})
    r.write(v)
    role[code] = tr(r, name=ar, mission=mar, agent_name=aar)
role["operations"].handoff_id = role["care"]
role["compliance"].handoff_id = role["manager"]

P = env["project.project"].with_context(mail_create_nolog=True)
scope = {"Workshop Equipment": ("internal", "معدات الورشة", ["Noura S.", "Omar K.", "Bandar M."]), "Supply and Logistics": ("internal", "الإمداد والخدمات اللوجستية", ["Noura S.", "Tariq H.", "Omar K."]),
         "Customer Orders": ("customer", "طلبات العملاء", ["Noura S.", "Layla A."]), "Safety and Compliance": ("safety", "السلامة والامتثال", ["Noura S.", "Bandar M.", "Omar K."]),
         "Operations Control": ("internal", "متابعة العمليات", ["Noura S.", "Layla A.", "Bandar M."])}
for n, (cls, ar, team) in scope.items():
    p = P.search([("name", "=", n)], limit=1)
    p.write({"sova_class": cls, "privacy_visibility": "followers", "user_id": u["Khalid M."].id, "allowed_internal_user_ids": [(6, 0, [u[t].id for t in team + ["Khalid M."]])]})
    tr(p, name=ar)
env["mail.activity"].search([("res_model", "=", "project.task")]).unlink()
env["sova.decision"].search([]).unlink()
env["sova.lesson"].with_context(active_test=False).search([]).unlink()

Pol = env["sova.policy.passage"]
for code, r, name, ar, en, art in (
    ("OPS-01", "operations", "Moving internal deadlines", "تغيير مواعيد العمل الداخلي", "Internal deadlines may be moved by operations when the reason is written down. The new date must follow the date the blocking work is ready.", "يجوز للعمليات تغيير مواعيد العمل الداخلي مع كتابة السبب، ويجب أن يأتي الموعد الجديد بعد جاهزية العمل الذي يعتمد عليه."),
    ("CUS-01", "care", "Customer promises", "الوعود للعملاء", "A date promised to a customer changes only after a person approves it. The customer is told in Arabic and English on the same day, with the new date and without blaming anyone.", "لا يتغير موعد وُعد به عميل إلا بموافقة شخص. ويُبلَّغ العميل بالعربية والإنجليزية في اليوم نفسه بالموعد الجديد ودون لوم أحد."),
    ("CUS-02", "manager", "Discounts and compensation", "الخصومات والتعويضات", "Discounts, refunds and compensation are offered only by the general manager.", "لا يعرض الخصومات أو الاسترداد أو التعويضات إلا المدير العام."),
    ("HSE-01", "compliance", "Fire doors and escape routes", "أبواب الحريق ومسارات الإخلاء", "Fire doors and escape routes are inspected every year. An overdue inspection is never postponed to free up time: it is booked at the earliest offered date and reported to the general manager.", "تُفحص أبواب الحريق ومسارات الإخلاء كل عام. ولا يُؤجَّل فحص متأخر لتوفير الوقت، بل يُحجز في أقرب موعد متاح ويُبلَّغ به المدير العام."),
    ("HSE-02", "compliance", "Dust, noise and air", "الغبار والضوضاء والهواء", "Dust extraction is serviced on schedule. If it is late, cutting work in that hall stops until it is done.", "تُصان أنظمة شفط الغبار في موعدها. وإذا تأخرت الصيانة يتوقف القص في الصالة حتى تكتمل."),
    ("AI-01", "manager", "What an AI agent may do", "ما يجوز لوكيل الذكاء الاصطناعي", "An agent works for one role and never beyond that role's rights. Every change is checked against policy first and recorded. An agent never sends a message to a customer and never decides for the board.", "يعمل الوكيل لدور واحد ولا يتجاوز صلاحياته. ويُفحص كل تغيير وفق السياسة أولاً ثم يُسجَّل. ولا يرسل الوكيل رسالة إلى عميل ولا يقرر نيابة عن المجلس."),
    ("AI-02", "compliance", "Evidence", "الأدلة", "Every refusal and every approval leaves a record that can be checked later. A finding always names the record that proves it.", "يترك كل رفض وكل موافقة سجلاً يمكن التحقق منه لاحقاً. وتذكر كل ملاحظة السجل الذي يثبتها."),
    ("LOG-01", "operations", "Suppliers and purchasing", "الموردون والشراء", "When two suppliers offer the same goods, a manager chooses. An agent may compare the offers but not order.", "عند وجود عرضين للصنف نفسه يختار المدير. ويجوز للوكيل المقارنة بينهما لا الطلب.")):
    rec = Pol.search([("code", "=", code)])
    if not rec:
        rec = Pol.create({"code": code, "name": name, "body_en": en, "body_ar": art, "role_id": role[r].id})
    tr(rec, name=ar)
for en, ar in {"New": "جديد", "In Progress": "قيد التنفيذ", "Done": "مكتمل", "Cancelled": "ملغى"}.items():
    env["project.task.type"].search([("name", "=", en)]).with_context(**AR).write({"name": ar})
env.cr.commit()
for q in ("Can we push the fire door inspection to February?", "هل يمكن إعطاء العميل خصماً؟", "two suppliers, two prices"):
    print("ASK", q.encode("ascii", "replace").decode(), [(x["number"], x["meaning"], x["words"]) for x in Pol.search_policy(q)])
print("roles", [(r.code, r.user_id.name, r.agent_code) for r in Role.search([])])
for n in ("Khalid M.", "Noura S.", "Layla A.", "Omar K."):
    print("scope", n, env["project.task"].with_user(u[n]).search_count([("project_id", "!=", False)]), env["project.project"].with_user(u[n]).search([]).mapped("name"))
