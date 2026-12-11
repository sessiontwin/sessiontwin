/**
 * A SLOW TICK SAYS WHERE ITS TIME WENT, AND DOES NOT WAIT ON ITSELF (LOG-1).
 *
 * Measured on the live plane, 2026-09-28..29 (function logs, read-only):
 *   · `advance` (pg_cron, service token): 553 ticks, p50 ~1.2 s, and four
 *     outliers at 8.2 s, 15.9 s, 19.2 s and 24.8 s — the pg_net caller's
 *     timeout is 30 s.
 *   · `os` (the brief, browser): 410 calls, max 2.3 s. The brief is NOT the
 *     slow action; that suspicion is refuted.
 *   · The one 520 (2026-09-29 20:19:13Z, POST /workspace, 16.9 s) carries no
 *     execution_id, no deployment_id and a Cloudflare text/html body, and no
 *     worker booted for it: it never reached a handler, so no action of ours
 *     ran past a budget there.
 *   · The 15.9 s tick's PostgREST calls, joined by trace id: ~50–160 ms of
 *     database time each, ~0.7–1.0 s apart, ~23 of them in series. The time is
 *     per round trip, and the code multiplied it by making independent reads
 *     wait for each other.
 *
 * What is true now: the six head reads that depend only on the workspace id
 * are in flight together, and every tick writes one `timing: "advance"` line
 * with a number per phase, so the next slow tick names the phase itself.
 *
 * EXECUTED: `test/harness/supabase-plane/advance-head-reads-probe.mjs`, plus
 * the timer module itself. `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("advance-head-reads");

it("control: the tick still starts the one mission it should", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.status, 200);
  assert.equal(R.advanced, 1, JSON.stringify(R));
  assert.equal(R.missions_created, 1);
});

it("the head reads are in flight together, not one after another", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.ok(R.head_overlap >= 5, `only ${R.head_overlap} head reads overlapped the objective-ids read: ${JSON.stringify(R.head_started_before_objectives_ended)}`);
  for (const t of ["agents", "missions", "approvals", "policies"]) {
    assert.ok(R.head_started_before_objectives_ended.includes(t), `${t} waited for the objective-ids read`);
  }
});

it("every tick logs where its time went, phase by phase, ids and numbers only", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  const line = R.phase_line;
  assert.ok(line, "no timing line for advance");
  assert.equal(line.timing, "advance");
  assert.equal(typeof line.ms, "number");
  const names = Object.keys(line.phases || {});
  for (const p of ["head_reads", "objectives", "stall_sweep", "flags", "brain_persist", "twin"]) {
    assert.ok(names.includes(p), `phase ${p} missing from ${JSON.stringify(line.phases)}`);
  }
  for (const [k, v] of Object.entries(line.phases)) {
    assert.ok(Number.isFinite(v) && v >= 0, `phase ${k} is not a duration: ${v}`);
  }
  const sum = Object.values(line.phases).reduce((a, b) => a + b, 0);
  assert.ok(sum <= line.ms + names.length, `phases (${sum}) exceed the tick (${line.ms})`);
  assert.deepEqual(Object.keys(line).sort(), ["fn", "ms", "phases", "timing", "workspace_id"]);
});
