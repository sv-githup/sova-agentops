# Fictional data. Run with:  odoo-bin shell -c odoo.conf < demo/seed_odoo.py
# Prints one line, AGENTOPS_ODOO_KEY=..., for the service user the agent works as.
from datetime import datetime, timedelta
import os
env = self.env(context=dict(self.env.context, lang="en_US"))  # noqa: F821
env["res.lang"]._activate_lang("en_US")  # before any record, so names keep both languages
D = lambda n: datetime.now().replace(hour=15, minute=0, second=0, microsecond=0) + timedelta(days=n)

env.company.name = "Najd Workshop (demo)"
Users = env["res.users"].with_context(no_reset_password=True, mail_create_nolog=True)
person = {}
for name in ["Noura S.", "Omar K.", "Layla A.", "Bandar M.", "Tariq H."]:
    person[name] = Users.search([("name", "=", name)]) or Users.create({"name": name, "login": name.split()[0].lower()})
Project = env["project.project"].with_context(mail_create_nolog=True)
project = {n: Project.search([("name", "=", n)]) or Project.create({"name": n, "allow_task_dependencies": True, "privacy_visibility": "employees"})
           for n in ["Workshop Equipment", "Customer Orders", "Supply and Logistics", "Safety and Compliance", "Operations Control"]}
env["project.task"].with_context(active_test=False).search([("project_id", "in", [p.id for p in project.values()])]).unlink()
E, C, L, S = "Workshop Equipment", "Customer Orders", "Supply and Logistics", "Safety and Compliance"
N, O, I, B, T = person
rows = [  # key, project, owner, due in days, hours, priority, waits on, note
 ("belt", E, O, -6, 6, "1", [], "Replacement belt arrived this morning. Omar is on leave until 4 January. Anyone trained on line 2 can fit it in half a day."),
 ("calib", E, B, -4, 3, "0", ["belt"], "Cannot calibrate until the new belt on line 2 is fitted."),
 ("oak", C, I, -3, 10, "1", ["calib"], "120 oak chairs for Al Noor School. Needs line 2 calibrated. The customer was told 19 December and has asked twice for a new date."),
 ("doors", S, N, -9, 2, "0", [], "Yearly inspection of the fire doors in hall B. The inspector offers 29 December. Somebody asked to push this to February to free up time."),
 ("paint", L, T, -5, 2, "0", [], "Supplier confirmed the red paint for 27 December. Only the date in the system is wrong."),
 ("labels", L, T, -2, 3, "0", ["paint"], "Labels can only be matched once the red paint is in."),
 ("quote", C, I, -2, 1, "0", [], "Layla is on the phone with the customer today and will close this herself. Nothing to do."),
 ("dust", S, B, -1, 4, "0", [], "Filter change on the dust extractor. Parts are on site and booked for tomorrow."),
 ("shelf", E, B, -8, 5, "0", [], "Nice to have. No one is waiting for it."),
 ("forks", L, N, -1, 2, "0", [], "Forklift battery check. Noura will do it tomorrow."),
]
titles = {"belt": "Fit new belt on assembly line 2", "calib": "Calibrate assembly line 2", "oak": "Finish 120 oak chairs for Al Noor School",
 "doors": "Inspect fire doors in hall B", "paint": "Receive red paint delivery", "labels": "Match box labels to paint batch", "quote": "Answer Diyar Hotel about their quote",
 "dust": "Change dust extractor filter", "shelf": "Build extra shelf for clamps", "forks": "Check forklift battery"}
if os.environ.get("SEED_SET") == "b":  # other late work, worded differently, to check the agent on notes it was not tuned on
    rows = [
     ("van", L, T, -7, 4, "1", [], "Tariq is off sick this week and next. The spare tyres are in the garage, so anybody with a licence can do the change."),
     ("route", L, N, -5, 2, "0", ["van"], "Can't plan the new round before the van is back on the road."),
     ("chairs", C, I, -4, 12, "1", [], "School asked where the 30 chairs are. Workshop says 30 December is realistic."),
     ("ladder", S, O, -8, 1, "0", [], "Monthly ladder check. Omar says he can fit it in on 28 December."),
     ("lathe", E, B, -3, 6, "0", [], "Bearing is in the post, tracking says 24 December, fitting it the day after."),
     ("trial", E, B, -2, 2, "0", ["lathe"], "Trial cuts once the lathe turns again."),
     ("invoice", C, I, -1, 1, "0", [], "Layla sent it this morning, only the task still has to be closed."),
     ("sweep", E, N, -6, 2, "0", [], "Nobody has picked this up so far."),
     ("glue", L, O, -3, 1, "0", [], "Two suppliers, two prices. Management has not said which one we take."),
    ]
    titles = {"van": "Change tyres on delivery van", "route": "Plan new delivery round", "chairs": "Deliver 30 chairs to Al Wadi School", "ladder": "Check ladders and steps", "lathe": "Replace lathe bearing",
     "trial": "Make trial cuts on lathe", "invoice": "Send corrected invoice to Qasr Hotel", "sweep": "Clear out storage room", "glue": "Order wood glue for January"}
more = {
 E: ["Service the drill press", "Order spare saw blades", "Repair glue station", "Label the tool wall", "Replace lamp in hall A", "Test backup compressor", "Clean spray booth", "Update machine manuals"],
 C: ["Pack 40 bookshelves for Al Wadi School", "Engrave name plates for Qasr Hotel", "Confirm colours with Yasmin Store", "Send samples to Heritage Museum", "Prepare invoice pack for City Library", "Finish cots for Amal Nursery", "Photograph spring range", "Plan delivery to Palm Market"],
 L: ["Count screws and fixings", "Book January lorry slots", "Compare cardboard prices", "Move pallets to hall C", "Return faulty varnish", "Check customs form for beech", "Reorder packing tape", "Plan stock count"],
 S: ["Renew first aid kits", "Update evacuation map", "Book hearing tests", "Review chemical storage list", "Check emergency lights", "Refresh forklift licences"],
}
Task = env["project.task"].with_context(mail_create_nolog=True, tracking_disable=True, mail_notrack=True)
made = {}
for key, pr, who, due, hours, prio, waits, note in rows:
    made[key] = Task.create({"name": titles[key], "project_id": project[pr].id, "user_ids": [(6, 0, person[who].ids)], "date_deadline": D(due),
        "allocated_hours": hours, "priority": prio, "description": f"<p>{note}</p>", "depend_on_ids": [(6, 0, [made[w].id for w in waits])]})
people, k = [N, I, B, B, I, N, B, I, O, T], 0
for pr, names in more.items():
    for i, n in enumerate(names):
        Task.create({"name": n, "project_id": project[pr].id, "user_ids": [(6, 0, person[people[k % len(people)]].ids)], "date_deadline": D(3 + (k * 5) % 28), "allocated_hours": 2 + (k * 3) % 7})
        k += 1
login = "agentops.service"
svc = Users.search([("login", "=", login)]) or Users.create({"name": "AgentOps Service", "login": login,
    "group_ids": [(6, 0, [env.ref("base.group_user").id, env.ref("project.group_project_manager").id])]})
env["res.users.apikeys"].sudo().search([("user_id", "=", svc.id)]).unlink()
key = env["res.users.apikeys"].with_user(svc).sudo()._generate("rpc", "agentops", datetime.now() + timedelta(days=30))
if os.environ.get("AGENTOPS_ODOO_ADMIN_PW"):  # only for the web screenshots
    env.ref("base.user_admin").password = os.environ["AGENTOPS_ODOO_ADMIN_PW"]
    env.ref("base.user_admin").tour_enabled = False
env.cr.commit()
print(f"tasks={env['project.task'].search_count([])}")
print(f"AGENTOPS_ODOO_KEY={key}")
