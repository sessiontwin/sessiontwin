/**
 * THE SUBSCRIPTION LIST SHOWS WHAT IS FIRING (F247).
 *
 * `department_subscriptions` read the 50 newest rows of ANY status, with no
 * truncation bit. One active subscription followed by 50 newer retired ones
 * listed 50 retired rows and no active one: the screen showed nothing firing
 * while `advance` kept raising cards from it, and the user had no id to retire it
 * with. Active rows now come first, and the reply says `capped` when the
 * list was cut — the shape `founder_rulings` already answers with.
 *
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

let probe;
before(() => { probe = planeProbeResults("department-subscriptions-list"); });

describe("department_subscriptions — the real handler", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  it("an active subscription behind 50 newer retired ones is still listed, and the cut is said", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.retired_50;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.active_id_present, true,
      `the active subscription is missing from the list: ${JSON.stringify(r)}`);
    assert.equal(r.first_status, "active", "what is firing is listed before what was retired");
    assert.equal(r.capped, true, `51 rows listed as ${r.listed} with no truncation bit: ${JSON.stringify(r)}`);
  });

  it("CONTROL: a list that fits lists every row and is not called capped", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.retired_49;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.listed, 50);
    assert.equal(r.active_id_present, true);
    assert.equal(r.capped, false);
  });
});
