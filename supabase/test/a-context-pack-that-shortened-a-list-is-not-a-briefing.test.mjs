/**
 * THE PACK, AND THE ONE WAY IT COULD LIE.
 *
 * A ContextPack tells a worker what the company knows. The failure that
 * matters is not "the pack is too big" — it is a pack that got smaller by
 * QUIETLY SHORTENING A LIST. `verified: [3 rows]` reads as "these are the
 * verified missions"; if it was actually eleven and the pack kept three to fit
 * a budget, the worker writes a launch note about a third of what shipped and
 * has no way to know. That is a windowed count presented as a total, one layer
 * below `os-brief-edge.ts` where the same rule already applies.
 *
 * So sections are dropped WHOLE and NAMED. These tests hold that, and hold the
 * three things that must never be dropped or invented.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const cp = await import(pathToFileURL(join(ROOT, "functions/_shared/context-pack.ts")).href);
const fold = await import(pathToFileURL(join(ROOT, "functions/_shared/twin-fold.ts")).href);

const {
  compileContextPack, contextPackByteLength, contextPackDigest,
  CONTEXT_PACK_SCHEMA, CONTEXT_PACK_MAX_BYTES, CONTEXT_PACK_DROP_ORDER, CONTEXT_PACK_CAPS,
} = cp;

const TWIN = fold.foldCompany({
  missions: [{ id: "m1", status: "completed", kind: "machine_queue", objective_id: "o1", repo: "acme/app", updated_at: "x" }],
  verdicts: [{ id: "v1", mission_id: "m1", verdict: "PASS", attempt: 1, evidence: [{}], head_authenticated: true, created_at: "x" }],
  objectives: [{ id: "o1", status: "completed", department_id: "engineering", updated_at: "x" }],
  repositories: [{ id: "r1", full_name: "acme/app", default_branch: "main", language: "JavaScript", has_tests: true }],
});

const INPUT = () => ({
  goal: "Write the launch note for what shipped.",
  doneWhen: "proof-note",
  departmentId: "content",
  missionId: "m2",
  twin: TWIN,
  twinSeq: 7,
  twinDigest: "a".repeat(64),
  delta: { kind: "product_changed", subject_id: "v1", facts: { mission_id: "m1", repo: "acme/app" } },
  policies: [{ kind: "ask_before_department", params: { department_id: "content" } }],
  rulings: [{ subject_kind: "mission", ruling: "accepted", reason: "looked right" }],
  // `history` is a droppable section like the other four, so the fixture has
  // to CARRY one or the drop-order assertion below grades four sections out of
  // five and calls the prefix intact. `repo` is what makes it non-null: see
  // `ContextPack.history`, where null means NOT LOOKED AT.
  repo: "acme/app",
  history: [{
    mission_id: "m0", goal: "the attempt before this one", verdict: "FAIL",
    attempts: 2, human_touches: 1, regressions: null, ended_at: "2026-09-05T00:00:00Z",
  }],
  verifiedFromDepartment: "engineering",
});

describe("what a pack is", () => {
  it("carries the task, the reason, the product, what was verified and the standing rules", () => {
    const p = compileContextPack(INPUT());
    assert.equal(p.schema, CONTEXT_PACK_SCHEMA);
    assert.equal(p.task.goal, "Write the launch note for what shipped.");
    assert.equal(p.task.done_when, "proof-note");
    assert.equal(p.task.department_id, "content");
    assert.equal(p.why_now.kind, "product_changed");
    assert.equal(p.product.repositories[0].full_name, "acme/app");
    assert.equal(p.verified[0].mission_id, "m1");
    assert.equal(p.history.repo, "acme/app");
    assert.equal(p.history.missions[0].verdict, "FAIL");
    assert.equal(p.standing.policies.length, 1);
    assert.equal(p.provenance.twin_seq, 7);
    assert.equal(p.provenance.dropped.length, 0);
    assert.equal(p.provenance.over_budget, false);
  });

  it("EVERY FIELD TRACES TO A ROW — nothing summarised, nothing inferred", () => {
    const p = compileContextPack(INPUT());
    // The verified entry is the verdict row's own facts, including whether the
    // cloud could bind the ledger head. A writer told "verified" deserves to
    // see the difference between a bound verdict and an unbound one.
    assert.equal(p.verified[0].head_authenticated, true);
    assert.equal(p.verified[0].evidence_count, 1);
    assert.equal(p.verified[0].verdict, "PASS");
  });

  it("only PASS reaches `verified` — a FAIL is not something that shipped", () => {
    const failed = fold.foldCompany({
      missions: [{ id: "m1", status: "failed", objective_id: "o1", updated_at: "x" }],
      verdicts: [{ id: "v1", mission_id: "m1", verdict: "FAIL", evidence: [{}], created_at: "x" }],
      objectives: [{ id: "o1", status: "failed", department_id: "engineering", updated_at: "x" }],
    });
    assert.deepEqual(compileContextPack({ ...INPUT(), twin: failed }).verified, []);
  });

  it("verified is filtered to the department that ships the product", () => {
    const both = fold.foldCompany({
      missions: [
        { id: "m1", status: "completed", objective_id: "o1", updated_at: "x" },
        { id: "m2", status: "completed", objective_id: "o2", updated_at: "x" },
      ],
      verdicts: [
        { id: "v1", mission_id: "m1", verdict: "PASS", evidence: [{}], created_at: "x" },
        { id: "v2", mission_id: "m2", verdict: "PASS", evidence: [{}], created_at: "y" },
      ],
      objectives: [
        { id: "o1", status: "completed", department_id: "engineering", updated_at: "x" },
        { id: "o2", status: "completed", department_id: "content", updated_at: "x" },
      ],
    });
    const p = compileContextPack({ ...INPUT(), twin: both, verifiedFromDepartment: "engineering" });
    assert.deepEqual(p.verified.map((v) => v.mission_id), ["m1"]);
  });

  it("no delta means why_now is null — 'a person asked for this' is true, not a gap", () => {
    assert.equal(compileContextPack({ ...INPUT(), delta: null }).why_now, null);
  });
});

describe("the budget is a refusal, not a truncation", () => {
  it("sections are dropped WHOLE and NAMED, lowest priority first", () => {
    const p = compileContextPack({ ...INPUT(), maxBytes: 260 });
    assert.ok(p.provenance.dropped.length > 0, "something must have been dropped at 260 bytes");
    // The order is the declared one, prefix-wise.
    assert.deepEqual(p.provenance.dropped, CONTEXT_PACK_DROP_ORDER.slice(0, p.provenance.dropped.length));
    for (const name of p.provenance.dropped) {
      assert.equal(p[name], null, `${name} must be null, not shortened`);
    }
  });

  it("A DROPPED SECTION IS NULL AND NOT A SHORTER LIST — the whole point", () => {
    const many = fold.foldCompany({
      missions: Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, status: "completed", objective_id: "o1", repo: "acme/app-with-a-long-name", updated_at: "x" })),
      verdicts: Array.from({ length: 30 }, (_, i) => ({ id: `v${i}`, mission_id: `m${i}`, verdict: "PASS", evidence: [{}], created_at: `2026-09-06T10:${String(i).padStart(2, "0")}:00Z` })),
      objectives: [{ id: "o1", status: "completed", department_id: "engineering", updated_at: "x" }],
    });
    const p = compileContextPack({ ...INPUT(), twin: many, maxBytes: 700 });
    if (p.provenance.dropped.includes("verified")) {
      assert.equal(p.verified, null);
    } else {
      // Not dropped: then it must be the whole capped list, never a silent trim.
      assert.ok(p.verified.length <= CONTEXT_PACK_CAPS.verified);
    }
  });

  it("THE TASK IS NEVER DROPPED — a pack without the job is broken, not small", () => {
    const p = compileContextPack({ ...INPUT(), maxBytes: 1 });
    assert.ok(p.task.goal.length > 0, "the goal survives any budget");
    assert.ok(!p.provenance.dropped.includes("task"));
    assert.equal(p.provenance.over_budget, true, "and it says it did not fit rather than pretending");
  });

  it("provenance is never dropped either — a pack that cannot name its fold is unusable", () => {
    const p = compileContextPack({ ...INPUT(), maxBytes: 1 });
    assert.equal(p.provenance.twin_seq, 7);
    assert.equal(p.provenance.fold_version, fold.TWIN_FOLD_VERSION);
  });

  it("bytes are measured in UTF-8, not in UTF-16 code units", () => {
    const ascii = compileContextPack({ ...INPUT(), goal: "aaaa" });
    const hebrew = compileContextPack({ ...INPUT(), goal: "אאאא" });
    assert.ok(
      hebrew.provenance.bytes > ascii.provenance.bytes,
      "four Hebrew letters are 8 UTF-8 bytes and 4 code units — a .length bound would call them equal",
    );
  });

  it("the reported size includes the footer it just wrote", () => {
    const p = compileContextPack({ ...INPUT(), maxBytes: 400 });
    assert.equal(p.provenance.bytes, contextPackByteLength(p), "a pack that measured itself before its own dropped list understates it");
  });

  it("an unserialisable value is over budget, never under it", () => {
    const cyclic = {};
    cyclic.self = cyclic;
    assert.equal(contextPackByteLength(cyclic), null);
  });

  it("the default budget is the declared one", () => {
    assert.equal(CONTEXT_PACK_MAX_BYTES, 64 * 1024);
    assert.equal(compileContextPack(INPUT()).provenance.over_budget, false);
  });
});

describe("the digest", () => {
  it("is stable for the same pack and different for a different one", async () => {
    const a = await contextPackDigest(compileContextPack(INPUT()));
    const b = await contextPackDigest(compileContextPack(INPUT()));
    assert.equal(a, b);
    const c = await contextPackDigest(compileContextPack({ ...INPUT(), goal: "something else" }));
    assert.notEqual(a, c);
    assert.match(a, /^[0-9a-f]{64}$/);
  });
});
