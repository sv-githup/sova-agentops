import logging
import os

import requests

from odoo import models

_logger = logging.getLogger(__name__)


class SovaKernel(models.AbstractModel):
    """Asks the policy kernel. The address and token come from the server environment, never from the database.
    No answer means no."""
    _name = "sova.kernel"
    _description = "Policy kernel client"

    def _call(self, method, path, **kw):
        url, token = os.environ.get("AGENTOPS_KERNEL_URL"), os.environ.get("AGENTOPS_ERP_TOKEN")
        if not url or not token:
            raise requests.RequestException("the kernel is not configured")
        res = requests.request(method, url + path, headers={"X-SOVA-Kernel-Token": token}, timeout=5, **kw)
        res.raise_for_status()
        return res.json()

    def decide(self, scope, action):
        try:
            r = self._call("GET", "/policy/check", params={"scope": scope, "action": action})
            if r.get("effect") in ("allow", "approval", "deny"):
                return r["effect"], r.get("id") or "default", r.get("reason") or ""
        except (requests.RequestException, ValueError) as e:
            _logger.warning("Policy kernel: %s", type(e).__name__)
        return "deny", "fail-closed", "The policy kernel gave no decision"

    def audit(self, action, target, effect, detail):
        try:
            self._call("POST", "/audit", json={"action": action, "target": target, "effect": effect, "detail": detail})
            return True
        except (requests.RequestException, ValueError) as e:
            _logger.warning("Policy kernel audit: %s", type(e).__name__)
            return False
