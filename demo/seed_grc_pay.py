# Fictional data for the payment workflow in the demo copy of Shahin GRC.   python manage.py shell < demo/seed_grc_pay.py
from iam.models import Folder
from core.models import Perimeter, FindingsAssessment, Finding, AppliedControl, Asset
from core.tenancy import context
context.set_current(context.TenantContext(tenant_id="demo", slug="demo", db_alias="default", db_name="demo", db_user="demo", hostname="localhost"))
f, _ = Folder.objects.get_or_create(name="Najd Trading (demo)", defaults={"parent_folder": Folder.get_root_folder(), "content_type": Folder.ContentType.DOMAIN, "description": "Fictional company for a demonstration"})
p, _ = Perimeter.objects.get_or_create(name="Supplier payments", folder=f)
for n, d in (("Supplier bank accounts", "Tuwaiq ERP"), ("Supplier bills", "Tuwaiq ERP"), ("Role agents", "SOVA agents on OpenClaw")):
    Asset.objects.get_or_create(name=n, folder=f, defaults={"description": d})
for i, (n, d) in enumerate((("One payment check for people and agents", "SOVA Kernel decides before a payment is recorded"), ("New accounts are confirmed through the contact on file", "PAY-02"), ("Approval above 100,000", "PAY-03"), ("Hash-chained evidence record", "Every decision can be checked later"))):
    if not AppliedControl.objects.filter(name=n, folder=f).exists():
        AppliedControl.objects.bulk_create([AppliedControl(name=n, folder=f, description=d, status="active", ref_id=f"NT-{i+1:02d}")])
a, _ = FindingsAssessment.objects.get_or_create(name="Payment findings from SOVA agents", folder=f, defaults={"perimeter": p, "category": "self_identified", "status": "in_progress", "ref_id": "SOVA-PAY", "description": "Raised by the Compliance Agent. Each one names the evidence record that proves it."})
Finding.objects.filter(findings_assessment=a).delete()
print(f"AGENTOPS_GRC_ASSESSMENT={a.id}")
