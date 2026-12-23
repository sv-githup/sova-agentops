from odoo import _, api, fields, models
from odoo.exceptions import UserError


class RoleProfile(models.Model):
    _name = "sova.role.profile"
    _description = "Role profile"
    _inherit = ["mail.thread"]
    _order = "sequence, id"

    name = fields.Char("Role", required=True, translate=True)
    code = fields.Char("Role code", required=True, help="Used in the scope the policy kernel is asked about")
    sequence = fields.Integer(default=10)
    mission = fields.Char("What the role looks after", translate=True)
    department_id = fields.Many2one("hr.department", "Department")
    user_id = fields.Many2one("res.users", "Person", tracking=True)
    agent_code = fields.Char("OpenClaw agent", help="Agent id in the OpenClaw configuration")
    agent_name = fields.Char("Agent name", translate=True)
    agent_active = fields.Boolean("Agent may work", default=True, tracking=True)
    can_reschedule = fields.Boolean("Change dates", tracking=True)
    can_reassign = fields.Boolean("Change owners", tracking=True)
    can_publish = fields.Boolean("Publish reports", tracking=True)
    can_draft = fields.Boolean("Draft customer messages", tracking=True)
    can_raise = fields.Boolean("Raise findings", tracking=True)
    handoff_id = fields.Many2one("sova.role.profile", "Hands work to")
    open_activities = fields.Integer("Waiting for this role", compute="_compute_open_activities")

    _code_unique = models.Constraint("UNIQUE(code)", "Each role has its own code.")
    _agent_code_unique = models.Constraint("UNIQUE(agent_code)", "Each agent belongs to one role.")

    @api.depends("user_id")
    def _compute_open_activities(self):
        for role in self:
            role.open_activities = self.env["mail.activity"].search_count([("user_id", "=", role.user_id.id), ("res_model", "=", "project.task")]) if role.user_id else 0
