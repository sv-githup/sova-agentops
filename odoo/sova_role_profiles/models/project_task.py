import os

from odoo import _, api, fields, models
from odoo.exceptions import UserError


class Project(models.Model):
    _inherit = "project.project"

    sova_class = fields.Selection([("internal", "Internal"), ("customer", "Customer promise"), ("safety", "Safety")],
                                  "Work class", default="safety", required=True,
                                  help="Decides which company policy applies. New projects start with the strictest one.")


class ProjectTask(models.Model):
    _inherit = "project.task"

    def _sova_check(self, action, detail=None):
        """People follow the same kernel as agents. The agents' own account is checked in the OpenClaw plugin,
        before it reaches Odoo, so it is not asked about twice."""
        user = self.env.user
        if self.env.su or user.login == os.environ.get("AGENTOPS_ODOO_SERVICE", "agentops.service"):
            return
        role = self.env["sova.role.profile"].sudo().search([("user_id", "=", user.id)], limit=1).code or "none"
        kernel = self.env["sova.kernel"]
        for task in self.sudo():
            scope = f"agentops-erp-{task.project_id.sova_class or 'safety'}:{role}"
            effect, policy, reason = kernel.decide(scope, action)
            done = kernel.audit(f"{scope}:{action}", f"project.task/{task.id}", effect, {"user": user.name, "policy": policy, **(detail or {})})
            if effect == "allow" and not done:
                raise UserError(_("The audit log did not answer, so nothing was changed."))
            if effect == "approval":
                raise UserError(_("A second person has to approve this first. %s", reason))
            if effect != "allow":
                raise UserError(_("Blocked by company policy: %s", reason))

    @api.model_create_multi
    def create(self, vals_list):
        tasks = super().create(vals_list)
        tasks._sova_check("task.create")
        return tasks

    def write(self, vals):
        actions = []
        if "date_deadline" in vals and any(t.date_deadline for t in self):
            actions.append("task.reschedule")
        if "user_ids" in vals and any(t.user_ids for t in self):
            actions.append("task.reassign")
        if vals.get("state") == "1_canceled":
            actions.append("task.cancel")
        if not actions and set(vals) & {"name", "description", "stage_id", "state", "priority", "project_id", "allocated_hours", "depend_on_ids", "active", "date_deadline", "user_ids"}:
            actions.append("task.update")
        for action in actions:
            self._sova_check(action, {"fields": sorted(vals)})
        return super().write(vals)

    def unlink(self):
        self._sova_check("task.delete")
        return super().unlink()
