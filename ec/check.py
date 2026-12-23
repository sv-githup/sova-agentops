"""Signs in as each demo person and checks that SOVA-EC shows them only their own scope."""
import json, os, sys, urllib.error, urllib.request
URL, O = "http://127.0.0.1:18160", os.environ["OCC_AUTH_BASE_URL"]; HOST = {"Origin": O, "Host": O.split("//")[1]}
def go(m, p, h, b=None):
    try:
        with urllib.request.urlopen(urllib.request.Request(URL + p, None if b is None else json.dumps(b).encode(), {**h, **({"Content-Type": "application/json"} if b is not None else {})}, method=m), timeout=15) as r: return r.status, json.loads(r.read() or b"{}"), r.headers
    except urllib.error.HTTPError as e: return e.code, {}, e.headers
want = {"noura": {"operations"}, "layla": {"customer-service"}, "bandar": {"safety-compliance"}, "khalid": {"operations", "customer-service", "safety-compliance", "general-management"}}
seen, jar, bad = {}, {}, 0
for who in want:
    _, _, h = go("POST", "/api/auth/sign-in/email", HOST, {"email": f"{who}@najd.example", "password": os.environ["EC_USER_PW"]})
    jar[who] = {**HOST, "Cookie": "; ".join(c.split(";")[0] for c in h.get_all("set-cookie") or [])}; seen[who] = {n["name"]: n["id"] for n in go("GET", "/namespaces", jar[who])[1]["data"]}
    ok = set(seen[who]) == want[who]; bad += not ok; print("OK " if ok else "BAD", who, "sees", sorted(seen[who]))
for who in ("noura", "layla", "bandar"):
    for ns, i in seen["khalid"].items():
        if ns in want[who]: continue
        c = go("GET", f"/namespaces/{i}/agents", jar[who])[0]; ok = c in (403, 404); bad += not ok; print("OK " if ok else "BAD", who, "opening", ns, "->", c)
sys.exit(bool(bad))
