from odoo import api, models


class PartnerBank(models.Model):
    _inherit = "res.partner.bank"

    def write(self, vals):
        # Whoever pays may not also declare a new account safe.
        if vals.get("allow_out_payment") and not self.env.su and any(not b.allow_out_payment for b in self):
            for b in self:
                self.env["sova.kernel"].sova_require("agentops-erp-bank", "bank.verify", b)
        return super().write(vals)

    @api.model_create_multi
    def create(self, vals_list):
        banks = super().create(vals_list)
        if not self.env.su:
            for b in banks.filtered("allow_out_payment"):
                self.env["sova.kernel"].sova_require("agentops-erp-bank", "bank.verify", b)
        return banks
