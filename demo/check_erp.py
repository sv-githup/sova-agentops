# People follow the same kernel as agents. Every line is a real try as that person; nothing is kept except the decision test.
env = self.env  # noqa: F821
from odoo.exceptions import UserError, AccessError
U = {x.name: x for x in env["res.users"].search([])}
T = env["project.task"]
def t(name): return T.search([("name", "=", name)], limit=1)
bad = 0
def attempt(want, who, label, fn):
    global bad
    try:
        with env.cr.savepoint():
            fn(); got, why = "allowed", ""
            raise ZeroDivisionError  # undo
    except ZeroDivisionError: pass
    except (UserError, AccessError) as e: got, why = "blocked", str(e).split("\n")[0]
    bad += got != want
    print(("ok  " if got == want else "BAD ") + f"{who:10} {label:34} {got:8} {why[:90]}")
belt, chairs, doors = t("Service the drill press"), t("Pack 40 bookshelves for Al Wadi School"), t("Inspect fire doors in hall B") or t("Check ladders and steps")
as_ = lambda r, n: r.with_user(U[n]).with_context(lang="en_US")
D = "2027-01-15 12:00:00"
attempt("allowed", "Noura S.", "move internal deadline", lambda: as_(belt, "Noura S.").write({"date_deadline": D}))
attempt("blocked", "Noura S.", "move customer promise", lambda: as_(chairs, "Noura S.").write({"date_deadline": D}))
attempt("allowed", "Layla A.", "move customer promise", lambda: as_(chairs, "Layla A.").write({"date_deadline": D}))
attempt("blocked", "Omar K.", "move safety work", lambda: as_(doors, "Omar K.").write({"date_deadline": D}))
attempt("allowed", "Bandar M.", "move safety work", lambda: as_(doors, "Bandar M.").write({"date_deadline": D}))
attempt("blocked", "Omar K.", "see customer work", lambda: as_(t("Confirm colours with Yasmin Store"), "Omar K.").read(["name"]))
attempt("blocked", "Khalid M.", "delete a task", lambda: as_(belt, "Khalid M.").unlink())
attempt("allowed", "Khalid M.", "cancel internal work", lambda: as_(belt, "Khalid M.").write({"state": "1_canceled"}))
attempt("blocked", "Noura S.", "cancel internal work", lambda: as_(belt, "Noura S.").write({"state": "1_canceled"}))
R = {r.code: r for r in env["sova.role.profile"].search([])}
d = env["sova.decision"].create({"name": "TEST book the earliest inspection date", "about": "test", "role_id": R["compliance"].id, "due": "2026-12-29", "source_task_id": doors.id})
attempt("blocked", "Bandar M.", "approve a board decision", lambda: as_(d, "Bandar M.").action_approve())
as_(d, "Khalid M.").action_approve(); env.cr.commit()
print("decision", d.id, d.state, "by", d.decided_by_id.name, "| wrong:", bad)
