/**
 * A RE-CLAIMED MISSION IS GRADED ON ITS OWN CLAIM'S EVIDENCE (F147).
 *
 * A machine_queue mission can hold up to three leases, and `mission_steps` is
 * never cleared between them. `verify` read the newest 400 steps of the whole
 * mission and `decideVerdictRow` took the LAST VerificationVerdict in them, so
 * a verdict written by an earlier claim was graded as the verdict of the claim
 * being closed.
 *
 * Measured before the fix, on the real handlers: claim 1 pushed a PASS
 * (morning syncs steps every 12 s, before close), its close never landed, the
 * lease expired, claim 2 died before verifying and closed "failed". verify
 * answered 200 PASS bound to claim 2's head, `mission_outcomes` — first write
 * wins, never updated — recorded PASS, and the next `advance` closed the
 * objective "achieved" on a mission whose status reads "failed".
 *
 * The boundary is the company's own `SkillsGranted` step, which every claim
 * writes at `max(seq) + 1` with `source: "cloud_claim"` — a source no worker
 * step can carry. Verdicts at or below the last one belong to an earlier claim.
 */
import { before, it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { reclaimedMissionVerdictProbeResults } from "./lib/reclaimed-mission-verdict-probe.mjs";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const vw = await import(pathToFileURL(join(SUPA, "functions/_shared/verdict-write.ts")).href);

const SIGNED_HEAD = Object.freeze({
  keyed: true,
  head_hmac: "a".repeat(32),
  hash: "b".repeat(64),
  seq: 9,
  chain_length: 9,
  chain_ok: true,
});

const grant = (seq) => ({
  id: `g${seq}`, seq, kind: "note", title: "Carrying no skills",
  payload: { stwin_type: "SkillsGranted", source: "cloud_claim", skills: [], employee: true, recorded_by: "cloud_recorded" },
});
const verdict = (seq, word) => ({
  id: `v${seq}`, seq, kind: "verify", title: `Verified ${word}`,
  payload: {
    stwin_type: "VerificationVerdict", verifier: "independent-verifier", verdict: word, passed: word === "PASS",
    results: [{ id: "predicate:tests", status: word, judged: "deterministic" }],
  },
});
const note = (seq, title = `step ${seq}`) => ({ id: `n${seq}`, seq, kind: "note", title, payload: {} });
const head = (seq) => ({ id: `h${seq}`, seq, kind: "ledger_head", title: "Ledger head", payload: { local_head: SIGNED_HEAD, source: "worker_close" } });

const decide = (steps) => vw.decideVerdictRow({
  workspaceId: "ws-1", missionId: "m-1", attempt: 1, head: SIGNED_HEAD, steps,
});

describe("decideVerdictRow reads only the claim being closed", () => {
  it("a PASS written by an earlier claim is not this claim's verdict", () => {
    const d = decide([grant(1), note(2), verdict(3, "PASS"), grant(4), note(5, "Participant died"), head(6)]);
    assert.equal(d.ok, false, `claim 2 wrote no verdict, yet decideVerdictRow answered ${JSON.stringify(d.verdictColumns ?? d)}`);
    assert.equal(d.reason, "verdict_from_an_earlier_claim");
    assert.match(d.error, /earlier claim/);
  });

  it("a FAIL written by an earlier claim is not this claim's verdict either", () => {
    const d = decide([grant(1), verdict(2, "FAIL"), grant(3), note(4), head(5)]);
    assert.equal(d.ok, false, `claim 2 wrote no verdict, yet decideVerdictRow answered ${JSON.stringify(d.verdictColumns ?? d)}`);
    assert.equal(d.reason, "verdict_from_an_earlier_claim");
  });

  it("the current claim's own verdict still decides, whatever an earlier claim said", () => {
    const pass = decide([grant(1), verdict(2, "FAIL"), grant(3), verdict(4, "PASS"), head(5)]);
    assert.equal(pass.ok, true);
    assert.equal(pass.verdictColumns.verdict, "PASS");
    const fail = decide([grant(1), verdict(2, "PASS"), grant(3), verdict(4, "FAIL"), head(5)]);
    assert.equal(fail.ok, true);
    assert.equal(fail.verdictColumns.verdict, "FAIL");
  });

  it("a single claim is graded exactly as before", () => {
    const d = decide([grant(1), note(2), verdict(3, "PASS"), head(4)]);
    assert.equal(d.ok, true);
    assert.equal(d.verdictColumns.verdict, "PASS");
    assert.equal(d.row.passed, true);
  });

  it("a worker cannot plant a claim boundary: a SkillsGranted note with any other source is not one", () => {
    const forged = { ...grant(4), payload: { ...grant(4).payload, source: "cli" } };
    const d = decide([grant(1), verdict(3, "FAIL"), forged, head(5)]);
    assert.equal(d.ok, true, "a forged boundary must not hide the FAIL the claim wrote");
    assert.equal(d.verdictColumns.verdict, "FAIL");
  });

  it("no boundary in the window keeps the old reading, and no verdict at all is still no_independent_evidence", () => {
    const legacy = decide([note(1), verdict(2, "PASS"), head(3)]);
    assert.equal(legacy.ok, true);
    assert.equal(legacy.verdictColumns.verdict, "PASS");
    const none = decide([grant(1), note(2), head(3)]);
    assert.equal(none.ok, false);
    assert.equal(none.reason, "no_independent_evidence");
  });

  it("currentClaimStartSeq names the LAST cloud-written grant step", () => {
    assert.equal(vw.currentClaimStartSeq([grant(1), note(2), grant(7), note(8)]), 7);
    assert.equal(vw.currentClaimStartSeq([note(1)]), null);
    assert.equal(vw.currentClaimStartSeq(null), null);
  });
});

describe("the real report → verify → advance chain on a re-claimed mission", () => {
  let probe;
  before(() => { probe = reclaimedMissionVerdictProbeResults(); });

  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(
      probe.denoAvailable,
      "NOT_MEASURED: deno is not installed, so the real handlers were never run. This is not a pass.",
    );
  });

  it("the harness really re-claimed the mission (claim_count 2) and claim 2 closed as planned", () => {
    if (!probe.denoAvailable) return;
    for (const name of ["stale_pass", "stale_fail", "own_pass"]) {
      const s = probe.results.scenarios[name];
      assert.equal(s.claims.length, 2, name);
      assert.equal(s.claims[1].claim_ok, true, `${name}: claim 2 taken`);
      assert.equal(s.claims[1].claim_count, 2, `${name}: claim_count 2`);
      assert.equal(s.claims[1].close_status, 200, `${name}: claim 2 closed`);
    }
    assert.equal(probe.results.scenarios.stale_pass.claims[1].mission_status, "failed");
  });

  it("claim 1's PASS does not grade claim 2's failed run: no verdict, an ungraded outcome, objective not achieved", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.stale_pass;
    assert.equal(
      s.verify.status, 409,
      `claim 2 ran no verifier and closed failed, yet verify answered ${s.verify.status} ${s.verify.verdict}`
        + ` · verdicts=${JSON.stringify(s.verdict_rows)} outcome=${JSON.stringify(s.outcome_rows)}`
        + ` objective=${s.objective_status_after}`,
    );
    assert.equal(s.verify.reason, "verdict_from_an_earlier_claim");
    assert.deepEqual(s.verdict_rows, []);
    /* CHANGED 2026-09-29 (audit F148), to the correct behaviour: this was
     * `[]`. The stale PASS must not become the outcome (that is F147, still
     * asserted: no verdict row, objective not achieved) — but the mission DID
     * finish, and a finished mission no verifier graded is recorded
     * INCONCLUSIVE, not left out of the ledger. */
    assert.deepEqual(s.outcome_rows, [{ verdict: "INCONCLUSIVE" }]);
    assert.notEqual(s.objective_status_after, "achieved");
  });

  it("claim 1's FAIL does not grade claim 2 either", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.stale_fail;
    assert.equal(s.verify.status, 409, `verify answered ${s.verify.status} ${s.verify.verdict}`);
    assert.equal(s.verify.reason, "verdict_from_an_earlier_claim");
    assert.deepEqual(s.verdict_rows, []);
  });

  it("a re-claim that verified its own work is still graded PASS, and a single claim is unchanged", () => {
    if (!probe.denoAvailable) return;
    for (const name of ["own_pass", "single_pass"]) {
      const s = probe.results.scenarios[name];
      assert.equal(s.verify.status, 200, `${name}: ${JSON.stringify(s.verify)}`);
      assert.equal(s.verify.verdict, "PASS", name);
      assert.deepEqual(s.outcome_rows, [{ verdict: "PASS" }], name);
      assert.equal(s.objective_status_after, "achieved", name);
    }
  });

  it("nothing in the probe touched the real network", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.fetchCalls, 0);
  });
});
