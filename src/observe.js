// Sends one Langfuse trace per agent run: the question, every tool call with its policy result, the model use, the answer.
import { randomUUID } from "node:crypto";
const clip = (v, n = 4000) => { const s = typeof v === "string" ? v : JSON.stringify(v ?? null); return s.length > n ? s.slice(0, n) + "…" : v; };
const textOf = (m) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n")).trim();

export function observer({ url, publicKey, secretKey, person = async () => undefined, fetchImpl = fetch }) {
  const runs = new Map(), auth = `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString("base64")}`;
  const run = (id) => { if (!runs.has(id)) runs.set(id, { start: Date.now(), events: [] }); return runs.get(id); };
  const ev = (type, body) => ({ id: randomUUID(), type, timestamp: new Date().toISOString(), body });
  return {
    tool(event, ctx) {
      const id = event.runId ?? ctx.runId; if (!id) return;
      const end = Date.now(), blocked = event.error ?? (event.result?.details?.status === "blocked" ? "blocked" : undefined);
      run(id).events.push(ev("span-create", { id: randomUUID(), traceId: id, name: event.toolName, startTime: new Date(end - (event.durationMs ?? 0)).toISOString(), endTime: new Date(end).toISOString(),
        input: clip(event.params), output: clip(event.result?.details ?? event.result ?? event.error), level: blocked ? "WARNING" : "DEFAULT", statusMessage: blocked ? String(blocked).slice(0, 300) : undefined }));
    },
    model(event) {
      const u = event.usage ?? {}, r = run(event.runId);
      r.events.push(ev("generation-create", { id: randomUUID(), traceId: event.runId, name: "model", model: event.model, startTime: new Date(r.start).toISOString(), endTime: new Date().toISOString(),
        input: clip(event.prompt), output: clip(event.assistantTexts?.join("\n")), usage: { input: u.input, output: u.output, total: u.total ?? u.totalTokens, unit: "TOKENS" } }));
    },
    async end(event, ctx) {
      const id = event.runId ?? ctx.runId; if (!id) return;
      const r = run(id); runs.delete(id);
      const users = event.messages.filter((m) => m.role === "user"), answers = event.messages.filter((m) => m.role === "assistant");
      const batch = [ev("trace-create", { id, name: `${ctx.agentId} agent`, sessionId: ctx.sessionKey, userId: await person(ctx.agentId).catch(() => undefined), timestamp: new Date(r.start).toISOString(),
        input: clip(textOf(users.at(-1))), output: clip(textOf(answers.at(-1))), tags: [ctx.agentId, ctx.trigger ?? "chat"], metadata: { success: event.success, trigger: ctx.trigger } }), ...r.events];
      const res = await fetchImpl(`${url}/api/public/ingestion`, { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify({ batch }), signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(`Langfuse answered ${res.status}`);
    },
  };
}
