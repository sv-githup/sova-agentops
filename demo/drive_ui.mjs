// Drives the stock OpenClaw web UI like an operator: asks, waits, answers approvals. Records what really happens.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
const [out = "run", answer = "allow", ...msgs] = process.argv.slice(2);
const T = (s) => p.waitForTimeout(s * 1000);
const b = await chromium.launch();
const c = await b.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5, colorScheme: "dark" });
const p = await c.newPage(); const t0 = Date.now(), marks = [];
const mark = (e) => { marks.push({ t: +((Date.now() - t0) / 1000).toFixed(1), e }); console.log(JSON.stringify(marks.at(-1))); writeFileSync(`${out}/marks.json`, JSON.stringify(marks)); };
const shot = (n) => p.screenshot({ path: `${out}/${n}.jpg`, type: "jpeg", quality: 55 });
writeFileSync(`${out}/epoch.json`, String(t0));
await p.goto(`${process.env.UI_URL ?? "http://127.0.0.1:18789"}/${process.env.UI_PATH ?? "new"}#token=${process.env.OPENCLAW_GATEWAY_TOKEN}`); await T(6);
// Playwright's own recorder ignores the scale factor, so keep each changed frame as a full 1920x1080 image.
mkdirSync(`${out}/f`, { recursive: true }); let rolling = true, prev; const frames = [];
const recorder = (async () => {
  while (rolling) {
    const at = Date.now() - t0, img = await p.screenshot({ type: "jpeg", quality: 80, caret: "initial" }).catch(() => null);
    if (img && !(prev && img.equals(prev))) { frames.push(at); writeFileSync(`${out}/f/${String(at).padStart(7, "0")}.jpg`, img); prev = img; }
    await T(0.15);
  }
})();
const box = p.locator("textarea").first();
const send = async (m) => { await box.click(); await box.pressSequentially(m, { delay: 35 }); await T(0.6); await box.press("Enter"); };
for (const [i, m] of msgs.entries()) {
  await send(m); mark(`sent ${i + 1}`); await T(3);
  if (!i) console.log(JSON.stringify(await p.locator("button").evaluateAll((e) => e.map((x) => x.getAttribute("aria-label") || x.innerText).filter(Boolean))));
  let quiet = 0, n = 0, last = "";
  for (let k = 0; k < 600 && quiet < 12; k++) {
    const yes = p.getByRole("button", { name: /allow once/i }).first();
    if (await yes.isVisible().catch(() => false)) {
      mark("approval shown"); await yes.scrollIntoViewIfNeeded().catch(() => {}); await T(1.5); await shot(`approval-${i + 1}-${++n}`); await T(5);
      await (answer === "allow" ? yes : p.getByRole("button", { name: /^deny/i }).first()).click(); mark(`approval ${answer}`); await T(2);
    }
    const now = (await p.locator("body").innerText()).replace(/just now|\d+[sm]( ago)?/gi, "");
    const busy = await p.getByRole("button", { name: "Stop", exact: true }).first().isVisible().catch(() => false);
    quiet = now === last && !busy ? quiet + 1 : 0; last = now; await T(1);
  }
  mark(`done ${i + 1}`); await shot(`end-${i + 1}`);
  const rows = p.getByText(/(Blocked|failed)$/); // open the last refusal so the reason can be read
  if (await rows.count()) { await rows.last().scrollIntoViewIfNeeded(); await rows.last().click(); mark(`refusal opened ${i + 1}`); await T(5); await shot(`refusal-${i + 1}`); }
}
writeFileSync(`${out}/text.txt`, await p.locator("body").innerText());
await T(3); rolling = false; await recorder; writeFileSync(`${out}/frames.json`, JSON.stringify(frames)); await c.close(); await b.close(); mark("closed");
