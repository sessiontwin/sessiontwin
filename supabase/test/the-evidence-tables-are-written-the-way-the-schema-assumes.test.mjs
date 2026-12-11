/**
 * TWO SCHEMA GUARDS REST ON A FACT ABOUT THE HANDLERS. THIS FILE HOLDS THE FACT.
 *
 * A 2026-09-18 audit of all 39 tables found three evidence tables that a single
 * `TRUNCATE` could empty: `founder_rulings_guard_trg` and
 * `skill_carries_guard_trg` are `before insert or update` only, so neither
 * fires on DELETE, and no row-level trigger fires on TRUNCATE at all. Two
 * questions were handed to this side, because the answers are in the call
 * sites and guessing them would either break a live handler or write a guard
 * that guards nothing.
 *
 * ── 1 · `skill_carries` KEEPS ITS UPDATE PATH, AND THE PATH IS FIVE COLUMNS ──
 *
 * `report/index.ts:1577-1584` does `.from(SKILL_CARRIES_TABLE).update(entry.patch)`,
 * so an UPDATE refusal on that table would break the report door. The question
 * was whether the surface can be narrowed to something better than "arbitrary".
 *
 * IT CAN, AND IT ALREADY IS — by negation. `SkillReportPatch`
 * (`_shared/skill-report.ts:191-197`) is a closed five-key shape and BOTH arms
 * that build one (`:356` refused, `:437` written) name all five, including the
 * nulls. The guard's UPDATE arm
 * (`migrations/20260830160000…:421-430`) refuses a change to `id`,
 * `workspace_id`, `mission_id`, `skill_id`, `skill_version` or `granted_at` —
 * which is every other column the table has. So the live surface is exactly:
 *
 *     reported_at · reported_outcome · reported_refusal
 *     reported_bytes · reported_digest
 *
 * WHAT MUST NOT BE ENFORCED, stated so a later migration does not try it:
 * "may only set a column that was NULL" is FALSE here. A mission gets up to
 * three machine leases and an uncapped number of fleet leases, and a later
 * lease may SUPERSEDE an earlier report — the patch type's own comment and the
 * guard's own comment (`:432-434`) both say so. A null-only rule would refuse
 * the second report and leave a stale `refused` standing over a write that
 * happened.
 *
 * THE ONE THING THAT IS WEAKER THAN IT READS: the whitelist is written as a
 * blacklist. A column added to `skill_carries` by a future migration is
 * updatable by default, because the guard enumerates what may not move rather
 * than what may. That is a finding for the migration side, not a defect here.
 *
 * ── 2 · `verdicts` IS INSERT-ONLY IN PRACTICE ────────────────────────────────
 *
 * Every verdicts write in `supabase/functions/**` is an INSERT:
 * `verify/index.ts:222` (the first insert), `:331` and `:335` (the two
 * fallback inserts). Every other `from("verdicts")` is a SELECT —
 * `workspace/index.ts:6032, 7132, 8143, 8570`, `_shared/context-pack-load.ts:259`.
 * Nothing on this plane UPDATEs or DELETEs a verdict row. The only path that
 * removes one is `ON DELETE CASCADE` from `workspaces`, driven by the single
 * `delete_workspace` statement at `workspace/index.ts:1084-1088`, which is
 * whole-tenant deletion and must keep working.
 *
 * The scan below is what keeps both answers true. It is a SOURCE scan and says
 * so: it proves no writer is written, not that none executes.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FUNCTIONS = join(ROOT, "functions");

const { shapeSkillReports } = await import(
  pathToFileURL(join(ROOT, "functions/_shared/skill-report.ts")).href
);
const { skillCarryRows, SKILL_CARRIES_TABLE } = await import(
  pathToFileURL(join(ROOT, "functions/_shared/skill-carriage.ts")).href
);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.ts$/.test(full)) out.push(full);
  }
  return out;
}
const FILES = walk(FUNCTIONS).map((f) => [f.slice(ROOT.length + 1), readFileSync(f, "utf8")]);

/**
 * Every write verb applied to `table`, with the file it is in. A "write" is
 * the postgrest mutation that follows a `.from(<table>)` within the next 400
 * characters — enough to clear the query's own line breaks and comments,
 * short enough that it cannot reach the next statement.
 */
function writeVerbs(tableExpr) {
  const found = [];
  for (const [path, src] of FILES) {
    const needle = `.from(${tableExpr})`;
    let at = src.indexOf(needle);
    while (at !== -1) {
      const window = src.slice(at, at + 400);
      for (const verb of ["update", "delete", "upsert", "insert"]) {
        if (new RegExp(`\\.${verb}\\(`).test(window)) {
          found.push({ path, verb, line: src.slice(0, at).split("\n").length });
        }
      }
      at = src.indexOf(needle, at + 1);
    }
  }
  return found;
}

describe("the scan can tell a writer from a reader", () => {
  it("finds the writes that are known to exist, so a zero-finding pass is impossible", () => {
    const carries = writeVerbs("SKILL_CARRIES_TABLE");
    assert.ok(carries.some((w) => w.verb === "upsert"),
      "the claim-time INSERT is gone — the scan is broken, or the carriage stopped being recorded");
    assert.ok(carries.some((w) => w.verb === "update"),
      "the report-time UPDATE is gone — the scan is broken, or the report door stopped annotating");
  });

  it("and reports nothing for a table nothing writes", () => {
    assert.deepEqual(writeVerbs('"a_table_no_function_touches"'), []);
  });
});

describe("verdicts: written once, never edited, never deleted", () => {
  it("no function updates, deletes or upserts a verdict row", () => {
    const bad = writeVerbs('"verdicts"').filter((w) => w.verb !== "insert");
    assert.deepEqual(
      bad, [],
      "a verdict is the evidence this product sells. If one of these is legitimate the "
      + "append-only guard on `verdicts` cannot be added, and THAT is the decision — not this list:\n  "
      + bad.map((w) => `${w.path}:${w.line} .${w.verb}()`).join("\n  "),
    );
  });

  it("and the inserts that do exist are all in the verifier door", () => {
    const inserts = writeVerbs('"verdicts"');
    assert.ok(inserts.length >= 1, "nothing writes a verdict at all — the scan is broken");
    for (const w of inserts) {
      assert.equal(w.verb, "insert");
      assert.match(w.path, /^functions\/verify\/index\.ts$/,
        `${w.path}:${w.line} writes a verdict from outside the verifier door`);
    }
  });

  it("whole-tenant deletion is the one path that removes one, and it is a cascade", () => {
    // `delete_workspace` issues ONE statement, against `workspaces`. An
    // append-only guard on `verdicts` must let that cascade through or tenant
    // deletion stops being total.
    const ws = FILES.find(([p]) => p === "functions/workspace/index.ts")[1];
    assert.match(ws, /\.from\("workspaces"\)\s*\n\s*\.delete\(\)/);
    assert.equal(writeVerbs('"verdicts"').filter((w) => w.verb === "delete").length, 0);
  });
});

describe("skill_carries: the UPDATE surface is five named columns", () => {
  const FIVE = [
    "reported_at",
    "reported_outcome",
    "reported_refusal",
    "reported_bytes",
    "reported_digest",
  ];

  it("a `written` report patches exactly those five, including the nulls", () => {
    const { entries, rejected } = shapeSkillReports([{
      slug: "deploy-check",
      outcome: "written",
      bytes: 1200,
      digest: "a".repeat(64),
    }], "2026-09-18T00:00:00.000Z");
    assert.deepEqual(rejected, [], JSON.stringify(rejected));
    assert.equal(entries.length, 1);
    assert.deepEqual(Object.keys(entries[0].patch).sort(), [...FIVE].sort());
    assert.equal(entries[0].patch.reported_outcome, "written");
    // The nulls are PRESENT, which is what stops a later report leaving the
    // previous one's refusal standing beside a write.
    assert.equal(entries[0].patch.reported_refusal, null);
  });

  it("a `refused` report patches exactly those five too", () => {
    const { entries, rejected } = shapeSkillReports([{
      slug: "deploy-check",
      outcome: "refused",
      refusal: "write_failed",
    }], "2026-09-18T00:00:00.000Z");
    assert.deepEqual(rejected, [], JSON.stringify(rejected));
    assert.deepEqual(Object.keys(entries[0].patch).sort(), [...FIVE].sort());
    assert.equal(entries[0].patch.reported_bytes, null);
    assert.equal(entries[0].patch.reported_digest, null);
  });

  it("no patch ever names a grant column — those are what the guard refuses to let move", () => {
    const { entries } = shapeSkillReports([
      { slug: "a", outcome: "written", bytes: 1, digest: "b".repeat(64) },
      { slug: "c", outcome: "refused", refusal: "bad_slug" },
    ], "2026-09-18T00:00:00.000Z");
    assert.equal(entries.length, 2);
    for (const e of entries) {
      for (const forbidden of ["id", "workspace_id", "mission_id", "skill_id", "skill_version", "granted_at"]) {
        assert.ok(!(forbidden in e.patch), `${forbidden} is in an UPDATE payload`);
      }
    }
  });

  it("reported_at is never null on a patch, so a report can be superseded and never erased", () => {
    const { entries } = shapeSkillReports([
      { slug: "a", outcome: "refused", refusal: "no_instruction" },
    ], "2026-09-18T00:00:00.000Z");
    assert.equal(entries[0].patch.reported_at, "2026-09-18T00:00:00.000Z");
  });

  it("and the claim-time INSERT names four columns and no reported_ one", () => {
    // The guard raises `insufficient_privilege` on an INSERT carrying any
    // `reported_` value: a worker may annotate a grant it was given and never
    // conjure one it was not.
    const rows = skillCarryRows(
      [{ slug: "deploy-check" }],
      [{ id: "11111111-2222-3333-4444-555555555555", slug: "deploy-check", version: 3 }],
      {
        workspace_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        mission_id: "99999999-8888-7777-6666-555555555555",
      },
    );
    assert.equal(rows.length, 1);
    assert.deepEqual(
      Object.keys(rows[0]).sort(),
      ["mission_id", "skill_id", "skill_version", "workspace_id"],
    );
    assert.equal(SKILL_CARRIES_TABLE, "skill_carries");
  });

  it("exactly one handler updates the table, and it is the report door", () => {
    const updates = writeVerbs("SKILL_CARRIES_TABLE").filter((w) => w.verb === "update");
    assert.equal(updates.length, 1, JSON.stringify(updates));
    assert.equal(updates[0].path, "functions/report/index.ts");
  });

  it("nothing deletes a carriage row", () => {
    assert.deepEqual(writeVerbs("SKILL_CARRIES_TABLE").filter((w) => w.verb === "delete"), []);
  });
});
