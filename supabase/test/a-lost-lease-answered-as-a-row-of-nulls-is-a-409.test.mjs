/**
 * A LOST LEASE ANSWERED AS A ROW OF NULLS IS A 409, NOT `ok: true`.
 *
 * Audit F111. `report` re-checks the claim lease with
 * `claim_mission_heartbeat` at three sites — before a step batch, after it,
 * and before a company map upload — and all three read the answer's
 * TRUTHINESS (`if (!hb)`). Through PostgREST a heartbeat that matched no row
 * is one all-null row, which is truthy, so a worker that had lost the lease was
 * told `{ ok: true }` and a `company_maps` row landed for a mission it no longer
 * held. The claim path (`if (hbErr || !hb?.id)`) was already right.
 *
 * `a-row-of-nulls-is-not-a-yes.test.mjs` guards the joined shape
 * `if (hbErr || !hb)`; these three were split into two `if`s and its pattern
 * never saw them. The last test here closes that gap for the split shape.
 *
 * Executed: the real `report` handler under Deno, on the supabase-fake, with
 * the heartbeat answered in the wire shape. See the probe's header.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { leaseRowOfNullsProbeResults } from "./lib/lease-row-of-nulls-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

let probe;
before(() => { probe = leaseRowOfNullsProbeResults(); });

describe("report refuses a heartbeat that matched no row, whatever shape it arrives in", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "NOT_MEASURED: deno is not installed, so the real handler never ran.");
  });

  it("steps: a lease lost before the batch is a 409 and nothing is written", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.stepsBeforeWrite;
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(String(r.body.error), /claim lease lost/);
    assert.equal(r.stepsWritten, 0);
  });

  it("steps: a lease lost during the batch is a 409 that still names what was written", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.stepsAfterWrite;
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(String(r.body.error), /claim lease lost during step write/);
    assert.equal(r.body.written?.length, 2);
  });

  it("scan_result: a lease lost before the upload is a 409 and no map is stored", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.scanResult;
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(String(r.body.error), /claim lease lost/);
    assert.equal(r.mapsWritten, 0);
  });

  it("nothing in the probe touched the real network", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.fetchCalls, 0);
  });

  it("no heartbeat answer in report is read for truthiness, joined or split", () => {
    const src = readFileSync(join(ROOT, "functions/report/index.ts"), "utf8");
    assert.doesNotMatch(src, /!hb\)/, "a heartbeat guard reads truthiness — a row of nulls passes it");
  });
});
