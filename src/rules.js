// Facts and ranking come from code, not from the model. The model decides what to do about them.
const DAY = 86_400_000;
export const dayOf = (s) => (s ? String(s).slice(0, 10) : null);
export const daysLate = (deadline, today) =>
  deadline ? Math.max(0, Math.round((Date.parse(today) - Date.parse(dayOf(deadline))) / DAY)) : 0;
export const text = (html) => String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

export function classOf(task, projectClass) {
  // An unknown project gets the strictest class, so new projects are never silently writable.
  return projectClass[task.project_id?.[1]] ?? "safety";
}

export function analyse(tasks, users, projectClass, today) {
  const open = new Map(tasks.map((t) => [t.id, t]));
  const nameOf = new Map(users.map((u) => [u.id, u.name]));
  const load = new Map(users.map((u) => [u.name, 0]));
  for (const t of tasks) for (const u of t.user_ids) if (nameOf.has(u)) {
    load.set(nameOf.get(u), load.get(nameOf.get(u)) + (t.allocated_hours || 0) / t.user_ids.length);
  }
  const overdue = tasks.filter((t) => daysLate(t.date_deadline, today) > 0).map((t) => {
    const late = daysLate(t.date_deadline, today);
    const cls = classOf(t, projectClass);
    const waitsOn = t.depend_on_ids.filter((id) => open.has(id));
    const blocks = t.dependent_ids.filter((id) => open.has(id));
    const score = Math.min(late, 20) + blocks.length * 6 + Number(t.priority || 0) * 5 +
      ({ customer: 10, safety: 12, internal: 0 })[cls];
    return {
      id: t.id, task: t.name, project: t.project_id[1], class: cls, owner: t.user_ids.map((u) => nameOf.get(u)).filter(Boolean),
      due: dayOf(t.date_deadline), days_late: late, hours: t.allocated_hours, waits_on: waitsOn, blocks, score,
    };
  });
  // A blocker is as urgent as itself plus everything overdue that waits on it, so it always ranks above that work.
  const own = new Map(overdue.map((o) => [o.id, o]));
  const waiting = (id, seen = new Set()) => {
    for (const b of own.get(id)?.blocks ?? []) if (own.has(b) && !seen.has(b)) { seen.add(b); waiting(b, seen); }
    return seen;
  };
  const total = new Map(overdue.map((o) => [o.id, o.score + [...waiting(o.id)].reduce((n, b) => n + own.get(b).score, 0)]));
  // Earliest sensible new deadline: tomorrow, or the day after the last thing it waits on.
  const plus = (day, n) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
  const earliest = (id, depth = 0) => {
    const o = own.get(id);
    if (!o) return dayOf(open.get(id)?.date_deadline) ?? today;
    return depth > 20 ? plus(today, 1) : o.waits_on.map((w) => plus(earliest(w, depth + 1), 1)).reduce((a, b) => (a > b ? a : b), plus(today, 1));
  };
  for (const o of overdue) { o.score = total.get(o.id); o.earliest_new_deadline = earliest(o.id); }
  overdue.sort((a, b) => b.score - a.score || a.id - b.id);
  return {
    today, open_tasks: tasks.length, overdue_tasks: overdue.length, overdue,
    open_hours_by_person: Object.fromEntries([...load].map(([k, v]) => [k, Math.round(v)])),
  };
}
