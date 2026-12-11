/**
 * A PUBLIC HEALTH ANSWER CARRIES A STATUS, NOT THE PLANE'S COUNTS (D5,
 * COS-SECURITY-2026-10-29).
 *
 * `health` has no auth. Its ok arm handed every stranger plane-wide operational
 * counts summed across all companies: how many missions are stuck running, how
 * long the oldest queued one has waited, how many subscription events are
 * unresolved. No row and no id — but a competitor polling it learns the
 * platform's load and its incidents.
 *
 * Decision (founder delegated, 2026-10-29): a stranger gets a STATUS —
 * `status` ok / degraded / unknown and `status_because`, words from a closed
 * set, decided by the two signals that say whether the plane is serving: the
 * clock (stale past 900 s, uptime.yml's threshold) and missions stuck running.
 * Unresolved subscription events are billing's, not liveness, and are not even
 * a word to a stranger. Plus `tick_age_s`, the age of the plane's own clock, which is not a
 * count of anyone's activity and is the one number `.github/workflows/uptime.yml`
 * reads with no credential. The three counts go only to the plane operator: a
 * bearer equal to the deployment's service-role key. A company's own `stsa_`
 * service token is NOT the operator — these numbers are every company's.
 *
 * Executed on the real handler by `test/harness/supabase-plane/health-probe.mjs`
 * (the `anon_*` states, same rpc answers the operator states get). The
 * observables: whether `stale_running_missions`, `oldest_queued_mission_age_s`
 * and `unresolved_subscription_events` appear in the stranger's text, and
 * whether the status words move when the counts do.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const { denoAvailable, results: R } = planeProbeResults("health");
const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the health handler was never executed — this is not a pass";
const COUNTS = ["oldest_queued_mission_age_s", "stale_running_missions", "unresolved_subscription_events"];
const WORDS = ["clock_stale", "clock_not_measured", "missions_stuck_running", "missions_not_measured", "signals_unavailable"];

describe("the probe asked as a stranger at all", () => {
  it("the anon states exist and answered 200", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    for (const s of ["anon_unmigrated", "anon_measured", "anon_wrong_bearer", "anon_partial", "anon_degraded"]) {
      assert.equal(R[s]?.status, 200, `${s}: ${R[s]?.text}`);
    }
  });
});

describe("a stranger is told a status, never the counts", () => {
  for (const s of ["anon_measured", "anon_wrong_bearer", "anon_partial", "anon_degraded"]) {
    it(`${s}: none of the three plane-wide counts is in the answer`, () => {
      assert.ok(denoAvailable, NOT_MEASURED);
      for (const k of COUNTS) assert.ok(!R[s].text.includes(k), `${s}: ${k} reached a stranger: ${R[s].text}`);
    });
  }

  it("a company's service token is a stranger here, not the operator", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    assert.equal(R.anon_wrong_bearer.body.signals_scope, "public");
  });

  it("the clock's age stays public — the one number the uptime job reads with no credential", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    assert.equal(R.anon_measured.body.signals.tick_age_s, 42);
    assert.equal(R.anon_partial.body.signals.tick_age_s, 5);
  });

  it("measured and quiet: status ok, no words", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const b = R.anon_measured.body;
    assert.equal(b.signals_scope, "public");
    assert.equal(b.status, "ok");
    assert.deepEqual(b.status_because, []);
  });

  it("CONTROL — counts that are bad make the words move: degraded, and why", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const b = R.anon_degraded.body;
    assert.equal(b.status, "degraded");
    assert.deepEqual([...b.status_because].sort(), ["clock_stale", "missions_stuck_running"]);
  });

  it("a signal that was not measured is unknown, never ok (§38)", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    assert.equal(R.anon_partial.body.status, "unknown");
    assert.deepEqual(R.anon_partial.body.status_because, ["missions_not_measured"]);
    assert.equal(R.anon_unmigrated.body.status, "unknown");
    assert.deepEqual(R.anon_unmigrated.body.status_because, ["signals_unavailable"]);
    assert.equal(R.anon_unmigrated.body.signals, null);
  });

  it("every status word is from the closed set", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    for (const s of ["anon_unmigrated", "anon_measured", "anon_partial", "anon_degraded"]) {
      for (const w of R[s].body.status_because) assert.ok(WORDS.includes(w), `${s}: ${w}`);
    }
  });
});

describe("the operator still gets every count", () => {
  it("the service-role bearer is answered with the four signals and signals_scope operator", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const b = R.measured.body;
    assert.equal(b.signals_scope, "operator");
    assert.equal(b.signals.stale_running_missions, 0);
    assert.equal(b.signals.oldest_queued_mission_age_s, 610);
    assert.equal(b.signals.unresolved_subscription_events, 2);
  });
});
