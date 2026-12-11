/**
 * A RUNNING MISSION CAN BE WATCHED.
 *
 * `morning` syncs ledger events into `mission_steps` roughly every 12s while
 * Claude works — real titles, real detail, correctly sequenced. Three finished
 * renderers draw a timeline from `detail.steps`. Until 2026-08-16 none of them
 * ever received one, because:
 *
 *   1. `workspace{action:"mission_detail"}` never SELECTed `mission_steps`, so
 *      every mission returned `{mission, verdict, card:{status}}` and
 *      EmployeeDetailView showed "No Runtime steps recorded yet" 100% of the
 *      time in production;
 *   2. both detail views fetched ONCE on mount, so the page a founder opens to
 *      watch the work was frozen from the moment it rendered.
 *
 * It looked alive in local preview only because `src/lib/dev-client.js` returns
 * steps the real plane did not — which is why it went unnoticed.
 *
 * What is NOT proven here: that any of this renders. These are the rules and
 * the query, asserted where they live. The stopwatch measurement (step in
 * Postgres → pixels, target ≤20s) is a live check, not a unit test.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { formatMissionReport } from "../src/lib/employee-work-order.js";
import {
  shouldPollMission,
  missionDetailChanged,
  MISSION_POLL_MS,
  SETTLED_MISSION_STATUSES,
} from "../src/lib/mission-liveness.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("the server hands over the evidence", () => {
  const src = read("supabase/functions/workspace/index.ts");
  const detail = src.slice(src.indexOf('if (action === "mission_detail")'), src.indexOf('if (action === "retire_policy")'));

  it("mission_detail selects mission_steps, scoped and ordered by seq", () => {
    assert.match(detail, /\.from\("mission_steps"\)/, "mission_detail still returns no steps");
    assert.match(detail, /\.eq\("workspace_id", workspaceId\)/, "the step read is not tenant-scoped");
    // Newest first since audit F58, so a cut drops the OLDEST steps and
    // `last_step` is the real last one — then handed on in ledger order.
    assert.match(detail, /\.order\("seq", \{ ascending: false \}\)/, "steps must order by seq, not created_at");
    assert.match(detail, /\.slice\(0, STEP_LIMIT\)\.reverse\(\)/, "the newest-first window must be handed on in ledger order");
  });

  it("a failed step read is UNKNOWN, never an empty timeline", () => {
    // An empty list renders exactly like a mission that did nothing. That is
    // the §38 failure this surface exists to avoid.
    assert.match(detail, /steps: stepsLoaded \? steps : null/);
    assert.match(detail, /steps_loaded/);
    assert.match(detail, /step_count: stepsLoaded \? steps\.length : null/);
  });

  it("truncation is stated rather than implied", () => {
    assert.match(detail, /steps_truncated/);
  });

  it("the os snapshot carries the lease, or nothing can read as working", () => {
    // missionRunState -> leaseIsActive reads exactly these two fields, so
    // without them a mission Claude is actively working on can never render as
    // working. Anchored on the select itself: `const { data: agents` recurs
    // elsewhere in this 2000-line file and sliced to an earlier block.
    const at = src.indexOf("const { data: missionsForJudgment");
    assert.ok(at > 0, "HARNESS: the os missions select was not found");
    const osSel = src.slice(at, at + 600);
    assert.match(osSel, /lease_holder/, "the os select omits lease_holder");
    assert.match(osSel, /leased_at/, "the os select omits leased_at");
  });

  it("evidence is measured only for missions that could still move", () => {
    assert.match(src, /const UNSETTLED = new Set\(/);
    // One read per live mission since audit F211 (a shared capped read cut the
    // long ones): the read is still made only for `liveIds`, one id at a time.
    assert.match(src, /liveIds\.map\([\s\S]{0,200}\.from\("mission_steps"\)[\s\S]{0,300}\.eq\("mission_id", id\)/);
  });

  it("mission cards degrade to null, never to a confident zero", () => {
    const brief = read("supabase/functions/_shared/os-brief-edge.ts");
    assert.match(brief, /step_count: m\.step_count \?\? null/);
    assert.match(brief, /last_step: m\.last_step \?\? null/);
    assert.doesNotMatch(brief, /step_count: m\.step_count \?\? 0/);
  });
});

describe("the browser keeps looking while it could still move", () => {
  it("HARNESS — the rule answers at all", () => {
    assert.equal(typeof shouldPollMission({ status: "running" }), "boolean");
    assert.ok(MISSION_POLL_MS > 0);
  });

  it("polls an unsettled mission", () => {
    for (const status of ["running", "claimed", "verifying", "awaiting_approval"]) {
      assert.equal(shouldPollMission({ status }), true, status);
    }
  });

  it("STOPS the moment it settles — a finished mission is not polled forever", () => {
    for (const status of SETTLED_MISSION_STATUSES) {
      assert.equal(shouldPollMission({ status }), false, status);
    }
    assert.equal(shouldPollMission({ status: "COMPLETED" }), false, "status compare must not be case-bound");
  });

  it("an unknown status is treated as still moving, not as finished", () => {
    // Unknown is UNKNOWN. The safe reading is "might still move": the cost is
    // one extra request, versus a page that silently stopped updating.
    assert.equal(shouldPollMission({ status: "some-future-status" }), true);
    assert.equal(shouldPollMission({}), true);
    assert.equal(shouldPollMission({ status: "" }), true);
    // But no mission at all is nothing to poll.
    assert.equal(shouldPollMission(null), false);
    assert.equal(shouldPollMission(undefined), false);
  });

  it("both detail views actually poll, and clear the interval", () => {
    for (const rel of [
      "src/components/os/views/MissionDetailView.jsx",
      "src/components/os/views/EmployeeDetailView.jsx",
    ]) {
      const v = read(rel);
      assert.match(v, /setInterval\(load, MISSION_POLL_MS\)/, `${rel} does not poll`);
      assert.match(v, /shouldPollMission/, `${rel} never stops polling`);
      assert.match(v, /clearInterval\(timer\)/, `${rel} leaks its interval`);
    }
  });
});

describe("a redraw means something changed", () => {
  const base = { mission: { status: "running" }, steps: [{ seq: 1 }, { seq: 2 }] };

  it("a new step is a change", () => {
    assert.equal(missionDetailChanged(base, { ...base, steps: [{ seq: 1 }, { seq: 2 }, { seq: 3 }] }), true);
  });

  it("an identical payload is not", () => {
    assert.equal(missionDetailChanged(base, { mission: { status: "running" }, steps: [{ seq: 1 }, { seq: 2 }] }), false);
  });

  it("a status move and a new verdict are both changes", () => {
    assert.equal(missionDetailChanged(base, { ...base, mission: { status: "completed" } }), true);
    assert.equal(missionDetailChanged(base, { ...base, verdict: { passed: true } }), true);
  });

  it("cannot-tell is reported as changed, never as nothing happened", () => {
    assert.equal(missionDetailChanged(null, base), true);
    assert.equal(missionDetailChanged(base, { mission: { status: "running" }, steps: null }), true);
  });
});

describe("the chat says what the ledger says", () => {
  const goal = "fix the tax rounding";
  // `...over` first, then mission — the other order lets an override that only
  // sets lease_holder silently drop status and goal.
  const running = (over = {}) => ({ ...over, mission: { status: "running", goal, ...over.mission } });

  it("THE FALSE LIVENESS CLAIM: unclaimed work is queued, not picked up", () => {
    /* `start_machine_mission` inserts the row as `running` at ENQUEUE time,
     * before any worker has seen it. The old line asserted "Claude picked this
     * up on this Mac" within ~5s of typing — even with no worker online, in
     * which case it never would. */
    const r = formatMissionReport(running());
    assert.doesNotMatch(r.text, /picked this up/i, "claimed a machine took work nothing had claimed");
    assert.match(r.text, /queued/i);
    assert.match(r.text, /nothing has claimed it yet/i);
  });

  it("a held lease is what earns the claim", () => {
    const r = formatMissionReport(running({ mission: { lease_holder: "mac-1" } }));
    assert.match(r.text, /picked this up on this Mac/i);
  });

  it("THE FROZEN THREAD: the newest step becomes the line", () => {
    // A 20-minute mission used to produce three chat lines in total.
    const r = formatMissionReport(running({
      mission: { lease_holder: "mac-1" },
      steps: [{ seq: 1, title: "Read invoice.ts" }, { seq: 2, title: "Rounding happens per line" }],
    }));
    assert.match(r.text, /Rounding happens per line/);
    assert.equal(r.seq, 2, "seq must ride along so identical titles still advance the thread");
  });

  it("the thread moves as steps arrive", () => {
    const a = formatMissionReport(running({ steps: [{ seq: 1, title: "Read invoice.ts" }] }));
    const b = formatMissionReport(running({ steps: [{ seq: 1, title: "Read invoice.ts" }, { seq: 2, title: "Wrote 6 lines" }] }));
    assert.notEqual(a.text, b.text, "two different ledger states produced one chat line");
  });

  it("a step with no title falls back, never to an empty line", () => {
    const r = formatMissionReport(running({ mission: { lease_holder: "mac-1" }, steps: [{ seq: 3, title: "  " }] }));
    assert.ok(r.text.trim().length > 0);
    assert.match(r.text, /picked this up|queued/i);
  });

  it("CONTROL: verdicts and terminal states are untouched", () => {
    assert.match(formatMissionReport({ mission: { status: "running", goal }, verdict: { passed: true } }).text, /Verdict on Claude/);
    assert.match(formatMissionReport({ mission: { status: "failed", goal } }).text, /Stopped/);
    assert.match(formatMissionReport({ mission: { status: "completed", goal } }).text, /waiting on verify/);
    assert.equal(formatMissionReport({ mission: { status: "some-unknown", goal } }), null);
  });
});
