/**
 * G0 leftovers wiring — SA observe, Twin, create/retire_policy on Edge.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("advance observe / escalate", () => {
  it("uses observeObjectiveAdvance and never auto-achieves", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /observeObjectiveAdvance/);
    assert.match(src, /advanceDedupeKey/);
    assert.match(src, /escalated/);
    assert.match(src, /raised_by: "super-agent"/);
    assert.match(src, /Queued by advance retry/);
    assert.match(src, /Queued by advance cold-start/);
    assert.doesNotMatch(src, /status:\s*["']achieved["']/);
    assert.doesNotMatch(src, /status:\s*["']completed["']/);
  });
});

describe("answer Twin", () => {
  it("reports will_answer_next_time from twinAfterAnswer, never auto-writes twin", () => {
    const src = read("functions/answer/index.ts");
    assert.match(src, /twinAfterAnswer/);
    assert.match(src, /will_answer_next_time: twin\.will_answer_next_time/);
    assert.doesNotMatch(src, /precedent learning deferred/);
    assert.doesNotMatch(src, /answered_by:\s*["']twin["']/);
  });
});

describe("create_policy / retire_policy", () => {
  it("owner-gated, fail-closed if the table is missing, retire never deletes", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /action === "create_policy"/);
    assert.match(src, /action === "retire_policy"/);
    assert.match(src, /normalizePolicy/);
    assert.match(src, /Policy table is not deployed yet/);
    assert.match(src, /status: "retired"/);
    /* "Retire never deletes" was asserted as "nothing in the file deletes",
     * which was true until `delete_workspace` (2026-09-17) — the one door that
     * does, on the ROOT row only. The property is kept and made exact: the
     * retire_policy handler has no delete, and every `.delete(` in the file
     * sits inside delete_workspace's handler. */
    const retireAt = src.indexOf('action === "retire_policy"');
    const retireBody = src.slice(retireAt, src.indexOf("\n    if (action === ", retireAt + 1));
    assert.doesNotMatch(retireBody, /\.delete\(/);
    const delAt = src.indexOf('if (action === "delete_workspace")');
    const delEnd = src.indexOf("\n    if (action === ", delAt + 1);
    for (const m of src.matchAll(/\.delete\(/g)) {
      assert.ok(m.index > delAt && m.index < delEnd,
        `a .delete( outside delete_workspace at offset ${m.index} — retire (and every other handler) never deletes`);
    }
    const iam = read("functions/_shared/iam.ts");
    assert.match(iam, /create_policy/);
    assert.match(iam, /retire_policy/);
  });
});
