import { Component, useProps } from "@odoo/owl";
import { standardErrorDialogProps } from "@web/core/errors/error_dialogs";
import { Dialog } from "@web/core/dialog/dialog";
import { _t } from "@web/core/l10n/translation";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";

// A stopped payment is not a software fault: say why, and offer the next step.
export class PaymentStoppedDialog extends Component {
    static template = "sova_payment_guard.PaymentStopped";
    static components = { Dialog };
    props = useProps({ ...standardErrorDialogProps });
    setup() {
        this.orm = useService("orm");
        this.notification = useService("notification");
        this.title = _t("Payment stopped");
        [this.message, this.help, this.button, this.bill] = this.props.data.arguments;
    }
    async ask() {
        const said = await this.orm.call("account.move", "sova_ask_purchasing", [[this.bill]]);
        this.notification.add(said, { type: "success" });
        this.props.close();
    }
}
registry.category("error_dialogs").add("odoo.addons.sova_payment_guard.exceptions.PaymentStopped", PaymentStoppedDialog);
