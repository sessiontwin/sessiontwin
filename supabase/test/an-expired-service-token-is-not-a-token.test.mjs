/**
 * AN EXPIRED SERVICE TOKEN IS NOT A TOKEN.
 *
 * `resolveAuth` (`_shared/auth.ts`) finds an `stsa_` bearer's
 * `service_tokens` row by digest and refuses it when `expires_at` has passed:
 * "Unauthorized — service token expired", a 401. That comparison is the only
 * thing that makes a service token's lifetime mean anything, and until this
 * file nothing executed it — a refactor of the lookup could drop it with every
 * gate green, and a machine credential minted for a day would work forever.
 *
 * Driven through the real `workspace` handler under Deno (see
 * `test/harness/supabase-plane/expired-service-token-probe.mjs`): one row
 * expired a minute ago, a control that expires in an hour, both granted
 * `workspace:read`, both presented to the same read action. Only the expiry
 * differs, so a control that is refused too would mean the refusal came from
 * somewhere else, and the test says so. `denoAvailable: false` is
 * NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

let probe;
before(() => { probe = planeProbeResults("expired-service-token"); });

describe("service-token expiry — the real workspace handler", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable,
      "NOT_MEASURED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  it("the seeded rows straddle now: one expired a minute ago, the control has not expired", () => {
    if (!probe.denoAvailable) return;
    const { seeded } = probe.results;
    assert.ok(Date.parse(seeded.expired) < Date.parse(seeded.control), JSON.stringify(seeded));
  });

  it("a token whose expires_at has passed is a 401 that says it expired", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.expired;
    assert.equal(r.status, 401, `an expired service token was honoured: ${JSON.stringify(r)}`);
    assert.match(String(r.error), /service token expired/, JSON.stringify(r));
    assert.deepEqual(r.keys, ["error"], "a refused credential gets the refusal and nothing of the company");
  });

  it("control — the same read with a token that has not expired is answered", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.control;
    assert.equal(r.status, 200, `the unexpired control was refused, so the expired arm proves nothing: ${JSON.stringify(r)}`);
    assert.doesNotMatch(String(r.error ?? ""), /expired/);
    assert.ok(r.keys.includes("environments"), JSON.stringify(r));
  });

  it("an unknown token is refused as unknown, not as expired — the two refusals are distinct", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.unknown;
    assert.equal(r.status, 401, JSON.stringify(r));
    assert.match(String(r.error), /unknown service token/, JSON.stringify(r));
  });

  it("nothing in the probe touched the real network", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.fetchCalls, 0);
  });
});
