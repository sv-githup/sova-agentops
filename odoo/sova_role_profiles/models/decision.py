from odoo import _, fields, models
from odoo.exceptions import UserError


class Decision(models.Model):
    """Proposed by the board agent, decided by a person, turned into a task by a workflow."""
    _name = "sova.decision"
    _description = "Board decision"
    _inherit = ["mail.thread"]
    _order = "id desc"

    name = fields.Char("Decision", required=True)
    about = fields.Text("What it is about")
    source_task_id = fields.Many2one("project.task", "Comes from task")
    report_id = fields.Many2one("project.update", "Board report")
    role_id = fields.Many2one("sova.role.profile", "Role in charge", required=True)
    user_id = fields.Many2one(related="role_id.user_id", string="Person")
    due = fields.Date("Due")
    state = fields.Selection([("proposed", "Waiting for approval"), ("approved", "Approved"), ("rejected", "Rejected"), ("task", "Task created"), ("done", "Done")],
                             "Status", default="proposed", required=True, tracking=True, group_expand=True)
    decided_by_id = fields.Many2one("res.users", "Decided by", readonly=True)
    task_id = fields.Many2one("project.task", "Task", readonly=True)
    workflow_id = fields.Char("Workflow", readonly=True)

    def _decide(self, action, state):
        kernel, user = self.env["sova.kernel"], self.env.user
        role = self.env["sova.role.profile"].sudo().search([("user_id", "=", user.id)], limit=1).code or "none"
        scope = f"agentops-erp-board:{role}"
        for d in self:
            if d.state != "proposed":
                raise UserError(_("This decision is already closed."))
            effect, policy, reason = kernel.decide(scope, action)
            done = kernel.audit(f"{scope}:{action}", f"sova.decision/{d.id}", effect, {"user": user.name, "policy": policy})
            if effect != "allow":
                raise UserError(_("Blocked by company policy: %s", reason))
            if not done:
                raise UserError(_("The audit log did not answer, so nothing was changed."))
            d.sudo().write({"state": state, "decided_by_id": user.id})

    def action_approve(self):
        self._decide("decision.approve", "approved")

    def action_reject(self):
        self._decide("decision.reject", "rejected")


class Lesson(models.Model):
    """What a person taught an agent. Only people write lessons; the agent reads them before every task."""
    _name = "sova.lesson"
    _description = "Lesson for an agent"
    _inherit = ["mail.thread"]

    name = fields.Char("Lesson", required=True, tracking=True, translate=True)
    role_id = fields.Many2one("sova.role.profile", "For role", required=True)
    teacher_id = fields.Many2one("res.users", "Taught by", default=lambda self: self.env.user, readonly=True)
    active = fields.Boolean(default=True, tracking=True)
