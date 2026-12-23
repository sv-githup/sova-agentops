"""Load the demo organisation into SOVA-EC: one workspace per department, one agent per role,
and each person allowed to see only their own. Safe to run again (it stops if already loaded)."""
import json, os, subprocess, sys, time, urllib.error, urllib.request

URL = "http://127.0.0.1:18160"
KEY = open(os.environ["OCC_BOOTSTRAP_SERVICE_KEY_INPUT_FILE"]).read().strip()
CLAW = json.load(open(os.environ["EC_CLAW_CONFIG"]))
MODELS = {"providers": {k: {f: v for f, v in p.items() if f in ("api", "baseUrl", "models")} for k, p in CLAW["models"]["providers"].items()}}
WORK = os.environ["EC_WORK"]
TEAMS = [("operations", "ops", "Operations Agent", "noura"), ("customer-service", "care", "Customer Care Agent", "layla"),
         ("safety-compliance", "compliance", "Compliance Agent", "bandar"), ("general-management", "board", "Board Reporter", "khalid")]


def call(method, path, body=None, headers=None):
    data = None if body is None else json.dumps(body).encode()
    h = {"Content-Type": "application/json", **(headers or {"x-api-key": KEY})}
    if data is None: h.pop("Content-Type")
    try:
        with urllib.request.urlopen(urllib.request.Request(URL + path, data, h, method=method), timeout=20) as r:
            raw = r.read(); return (json.loads(raw).get("data") if raw else None), r.headers
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path} -> {e.code} {e.read().decode()[:500]}")


have = call("GET", "/namespaces")[0]
if [n for n in have if n["name"] == "operations"]: sys.exit("already loaded")
origin = os.environ["OCC_AUTH_BASE_URL"]
_, h = call("POST", "/api/auth/sign-in/email", {"email": "admin@najd.example", "password": os.environ["EC_ADMIN_PW"]}, {"Origin": origin, "Host": "ec.najd.localhost:18443"})
admin = {"Origin": origin, "Host": "ec.najd.localhost:18443", "Cookie": "; ".join(c.split(";")[0] for c in h.get_all("set-cookie") or [])}
people = {p: call("POST", "/api/auth/accounts", {"email": f"{p}@najd.example", "password": os.environ["EC_USER_PW"]}, admin)[0]["principalId"] for *_, p in TEAMS}
spaces = {ns: call("POST", "/namespaces", {"name": ns})[0]["id"] for ns, *_ in TEAMS}
for _ in range(120):  # the worker prepares them all; wait once
    if all(n["status"] == "ready" for n in call("GET", "/namespaces")[0]): break
    time.sleep(1)
for ns, agent, title, person in TEAMS:
    n = spaces[ns]
    a = CLAW["agents"]["entries"][agent]
    cfg = call("POST", f"/namespaces/{n}/configurations", {"kind": "agent", "values": {"agents": {"defaults": {"model": CLAW["agents"]["defaults"]["model"]}}, "models": MODELS, "tools": a.get("tools", {})}})[0]
    body = {"name": title, "configurationId": cfg["id"], "initialWorkspaceFiles": {"AGENTS.md": open(f"{WORK}/{agent}/AGENTS.md").read()}}
    ag = call("POST", f"/namespaces/{n}/agents", body)[0]
    role = call("POST", f"/namespaces/{n}/iam/roles", {"name": f"{title} owner", "permissions": [{"action": "read", "resourceKind": "namespace"}, {"action": "read", "resourceKind": "agent"}, {"action": "read", "resourceKind": "configuration"}]})[0]["id"]
    for who in {person, "khalid"}:
        for kind, rid in (("namespace", n), ("agent", ag["id"]), ("configuration", cfg["id"])):
            call("POST", f"/namespaces/{n}/iam/access-bindings", {"subjectKind": "identity", "subjectId": people[who], "roleId": role, "resourceKind": kind, "resourceId": rid})
    print(title, ag["id"])
