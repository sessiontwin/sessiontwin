/**
 * `lib/skill-carriage.js` is the worker's report half of `public.skill_carries`
 * (`edge-hand` built the grant half in `skill-carriage.ts`). This file proves
 * the shaper against the frozen contract, not against a live wire — nothing
 * here touches a network. The "action" word (`skills_carried`) is now
 * CONFIRMED against edge-hand's real receiver (`report/index.ts`,
 * `MACHINE_MUTATION_ACTIONS`) — it started as a placeholder and was corrected
 * once a handler existed to read it from; see the module's own header for
 * the full account of both.
 *
 * Five things pinned down, one per trap the brief named:
 *
 *   1. Each of `materializeSkills`' five refusal reasons maps to its own word
 *      in the report, and to no other.
 *   2. A `written` skill's digest is bare hex; its bytes are an integer, only
 *      when actually known — never a zero standing in for "unmeasured".
 *   3. `written` carries no `refusal`; `refused` carries neither `bytes` nor
 *      `digest`. The two shapes never overlap.
 *   4. A refusal word OUTSIDE the five (materializeSkills' own sixth branch,
 *      `revoke_failed` — see the module header for the independent count) is
 *      never coerced onto the nearest of the five. It is dropped, loudly,
 *      into `unreportable` instead of sent.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SKILL_CARRIAGE_REFUSALS,
  SKILL_CARRIAGE_ACTION,
  skillCarriageEntries,
  buildSkillCarriageReport,
} from "../lib/skill-carriage.js";

const GOOD_DIGEST = "a".repeat(64);

test("the vocabulary is exactly the migration's five words, no more, no fewer", () => {
  assert.deepEqual(
    [...SKILL_CARRIAGE_REFUSALS].sort(),
    ["bad_slug", "escapes_repo", "no_instruction", "reserved_slug", "write_failed"],
  );
});

test("each of the five refusal reasons round-trips to itself, and only itself", () => {
  for (const reason of SKILL_CARRIAGE_REFUSALS) {
    const applied = { written: [], refused: [{ slug: "s", reason }] };
    const { skills, unreportable } = skillCarriageEntries([{ slug: "s" }], applied);
    assert.equal(unreportable.length, 0, `reason ${reason} must be reportable`);
    assert.deepEqual(skills, [{ slug: "s", outcome: "refused", refusal: reason }]);
  }
});

test("a written skill carries a bare-hex digest and an integer byte count", () => {
  const applied = { written: [{ slug: "s", path: "/x", bytes: 512, digest: GOOD_DIGEST }], refused: [] };
  const { skills } = skillCarriageEntries([{ slug: "s" }], applied);
  assert.deepEqual(skills, [{ slug: "s", outcome: "written", bytes: 512, digest: GOOD_DIGEST }]);
});

test("written never carries refusal; refused never carries bytes or digest", () => {
  const applied = {
    written: [{ slug: "w", path: "/x", bytes: 10, digest: GOOD_DIGEST }],
    refused: [{ slug: "r", reason: "write_failed" }],
  };
  const { skills } = skillCarriageEntries([{ slug: "w" }, { slug: "r" }], applied);
  const written = skills.find((s) => s.slug === "w");
  const refused = skills.find((s) => s.slug === "r");
  assert.equal("refusal" in written, false);
  assert.equal("bytes" in refused, false);
  assert.equal("digest" in refused, false);
});

test("bytes is OMITTED, never zeroed, when materializeSkills did not report it", () => {
  const applied = { written: [{ slug: "s", path: "/x", digest: GOOD_DIGEST }], refused: [] };
  const { skills } = skillCarriageEntries([{ slug: "s" }], applied);
  assert.equal("bytes" in skills[0], false, "absence must stay absence, not become 0");
});

test("a genuinely-measured zero bytes IS sent — 0 is a measurement, not a default", () => {
  const applied = { written: [{ slug: "s", path: "/x", bytes: 0, digest: GOOD_DIGEST }], refused: [] };
  const { skills } = skillCarriageEntries([{ slug: "s" }], applied);
  assert.equal(skills[0].bytes, 0);
});

test("a malformed digest (e.g. carrying the sha256: prefix by mistake) is dropped, not sent broken", () => {
  const applied = { written: [{ slug: "s", path: "/x", bytes: 10, digest: `sha256:${GOOD_DIGEST}` }], refused: [] };
  const { skills } = skillCarriageEntries([{ slug: "s" }], applied);
  assert.equal("digest" in skills[0], false);
});

test("TRAP 4: a refusal word outside the five is refused loudly, never mapped to the nearest", () => {
  // `revoke_failed` — materializeSkills' own sixth branch (see the module
  // header's independent count). It describes a DIFFERENT event (a withdrawn
  // skill's cleanup, not a granted skill's landing) with no carriage row of
  // its own — not merely a word the database happens to reject. If it ever
  // attached to a currently-claimed slug, this must NOT silently become one
  // of the five.
  const applied = { written: [], refused: [{ slug: "s", reason: "revoke_failed" }] };
  const { skills, unreportable } = skillCarriageEntries([{ slug: "s" }], applied);
  assert.equal(skills.length, 0, "an out-of-vocabulary word must never reach the wire body");
  assert.deepEqual(unreportable, [{ slug: "s", reason: "revoke_failed" }]);
});

test("the real collision: a second refused entry for the same slug never displaces the first", () => {
  // The one way `revoke_failed` can co-occur with a real refusal today: a
  // slug that failed to write THIS claim (main loop) and was also
  // previously-managed and failed to revoke (the separate loop, appended
  // later in the array). `firstBySlug` must take the main loop's word.
  const applied = {
    written: [],
    refused: [
      { slug: "s", reason: "write_failed" },
      { slug: "s", reason: "revoke_failed" },
    ],
  };
  const { skills, unreportable } = skillCarriageEntries([{ slug: "s" }], applied);
  assert.deepEqual(skills, [{ slug: "s", outcome: "refused", refusal: "write_failed" }]);
  assert.equal(unreportable.length, 0);
});

test("a slug materializeSkills never touched at all is dropped, not fabricated", () => {
  const applied = { written: [], refused: [] };
  const { skills, unreportable } = skillCarriageEntries([{ slug: "ghost" }], applied);
  assert.equal(skills.length, 0);
  assert.deepEqual(unreportable, [{ slug: "ghost", reason: "no_materialize_result" }]);
});

// M1 repair round. A slug the claim still grants, but that
// `materializeSkills`' own task-skill budget dropped (never the role
// standard, which is always written whole), used to fall
// into the same `no_materialize_result` bucket as a slug this function knows
// nothing about — a true statement that threw away information the caller
// already had (`applied.budgetDroppedSlugs`). Named distinctly, still local
// only: `budget_dropped` is never one of the five wire words and must never
// reach `skills`.
test("a budget-dropped slug is named distinctly from a truly unaccounted-for one, and never reaches the wire", () => {
  const applied = { written: [], refused: [], budgetDroppedSlugs: ["s"] };
  const { skills, unreportable } = skillCarriageEntries([{ slug: "s" }], applied);
  assert.equal(skills.length, 0, "a budget-dropped skill must never reach the wire body");
  assert.deepEqual(unreportable, [{ slug: "s", reason: "budget_dropped" }]);
});

test("budgetDroppedSlugs missing or malformed degrades to the generic reason, never throws", () => {
  for (const bad of [undefined, null, "not-an-array", 42]) {
    const applied = { written: [], refused: [], budgetDroppedSlugs: bad };
    assert.doesNotThrow(() => skillCarriageEntries([{ slug: "s" }], applied));
    const { unreportable } = skillCarriageEntries([{ slug: "s" }], applied);
    assert.deepEqual(unreportable, [{ slug: "s", reason: "no_materialize_result" }]);
  }
});

test("a claim entry with no usable slug is skipped, never crashes the shaper", () => {
  const applied = { written: [], refused: [] };
  for (const bad of [{}, { slug: "" }, { slug: 42 }, { slug: null }, null, undefined, "not an object"]) {
    assert.doesNotThrow(() => skillCarriageEntries([bad], applied));
  }
});

test("garbage applied/employeeSkills never throws — the pure shaper degrades, it does not crash", () => {
  const garbage = [null, undefined, 42, "x", {}, [1, 2, 3], { written: "nope", refused: 7 }];
  for (const applied of garbage) {
    for (const list of garbage) {
      assert.doesNotThrow(() => skillCarriageEntries(list, applied));
    }
  }
});

test("order is preserved — the report walks employee.skills in the order it arrived", () => {
  const applied = {
    written: [{ slug: "b", path: "/x", bytes: 1, digest: GOOD_DIGEST }, { slug: "a", path: "/y", bytes: 2, digest: GOOD_DIGEST }],
    refused: [],
  };
  const { skills } = skillCarriageEntries([{ slug: "a" }, { slug: "b" }], applied);
  assert.deepEqual(skills.map((s) => s.slug), ["a", "b"]);
});

test("buildSkillCarriageReport refuses without throwing when there is no mission id", () => {
  const r = buildSkillCarriageReport({ employeeSkills: [{ slug: "s" }], applied: { written: [{ slug: "s", bytes: 1, digest: GOOD_DIGEST }], refused: [] } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "no_mission_id");
});

test("buildSkillCarriageReport refuses without throwing when nothing is reportable", () => {
  const r = buildSkillCarriageReport({ employeeSkills: [], applied: { written: [], refused: [] }, missionId: "m-1" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "nothing_to_report");
});

test("buildSkillCarriageReport's wire body carries the frozen shape, mission_id and claim_token included", () => {
  const applied = { written: [{ slug: "s", path: "/x", bytes: 7, digest: GOOD_DIGEST }], refused: [] };
  const r = buildSkillCarriageReport({
    employeeSkills: [{ slug: "s" }], applied, missionId: "m-1", claimToken: "morning:host:lease",
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.body, {
    action: SKILL_CARRIAGE_ACTION,
    mission_id: "m-1",
    claim_token: "morning:host:lease",
    skills: [{ slug: "s", outcome: "written", bytes: 7, digest: GOOD_DIGEST }],
  });
});

test("claim_token is omitted, not sent as null, when there is none", () => {
  const applied = { written: [{ slug: "s", path: "/x", bytes: 7, digest: GOOD_DIGEST }], refused: [] };
  const r = buildSkillCarriageReport({ employeeSkills: [{ slug: "s" }], applied, missionId: "m-1" });
  assert.equal("claim_token" in r.body, false);
});

test("an explicit action overrides the provisional default", () => {
  const applied = { written: [{ slug: "s", path: "/x", bytes: 7, digest: GOOD_DIGEST }], refused: [] };
  const r = buildSkillCarriageReport({ employeeSkills: [{ slug: "s" }], applied, missionId: "m-1", action: "custom_action" });
  assert.equal(r.body.action, "custom_action");
});
