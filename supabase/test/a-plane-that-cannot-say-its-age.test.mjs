/**
 * A PLANE THAT CANNOT SAY ITS AGE SAYS UNKNOWN — NOT ZERO.
 *
 * `/health` was two facts: one row came back, and which build answered. A
 * clock that stopped at 03:00, a mission unclaimed since yesterday, a worker
 * dead on a lease, a cancellation this plane could not apply — all
 * invisible under a green /health. Since 2026-09-17 the ok arm carries four
 * signals from `public.health_signals()` (20260917110000), and the rule this
 * file holds is §38's: each is NULL when it could not be read, named in
 * `absent_because`, and never a 0 standing in for a read that did not
 * happen.
 *
 * EXECUTED on the real handler: `test/harness/supabase-plane/health-probe.mjs`
 * runs `health/index.ts` under Deno with `Deno.serve` intercepted and the
 * fake client, in four states of the rpc. `denoAvailable: false` is
 * NOT_MEASURED for every executed case below, said in each assertion — never
 * a quiet pass. The function itself is proven on a real cluster by
 * `supabase/test/db-matrices/money-ledgers-and-health-signals.sql`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const HEALTH = read("functions/health/index.ts");
const MIGRATION = "20260917110000_a_plane_that_cannot_say_its_age_says_unknown.sql";
const SQL = read(`migrations/${MIGRATION}`);
const CLAIM = read("functions/_shared/claim.ts");

const SIGNALS = ["tick_age_s", "oldest_queued_mission_age_s", "stale_running_missions", "unresolved_subscription_events"];
const { denoAvailable, results: R } = planeProbeResults("health");
const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the health handler was never executed — this is not a pass";

describe("executed: the four signals on the real handler", () => {
  it("without the migration the whole object is null and says why — the tip today", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const { status, body } = R.unmigrated;
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.signals, null);
    assert.equal(body.signals_absent_because, "health_signals_unavailable");
  });

  it("measured numbers pass through, and a count of zero is a zero", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const { body } = R.measured;
    assert.equal(body.signals_absent_because, null);
    assert.equal(body.signals.tick_age_s, 42);
    assert.equal(body.signals.oldest_queued_mission_age_s, 610);
    assert.equal(body.signals.stale_running_missions, 0, "a measured zero is a measurement");
    assert.equal(body.signals.unresolved_subscription_events, 2);
    assert.deepEqual(body.signals.absent_because, {});
  });

  it("a partial answer keeps each absence named and coerces nothing to 0", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const { body } = R.partial;
    assert.equal(body.signals.tick_age_s, 5);
    assert.equal(body.signals.oldest_queued_mission_age_s, null);
    assert.equal(body.signals.absent_because.oldest_queued_mission_age_s, "no_queued_mission");
    assert.equal(body.signals.stale_running_missions, null);
    assert.equal(body.signals.absent_because.stale_running_missions, "not_in_answer");
    assert.equal(body.signals.unresolved_subscription_events, null);
    assert.equal(body.signals.absent_because.unresolved_subscription_events, "not_in_answer");
    for (const k of SIGNALS) assert.notEqual(body.signals[k], 0, `${k} must not become 0`);
  });

  it("an rpc that answers garbage is the same UNKNOWN as no rpc", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    assert.equal(R.garbage.body.signals, null);
    assert.equal(R.garbage.body.signals_absent_because, "health_signals_unavailable");
  });

  it("nothing per-tenant reaches the anonymous caller in any state, and no network was touched", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    for (const state of ["unmigrated", "measured", "partial", "garbage"]) {
      const text = R[state].text;
      assert.ok(!/leak-canary|Leak Canary|example\.com/.test(text), `${state}: tenant text leaked`);
      assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(text), `${state}: an id leaked`);
      const reasons = [...text.matchAll(/"reason":"([a-z_]+)"/g)].map((m) => m[1]);
      for (const r of reasons) assert.ok(["db_unreachable", "control_plane_unconfigured", "health_check_threw"].includes(r), r);
    }
    assert.equal(R.fetchCalls, 0);
  });
});

describe("the function and the handler, by source", () => {
  it("the handler calls the rpc and maps only the four named keys", () => {
    assert.match(HEALTH, /sr\.rpc\("health_signals"\)/);
    for (const k of SIGNALS) assert.match(HEALTH, new RegExp(`"${k}"`));
    assert.match(HEALTH, /absent\[k\] = typeof why\[k\] === "string" \? why\[k\] as string : "not_in_answer"/);
    // Not `??`: `null ?? word` is the word, and that reported every measured
    // answer as unavailable on this file's first executed run.
    assert.match(HEALTH, /signals_absent_because: signals \? signals\.absent_because : "health_signals_unavailable"/);
    assert.doesNotMatch(HEALTH, /absent_because \?\? "health_signals_unavailable"/);
    // The signals are read only on the arm where the liveness select succeeded.
    assert.match(HEALTH, /const signals = error \? null : await readHealthSignals\(sr\)/);
    // No tenant-table chain was added to a file the scanner watches.
    assert.doesNotMatch(HEALTH, /\.from\("(missions|stripe_events)"\)/);
  });

  it("the migration computes each signal in its own exception block and never defaults to 0", () => {
    assert.match(SQL, /create or replace function public\.health_signals\(\)/);
    assert.match(SQL, /security definer\s+set search_path = ''/);
    assert.match(SQL, /revoke all on function public\.health_signals\(\) from public, anon, authenticated/);
    assert.match(SQL, /grant execute on function public\.health_signals\(\) to service_role/);
    const blocks = SQL.match(/exception when others then/g) || [];
    assert.equal(blocks.length, 4, "one exception block per signal");
    for (const k of SIGNALS) {
      assert.match(SQL, new RegExp(`jsonb_build_object\\('${k}', null\\)`), `${k} has a NULL arm`);
      assert.match(SQL, new RegExp(`jsonb_build_object\\('${k}', 'read_failed'\\)`), `${k} names read_failed`);
    }
    assert.match(SQL, /'no_workspace_has_ticked'/);
    assert.match(SQL, /'no_queued_mission'/);
    assert.doesNotMatch(SQL.replace(/^--.*$/gm, ""), /coalesce\([^)]*,\s*0\)/i, "no coalesce to 0");
  });

  it("the stale-lease window is the claim TTL, not a second number", () => {
    const m = /MACHINE_CLAIM_TTL_MS = (\d+) \* 60 \* 1000/.exec(CLAIM);
    assert.ok(m, "MACHINE_CLAIM_TTL_MS is no longer written as N * 60 * 1000");
    assert.match(SQL, new RegExp(`interval '${m[1]} minutes'`));
  });

  it("the migration sorts after the tables it reads", () => {
    for (const dep of ["20260812190000_control_plane.sql", "20260812194500_steps_and_advance.sql", "20260917100000_a_payment_is_redeemed_once_and_a_key_names_its_company.sql"]) {
      assert.ok(dep < MIGRATION, `${MIGRATION} must sort after ${dep}`);
    }
  });
});
