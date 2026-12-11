/**
 * A FOUNDER CAN STOP A MISSION WITHOUT A SERVICE-ROLE WRITE.
 *
 * Found live 2026-08-26 (BACKLOG P0 part C) and still true on HEAD 4835e35
 * (`grep -rn cancel_mission supabase/functions src` → nothing):
 * `cancel_objective`'s answer told the founder to "stop those from Mission
 * Control", and Mission Control had no such control because this plane
 * served no `cancel_mission`. Clearing a zombie mission took a service-role
 * write against the live database — the Governor's job done by hand.
 *
 * This file holds the handler that ends that to the laws that make a stop
 * safe, and it does so on EXECUTED behaviour: the real `workspace/index.ts`
 * and `report/index.ts` handlers, driven by
 * `test/harness/supabase-plane/cancel-mission-probe.mjs` under Deno, with a
 * mission genuinely leased by a machine credential before the founder
 * presses Stop. The source is scanned only for the two things execution
 * cannot show (no verdict write anywhere in the branch; the IAM line).
 *
 *   · owner-only, and a person: a member is refused `owner_only`; the
 *     workspace's own CLI token is refused — a worker stopping the work it
 *     may be running is the worker acting as the Governor (§19).
 *   · workspace-scoped: owner A stopping owner B's mission is 404 and B's
 *     row is untouched.
 *   · a terminal mission is refused 409, and a second stop is 409 with still
 *     exactly one outcome row.
 *   · the lease is RELEASED: lease_holder and leased_at go NULL, and the
 *     worker's old claim token can neither write a step nor close.
 *   · the status word is `failed` — this plane's only founder-stop word
 *     (advance's reap) — said out loud as `status_now`, with the summary
 *     naming who stopped it; a `note` step and an ABANDONED outcome row are
 *     written; NO verdict is written (§21).
 *   · no real network call is made.
 *
 * MUTATION PROOF (done while writing this): with `lease_holder: null` removed
 * from the UPDATE, "the lease is released — the worker cannot keep it" goes
 * red on the probe's own read-back; restored, green.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { cancelMissionProbeResults } from "./lib/cancel-mission-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const SRC = read("functions/workspace/index.ts");

/** The handler body for one action, from its `if` to the next one. */
function branch(action) {
  const start = SRC.indexOf(`if (action === "${action}")`);
  assert.notEqual(start, -1, `no handler for ${action} — the UI's call would 400`);
  const rest = SRC.slice(start + 10);
  const next = rest.indexOf('if (action === "');
  return next === -1 ? rest : rest.slice(0, next);
}

/* Resolved at load, cached: `describe` bodies run at collection time, so a
 * `before` hook would be too late to decide a skip. A missing deno is a loud
 * failure in the first suite below and a quiet return everywhere after. */
const probe = cancelMissionProbeResults();

describe("the action exists on the plane the UI sends it to", () => {
  it("cancel_mission is handled, and the client sends it by that name", () => {
    assert.match(SRC, /if \(action === "cancel_mission"\)/);
    const api = read("../src/lib/os-api.js");
    assert.match(api, /action:\s*"cancel_mission"/);
    assert.match(api, /mission_id:\s*missionId/);
  });

  it("it is named in OWNER_ONLY_WORKSPACE_ACTIONS — a gate whose subject is not in its own list is not a gate", () => {
    const iam = read("functions/_shared/iam.ts");
    const list = iam.match(/OWNER_ONLY_WORKSPACE_ACTIONS = Object\.freeze\(\[([\s\S]*?)\] as const\)/)[1];
    assert.match(list, /"cancel_mission"/);
    const service = iam.match(/SERVICE_TOKEN_OWNER_ACTIONS = Object\.freeze\(\[([\s\S]*?)\] as const\)/)[1];
    assert.doesNotMatch(service, /cancel_mission/, "a service token must not be able to stop the founder's missions");
  });

  it("deno is present, or the executed half of this file proves nothing and says so", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real workspace/index.ts handler was never run. "
      + "This is not a pass — install deno or run this where the edge runtime lives.",
    );
  });
});

describe("refusal shapes — executed", () => {
  it("a member is refused owner_only", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.member.status, 403);
    assert.equal(probe.results.member.body.reason, "owner_only");
  });

  it("the workspace's own machine credential is refused — a worker cannot stop the work it may be running", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.machine.status, 403);
    assert.equal(probe.results.machine.body.reason, "machine_cannot_stop_mission");
  });

  it("no mission_id is 400", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.noMissionId.status, 400);
    assert.match(probe.results.noMissionId.body.error, /mission_id is required/);
  });

  it("another workspace's mission is 404 and its row is untouched", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.otherWorkspace.status, 404);
    assert.equal(probe.results.otherWorkspace.rowAfter.status, "running");
  });

  it("the refusals above changed nothing on the leased mission", () => {
    if (!probe.denoAvailable) return;
    const u = probe.results.untouchedByRefusals;
    assert.equal(u.leaseWasHeldBefore, true, "HARNESS: the fixture mission was never leased, so lease release is unmeasured");
    assert.equal(u.status, "running");
    assert.ok(u.lease_holder, "the lease must still be held after every refusal");
    assert.equal(u.outcomes, 0);
  });
});

describe("the stop itself — executed", () => {
  it("the owner stops their leased mission: 200, was running, status_now failed, said out loud", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.stop;
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.ok, true);
    assert.equal(s.body.was, "running");
    assert.equal(s.body.status_now, "failed");
    assert.equal(s.rowAfter.status, "failed");
    assert.match(s.rowAfter.summary, /Stopped by founder@example\.com/);
    assert.match(s.rowAfter.summary, /wrong repo, start over/, "their reason travels");
  });

  it("their stop is marked by founder_stopped_at, the column advance reads (TECH-DEBT E5)", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.stop;
    assert.ok(s.rowAfter.founder_stopped_at, "the stop wrote no founder_stopped_at — advance would fall back to parsing the sentence");
    assert.equal(s.rowAfter.founder_stopped_at, s.rowAfter.updated_at, "the marker is the stop's own time");
    assert.equal(probe.results.otherWorkspace.rowAfter.founder_stopped_at ?? null, null, "a refused stop marked another company's row");
  });

  it("the lease is released — the worker cannot keep it", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.stop;
    assert.equal(s.body.lease_released, true);
    assert.equal(s.rowAfter.lease_holder, null);
    assert.equal(s.rowAfter.leased_at, null);
    assert.notEqual(probe.results.workerAfterStop.status, 200, "the old claim token wrote a step after the stop");
    assert.notEqual(probe.results.workerCloseAfterStop.status, 200, "the old claim token closed the mission after the stop");
    assert.equal(probe.results.workerCloseAfterStop.rowAfter?.status ?? "failed", "failed");
  });

  it("a note step records who stopped it and why — kind note, never evidence", () => {
    if (!probe.denoAvailable) return;
    const steps = probe.results.stop.steps.filter((x) => x.payload?.source === "founder_stop");
    assert.equal(steps.length, 1);
    assert.equal(steps[0].kind, "note");
    assert.equal(steps[0].payload.stopped_by, "founder@example.com");
    assert.equal(steps[0].payload.reason, "wrong repo, start over");
    assert.equal(steps[0].payload.was_status, "running");
    assert.equal(steps[0].payload.lease_released, true);
    assert.equal(probe.results.stop.body.step_recorded, true);
  });

  it("exactly one mission_outcomes row, ABANDONED, every cost NULL, human_touches counted", () => {
    if (!probe.denoAvailable) return;
    const o = probe.results.stop.outcomes;
    assert.equal(o.length, 1);
    assert.equal(o[0].verdict, "ABANDONED");
    assert.equal(o[0].workflow_kind, "machine_queue");
    assert.equal(o[0].employee_id, probe.results.stop.rowAfter.agent_id);
    for (const c of ["cost_usd", "tokens", "session_seconds", "wall_clock_seconds", "regressions"]) {
      assert.equal(o[0][c], null, c);
    }
    /* `human_touches` is the one column the writer MEASURES (a count over
     * `approvals` for this mission — 20260906123000 keeps it NOT NULL for
     * that reason). No card was ever raised for this mission, so 0 is the
     * measurement, not a default. */
    assert.equal(o[0].human_touches, 0);
    assert.equal(probe.results.stop.body.mission_outcome, "recorded");
  });

  it("NO verdict is written — by execution and by source", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.stop.verdicts, 0);
  });

  it("the note says what was not done: no tool session killed, no verdict", () => {
    if (!probe.denoAvailable) return;
    const note = probe.results.stop.body.note;
    assert.match(note, /not killed from here/);
    assert.match(note, /No verdict was written/);
    assert.match(note, /Recorded as failed/);
  });

  it("a second stop is 409 mission_already_terminal, and there is still exactly one outcome row", () => {
    if (!probe.denoAvailable) return;
    const a = probe.results.stopAgain;
    assert.equal(a.status, 409);
    assert.equal(a.body.reason, "mission_already_terminal");
    assert.equal(a.outcomes, 1);
    assert.equal(a.rowAfter.status, "failed");
  });

  it("nothing in the probe touched the real network", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.fetchCalls, 0);
  });
});

describe("what only the source can show", () => {
  const body = branch("cancel_mission");

  it("the branch never touches verdicts, never writes PASS, never refunds the run", () => {
    assert.doesNotMatch(body, /from\("verdicts"\)/);
    assert.doesNotMatch(body, /"PASS"/);
    assert.doesNotMatch(body, /release_mission_run/);
    assert.doesNotMatch(body, /\.delete\(\)/);
  });

  it("the status word is the plane's existing founder-stop word, not an invented one", () => {
    assert.match(body, /status:\s*"failed"/);
    assert.doesNotMatch(body, /status:\s*"cancelled"/, "cancelled is not in close_mission's vocabulary — a later migration's decision");
    assert.match(body, /lease_holder:\s*null/);
    assert.match(body, /leased_at:\s*null/);
    assert.match(body, /\.in\("status", STOPPABLE\)/, "the race guard: a worker that closed first wins");
  });

  it("every read and write is scoped to the caller's workspace", () => {
    const scoped = body.match(/\.eq\("workspace_id", workspaceId\)/g) || [];
    assert.ok(scoped.length >= 3, `mission read, mission write, step seq read — saw ${scoped.length}`);
    assert.match(body, /workspace_id:\s*workspaceId/, "the step insert carries the tenant key");
  });

  it("cancel_objective's answer now names a control that exists", () => {
    const cancelObjective = branch("cancel_objective");
    assert.match(cancelObjective, /Stop this mission/);
    assert.match(cancelObjective, /cancel_mission/);
    assert.doesNotMatch(cancelObjective, /stop those from Mission Control\./);
  });
});
