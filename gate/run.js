// node gate/run.js apps.json   (kernel address and tokens come from the environment)
import { appendFileSync, readFileSync } from "node:fs";
import { kernelClient } from "../src/kernel.js";
import { createGate } from "./gate.js";
const env = process.env;
const kernel = kernelClient({ url: env.AGENTOPS_KERNEL_URL, agentToken: env.AGENTOPS_GATE_TOKEN, approverToken: env.AGENTOPS_APPROVER_TOKEN });
const log = (e) => { const line = JSON.stringify({ at: new Date().toISOString(), ...e }); console.log(line); if (env.GATE_LOG) appendFileSync(env.GATE_LOG, line + "\n"); };
for (const app of JSON.parse(readFileSync(process.argv[2], "utf8"))) {
  createGate(app, { kernel, log, approverKey: env.GATE_APPROVER_KEY }).listen(app.port, "127.0.0.1", () => log({ app: app.name, event: "listening", port: app.port }));
}
