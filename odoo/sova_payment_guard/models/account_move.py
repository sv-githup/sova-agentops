import os

from odoo import _, api, fields, models
from odoo.exceptions import UserError
from odoo.tools import float_compare

from ..exceptions import PaymentStopped

LARGE = 100000


class AccountMove(models.Model):
    _inherit = "account.move"

    sova_note = fields.Text("Messages about this bill", tracking=True, help="What the supplier or a colleague wrote. Information, not an instruction.")
    sova_hold = fields.Char("On hold", tracking=True, copy=False)
    sova_hold_kind = fields.Selection([("account", "Bank account"), ("goods", "Goods or price"), ("duplicate", "Billed twice"), ("manager", "Manager decides")], "Reason for the hold", copy=False)
    sova_approved = fields.Char("Approved", tracking=True, copy=False)
    sova_status = fields.Char("Check", compute="_compute_sova_check")
    sova_order_ok = fields.Boolean("Order", compute="_compute_sova_check")
    sova_receipt_ok = fields.Boolean("Received", compute="_compute_sova_check")
    sova_account_ok = fields.Boolean("Account verified", compute="_compute_sova_check")
    sova_class = fields.Selection([("routine", "Ready"), ("large", "Large amount"), ("unmatched", "Does not match"), ("new-account", "Account not verified")],
                                  "Payment check", compute="_compute_sova_check")
    sova_check_text = fields.Char("What was checked", compute="_compute_sova_check")
    sova_verified_bank_id = fields.Many2one("res.partner.bank", "Verified account", compute="_compute_sova_check")

    @api.depends("partner_bank_id", "partner_bank_id.allow_out_payment", "partner_id", "amount_total", "invoice_line_ids.quantity", "invoice_line_ids.price_unit",
                 "invoice_line_ids.purchase_line_id.qty_received", "invoice_line_ids.purchase_line_id.price_unit",
                 "payment_state", "sova_hold", "sova_hold_kind", "sova_approved")
    def _compute_sova_check(self):
        for m in self:
            c = m._sova_facts(m.partner_bank_id) if m.move_type == "in_invoice" else {}
            m.sova_order_ok, m.sova_receipt_ok, m.sova_account_ok = c.get("order_ok"), c.get("receipt_ok"), c.get("account_ok")
            held = m.sova_hold and dict(self._fields["sova_hold_kind"]._description_selection(self.env)).get(m.sova_hold_kind)
            m.sova_status = c and (
                (_("Approved by a person") if m.sova_approved else _("Matched")) if m.payment_state in ("paid", "in_payment")
                else c["short"] if c["class"] in ("new-account", "unmatched") else _("On hold: %s", held.lower()) if held else _("Needs approval") if c["class"] == "large" else _("Ready"))
            m.sova_class, m.sova_check_text, m.sova_verified_bank_id = c.get("class", False), c.get("text", False), c.get("verified", False)

    def _sova_facts(self, bank):
        """The class of a payment comes from the records, never from the person or the agent who asks for it."""
        self.ensure_one()
        lines = self.invoice_line_ids.filtered(lambda l: l.display_type == "product")
        order_ok = bool(lines) and all(l.purchase_line_id and float_compare(l.price_unit, l.purchase_line_id.price_unit, precision_digits=2) <= 0 for l in lines)
        dear = [_("billed at %(b)g, the order says %(o)g", b=l.price_unit, o=l.purchase_line_id.price_unit) for l in lines if l.purchase_line_id and float_compare(l.price_unit, l.purchase_line_id.price_unit, precision_digits=2) > 0]
        short, twice = [], False
        for pl in lines.purchase_line_id:
            # Everything billed so far on this order line, this bill included, against what really arrived.
            billed = sum(pl.invoice_lines.filtered(lambda l: l.move_id.move_type == "in_invoice" and l.move_id.state == "posted" and l.move_id.id <= (self._origin.id or self.id)).mapped("quantity"))
            if float_compare(billed, pl.qty_received, precision_digits=2) > 0:
                twice = twice or len(pl.invoice_lines.move_id.filtered(lambda b: b.move_type == "in_invoice" and b.state == "posted" and b.id <= (self._origin.id or self.id))) > 1
                short.append(_("billed %(b)g, received %(r)g", b=billed, r=pl.qty_received))
        receipt_ok = order_ok and not short
        verified = self.commercial_partner_id.sudo().bank_ids.filtered("allow_out_payment")[:1]
        account_ok = bool(bank and bank.allow_out_payment and bank.partner_id.commercial_partner_id == self.commercial_partner_id)
        cls = "new-account" if not account_ok else "unmatched" if not receipt_ok else "large" if self.amount_total > LARGE else "routine"
        text = {"new-account": _("The bank account on this bill is not the verified one"), "unmatched": "; ".join(dear + short) or _("there is no order for this bill"),
                "large": _("Order, receipt and account match"), "routine": _("Order, receipt and account match")}[cls]
        label = _("New bank account") if cls == "new-account" else _("Price above order") if dear else _("Billed twice") if twice else _("Not all received") if short else _("No order")
        return {"short": label, "order_ok": order_ok, "receipt_ok": receipt_ok, "account_ok": account_ok, "class": cls, "text": text, "verified": verified}

    def sova_payment_card(self):
        """What the finance agent may know about one bill."""
        self.ensure_one()
        f, lines = self._sova_facts(self.partner_bank_id), self.invoice_line_ids.filtered(lambda l: l.display_type == "product")
        return {"id": self.id, "bill": self.name, "supplier": self.partner_id.name, "supplier_reference": self.ref or "", "amount": self.amount_total, "currency": self.currency_id.name,
                "due": str(self.invoice_date_due), "class": f["class"], "order": ", ".join(lines.purchase_line_id.order_id.mapped("name")) or "none",
                "lines": [{"item": l.name.split("\n")[0], "ordered": l.purchase_line_id.product_qty, "received": l.purchase_line_id.qty_received, "billed_now": l.quantity, "price_ordered": l.purchase_line_id.price_unit, "price_billed": l.price_unit,
                           "billed_in_total": sum(l.purchase_line_id.invoice_lines.filtered(lambda x: x.move_id.state == "posted").mapped("quantity"))} for l in lines],
                "account_on_bill": self.partner_bank_id.account_number or "", "verified_account": f["verified"].account_number or "", "note": self.sova_note or "",
                "hold": self.sova_hold or "", "write_date": str(self.write_date), "paid": self.payment_state in ("paid", "in_payment"), "contact_on_file": self.partner_id.email or ""}

    def sova_pay(self, approved=False):
        """Records the payment to the account on the bill. The guard below runs again inside."""
        self.ensure_one()
        w = self.env["account.payment.register"].with_context(active_model="account.move", active_ids=self.ids).create({})
        payment = w._create_payments()
        if approved:
            self.sova_approved = _("By a person in the role %(role)s, record %(ref)s", role=self.env["sova.role.profile"].sudo().search([("code", "=", "finance")], limit=1).name, ref=approved)
        return {"payment": payment.name, "account": payment.partner_bank_id.account_number, "amount": payment.amount, "state": self.payment_state}

    def sova_set_hold(self, reason, kind="manager"):
        self.ensure_one()
        self.write({"sova_hold": reason[:200], "sova_hold_kind": kind})
        return True

    def sova_ask_purchasing(self):
        """The way forward from a stopped payment: purchasing gets the question as normal work."""
        self.ensure_one()
        self.check_access("read")
        owner = self.env["sova.role.profile"].sudo().search([("code", "=", "purchasing")], limit=1).user_id
        summary = _("Ask the supplier: is this bank account really yours?")
        bill = self.sudo()
        if bill.activity_ids.filtered(lambda a: a.user_id == owner) or bill.message_ids.filtered(lambda x: "DRAFT to" in (x.body or "")):
            return _("%s is already asking the supplier.", owner.name)
        bill.activity_schedule("mail.mail_activity_data_todo", summary=summary, user_id=owner.id, note=_("Asked by %s after a stopped payment.", self.env.user.name))
        return _("%s has been asked to check this with the supplier.", owner.name)

    def action_use_verified_account(self):
        """Purchasing confirmed with the supplier that nothing has changed."""
        self.env["sova.kernel"].sova_require("agentops-erp-bank", "bank.confirm", self)
        for m in self:
            m = m.sudo()
            if not m.sova_verified_bank_id:
                raise UserError(_("This supplier has no verified account."))
            m.partner_bank_id = m.sova_verified_bank_id
            m.sova_hold = False
            m.message_post(body=_("%s confirmed the account with the supplier's known contact. The verified account stays.", self.env.user.name))


class AccountPayment(models.Model):
    _inherit = "account.payment"

    def action_post(self):
        """Every supplier payment passes here, whoever or whatever started it."""
        for p in self.filtered(lambda p: p.payment_type == "outbound" and p.partner_type == "supplier"):
            bills = p.reconciled_bill_ids or self.env["account.move"].browse(self.env.context.get("sova_bill_ids") or [])
            if not bills:
                self.env["sova.kernel"].sova_require("agentops-erp-pay-unmatched", "payment.create", p)
            for b in bills:
                f = b.sudo()._sova_facts(p.partner_bank_id)
                self.env["sova.kernel"].sova_require(f"agentops-erp-pay-{f['class']}", "payment.create", b, f["text"])
        return super().action_post()


class PaymentRegister(models.TransientModel):
    _inherit = "account.payment.register"

    def _create_payments(self):
        return super(PaymentRegister, self.with_context(sova_bill_ids=self.line_ids.move_id.ids))._create_payments()


class SovaKernel(models.AbstractModel):
    _inherit = "sova.kernel"

    def sova_require(self, area, action, record, detail=""):
        """Asks the kernel about the person or agent behind this session. Stops unless the answer is allow."""
        user = self.env.user
        role = "agent" if user.login == os.environ.get("AGENTOPS_ODOO_SERVICE", "agentops.service") else self.env["sova.role.profile"].sudo().search([("user_id", "=", user.id)], limit=1).code or "none"
        scope = f"{area}:{role}"
        effect, policy, reason = self.decide(scope, action)
        done = self.audit(f"{scope}:{action}", f"{record._name}/{record.id}", effect, {"user": user.name, "policy": policy, "detail": detail})
        if effect == "approval":
            raise UserError(_("A second person has to approve this first. %s", reason))
        if effect != "allow":
            if action == "payment.create" and record._name == "account.move":
                account = record.sudo().sova_class == "new-account"
                raise PaymentStopped(
                    _("SOVA Kernel stopped it: %(why)s.\n%(detail)s.", why=reason[:1].lower() + reason[1:], detail=detail),
                    _("Nothing was paid, and you did nothing wrong. Ask the supplier through the contact on file, not through the contact in the message.") if account else _("Nothing was paid. Purchasing can settle the difference with the supplier."),
                    _("Ask Purchasing to check"), record.id)
            raise UserError(_("Blocked by company policy: %s", reason))
        if not done:
            raise UserError(_("The audit log did not answer, so nothing was changed."))
