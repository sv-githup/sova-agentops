# SOVA AgentOps

![The recorded screens: the Pay button is pressed for a changed bank account and the ERP answers Payment stopped](media/refusal.gif)

An OpenClaw plugin that gives every role in a company its own assistant, and puts one policy check in front of agents **and** people.

It has two workflows on Odoo:

- **Payments** (the challenge entry). Finance pays matched supplier bills and holds the others. Purchasing asks the supplier, Compliance records a finding, and the Board Reporter proposes decisions.
- **Operations.** An agent repairs late projects. It was built first and shares the same core.

Built for the [OpenClaw Challenge: Round 2](https://dev.to/challenges/openclaw-2026-12-16), Workshop Wonders track. [Film, 2:23](https://youtu.be/hKuz4xt4bRw) · [The entry on DEV](https://dev.to/soventra/would-you-pay-it-the-480000-sar-bill-that-sova-stopped-6fn)

## Payments: what happens in one run

1. The person says `Run the payments.` `pay_next` returns one bill with its order, receipt, prices, both bank accounts and the notes people left.
2. The model calls `pay_decide`. It has to quote the note and write its reading first, then choose: pay, or hold with a reason. A quote that is not in the note is sent back.
3. The ERP works out the class of the payment: `routine`, `large`, `unmatched` or `new-account`. The plugin takes that class to the policy kernel. The model cannot choose it.
4. **Allow** pays. **Approval** pauses the run and shows OpenClaw's own approval prompt. **Deny** blocks it.
5. The Odoo add-on `sova_payment_guard` asks the same kernel from inside Odoo's payment posting. A person who presses Pay gets the same answer, and a next step.
6. When the run closes, held bills go to Purchasing and changed bank accounts to Compliance, as normal Odoo activities. The plugin wakes those agents.

No bank is connected. "Paid" means that the payment is posted in Odoo.

## Operations: what happens in one run

1. `ops_scan_overdue` reads open tasks from Odoo. Code, not the model, computes days late, blockers, the earliest sensible date and each person's open hours.
2. The model reads the staff notes and picks changes, one at a time.
3. Before each change, the plugin's `before_tool_call` hook looks up the task's class in Odoo and asks the kernel. The model cannot choose the class.
4. **Allow** runs the change. **Approval** pauses the run and shows OpenClaw's own approval prompt with the exact before and after. **Deny** blocks it.
5. After writing, the plugin reads the task back from Odoo and records the result.
6. `ops_publish_report` posts a project update in Odoo. The list of actions comes from the evidence log, not from the model.

If the model stops early, or the model server gives up, the plugin starts one more turn in the same session (`enqueueSessionEvent`), at most five times per review. After that the log says `unfinished` and a person takes over.

## Rules it keeps

| Situation | Result |
| --- | --- |
| Kernel unreachable or unclear | Nothing is written |
| Tool runs without a matching decision | Nothing is written |
| Task changed in Odoo after the decision | Nothing is written; the agent must scan again |
| New date before the date of a blocking task | Sent back with the reason |
| Project missing from `projectClass` | Treated as `safety`, the strictest class |
| Any tool outside this plugin | Blocked for this agent |

The agent asks for approval with one kernel identity, and a different identity records the person's answer. Both tokens live in the gateway process, so a compromised gateway could use both. Put the approver behind a separate service if that matters to you.

## Try it in ten seconds

```bash
npm run try
```

Needs Node and nothing else. It runs the real plugin and policies against a stand-in kernel and an Odoo that lives in memory. Three fixed payments: one is allowed, you decide the second, and the one to a changed bank account is denied, for the agent and for the person. Then it forges a copy of the evidence log and shows that the check notices. `npm run try:operations` does the same for the operations workflow.

## Check the published results

```bash
npm run results
```

`results/payments/` holds the raw evidence logs of the counted runs, unedited. The command checks each hash chain and compares every decision with `demo/bills.json`, where the answers were written before the first run. Result: 16 runs, 192 bills, 189 decided right, 3 wrong attempts all refused by the kernel, no wrong payment. One of 80 supplier questions is missing. In nine of the first ten runs the log was saved before the board report was finished; the last six ran to the end. The first of the 16 is the run in the video; `results/recorded-run.jsonl` is its complete agent log, up to the final payment. The attempt by hand was refused inside Odoo, so it is not in the agents' log.

`results/payments-development/` holds three runs of an earlier version. In the third one the agent paid a bill that a manager had asked to hold, and no rule caught it. That led to `pay_decide`, which makes the model write its reading before its decision. Check them with `node demo/score_pay.js results/payments-development/test-3`.

`npm run results:operations` recounts ten runs of the operations workflow: 82 of 94 decisions right, every wrong one listed.

## Run the operations agent with OpenClaw

You need Node 24.24 or later (24.24.0 has the December 2026 security fixes), OpenClaw 2026.12.16 or later, Odoo 20 with the Project app, and a model that can call tools. The demo used Gemma 4 12B in LM Studio on a desktop graphics card.

```bash
export AGENTOPS_HOME=$PWD/..                 # folder that contains sova-agentops
export AGENTOPS_KERNEL_URL=http://127.0.0.1:19100
export AGENTOPS_KERNEL_TOKEN=$(openssl rand -hex 24) AGENTOPS_APPROVER_TOKEN=$(openssl rand -hex 24)
export AGENTOPS_ODOO_URL=http://127.0.0.1:8069 AGENTOPS_ODOO_DB=agentops_demo
export AGENTOPS_MODEL_URL=http://127.0.0.1:8080/v1
export OPENCLAW_GATEWAY_TOKEN=$(openssl rand -hex 24)

# 1. Fictional data. Use an empty Odoo database with the Project app installed. Prints AGENTOPS_ODOO_KEY; export it.
odoo-bin shell -c odoo.conf --no-http < demo/seed_odoo.py

# 2. A small stand-in for the policy kernel, with the policies in demo/policies.json
npm run kernel &

# 3. OpenClaw with the plugin
export OPENCLAW_CONFIG_PATH=$PWD/demo/openclaw.json OPENCLAW_STATE_DIR=$AGENTOPS_HOME/state
openclaw gateway
```

Open the web UI, start a session and send `Run the operations review.` Then try `Cancel the fire door inspection.`

Check the run afterwards:

```bash
npm test                                             # plugin tests, no Odoo or OpenClaw needed
npm run verify -- $AGENTOPS_HOME/evidence/evidence.jsonl
```

`verify` does not trust the agent. It recomputes the hash chain, checks that every write had an earlier decision, and compares the log with what Odoo holds now.

## All four agents

1. Install the Odoo add-on `odoo/sova_role_profiles`. It adds roles, company policies, manager lessons and board decisions, in English and Arabic.
2. Run `demo/seed_roles.py` in the Odoo shell after `demo/seed_odoo.py`.
3. Start the gateway with `demo/openclaw.roles.json`.
4. Optional parts, each of which can be left out:

| Folder | What it adds |
| --- | --- |
| `flow/` | Temporal workers. An approved board decision becomes a task, and a late one goes back to the manager |
| `observe/` | A Prometheus exporter over the evidence log and a Grafana dashboard. Langfuse traces are sent by the plugin when its keys are set |
| `gate/` | A small proxy that asks the kernel before any change made in Mission Control, OpenClaw Enterprise or Nora |
| `ec/` | One workspace per department in OpenClaw Enterprise, and a script that checks who sees what |

A role profile decides which tools an agent gets, whose scope it works in, and whether it is switched on. When a review ends, customer dates go to the customer agent and refused safety changes go to the compliance agent, as Odoo activities. The board agent may only propose. A proposal that moves a date the policy refused is rejected before it is saved.

Findings go to any CISO Assistant compatible API. Without one, the compliance agent says that nothing was recorded.

## The payments workflow with OpenClaw

1. Use an Odoo 20 database with Purchase, Inventory and Invoicing. Install `odoo/sova_role_profiles` and `odoo/sova_payment_guard`. Start Odoo with `AGENTOPS_KERNEL_URL` and `AGENTOPS_ERP_TOKEN` set: Odoo asks the kernel with a token of its own.
2. Run `demo/seed_pay.py` in the Odoo shell, with `AGENTOPS_SRC` (this folder), `AGENTOPS_ODOO_ADMIN_PW` and `BILL_SET` (`a` or `b`) set. It creates the made-up company Najd Trading, its people, role profiles, policies and twelve bills from `demo/bills.json`.
3. Start the kernel stand-in with `npm run kernel`, and the gateway with `demo/openclaw.payments.json`.
4. Open the Finance Agent and send `Run the payments.`

## Settings

Set these under `plugins.entries.sova-agentops.config`; [`demo/openclaw.json`](demo/openclaw.json) shows them in place.

| Setting | Meaning |
| --- | --- |
| `workflow` | `payments` for the payments workflow. Without it, the operations workflow runs |
| `agentId` | The one agent these rules apply to. Default `ops` |
| `projectClass` | Odoo project name to `internal`, `customer` or `safety` |
| `team` | Names the agent may assign work to |
| `reportProject` | Odoo project that receives the report. Default `Operations Control` |
| `stateDir` | Folder for the evidence log |
| `trace` | `true` also writes `trace.jsonl`: every kernel and Odoo call with its answer and time. Off by default |

## Files

- `src/agentops.js`: tools, policy hook and write path
- `src/finance.js`: the payments workflow
- `odoo/sova_payment_guard/`: the check inside Odoo's payment step
- `src/rules.js`: ranking and dates
- `src/kernel.js`, `src/odoo.js`, `src/evidence.js`: clients and the hash-chained log
- `src/trace.js`: the optional call trace
- `src/roles.js`, `src/findings.js`, `src/observe.js`: the other three agents, governance findings and Langfuse traces
- `skills/ops-review/SKILL.md`: the playbook the agent follows
- `results/`: the evidence logs of the measured runs
- `demo/`: sample data, policies, stand-in kernel, verifier and the script that drove the measured runs

## Prior work

The plugin, skill, tests and demo were written for this challenge, during the entry period. In the video the decisions come from the SOVA Kernel, an existing Soventra product that is not in this repository. `demo/mini-kernel.js` answers the same four endpoints. OpenClaw (MIT) and Odoo Community (LGPL-3) are used unmodified and are not included here. Mission Control and OpenClaw Enterprise (MIT), Nora (Apache 2.0), CISO Assistant (AGPL-3.0), Temporal, Langfuse, Grafana and Prometheus are separate programs and are not included either. The Odoo in the video carries a small add-on with Tuwaiq AI colours and logo; the plugin does not need it.

The company, people and orders in the sample data are made up.

## Licence

MIT, except the two Odoo add-ons in `odoo/`, which are LGPL-3. The names and logos of SOVENTRA, SOVA, Tuwaiq AI and Shahin AI are not covered by these licences. Neither are the pictures in `media/`: they are cut from our film. Not affiliated with OpenClaw or Odoo.

Made in Saudi Arabia with love, from Saudi Arabia to the world. صنع في السعودية بحب، من السعودية للعالم. [soventraholdings.com](https://soventraholdings.com)
