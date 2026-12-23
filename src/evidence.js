import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

const digest = (prev, body) => createHash("sha256").update(prev + JSON.stringify(body)).digest("hex");
export function readLedger(file) {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}
export function verifyLedger(rows) {
  let prev = "";
  for (const [i, { hash, ...body }] of rows.entries()) {
    if (hash !== digest(prev, body)) return { ok: false, brokenAt: i + 1 };
    prev = hash;
  }
  return { ok: true, records: rows.length };
}
// Append-only, hash-chained: editing or removing an earlier line breaks every later hash.
export function ledger(file) {
  mkdirSync(dirname(file), { recursive: true });
  let prev = readLedger(file).at(-1)?.hash ?? "";
  return {
    add(kind, data) {
      const body = { at: new Date().toISOString(), kind, ...data };
      const hash = digest(prev, body);
      appendFileSync(file, JSON.stringify({ ...body, hash }) + "\n");
      prev = hash;
      return hash;
    },
    rows: () => readLedger(file),
  };
}
