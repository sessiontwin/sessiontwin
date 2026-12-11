/**
 * A PASS THE WORKER GRADED ITSELF IS NOT "VERIFIED" (audit v2 2026-10-20, F4).
 *
 * The finding, re-measured on this branch before the fix: any holder of a
 * mission's claim token could POST a `kind:"verify"` step naming verifier
 * `independent-verifier` with a cited PASS, `verify` recorded it, and every
 * founder surface counted it as independent evidence — `company_state`'s
 * mission card read `verified: true`, `verified_line: "PASS"`. The same
 * handler had already computed that the verdict's credential WAS the worker's
 * (`verifier_credential.distinct_from_worker: false`) and reported
 * `enforced: false` beside it. A verifier name is a string; any credential
 * can type it.
 *
 * THE RULE NOW. A PASS counts as independently verified only when the plane
 * can show it: the verdict step was written by a credential distinct from
 * every credential that wrote the work, or the row's ledger head is one the
 * plane authenticated (`head_authenticated`, false on every row today — no
 * head key exists). Anything else is WORKER-ATTESTED: the row keeps the word
 * PASS — the honest flow (one `morning` token for work and verdict) is not
 * refused — but it is stored `attestation: "worker_attested"` and no surface
 * calls it verified.
 *
 * THE DISTINGUISHING OBSERVABLE: for the worker's-own-credential scenario,
 * `card.verified` is `true` before the fix and `false` after; for the
 * distinct-credential scenario it is `true` on both sides.
 *
 * WHAT MAKES THIS STOP BEING A CHECK (rule 11), and each is asserted: a row
 * with no attestation (a legacy row, or a plane whose migration has not been
 * applied) must not read as verified; nor may a mis-cased or unknown word; nor
 * may a later, non-evidence verify-kind step from another credential lend its
 * separation to a verdict the worker wrote.
 */
import { before, it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = join(SUPA, "..");
const vw = await import(pathToFileURL(join(SUPA, "functions/_shared/verdict-write.ts")).href);
const seat = await import(pathToFileURL(join(SUPA, "functions/_shared/hosted-worker-token.ts")).href);
const iam = await import(pathToFileURL(join(SUPA, "functions/_shared/iam.ts")).href);
const brief = await import(pathToFileURL(join(SUPA, "functions/_shared/os-brief-edge.ts")).href);
const overnight = await import(pathToFileURL(join(REPO_ROOT, "src/lib/brief-overnight.js")).href);
const presentation = await import(pathToFileURL(join(REPO_ROOT, "src/lib/os-presentation.js")).href);
const fq = await import(pathToFileURL(join(SUPA, "functions/_shared/founder-query-edge.ts")).href);
const observe = await import(pathToFileURL(join(SUPA, "functions/_shared/super-agent-observe-edge.ts")).href);
const twin = await import(pathToFileURL(join(SUPA, "functions/_shared/twin-fold.ts")).href);
const contextPack = await import(pathToFileURL(join(SUPA, "functions/_shared/context-pack.ts")).href);
const { separateCheckerClaim } = await import(pathToFileURL(join(REPO_ROOT, "test/claims-a-separate-checker.js")).href);

const WORKER = "cli:aaaaaaaaaaaaaaaa";
const VERIFIER = "svc:bbbbbbbbbbbbbbbb";
const SIGNED_HEAD = Object.freeze({
  keyed: true, head_hmac: "a".repeat(32), hash: "b".repeat(64), seq: 9, chain_length: 9, chain_ok: true,
});

const work = (seq, principal = WORKER) => ({
  id: `w${seq}`, seq, kind: "note", title: `step ${seq}`, payload: { source: "cli", principal },
});
/* `role` is the `principal_role` `report` stamps beside `principal`
 * (`credentialRoleForAuth`): "workspace_machine" for a CLI token,
 * "hosted_worker" for a hosted worker's token, "service" for any other.
 * `canClaim` is `principal_can_claim_leases` (`credentialCanClaimLeases`),
 * stamped the same way. A `service` seat defaults to `false` — the only
 * service credential that may vouch, a verifier minted without
 * `mission:claim_lease` — so each test below reaches the rule it names. */
const verdictStep = (seq, principal, role = undefined, verifier = "independent-verifier", canClaim = role === "service" ? false : undefined) => ({
  id: `v${seq}`, seq, kind: "verify", title: "Verified PASS",
  payload: {
    stwin_type: "VerificationVerdict", verifier, verdict: "PASS", passed: true,
    results: [{ id: "predicate:tests", status: "PASS", judged: "deterministic" }],
    source: "cli", principal, ...(role === undefined ? {} : { principal_role: role }),
    ...(canClaim === undefined ? {} : { principal_can_claim_leases: canClaim }),
  },
});
const decide = (steps, stepsTruncated = false) => vw.decideVerdictRow({
  workspaceId: "ws-1", missionId: "m-1", attempt: 1, head: SIGNED_HEAD, steps, stepsTruncated,
});

describe("decideVerdictRow says whose credential vouches for the verdict", () => {
  it("the forgery: the worker's own credential names `independent-verifier` — PASS, but worker-attested", () => {
    const d = decide([work(1), work(2), verdictStep(3, WORKER)]);
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(d.verdictColumns.verdict, "PASS", "the honest one-token flow must still be recorded, not refused");
    assert.equal(d.attestation, "worker_attested");
    assert.equal(d.credential.reason, "verifier_is_the_worker");
  });

  it("a distinct credential's verdict is attested by that credential", () => {
    const d = decide([work(1), work(2), verdictStep(3, VERIFIER, "service")]);
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(d.attestation, "distinct_credential");
  });

  it("a second token of the same Mac (a re-pair mid-run) is still the worker", () => {
    /* The verifier's attack on the first fix, measured on the real handlers:
     * work by CLI token A, verdict by CLI token B after a re-pair — two labels,
     * one machine — read as distinct_credential. */
    const d = decide([work(1), work(2), verdictStep(3, "cli:cccccccccccccccc", "workspace_machine")]);
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(d.credential.distinct, true, "precondition: the two token labels do differ");
    assert.equal(d.attestation, "worker_attested");
    assert.equal(d.attestation_reason, "verifier_is_a_worker_seat");
  });

  it("the seat alone is not separation: a `service` credential that also wrote work is the worker", () => {
    /* The verifier's M05 on dae1ab6: with the token comparison disabled, every
     * test stayed green, because each one that reached it was also stopped by
     * the seat. Here the seat CLEARS — only "wrote none of the work" stands. */
    const d = decide([work(1), work(2, VERIFIER), verdictStep(3, VERIFIER, "service")]);
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(d.verifier_role, "service", "precondition: the seat is the one that may vouch");
    assert.equal(d.credential.distinct, false);
    assert.equal(d.attestation, "worker_attested");
    assert.equal(d.attestation_reason, "verifier_is_the_worker");
  });

  it("RULE 11: a `service` seat cannot clear unattributed work, or a chain with no work to compare", () => {
    const unstamped = { id: "u1", seq: 1, kind: "note", title: "unstamped", payload: { source: "cli" } };
    const a = decide([unstamped, work(2), verdictStep(3, VERIFIER, "service")]);
    assert.equal(a.attestation, "worker_attested", "one unstamped work step laundered the comparison");
    assert.equal(a.attestation_reason, "work_step_unattributed");
    const b = decide([verdictStep(1, VERIFIER, "service")]);
    assert.equal(b.attestation, "worker_attested", "a verdict with no work behind it read as separation");
    assert.equal(b.attestation_reason, "no_work_steps");
  });

  it("a hosted worker's token is a worker credential, never a separate verifier", () => {
    const d = decide([work(1), work(2), verdictStep(3, "svc:dddddddddddddddd", "hosted_worker")]);
    assert.equal(d.attestation, "worker_attested");
    assert.equal(d.attestation_reason, "verifier_is_a_worker_seat");
  });

  it("RULE 11: a verdict step with no seat, or a seat outside the vocabulary, is worker-attested", () => {
    for (const role of [undefined, null, "", "SERVICE", "verifier", 1]) {
      const d = decide([work(1), verdictStep(2, VERIFIER, role)]);
      assert.equal(d.attestation, "worker_attested", `seat ${JSON.stringify(role)} read as separation`);
      assert.equal(d.attestation_reason, "verifier_seat_unknown");
    }
  });

  it("RULE 11: a chain read through a full window cannot clear the comparison", () => {
    const d = decide([work(1), verdictStep(2, VERIFIER, "service")], true);
    assert.equal(d.verdictColumns.verdict, "PASS");
    assert.equal(d.attestation, "worker_attested");
    assert.equal(d.attestation_reason, "steps_truncated");
  });

  it("a named verdict seq with no verify step behind it is UNKNOWN, never the last verify step", () => {
    const steps = [work(1), verdictStep(2, VERIFIER, "service")];
    const r = vw.verifierCredentialDistinct(steps, { verdictSeq: 7 });
    assert.equal(r.distinct, null, "a missing decisive step fell back to another verify step");
    assert.equal(r.reason, "no_verify_step");
    assert.equal(vw.verdictAttestation(steps, 7).attestation, "worker_attested");
    assert.equal(vw.verdictAttestation(steps, 2).attestation, "distinct_credential", "control");
  });

  it("the seat is read off the credential, never the wire: one word per kind of token", () => {
    assert.equal(seat.credentialRoleForAuth({ mode: "cli_token" }), "workspace_machine");
    assert.equal(seat.credentialRoleForAuth({ mode: "service_token", tokenPurpose: "hosted_worker" }), "hosted_worker");
    assert.equal(seat.credentialRoleForAuth({ mode: "service_token", tokenPurpose: null }), "service");
    assert.equal(seat.credentialRoleForAuth({ mode: "service_token" }), "service");
    assert.equal(seat.credentialRoleForAuth({ mode: "service_token", tokenPurpose: "something_new" }), null);
    assert.equal(seat.credentialRoleForAuth({ mode: "user_jwt" }), null);
    assert.equal(seat.credentialRoleForAuth(null), null);
  });

  /* ENFORCED, NOT DOCUMENTED (the verifier's point on 2495f05): the `service`
   * seat rested on an operator never leaving a purpose-less token carrying
   * `mission:claim_lease` where the worker can read it. The plane cannot see
   * where a token lives, but it can see what the token may do: a credential
   * that can claim a lease can do everything a worker does, so it never
   * vouches, wherever it lives. */
  it("a `service` seat that can claim a lease cannot vouch — and only a stamped `false` clears it", () => {
    for (const canClaim of [true, undefined, null, "false", 0, "no"]) {
      const steps = [work(1), work(2), {
        ...verdictStep(3, VERIFIER, "service"),
        payload: (() => {
          const p = { ...verdictStep(3, VERIFIER, "service").payload };
          if (canClaim === undefined) delete p.principal_can_claim_leases;
          else p.principal_can_claim_leases = canClaim;
          return p;
        })(),
      }];
      const d = decide(steps);
      assert.equal(d.ok, true, JSON.stringify(d));
      assert.equal(d.credential.distinct, true, "precondition: the verifier wrote none of the work");
      assert.equal(d.verifier_role, "service", "precondition: the seat clears");
      assert.equal(d.attestation, "worker_attested", `principal_can_claim_leases ${JSON.stringify(canClaim)} read as separation`);
      assert.equal(d.attestation_reason, "verifier_can_claim_leases");
    }
    assert.equal(decide([work(1), work(2), verdictStep(3, VERIFIER, "service", undefined, false)]).attestation,
      "distinct_credential", "control: a verifier that cannot claim a lease");
  });

  it("whether a credential can claim a lease is read off the credential, by the gate's own rule", () => {
    const svc = (scopes, tokenPurpose = null) => ({ mode: "service_token", scopes, tokenPurpose });
    assert.equal(iam.credentialCanClaimLeases({ mode: "cli_token" }), true);
    assert.equal(iam.credentialCanClaimLeases(svc(["mission:claim_lease", "mission:answer"])), true);
    assert.equal(iam.credentialCanClaimLeases(svc(["mission:claim_lease", "mission:answer"], "hosted_worker")), true);
    assert.equal(iam.credentialCanClaimLeases(svc(["mission:answer"])), false);
    assert.equal(iam.credentialCanClaimLeases(svc(["mission:answer", "mission:claim_lease "])), false, "a padded word is not the scope, as requireScope reads it");
    assert.equal(iam.credentialCanClaimLeases(svc(undefined)), false, "a row with no scopes is refused claim_lease by requireScope");
    assert.equal(iam.credentialCanClaimLeases({ mode: "user_jwt" }), null);
    assert.equal(iam.credentialCanClaimLeases(null), null);
  });

  it("UNKNOWN is never separation: an unattributed verdict step is worker-attested", () => {
    const d = decide([work(1), verdictStep(2, undefined)]);
    assert.equal(d.ok, true);
    assert.equal(d.attestation, "worker_attested");
  });

  /* A VERDICT VOUCHES FOR WHAT IT SAW, AND NOTHING WRITTEN AFTER IT.
   *
   * The verifier's attack on 2495f05, confirmed on the real handlers: the
   * service token writes the PASS verify step, the worker's own token then
   * writes more work in the same claim, closes, and `verify` recorded
   * `distinct_credential` — a separate party's PASS over work it never saw.
   * Here the seat clears and the tokens are distinct, so the order is the only
   * thing standing. */
  const headCitation = (seq, principal = WORKER) => ({
    id: `h${seq}`, seq, kind: "ledger_head", title: "Bound ledger head cited on close",
    payload: { local_head: SIGNED_HEAD, source: "worker_close", principal },
  });

  it("work written after a distinct credential's PASS is not covered by it", () => {
    const d = decide([work(1), work(2), verdictStep(3, VERIFIER, "service"), work(4)]);
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(d.verdictColumns.verdict, "PASS", "the verdict word is not this rule's to change");
    assert.equal(d.verifier_role, "service", "precondition: the seat is the one that may vouch");
    assert.equal(d.credential.distinct, true, "precondition: the verifier wrote none of the work");
    assert.equal(d.attestation, "worker_attested", "a separate party's PASS was stretched over work it never saw");
    assert.equal(d.attestation_reason, "work_after_verdict");
  });

  it("CONTROL: the close's own head citation after the verdict is not work, and the PASS stays distinct", () => {
    /* `report` close writes `kind:"ledger_head"`, `source:"worker_close"` at
     * max(seq)+1 — after the verdict on every real chain. Counting it as work
     * would make every distinct-credential PASS worker-attested. */
    const d = decide([work(1), work(2), verdictStep(3, VERIFIER, "service"), headCitation(4)]);
    assert.equal(d.attestation, "distinct_credential", JSON.stringify(d));
  });

  it("CONTROL: a step the cloud wrote after the verdict is not the worker's, and the PASS stays distinct", () => {
    /* `verify` and the claim write `cloud_*` steps; the step path stamps
     * `source:"cli"` after the spread, so no worker can write one. */
    const cloud = { id: "c4", seq: 4, kind: "note", title: "cloud", payload: { source: "cloud_verify" } };
    const d = decide([work(1), work(2), verdictStep(3, VERIFIER, "service"), cloud, headCitation(5)]);
    assert.equal(d.attestation, "distinct_credential", JSON.stringify(d));
  });

  it("RULE 11: work after the verdict cannot hide by its kind, its source, or a seq that cannot be ordered", () => {
    const base = [work(1), work(2), verdictStep(3, VERIFIER, "service")];
    const cases = {
      /* The step path stamps `source:"cli"` after the spread, so a worker's
       * own `ledger_head` step is never the close's citation. */
      "a ledger_head the worker wrote through `steps`": {
        ...headCitation(4), payload: { ...headCitation(4).payload, source: "cli" },
      },
      /* Work reported under the evidence kind is still work when it is not the
       * verdict the row was read from. */
      "a verify-kind step that is not the verdict": {
        id: "n4", seq: 4, kind: "verify", title: "kept editing", payload: { stwin_type: "Note", source: "cli", principal: WORKER },
      },
      /* `unique (mission_id, seq)` makes this unreachable on a plane that has
       * the key; where it does not, a step sharing the verdict's seq cannot be
       * shown to precede it. */
      "a work step at the verdict's own seq": work(3),
      "a work step with no seq": { ...work(4), seq: undefined },
      "a work step whose seq is null": { ...work(4), seq: null },
      "a work step whose seq is not a number": { ...work(4), seq: "later" },
    };
    for (const [name, step] of Object.entries(cases)) {
      const d = decide([...base, step]);
      assert.equal(d.ok, true, `${name}: ${JSON.stringify(d)}`);
      assert.equal(d.attestation, "worker_attested", `${name} let the PASS cover it`);
      assert.equal(d.attestation_reason, "work_after_verdict", name);
    }
    assert.equal(decide(base).attestation, "distinct_credential", "control: the same chain with nothing after the verdict");
  });

  it("a later non-evidence verify step by another credential cannot lend its separation to the worker's verdict", () => {
    const junk = { id: "j4", seq: 4, kind: "verify", title: "note", payload: { stwin_type: "Note", source: "cli", principal: VERIFIER } };
    const d = decide([work(1), verdictStep(3, WORKER), junk]);
    assert.equal(d.ok, true);
    assert.equal(d.verdictColumns.verdict, "PASS");
    assert.equal(d.attestation, "worker_attested", "the separation was read off a step the verdict did not come from");
  });
});

describe("a stored verdict row counts as independently verified only when it proves it", () => {
  const pass = (extra) => ({
    id: "v1", mission_id: "m-1", attempt: 1, verdict: "PASS", passed: true, unbound: false,
    binding: "b".repeat(64), head_authenticated: false, ...extra,
  });
  const mission = { id: "m-1", status: "completed" };

  it("worker-attested PASS: verified false, and the line says worker-attested", () => {
    const g = brief.gradeMission(mission, pass({ attestation: "worker_attested" }));
    assert.equal(g.verified, false);
    assert.equal(g.verdict_label, "PASS");
    assert.equal(brief.verifiedLine(g), "PASS · worker-attested");
  });

  it("distinct-credential PASS: verified, and the line is a plain PASS", () => {
    const g = brief.gradeMission(mission, pass({ attestation: "distinct_credential" }));
    assert.equal(g.verified, true);
    assert.equal(brief.verifiedLine(g), "PASS");
  });

  it("an authenticated ledger head counts, whoever wrote the step", () => {
    const g = brief.gradeMission(mission, pass({ attestation: "worker_attested", head_authenticated: true }));
    assert.equal(g.verified, true);
  });

  it("RULE 11: no attestation, or a word outside the vocabulary, is not verified", () => {
    for (const attestation of [undefined, null, "", "DISTINCT_CREDENTIAL", "independent", true]) {
      const g = brief.gradeMission(mission, pass({ attestation }));
      assert.equal(g.verified, false, `attestation ${JSON.stringify(attestation)} read as verified`);
      assert.equal(brief.verifiedLine(g), "PASS · worker-attested");
    }
    assert.equal(vw.verdictRowIsIndependentlyVerified(null), false);
  });

  it("FAIL and the undecided words are untouched by attestation", () => {
    const fail = brief.gradeMission(mission, pass({ verdict: "FAIL", passed: false, attestation: "worker_attested" }));
    assert.equal(fail.verdict_label, "FAIL");
    assert.equal(brief.verifiedLine(fail), "FAIL");
  });

  it("the Daily Brief keeps the mission, files it as needing a look, and never says an independent verifier checked it", () => {
    const snap = brief.buildOsBriefSnapshot({
      missions: [mission],
      verdicts: [pass({ attestation: "worker_attested" })],
    });
    const [card] = snap.mission_cards;
    assert.equal(card.verified, false);
    const items = overnight.overnightItemsFromMissionCards([card]);
    assert.equal(items.length, 1, "a worker-attested PASS dropped out of the Brief — a silence, not a fix");
    assert.equal(items[0].label, "PASS");
    assert.notEqual(items[0].tier, "handled");
    assert.notEqual(items[0].tier, "verified_earlier");
    assert.doesNotMatch(String(items[0].body), /independent/i);
    assert.match(String(items[0].body), /worker/i);
  });

  it("a worker-attested FAIL or INCONCLUSIVE keeps its word in the Brief, and its sentence never claims an independent verifier", () => {
    /* The verifier's finding on 2495f05: VERDICT_SENTENCE.FAIL read "An
     * independent verifier checked the work and it did not pass." for every
     * FAIL, including one the worker's own credential wrote. The card carries
     * no attestation for a FAIL — its line is the bare word — so the sentence
     * for that line may not claim one either way. Same for INCONCLUSIVE. */
    /* M23 on 2c4e7ac: "A checker separate from the worker found the work did
     * not pass." walked past /independent/. Each sentence is now refused by
     * meaning (`test/claims-a-separate-checker.js`) and pinned exactly. */
    const SENTENCE = {
      FAIL: "The verifier checked the work and it did not pass.",
      INCONCLUSIVE: "The verifier could not decide.",
    };
    for (const [word, label] of [["FAIL", "FAIL"], ["INCONCLUSIVE", "INCONCLUSIVE"]]) {
      const snap = brief.buildOsBriefSnapshot({
        missions: [mission],
        verdicts: [pass({ verdict: word, passed: false, attestation: "worker_attested" })],
      });
      const items = overnight.overnightItemsFromMissionCards(snap.mission_cards);
      assert.equal(items.length, 1, `HARNESS: a worker-attested ${word} never reached the Brief`);
      assert.equal(items[0].label, label);
      assert.ok(items[0].body, `a worker-attested ${word} got no sentence`);
      assert.doesNotMatch(String(items[0].body), /independent/i, `${word}: ${items[0].body}`);
      assert.equal(separateCheckerClaim(items[0].body), null, `${word}: ${items[0].body}`);
      assert.equal(items[0].body, SENTENCE[word]);
    }
  });

  it("the mission line and the verdict pill name it worker-attested; a distinct-credential PASS gets neither", () => {
    const snap = brief.buildOsBriefSnapshot({
      missions: [mission],
      verdicts: [pass({ attestation: "worker_attested" })],
    });
    assert.match(presentation.missionHonestyLine(snap.mission_cards[0]), /PASS · worker-attested$/);
    assert.equal(presentation.passIsWorkerAttested({ verdict: pass({ attestation: "worker_attested" }) }), true);
    assert.equal(presentation.passIsWorkerAttested({ verdict: pass({}) }), true);
    assert.equal(presentation.passIsWorkerAttested({ verdict: null }), true);

    const ok = brief.buildOsBriefSnapshot({
      missions: [mission],
      verdicts: [pass({ attestation: "distinct_credential" })],
    });
    assert.match(presentation.missionHonestyLine(ok.mission_cards[0]), /PASS$/);
    assert.doesNotMatch(presentation.missionHonestyLine(ok.mission_cards[0]), /worker-attested/);
    assert.equal(presentation.passIsWorkerAttested({ verdict: pass({ attestation: "distinct_credential" }) }), false);
  });

  it("Ask counts a worker-attested PASS as a PASS from a Verdict row, and says it is worker-attested", () => {
    const snap = brief.buildOsBriefSnapshot({
      missions: [mission, { id: "m-2", status: "completed" }],
      verdicts: [pass({ attestation: "worker_attested" }), pass({ id: "v2", mission_id: "m-2", attestation: "distinct_credential" })],
    });
    const out = fq.answerFounderQueryEdge("what passed overnight?", { mission_cards: snap.mission_cards });
    assert.match(out.answer, /\b2 PASS and 0 FAIL from Verdict rows\./, out.answer);
    assert.match(out.answer, /\b1 of those PASS is worker-attested\b/, out.answer);
    const clean = fq.answerFounderQueryEdge("what passed overnight?", {
      mission_cards: brief.buildOsBriefSnapshot({
        missions: [mission], verdicts: [pass({ attestation: "distinct_credential" })],
      }).mission_cards,
    });
    assert.doesNotMatch(clean.answer, /worker-attested/, clean.answer);
  });
  /* The detail screens' PASS pills are DRAWN, not source-matched, in
   * test/a-worker-attested-pass-says-so-beside-the-pill.test.js. */
});

describe("an objective closed on a worker-attested PASS is achieved, never 'independently verified'", () => {
  /* The verifier's point 1 on cc79069, executed: a worker-attested row closed
   * the objective with "Closed on an independent PASS Verdict…", and memory
   * then filed it "achieved and independently verified", confident. */
  const row = (id, mission_id, attestation) => ({ id, mission_id, passed: true, head_authenticated: false, attestation });
  const done = (...ids) => ids.map((id) => ({ id, status: "completed" }));

  it("no plan: a worker-attested PASS still closes it, and the close says worker-attested", () => {
    const d = observe.observeObjectiveClose(done("m1"), [row("v1", "m1", "worker_attested")]);
    assert.equal(d.action, "close");
    assert.equal(d.to, "achieved", "the honest one-token flow must still close objectives");
    assert.equal(d.attestation, "worker_attested");
    assert.doesNotMatch(d.why, /independent/i, d.why);
    assert.match(d.why, /worker-attested/);
    assert.deepEqual(observe.closeAttestationEvidence(d), { attestation: "worker_attested" });
  });

  it("no plan: one independent PASS among the cited rows makes it independent", () => {
    const d = observe.observeObjectiveClose(done("m1", "m2"), [
      row("v1", "m1", "worker_attested"), row("v2", "m2", "distinct_credential"),
    ]);
    assert.equal(d.attestation, "distinct_credential");
    assert.match(d.why, /independent PASS Verdict/);
  });

  it("RULE 11: a PASS row with no attestation closes worker-attested", () => {
    for (const attestation of [undefined, null, "", "independent"]) {
      const d = observe.observeObjectiveClose(done("m1"), [row("v1", "m1", attestation)]);
      assert.equal(d.attestation, "worker_attested", `attestation ${JSON.stringify(attestation)}`);
    }
  });

  it("a plan: one self-graded step makes the whole close worker-attested", () => {
    const plan = [{ goal: "one" }, { goal: "two" }];
    const mixed = observe.observeObjectiveClose(done("m1", "m2"), [
      row("v1", "m1", "distinct_credential"), row("v2", "m2", "worker_attested"),
    ], { plan });
    assert.equal(mixed.to, "achieved");
    assert.equal(mixed.attestation, "worker_attested");
    assert.doesNotMatch(mixed.why, /independent/i, mixed.why);
    assert.match(mixed.why, /last step/);
    const clean = observe.observeObjectiveClose(done("m1", "m2"), [
      row("v1", "m1", "distinct_credential"), row("v2", "m2", "distinct_credential"),
    ], { plan });
    assert.equal(clean.attestation, "distinct_credential");
    assert.match(clean.why, /independent PASS Verdicts/);
  });

  it("a failed close rests on their deny, not a PASS: it records no attestation", () => {
    assert.deepEqual(observe.closeAttestationEvidence({ action: "close", to: "failed", verdict_ids: [], approval_id: "a1", why: "x" }), {});
    assert.deepEqual(observe.closeAttestationEvidence({ action: "none", why: "x" }), {});
  });

  const achieved = (attestation) => ({
    id: "o1", status: "achieved", statement: "Ship login",
    outcome_evidence: { verdict_ids: ["v1"], closed_at: "2026-10-20T10:00:00.000Z", ...(attestation === undefined ? {} : { attestation }) },
  });

  it("memory: worker-attested is 'Outcome achieved', not confident, and never says independently verified", () => {
    const [m] = brief.organizationMemory([], [achieved("worker_attested")]);
    assert.equal(m.type, "Outcome achieved");
    assert.equal(m.confident, false);
    assert.doesNotMatch(m.title, /verified/i, m.title);
    assert.match(m.title, /worker-attested/);
  });

  it("memory: a close that recorded nothing says so, and is not called verified", () => {
    for (const attestation of [undefined, null, "", "DISTINCT_CREDENTIAL"]) {
      const [m] = brief.organizationMemory([], [achieved(attestation)]);
      assert.equal(m.type, "Outcome achieved", `attestation ${JSON.stringify(attestation)}`);
      assert.equal(m.confident, false);
      assert.doesNotMatch(m.title, /verified/i, m.title);
      assert.match(m.title, /not recorded/);
    }
  });

  it("memory: a distinct-credential close is the one 'Outcome verified'", () => {
    const [m] = brief.organizationMemory([], [achieved("distinct_credential")]);
    assert.equal(m.type, "Outcome verified");
    assert.equal(m.confident, true);
    assert.match(m.title, /independently verified/);
  });
});

describe("the Twin's fold carries who vouched, closed to the two words", () => {
  it("each verified entry names its attestation; anything else is null, never independent", () => {
    const state = twin.foldCompany({
      verdicts: [
        { id: "v1", mission_id: "m1", verdict: "PASS", attestation: "worker_attested", created_at: "2026-10-20T01:00:00Z" },
        { id: "v2", mission_id: "m2", verdict: "PASS", attestation: "distinct_credential", created_at: "2026-10-20T02:00:00Z" },
        { id: "v3", mission_id: "m3", verdict: "PASS", created_at: "2026-10-20T03:00:00Z" },
        { id: "v4", mission_id: "m4", verdict: "PASS", attestation: "independent", created_at: "2026-10-20T04:00:00Z" },
      ],
    });
    assert.deepEqual(state.work.verified.map((v) => [v.verdict_id, v.attestation]), [
      ["v1", "worker_attested"], ["v2", "distinct_credential"], ["v3", null], ["v4", null],
    ]);
    assert.equal(state.fold_version, "sessiontwin.twin.v3", "the state's shape changed; its version must say so");
  });
});

describe("the context pack a worker is handed says who vouched for each PASS", () => {
  /* The verifier's point 6 on dae1ab6: the Twin's fold carried `attestation`,
   * but `compileContextPack` copied its `work.verified` entries to the next
   * worker without it — a section named "verified" holding worker-attested
   * PASSes, with nothing to tell them apart. `head_authenticated` was carried
   * for exactly this reason; the attestation was not. */
  const fold = twin.foldCompany({
    verdicts: [
      { id: "v1", mission_id: "m1", verdict: "PASS", attestation: "worker_attested", created_at: "2026-10-20T01:00:00Z" },
      { id: "v2", mission_id: "m2", verdict: "PASS", attestation: "distinct_credential", created_at: "2026-10-20T02:00:00Z" },
      { id: "v3", mission_id: "m3", verdict: "PASS", created_at: "2026-10-20T03:00:00Z" },
    ],
  });

  it("each entry carries the fold's attestation, and a missing one stays null — never independent", () => {
    const pack = contextPack.compileContextPack({ goal: "Write the launch post", twin: fold });
    assert.deepEqual(pack.verified.map((v) => v.mission_id), ["m1", "m2", "m3"], "HARNESS: the pack carried other work");
    assert.deepEqual(pack.verified.map((v) => [v.mission_id, v.attestation]), [
      ["m1", "worker_attested"], ["m2", "distinct_credential"], ["m3", null],
    ]);
  });

  it("RULE 11: a word outside the two never reaches the worker as one", () => {
    const forged = { ...fold, work: { ...fold.work, verified: fold.work.verified.map((v) => ({ ...v, attestation: "independent" })) } };
    const pack = contextPack.compileContextPack({ goal: "Write the launch post", twin: forged });
    for (const v of pack.verified) assert.equal(v.attestation, null, JSON.stringify(v));
  });
});

describe("a plane without the column still records the Verdict, and never reads it as verified", () => {
  const POSTGREST = { code: "PGRST204", message: "Could not find the 'attestation' column of 'verdicts' in the schema cache" };
  const POSTGRES = { code: "42703", message: 'column "attestation" of relation "verdicts" does not exist' };

  it("the missing-column error is recognised in both dialects", () => {
    assert.equal(vw.isMissingAttestationColumn(POSTGREST), true);
    assert.equal(vw.isMissingAttestationColumn(POSTGRES), true);
  });

  it("and nothing else is: a missing table, another column, no error", () => {
    assert.equal(vw.isMissingAttestationColumn({ code: "42P01", message: 'relation "verdicts" does not exist' }), false);
    assert.equal(vw.isMissingAttestationColumn({ code: "42703", message: 'column "verdict" of relation "verdicts" does not exist' }), false);
    assert.equal(vw.isMissingAttestationColumn({ code: "23505", message: "duplicate key verdicts_mission_attempt_uidx attestation" }), false);
    assert.equal(vw.isMissingAttestationColumn(null), false);
  });

  it("the older detectors do not claim it, so their fallbacks cannot drop the verdict word for it", () => {
    for (const err of [POSTGREST, POSTGRES]) assert.equal(vw.isMissingVerdictColumn(err), false, err.message);
  });
});

describe("migration: the column is additive and closed", () => {
  it("adds verdicts.attestation, nullable, checked to the two words, and drops nothing", () => {
    const sqlOf = (f) => readFileSync(join(SUPA, "migrations", f), "utf8").replace(/--.*$/gm, "");
    const files = readdirSync(join(SUPA, "migrations"))
      .filter((f) => f.endsWith(".sql") && /\battestation\b/.test(sqlOf(f)));
    assert.equal(files.length, 1, `exactly one migration should touch verdicts.attestation, found ${JSON.stringify(files)}`);
    const sql = sqlOf(files[0]);
    assert.match(sql, /alter table public\.verdicts\s+add column if not exists attestation text\s*;/i);
    assert.match(sql, /attestation in \('distinct_credential', 'worker_attested'\)/);
    assert.doesNotMatch(sql, /\bdrop\s+(table|column)\b/i);
    assert.doesNotMatch(sql, /\bnot null\b/i);
  });
});

describe("the order the work-after-verdict rule reads is one the database enforces", () => {
  /* The verifier's race on 2c4e7ac: `report` assigns seq read-max-then-insert,
   * so a worker batch that read max(seq) BEFORE the verdict was written could
   * insert AFTER it, at seqs below the verdict's, where `verdictAttestation`
   * does not count it. What stops that is `unique (mission_id, seq)`: every
   * seq at or below the max the verifier read is already taken, so the stale
   * insert collides and is refused. The probe executes the race on the real
   * handlers (`stale_batch`, below); this pins the two copies of the
   * constraint it runs against — the migration's, and the fake's. */
  const migrations = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql"))
    .map((f) => ({ f, sql: readFileSync(join(SUPA, "migrations", f), "utf8").replace(/--.*$/gm, "") }));
  /* Anything that could remove the constraint or the table it lives on. */
  const DROPS_IT = /\b(alter\s+table\s+(if\s+exists\s+)?(public\.)?mission_steps\b[^;]*\bdrop\s+constraint|drop\s+table\s+(if\s+exists\s+)?(public\.)?mission_steps\b|drop\s+index\s+(if\s+exists\s+)?(public\.)?mission_steps_mission_id_seq_key\b)/i;

  it("RULE 13: the drop detector refuses each way the constraint could be removed", () => {
    for (const sql of [
      "alter table public.mission_steps drop constraint mission_steps_mission_id_seq_key;",
      "ALTER TABLE mission_steps\n  DROP CONSTRAINT IF EXISTS mission_steps_mission_id_seq_key;",
      "drop table if exists public.mission_steps;",
      "drop index mission_steps_mission_id_seq_key;",
    ]) assert.match(sql, DROPS_IT, sql);
    assert.doesNotMatch("alter table public.mission_steps enable row level security;", DROPS_IT, "control");
  });

  it("the migration that creates mission_steps declares unique (mission_id, seq), and none removes it", () => {
    const creates = migrations.filter(({ sql }) => /create\s+table\s+(if\s+not\s+exists\s+)?public\.mission_steps\s*\(/i.test(sql));
    assert.equal(creates.length, 1, `HARNESS: expected one migration creating mission_steps, found ${JSON.stringify(creates.map((c) => c.f))}`);
    const body = creates[0].sql.match(/create\s+table\s+(if\s+not\s+exists\s+)?public\.mission_steps\s*\(([\s\S]*?)\n\);/i);
    assert.ok(body, "HARNESS: the create table statement could not be read");
    assert.match(body[2], /\bunique\s*\(\s*mission_id\s*,\s*seq\s*\)/i, "mission_steps no longer declares unique (mission_id, seq)");
    const drops = migrations.filter(({ sql }) => DROPS_IT.test(sql)).map(({ f }) => f);
    assert.deepEqual(drops, [], `a migration removes the constraint the race rests on: ${drops.join(", ")}`);
  });

  it("the fake the handlers run on enforces the same constraint", () => {
    const fake = readFileSync(join(REPO_ROOT, "test/harness/supabase-plane/supabase-fake.js"), "utf8");
    const table = fake.match(/const UNIQUE_ON = \{([\s\S]*?)\n\};/);
    assert.ok(table, "HARNESS: UNIQUE_ON not found in the fake");
    assert.match(table[1], /mission_steps:\s*\[\s*\[\s*"mission_id"\s*,\s*"seq"\s*\]\s*\]/,
      "the fake accepts two steps of one mission at one seq, so the stale_batch scenario proves nothing about Postgres");
  });
});

/* ── the real handlers ────────────────────────────────────────────────────── */

function runProbe() {
  try {
    const out = execFileSync("deno", ["run", "-A", join(REPO_ROOT, "test/harness/supabase-plane/verdict-attestation-probe.mjs")], {
      cwd: REPO_ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    return { denoAvailable: true, results: JSON.parse(out.trim().split("\n").pop()) };
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) return { denoAvailable: false, results: null };
    throw err;
  }
}

describe("report → verify → company_state, on the real handlers", () => {
  let probe;
  before(() => { probe = runProbe(); });

  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "NOT_MEASURED: deno is not installed, so the real handlers were never run. This is not a pass.");
  });

  it("the harness ran every call it depends on (claim, work, verdict step, close, company_state)", () => {
    if (!probe.denoAvailable) return;
    for (const [name, s] of Object.entries(probe.results.scenarios)) {
      assert.equal(s.claim_status, 200, `${name}: harness failure — claim`);
      if (name !== "no_column") assert.equal(s.faults_fired, 0, `${name}: harness failure — a fault fired`);
      assert.equal(s.work_status, 200, `${name}: harness failure — work steps`);
      assert.equal(s.verdict_step_status, 200, `${name}: harness failure — verdict step`);
      assert.equal(s.close_status, 200, `${name}: harness failure — close`);
      assert.equal(s.company_state_status, 200, `${name}: harness failure — company_state`);
      assert.equal(s.advance_status, 200, `${name}: harness failure — advance`);
      assert.equal(s.os_status, 200, `${name}: harness failure — os`);
      assert.equal(s.memory_loaded, true, `${name}: harness failure — os returned no memory collection`);
      assert.equal(s.objective?.status, "achieved", `${name}: the PASS did not close the objective: ${JSON.stringify(s.objective)}`);
      assert.equal(s.memory.length, 1, `${name}: the close formed no memory row: ${JSON.stringify(s.memory)}`);
      assert.equal(s.company_present, true, `${name}: harness failure — no company section`);
      assert.ok(s.card, `${name}: harness failure — the mission has no card in company_state`);
    }
    assert.equal(probe.results.fetchCalls, 0);
  });

  it("the forgery (worker's credential, `independent-verifier`, PASS) is recorded PASS but refused as verification", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.worker_self;
    assert.equal(s.verify.status, 200, JSON.stringify(s.verify));
    assert.equal(s.verify.verdict, "PASS", "the honest one-token flow must keep working");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.verify.verifier_credential.distinct_from_worker, false);
    assert.equal(s.verify.verifier_credential.enforced, true);
    assert.equal(s.verdict_row.attestation, "worker_attested");
    assert.equal(s.card.verified, false, `company_state calls a self-graded PASS verified: ${JSON.stringify(s.card)}`);
    assert.equal(s.card.verified_line, "PASS · worker-attested");
  });

  it("the forgery still closes the objective — and the close and memory say worker-attested, never verified", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.worker_self;
    assert.equal(s.objective.attestation, "worker_attested");
    assert.doesNotMatch(s.objective.outcome_summary, /independent/i, s.objective.outcome_summary);
    assert.equal(s.memory[0].type, "Outcome achieved");
    assert.equal(s.memory[0].confident, false);
    assert.doesNotMatch(s.memory[0].title, /verified/i, s.memory[0].title);
  });

  it("a distinct-credential PASS closes as independent and is remembered as verified", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.distinct;
    assert.equal(s.objective.attestation, "distinct_credential");
    assert.match(s.objective.outcome_summary, /independent PASS Verdict/);
    assert.equal(s.memory[0].type, "Outcome verified");
    assert.equal(s.memory[0].confident, true);
  });

  it("on a plane without the column the Verdict is still written, says it was not recorded, and is not verified", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.no_column;
    assert.equal(s.faults_fired, 1, "HARNESS: the missing-column fault never fired, so the fallback was not exercised");
    assert.equal(s.verify.status, 200, JSON.stringify(s.verify));
    assert.equal(s.verify.verdict, "PASS");
    assert.equal(s.verdict_row?.verdict, "PASS", "the Verdict was lost to a column it does not need");
    assert.equal(s.verdict_row.attestation, null);
    assert.equal(s.verify.verifier_credential.attestation_recorded, false);
    assert.equal(s.card.verified, false, "a row that proves nothing read as verified");
    assert.equal(s.card.verified_line, "PASS · worker-attested");
    /* Two reads name the column during `advance`: the close's and the Twin
     * fold's. Both faulted, both read again without it. */
    assert.equal(s.attestation_read_faults_fired, 2, "HARNESS: a missing-column fault on advance's reads never fired");
    assert.equal(s.objective.status, "achieved", "a plane without the column could not close the objective");
    assert.equal(s.objective.attestation, "worker_attested");
    assert.equal(s.memory[0].type, "Outcome achieved");
    assert.equal(s.twin_folded, true, "a plane without the column could not fold the Twin");
    assert.equal(s.twin_entry?.attestation, null);
  });

  it("the Twin's fold carries who vouched for each verdict", () => {
    if (!probe.denoAvailable) return;
    const { worker_self: self, distinct, rotated } = probe.results.scenarios;
    for (const s of [self, distinct, rotated]) {
      assert.equal(s.twin_folded, true, "HARNESS: advance wrote no twin snapshot");
      assert.equal(s.twin_fold_version, "sessiontwin.twin.v3");
    }
    assert.deepEqual(self.twin_entry, { verdict: "PASS", attestation: "worker_attested" });
    assert.deepEqual(rotated.twin_entry, { verdict: "PASS", attestation: "worker_attested" });
    assert.deepEqual(distinct.twin_entry, { verdict: "PASS", attestation: "distinct_credential" });
  });

  it("a verdict written by a distinct credential is verified, end to end", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.distinct;
    assert.equal(s.verify.status, 200, JSON.stringify(s.verify));
    assert.equal(s.verdict_step_role, "service", "report did not stamp the verifier's seat");
    /* The close's head citation lands AFTER the verdict on this chain, so this
     * is also the control for `work_after`: that citation is not work. */
    assert.ok(s.head_citation_seq > s.verdict_step_seq, `HARNESS: the close's head citation (seq ${s.head_citation_seq}) is not after the verdict (seq ${s.verdict_step_seq})`);
    assert.equal(s.verify.attestation, "distinct_credential");
    assert.equal(s.verdict_row.attestation, "distinct_credential");
    assert.equal(s.card.verified, true, JSON.stringify(s.card));
    assert.equal(s.card.verified_line, "PASS");
  });

  it("a re-paired Mac (token A did the work, token B wrote the verdict and closed headless) is worker-attested", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.rotated;
    assert.equal(s.old_token_status, 401, "HARNESS: the re-pair did not revoke token A, so nothing was rotated");
    assert.equal(s.verify.status, 200, JSON.stringify(s.verify));
    assert.equal(s.verify.verdict, "PASS");
    assert.equal(s.verify.verifier_credential.distinct_from_worker, true, "precondition: the two token labels differ");
    assert.equal(s.verdict_step_role, "workspace_machine");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.verdict_row.attestation, "worker_attested");
    assert.equal(s.card.verified, false, `company_state calls a re-paired Mac's own PASS verified: ${JSON.stringify(s.card)}`);
    assert.equal(s.card.verified_line, "PASS · worker-attested");
  });

  it("a hosted worker's token writing the verdict is worker-attested, end to end", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.hosted;
    assert.equal(s.verify.status, 200, JSON.stringify(s.verify));
    assert.equal(s.verdict_step_role, "hosted_worker");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.card.verified, false, JSON.stringify(s.card));
  });

  /* ── the attacks on the fix itself: the verifier's survivors on dae1ab6 ── */

  it("the worker's own token cannot name its seat, principal or source from the wire", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.worker_self_forged;
    assert.equal(s.verdict_step_role, "workspace_machine", "a principal_role sent on the wire was stored");
    assert.match(String(s.verdict_step_principal), /^cli:/, "a principal sent on the wire was stored");
    assert.equal(s.verdict_step_source, "cli", "a cloud_ source sent on the wire was stored");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.verdict_row.attestation, "worker_attested", "the verify body's `attestation` reached the row");
    assert.equal(s.verdict_row.head_authenticated, false, "the verify body's `head_authenticated` reached the row");
    assert.equal(s.card.verified, false, JSON.stringify(s.card));
  });

  it("a re-paired Mac that names itself `service` on the wire still sits in the worker's seat", () => {
    /* M07 on dae1ab6: with `principal_role` stamped before the spread, all
     * tests stayed green and this exact call read `{verified:true}`. Token B's
     * principal really is distinct, so the stamped seat is the only guard. */
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.rotated_forged;
    assert.equal(s.old_token_status, 401, "HARNESS: the re-pair did not revoke token A, so nothing was rotated");
    assert.equal(s.verify.status, 200, JSON.stringify(s.verify));
    assert.equal(s.verify.verifier_credential.distinct_from_worker, true, "precondition: the two token labels differ");
    assert.equal(s.verdict_step_role, "workspace_machine", "the worker named its own seat from the wire");
    assert.equal(s.verify.verifier_credential.attestation_reason, "verifier_is_a_worker_seat");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.verdict_row.attestation, "worker_attested");
    assert.equal(s.card.verified, false, `a re-paired Mac typed one field and was verified: ${JSON.stringify(s.card)}`);
    assert.equal(s.card.verified_line, "PASS · worker-attested");
  });

  it("a `service` credential that also wrote work is worker-attested, end to end", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.service_worked;
    assert.equal(s.verifier_work_status, 200, "HARNESS: the verifier's own work step was not written");
    assert.equal(s.verdict_step_role, "service", "precondition: the seat is the one that may vouch");
    assert.equal(s.verify.verifier_credential.distinct_from_worker, false);
    assert.equal(s.verify.verifier_credential.attestation_reason, "verifier_is_the_worker");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.verdict_row.attestation, "worker_attested");
    assert.equal(s.card.verified, false, JSON.stringify(s.card));
  });

  it("a verifier token that can claim a lease is worker-attested, end to end, wherever it lives", () => {
    /* The documented limit on 2495f05, now enforced: this token wrote only the
     * verify step and sits in the `service` seat, so before the lease rule it
     * read `distinct_credential` and the card `verified: true`. */
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.lease_holder;
    assert.equal(s.verify.status, 200, JSON.stringify(s.verify));
    assert.equal(s.verify.verdict, "PASS");
    assert.equal(s.verdict_step_role, "service", "precondition: the seat clears");
    assert.equal(s.verify.verifier_credential.distinct_from_worker, true, "precondition: the verifier wrote none of the work");
    assert.equal(s.verdict_step_can_claim, true, "report did not stamp that this credential can claim a lease");
    assert.equal(s.verify.verifier_credential.attestation_reason, "verifier_can_claim_leases");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.verdict_row.attestation, "worker_attested");
    assert.equal(s.card.verified, false, `a token that can do a worker's job vouched for the work: ${JSON.stringify(s.card)}`);
  });

  it("a lease-holding token cannot say from the wire that it cannot claim a lease", () => {
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.lease_holder_forged;
    assert.equal(s.verify.status, 200, JSON.stringify(s.verify));
    assert.equal(s.verdict_step_can_claim, true, "a principal_can_claim_leases sent on the wire was stored");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.card.verified, false, JSON.stringify(s.card));
  });

  it("the verifier that may vouch cannot claim a lease, and cannot write work", () => {
    if (!probe.denoAvailable) return;
    const d = probe.results.scenarios.distinct;
    assert.equal(d.verdict_step_can_claim, false, "report did not stamp the verifier's lease capability");
    const s = probe.results.scenarios.verifier_cannot_work;
    assert.equal(s.verifier_work_status, 403, "an answer-only token wrote a work step");
    assert.equal(s.verifier_close_status, 403, "an answer-only token closed the claim");
    assert.equal(s.work_steps_stored, d.work_steps_stored, "the refused work step was stored anyway");
    assert.equal(s.verify.attestation, "distinct_credential", JSON.stringify(s.verify));
  });

  it("the worker writing more work after a distinct credential's PASS is worker-attested, end to end", () => {
    /* The verifier's DEFEATED attack on 2495f05, on the real report, verify and
     * workspace handlers: before the rule, this row read distinct_credential,
     * the card `verified: true`, and memory "achieved and independently
     * verified". */
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.work_after;
    assert.equal(s.work_after_status, 200, "HARNESS: the worker's post-verdict work step was not written");
    assert.ok(s.work_after_seq > s.verdict_step_seq, `HARNESS: the work step (seq ${s.work_after_seq}) is not after the verdict (seq ${s.verdict_step_seq})`);
    assert.equal(s.verify.status, 200, JSON.stringify(s.verify));
    assert.equal(s.verify.verdict, "PASS");
    assert.equal(s.verdict_step_role, "service", "precondition: the seat clears");
    assert.equal(s.verify.verifier_credential.distinct_from_worker, true, "precondition: the verifier wrote none of the work");
    assert.equal(s.verify.verifier_credential.attestation_reason, "work_after_verdict");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.verdict_row.attestation, "worker_attested");
    assert.equal(s.card.verified, false, `a PASS was stretched over work written after it: ${JSON.stringify(s.card)}`);
    assert.equal(s.card.verified_line, "PASS · worker-attested");
    assert.equal(s.objective.attestation, "worker_attested");
    assert.equal(s.memory[0].type, "Outcome achieved");
    assert.doesNotMatch(s.memory[0].title, /verified/i, s.memory[0].title);
  });

  it("a worker batch that read the timeline before the verdict cannot land under it after", () => {
    /* The verifier's race on 2c4e7ac, executed: batch A read max(seq) and was
     * parked; batch B and the verifier's PASS landed; then A ran. Without
     * `unique (mission_id, seq)` A was stored at a seq B already held, BELOW
     * the verdict's — measured on the fake without the constraint: A 200 at
     * seq 4, verdict at seq 6, `distinct_credential`, card `verified: true`. */
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.stale_batch;
    assert.ok(s.stale, "HARNESS: the race was not run");
    assert.equal(s.stale.b_status, 200, "HARNESS: batch B was not written, so nothing raced A");
    assert.equal(s.verify.verifier_credential.distinct_from_worker, true, "precondition: the verifier wrote none of the work");
    assert.equal(s.verdict_step_role, "service", "precondition: the seat clears");
    assert.notEqual(s.stale.a_status, 200, `the stale batch was accepted after the verdict: ${JSON.stringify(s.stale)}`);
    assert.equal(s.stale.retry_status, 200, "HARNESS: the refused batch's resend was not written");
    assert.equal(s.stale.seqs.length, 1, `the stale step is stored ${s.stale.seqs.length} times: ${JSON.stringify(s.stale)}`);
    for (const seq of s.stale.seqs) {
      assert.ok(seq > s.verdict_step_seq, `work written after the verdict sits at seq ${seq}, under the verdict's ${s.verdict_step_seq}`);
    }
    assert.equal(s.verify.verifier_credential.attestation_reason, "work_after_verdict");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.card.verified, false, `a PASS covered work written after it: ${JSON.stringify(s.card)}`);
  });

  it("a read/enqueue-only service token cannot write the verify step a verdict is read from", () => {
    /* M21 on 5c3ee30: report's verifier door lets a token without
     * `mission:claim_lease` write verify steps only when it ALSO holds
     * `mission:answer`. With that condition deleted every test stayed green,
     * and on these handlers a token minted with the one hardcoded scope set on
     * this plane (`workspace:read`, `mission:read`, `mission:enqueue`) wrote
     * the step, was stamped `service` / cannot-claim, and a CLI-called verify
     * recorded `distinct_credential`: card `verified: true`, memory "achieved
     * and independently verified".
     * THE DISTINGUISHING OBSERVABLE: `verdict_step_status` is 403 with the
     * condition and 200 without it; `verify_steps_stored` 0 against 1. */
    if (!probe.denoAvailable) return;
    const s = probe.results.refusals?.read_only_verifier;
    assert.ok(s, "HARNESS: the probe did not run the read_only_verifier scenario");
    assert.equal(s.claim_status, 200, "HARNESS: the Mac's claim failed");
    assert.equal(s.work_status, 200, "HARNESS: the Mac's work was not written, so there was nothing to vouch for");
    assert.equal(s.close_status, 200, "HARNESS: the Mac's close failed");
    assert.equal(s.company_state_status, 200, "HARNESS: company_state failed");
    assert.ok(s.card, "HARNESS: the mission has no card in company_state");
    assert.equal(s.faults_fired, 0, "HARNESS: a fault fired");
    assert.equal(s.verdict_step_status, 403, `a token with neither mission:answer nor mission:claim_lease wrote a verify step: ${JSON.stringify(s)}`);
    assert.equal(s.verdict_step_reason, "scope_not_granted", JSON.stringify(s));
    assert.equal(s.verify_steps_stored, 0, "the refused verify step was stored anyway");
    assert.equal(s.verdict_step_role, null, "a verify step from the read-only token sits in the timeline");
    assert.notEqual(s.verify.attestation, "distinct_credential", `a read-only token vouched for the work: ${JSON.stringify(s.verify)}`);
    assert.notEqual(s.card.verified, true, `a read-only token's verdict reads as verified: ${JSON.stringify(s.card)}`);
    for (const r of s.memory) assert.doesNotMatch(String(r.title), /verified/i, r.title);
  });

  it("the answer-only verifier cannot pass a draft pull request outcome off as a verify step", () => {
    /* M16 on 2c4e7ac: the verify-steps-only refusal could stop naming the
     * draft-PR-outcome step and nothing went red. Through that hole the
     * verifier's step is stored as the mission's outcome and written as a
     * note — the verifier writing work. */
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.verifier_draft_pr;
    assert.ok(s.verifier_draft_pr, "HARNESS: the draft pull request step was not sent");
    assert.equal(s.verifier_draft_pr.status, 403, JSON.stringify(s.verifier_draft_pr));
    assert.equal(s.verifier_draft_pr.reason, "verify_steps_only", JSON.stringify(s.verifier_draft_pr));
    assert.equal(s.verifier_draft_pr.outcome_stored, null, "the verifier recorded the mission's pull request outcome");
    assert.equal(s.verifier_draft_pr.steps_titled, 0, "the refused step was written anyway");
    assert.equal(s.verify.attestation, "distinct_credential", `CONTROL: the verifier's own PASS still vouches: ${JSON.stringify(s.verify)}`);
  });

  it("verify hands a full step window to the rule: a cut chain is worker-attested at the handler", () => {
    /* M27 on dae1ab6: `verify` passing `stepsTruncated: false` survived every
     * test — the rule was guarded, its wiring was not (rule 6). */
    if (!probe.denoAvailable) return;
    const s = probe.results.scenarios.truncated;
    assert.equal(s.pad_status, 200, "HARNESS: the padding work was not written");
    assert.ok(s.work_steps_stored >= 400, `HARNESS: only ${s.work_steps_stored} work steps, the window is not full`);
    assert.equal(s.verify.status, 200, JSON.stringify(s.verify));
    assert.equal(s.verify.verifier_credential.steps_truncated, true, "HARNESS: verify did not read a full window");
    assert.equal(s.verify.verifier_credential.distinct_from_worker, true, "precondition: the tokens differ in the window");
    assert.equal(s.verdict_step_role, "service", "precondition: the seat clears");
    assert.equal(s.verify.verifier_credential.attestation_reason, "steps_truncated");
    assert.equal(s.verify.attestation, "worker_attested");
    assert.equal(s.verdict_row.attestation, "worker_attested");
    assert.equal(s.card.verified, false, JSON.stringify(s.card));
  });
});
