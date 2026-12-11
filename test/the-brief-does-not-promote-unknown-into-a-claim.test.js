/**
 * FINDINGS 29 & 30 (independent audit, 2026-08-28) — the fixes to
 * DailyBriefView's headline and hours line are real, but unguarded: reverting
 * the whole file to its pre-fix HEAD content passed 3066/3066 and
 * product-check exit 0. Nothing objected. This file is the barrier.
 *
 * THE PROPERTY, stated so it survives a rewrite of the words themselves:
 * DailyBriefView may not render an UNKNOWN as a claim.
 *
 *   F30 — floorHeadline must not say the floor is waiting on the founder, or
 *   moving, for a hired card that never reported a state. `employeeState`
 *   FALLS BACK to "waiting" when a card carries neither `run_state` nor
 *   `activity` (src/lib/os-presentation.js:136-180) — and on the deployed
 *   Supabase plane that fallback is the ONLY path: `teamFromAgents`
 *   (supabase/functions/_shared/os-snapshot.ts:16-49) never sets either field
 *   on the cards it returns. Counting fallbacks is not counting the floor.
 *
 *   F29 — verifiedHoursLine must not claim hours were reported, or were not
 *   reported, "in this window" for stats it did not filter by time and did
 *   not compute. `briefStatsFromMissions` (os-snapshot.ts:64-73) hardcodes
 *   `verified_hours: null, verified_hours_source: null,
 *   verified_hours_withheld_ungraded: 0` on every call — nothing is ever
 *   measured on this plane — and its `completed`/`running` counts are not
 *   windowed (workspace/index.ts:4027-4035).
 *
 * WHY THE FUNCTIONS ARE EXTRACTED, NOT REIMPLEMENTED: both are plain,
 * side-effect-free functions exported from a .jsx file this suite cannot
 * `import` directly (no JSX loader is wired into `node --test`). The slice
 * technique below is the one already established by
 * `test/a-heading-reads-its-own-evidence.test.js` for OverviewView's
 * `activityHeadline` — pull the function's own source text out of the file
 * under test and evaluate it, so the assertions run against whatever the file
 * says TODAY, not a frozen copy pasted into the test.
 *
 * WHY THE LIVE-PLANE SHAPE IS INLINED RATHER THAN IMPORTED: the two producers
 * named above (`teamFromAgents`, `briefStatsFromMissions`) live in
 * `supabase/functions/_shared/os-snapshot.ts`, a TypeScript source this test
 * runner cannot import without a build step this suite does not own. The
 * fixtures below are hand-built to the exact shape read from that file
 * (cited by line), not asserted to equal it — a change to that producer is
 * `edge-hand`'s, and a red result here after such a change means the shapes
 * drifted apart and someone must look, not that this file may edit it.
 *
 * DISTINGUISHING OBSERVABLE for every `it` below: the string moves between
 * "asserts a claim it has no basis for" and "says Unknown" — never pinned to
 * today's exact wording beyond the forbidden fragments themselves.
 *
 * Mutation: revert DailyBriefView.jsx's `floorHeadline` / `verifiedHoursLine`
 * / their call sites to pre-fix HEAD → this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UNKNOWN, NOT_STAFFED } from "../src/lib/honest-display.js";
import { employeeState } from "../src/lib/os-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Overridable ONLY for the reversion proof this file's guard was written
// against: point it at a temp copy of `git show HEAD:...DailyBriefView.jsx`,
// never at a path inside this repository's tracked tree. Unset, it is the
// real, current view — every ordinary run of this suite uses that branch.
const VIEW = process.env.DAILY_BRIEF_VIEW_UNDER_TEST
  || join(ROOT, "src/components/os/views/DailyBriefView.jsx");
const src = readFileSync(VIEW, "utf8");

function loadFn(source, name, deps = {}) {
  const start = source.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} is not exported from the view under test`);
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} has no top-level close brace`);
  const body = source.slice(start, end + 2).replace(/^export /, "");
  const keys = Object.keys(deps);
  return new Function(...keys, `${body}\nreturn ${name};`)(...keys.map((k) => deps[k]));
}

const floorHeadline = loadFn(src, "floorHeadline", { UNKNOWN, NOT_STAFFED });
const verifiedHoursLine = loadFn(src, "verifiedHoursLine", { UNKNOWN });

/**
 * The exact card shape `teamFromAgents` returns for a hired employee on the
 * live Supabase plane — supabase/functions/_shared/os-snapshot.ts:16-49.
 * It carries neither `run_state` nor `activity`; that absence is the fact
 * both F29 and F30 turn on, so it is left off deliberately, not omitted by
 * oversight.
 */
function livePlaneHiredCard({ mission_id = null } = {}) {
  return {
    id: "a1",
    agent_id: "a1",
    name: "Employee",
    display_name: "Employee",
    role: null,
    role_title: null,
    department_id: "eng",
    executor_uri: null,
    executor_id: null,
    repo: null,
    bound_repo: null,
    status: "active",
    hire_phase: "ready",
    outcome_owner: false,
    leads_department_id: null,
    hired: true,
    mission_id,
    mission: null,
    needs_founder: false,
    environment_id: null,
  };
}

/**
 * `briefStatsFromMissions`'s output — os-snapshot.ts:64-73. verified_hours /
 * verified_hours_source / verified_hours_withheld_ungraded are hardcoded
 * null / null / 0 on every call; completed/running are unwindowed counts
 * over whatever the capped, all-time select returned.
 */
function livePlaneStats({ completed = 3, running = 1 } = {}) {
  return {
    completed,
    running,
    verified_hours: null,
    verified_hours_source: null,
    verified_hours_withheld_ungraded: 0,
  };
}

describe("F30 — the headline does not promote an unreported floor into a claim", () => {
  it("fixture check: a hired card with a stale finished mission and no state fields reads as waiting under employeeState — the FALLBACK, not a measurement", () => {
    const card = livePlaneHiredCard({ mission_id: "old-mission-finished-last-month" });
    assert.equal(
      employeeState(card),
      "waiting",
      "fixture drifted from the FALLBACK path this guard targets — employeeState.js changed",
    );
  });

  it("THE BUG, REPRODUCED: rosterRead + hired + no state field must not read 'waiting on you' or 'moving'", () => {
    const hired = [livePlaneHiredCard({ mission_id: "old-mission-finished-last-month" })];
    const stateReported = hired.some((e) => e.run_state || e.activity);
    assert.equal(stateReported, false, "the live-plane card must not carry a state field");

    const headline = floorHeadline({
      rosterRead: true,
      hiredCount: hired.length,
      stateReported,
      workingCount: hired.filter((e) => ["working", "reviewing"].includes(employeeState(e))).length,
      waitingCount: hired.filter((e) => ["waiting", "blocked"].includes(employeeState(e))).length,
    });

    assert.notEqual(headline, "The floor is waiting on you.", `an unreported state must not read as an instruction: "${headline}"`);
    assert.notEqual(headline, "The floor is moving.", `an unreported state must not read as activity: "${headline}"`);
    assert.notEqual(headline, "The floor is quiet.", `an unreported state must not read as a measured absence: "${headline}"`);
    assert.match(headline, new RegExp(UNKNOWN, "i"), `an unreported floor must say Unknown, not assert a state: "${headline}"`);
  });

  it("NEGATIVE CONTROL — a card that DOES report its state still moves the headline; this is not a blanket lockout", () => {
    const working = { ...livePlaneHiredCard(), activity: "typing", has_evidence: true };
    const hired = [working];
    const stateReported = hired.some((e) => e.run_state || e.activity);
    assert.equal(stateReported, true);
    const headline = floorHeadline({
      rosterRead: true,
      hiredCount: 1,
      stateReported,
      workingCount: hired.filter((e) => ["working", "reviewing"].includes(employeeState(e))).length,
      waitingCount: hired.filter((e) => ["waiting", "blocked"].includes(employeeState(e))).length,
    });
    assert.equal(headline, "The floor is moving.", "a genuinely reported working state must still say so");
  });

  it("no roster read is Unknown, and a read roster with nobody hired is Not staffed — neither degrades to waiting", () => {
    assert.equal(
      floorHeadline({ rosterRead: false, hiredCount: 0, stateReported: false, workingCount: 0, waitingCount: 0 }),
      `The floor is ${UNKNOWN.toLowerCase()}.`,
    );
    assert.equal(
      floorHeadline({ rosterRead: true, hiredCount: 0, stateReported: false, workingCount: 0, waitingCount: 0 }),
      `The floor is ${NOT_STAFFED.toLowerCase()}.`,
    );
  });

  it("the call site derives stateReported from the card's own fields — it is not hardcoded true", () => {
    assert.doesNotMatch(
      src,
      /stateReported:\s*true\b/,
      "stateReported is hardcoded true at the call site — every card would silently pass the guard regardless of what it reported",
    );
    assert.match(
      src,
      /stateReported:\s*hired\.some\(\s*\([^)]*\)\s*=>\s*[\s\S]{0,60}?\.(run_state|activity)/,
      "floorHeadline is no longer called with stateReported derived per-card from run_state/activity",
    );
  });
});

describe("F29 — the hours line does not claim a report that never happened", () => {
  it("live-plane stats (verified_hours null, withheld 0) assert neither a reported nor an unreported measurement, in any window", () => {
    const line = verifiedHoursLine(livePlaneStats());
    assert.doesNotMatch(
      line,
      /report/i,
      `hours line claims something was (or was not) reported, when nothing is ever computed on this plane: "${line}"`,
    );
    assert.doesNotMatch(
      line,
      /window/i,
      `hours line names a time window briefStatsFromMissions does not filter by: "${line}"`,
    );
  });

  it("the count itself still prints — this guard forbids the false claim, not the honest number", () => {
    const line = verifiedHoursLine(livePlaneStats({ completed: 7 }));
    assert.match(line, /^7 completed\./, `the completed count must still lead the line: "${line}"`);
  });

  it("NEGATIVE CONTROL — real verified hours with a named source still print", () => {
    const line = verifiedHoursLine({ completed: 2, verified_hours: 4.5, verified_hours_source: "verdict" });
    assert.match(line, /4\.5h verified/);
  });

  it("NEGATIVE CONTROL — withheld ungraded hours still print their own, different, permitted sentence", () => {
    // This branch legitimately says "reported hours" — a completed mission DID
    // report hours and nothing graded them, which is a real, sourced claim,
    // not the fabricated one F29 forbids. The report/window ban above is
    // scoped to the live-plane (all-null) input only, on purpose.
    const line = verifiedHoursLine({ completed: 2, verified_hours_withheld_ungraded: 3 });
    assert.match(line, /reported hours, nothing graded/);
  });

  it("the call site passes brief?.stats straight through — not a hardcoded or pre-shaped object", () => {
    assert.match(src, /verifiedHoursLine\(brief\?\.stats\)/);
  });
});
