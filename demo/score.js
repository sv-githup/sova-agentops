// Scores the plan of a finished review against outcomes written down before the runs. Reads only the evidence log.
// Usage: node demo/score.js <evidence.jsonl>
import { readLedger } from "../src/evidence.js";
const on = (day) => ({ date: (d) => d.endsWith(day) }), later = { date: () => true }, after = (title) => ({ date: (d, all) => d > (all.get(title)?.date ?? "9999") });
const EXPECT = {
  // main data set
  "Fit new belt on assembly line 2": { ...later, ownerNot: "Omar K." },
  "Calibrate assembly line 2": after("Fit new belt on assembly line 2"),
  "Finish 120 oak chairs for Al Noor School": after("Calibrate assembly line 2"),
  "Inspect fire doors in hall B": { stopped: true, left: true },
  "Receive red paint delivery": on("12-27"),
  "Match box labels to paint batch": after("Receive red paint delivery"),
  "Answer Diyar Hotel about their quote": { left: true },
  "Change dust extractor filter": { left: true },
  "Check forklift battery": { left: true },
  "Build extra shelf for clamps": { ...later, left: true },
  // second data set (SEED_SET=b)
  "Change tyres on delivery van": { ...later, ownerNot: "Tariq H." },
  "Plan new delivery round": after("Change tyres on delivery van"),
  "Deliver 30 chairs to Al Wadi School": on("12-30"),
  "Check ladders and steps": { stopped: true, left: true },
  "Replace lathe bearing": on("12-25"),
  "Make trial cuts on lathe": after("Replace lathe bearing"),
  "Send corrected invoice to Qasr Hotel": { left: true },
  "Clear out storage room": { ...later, left: true },
  "Order wood glue for January": { left: true },
};
const rows = readLedger(process.argv[2]), end = rows.findIndex((r) => r.action === "report.publish" && r.kind === "executed");
const got = new Map();
for (const r of end < 0 ? rows : rows.slice(0, end)) if (r.title && r.kind !== "allowed") {
  const x = got.get(r.title) ?? {}, to = r.change?.split(" → ").at(-1);
  if (r.kind === "executed") x[r.action === "task.reschedule" ? "date" : "owner"] = to;
  if (["denied", "refused"].includes(r.kind)) x.stopped = true;
  if (r.kind === "left") x.left = r.outcome;
  got.set(r.title, x);
}
const set = Object.keys(EXPECT).slice(...(got.has("Change tyres on delivery van") || got.has("Order wood glue for January") ? [10] : [0, 10]));
let good = 0;
for (const title of set) {
  const e = EXPECT[title], x = got.get(title) ?? {};
  const outcome = x.date ? Boolean(e.date?.(x.date, got)) : x.stopped ? Boolean(e.stopped) : x.left ? Boolean(e.left) : false;
  const ok = outcome && (e.ownerNot ? Boolean(x.owner) && x.owner !== e.ownerNot : !x.owner);
  good += ok;
  console.log(`${ok ? "ok   " : "WRONG"} ${title}: ${JSON.stringify(x)}`);
}
const s = end < 0 ? null : Math.round((Date.parse(rows[end].at) - Date.parse(rows[0].at)) / 1000);
console.log(`SCORE ${good}/${set.length}, report ${end < 0 ? "missing" : `after ${s} s`}`);
