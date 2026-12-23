from odoo import _, fields, models


class RoleProfile(models.Model):
    _inherit = "sova.role.profile"

    can_pay = fields.Boolean("Prepare payments", tracking=True)

    def write(self, vals):
        """The agent, its rules and its open work belong to the role. A new person takes all of it over."""
        before = {r.id: r.user_id for r in self}
        res = super().write(vals)
        if vals.get("user_id"):
            for r in self.filtered(lambda r: before[r.id] and before[r.id] != r.user_id):
                todo = self.env["mail.activity"].sudo().search([("user_id", "=", before[r.id].id)])
                bills = self.env["account.move"].sudo().search([("move_type", "=", "in_invoice"), ("state", "=", "posted"), ("payment_state", "=", "not_paid"), ("invoice_user_id", "=", before[r.id].id)])
                todo.write({"user_id": r.user_id.id})
                bills.write({"invoice_user_id": r.user_id.id})
                r.message_post(body=_("%(new)s takes over from %(old)s: %(bills)s open bills, %(todo)s waiting items, the assistant and its rules.",
                                      new=r.user_id.name, old=before[r.id].name, bills=len(bills), todo=len(todo)))
        return res

    def _compute_open_activities(self):
        for role in self:
            role.open_activities = self.env["mail.activity"].sudo().search_count([("user_id", "=", role.user_id.id)]) if role.user_id else 0
