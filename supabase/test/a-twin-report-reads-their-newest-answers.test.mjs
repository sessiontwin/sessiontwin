/**
 * THE TWIN'S REPORT READS THEIR NEWEST ANSWERS, AND SAYS WHEN IT DID NOT READ THEM ALL.
 *
 * Audit F245 (2026-09-29): `answer` folded an UNORDERED `.limit(80)` read of
 * their answered approvals into the Twin report. Past 80 rows the slice was
 * arbitrary — three old approves of a question, and neither their newer deny of
 * it nor the row just written — and the response said
 * `will_answer_next_time: true`, "… the last 3 times this came up, and never
 * otherwise", which was false. The MCP tool returns that body verbatim.
 *
 * Through `test/harness/supabase-plane/answer-twin-history-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO, "test", "harness", "supabase-plane", "answer-twin-history-probe.mjs");

/* Computed at module top level, never inside describe(): on Node 22 a throw
 * inside a describe body prints `not ok` and still exits 0. */
let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, not a pass
}

describe("answer — the Twin report over a long history", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — every assertion below is NOT_MEASURED");
    assert.ok(r, "the probe printed nothing");
  });

  it("CONTROL — a short history of approves: the Twin says it would answer, from all of it", () => {
    assert.equal(r.short.status, 200);
    assert.equal(r.short.twin.confident, true);
    assert.equal(r.short.twin.will_answer_next_time, true);
    assert.equal(r.short.twin.agreed, 4, "the three priors and the row just written");
  });

  it("a newer deny of the same question is read: never 'never otherwise'", () => {
    const t = r.newerDeny.twin;
    assert.equal(r.newerDeny.status, 200);
    assert.equal(t.will_answer_next_time, false, `claimed over a newer deny: ${t.reason}`);
    assert.equal(t.confident, false);
    assert.doesNotMatch(t.reason, /never otherwise/);
    assert.ok(t.opposed >= 1, `the newer deny was not read: ${JSON.stringify(t)}`);
  });

  it("a history longer than one read holds cannot prove 'never otherwise'", () => {
    const t = r.olderDenyCut.twin;
    assert.equal(r.olderDenyCut.status, 200);
    assert.equal(t.will_answer_next_time, false, `claimed over a cut history: ${t.reason}`);
    assert.equal(t.confident, false);
    assert.doesNotMatch(t.reason, /never otherwise/);
  });

  /* The F245 review: `.order("answered_at", { ascending: false })` alone is
   * PostgreSQL's `desc NULLS FIRST` — an answered row with no `answered_at` is
   * read as their newest answer, and 80 of them push every dated answer out of
   * the window. It also cannot use `approvals_workspace_answered_idx`, which is
   * `(workspace_id, answered_at desc nulls last)`, so every answer sorted. */
  it("answers with no answered_at are read as the oldest, not the newest", () => {
    const t = r.unstampedCrowd.twin;
    assert.equal(r.unstampedCrowd.status, 200);
    assert.equal(t.opposed, 1, `their dated deny was pushed out by NULL-stamped rows: ${JSON.stringify(t)}`);
    assert.equal(t.agreed, 4, "the three dated approves and the row just written");
    assert.equal(t.will_answer_next_time, false);
  });

  it("by source: the history read is `desc nulls last`, the order its index is built in", () => {
    const a = readFileSync(join(REPO, "supabase", "functions", "answer", "index.ts"), "utf8");
    const idx = readFileSync(join(REPO, "supabase", "migrations",
      "20260918091000_the_one_statement_that_deletes_a_company_sequentially_scans_nine_tables.sql"), "utf8");
    assert.match(idx, /approvals_workspace_answered_idx\s+on public\.approvals \(workspace_id, answered_at desc nulls last\)/);
    assert.match(a, /\.order\("answered_at", \{ ascending: false, nullsFirst: false \}\)/);
    assert.doesNotMatch(a, /\.order\("answered_at", \{ ascending: false \}\)/);
  });
});
