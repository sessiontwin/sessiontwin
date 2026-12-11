/**
 * A FLEET THAT COULD NOT BE STORED NAMES NO COLUMN (F57).
 *
 * When start_fleet_mission's `fleet_streams` insert fails it closes the
 * parent mission as refused. When that close ALSO failed, the 500 carried
 * `parent_refuse_error: <the database's own sentence>` — a column name, a
 * constraint, a piece of the schema — because the message went through a
 * local variable before it reached the response, and the source guard in
 * a-server-failure-names-no-table.test.mjs reads response keys inline only.
 *
 * Now the caller is told the one fact the user can act on, `parent_still_running:
 * true`, and the database's sentence goes to the function log.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

let probe;
before(() => { probe = planeProbeResults("fleet-streams-write-failed"); });

describe("start_fleet_mission when its streams could not be stored — the real handler", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  it("the parent could not be closed either: the caller is told so, and not in the database's words", () => {
    if (!probe.denoAvailable) return;
    const { marker, bothFail } = probe.results;
    assert.equal(bothFail.status, 500, bothFail.text);
    assert.equal(bothFail.body?.reason, "fleet_streams_write_failed");
    assert.ok(!bothFail.text.includes(marker),
      `the database's sentence reached the caller: ${bothFail.text}`);
    assert.equal(bothFail.body?.parent_still_running, true, bothFail.text);
    assert.equal(bothFail.parent_status, "running", "the fixture really left the parent open");
    assert.ok(bothFail.log.some((l) => l.includes(marker)), "the database's sentence reaches the function log");
  });

  it("CONTROL: when the parent does close, nothing says it is still running", () => {
    if (!probe.denoAvailable) return;
    const { marker, streamsOnly } = probe.results;
    assert.equal(streamsOnly.status, 500, streamsOnly.text);
    assert.equal(streamsOnly.parent_status, "refused");
    assert.ok(!streamsOnly.text.includes(marker), streamsOnly.text);
    assert.equal(streamsOnly.body?.parent_still_running, undefined, streamsOnly.text);
  });
});
