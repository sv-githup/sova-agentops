// Client for the policy kernel. Every failure is a refusal: no answer never means "allowed".
export function kernelClient({ url, agentToken, approverToken, timeoutMs = 5000, fetchImpl = fetch }) {
  async function call(method, path, token, body) {
    const res = await fetchImpl(url + path, {
      method,
      headers: { "X-SOVA-Kernel-Token": token ?? "", "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`kernel ${path.split("?")[0]} answered ${res.status}`);
    return data;
  }
  return {
    async decide(scope, action) {
      try {
        const q = new URLSearchParams({ scope, action });
        const r = await call("GET", `/policy/check?${q}`, agentToken);
        if (!["allow", "approval", "deny"].includes(r.effect)) throw new Error("kernel gave no decision");
        return { effect: r.effect, policy: r.id ?? "default", reason: r.reason ?? "" };
      } catch (e) {
        return { effect: "deny", policy: "fail-closed", reason: `No decision from the kernel (${e.message})` };
      }
    },
    // The agent identity asks; a different identity records the person's answer.
    requestApproval: (scope, action, reason) =>
      call("POST", "/policy/approvals", agentToken, { scope, action, reason }).then((r) => r.approval_id),
    resolveApproval: (id, approved) =>
      call("POST", `/policy/approvals/${id}/${approved ? "approve" : "deny"}`, approverToken, {}),
    audit: (action, target, effect, detail) =>
      call("POST", "/audit", agentToken, { action, target, effect, detail }),
  };
}
