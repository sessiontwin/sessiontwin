/**
 * A MAC CAN START PAIRING WHICHEVER WAS DEPLOYED FIRST (register M4).
 *
 * 20260929100000 dropped the five-argument `device_pairing_start` and created
 * a seven-argument one with no defaults, and the Edge began sending seven. The
 * Edge and the migrations are deployed by separate commands, so for as long as
 * one was out and the other not, every `morning connect` answered 500:
 *
 *   new Edge, old plane — measured here before the fix: 500
 *     device_code_start_failed on a plane holding only 20260927120000.
 *   old Edge, new plane — the five-name call has no function to resolve to.
 *     Executed on a real cluster: db-matrices/device-pairing.sql,
 *     `device_pairing_start_old_edge_call`.
 *
 * And the operator hint on a plane with no pairing function named
 * 20260927120000 — a migration that has not held the live definition since
 * 20260929100000. It must name the file that holds the latest one, read from
 * the migrations, so it cannot go stale the same way twice.
 *
 * EXECUTED: `test/harness/supabase-plane/device-code-start-deploy-order-probe.mjs`.
 * `denoAvailable: false` is NOT_MEASURED, said in every assertion.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { planeProbeResults } from "./lib/plane-probe.mjs";
import { latestFunctionDefinition } from "./lib/latest-migration-definition.mjs";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("device-code-start-deploy-order");

it("the control: on a plane with the latest migrations a Mac gets a code, in one call", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.current.status, 200, JSON.stringify(R.current));
  assert.equal(R.current.has_user_code, true);
  assert.equal(R.current.calls.length, 1, "the current plane must not pay for a second call");
  assert.match(R.current.calls[0], /p_source_hash/, "the per-source cap is asked for wherever it exists");
});

it("new Edge, old plane: a Mac still gets a code (the start falls back to the five-argument call)", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.old.status, 200, `every Mac pairing start failed on a plane without 20260929100000: ${JSON.stringify(R.old)}`);
  assert.equal(R.old.has_user_code, true);
  assert.equal(R.old.calls.length, 2, JSON.stringify(R.old.calls));
  assert.doesNotMatch(R.old.calls[1], /p_source_hash|p_max_pending_per_source/);
});

it("no pairing function at all: 500, and the hint names the migration that defines it today", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.none.status, 500, JSON.stringify(R.none));
  assert.equal(R.none.reason, "device_code_start_failed");
  const latest = latestFunctionDefinition(SUPA, "device_pairing_start");
  assert.ok(latest, "HARNESS: no migration defines device_pairing_start");
  const stamp = latest.file.slice(0, 14);
  assert.ok(String(R.none.hint).includes(stamp),
    `the hint names ${R.none.hint} — the live definition is ${latest.file}`);
});
