/**
 * A CHECK BELOW A STRICTER CHECK IS DEAD CODE, NOT DEFENCE.
 *
 * `leaseRulesAllowClaim` returned false unless status was exactly "running".
 * The very next statement then checked whether status was one of
 * ["completed", "refused", "failed"] — which is permanently false for any
 * input that cleared the running gate.  The decorative check was removed;
 * this test ensures it does not come back.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(SUPA, "functions/_shared/claim.ts"), "utf8");
const claim = await import(pathToFileURL(join(SUPA, "functions/_shared/claim.ts")).href);

const NOW = Date.parse("2026-09-02T12:00:00.000Z");

const row = (over = {}) => ({
  id: "m1",
  source: "cli",
  kind: "machine_queue",
  status: "running",
  claim_count: 0,
  lease_holder: null,
  leased_at: null,
  ...over,
});

describe("the running gate makes a terminal-status list beneath it unreachable", () => {
  it("leaseRulesAllowClaim does not check a terminal-status list after the running gate", () => {
    const fn = src.slice(src.indexOf("export function leaseRulesAllowClaim"));
    const body = fn.slice(0, fn.indexOf("\nexexport ") || fn.indexOf("\nexport ", 10));
    const runningGateIdx = body.indexOf('!== "running"');
    assert.ok(runningGateIdx >= 0, "running gate not found in leaseRulesAllowClaim");
    const afterGate = body.slice(runningGateIdx);
    assert.doesNotMatch(
      afterGate,
      /\["completed"[^"]*"refused"[^"]*"failed"\]|\["failed"[^"]*"completed"[^"]*"refused"\]/,
      'leaseRulesAllowClaim checks a terminal-status list after the running gate — that branch is unreachable and must be deleted',
    );
  });

  it("the running gate itself still refuses a completed mission", () => {
    assert.equal(
      claim.leaseRulesAllowClaim(row({ status: "completed" }), NOW),
      false,
      "a completed mission must not be claimable",
    );
  });

  it("and a refused mission", () => {
    assert.equal(claim.leaseRulesAllowClaim(row({ status: "refused" }), NOW), false);
  });

  it("and a failed mission", () => {
    assert.equal(claim.leaseRulesAllowClaim(row({ status: "failed" }), NOW), false);
  });

  it("while a running mission with no live lease is allowed through", () => {
    assert.equal(claim.leaseRulesAllowClaim(row(), NOW), true);
  });
});
