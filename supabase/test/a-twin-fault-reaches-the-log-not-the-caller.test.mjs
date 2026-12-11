/**
 * A TWIN FAULT REACHES THE FUNCTION LOG, NOT THE CALLER (register W7).
 *
 * `advance` returns `twin: twinReport` to the browser, a member, the cron's
 * service token and a Mac's CLI token alike. Measured 2026-09-29: at sixteen
 * fault sites in the Twin's ADMIT / FOLD / PROPOSE / replay steps the report
 * carried the database's own sentence (`permission denied for relation
 * public.…`), in shapes the `RAW_DETAIL` source regex does not match —
 * `twinReport.x = String(err.message)`, a template that joins `${e.message}`,
 * and the `why` of an admit or propose refusal. None of those sentences was
 * logged, so the one copy of the detail went to the caller.
 *
 * Behaviour, not spelling: `test/harness/supabase-plane/twin-fault-marker-probe.mjs`
 * drives the real handler and fails one Twin query per arm with a unique
 * marker. Every arm must (1) actually reach its field — so an arm whose fault
 * never fired cannot pass by saying nothing — (2) keep the marker out of the
 * response, and (3) put the marker in the log.
 *
 * `denoAvailable: false` is NOT_MEASURED, said in every assertion.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("twin-fault-marker");

const ARMS = [
  "admit_read_error", "admit_read_throw",
  "admit_refused_read_error", "admit_refused_read_throw",
  "objective_create_error", "link_write_error",
  "fold_read_error", "snapshot_read_error", "snapshot_write_error", "fold_throw",
  "replay_read_error", "replay_read_throw", "replay_asked_read_error",
  "subscriptions_read_error", "propose_throw", "card_insert_error",
];

it("HARNESS: the probe measured every arm this file grades, and no other", () => {
  const { denoAvailable, results } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.deepEqual(Object.keys(results).sort(), [...ARMS].sort());
});

for (const arm of ARMS) {
  it(`${arm}: the fault is reported, in the repository's words, and its detail is logged`, () => {
    const { denoAvailable, results } = probe();
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = results[arm];
    assert.equal(r.status, 200, `the tick goes on; the Twin step reports: ${JSON.stringify(r)}`);
    assert.ok(r.field, `the fault never reached its report field — this arm measured nothing: ${JSON.stringify(r)}`);
    assert.equal(r.marker_in_body, false, `the database's sentence reached the caller: ${r.field}`);
    assert.equal(r.marker_in_log, true, "the database's sentence reached no log — the detail was lost, not kept");
  });
}
