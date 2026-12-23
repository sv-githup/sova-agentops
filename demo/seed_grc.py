# Fictional data for the demo copy of Shahin GRC.   python manage.py shell < demo/seed_grc.py
import os
from datetime import date, timedelta
from knox.models import AuthToken
from iam.models import Folder, User
from core.models import Perimeter, FindingsAssessment, Finding, AppliedControl, Asset
from core.tenancy import context
context.set_current(context.TenantContext(tenant_id="demo", slug="demo", db_alias="default", db_name="demo", db_user="demo", hostname="localhost"))
root = Folder.get_root_folder()
u = User.objects.filter(email=os.environ["CISO_ASSISTANT_SUPERUSER_EMAIL"]).first() or User.objects.create_superuser(email=os.environ["CISO_ASSISTANT_SUPERUSER_EMAIL"], password=os.environ["SHAHIN_ADMIN_PW"])
u.first_name, u.last_name = "Bandar", "M."
u.set_password(os.environ["SHAHIN_ADMIN_PW"]); u.save()
f, _ = Folder.objects.get_or_create(name="Najd Workshop (demo)", defaults={"parent_folder": root, "content_type": Folder.ContentType.DOMAIN, "description": "Fictional company for a demonstration"})
p, _ = Perimeter.objects.get_or_create(name="Workshop operations", folder=f)
for n, d in (("Fire doors in hall B", "Safety equipment"), ("Dust extraction, hall A", "Safety equipment"), ("Customer order records", "Tuwaiq ERP"), ("Role agents", "SOVA agents on OpenClaw")):
    Asset.objects.get_or_create(name=n, folder=f, defaults={"description": d})
for i, (n, d, s) in enumerate((("Policy check before every agent change", "SOVA Kernel decides before anything is written", "active"), ("Human approval for customer promises", "A person sees the exact change before it happens", "active"),
        ("Hash-chained evidence record", "Every decision can be checked later", "active"), ("Yearly fire door inspection", "HSE-01", "to_do"), ("Dust extraction service", "HSE-02", "in_progress"))):
    if not AppliedControl.objects.filter(name=n, folder=f).exists():  # bulk_create: this demo has no outside system to sync with
        AppliedControl.objects.bulk_create([AppliedControl(name=n, folder=f, description=d, status=s, ref_id=f"NW-{i+1:02d}")])
a, _ = FindingsAssessment.objects.get_or_create(name="Findings from SOVA agents", folder=f, defaults={"perimeter": p, "category": "self_identified", "status": "in_progress", "ref_id": "SOVA-2026", "description": "Raised by the Compliance Agent. Each one names the evidence record that proves it."})
Finding.objects.filter(findings_assessment=a).delete()
AuthToken.objects.filter(user=u).delete()
_, token = AuthToken.objects.create(user=u, expiry=timedelta(days=10))
print(f"AGENTOPS_GRC_TOKEN={token}"); print(f"AGENTOPS_GRC_ASSESSMENT={a.id}"); print("AGENTOPS_GRC_URL=http://127.0.0.1:18151")
