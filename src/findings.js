// Records findings in Shahin GRC (a CISO Assistant based product) through its API.
export function findingsClient({ url, token, assessment, fetchImpl = fetch }) {
  return {
    async create({ title, description, severity, evidence }) {
      if (!url || !token || !assessment) throw new Error("Shahin GRC is not connected. No finding was recorded.");
      const res = await fetchImpl(`${url}/api/findings/`, {
        method: "POST", headers: { authorization: `Token ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          name: title.slice(0, 190), findings_assessment: assessment, severity: { low: 1, medium: 2, high: 3 }[severity], status: "identified", ref_id: `SOVA-${evidence.hash.slice(0, 8)}`,
          description: `${description}\n\nEvidence: ${evidence.change} ${evidence.verb ?? "was refused"} at ${evidence.at} by policy ${evidence.policy} (${evidence.rule}).\nEvidence record: ${evidence.hash}`,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Shahin GRC answered ${res.status}: ${JSON.stringify(data).slice(0, 200)}`);
      return { id: data.id, ref: data.ref_id };
    },
  };
}
