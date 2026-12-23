// Minimal Odoo JSON-2 client. Odoo's own access rights still apply to the API key's user.
export function odooClient({ url, db, apiKey, timeoutMs = 15000, fetchImpl = fetch }) {
  async function call(model, method, args) {
    const res = await fetchImpl(`${url}/json/2/${model}/${method}`, {
      method: "POST",
      headers: { authorization: `bearer ${apiKey}`, "x-odoo-database": db, "content-type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(`Odoo ${model}.${method} answered ${res.status}: ${err.message ?? "no detail"}`);
    }
    return res.json();
  }
  const FIELDS = ["name", "project_id", "user_ids", "date_deadline", "priority", "state", "allocated_hours",
    "depend_on_ids", "dependent_ids", "description", "write_date"];
  return {
    call,
    openTasks: () => call("project.task", "search_read", {
      domain: [["state", "not in", ["1_done", "1_canceled"]], ["project_id", "!=", false]], fields: FIELDS, order: "id",
    }),
    task: async (id) => (await call("project.task", "search_read", { domain: [["id", "=", id]], fields: FIELDS }))[0],
    users: () => call("res.users", "search_read", { domain: [["share", "=", false]], fields: ["name"], order: "id" }),
    writeTask: (id, vals) => call("project.task", "write", { ids: [id], vals }),
    note: (id, body) => call("project.task", "message_post", { ids: [id], body, message_type: "comment", subtype_xmlid: "mail.mt_note" }),
    projectByName: async (name) => (await call("project.project", "search_read", { domain: [["name", "=", name]], fields: ["name"], limit: 1 }))[0],
    createUpdate: (vals) => call("project.update", "create", { vals_list: [vals] }),
  };
}
