from odoo.exceptions import UserError


class PaymentStopped(UserError):
    """A payment the policy refuses. The dialog says why and offers the next step."""

    def __init__(self, message, help_text, button, bill_id):
        super().__init__(message)
        self.args = (message, help_text, button, bill_id)
