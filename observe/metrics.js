// Turns the evidence log and the model log into Prometheus metrics. Reads files only.   node metrics.js PORT EVIDENCE MODEL
import http from "node:http";
import { readFileSync } from "node:fs";
const [port, evidence, model] = process.argv.slice(2);
const rows = (f) => { try { return readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const agentOf = (r) => r.agent ?? ({ "customer.draft": "care", "finding.raise": "compliance", "board.publish": "board" })[r.action] ?? "ops";
http.createServer((_q, s) => {
  const out = [], count = new Map(), add = (k) => count.set(k, (count.get(k) ?? 0) + 1);
  const ev = rows(evidence);
  for (const r of ev) {
    if (["allowed", "denied", "approval-requested", "approved", "refused"].includes(r.kind)) add(`sova_agent_decisions_total{agent="${agentOf(r)}",result="${r.kind}",area="${(r.scope ?? "role").replace("agentops:", "")}"}`);
    if (r.kind === "executed") add(`sova_agent_changes_total{agent="${agentOf(r)}",action="${r.action}",by="${r.by ?? "policy"}"}`);
    if (r.kind === "handed-over") add(`sova_agent_handoffs_total{to="${r.change.split("→").pop().trim()}"}`);
  }
  out.push("# TYPE sova_agent_decisions_total counter", "# TYPE sova_agent_changes_total counter", "# TYPE sova_agent_handoffs_total counter", ...[...count].map(([k, v]) => `${k} ${v}`));
  out.push("# TYPE sova_evidence_records gauge", `sova_evidence_records ${ev.length}`);
  const ms = rows(model).filter((r) => r.path?.includes("chat")), ok = ms.filter((r) => r.status === 200).map((r) => r.ms / 1000);
  const buckets = [1, 2, 5, 10, 20, 40, 80, 160];
  out.push("# TYPE sova_model_seconds histogram", ...buckets.map((b) => `sova_model_seconds_bucket{le="${b}"} ${ok.filter((x) => x <= b).length}`), `sova_model_seconds_bucket{le="+Inf"} ${ok.length}`, `sova_model_seconds_sum ${ok.reduce((a, b) => a + b, 0)}`, `sova_model_seconds_count ${ok.length}`);
  s.writeHead(200, { "content-type": "text/plain; version=0.0.4" }).end(out.join("\n") + "\n");
}).listen(Number(port), "127.0.0.1");
