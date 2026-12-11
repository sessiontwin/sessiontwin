/**
 * A RUN ON THEIR MAC IS JUDGED BY ITS STEPS, NOT BY A LEASE IT NEVER REFRESHES.
 *
 * Live (select-only, 2026-09-30): mission 580f2006 — kind null, source cli,
 * executor cli://claude-code, created and leased 2026-09-02 14:45:29Z, 149
 * steps, the last at 15:09:43Z — has been `running` for 27 days, and no stall
 * card was ever raised. `report` action `start` writes every local run with
 * `kind: null`; the sweep read `.in("kind", LEASED_MISSION_KINDS)`, which is
 * never true for NULL.
 *
 * The first repair (rejected 2026-09-30) widened the read and judged the run
 * by `leased_at`. A local run never refreshes `leased_at` — `step`/`steps`
 * call `claim_mission_heartbeat` only for machine_queue, fleet and scan, and
 * `claim` refuses kind null; live, 0 of 37 kind-null cli missions have a
 * `leased_at` later than their `created_at` — so every `sessiontwin run`
 * longer than an hour would have been reported silent while it was working,
 * and their approval would have ended it mid-run.
 *
 * What is true now: a local run's pulse is its latest `mission_steps` row,
 * the thing `report` writes on every step. Silent past MISSION_STALLED_MS
 * (the longest live gap between two steps is 16 min) → the user is asked; them
 * approval ends it `failed` with the reason and an ABANDONED outcome row, and
 * the summary does not claim no work was recorded. Silence alone ends nothing.
 * A step read that fails decides nothing and says so.
 *
 * EXECUTED: `test/harness/supabase-plane/local-run-pulse-probe.mjs` drives the
 * REAL report handler (start, step, steps) and the REAL workspace advance.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the handlers were never executed — this is not a pass";
const probe = () => planeProbeResults("local-run-pulse");

it("a local run started 3 h ago that is still stepping through report is not asked about", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const a = R.alive;
  assert.deepEqual(a.step_calls, [200, 200, 200, 200], JSON.stringify(a));
  assert.equal(a.kind, null, "the run report started is the kind-null local start");
  assert.equal(a.leased_at_moved, false, "report does not heartbeat a local run — the pulse must come from its steps");
  assert.equal(a.card_raised, false, JSON.stringify(a));
  assert.equal(a.stalled_action, null);
  assert.equal(a.status_after, "running");
});

it("a local run whose last step is 59 minutes old is not asked about", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.quiet_59m.card_raised, false, JSON.stringify(R.quiet_59m));
  assert.equal(R.quiet_59m.status_after, "running");
});

it("a local run whose last step is older than the threshold IS asked about, and not ended", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const s = R.silent;
  assert.equal(s.http, 200);
  assert.equal(s.card_raised, true, JSON.stringify(s));
  assert.equal(s.stalled_action, "escalate");
  assert.equal(s.status_after, "running", "silence alone ends nothing — the user is asked");
  assert.match(s.card_question, /last step/i, "the question names what went quiet: its steps");
});

it("the live 580f2006 shape — 149 steps over 24 min, then 27 days — is asked about", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const l = R.live_580f2006;
  assert.equal(l.steps_written, 149);
  assert.equal(l.kind, null);
  assert.equal(l.card_raised, true, JSON.stringify(l));
  assert.equal(l.stalled_action, "escalate");
  assert.equal(l.status_after, "running");
});

it("with their approval it is ended failed, with the reason and an ABANDONED row — never silently", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const p = R.live_580f2006_approved;
  assert.equal(p.status_after, "failed", JSON.stringify(p));
  assert.equal(p.stalled_action, "reap");
  assert.match(String(p.summary_after), /approved by the founder/);
  assert.match(String(p.summary_after), /without a step/);
  assert.doesNotMatch(String(p.summary_after), /No work was recorded/,
    "149 steps were recorded — the summary may not say none were");
  assert.deepEqual(p.outcome_verdicts, ["ABANDONED"]);
});

it("a step read that fails asks nothing, stops nothing, and says it could not look", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const u = R.unreadable;
  assert.equal(u.card_raised, false, JSON.stringify(u));
  assert.equal(u.status_after, "running");
  assert.equal(u.stalled_action, "unmeasured");
  assert.match(u.stalled_why, /step/i);
});

it("a finished local run is not touched", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.finished.card_raised, false);
  assert.equal(R.finished.status_after, "completed");
});
