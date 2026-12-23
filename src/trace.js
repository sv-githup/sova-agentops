import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
// Optional: writes every call the plugin makes, with the answer and the time it took. No addresses, keys or note texts.
export function tracer(dir) {
  mkdirSync(dir, { recursive: true });
  const add = (system, call, more = {}) => appendFileSync(join(dir, "trace.jsonl"), JSON.stringify({ at: new Date().toISOString(), system, call, ...more }) + "\n");
  const traced = (system, describe) => async (url, init) => {
    const at = performance.now(), { pathname, searchParams } = new URL(url), body = init.body ? JSON.parse(init.body) : {};
    const res = await fetch(url, init), ms = Math.round(performance.now() - at), data = await res.clone().json().catch(() => null);
    add(system, `${init.method} ${pathname.replace(/^\/json\/2/, "")}`, { status: res.status, ms, ...describe(data, body, searchParams) });
    return res;
  };
  return {
    add,
    kernel: traced("kernel", (d, b, q) => ({ ask: q.get("scope") ? `${b.scope ?? q.get("scope")} ${b.action ?? q.get("action")}` : b.scope ? `${b.scope} ${b.action}` : b.action, answer: d?.effect, policy: d?.id })),
    odoo: traced("odoo", (d, b) => ({ ids: b.ids, vals: b.vals && JSON.stringify(b.vals), rows: Array.isArray(d) ? d.length : undefined })),
  };
}
