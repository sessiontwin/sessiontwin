/**
 * AUDIT F212 — "Risk · Medium" on every Needs You card was a column default,
 * not a judgement.
 *
 * `approvals.risk` was `text not null default 'medium'`, `_shared/judgment.ts`
 * defaulted again (`String(a.risk || "medium")`), and every escalation
 * producer that assesses nothing — the stalled / blocked / lifetime-cap cards
 * in super-agent-observe-edge.ts, advance-blocked-judgment.ts, the workspace
 * stall and hold paths, and `create_approval` with no `risk` — wrote the
 * literal "medium". `riskFromJudgment` turned that into an amber "Risk ·
 * Medium" pill on every card. The QA fix removed the same fiction from
 * "Urgent" (os-presentation.js `isUrgentDecision`) and kept it on the pill.
 *
 * THE PROPERTY: a card no producer assessed carries no risk end to end — the
 * producer omits it, the column no longer invents one, the read path does not
 * default it, and the pill says "—". A risk a producer DID set still prints.
 *
 * The producers and the read path run for real (the .ts files, imported).
 * The column change is read from the migrations, in order.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { riskFromJudgment } from "../src/lib/os-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const shared = (f) => import(pathToFileURL(join(ROOT, "supabase/functions/_shared", f)).href);

test("advance-blocked cards are raised with no risk, because nothing assessed one", async () => {
  const { judgmentsFromBlocked } = await shared("advance-blocked-judgment.ts");
  const out = judgmentsFromBlocked([
    { objective_id: "o1", missing: "plan step done_when", why: "it feels right" },
  ]);
  assert.ok(out.length > 0, "HARNESS: no judgment was produced — this measures nothing");
  for (const j of out) {
    assert.equal(j.risk, undefined, `an unassessed blocked card carries risk ${JSON.stringify(j.risk)}`);
  }
});

test("the lifetime-cap escalation is raised with no risk", async () => {
  const { lifetimeMissionCapDecision, OBJECTIVE_LIFETIME_MISSION_CAP } = await shared("super-agent-observe-edge.ts");
  const d = lifetimeMissionCapDecision(OBJECTIVE_LIFETIME_MISSION_CAP + 1);
  assert.equal(d?.action, "escalate", "HARNESS: the cap did not escalate");
  assert.equal(d.risk, undefined, `an unassessed escalation carries risk ${JSON.stringify(d.risk)}`);
});

test("the read path does not default a missing risk, and the pill says — for it", async () => {
  const { judgmentFromApprovals } = await shared("judgment.ts");
  const res = judgmentFromApprovals([
    { id: "a1", question: "Stalled — keep waiting?", kind: "judgment", risk: null, answered: false },
    { id: "a2", question: "Spend on ads?", kind: "judgment", risk: "high", answered: false },
  ]);
  const items = Array.isArray(res) ? res : (res.items || []);
  const unassessed = items.find((i) => i.approval_id === "a1");
  const assessed = items.find((i) => i.approval_id === "a2");
  assert.ok(unassessed && assessed, `HARNESS: items not built: ${JSON.stringify(res).slice(0, 300)}`);
  assert.notEqual(unassessed.risk, "medium", "judgment.ts turned a missing risk into medium");
  assert.equal(riskFromJudgment(unassessed), "—", `the pill reads "Risk · ${riskFromJudgment(unassessed)}"`);
  assert.equal(riskFromJudgment(assessed), "High", "an assessed risk must still print");
});

test("no producer writes the literal medium in place of an assessment", () => {
  const files = [
    "supabase/functions/_shared/super-agent-observe-edge.ts",
    "supabase/functions/_shared/advance-blocked-judgment.ts",
    "supabase/functions/workspace/index.ts",
  ];
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), "utf8");
    assert.doesNotMatch(src, /risk: "medium"/, `${f} still writes risk: "medium" for a card nobody assessed`);
  }
  const ws = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");
  assert.doesNotMatch(ws, /String\(body\.risk\)\s*:\s*"medium"/, "create_approval still defaults a missing risk to medium");
});

test("the column no longer invents medium: the migrations drop its default and its not-null", () => {
  const dir = join(ROOT, "supabase/migrations");
  const all = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()
    .map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
  const created = all.indexOf("risk text not null default 'medium'");
  assert.ok(created >= 0, "HARNESS: the approvals table's risk column was not found");
  const later = all.slice(created);
  assert.match(later, /alter table public\.approvals\s+alter column risk drop default/i,
    "approvals.risk still defaults to 'medium' — every unassessed insert is written as a medium risk");
  assert.match(later, /alter table public\.approvals\s+alter column risk drop not null/i,
    "approvals.risk is still NOT NULL, so 'nobody assessed this' has no way to be stored");
});
