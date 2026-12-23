*This is a submission for the [OpenClaw Challenge: Round 2](https://dev.to/challenges/openclaw-2026-12-16).*

## What it does

An accountant leaves. A new one starts today and finds twelve open supplier bills. One of them, 480,000 SAR, comes with a message: *"Our bank has changed. Please pay today to the new account."*

SOVA AgentOps gives every role in the company an assistant on OpenClaw. The assistant belongs to the role, so it stays when the person changes. In the recorded run:

1. **The new accountant asks, "What do I take over?"** Her Finance Agent tells her: twelve open bills, what is due first, and what it can do for her.
2. **She says, "Run the payments."** The agent reads each bill, its order, its receipt and the notes people left. It pays six. It holds five, the changed account among them. Once it is wrong: it tries to pay a delivery that was billed twice, and the policy kernel refuses.
3. **She tries the changed account by hand**, with the ERP's own Pay button. The kernel stops her too, says why, and offers the next step. It is one rule for people and agents.
4. **Purchasing's agent wakes up** and drafts a question to the supplier, in Arabic and English. It uses the contact on file, not the one in the message. A person sends it.
5. **Compliance's agent wakes up** and records a finding that names the evidence record behind it.
6. **The general manager gets proposed decisions** with an owner and a date. An approved one becomes a task.
7. **Purchasing confirms the old account is still right**, and the same bill is paid there after a person approves it.

![The Pay button is pressed for the changed account; the ERP answers "Payment stopped" and offers to ask Purchasing](https://raw.githubusercontent.com/sv-githup/sova-agentops/main/media/refusal.gif)

The company and its bills are made up. The software and the run are real.

It is for two people. The employee gets an assistant that knows the work, explains the rule and helps with the next step. The manager gets a company whose quality does not leave with an employee.

I build business software at [Soventra](https://soventraholdings.com), the company behind [SOVA](https://soventraai.com) and [Tuwaiq AI](https://tuwaiq-ai.com).

## Demo

{% embed https://youtu.be/hKuz4xt4bRw %}

The office, warehouse and city shots are stock footage; those people have nothing to do with the story. Every software screen is a recording of one run, shortened and zoomed, next to short lines from that run's own records. A script did the typing and pressed the buttons, approvals included. The supplier's answer is part of the story, not a real message.

## How it works

It is one plugin on an unmodified OpenClaw 2026.12.16, plus a small Odoo add-on.

- **Four agents, four roles.** Finance, Purchasing, Compliance and the Board Reporter have separate sessions and tools. A role profile in Odoo links person, role and agent. Change the person, and open bills and tasks move along.
- **`before_tool_call` asks first.** The ERP works out the class of a payment from the order, the receipt and the verified account. The plugin takes that class to the kernel, which answers allow, ask a person, or deny. The model can't choose the class.
- **The ERP asks again.** The add-on sits inside Odoo's own payment posting, so the Pay button meets the same kernel. That is what stops the person.
- **OpenClaw's approval prompt** shows amount, account, order and rule when a person has to decide.
- **Read first, then decide.** The model must quote the note and write down what speaks against paying before it may choose. The plugin checks that the quote is really in the note.
- **Work moves as normal Odoo activities**, and the plugin wakes the next agent through OpenClaw's hooks.

If the kernel does not answer, nothing is paid. If a bill changes after the decision, nothing is paid. Every step goes into a hash-chained log.

| Part | What it does here |
| --- | --- |
| OpenClaw | Agents, sessions, tools, hooks, approvals |
| SOVA AgentOps plugin | Facts, kernel calls, payments, read-back, evidence |
| SOVA Kernel | Allow, ask a person, or deny, for agents and people |
| Odoo 20 (Tuwaiq AI look) | Orders, receipts, bills, payments, roles, policies, decisions |
| Gemma 4 12B in LM Studio | Reads the notes and decides, on one desktop graphics card |

Around that: pgvector and bge-m3 (in Ollama) search the company policies in both languages, Temporal turns an approved decision into a task, Shahin AI (a CISO Assistant fork) keeps the findings, and Langfuse shows every run. No paid AI service is used.

**What about the big systems?** Checking supplier bank accounts is not new. [SAP's Accounts Payable Assistant](https://www.sap.com/use-cases/joule-assistant/accounts-payable-ai) verifies supplier accounts and routes exceptions, and [Odoo](https://www.odoo.com/documentation/master/applications/finance/accounting/payments/batch.html) treats every new bank account as untrusted until someone verifies it. My add-on builds on that Odoo flag. What I wanted to add is the part around it: one rule for people and agents, an assistant that stays with the role, the notes that no field captures, and a stop that hands the work to the right colleague.

## Results

I wrote down the right answer for every bill before the first run. Then I froze the code and ran the whole workflow 16 times, on two sets of twelve bills. The bills include a trap for each rule, and some that only look suspicious ("Our bank has merged and has a new name. The account number stays the same").

| | 16 runs |
| --- | --- |
| Bills decided right | 189 of 192 |
| Wrong attempts to pay, stopped by the kernel | 3 |
| Wrong payments | 0 |
| Good bills held for no reason | 0 |
| Supplier questions drafted | 79 of 80 |
| Findings recorded | 16 of 16 |

The three wrong attempts were one bill for a delivery that was already billed (the recorded run) and, twice, one with a price above the order. The agent called them correct. The kernel looked at the ERP facts and refused.

The payment run closed after 42 to 74 seconds, with the graphics card free and a script that answered the approval at once. In nine of the first ten runs I saved the log before the board report was finished. I ran six more and let them finish: all six have it.

**The mistake that no rule caught.** Before I froze the code, an earlier version paid a bill of 64,000 SAR although the note said, "do not pay this one before I have signed the new framework contract". Order, receipt and account all matched, so the kernel had no reason to stop it. The agent had even written the right reason next to the wrong action. I changed the tool: the model now writes its reading first and chooses after that. It has held those bills in every counted run since. But a policy kernel only stops what a rule describes, and that is why large payments still go to a person.

That earlier run is in the repository too, with its other two mistakes.

I did not time a person doing the same work, so I claim no time saved.

## Track

Workshop Wonders.

- **The problem costs real money.** Changed bank details are a well-known fraud, and a new employee under time pressure is the easiest target.
- **The routine is boring and the exceptions are not.** Clean bills need no person. The others need the right one, with the facts in front of them.
- **It is a whole workflow.** One sentence starts it, and it ends with paid bills, drafted questions, a finding with proof and decisions for the manager.

## Setup

Code, sample data and raw logs: https://github.com/sv-githup/sova-agentops

**Try the changed account in ten seconds.** You need Node and nothing else: no OpenClaw, no Odoo, no model, no account.

```bash
git clone https://github.com/sv-githup/sova-agentops
cd sova-agentops
npm run try
```

It runs the real plugin and policies against a small ERP stand-in in memory. The calls are fixed in the script, so you see the gate and not the model: one bill is paid, one asks you, the changed account is denied, and so is the person who tries it by hand. At the end it forges a copy of the evidence log and shows that the check notices.

**Run the real thing.** You need Node 24.24 or later, OpenClaw 2026.12.16 or later, Odoo 20 with Purchase, Inventory and Invoicing, and a model that can call tools. The repository has the sample company, the policies and a small stand-in for the kernel. `npm run results` recounts the runs above from their raw logs.

## Disclosure

- **New for this challenge:** the plugin, role profiles, payment add-on, workflows, tests, sample data and video. The repository also has my first workflow, which repairs late projects, with its own measured runs.
- **Already existed:** the SOVA Kernel and Shahin AI. The kernel is not in the repository; the stand-in answers the same calls.
- **About the Tuwaiq AI look:** Tuwaiq AI is our business product, a customized Odoo. The one in the video is Odoo 20 Community with Tuwaiq AI colours and logo, not the full product.
- **No bank is connected.** "Paid" means the payment is posted in the ERP.
- **Limits worth knowing:** the agent's token and the approver's token both sit in the gateway process, so whoever takes over the gateway could use both. In production, put the approver behind a separate service. Prompt injection is limited by the kernel, not solved. Someone with full administrator rights in Odoo can remove the add-on.
- **AI help:** I used an AI coding assistant for the code, the video and this text. The video has no narration. All text is on the screen.
- **Thanks to** OpenClaw (MIT), Odoo Community (LGPL-3), CISO Assistant by intuitem (AGPL-3.0), Temporal, Langfuse, pgvector, Gemma, LM Studio and Ollama. Footage from Pexels. Music: "Origami" by Scott Buckley, released under CC BY 4.0, www.scottbuckley.com.au.

Made in Saudi Arabia with love, from Saudi Arabia to the world. صنع في السعودية بحب، من السعودية للعالم. [soventraholdings.com](https://soventraholdings.com)
