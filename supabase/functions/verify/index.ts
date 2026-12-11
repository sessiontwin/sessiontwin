/**
 * Independent Verdict writer. A different isolate from `report` close.
 *
 * The worker has no tool here. Morning / stwin call this AFTER a governed
 * close. Work is read from storage (mission + steps), not from body.passed.
 * Unbound / missing ledger head cannot become PASS. Missing table → 503.
 */
import { resolveAuth, json, corsPreflight } from "../_shared/auth.ts";
import { requireMachineCredential, requireScope } from "../_shared/iam.ts";
import {
  VERIFIER,
  decideVerdictRow,
  isMissingVerdictColumn,
  isMissingVerdictsRelation,
  headDisagreement,
  isMissingAttestationColumn,
  isVerdictUniqueConflict,
  storedHeadFromSteps,
} from "../_shared/verdict-write.ts";
import {
  attemptCostValue,
  CLOUD_VERIFY_SOURCE,
  EVIDENCE_STEP_TYPE,
  evidenceStepDetail,
  evidenceStepTitle,
  isMissingEvidenceColumn,
  verdictEvidenceColumns,
} from "../_shared/verdict-evidence-write.ts";
import { appendStoredVerdictChat } from "../_shared/employee-chat.ts";
import { outcomeAttemptCost, writeMissionOutcome } from "../_shared/mission-outcome-write.ts";
import { logged } from "../_shared/log.ts";
import { readJsonBody } from "../_shared/request-body.ts";
import { CLOSE_MISSION_STATUSES } from "../_shared/mission-status.ts";
/* A server failure names no table: the client gets a code and a sentence,
 * the function log gets the database's own words. See `_shared/client-error.ts`. */
import { INTERNAL_ERROR_CODE, internalError, logInternalError } from "../_shared/client-error.ts";

/**
 * 2026-08-31 · THE FOURTH WORD, AND WHY IT IS LOAD-BEARING HERE RATHER THAN
 * OPTIONAL.
 *
 * The mission STATUS vocabulary was widened from three words to four because
 * none of the three meant "not graded": `morning/lib/ledger.js:inferOutcome`
 * turned a runtime INCONCLUSIVE into status "failed", so the Missions list said
 * Failed while Mission Detail said INCONCLUSIVE about the same mission. The
 * full defect, the measurement and the deploy order are written at the head of
 * `report/index.ts`. This is the sixth and last site of that vocabulary.
 *
 * It is not a tidy-up. `morning/lib/run.js` calls `close` and THEN `verify`
 * (:874, :891). A mission closed `inconclusive` reaches the gate below, and had
 * this set stayed at three words it would have been refused
 * `reason: "still_running"` — false, and self-defeating: no Verdict could ever
 * be written for exactly the missions the new word exists to describe, so the
 * INCONCLUSIVE verdict row that makes Mission Detail correct would stop being
 * written the day the client started telling the truth.
 *
 * Adds a member, removes none: a mission in any of the three old statuses is
 * treated exactly as it is today.
 *
 * 2026-09-29 (debt E2): the four words are `CLOSE_MISSION_STATUSES` from
 * `_shared/mission-status.ts`, the one definition the observer and report
 * read too, and a suite parses them out of the migration.
 */
const CLOSED = new Set<string>(CLOSE_MISSION_STATUSES);

Deno.serve(logged("verify", async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const read = await readJsonBody(req);
  if (!read.ok) return read.response;
  const body = read.body;
  const auth = await resolveAuth(req);
  /* A degraded plane (a workspace read that failed) is not "signed out": a
   * worker told 401 stops, where a 503 is retried. */
  if (auth.mode === "none" && auth.status) return json({ error: auth.error, reason: auth.reason }, auth.status);
  if (auth.mode === "none") {
    return json({ error: auth.error || "Unauthorized" }, 401);
  }

  const machine = requireMachineCredential(auth);
  if (!machine.ok) return json({ error: machine.error, reason: machine.reason }, machine.status);
  const scope = requireScope(auth, "mission:answer");
  if (!scope.ok) return json({ error: scope.error, reason: scope.reason }, scope.status);

  const { sr, workspace } = auth;
  const workspaceId = String(workspace.id || "");
  if (!workspaceId) return json({ error: "workspace required" }, 400);

  const missionId = String(body.mission_id || "").trim();
  if (!missionId) return json({ error: "mission_id is required" }, 400);

  try {
    /* `kind` is selected because `mission_outcomes.workflow_kind` is "how the
     * work was carried out", and on this plane that is literally the mission
     * kind (machine_queue | fleet_queue | scan_queue) — a measured column
     * rather than a label. The comment lives ABOVE this chain and not inside
     * it: `isolation-cross-workspace.test.mjs` requires `.from("missions")`
     * and its `.eq("workspace_id", workspaceId)` within 220 characters of each
     * other, and prose between them pushes the tenant guard out of the
     * scanner's range. A comment that hides a boundary check is worse than no
     * comment. */
    const { data: mission, error: missionErr } = await sr
      .from("missions")
      .select("id, status, workspace_id, executor, agent_id, kind, claim_count")
      .eq("id", missionId)
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (missionErr) return json(internalError("verify.mission_read", missionErr, "mission could not be read"), 500);
    if (!mission) return json({ error: "mission not found" }, 404);
    if (!CLOSED.has(String(mission.status))) {
      return json({
        error: "mission is still the worker's — verify after a governed close",
        reason: "still_running",
        status: mission.status,
      }, 409);
    }

    /* THE END OF THE LEDGER, NOT THE BEGINNING.
     *
     * Both artifacts this isolate must see are written when the run FINISHES:
     * the `kind:"verify"` VerificationVerdict step that stwin's supervisor
     * writes, and the `kind:"ledger_head"` step that report `close` appends at
     * `max(seq) + 1` — by construction the last row of the mission.
     *
     * This read was `ascending: true` with the same cap, so on a mission with
     * more than STEP_WINDOW steps neither was in the window:
     * `independentVerdictsFromSteps` returned [], `storedHeadFromSteps` returned
     * null, and the refusal said "no independent VerificationVerdict in storage"
     * — which was false. It was in storage. Nothing is inserted on that path, so
     * `attempt` never increments and every retry answered the same 409 for ever:
     * their longest and most expensive runs were exactly the ones whose Verdict
     * was unreachable. Worse, a FAILING verify step from an early attempt that
     * did fall inside the first 400 was recorded as the verdict, failing a run
     * on evidence hundreds of steps out of date.
     *
     * The cap stays — a long mission can produce thousands of rows and this runs
     * per verify — but the window is taken from the newest and handed on in
     * ledger order, which is what `storedHeadFromSteps` ("take the last")
     * documents itself against. */
    const STEP_WINDOW = 400;
    const { data: stepRows, error: stepsErr } = await sr
      .from("mission_steps")
      .select("id, seq, kind, title, payload")
      .eq("mission_id", missionId)
      .eq("workspace_id", workspaceId)
      .order("seq", { ascending: false })
      .limit(STEP_WINDOW);
    if (stepsErr) return json(internalError("verify.steps_read", stepsErr, "mission steps could not be read"), 500);
    const steps = (stepRows || []).slice().reverse();
    /* A refusal must not imply the whole chain was read. `mission_detail` says
     * `steps_truncated` for a DISPLAY cap; this one decides a Verdict, so it
     * owes the same sentence louder. */
    const stepsTruncated = steps.length >= STEP_WINDOW;

    const storedHead = storedHeadFromSteps(steps);
    const citedHead = body.local_head ?? null;
    // The rule itself lives in `_shared/verdict-write.ts` so it can be RUN, not
    // only read: inline here it was reachable only by standing up this whole
    // isolate with a mocked auth and a mocked database, which is why a
    // governed-path refusal shipped with no test naming it.
    const disagreement = headDisagreement(storedHead, citedHead);
    if (disagreement) return json(disagreement, 409);
    const head = storedHead ?? citedHead;

    const { data: prior, error: priorErr } = await sr
      .from("verdicts")
      .select("id, attempt")
      .eq("workspace_id", workspaceId)
      .eq("mission_id", missionId)
      .order("attempt", { ascending: false })
      .limit(1);
    if (priorErr && isMissingVerdictsRelation(priorErr)) {
      return json({
        error: "verdicts table missing — fail closed",
        reason: "verdicts_table_missing",
      }, 503);
    }
    if (priorErr) return json(internalError("verify.prior_verdict_read", priorErr, "prior verdicts could not be read"), 500);
    const attempt = Number(prior?.[0]?.attempt || 0) + 1;

    const decision = decideVerdictRow({
      workspaceId,
      missionId,
      attempt,
      head,
      steps,
      stepsTruncated,
      bodyPassed: body.passed,
    });
    if (!decision.ok) {
      /* A REFUSAL HERE IS FINAL, SO IT IS ALSO THE OUTCOME.
       *
       * The mission is already closed (checked above), so its lease is gone
       * and no step — least of all a verifier's — can be added to the ledger
       * this decision read. Every refusal `decideVerdictRow` makes is a fact
       * about those stored steps, so no later call can decide differently.
       * Returning without a row left a finished mission out of
       * `mission_outcomes` for good. The table's own word for "a mission whose
       * verifier could not run" is INCONCLUSIVE — never FAIL, which would be
       * the collapse 20260901090000 exists to end. Written once: a repeated
       * refusal answers `already_recorded`. */
      const ungraded = await writeMissionOutcome(sr, {
        workspaceId,
        missionId,
        employeeId: mission.agent_id || null,
        workflowKind: mission.kind || null,
        verdict: "INCONCLUSIVE",
      });
      return json({
        error: decision.error,
        reason: decision.reason,
        verified: false,
        verdict: null,
        verifier: VERIFIER,
        // Named, not implied: this refusal read the newest STEP_WINDOW rows of a
        // ledger that has at least that many.
        steps_window: STEP_WINDOW,
        steps_truncated: stepsTruncated,
        ...ungraded,
      }, 409);
    }

    /* THE FIVE EVIDENCE COLUMNS, WHICH HAD NO WRITER UNTIL NOW.
     *
     * Migration 20260830093000 added them, said "NOTHING WRITES THESE YET", and
     * named this handler as the one that owes the inlet. `_shared/
     * verdict-evidence-write.ts` holds the shaping and the argument for why one
     * of the five comes out of storage and four come off the wire; the short
     * version is that `skills_granted` is the only one the cloud can know by
     * itself, so it is read back from the claim-time step rather than accepted
     * from the caller — the same rule `decideVerdictRow` follows for `passed`.
     *
     * Nothing here can refuse. Evidence is not a gate: a malformed self-report
     * is dropped and the Verdict is still written, because a Verdict that fails
     * to exist because its optional metadata was ugly is a worse outcome than a
     * Verdict with a NULL column, which is exactly what every row carried
     * yesterday. */
    /* `claim_count` scopes the grant to the lease that produced this run: a
     * re-claim whose own grant step never landed reads UNKNOWN, never the
     * previous claim's list (audit F249). */
    const evidence = verdictEvidenceColumns({ body, steps }, { claimCount: mission.claim_count });
    /* `decision.verdictColumns` — the closed verdict word plus the evidence,
     * confidence and reason behind it (2026-08-31) — is spread separately from
     * `decision.row` for the same reason `evidence.columns` is: those four
     * columns arrive with a migration in this wave, functions and migrations
     * deploy on separate commands, and a Verdict must not stop being writable
     * because its new metadata reached the database first.
     *
     * This paragraph sits ABOVE the chain and not inside it deliberately: the
     * isolation scanner reads 800 characters forward from the from(verdicts)
     * call to find the operation it must check for tenancy, and a second
     * comment block between the two pushed the insert out of that window — the
     * tenancy check went quiet rather than red, which is the worse of the two
     * failures. (The same reason this sentence spells the call without its dot:
     * a comment that matches the scanner's needle starts a phantom chain.)
     *
     * `attestation` (audit v2 F4) rides on this first insert only. On a plane
     * without its column the insert is retried once without it — the row then
     * carries no attestation and every reader treats it as worker-attested,
     * the conservative direction — and the older fallbacks below never carry
     * it, because a plane missing their columns is missing this one too. */
    const attestedInsert = await sr
      .from("verdicts")
      .insert({
        ...decision.row,
        ...decision.verdictColumns,
        ...evidence.columns,
        attestation: decision.attestation,
        workspace_id: workspaceId,
      })
      .select("*")
      .maybeSingle();
    const attestationColMissing = Boolean(attestedInsert.error)
      && isMissingAttestationColumn(attestedInsert.error);
    const firstInsert = !attestationColMissing ? attestedInsert : await sr
      .from("verdicts")
      /* `workspace_id` is re-stated from the token AFTER the spreads, and it is
       * not decoration: `decision.row` already carries it, but a row whose
       * tenancy depends on spread ORDER is one refactor away from a leak. The
       * evidence object never carries identity — `verdictEvidenceColumns`
       * returns the five evidence columns and nothing else — and this line is
       * what keeps that true even if it one day does. */
      .insert({
        ...decision.row,
        ...decision.verdictColumns,
        ...evidence.columns,
        workspace_id: workspaceId,
      })
      .select("*")
      .maybeSingle();
    /* THE COLUMNS MAY NOT BE APPLIED ON THIS DEPLOYMENT.
     *
     * Functions and migrations ship on separate commands, so this handler can
     * reach a plane whose `verdicts` predates 20260830093000 — the live plane
     * was deployed 2026-08-22 and that migration is dated 2026-08-30. Assuming
     * the columns would turn every Verdict on such a plane into a 500: evidence
     * that did not exist yesterday would have destroyed the artifact that did.
     * So the write is retried without them and the fallback is REPORTED rather
     * than swallowed — `columns_present: false` says nothing was stored, which
     * is not the same claim as "there was nothing to store". */
    const fellBack = Boolean(firstInsert.error)
      && evidence.any
      && isMissingEvidenceColumn(firstInsert.error);
    /* The same fallback for the four columns added 2026-08-31. Unlike the five,
     * these are written on EVERY verdict, so there is no `any` to check: if the
     * database has not had this wave's migration applied, the first insert fails
     * for every mission and the retry is the only thing standing between a new
     * column and a plane that can no longer record a Verdict at all. What was
     * lost is reported, never swallowed — `verdict_recorded: false` below. */
    const verdictColsMissing = Boolean(firstInsert.error)
      && isMissingVerdictColumn(firstInsert.error);
    /* THE RETRY THAT DROPPED THE WORD IT DID NOT HAVE TO DROP.
     *
     * These two fallbacks answer two different missing migrations and the
     * detectors are disjoint by column name — `isMissingEvidenceColumn` fires
     * only on the five names from 20260830093000 (`pack_digest`,
     * `skills_granted`, `self_critique_path`, `self_critique_digest`,
     * `attempt_cost`) and `isMissingVerdictColumn` only on the four from
     * 20260901090000/093000 (`verdict`, `evidence`, `confidence`, `reason`).
     * So `fellBack && !verdictColsMissing` is a plane that HAS the `verdict`
     * column and is merely missing the older five.
     *
     * One `insert(decision.row)` served both, and on that plane it threw the
     * word away for no reason: the row went in carrying `passed` alone, and the
     * only thing that turned it back into PASS was the one-release shim in
     * 20260901090000 — a trigger that is deleted together with the `passed`
     * column. A path that relies on the shim is a path that breaks on the day
     * the column goes, silently, as a row that says nothing.
     *
     * So the word is stamped wherever there is a column to hold it, and
     * `insert(decision.row)` is kept, verbatim and reachable, for the one plane
     * that genuinely cannot hold it. `workspace_id` is re-stated after the
     * spreads for the same reason it is on the first insert: tenancy must not
     * depend on spread order.
     *
     * THIS PARAGRAPH SITS ABOVE THE TWO CONSTS AND NOT BETWEEN THEM, and it
     * does not spell the reason code of the 503 below. Both halves are measured
     * rather than stylistic:
     * `a-verdict-that-needs-its-own-column-is-refused-not-mis-recorded.test.mjs`
     * anchors on the FIRST occurrence of that code in this file and slices 1200
     * characters back from it, requiring the `wordNeedsColumn` definition inside
     * that window. Written between the consts, this comment pushed the
     * definition out of the window; written with the code quoted, it MOVED the
     * anchor onto itself and the window landed on prose. Both were red, both
     * were read rather than reasoned about, and the second is the phantom-chain
     * hazard the paragraph over the first insert already warns about — a
     * comment that matches a scanner's needle becomes the thing it scans. A
     * comment that pushes a guard out of its grader's window turns the check
     * quiet rather than red, which is the worse of the two failures.
     *
     * AND THE 503 NOW SITS ABOVE THE RETRY rather than below it. The behaviour
     * is identical — the two detectors are disjoint by column name, so
     * `verdictColsMissing` and `fellBack` cannot both be true of one error, and
     * under that condition the retry evaluates to null anyway — but this order
     * makes "insert a row, then answer 503 about it" structurally impossible
     * rather than merely unreachable, and it leaves nothing between the two
     * consts and the refusal that reads them. */
    /* WHICH WORDS THE OLD SCHEMA COULD SAY, AND WHICH IT COULD NOT.
     *
     * `passed` is a boolean: it can carry PASS and it can carry FAIL, and those
     * two fall back losslessly. It CANNOT carry INCONCLUSIVE or ABANDONED —
     * both arrive as `passed:false`, which every reader on that plane renders
     * as FAIL. Falling back there would take a verifier that said "I could not
     * tell" and tell the founder their work failed: the exact defect this whole
     * change exists to remove, re-created by its own compatibility path. */
    const wordNeedsColumn = decision.verdictColumns.verdict === "INCONCLUSIVE"
      || decision.verdictColumns.verdict === "ABANDONED";
    if (verdictColsMissing && wordNeedsColumn) {
      /* No row, and the reason named. Absence reads UNVERIFIED — "nobody
       * graded it" — which is not true either, but it accuses nobody, and the
       * operator is told exactly which migration makes the word storable.
       * 503, like the missing table above: fail closed, and retryable the
       * moment the schema can hold the answer. */
      return json({
        error: `verdicts cannot record ${decision.verdictColumns.verdict} on this deployment `
          + "— the `verdict` column is not applied here, and `passed` alone would read as FAIL. "
          + "Apply migrations 20260901090000 and 20260901093000, then verify again.",
        reason: "verdict_columns_missing",
        verified: false,
        verdict: decision.verdictColumns.verdict,
        verifier: VERIFIER,
      }, 503);
    }
    const retry = fellBack && !verdictColsMissing
      ? await sr
        .from("verdicts")
        .insert({ ...decision.row, ...decision.verdictColumns, workspace_id: workspaceId })
        .select("*")
        .maybeSingle()
      : (verdictColsMissing && !wordNeedsColumn)
      ? await sr.from("verdicts").insert(decision.row).select("*").maybeSingle()
      : null;
    const evidenceRecorded = { ...evidence.record, columns_present: !fellBack && !verdictColsMissing };
    const stored = retry ? retry.data : firstInsert.data;
    const insErr = retry ? retry.error : firstInsert.error;
    if (insErr && isMissingVerdictsRelation(insErr)) {
      return json({
        error: "verdicts table missing — fail closed",
        reason: "verdicts_table_missing",
      }, 503);
    }
    if (insErr && isVerdictUniqueConflict(insErr)) {
      const { data: existing, error: existingErr } = await sr
        .from("verdicts")
        .select("*")
        .eq("workspace_id", workspaceId)
        .eq("mission_id", missionId)
        .eq("attempt", decision.row.attempt)
        .maybeSingle();
      /* The conflict proved a Verdict for this attempt EXISTS; a failed
       * re-read must not fall through to "verdict write failed", which reads
       * as though nothing was recorded. */
      if (existingErr) {
        /* The database's sentence goes to the log, never the body (audit
         * F115 — this arm outlived the 2026-09-28 pass). */
        logInternalError("verify.existing_verdict_read", existingErr);
        return json({
          error: "a verdict for this attempt is already recorded, but it could not be read back just now",
          reason: "verdict_read_failed",
          code: INTERNAL_ERROR_CODE,
        }, 503);
      }
      if (existing) {
        /* THE OUTCOME IS ATTEMPTED HERE TOO, AND THAT IS NOT REDUNDANT.
         *
         * `mission_outcomes` is UNIQUE on mission_id, so the first successful
         * write wins and every later one returns `already_recorded`. But the
         * first write can FAIL for reasons that have nothing to do with the
         * Verdict — an unpushed migration, an unreadable approvals count — and
         * the Verdict is committed either way. Without this call a mission
         * whose first verify hit `outcome_relation_missing` would never get an
         * outcome row, however many times it was verified afterwards. */
        const outcomeDup = await writeMissionOutcome(sr, {
          workspaceId,
          missionId,
          employeeId: mission.agent_id || null,
          workflowKind: mission.kind || null,
          verdict: existing.verdict ?? null,
          attemptCost: outcomeAttemptCost(
            mission.claim_count,
            attemptCostValue(body.attempt_cost) as Record<string, unknown> | null,
          ),
        });
        return json({
          ok: true,
          verdict_id: existing.id,
          ...outcomeDup,
          passed: existing.passed === true,
          /* The stored word, or null when this plane has no column to hold one.
           * `passed:false` alone cannot tell a FAIL from a verdict nobody could
           * bind, which is the whole reason the column exists. Null here means
           * "not recorded", never "not INCONCLUSIVE".
           *
           * `verdict_reason` and not `reason`: on this handler `reason` has
           * always meant "why you were refused", and the column is a sentence
           * about a Verdict that WAS written. Two different things must not
           * arrive under one key. */
          verdict: existing.verdict ?? null,
          verdict_reason: existing.reason ?? null,
          confidence: existing.confidence ?? null,
          unbound: existing.unbound === true,
          binding: existing.binding || null,
          attempt: existing.attempt,
          /* The stored word, or null when this row carries none — which every
           * reader treats as worker-attested, never as verified. */
          attestation: existing.attestation ?? null,
          verifier: VERIFIER,
          executor: mission.executor || null,
          duplicate: true,
          /* This call wrote no row, so it recorded no evidence — whatever the
           * existing row carries was put there by the call that created it.
           * Reporting `evidence.record` here would credit this request with
           * work it did not do. */
          evidence_recorded: null,
        });
      }
    }
    if (insErr || !stored) {
      return json(internalError("verify.verdict_write", insErr, "verdict write failed"), 500);
    }

    try {
      await appendStoredVerdictChat(sr, { workspace, mission, stored });
    } catch {
      /* chat is a report — a failed line must not unwind the Verdict */
    }

    /* THE SENTENCE THAT HAS TO OUTLIVE THIS RESPONSE.
     *
     * `verdicts` has nine columns and none of them can hold "who says so" for
     * the four fields the machine reported — `attempt_cost` carries its own
     * `source` inside the jsonb, and the other three are bare text. Without
     * this note the provenance would exist only in a response body nobody
     * stores, and the mission page would show a digest and a duration with no
     * word about where either came from. The note is `kind: "note"`, so it is a
     * statement ABOUT evidence and can never be counted AS evidence
     * (`verdict-write.ts` reads only `kind === "verify"`).
     *
     * Best-effort, after the Verdict is committed, exactly like the chat line
     * above: a timeline note must never unwind the artifact it describes. */
    try {
      const { data: lastStep, error: seqErr } = await sr
        .from("mission_steps")
        .select("seq")
        .eq("mission_id", missionId)
        .eq("workspace_id", workspaceId)
        .order("seq", { ascending: false })
        .limit(1)
        .maybeSingle();
      /* A failed seq read is not "no steps yet" — written at seq 1, this note
       * would sit on top of the plan step already there. No note instead. */
      if (seqErr) throw seqErr;
      await sr.from("mission_steps").insert({
        mission_id: missionId,
        workspace_id: workspaceId,
        seq: Number(lastStep?.seq || 0) + 1,
        kind: "note",
        title: evidenceStepTitle(evidenceRecorded),
        detail: evidenceStepDetail(evidenceRecorded),
        payload: {
          stwin_type: EVIDENCE_STEP_TYPE,
          source: CLOUD_VERIFY_SOURCE,
          verdict_attempt: decision.row.attempt,
          ...evidenceRecorded,
        },
      });
    } catch { /* the Verdict landed; its provenance note is best-effort */ }

    /* THE OUTCOME LEDGER, WRITTEN ONCE THE VERDICT IS COMMITTED.
     *
     * AFTER the insert above, deliberately, and awaited rather than fired: the
     * response must be able to say whether it landed. `writeMissionOutcome`
     * cannot throw and resolves to a named status on every path, so this
     * cannot unwind the Verdict — the same contract the chat line and the
     * provenance note already follow, and the same reason `recordModelLaneCall`
     * is shaped that way.
     *
     * `mission_outcomes` existed from 2026-09-01 with its own comment reading
     * "Nothing writes it yet". This call is what ends that sentence. It copies
     * the DECIDED word rather than deriving one from `missions.status`, which
     * is the worker's account of itself; see the module header for why doing
     * this at `close` instead would have re-introduced the collapse
     * 20260901090000 exists to end. */
    const outcome = await writeMissionOutcome(sr, {
      workspaceId,
      missionId,
      employeeId: mission.agent_id || null,
      workflowKind: mission.kind || null,
      verdict: decision.verdictColumns.verdict,
      attemptCost: outcomeAttemptCost(
        mission.claim_count,
        attemptCostValue(body.attempt_cost) as Record<string, unknown> | null,
      ),
    });

    /* WAS THE VERDICT WRITTEN BY A DIFFERENT CREDENTIAL THAN THE WORK?
       *
       * Section 17 of the local-plane chain measured that one claim token can
       * write both and still pass. Until audit v2 (2026-10-20, F4) this was
       * reported beside `enforced: false` and nothing acted on it, so every
       * surface called a self-graded PASS verified.
       *
       * ENFORCED NOW, AS A WORD ON THE ROW, NOT AS A REFUSAL. `decideVerdictRow`
       * decided `attestation` from the step the verdict came from and the first
       * insert stored it; readers call a PASS verified only when the row says
       * `distinct_credential` or its head is authenticated
       * (`verdictRowIsIndependentlyVerified`). The PASS itself is not refused:
       * measured, `morning` sends one token for both the report and the verify
       * call, so a refusal would refuse every real run — it is recorded, and
       * shown as worker-attested.
       *
       * It is NOT called "independent". This handler writes no verdict — stwin
       * does, on the customer's machine — so a field claiming independence would
       * be the fiction section 38 forbids, on the surface built to end them. */
    const credential = decision.credential;
    /* What the stored row actually carries — null when the column is not on
     * this plane, and that null reads as worker-attested everywhere. */
    const attestationRecorded = (stored as Record<string, unknown>).attestation === decision.attestation;

    return json({
      ok: true,
      verdict_id: stored.id,
      passed: stored.passed === true,
      verifier_credential: {
        distinct_from_worker: credential.distinct,
        reason: credential.reason,
        /* Steps beyond the window were not read, so the comparison saw part of
         * the chain. Carried because a partial read that looks total is how a
         * clean answer gets believed. */
        steps_truncated: stepsTruncated,
        enforced: true,
        attestation: decision.attestation,
        /* Why — the token comparison's reason, or the seat's: a second token
         * of the same Mac and a hosted worker's token are still the worker. */
        attestation_reason: decision.attestation_reason,
        verifier_role: decision.verifier_role,
        attestation_recorded: attestationRecorded,
      },
      /* `distinct_credential` or `worker_attested`, decided from the stored
       * steps. Only the first lets a PASS be called verified. */
      attestation: decision.attestation,
      /* What the outcome ledger did, named. `false` with
       * `outcome_status: "outcome_relation_missing"` is the normal answer on a
       * plane where 20260901100000 has not been pushed — the Verdict is
       * unaffected and the caller is told plainly, rather than being left to
       * infer from a missing field. */
      ...outcome,
      /* THE WORD, BESIDE THE BOOLEAN, AND NOT INSTEAD OF IT.
       *
       * `passed` is `verdict === "PASS"` and nothing else, so every caller
       * written against the boolean keeps the meaning it was written against.
       * But `passed:false` spells three different facts — the verifier ruled
       * against the work, the verifier could not decide, the head could not be
       * bound — and a caller that can only see the boolean has to guess which.
       * `verdict` is decided here whether or not the column exists to store it,
       * so it is reported from the decision rather than from the row, with
       * `verdict_recorded` saying plainly whether it survived to disk. */
      verdict: decision.verdictColumns.verdict,
      /* `verdict_reason`, not `reason`: on this handler `reason` has always
       * meant "why you were refused". This is prose about a Verdict that WAS
       * written, and the two must not share a key. */
      verdict_reason: decision.verdictColumns.reason,
      confidence: decision.verdictColumns.confidence,
      evidence_cited: decision.verdictColumns.evidence.length,
      verdict_recorded: !verdictColsMissing,
      unbound: stored.unbound === true,
      binding: stored.binding || null,
      attempt: stored.attempt,
      verifier: VERIFIER,
      executor: mission.executor || null,
      /* WHAT WAS RECORDED, AND BY WHOM — the `lease_checked` shape.
       *
       * `machine_reported` is the machine's account of its own run: a claim,
       * not a measurement, and a caller must not read it as one.
       * `cloud_recorded` is what this side wrote from its own rows.
       * `evidence_authenticated` is always false and says so out loud, for the
       * same reason `head_authenticated` does. */
      evidence_recorded: evidenceRecorded,
    });
  } catch (e) {
    return json(internalError("verify", e), 500);
  }
}));
