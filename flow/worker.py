"""Board decision -> task, as a durable Temporal workflow.

Three workers, one per task queue, each with its own job and only the token it needs:
  kernel  asks the policy kernel and writes the audit record
  erp     reads the decision and creates the task in Odoo
  people  wakes the role's agent and escalates to the manager when work is late
Run:  python worker.py kernel|erp|people|starter
"""
import asyncio, json, os, sys, urllib.parse, urllib.request
from datetime import date, datetime, timedelta, timezone
from temporalio import activity, workflow
from temporalio.client import Client
from temporalio.common import RetryPolicy, WorkflowIDReusePolicy
from temporalio.exceptions import ApplicationError, WorkflowAlreadyStartedError
from temporalio.worker import Worker

E = os.environ.get
SCOPE, ACTION = "agentops:decision", "decision.execute"


def _http(url, headers, body=None):
    req = urllib.request.Request(url, None if body is None else json.dumps(body).encode(), {"content-type": "application/json", **headers})
    with urllib.request.urlopen(req, timeout=15) as r:
        raw = r.read()
        return json.loads(raw) if raw else None


def _odoo(model, method, **args):
    return _http(f"{E('AGENTOPS_ODOO_URL')}/json/2/{model}/{method}", {"authorization": f"bearer {E('AGENTOPS_ODOO_KEY')}", "x-odoo-database": E("AGENTOPS_ODOO_DB")}, args)


@activity.defn
def check_policy(decision_id: int) -> dict:
    h = {"X-SOVA-Kernel-Token": E("AGENTOPS_FLOW_TOKEN")}
    d = _http(f"{E('AGENTOPS_KERNEL_URL')}/policy/check?" + urllib.parse.urlencode({"scope": SCOPE, "action": ACTION}), h)
    _http(f"{E('AGENTOPS_KERNEL_URL')}/audit", h, {"action": f"{SCOPE}:{ACTION}", "target": f"sova.decision/{decision_id}", "effect": d["effect"], "detail": {"workflow": activity.info().workflow_id, "policy": d.get("id")}})
    if d["effect"] != "allow":  # deny, approval or anything unknown: stop, and do not try again
        raise ApplicationError(f"Policy {d.get('id') or 'default'}: {d.get('reason')}", non_retryable=True)
    return {"policy": d["id"]}


@activity.defn
def read_decision(decision_id: int) -> dict:
    d = _odoo("sova.decision", "search_read", domain=[["id", "=", decision_id]], fields=["name", "about", "state", "due", "user_id", "source_task_id", "task_id", "decided_by_id", "role_id"])[0]
    if d["state"] not in ("approved", "task") or not d["decided_by_id"]:
        raise ApplicationError("A person has not approved this decision.", non_retryable=True)
    role = _odoo("sova.role.profile", "search_read", domain=[["id", "=", d["role_id"][0]]], fields=["agent_code", "name"])[0]
    return {"id": d["id"], "name": d["name"], "about": d["about"] or "", "due": d["due"], "user": d["user_id"], "source": d["source_task_id"] or None, "task": d["task_id"] or None, "agent": role["agent_code"], "by": d["decided_by_id"][1]}


@activity.defn
def create_task(d: dict) -> int:
    if d["task"]:  # a repeated try finds the task it made before
        return d["task"][0]
    marker = f"decision:{d['id']}"
    old = _odoo("project.task", "search_read", domain=[["description", "ilike", marker + "<"]], fields=["id"])
    if old:
        task = old[0]["id"]
    else:
        project = None
        if d["source"]:
            project = _odoo("project.task", "search_read", domain=[["id", "=", d["source"][0]]], fields=["project_id"])[0]["project_id"][0]
        project = project or _odoo("project.project", "search_read", domain=[["name", "=", "Operations Control"]], fields=["id"], limit=1)[0]["id"]
        import html
        body = f"<p>Board decision, approved by {html.escape(d['by'])}.</p><p>{html.escape(d['about'])}</p><p>decision:{d['id']}</p>"
        task = _odoo("project.task", "create", vals_list=[{"name": d["name"][:120], "project_id": project, "user_ids": [[6, 0, [d["user"][0]]]], "date_deadline": f"{d['due'] or date.today()} 12:00:00", "description": body, "priority": "1"}])
        task = task[0] if isinstance(task, list) else task
    _odoo("sova.decision", "write", ids=[d["id"]], vals={"task_id": task, "state": "task", "workflow_id": activity.info().workflow_id})
    return task


@activity.defn
def task_state(task_id: int) -> dict:
    t = _odoo("project.task", "search_read", domain=[["id", "=", task_id]], fields=["state", "date_deadline"])
    return {"closed": not t or t[0]["state"] in ("1_done", "1_canceled"), "done": bool(t) and t[0]["state"] == "1_done", "deadline": t and t[0]["date_deadline"] or None}


@activity.defn
def finish_decision(decision_id: int) -> None:
    _odoo("sova.decision", "write", ids=[decision_id], vals={"state": "done"})


@activity.defn
def escalate(task_id: int, why: str) -> str:
    m = _odoo("sova.role.profile", "search_read", domain=[["code", "=", "manager"]], fields=["user_id"])[0]["user_id"]
    if not _odoo("mail.activity", "search_count", domain=[["res_model", "=", "project.task"], ["res_id", "=", task_id], ["user_id", "=", m[0]], ["summary", "=like", "Escalated%"]]):
        _odoo("project.task", "activity_schedule", ids=[task_id], act_type_xmlid="mail.mail_activity_data_todo", date_deadline=str(date.today()), summary="Escalated: board decision is late", note=why, user_id=m[0])
    return m[1]


@workflow.defn
class DecisionToTask:
    def __init__(self):
        self.stage, self.task = "started", None

    @workflow.query
    def progress(self) -> dict:
        return {"stage": self.stage, "task": self.task}

    @workflow.run
    async def run(self, decision_id: int) -> dict:
        opt = {"start_to_close_timeout": timedelta(seconds=30), "retry_policy": RetryPolicy(maximum_attempts=20, maximum_interval=timedelta(minutes=1))}
        d = await workflow.execute_activity("read_decision", decision_id, task_queue="erp", **opt)
        policy = await workflow.execute_activity("check_policy", decision_id, task_queue="kernel", **opt)
        self.stage = "allowed"
        self.task = await workflow.execute_activity("create_task", d, task_queue="erp", **opt)
        self.stage = "task created"
        escalated = None
        while True:  # follow the work until it is done; a late task goes to the manager once
            s = await workflow.execute_activity("task_state", self.task, task_queue="erp", **opt)
            if s["closed"]:
                break
            late = s["deadline"] and datetime.fromisoformat(s["deadline"]).replace(tzinfo=timezone.utc) < workflow.now()
            if late and not escalated:
                escalated = await workflow.execute_activity("escalate", args=[self.task, d["name"]], task_queue="people", **opt)
                self.stage = f"escalated to {escalated}"
            if workflow.info().is_continue_as_new_suggested():
                workflow.continue_as_new(decision_id)
            await workflow.sleep(timedelta(seconds=30))
        if s["done"]:
            await workflow.execute_activity("finish_decision", decision_id, task_queue="erp", **opt)
        self.stage = "done" if s["done"] else "cancelled"
        return {"task": self.task, "policy": policy["policy"], "stage": self.stage, "escalated_to": escalated}


async def starter(client):
    while True:
        try:
            for d in await asyncio.to_thread(_odoo, "sova.decision", "search_read", domain=[["state", "=", "approved"]], fields=["id"]):
                try:
                    await client.start_workflow(DecisionToTask.run, d["id"], id=f"decision-{d['id']}", task_queue="decisions", id_reuse_policy=WorkflowIDReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY)
                    print("started", d["id"], flush=True)
                except WorkflowAlreadyStartedError:
                    pass
        except OSError as e:
            print("waiting for Odoo:", type(e).__name__, flush=True)
        await asyncio.sleep(3)


async def main(kind):
    from concurrent.futures import ThreadPoolExecutor
    client = await Client.connect(E("TEMPORAL_ADDRESS", "127.0.0.1:17233"), namespace=E("TEMPORAL_NAMESPACE", "agentops-demo"))
    if kind == "starter":
        async with Worker(client, task_queue="decisions", workflows=[DecisionToTask]):
            await starter(client)
    acts = {"kernel": [check_policy], "erp": [read_decision, create_task, task_state, finish_decision], "people": [escalate]}[kind]
    with ThreadPoolExecutor(4) as pool:
        await Worker(client, task_queue=kind, activities=acts, activity_executor=pool, identity=f"{kind}-worker").run()

if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
