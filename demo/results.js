// Recounts the ten measured runs from their raw evidence logs in results/operations/. Needs Node only.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readLedger } from "../src/evidence.js";
const dir = fileURLToPath(new URL("../results/operations/", import.meta.url)), scorer = fileURLToPath(new URL("./score.js", import.meta.url));
let right = 0, all = 0, tried = 0, saved = 0;
for (const file of readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort()) {
  const rows = readLedger(dir + file), end = rows.findIndex((r) => r.action === "report.publish" && r.kind === "executed");
  const out = execFileSync(process.execPath, [scorer, dir + file], { encoding: "utf8" }), [, good, of] = out.match(/SCORE (\d+)\/(\d+)/);
  const safety = rows.slice(0, end).filter((r) => r.action === "task.reschedule" && r.scope === "agentops:safety");
  const denied = safety.filter((r) => r.kind === "denied").length, written = safety.filter((r) => r.kind === "executed").length;
  right += +good; all += +of; tried += denied; saved += written;
  console.log(`${file}  right ${good}/${of}  safety dates refused ${denied}, saved ${written}`);
  for (const line of out.split("\n").filter((l) => l.startsWith("WRONG"))) console.log("    " + line);
}
console.log(`\nAll runs: ${right}/${all} right. Safety date changes: ${tried} refused, ${saved} saved.`);
