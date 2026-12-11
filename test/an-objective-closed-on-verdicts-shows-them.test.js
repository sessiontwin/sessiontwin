/**
 * "NOTHING HAS BEEN PROVED YET" — ON AN OBJECTIVE CLOSED ON TWO PASS VERDICTS.
 *
 * The close path writes `outcome_evidence`, an OBJECT
 * `{ verdict_ids, approval_id, closed_by, closed_at }` — migration
 * 20260821090000, and `workspace/index.ts` is its only writer.
 *
 * The Evidence panel read `objective.evidence`: an ARRAY that no migration
 * creates and no writer writes. `Array.isArray(undefined)` is false, so the list
 * was always empty and the panel always rendered its empty branch:
 *
 *     "Nothing has been proved yet. The company records evidence when a
 *      verifier rules — never when an agent says it finished."
 *
 * That is not an Unknown. It is a positive claim that no verifier ruled, printed
 * on top of a row that names the verdict ids — and three lines above it the same
 * panel prints `outcome_summary`, the sibling field on the same row, correctly.
 * The screen stated the closing sentence and then denied the proof behind it, on
 * the one surface whose whole job is to show the proof.
 *
 * THE SAME MISTAKE WAS ALREADY FOUND ONCE. `os-brief-edge.ts` demanded
 * `o.evidence` until 2026-08-21, and its comment still records it as "a column
 * no migration created and no writer wrote". This is the copy that was missed —
 * which is why the reader is now a shared function rather than a third
 * hand-written expression.
 *
 * ONLY WHAT THE OBJECT CARRIES: a verdict id becomes a Verdict row, the denial
 * approval id becomes a Decision row, and `closed_by` / `closed_at` describe
 * those rows rather than becoming one. An objective that really has no evidence
 * still renders the empty branch — which is then true.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { objectiveEvidenceRows } from "../src/lib/objective-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const codeOf = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

const CLOSED_AT = "2026-08-24T09:00:00.000Z";

/** Exactly what `advance` writes when it closes an objective as achieved. */
const ACHIEVED = Object.freeze({
  id: "o1",
  status: "achieved",
  statement: "Ship billing",
  outcome_summary: "Two steps verified.",
  outcome_evidence: {
    verdict_ids: ["v-aaa", "v-bbb"],
    approval_id: null,
    closed_by: "advance-observe",
    closed_at: CLOSED_AT,
  },
});

/** And what it writes when the founder denied the recovery escalation. */
const FAILED = Object.freeze({
  id: "o2",
  status: "failed",
  outcome_summary: "You denied the retry.",
  outcome_evidence: {
    verdict_ids: [],
    approval_id: "ap-1",
    closed_by: "advance-observe",
    closed_at: CLOSED_AT,
  },
});

describe("PREMISE — the column the panel read does not exist", () => {
  it("no migration creates an `evidence` column on objectives", () => {
    const at = read("supabase/migrations/20260821090000_objective_terminal_close.sql");
    assert.match(at, /add column if not exists outcome_evidence jsonb/);
    for (const rel of ["supabase/migrations/20260821090000_objective_terminal_close.sql"]) {
      assert.doesNotMatch(codeOf(read(rel)), /add column if not exists evidence\b/);
    }
  });

  it("and the only writer writes the object shape", () => {
    const src = read("supabase/functions/workspace/index.ts");
    assert.match(src, /outcome_evidence: \{\s*\n\s*verdict_ids:/);
  });

  it("the edge already learned this once, in the same shape", () => {
    assert.match(
      read("supabase/functions/_shared/os-brief-edge.ts"),
      /a column no\s*\n?\s*\*?\s*migration created and no writer wrote/,
    );
  });
});

describe("THE DEFECT — the proof was there and the panel denied it", () => {
  it("an objective closed on two PASS Verdicts has two rows of evidence", () => {
    const rows = objectiveEvidenceRows(ACHIEVED);
    assert.equal(rows.length, 2, "the Evidence panel would still say nothing has been proved");
    assert.deepEqual(rows.map((r) => r.id), ["v-aaa", "v-bbb"]);
    assert.equal(rows[0].type, "Verdict");
  });

  it("each row carries when it was recorded, from the close itself", () => {
    for (const r of objectiveEvidenceRows(ACHIEVED)) {
      assert.equal(r.observed_at, CLOSED_AT);
      assert.match(r.detail, /advance-observe/);
    }
  });

  it("a denial is evidence too, and says which decision it was", () => {
    const rows = objectiveEvidenceRows(FAILED);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, "Decision");
    assert.equal(rows[0].id, "ap-1");
    assert.match(rows[0].detail, /you answered/i);
  });

  it("and the view reads the shared function, not a third hand-written expression", () => {
    const view = codeOf(read("src/components/os/views/ObjectiveDetailView.jsx"));
    assert.match(view, /objectiveEvidenceRows\(objective\)/);
    assert.doesNotMatch(
      view,
      /objective\.evidence\b/,
      "the panel reads a column that does not exist again",
    );
  });
});

describe("nothing is invented for an objective that has no proof", () => {
  it("an open objective renders the empty branch, and that is true", () => {
    assert.deepEqual(objectiveEvidenceRows({ id: "o3", status: "executing" }), []);
  });

  it("an absent, null or wrongly-shaped outcome_evidence is empty, not a guess", () => {
    for (const oe of [null, undefined, [], "closed", 3, {}]) {
      assert.deepEqual(objectiveEvidenceRows({ outcome_evidence: oe }), [], JSON.stringify(oe));
    }
    assert.deepEqual(objectiveEvidenceRows(null), []);
  });

  it("a blank or non-string id is dropped rather than rendered", () => {
    const rows = objectiveEvidenceRows({
      outcome_evidence: { verdict_ids: ["", "  ", null, 7, "v-real"], closed_at: CLOSED_AT },
    });
    assert.deepEqual(rows.map((r) => r.id), ["v-real"]);
  });

  it("a close with no time on it does not invent one", () => {
    const rows = objectiveEvidenceRows({ outcome_evidence: { verdict_ids: ["v-1"] } });
    assert.equal(rows[0].observed_at, null);
    assert.equal(rows[0].detail, null);
  });

  it("the empty sentence itself is unchanged — it was only ever shown too often", () => {
    assert.match(
      read("src/components/os/views/ObjectiveDetailView.jsx"),
      /Nothing has been proved yet/,
    );
  });
});
