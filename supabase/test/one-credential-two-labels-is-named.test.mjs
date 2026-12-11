/**
 * ONE CREDENTIAL, TWO LABELS — NAMED, NOT REFUSED.
 *
 * §16 of scripts/local-plane/chain.js established that a worker's own `close`
 * cannot become a Verdict: the cloud demands a separate kind:"verify" step. §17
 * established that the SAME claim token may write both, and the mission passes.
 * Two labels, one party, and nothing on the plane could tell.
 *
 * `verifierCredentialDistinct` tells. It does not refuse — this release only
 * measures — and it is deliberately NOT named "independent": the cloud computes
 * no verdict (stwin does, on the customer's machine), so a field claiming
 * independence would be the §38 fiction on the surface built to end fictions.
 *
 * WHAT MAKES THIS STOP CHECKING, and both are asserted below: a single
 * unstamped step must not launder the comparison into a clean `true`, and an
 * absent verify step must not read as separation.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { verifierCredentialDistinct } from "../functions/_shared/verdict-write.ts";

const step = (kind, principal, seq = 1, source = "cli") => ({
  kind, seq, payload: principal === undefined ? { source } : { principal, source },
});
/** A step the CLOUD wrote — no worker principal, and never will have one. */
const cloudStep = (source, seq = 1) => ({ kind: "note", seq, payload: { source } });

describe("one credential, two labels, is named", () => {
  it("THE §17 CASE: the same credential wrote the work and the verdict", () => {
    const r = verifierCredentialDistinct([
      step("note", "cli:aaaaaaaaaaaaaaaa", 1),
      step("verify", "cli:aaaaaaaaaaaaaaaa", 2),
    ]);
    assert.equal(r.distinct, false);
    assert.equal(r.reason, "verifier_is_the_worker");
  });

  it("two different credentials read as distinct", () => {
    const r = verifierCredentialDistinct([
      step("note", "cli:aaaaaaaaaaaaaaaa", 1),
      step("verify", "svc:bbbbbbbbbbbbbbbb", 2),
    ]);
    assert.equal(r.distinct, true);
    assert.equal(r.reason, "distinct_credentials");
  });

  it("VACUITY 1: one unstamped WORK step cannot launder the comparison", () => {
    /* The defect this repository keeps rediscovering. If an unattributed step
     * were skipped, a worker could omit the field on the step it cared about
     * and be reported separate from itself. */
    const r = verifierCredentialDistinct([
      step("note", "cli:aaaaaaaaaaaaaaaa", 1),
      step("note", undefined, 2),
      step("verify", "svc:bbbbbbbbbbbbbbbb", 3),
    ]);
    assert.equal(r.distinct, null, "an unstamped work step was silently cleared");
    assert.equal(r.reason, "work_step_unattributed");
  });

  it("VACUITY 2: an unstamped VERIFY step is UNKNOWN, never separation", () => {
    const r = verifierCredentialDistinct([
      step("note", "cli:aaaaaaaaaaaaaaaa", 1),
      step("verify", undefined, 2),
    ]);
    assert.equal(r.distinct, null);
    assert.equal(r.reason, "verify_step_unattributed");
  });

  it("no verify step at all is UNKNOWN, not distinct", () => {
    const r = verifierCredentialDistinct([step("note", "cli:aaaaaaaaaaaaaaaa", 1)]);
    assert.equal(r.distinct, null);
    assert.equal(r.reason, "no_verify_step");
  });

  it("a verify step with no work before it is UNKNOWN, and says why", () => {
    /* The branch the 'independent' vacuity note below is about, asserted by
     * name: nothing to compare the verifier against is not separation. */
    const r = verifierCredentialDistinct([step("verify", "cli:aaaaaaaaaaaaaaaa", 1)]);
    assert.equal(r.distinct, null, "a lone verify step was read as separation");
    assert.equal(r.reason, "no_work_steps");
    assert.deepEqual(r.work_principals, []);
  });

  it("empty input is UNKNOWN — absence is never a pass", () => {
    assert.equal(verifierCredentialDistinct([]).distinct, null);
    assert.equal(verifierCredentialDistinct(null).distinct, null);
  });

  it("CLOUD-AUTHORED steps are not work — they never carry a worker principal", () => {
    /* Measured on a real Postgres: a real chain carries source:"cloud_claim" at
     * the claim and source:"cloud_verify" beside the verdict. Counting them as
     * unattributed work made this answer UNKNOWN on every real mission —
     * correct by its own rule, and useless. */
    const r = verifierCredentialDistinct([
      cloudStep("cloud_claim", 1),
      step("note", "cli:aaaaaaaaaaaaaaaa", 2),
      step("verify", "cli:aaaaaaaaaaaaaaaa", 3),
      cloudStep("cloud_verify", 4),
    ]);
    assert.equal(r.distinct, false, "the cloud's own steps blocked the comparison");
    assert.equal(r.reason, "verifier_is_the_worker");
  });

  it("a worker CANNOT hide behind a cloud_ source — the handler overwrites it", () => {
    /* The loophole this exclusion would open if `source` came from the wire. It
     * does not: report/index.ts stamps `source: "cli"` AFTER the payload spread,
     * the same mechanism that makes `principal` unforgeable. This asserts the
     * READER still counts a cli-sourced step as work even if it is unattributed,
     * so the exclusion cannot be reached by anything a worker sends. */
    const r = verifierCredentialDistinct([
      step("note", undefined, 1, "cli"),
      step("verify", "cli:aaaaaaaaaaaaaaaa", 2),
    ]);
    assert.equal(r.distinct, null, "an unattributed cli step was excluded as if the cloud wrote it");
    assert.equal(r.reason, "work_step_unattributed");
  });

  it("the LAST verify step decides, matching storedHeadFromSteps' own rule", () => {
    const r = verifierCredentialDistinct([
      step("note", "cli:aaaaaaaaaaaaaaaa", 1),
      step("verify", "svc:bbbbbbbbbbbbbbbb", 2),
      step("verify", "cli:aaaaaaaaaaaaaaaa", 3),
    ]);
    assert.equal(r.distinct, false, "an earlier distinct verdict masked a later self-graded one");
  });

  it("no field it returns is named 'independent' — on EVERY branch", () => {
    /* The chief's binding correction: this module writes no verdict (stwin does,
     * on the customer's machine), so a field claiming independence would be a
     * claim the cloud cannot support.
     *
     * THE FIRST VERSION OF THIS TEST WAS VACUOUS and a mutation caught it. It
     * asserted over ONE fixture — a lone verify step — which returns early on
     * the `no_work_steps` branch. Adding an `independent` key to the FINAL
     * return therefore left it green: the assertion never reached the object it
     * was written to police. Every branch is enumerated now, including the two
     * that actually compute a result. */
    const branches = [
      [],
      [step("note", "cli:a", 1)],
      [step("verify", "cli:a", 1)],
      [step("verify", undefined, 1)],
      [step("note", undefined, 1), step("verify", "cli:a", 2)],
      [step("note", "cli:a", 1), step("verify", "cli:a", 2)],
      [step("note", "cli:a", 1), step("verify", "svc:b", 2)],
    ];
    for (const steps of branches) {
      const r = verifierCredentialDistinct(steps);
      assert.ok(!Object.keys(r).some((k) => /independent/i.test(k)),
        `a field named independent came back on reason=${r.reason}: ${Object.keys(r).join(", ")}`);
    }
  });
});
