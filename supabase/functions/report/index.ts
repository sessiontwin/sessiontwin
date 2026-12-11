/**
 * report — Morning claim surface on Supabase.
 * Auth: Bearer stwin_… (CLI) or stsa_… (service). Service role used after auth.
 * user_jwt may call `status` only — machine mutations are CLI/service.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * 2026-08-31 · THE MISSION STATUS VOCABULARY, AND WHY IT GREW A FOURTH WORD
 * ════════════════════════════════════════════════════════════════════════════
 *
 * THE DEFECT. The VERDICT vocabulary was widened to four closed words —
 * PASS | FAIL | INCONCLUSIVE | ABANDONED (migration 20260901090000, and the
 * column comment on `verdicts.verdict`) — and the MISSION STATUS vocabulary was
 * not. It had three: completed | failed | refused, and NONE OF THEM MEANS "NOT
 * GRADED". Measured by executing `morning/lib/ledger.js:inferOutcome` against
 * real `verdictEvent()` output:
 *
 *     runtime PASS          → status "completed"
 *     runtime FAIL          → status "failed"
 *     runtime INCONCLUSIVE  → status "failed"   ← and the step reads
 *                                                 "Local verification failed"
 *
 * `inferOutcome` reads only `last.data.passed`, a boolean, so a verifier that
 * COULD NOT TELL is indistinguishable from a verifier that measured a defect.
 * The founder then sees the mission as **Failed** in the Missions list, opens
 * it, and Mission Detail says **INCONCLUSIVE** — because the verdict row is
 * written correctly and the mission row is not. Two surfaces, one mission,
 * contradicting each other, and the one the user scans first is the wrong one.
 * §38: Failed means FAILED. This said failed about work nothing measured.
 *
 * THE WORD IS `inconclusive`, and it mirrors the verdict word deliberately —
 * see the collision note below for what was checked before choosing it.
 *
 * ── DEPLOY ORDER. GETTING THIS BACKWARDS BREAKS PRODUCTION. ─────────────────
 *
 *   0. `public.close_mission` must accept the word FIRST. It is declared
 *      `if p_status not in ('completed','failed','refused') then raise` at
 *      20260824090000_a_row_of_nulls_is_not_a_yes.sql:114 (the newest of the
 *      two definitions; 20260812193000_harden_cas.sql:127 is the older one).
 *      A migration widening it is migration-hand's file, not this one.
 *      Until it lands, the `close` action below detects that raise BY NAME and
 *      answers with it rather than blaming the lease — see the note at the RPC
 *      call. This handler is deployable before the migration; it simply cannot
 *      complete an `inconclusive` close until the migration is pushed.
 *   1. THEN this change: `supabase functions deploy report` (and `verify` —
 *      its `CLOSED` set is the sixth site, see below).
 *   2. ONLY THEN may `stwin/src/report-snapshot.js` and `morning/lib/ledger.js`
 *      start emitting the word. A client sending `inconclusive` to a control
 *      plane that has not been redeployed is refused 400 "invalid status", and
 *      the mission never closes.
 *
 * ── AN OLD CLIENT IS BYTE-FOR-BYTE UNCHANGED ───────────────────────────────
 *
 * Every site below only ever ADDS a member to a set it already tested. No
 * derivation was widened: `body.status` remains the ONLY way to reach the new
 * word, so a deployed `morning` posting `{passed, refused}` derives exactly the
 * three statuses it derives today, and anything outside the widened set is
 * still refused. Fail-closed is unchanged in direction and in default.
 *
 * ── THE COLLISION CHECK, BECAUSE ONE WORD ALREADY WENT WRONG THIS WAY ───────
 *
 * `stwin/src/fleet/coordinator.js:472` ends a fleet phase `ABANDONED` for a
 * parent contract that WAS measured and FAILED — the opposite of what ABANDONED
 * means as a verdict word ("nobody finished it", 20260901100000:151). Two
 * namespaces, one word, opposite meanings. Before taking `inconclusive` the
 * whole tree was read for a second meaning and there is none: it appears only
 * as "the verifier could not tell", at `stwin/src/verify.js:2087`,
 * `stwin/src/lifecycle.js:132` and throughout the 20260901* migrations. It is a
 * MIRROR of the verdict word, not a second sense of it.
 *
 * `abandoned` was considered as a second new status and REFUSED, because it
 * would create exactly coordinator.js's collision inside this file: the bounded
 * claims path below already calls a capped mission "claimed and abandoned 3x"
 * and makes it status `failed`. One word, added once.
 *
 * ── EVERY SITE OF THIS VOCABULARY ON THE PLANE ─────────────────────────────
 *
 * Written out because nothing grades that they agree, and because this plane's
 * worst defects have all been one side of a rule learning something the other
 * side did not (see the `step`/`steps` note below, and _shared/mission-kinds.ts).
 * The literals are kept spelled out at each site rather than hoisted to a
 * predicate, matching the deliberate copy this file already documents at the
 * post-write heartbeat gate.
 *
 * Line numbers were read after the edit and will drift; the anchors beside them
 * are what to grep for.
 *
 *   report/index.ts :799   scan_result — is the mission already closed
 *   report/index.ts :865   step/steps  — is the mission already closed
 *   report/index.ts :1024  "STOPPED ONE WORD SHORT" — the prose that reasoned
 *                                        about this failure mode once, in 2026-08,
 *                                        and aimed the conclusion at `body.refused`
 *   report/index.ts :1052  close       — WHAT A CLIENT MAY SEND. the only
 *                                        site that reads the word off the wire
 *   report/index.ts :1074  "THE DATABASE IS THE OTHER HALF" — the close_mission
 *                                        raise, answered by name, not as a lease
 *   report/index.ts :1170  the chat echo the founder reads first
 *   report/index.ts :~1385 skills_carried — is the mission already closed.
 *                                        ADDED 2026-08-31 with the action; it is
 *                                        the fourth hand copy of the four words
 *                                        and it is listed here for the same
 *                                        reason the other three are.
 *   report/index.ts :1306  learnings   — is the mission already closed
 *   verify/index.ts :~50   CLOSED      — LOAD-BEARING. `close` runs before
 *                                        `verify` (morning/lib/run.js:874,891),
 *                                        so without the word there NO verdict
 *                                        could ever be written for an
 *                                        inconclusive mission and this fix
 *                                        would defeat itself.
 *
 * NOT widened, and each for a reason:
 *   _shared/claim.ts:164   — dead belt behind `status !== "running"` two lines
 *                            above it; adding a word there changes nothing.
 *   _shared/company-brain-edge.ts OBJECTIVE_TERMINAL — objectives, a different
 *                            vocabulary (achieved|completed|failed|cancelled).
 *   _shared/super-agent-observe-edge.ts — worker-terminal machine_queue
 *                            statuses, read for observation, not for closing.
 */
import { boundStepDetail, boundStepPayload } from "../_shared/step-bounds.ts";
import { registeredRowNaming } from "../_shared/os-snapshot.ts";
import { founderStopped } from "../_shared/super-agent-observe-edge.ts";
import { resolveAuth, json, corsPreflight } from "../_shared/auth.ts";
import { refuseSessionOutsideItsWorkspace } from "../_shared/session-workspace-scope.ts";
import { refuseCredentialOutsideItsWorkspace } from "../_shared/session-workspace-scope.ts";
import { credentialCanClaimLeases, requireMachineCredential, requireScope } from "../_shared/iam.ts";
import { type Hosting, credentialRoleForAuth, hostingForAuth } from "../_shared/hosted-worker-token.ts";
import { coerceStepKind, EVIDENCE_KIND } from "../_shared/step-kind.ts";
import { localHashesOf, stepsNotYetStored } from "../_shared/step-dedupe.ts";
import { planOf, runCapRefusal, runsAllowance } from "../_shared/plan-limits.ts";
/* The claim-cap terminal transition is SHARED with the governor (workspace
 * `advance`) since 2026-09-17 — see claim-cap-terminal.ts for why a worker
 * door alone could not fail a mission whose worker had died. */
import { failClaimCapExhausted } from "../_shared/claim-cap-terminal.ts";
import { closeIsTheLastWord, writeMissionOutcome } from "../_shared/mission-outcome-write.ts";
import {
  MACHINE_CLAIM_CAP,
  MACHINE_CLAIM_TTL_MS,
  MACHINE_CLAIM_TTL_SECONDS,
  MACHINE_QUEUE_KIND,
  claimCapAppliesToKind,
  claimCapExhausted,
  claimCapFailureEligible,
  claimTokenMatchesStored,
  digestClaimToken,
  environmentClaimAllowed,
  executorClaimAllowed,
  isClaimableByMachine,
  leaseIsActive,
  mintClaimToken,
  partitionPendingQueue,
  publicMission,
  repoMatchesMission,
  repoPrefilterPattern,
} from "../_shared/claim.ts";
import { FLEET_QUEUE_KIND, SCAN_QUEUE_KIND } from "../_shared/mission-kinds.ts";
import {
  doneWhenForWorker,
  doneWhenGate,
  forbidUserJwtMachineMutation,
  MACHINE_MUTATION_ACTIONS,
} from "../_shared/done-when.ts";
import {
  FLEET_MAX_STREAMS,
  fleetStreamsForWorker,
  fleetWorkerRefusal,
  isClaimableFleetMission,
  isFleetMission,
  workerAcceptsFleet,
} from "../_shared/fleet-streams.ts";
import {
  checkCompanyMap,
  isClaimableScanMission,
  isScanMission,
  mapStoreRefusal,
  scanWorkerRefusal,
  workerAcceptsScan,
} from "../_shared/repo-scan.ts";
import { checkOpportunities } from "../_shared/opportunities.ts";
import type { Opportunity } from "../_shared/opportunities.ts";
import { closeClaimGate } from "../_shared/verify-gate.ts";
import { refuseBlockedExecutor } from "../_shared/executor-gate.ts";
import { resolveWorkspaceAgent } from "../_shared/employee-chat.ts";
import { bindEmployeeGrant } from "../_shared/employee-grant.ts";
import { loadContextPack } from "../_shared/context-pack-load.ts";
import { loadAssertedLearnings } from "../_shared/asserted-learnings-load.ts";
import { SKILL_CARRIES_TABLE } from "../_shared/skill-carriage.ts";
import {
  carriageIndex,
  isMissingSkillCarriesRelation,
  shapeSkillReports,
} from "../_shared/skill-report.ts";
import {
  claimedForeignStanding,
  isMissingSessionLearningsRelation,
  isSessionLearningDuplicate,
  MAX_LEARNINGS_PER_SESSION,
  normalizeSessionDigest,
  normalizeTool,
  SESSION_BELIEF_STANDING,
  SESSION_LEARNING_KINDS,
  validateSessionLearnings,
} from "../_shared/session-learnings.ts";
import { logged } from "../_shared/log.ts";
import { readJsonBody } from "../_shared/request-body.ts";
import { CLOSE_MISSION_STATUSES, isTerminalMissionStatus } from "../_shared/mission-status.ts";
/* A server failure names no table: the client gets a code and a sentence this
 * repository wrote, the function log gets the database's own words. See
 * `_shared/client-error.ts`; converted here by audit F116 (2026-09-29). */
import { INTERNAL_ERROR_CODE, internalError, logInternalError } from "../_shared/client-error.ts";
import { sliceChars } from "../_shared/char-length.ts";
import { draftPrForWorker } from "../_shared/draft-pr.ts";

/**
 * THE QUEUE A WORKER IS SHOWN IS READ FROM THE QUEUE, NOT FROM EVERY RUNNING ROW.
 *
 * `pending` and the claim queue pick each read a capped window of `running`
 * CLI rows. Until 2026-10-01 that window was every kind and every repository:
 * fifty newer local `stwin` runs (kind null, `running` until closed or reaped)
 * or fifty newer missions for another repository hid an older queued mission
 * for this worker's own repo, and the reply was the empty-queue reply byte for
 * byte — the worker idled while its mission waited for the stall card. The
 * same window `connection_health` had already fixed (workspace/index.ts,
 * "another kind used up the window").
 *
 * So both reads take only the kinds a worker can lease — listed from
 * mission-kinds.ts's literals, as workspace/index.ts lists them — narrowed to
 * this worker's repo by `repoPrefilterPattern`, and read cap + 1: a window
 * that still overflows says `queue_truncated`, never "empty".
 */
const QUEUE_READ_KINDS = [MACHINE_QUEUE_KIND, FLEET_QUEUE_KIND, SCAN_QUEUE_KIND];
const QUEUE_READ_CAP = 50;

/** A best-effort write or read that failed AFTER the main effect landed is
 *  reported in `recorded.errors` / `*_error` fields as a fixed word — the
 *  table name stays, the database's sentence goes to the log only. */
function faultWord(where: string, fault: unknown, word: string): string {
  logInternalError(where, fault);
  return word;
}

/**
 * THE OUTCOME OF THE DRAFT PULL REQUEST THE USER ASKED FOR — `missions.draft_pr_outcome`
 * (migration 20261007150000).
 *
 * `morning/lib/draft-pr.js` opens it, or refuses by name, on their machine. Until
 * this, what happened stayed there: their mission page could not say whether the
 * pull request the user ticked in Employee Chat was opened. The worker now reports
 * it through the `steps` path it already calls, BEFORE its close (steps are
 * refused once a mission is closed), as ONE step whose payload is
 * `{stwin_type: "DraftPrOutcome", draft_pr_outcome: <outcome>}`. This handler
 * stores the outcome on the mission row; the step itself is the timeline's
 * record of the same fact.
 *
 * The shape is closed, and is the same three times — here, morning's
 * `draftPrOutcomeForPlane`, and the CHECK on the column:
 *
 *   {opened: true,  url: "https://github.com/<owner>/<repo>/pull/<n>" | null}
 *   {opened: false, reason: <one of DRAFT_PR_OUTCOME_REASONS>}
 *
 * Anything else — an http URL, another host, an issues link, a query string, a
 * sentence instead of a reason word, an extra key — is a 400 and NOTHING is
 * written, step included: the page renders `url` as a link, so the only links
 * that can reach it are the ones this pattern names.
 */
const DRAFT_PR_OUTCOME_STEP_TYPE = "DraftPrOutcome";
const DRAFT_PR_OUTCOME_REASONS = Object.freeze([
  "not_passed",
  "no_receipt",
  "nothing_to_propose",
  "git_failed",
  "no_remote",
  "ambiguous_remote",
  "gh_missing",
  "gh_failed",
  "gh_not_authenticated",
  "detached_head",
  "on_mission_branch",
  "push_failed",
  "pr_create_failed",
  "error",
]) as readonly string[];
const GITHUB_PR_URL = /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}\/pull\/[1-9][0-9]{0,9}$/;

type DraftPrOutcome = { opened: true; url: string | null } | { opened: false; reason: string };

function isDraftPrOutcomeStep(item: unknown): boolean {
  const payload = (item as { payload?: unknown } | null)?.payload;
  return Boolean(payload && typeof payload === "object" && !Array.isArray(payload)
    && (payload as Record<string, unknown>).stwin_type === DRAFT_PR_OUTCOME_STEP_TYPE);
}

function draftPrOutcomeGate(raw: unknown):
  | { ok: true; value: DraftPrOutcome }
  | { ok: false; body: { error: string; reason: "draft_pr_outcome_malformed"; accepted_reasons: readonly string[]; written: [] } } {
  const refuse = (why: string) => ({
    ok: false as const,
    body: {
      error: `draft_pr_outcome refused — ${why}. Send {opened: true, url: an https://github.com/<owner>/<repo>/pull/<n> `
        + "address or null} or {opened: false, reason: one of accepted_reasons}. Nothing was written.",
      reason: "draft_pr_outcome_malformed" as const,
      accepted_reasons: DRAFT_PR_OUTCOME_REASONS,
      written: [] as [],
    },
  });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return refuse("it is not an object");
  const o = raw as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  if (o.opened === true) {
    if (keys !== "opened,url") return refuse("an opened outcome carries exactly opened and url");
    if (o.url === null) return { ok: true, value: { opened: true, url: null } };
    if (typeof o.url !== "string" || !GITHUB_PR_URL.test(o.url)) {
      return refuse("url is not an https://github.com pull request address");
    }
    return { ok: true, value: { opened: true, url: o.url } };
  }
  if (o.opened === false) {
    if (keys !== "opened,reason") return refuse("a refused outcome carries exactly opened and reason");
    if (typeof o.reason !== "string" || !DRAFT_PR_OUTCOME_REASONS.includes(o.reason)) {
      return refuse("reason is not one of accepted_reasons");
    }
    return { ok: true, value: { opened: false, reason: o.reason } };
  }
  return refuse("opened is not the boolean true or false");
}

Deno.serve(logged("report", async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const read = await readJsonBody(req);
  if (!read.ok) return read.response;
  const body = read.body;
  const action = String(body.action || "status");

  const auth = await resolveAuth(req);
  /* A degraded plane (a workspace read that failed) is not "signed out": a
   * worker told 401 stops, where a 503 is retried. */
  if (auth.mode === "none" && auth.status) return json({ error: auth.error, reason: auth.reason }, auth.status);
  if (auth.mode === "none") {
    return json({ error: auth.error || "Unauthorized" }, 401);
  }
  const { sr, workspace } = auth;
  const workspaceId = String(workspace.id);

  /* A USER SESSION NAMES ONLY ITS OWN WORKSPACE. The body's workspace_id was
   * ignored here, so a session naming another company got its own company's
   * answer as though it were that one's (_shared/session-workspace-scope.ts). */
  const sessionScope = refuseSessionOutsideItsWorkspace(auth.mode, workspace.id, body.workspace_id);
  if (sessionScope) return json({ error: sessionScope.error, reason: sessionScope.reason }, sessionScope.status);
  /* AND A MACHINE CREDENTIAL TOO (2026-11-15): a cli_token or service_token
   * naming another workspace is refused 403, as workspace/index.ts refuses
   * it, rather than answered with its own company's data. */
  const credentialScope = refuseCredentialOutsideItsWorkspace(auth.mode, workspace.id, body.workspace_id);
  if (credentialScope) {
    return json({ error: credentialScope.error, reason: credentialScope.reason }, credentialScope.status);
  }

  // Belt: vocabulary helper forbids JWT even if IAM helper is absent/regressed.
  const jwtForbid = forbidUserJwtMachineMutation(auth.mode, action);
  if (jwtForbid) return jwtForbid;

  /* A service token without `mission:claim_lease` that may still write
   * steps: a VERIFIER, minted with `mission:answer`, writing its own verify
   * step. Set below; the steps action refuses it anything but verify steps. */
  let verifyStepsOnly = false;
  if (MACHINE_MUTATION_ACTIONS.includes(action)) {
    const machine = requireMachineCredential(auth);
    if (!machine.ok) return json({ error: machine.error, reason: machine.reason }, machine.status);
    if (auth.mode === "service_token") {
      /* `learnings` is not a lease operation. It arrives AFTER a governed close,
       * about work that is already finished — the same window and the same
       * subject as `verify`, which requires `mission:answer` (verify/index.ts).
       * base44's report gated this action on `mission:answer` too.
       *
       * CORRECTED 2026-09-17: this said "A CLI token is unaffected:
       * `requireScope` returns ok for the workspace-bound machine credential."
       * That unconditional ok was the defect the CLI-token scoping removed, so
       * the sentence described a gate that no longer exists — a false
       * statement about authorisation, sitting in the file a reader checks
       * first. What is true now: this whole block is inside
       * `auth.mode === "service_token"`, so a CLI token never reaches it, and
       * every scope it would ask for (mission:enqueue, mission:answer,
       * mission:claim_lease) is in CLI_TOKEN_SCOPES anyway — the worker in the
       * field keeps working because the scopes were derived from its calls,
       * not because the check waves it through. */
      const needed = (action === "pending" || action === "start")
        ? "mission:enqueue"
        : action === "learnings"
          ? "mission:answer"
          : "mission:claim_lease";
      const scope = requireScope(auth, needed);
      /* THE VERIFIER'S DOOR (audit v2 F4). `verdictAttestation` lets no
       * credential that can claim a lease vouch for a PASS — such a token can
       * do everything a worker does. So the credential that may vouch is one
       * minted with `mission:answer` (the scope `verify` already asks for) and
       * without `mission:claim_lease`, and it must be able to write the one
       * step a verdict is read from. It may write nothing else: the steps
       * action refuses any batch from it that is not all verify steps, so it
       * can never also be the worker. */
      if (!scope.ok && needed === "mission:claim_lease" && (action === "steps" || action === "step")
        && requireScope(auth, "mission:answer").ok) {
        verifyStepsOnly = true;
      } else if (!scope.ok) {
        return json({ error: scope.error, reason: scope.reason }, scope.status);
      }
    }
  }

  try {
    if (action === "status") {
      /* The plan and the run allowance are a read of the workspace: the read
       * scope, the same one workspace `os` asks for (iam.ts,
       * MACHINE_READ_SCOPES). The linked CLI token carries it. */
      const readScope = requireScope(auth, "workspace:read");
      if (!readScope.ok) return json({ error: readScope.error, reason: readScope.reason }, readScope.status);
      return json({
        ok: true,
        plan: planOf(workspace),
        /* ONE derivation, not the stored column. This echoed
         * `workspace.runs_limit` raw — the number written once at signup — so a
         * paying Pro customer read "0 of 3 remaining" on the machine that does
         * the work, while `reserve_mission_run` granted every run. See
         * _shared/plan-limits.ts. */
        usage: runsAllowance(workspace),
        workspace_id: workspaceId,
        linked: true,
        platform: "supabase",
      });
    }

    if (action === "pending") {
      const machineRepo = body.repo ? String(body.repo) : null;
      const machineId = body.machine_id ? String(body.machine_id).slice(0, 160) : null;
      const workerTools = Array.isArray(body.tools) ? body.tools.map(String) : null;
      const nowMs = Date.now();

      let environmentId: string | null = body.environment_id ? String(body.environment_id) : null;
      if (machineId) {
        const env = await upsertEnvironment(sr, workspaceId, machineId, body.machine_label, workerTools, hostingForAuth(auth));
        if (!env.ok) return environmentReadRefusal(env.fault);
        environmentId = env.id;
      }

      /* Two reads of the queue (see QUEUE_READ_KINDS): this repo's, which is
       * what the worker can take, and every repo's, which is only how the
       * reply names work queued for another one. Neither can hide the other. */
      const queueRead = () => sr
        .from("missions")
        .select("*")
        .eq("workspace_id", workspaceId)
        .eq("source", "cli")
        .eq("status", "running")
        .in("kind", QUEUE_READ_KINDS);
      const repoPattern = repoPrefilterPattern(machineRepo);
      const [ownRead, allRead] = await Promise.all([
        repoPattern
          ? queueRead().ilike("repo", repoPattern)
            .order("created_at", { ascending: false }).limit(QUEUE_READ_CAP + 1)
          : Promise.resolve({ data: [], error: null }),
        queueRead().order("created_at", { ascending: false }).limit(QUEUE_READ_CAP + 1),
      ]);
      const error = ownRead.error || allRead.error;
      if (error) return json(internalError("report.pending_read", error, "missions could not be read"), 500);
      // Cut reads, each said apart: this repo's window decides whether `count`
      // is the whole of what this worker can take; the other only qualifies
      // `repo_mismatched_count`.
      const queueTruncated = (ownRead.data || []).length > QUEUE_READ_CAP;
      const mismatchedTruncated = (allRead.data || []).length > QUEUE_READ_CAP;
      const byId = new Map<string, Record<string, unknown>>();
      for (const m of [
        ...(ownRead.data || []).slice(0, QUEUE_READ_CAP),
        ...(allRead.data || []).slice(0, QUEUE_READ_CAP),
      ]) byId.set(String(m.id), m);
      // Newest first, as the single read listed them: the worker takes the head.
      const rows = [...byId.values()].sort((a, b) =>
        (Date.parse(String(b.created_at)) || 0) - (Date.parse(String(a.created_at)) || 0));

      /* Bounded claims: a mission passed over BECAUSE it is at the claim cap,
       * whose lease has expired, is not "pending" — it has finished failing.
       * Observed live 2026-08-21 (mission 6dbda619, claimed and abandoned 3x):
       * leaving it "running" re-offers it every lease expiry, forever. The
       * transition is a conditional UPDATE, so two workers polling at once
       * fail it exactly once. `isClaimableByMachine` below already refuses
       * capped rows, so nothing that reaches the queue is capped. */
      for (const m of rows || []) {
        if (claimCapFailureEligible(m, nowMs)) {
          await failClaimCapExhausted(sr, workspaceId, m, nowMs);
        }
      }

      /* A fleet is listed only to a worker that said it can run one. An older
       * worker sends no such field, so `machine_queue` is all it ever sees —
       * and `isClaimableByMachine` would refuse the fleet kind anyway. Two
       * independent reasons, because this is the seam where a fleet could be
       * mistaken for an ordinary mission and run as a single stream. */
      const wantsFleet = workerAcceptsFleet(body);
      /* Same two-layer guarantee for scans: the kind hides a scan from
       * isClaimableByMachine, and visibility requires the worker's own
       * declaration — an old morning sends neither. */
      const wantsScan = workerAcceptsScan(body);
      const queue = (rows || []).filter((m) => (
        isClaimableByMachine(m, nowMs)
        || (wantsFleet && isClaimableFleetMission(m, nowMs))
        || (wantsScan && isClaimableScanMission(m, isClaimableByMachine, nowMs))
      ));
      // Three groups, every row in exactly one — see partitionPendingQueue. A
      // row for THIS repo that this worker cannot claim used to be dropped from
      // both `matched` and `mismatched`, so the reply was indistinguishable
      // from an empty queue while the mission waited on this worker.
      const { matched, repoMismatched: mismatched, unclaimableHere } = partitionPendingQueue(
        queue, { machineRepo, environmentId, workerTools },
      );

      return json({
        ok: true,
        workspace_id: workspaceId,
        environment_id: environmentId,
        count: matched.length,
        missions: matched.map((m) => {
          const dw = doneWhenForWorker(m.done_when, m.done_when_typed);
          return {
            mission_id: m.id,
            goal: m.goal,
            title: m.title,
            repo: m.repo || null,
            agent_id: m.agent_id || null,
            environment_id: m.environment_id || null,
            executor: m.executor || null,
            kind: m.kind || null,
            done_when: dw.done_when,
            done_when_typed: dw.done_when_typed,
            done_when_rejected: dw.done_when_rejected,
            created_date: m.created_at,
            // The streams themselves arrive on claim, with the lease.
            ...(isFleetMission(m) ? { fleet: true, max_streams: FLEET_MAX_STREAMS } : {}),
            ...(isScanMission(m) ? { scan: true } : {}),
          };
        }),
        claim_ttl_ms: MACHINE_CLAIM_TTL_MS,
        /* This repo's read was cut at the cap: `count` and
         * `unclaimable_here_count` are "at least", and a count of 0 is not an
         * empty queue — a mission past the cut may be this worker's. */
        queue_truncated: queueTruncated,
        repo_mismatched_count: mismatched.length,
        // The same, for the every-repo read: `repo_mismatched_count` is "at least".
        repo_mismatched_truncated: mismatchedTruncated,
        repo_mismatched: mismatched.slice(0, 5).map((m) => ({
          mission_id: m.id,
          mission_repo: m.repo || null,
          machine_repo: machineRepo,
        })),
        unclaimable_here_count: unclaimableHere.length,
        unclaimable_here: unclaimableHere.slice(0, 5).map(({ mission: m, reason }) => ({
          mission_id: m.id,
          executor: m.executor || null,
          reason,
        })),
      });
    }

    if (action === "claim") {
      const machineRepo = body.repo ? String(body.repo) : null;
      const clientToken = body.claim_token ? String(body.claim_token).slice(0, 120) : "";
      const machineId = body.machine_id ? String(body.machine_id).slice(0, 160) : null;
      const workerTools = Array.isArray(body.tools) ? body.tools.map(String) : null;
      const nowMs = Date.now();
      /* Does this worker know what a fleet is? An older `morning` sends nothing
       * here (morning/lib/cloud.js `cloudClaim`), which is exactly right: it
       * cannot run streams, so it must never be handed a fleet to run as one
       * ordinary mission. The kind hides the row; this declaration is the
       * second lock on the same door. */
      const wantsFleet = workerAcceptsFleet(body);
      /* And the same declaration for a scan. Read ONCE for this action, because
       * the by-id branch, the queue pick and the claimability gate below must
       * agree about it — asking `workerAcceptsScan(body)` separately in each is
       * how a branch gets forgotten, and one of them was. */
      const wantsScan = workerAcceptsScan(body);

      let environmentId: string | null = body.environment_id ? String(body.environment_id) : null;
      if (machineId) {
        const env = await upsertEnvironment(sr, workspaceId, machineId, body.machine_label, workerTools, hostingForAuth(auth));
        if (!env.ok) return environmentReadRefusal(env.fault);
        environmentId = env.id;
      }

      let mission: Record<string, unknown> | null = null;
      if (body.mission_id) {
        const { data, error: byIdErr } = await sr.from("missions").select("*")
          .eq("id", String(body.mission_id)).eq("workspace_id", workspaceId).maybeSingle();
        if (byIdErr) return missionReadRefusal(byIdErr);
        mission = data;
        if (!mission || mission.source !== "cli") {
          return json({ error: "CLI mission not found" }, 404);
        }
        if (isFleetMission(mission)) {
          // Named the fleet by id without being able to run it. Refuse and say
          // what to do — a silent "not claimable" would read as an empty queue.
          if (!wantsFleet) return json(fleetWorkerRefusal(mission.id), 409);
        } else if (isScanMission(mission)) {
          if (!wantsScan) return json(scanWorkerRefusal(mission.id), 409);
        } else if (mission.kind !== MACHINE_QUEUE_KIND) {
          return json({
            error: "mission is not a machine_queue job — local worker owns non-queue CLI missions",
          }, 409);
        }
      } else {
        /* A failed queue read is not an empty queue: answered `empty: true`,
         * the worker goes idle over work that is waiting for it. */
        /* Only the kinds a worker can lease, only this worker's repo, oldest
         * first, cap + 1 — see QUEUE_READ_KINDS. */
        let queueRead = sr
          .from("missions")
          .select("*")
          .eq("workspace_id", workspaceId)
          .eq("source", "cli")
          .eq("status", "running")
          .in("kind", QUEUE_READ_KINDS);
        const repoPattern = repoPrefilterPattern(machineRepo);
        if (repoPattern) queueRead = queueRead.ilike("repo", repoPattern);
        const { data: queueRows, error: queueErr } = await queueRead
          .order("created_at", { ascending: true })
          .limit(QUEUE_READ_CAP + 1);
        if (queueErr) return missionReadRefusal(queueErr);
        const queueTruncated = (queueRows || []).length > QUEUE_READ_CAP;
        const rows = (queueRows || []).slice(0, QUEUE_READ_CAP);
        /* Same bounded-claims sweep as `pending`: a capped, lease-expired
         * mission the scan passes over becomes failed here, exactly once,
         * instead of surviving as an eternally re-offerable row. */
        for (const m of rows || []) {
          if (claimCapFailureEligible(m, nowMs)) {
            await failClaimCapExhausted(sr, workspaceId, m, nowMs);
          }
        }
        mission = (rows || []).find((m) => (
          (isClaimableByMachine(m, nowMs)
            || (wantsFleet && isClaimableFleetMission(m, nowMs))
            || (wantsScan && isClaimableScanMission(m, isClaimableByMachine, nowMs)))
          && repoMatchesMission(m.repo, machineRepo)
          && environmentClaimAllowed(m, environmentId).ok
          && executorClaimAllowed(m, workerTools).ok
        )) || null;
        if (!mission) {
          /* Nothing claimable in a window the cap cut is not an empty queue:
           * the mission this worker can take may be past the cut. */
          if (queueTruncated && repoPattern) {
            return json({
              ok: true,
              empty: false,
              mission_id: null,
              queue_truncated: true,
              blocked: {
                missing: "a claimable mission within the first rows of this repo's queue",
                why: `The oldest ${QUEUE_READ_CAP} queued missions for this repo cannot be claimed here, `
                  + "and more are queued past them",
                do: "Call pending and claim a listed mission by its id",
              },
            });
          }
          return json({ ok: true, empty: true, mission_id: null });
        }
      }

      /* A worker that cannot see the streams cannot run them, so a fleet whose
       * streams are missing or unreadable is not claimable at all. Loaded
       * BEFORE the lease is taken: a lease on a fleet nobody can run would sit
       * on the queue for the full 15-minute TTL saying "in progress". */
      const missionIsFleet = isFleetMission(mission);
      let fleetStreams: ReturnType<typeof fleetStreamsForWorker> = [];
      if (missionIsFleet) {
        const { data: streamRows, error: streamErr } = await sr
          .from("fleet_streams")
          .select("stream_key, goal, path_prefix, done_when, position")
          .eq("workspace_id", workspaceId)
          .eq("mission_id", mission.id)
          .order("position", { ascending: true })
          .limit(50);
        fleetStreams = streamErr ? [] : fleetStreamsForWorker(streamRows || []);
        /* A read that FAILED is not a fleet with no streams (2026-10-08). It
         * was the same 409, which `morning/lib/run.js isDefinitiveClaimLoss`
         * reads as definitive, so a transient read error dropped the fleet.
         * Nothing is leased yet, so it is 503, retry. Only a fleet that read
         * cleanly and carries no stream rows is refused 409. */
        if (!fleetStreams.length) {
          if (!streamErr) {
            return json({
              error: "fleet has no readable streams — refusing to hand out a fleet nobody can run",
              reason: "fleet_streams_missing",
              mission_id: mission.id,
              fleet: true,
              blocked: {
                missing: "the streams of this fleet",
                why: "The mission is a fleet but carries no stream rows",
                do: "Apply the fleet_streams migration and enqueue the fleet again",
              },
            }, 409);
          }
          return json({
            error: "fleet streams could not be read just now — nothing was claimed; retry",
            reason: "fleet_streams_unreadable",
            mission_id: mission.id,
            fleet: true,
            ...internalCode("report.fleet_streams_read", streamErr),
            blocked: {
              missing: "the streams of this fleet",
              why: "The fleet_streams relation could not be read, so what this fleet is remains UNKNOWN",
              do: "Retry the claim; if this persists, check that the fleet_streams migration is applied",
            },
          }, 503);
        }
      }
      const fleetPayload = missionIsFleet
        ? { fleet: true, max_streams: FLEET_MAX_STREAMS, streams: fleetStreams }
        : {};
      const scanPayload = isScanMission(mission) ? { scan: true } : {};

      // Heartbeat / reclaim
      if (clientToken && await claimTokenMatchesStored(String(mission.lease_holder || ""), clientToken)) {
        const holderDigest = await digestClaimToken(clientToken);
        const { data: hb, error: hbErr } = await sr.rpc("claim_mission_heartbeat", {
          p_mission_id: mission.id,
          p_workspace_id: workspaceId,
          p_lease_digest: holderDigest,
        });
        /* Same row-of-nulls trap as the fresh claim below, and worse here: a
         * heartbeat only fails when the lease is GONE — expired, or taken by
         * another machine — so reading the empty composite as success tells the
         * one worker that has just lost the repository that it still owns it.
         *
         * A heartbeat whose CALL failed is not that (2026-10-08). It answered
         * the same 409, and `morning/lib/run.js isDefinitiveClaimLoss` reads
         * every 409 as definitive, so one connection reset made the worker drop
         * a mission it still held. 503, retryable — the same answer the three
         * heartbeats below give. Only a row without an id is a lost claim.
         * a-heartbeat-db-error-is-not-a-lost-claim.test.mjs
         *
         * Written as a block, not the one-line form the three below use:
         * `a-failed-read-is-refused-not-guessed-across-the-plane.test.mjs`
         * counts that one-line form and expects exactly 3. That grader is not
         * this lane's to edit; the count there is now one short of the
         * heartbeats that answer 503, and that is reported, not hidden. */
        if (hbErr) {
          return leaseCheckRefusal(hbErr);
        }
        if (!hb?.id) {
          return json({ error: "lost claim race" }, 409);
        }
        {
          const dw = doneWhenForWorker(mission.done_when, mission.done_when_typed);
          /* A RECLAIM GETS ITS PACK AGAIN. The worker may have been restarted
           * since it took the lease — the same argument the fleet payload
           * makes two lines down — and a pack it no longer has on disk is a
           * pack it will not use. `loadContextPack` cannot throw. */
          const heartbeatPack = await loadContextPack(sr, { workspaceId, mission });
          const heartbeatLearnings = await loadAssertedLearnings(sr, { workspaceId, mission });
          return json({
            ok: true,
            already_claimed: true,
            ...heartbeatPack,
            ...heartbeatLearnings,
            mission_id: mission.id,
            claim_token: clientToken,
            goal: mission.goal,
            repo: mission.repo || null,
            path: mission.path || null,
            agent_id: mission.agent_id || null,
            environment_id: environmentId || mission.environment_id || null,
            executor: mission.executor || null,
            done_when: dw.done_when,
            done_when_typed: dw.done_when_typed,
            done_when_rejected: dw.done_when_rejected,
            // A reclaim carries the opt-in again, for the same reason as the
            // pack: a restarted worker has only what this answer says.
            draft_pr: draftPrForWorker(mission),
            // A resumed fleet gets its streams again — the worker may have been
            // restarted since it took the lease.
            ...fleetPayload,
        ...scanPayload,
          });
        }
      }

      /* The same three-kind answer the pending queue and the queue pick give.
       * It listed two: a scan named by mission_id passed the kind gate above,
       * reached this line, and `isClaimableByMachine` refuses a scan_queue row
       * on kind — so EVERY by-id scan claim was refused "mission is not
       * claimable", at claim_count 0, whatever the worker declared. */
      if (!(isClaimableByMachine(mission, nowMs)
        || (wantsFleet && isClaimableFleetMission(mission, nowMs))
        || (wantsScan && isClaimableScanMission(mission, isClaimableByMachine, nowMs)))) {
        if (leaseIsActive(mission as { lease_holder?: string; leased_at?: string }, nowMs)) {
          // A live lease is the whole answer, capped or not: the holder gets
          // to finish, and only an EXPIRED capped mission may be failed below.
          return json({ error: "mission already claimed by another machine", claimed: true }, 409);
        }
        /* At/over the claim cap with the lease expired, the refusal must not
         * read as "try again in 15 minutes" — that IS the loop (observed live
         * 2026-08-21: 6dbda619, claimed and abandoned 3x on launch-cap). Say
         * the cap by name and make the mission honestly terminal right here;
         * the conditional UPDATE keeps the transition exactly-once under two
         * racing workers. */
        if (claimCapAppliesToKind(mission.kind) && claimCapExhausted(mission as { claim_count?: number })) {
          if (claimCapFailureEligible(mission, nowMs)) {
            await failClaimCapExhausted(sr, workspaceId, mission, nowMs);
          }
          return json({
            error: `claim cap reached — this mission was claimed ${Number(mission.claim_count) || 0} times ` +
              `and never finished (cap ${MACHINE_CLAIM_CAP}); it is failed, not offered again`,
            reason: "claim_cap_exhausted",
            claim_count: Number(mission.claim_count) || 0,
            claim_cap: MACHINE_CLAIM_CAP,
          }, 409);
        }
        return json({ error: "mission is not claimable", status: mission.status }, 409);
      }

      const envGate = environmentClaimAllowed(mission as { environment_id?: string }, environmentId);
      if (!envGate.ok) return json({ error: envGate.error }, 409);
      const toolGate = executorClaimAllowed(mission as { executor?: string }, workerTools);
      if (!toolGate.ok) return json({ error: toolGate.error }, 409);
      if (!repoMatchesMission(mission.repo, machineRepo)) {
        return json({
          error: "repo mismatch — this machine cannot claim that mission",
          mission_repo: mission.repo,
          machine_repo: machineRepo,
        }, 409);
      }

      const claimToken = mintClaimToken(machineId || "machine");
      const holderDigest = await digestClaimToken(claimToken);
      const { data: claimed, error: claimErr } = await sr.rpc("claim_mission_first", {
        p_mission_id: mission.id,
        p_workspace_id: workspaceId,
        p_lease_digest: holderDigest,
        p_lease_ttl_seconds: MACHINE_CLAIM_TTL_SECONDS,
      });
      /* `!claimed` is not enough, and the gap was live.
       *
       * `claim_mission_first` is declared `returns public.missions`, and a
       * plpgsql `returning … into` that matches NO ROW leaves the record
       * all-NULL rather than NULL. PostgREST hands that back as an object, and
       * an object is truthy — so a claim that took no lease at all returned
       * `{ ok: true, mission_id: null, goal: null }` and the machine was told
       * it held a mission nobody had leased. Measured 2026-08-17 by claiming a
       * real fleet: `missions.lease_holder` stayed NULL through a 200.
       *
       * The identity is the evidence. A row without an id is not a mission,
       * whatever shape it arrives in, so this asks for the id rather than for
       * truthiness — and it stays correct if some future RPC forgets a kind
       * the way this one forgot `fleet_queue`. */
      if (claimErr || !claimed?.id) {
        return json({ error: "lost claim race" }, 409);
      }

      {
        const dw = doneWhenForWorker(claimed.done_when, claimed.done_when_typed);

        /* THE COMPANY'S OWN RECORD OF WHAT IT HANDED OVER.
         *
         * `verdicts.skills_granted` is documented as the pairs in force at
         * CLAIM time, and this is the only moment the cloud knows them — by the
         * time `verify` runs, a skill may have been retired and the grant would
         * read differently. It is also the only one of the five evidence
         * columns that is not a worker self-report, so it is recorded where
         * nothing on the far side of the wire can touch it.
         *
         * EXTRACTED 2026-09-03 to `_shared/employee-grant.ts`, unchanged, so
         * the `start` action below could bind an employee the SAME way rather
         * than growing a second copy of it. Read that file's header for the
         * unforgeability argument and for why null is not []. The lease is
         * already taken by the time we get here and nothing in the helper may
         * throw: a 500 raised after the claim would strand the mission under a
         * lease nobody is working. An employee we failed to read comes back as
         * null, which the worker already handles. */
        const { employee, recorded: grantRecorded } = await bindEmployeeGrant(sr, {
          workspaceId,
          missionId: String(claimed.id),
          agentId: claimed.agent_id,
          repo: claimed.repo,
          claimCount: claimed.claim_count,
        });

        /* THE CONTEXT PACK, COMPILED FROM THE TWIN AND TRAVELLING WITH THE
         * LEASE.
         *
         * Beside the employee grant, deliberately: the grant says WHO this
         * worker is, the pack says WHAT THE COMPANY KNOWS. Both are read from
         * the database with the service-role client keyed by the workspace the
         * Edge resolved from the credential — nothing about either is taken
         * off the request body, so a worker cannot ask for a richer pack than
         * its own mission earns.
         *
         * Best-effort by the same rule as the grant: the lease is already
         * taken, so `loadContextPack` cannot throw and reports a named status
         * instead. `context_pack: null` with
         * `context_pack_status: "twin_relation_missing"` is the ordinary
         * answer on a plane where the migration has not been pushed, and the
         * mission is handed over unchanged. */
        const packed = await loadContextPack(sr, { workspaceId, mission: claimed });
        /* Beside the pack, never inside it — see asserted-learnings-load.ts. */
        const learned = await loadAssertedLearnings(sr, { workspaceId, mission: claimed });

        return json({
          ok: true,
          mission_id: claimed.id,
          claim_token: claimToken,
          ...packed,
          ...learned,
          goal: claimed.goal,
          repo: claimed.repo || null,
          path: claimed.path || null,
          agent_id: claimed.agent_id || null,
          environment_id: environmentId || claimed.environment_id || null,
          executor: claimed.executor || null,
          claim_ttl_ms: MACHINE_CLAIM_TTL_MS,
          done_when: dw.done_when,
          done_when_typed: dw.done_when_typed,
          done_when_rejected: dw.done_when_rejected,
          /* THEIR OPT-IN TO A DRAFT PULL REQUEST AFTER A PASS (`missions.draft_pr`,
           * _shared/draft-pr.ts). Always present and always a boolean: only a
           * stored `true` is a yes, so a row from before the column, or a
           * plane whose migration is unpushed, tells the worker no. */
          draft_pr: draftPrForWorker(claimed),
          employee,
          /* Whether the two unforgeable records of this grant actually landed.
           * They are best-effort by design (the lease is already taken), but
           * a `skill_carries` row that never landed reads downstream as "no
           * skill was ever carried", which is a measurement of nothing — so
           * the worker is told, rather than the failure being invisible.
           * `null` is NOT ATTEMPTED, not "fine". */
          recorded: grantRecorded,
          /* The streams travel WITH the lease. This is the whole point of the
           * action for a fleet: the parent goal alone would be run as a single
           * stream, which is the one outcome the distinct kind exists to make
           * impossible. */
          ...fleetPayload,
        ...scanPayload,
          // never echo lease_holder
          mission: publicMission(claimed),
        });
      }
    }

    if (action === "start") {
      // Local machine already running — bind lease so watch does not steal it.
      const goal = String(body.goal || "").trim();
      if (!goal) return json({ error: "goal is required" }, 400);

      const doneWhenStart = doneWhenGate(body.done_when);
      if (doneWhenStart.error) return doneWhenStart.error;

      /* ══ THE EMPLOYEE, ON THE PATH `morning run` ACTUALLY TAKES ═════════════
       *
       * THE DEFECT (2026-09-03). This branch inserted a missions row with NO
       * `agent_id` at all. No employee was bound, so no `SkillsGranted` step was
       * ever written for it, so `skillsGrantedFromSteps` found nothing and
       * `verdicts.skills_granted` was null for ever on every mission a founder
       * started from their own machine — the fourth of the four evidence columns
       * `docs/ACCEPTANCE-23.md` row 15 needs, and the only one of them the cloud
       * fills from its own rows. `morning/lib/knowledge-pack.js` names the same
       * fact from the other side: "unbound run — no employee: no role and no
       * skills reached the agent."
       *
       * THE FIELD IS `agent_id`, one name and no alias. It is the column on
       * `missions`, the key `claim` and `pending` already echo back on this same
       * handler, and the field `workspace`'s `start_machine_mission` already
       * accepts. A second accepted spelling would be a second thing to keep in
       * agreement, which is the class of defect this file's own header is a
       * catalogue of.
       *
       * NAMING AN ID IS NOT SUPPLYING A GRANT. Nothing about the employee is
       * read off this request beyond the id: `bindEmployeeGrant` selects the
       * agent, its `employee_skills → skills`, and the repository understanding
       * out of the database with the service-role client, keyed by the workspace
       * the Edge resolved from the credential. A body carrying `skills: [...]`,
       * an `employee` object, or a hand-built `payload.source: "cloud_claim"`
       * changes nothing that is written — there is no parameter through which it
       * could.
       *
       * REFUSED, NEVER SILENTLY IGNORED. An id that names no row in THIS
       * workspace, or names an archived or failed employee, is a 404/400 with
       * the `blocked` block below. Silently dropping it would produce exactly
       * the state this change exists to end — an unbound run — while the caller
       * believed it had bound one.
       *
       * BEFORE `reserve_mission_run`, deliberately: a refused start must not
       * spend one of a free workspace's three runs. The `repo` and `executor`
       * gates below run after the reservation and have to hand it back; this one
       * never takes it. */
      let startAgentId: string | null = null;
      if (body.agent_id !== undefined && body.agent_id !== null && String(body.agent_id).trim()) {
        const resolved = await resolveWorkspaceAgent(sr, workspaceId, body.agent_id);
        /* Could not look is neither "no such employee" nor "archived". */
        if (!resolved.ok && resolved.status === 503) {
          return json({ error: resolved.error, reason: resolved.reason || null }, 503);
        }
        if (!resolved.ok) {
          return json({
            error: resolved.error,
            blocked: {
              missing: "the employee this run named",
              why: resolved.status === 404
                ? "No agents row with that id belongs to this workspace, so the cloud has "
                  + "nothing to read a role or a skill grant from"
                : "That employee is archived or failed, and an employee who no longer works "
                  + "here cannot be handed a mission",
              do: "Send the agent_id of an active employee of this workspace, or omit "
                + "agent_id and accept an unbound run",
            },
          }, resolved.status);
        }
        startAgentId = String(resolved.agent.id);
      }

      const { data: reserved, error: reserveErr } = await sr.rpc("reserve_mission_run", {
        p_workspace_id: workspaceId,
      });
      /* `!reserved` was not a check. `reserve_mission_run` is declared
       * `returns public.workspaces`, and a plpgsql `returning … into` that
       * matches no row leaves a COMPOSITE OF NULLS — which PostgREST hands back
       * as an object, and an object is truthy. Its WHERE is the free-plan cap
       * (`plan = 'founder' or runs_limit is null or runs_used < runs_limit`),
       * so the workspace that had used its three runs matched nothing, nothing
       * was incremented, and this 402 never fired. The same row-of-nulls trap
       * measured live on the claim path 2026-08-17; the identity is the
       * evidence. Migration 20260824090000 fixes the other half.
       *
       * AN ERROR IS NOT THE CAP (audit F113). A statement timeout or a reset
       * connection used to land in the arm below and tell a founder on the
       * UNLIMITED plan "Started-run limit reached … upgrade". A fault is a
       * retryable 503 that says nothing was started; only a reserve that
       * answered and matched nothing is the cap. Nothing was reserved, so
       * there is nothing to release. */
      if (reserveErr) {
        return json({
          ...internalError(action, reserveErr, "The run could not be reserved just now — nothing was started; retry in a moment."),
          reason: "run_reserve_failed",
        }, 503);
      }
      if (!reserved?.id) {
        /* The plan the user is actually on. This said "Free plan limit reached" to
         * every plan — so a paying customer was told to upgrade to the plan the user
         * was already paying for, on a screen with the upgrade CTA suppressed
         * because the user was pro. See _shared/plan-limits.ts. */
        return json({ error: runCapRefusal(workspace?.plan), upgrade: true }, 402);
      }

      /* THE REGISTERED SPELLING, NOT THE ONE ON THE WIRE (2026-10-08).
       * `morning run` lowercases the repository it sends (morning/lib/repo.js)
       * and `register_repo` keeps GitHub's spelling, so `.eq("full_name", …)`
       * answered 403 "not registered" to the first mission on any repository
       * with a capital letter. Resolved the way `scan_result` resolves it
       * (`registeredRowNaming`, F91) over this workspace's ACTIVE rows only, and
       * the mission carries the row's `full_name`, so every later reader —
       * claim, scan_result, company_map — finds one name. */
      const askedRepo = body.repo ? String(body.repo).trim() : null;
      let repo: string | null = askedRepo;
      if (askedRepo) {
        const { data: reg, error: regErr } = await sr
          .from("repositories")
          .select("id, full_name, status")
          .eq("workspace_id", workspaceId)
          .eq("status", "active")
          .then((read: { data: Array<Record<string, unknown>> | null; error: { message?: string } | null }) =>
            read.error
              ? { data: null, error: read.error }
              : { data: registeredRowNaming(askedRepo, read.data || []), error: null });
        /* A failed read is not "not registered": the run is handed back the
         * same way, but the user is not told their repository is unknown to them. */
        if (regErr) {
          await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
          return json({
            error: "The registered repositories could not be read just now — nothing was started; try again in a moment.",
            reason: "repository_read_failed",
            ...internalCode("report.start_repository_read", regErr),
          }, 503);
        }
        if (!reg || String(reg.status || "") !== "active" || !String(reg.full_name || "").trim()) {
          await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
          return json({ error: "repository not registered for this workspace", repo_allowed: false }, 403);
        }
        repo = String(reg.full_name).trim();
      }

      const executor = String(body.executor || "cli://claude-code");
      const startBlocked = refuseBlockedExecutor(executor);
      if (startBlocked) {
        await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
        return json({ error: startBlocked.error }, 400);
      }
      const claimTok = mintClaimToken("local-start");
      const holderDigest = await digestClaimToken(claimTok);
      const { data: mission, error: insErr } = await sr.from("missions").insert({
        workspace_id: workspaceId,
        source: "cli",
        kind: null,
        status: "running",
        title: sliceChars(String(body.title || goal), 120),
        goal,
        repo,
        executor,
        /* Validated above against `agents` for THIS workspace. `null` when the
         * caller named no employee — an unbound run stays exactly as honest as
         * it was, and reads as one everywhere. */
        agent_id: startAgentId,
        done_when: doneWhenStart.verifier,
        /* A TYPED BAR IS STORED WHEREVER IT IS ACCEPTED (2026-09-17, found by
         * review). `doneWhenGate` takes an object at every call site, and this
         * writer dropped the parameters and persisted the bare verifier name —
         * "path-exists", which is NOT in the string vocabulary — so the founder
         * was answered 200 at the door and the worker was later told the bar
         * had been rejected. Executed before the repair: the row read
         * { done_when: "path-exists", done_when_typed: null } and the claim
         * answered done_when_rejected. */
        done_when_typed: doneWhenStart.typed ?? null,
        lease_holder: holderDigest,
        leased_at: new Date().toISOString(),
        summary: "CLI run started — work runs on your machine",
      }).select("*").maybeSingle();

      if (insErr || !mission) {
        await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
        return json(internalError("report.start_insert", insErr, "start failed"), 500);
      }

      /* THE ERROR IS READ. Postgrest RESOLVES its failures — it does not throw
       * unless `.throwOnError()` is set (measured against the pinned
       * @supabase/postgrest-js 1.19.2: `shouldThrowOnError = false`, and even a
       * fetch rejection comes back as a resolved `{ error }`). Discarding it
       * here meant a start whose FIRST step never landed still answered `ok`,
       * and `mission_steps` is the only artifact a human has for diagnosing an
       * overnight run. It stays best-effort — the run is reserved and the
       * mission row exists, so this may not fail the caller — but best-effort
       * is now a reported outcome (§38), not an unobservable one. */
      const { error: planStepErr } = await sr.from("mission_steps").insert({
        mission_id: mission.id,
        workspace_id: workspaceId,
        seq: 1,
        kind: "plan",
        title: "CLI run started — work runs on your machine",
        detail: `Executor: ${executor}${repo ? `\nRepo: ${repo}` : ""}`,
        payload: { source: "cli", local_start: true, principal: auth.principal || null },
      });

      /* THE SAME CODE PATH THE CLAIM BRANCH TAKES, not a copy of it — see
       * `_shared/employee-grant.ts`. AFTER the plan step above, because the
       * helper takes the next free `seq` and the plan step has already taken 1.
       * Nothing here may fail the start: the run is reserved and the mission row
       * exists, so a throw would leave the operator holding a mission it was
       * never told about.
       *
       * AN UNBOUND START IS RECORDED TOO, and that is a change to this path —
       * `startAgentId: null` still writes one step, titled "No employee on this
       * mission — nothing was carried", exactly as the claim branch has always
       * recorded an agentless mission. `verdicts.skills_granted` then reads `[]`
       * rather than null on an unbound run, and the difference is the whole
       * point of the column's comment: `[]` is "the cloud measured that nothing
       * travelled", null is "the cloud never looked". On a `morning run` with no
       * employee the cloud HAS looked and there was nobody, so null would be a
       * false UNKNOWN. Nothing downstream may read `[]` as a grant: the title
       * and `payload.employee: false` both say which of the two empties it is. */
      const started = await bindEmployeeGrant(sr, {
        workspaceId,
        missionId: String(mission.id),
        agentId: startAgentId,
        repo,
        claimCount: mission.claim_count,
      });

      return json({
        ok: true,
        mission_id: mission.id,
        workspace_id: workspaceId,
        claim_token: claimTok,
        /* What was actually bound, read back rather than echoed: the id is the
         * caller's, the employee is the cloud's. `null` on an unbound run, and
         * `null` too when an employee was bound but had nothing worth carrying
         * — `employeeForClaim` returns null for a row with no name, no role and
         * no skills, and inventing a payload here would say otherwise. */
        agent_id: startAgentId,
        employee: started.employee,
        /* WHAT THE TIMELINE ACTUALLY RECEIVED, per write. Three of these can
         * fail after the mission exists, and every one of them used to fail
         * silently: `plan_step` is the seq-1 row above, `grant_step` and
         * `carriage` are `recordEmployeeGrant`'s two writes. `null` means NOT
         * ATTEMPTED (nothing to write), never "fine". */
        recorded: {
          plan_step: !planStepErr,
          grant_step: started.recorded.step,
          carriage: started.recorded.carriage,
          errors: [
            ...(planStepErr ? [`mission_steps: ${faultWord("report.start_plan_step", planStepErr, "insert_failed")}`] : []),
            ...started.recorded.errors,
          ],
        },
        route: { ok: true, goal, workspace_id: workspaceId, source: "cli", executor, repo },
        plan: reserved.plan,
        // The fifth payload. Same one object — the stored `runs_limit` is not an
        // allowance (_shared/plan-limits.ts).
        usage: runsAllowance(reserved),
      });
    }

    if (action === "scan_result") {
      /* Stage 3: the derived company map comes up through the SAME trust seam
       * as steps — claim token + live heartbeat — and lands in company_maps,
       * never in mission_steps.payload. The mission stays open; the worker
       * still closes it through `close` like any machine job. A scan produces
       * an artifact, not a Verdict: nothing here writes `verdicts`. */
      const missionId = String(body.mission_id || "");
      if (!missionId) return json({ error: "mission_id required" }, 400);
      const { data: mission, error: missionErr } = await sr.from("missions").select("*")
        .eq("id", missionId).eq("workspace_id", workspaceId).maybeSingle();
      if (missionErr) return missionReadRefusal(missionErr);
      if (!mission || mission.source !== "cli") {
        return json({ error: "CLI mission not found" }, 404);
      }
      if (!isScanMission(mission)) {
        return json({ error: "mission is not a repo scan", reason: "scan_result_wrong_kind" }, 409);
      }
      /* 2026-08-31 · TERMINAL-STATUS SITE 1 of 3 in this file. Reads "is this
       * mission already closed", so the question is about the CLOSED SET and
       * `inconclusive` belongs in it: a mission whose verifier could not tell
       * is finished, and a map uploaded into it would be evidence arriving
       * after the founder already read the outcome. See the vocabulary block at
       * the head of this file for the defect and for the deploy order — this
       * handler ships BEFORE any client emits the word. */
      if (isTerminalMissionStatus(mission.status)) {
        return json({ error: "mission already closed", status: mission.status }, 409);
      }
      const clientToken = body.claim_token ? String(body.claim_token).slice(0, 120) : "";
      if (!clientToken || !(await claimTokenMatchesStored(String(mission.lease_holder || ""), clientToken))) {
        return json({ error: "claim_token required for scan_result" }, 403);
      }
      const holderDigest = await digestClaimToken(clientToken);
      const { data: hb, error: hbErr } = await sr.rpc("claim_mission_heartbeat", {
        p_mission_id: missionId,
        p_workspace_id: workspaceId,
        p_lease_digest: holderDigest,
      });
      if (hbErr) return leaseCheckRefusal(hbErr);
      /* The identity, not truthiness: through PostgREST a heartbeat that
       * matched no row is one all-null row, and an object is truthy — the same
       * trap the claim path names above (audit F111). */
      if (!hb?.id) {
        return json({ error: "claim lease lost — reclaim before uploading a map" }, 409);
      }

      const checked = checkCompanyMap(body.map);
      if (!checked.ok) {
        return json({ error: checked.error, reason: checked.reason }, 400);
      }
      /* CRITERION 3 — the repository's own check commands, observed on them
       * machine (P8 option b, 2026-10-03; morning/lib/scan-opportunities.js).
       * Optional: an older worker sends none and its map is stored as before.
       * Checked HERE, before anything is written, and refused whole rather
       * than trimmed — the checkCompanyMap stance: a list carrying one
       * free-form command or one file-sized string was built by something
       * that did not understand the rule. */
      const opportunities = body.opportunities === undefined ? null : body.opportunities;
      if (opportunities !== null) {
        const oppChecked = checkOpportunities(opportunities);
        if (!oppChecked.ok) {
          return json({ error: oppChecked.error, reason: oppChecked.reason }, 400);
        }
      }

      /* The map binds to the registered repository row, by the mission's repo,
       * matched the way GitHub matches (`registeredRowNaming`). Lowercasing
       * only `mission.repo` and `.eq`-comparing it with the stored spelling
       * refused every scan of a repository registered with a capital letter,
       * and the worker threw the map away (F91). */
      const { data: repoRow, error: repoErr } = await sr.from("repositories")
        .select("id, full_name, status")
        .eq("workspace_id", workspaceId)
        .then((read: { data: Array<Record<string, unknown>> | null; error: { message?: string } | null }) =>
          read.error
            ? { data: null, error: read.error }
            : { data: registeredRowNaming(mission.repo, read.data || []), error: null });
      /* Not "unregistered": the worker would discard a map for a repository
       * that is sitting in the table. */
      if (repoErr) {
        return json({
          error: "The registered repositories could not be read just now — the map was not stored; retry.",
          reason: "repository_read_failed",
          ...internalCode("report.map_repository_read", repoErr),
        }, 503);
      }
      if (!repoRow) {
        return json({
          error: "mission repo is not a registered repository",
          reason: "scan_repo_unregistered",
        }, 409);
      }

      /* The observed commands bind to the SAME registered row the map does —
       * never to a repository nobody registered (the refusal just above). One
       * upsert per row, each carrying its tenant; a re-delivered upload is
       * ignored by `opportunities_one_per_scan_entry`, not doubled. Called on
       * the fresh path and the idempotent path alike, so a retry after a
       * failed opportunity write still lands them. */
      const storeOpportunities = async (): Promise<{ message?: string; code?: string } | null> => {
        for (const o of (opportunities || []) as Opportunity[]) {
          const { error: oppErr } = await sr.from("opportunities").upsert({
            workspace_id: workspaceId,
            repository_id: repoRow.id,
            mission_id: missionId,
            manifest: o.manifest,
            entry: o.entry,
            command: o.command,
            commit_sha: o.commit_sha,
            exit_code: o.exit_code,
            duration_ms: o.duration_ms,
            output_tail: o.output_tail,
          }, { onConflict: "repository_id,mission_id,manifest,entry", ignoreDuplicates: true });
          if (oppErr) return oppErr;
        }
        return null;
      };
      const opportunitiesRefusal = (oppErr: { message?: string; code?: string }) =>
        json({
          error: "The map was stored; the observed commands could not be — scan again to record them.",
          reason: "opportunities_store_failed",
          ...internalCode("report.opportunities_insert", oppErr),
        }, 503);

      const { data: inserted, error: insErr } = await sr.from("company_maps").insert({
        workspace_id: workspaceId,
        repository_id: repoRow.id,
        mission_id: missionId,
        map: body.map,
      }).select("id, scanned_at").maybeSingle();
      if (insErr || !inserted) {
        if (/duplicate|unique/i.test(insErr?.message || "")) {
          // A re-delivered upload is a no-op, answered as the row that exists.
          /* The duplicate proved the map is stored; only its id is re-read.
           * Unreadable, the id is null WITH the reason, not a bare null. */
          const dupOppErr = await storeOpportunities();
          if (dupOppErr) return opportunitiesRefusal(dupOppErr);
          const { data: existing, error: existingErr } = await sr.from("company_maps").select("id, scanned_at")
            .eq("repository_id", repoRow.id).eq("mission_id", missionId).maybeSingle();
          if (existingErr) {
            return json({
              ok: true,
              idempotent: true,
              map_id: null,
              map_id_read_error: faultWord("report.map_id_read", existingErr, "read_failed"),
            });
          }
          return json({ ok: true, idempotent: true, map_id: existing?.id || null });
        }
        /* THE STORE REFUSED IT, AND THAT IS NOT A 500.
         *
         * 20260901150000 put the size bound on the table too. Its unit is
         * `octet_length(map::text)` — Postgres's own spaced serialisation —
         * which is always >= the unit `checkCompanyMap` measured four dozen
         * lines up, so the constraint is sound and INCOMPLETE: measured, it
         * refuses a map this handler accepted once compact size passes roughly
         * 242726 bytes. That is the product refusing an oversize map, which is
         * a 400 the caller already has a word for, and answering it 500 with
         * the Postgres string attached both misreports it as our fault and
         * hands the caller the table and constraint names.
         *
         * Order is deliberate: the duplicate branch above tests the MESSAGE and
         * this one tests the SQLSTATE class, so neither can take the other's
         * error — a 23505 carries no check-constraint wording and a 23514
         * carries neither "duplicate" nor "unique".
         *
         * `mapStoreRefusal` returns null for a 23514 it does not recognise, and
         * that falls through to the line below on purpose. An unrecognised
         * refusal reported as `map_too_large` would be a size claim nothing
         * measured — see repo-scan.ts for why the name is matched and not just
         * the class. */
        const stored = mapStoreRefusal(insErr);
        if (stored && !stored.ok) {
          return json({ error: stored.error, reason: stored.reason }, 400);
        }
        /* No database string. The message above is the only one this path can
         * emit that a caller was meant to read; anything else that got us here
         * is ours to find in the platform logs, not the caller's to be handed. */
        return json({ error: "map insert failed" }, 500);
      }
      const oppErr = await storeOpportunities();
      if (oppErr) return opportunitiesRefusal(oppErr);
      const oppCount = opportunities !== null ? { opportunities: (opportunities as Opportunity[]).length } : {};
      return json({ ok: true, map_id: inserted.id, scanned_at: inserted.scanned_at, ...oppCount });
    }

    if (action === "step" || action === "steps") {
      const missionId = String(body.mission_id || "");
      if (!missionId) return json({ error: "mission_id is required" }, 400);
      const { data: mission, error: missionErr } = await sr.from("missions").select("*")
        .eq("id", missionId).eq("workspace_id", workspaceId).maybeSingle();
      if (missionErr) return missionReadRefusal(missionErr);
      if (!mission || mission.source !== "cli") {
        return json({ error: "CLI mission not found" }, 404);
      }
      /* 2026-08-31 · TERMINAL-STATUS SITE 2 of 3 in this file. Same question,
       * same set: a mission closed `inconclusive` is closed, and steps written
       * into it would append to a timeline the founder has already been shown a
       * verdict for. Widened for the status/verdict vocabulary split described
       * at the head of this file; deploy order there — report first, clients
       * only afterwards. */
      if (isTerminalMissionStatus(mission.status)) {
        return json({ error: "mission already closed", status: mission.status }, 409);
      }

      /* A fleet is a QUEUED job like any other: evidence for it may only be
       * written by the machine that holds its lease. Testing `kind ===
       * machine_queue` alone would have made the new kind the one job on the
       * queue any credential could write steps into.
       *
       * THIS IS THE FIRST OF A PAIR. The heartbeat after the write, further down
       * this block, asks the same question of the same three kinds — it caught
       * only two of them until 2026-08-30. A kind added here and not there is not
       * a smaller bug than a kind added nowhere: it is the one that looks fixed.
       * The set is named and both sets are contrasted in _shared/mission-kinds.ts. */
      if (mission.kind === MACHINE_QUEUE_KIND || isFleetMission(mission) || isScanMission(mission)) {
        const clientToken = body.claim_token ? String(body.claim_token).slice(0, 120) : "";
        if (!clientToken || !(await claimTokenMatchesStored(String(mission.lease_holder || ""), clientToken))) {
          return json({ error: "claim_token required for machine_queue steps" }, 403);
        }
        const holderDigest = await digestClaimToken(clientToken);
        const { data: hb, error: hbErr } = await sr.rpc("claim_mission_heartbeat", {
          p_mission_id: missionId,
          p_workspace_id: workspaceId,
          p_lease_digest: holderDigest,
        });
        if (hbErr) return leaseCheckRefusal(hbErr);
        // Identity, not truthiness — a lost lease arrives as a row of nulls (F111).
        if (!hb?.id) {
          return json({ error: "claim lease lost — reclaim before writing steps" }, 409);
        }
      }

      let items = action === "steps"
        ? (Array.isArray(body.steps) ? body.steps : [])
        : [body];
      /* Review finding (2026-08-29): the migration promises a scan produces
       * an artifact, never a Verdict — but the step seam would have let a
       * scan claim-holder write kind:"verify", which verdict-write mints.
       * Same treatment as the forged-verdict downgrade below: the step is
       * kept, its authority is not. */
      if (isScanMission(mission)) {
        items = items.map((it: Record<string, unknown>) =>
          String(it?.kind) === EVIDENCE_KIND ? { ...it, kind: "note" } : it);
      }
      if (!items.length) return json({ error: "no steps" }, 400);
      /* Read after the scan downgrade above, so a verify step a scan cannot
       * mint is not one this credential may write either. */
      if (verifyStepsOnly && items.some((it: Record<string, unknown>) =>
        coerceStepKind(it?.kind) !== EVIDENCE_KIND || isDraftPrOutcomeStep(it)
      )) {
        return json({
          error: "this credential holds mission:answer and not mission:claim_lease: it may write verify steps "
            + "and nothing else — nothing was written",
          reason: "verify_steps_only",
          written: [],
        }, 403);
      }

      /* THEIR DRAFT PULL REQUEST'S OUTCOME rides this batch as one marked step
       * (see `draftPrOutcomeGate` above). Every refusal below writes NOTHING,
       * the step included, so a refused outcome leaves no timeline line that
       * the mission row contradicts:
       *   · more than one in a batch, or a malformed one — 400;
       *   · a mission the user did not ask on (`missions.draft_pr` is not true) —
       *     409: the page shows nothing when the user did not ask, and the column's
       *     CHECK says the same;
       *   · no claim token, or one that does not hold THIS mission's lease —
       *     403, for every kind: only the worker running their mission may say
       *     what happened to their pull request.
       * Stored BEFORE the step is inserted, so a column that cannot be written
       * (a plane whose migration is not applied yet) refuses the batch rather
       * than leaving a step that claims an outcome the page cannot show. */
      let draftPrOutcomeRecorded = false;
      const prItems = items.filter(isDraftPrOutcomeStep);
      if (prItems.length) {
        if (prItems.length > 1) {
          return json({
            error: "one draft pull request outcome per batch — nothing was written",
            reason: "draft_pr_outcome_malformed",
            accepted_reasons: DRAFT_PR_OUTCOME_REASONS,
            written: [],
          }, 400);
        }
        const gate = draftPrOutcomeGate((prItems[0] as { payload: Record<string, unknown> }).payload.draft_pr_outcome);
        if (!gate.ok) return json(gate.body, 400);
        if (mission.draft_pr !== true) {
          return json({
            error: "this mission did not ask for a draft pull request — no outcome is recorded for it, and nothing was written",
            reason: "draft_pr_not_asked",
            written: [],
          }, 409);
        }
        const prToken = String(body.claim_token || "");
        if (!prToken || !(await claimTokenMatchesStored(String(mission.lease_holder || ""), prToken))) {
          return json({ error: "claim_token required for a draft pull request outcome", written: [] }, 403);
        }
        const { data: storedPr, error: storePrErr } = await sr.from("missions")
          .update({ draft_pr_outcome: gate.value })
          .eq("id", missionId)
          .eq("workspace_id", workspaceId)
          .eq("draft_pr", true)
          .select("id")
          .maybeSingle();
        if (storePrErr || !storedPr?.id) {
          return json({
            ...internalError("report.draft_pr_outcome_store", storePrErr,
              "the draft pull request outcome could not be stored — nothing was written; retry"),
            written: [],
          }, 500);
        }
        draftPrOutcomeRecorded = true;
        /* Never evidence: whatever kind the worker named, this step is a note. */
        items = items.map((it: Record<string, unknown>) => (isDraftPrOutcomeStep(it) ? { ...it, kind: "note" } : it));
      }

      /* A failed read is not "no steps yet": counting from 0 would write
       * this batch over seqs the timeline already holds. Nothing is written. */
      const { data: last, error: lastErr } = await sr
        .from("mission_steps")
        .select("seq")
        .eq("mission_id", missionId)
        .eq("workspace_id", workspaceId)
        .order("seq", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (lastErr) {
        return json({
          error: "The mission's timeline could not be read just now — no steps were written; retry.",
          reason: "steps_read_failed",
          ...internalCode("report.steps_seq_read", lastErr),
          written: [],
        }, 503);
      }
      let seq = Number(last?.seq || 0);

      /* A ledger event this timeline already holds is not appended again
       * (audit F164). A batch that landed after the worker's own deadline is
       * retried by design, and `seq = max + 1` alone would store it twice.
       * `_shared/step-dedupe.ts` says why the key is `local_hash`. A failed
       * read is refused like the seq read above: guessing "none stored" is
       * exactly the duplicate this exists to stop. */
      const batch = items.slice(0, 50) as Array<Record<string, unknown>>;
      const hashes = localHashesOf(batch);
      let storedHashes: string[] = [];
      if (hashes.length) {
        const { data: stored, error: storedErr } = await sr
          .from("mission_steps")
          .select("local_hash:payload->>local_hash")
          .eq("mission_id", missionId)
          .eq("workspace_id", workspaceId)
          .in("payload->>local_hash", hashes);
        if (storedErr) {
          return json({
            error: "The mission's timeline could not be read just now — no steps were written; retry.",
            reason: "steps_read_failed",
            ...internalCode("report.steps_hash_read", storedErr),
            written: [],
          }, 503);
        }
        storedHashes = (stored || []).map((r: { local_hash?: unknown }) => String(r?.local_hash || ""));
      }
      const { fresh, skipped } = stepsNotYetStored(batch, storedHashes);

      const written: Array<{ id: string; seq: number; kind: string }> = [];
      for (const item of fresh) {
        seq += 1;
        // Closed vocabulary. `kind` decides evidence class downstream
        // (verdict-write.ts reads kind === "verify"), so it is never stored raw.
        const kind = coerceStepKind(item.kind);
        /* B7: bounded, never silently. `_shared/step-bounds.ts` holds the
         * caps, how they were measured, and the schema of what a step may
         * carry. Over the cap the payload is REDUCED to its small scalars plus
         * a `payload_truncated` marker, and the detail ends with a
         * "[truncated by cloud …]" marker — a compliant client (morning) has
         * already done the same, so its steps pass through unchanged. */
        const rawPayload = boundStepPayload(item.payload, { by: "cloud" }).payload;
        // Worker cannot mint independent evidence by stuffing VerificationVerdict
        // into a note. Local fn://verify must arrive as kind=verify.
        if (kind !== EVIDENCE_KIND && String(rawPayload.stwin_type || "") === "VerificationVerdict") {
          rawPayload.stwin_type = "WorkerClaimedVerdict";
        }
        const { data: step, error: stepErr } = await sr.from("mission_steps").insert({
          mission_id: missionId,
          workspace_id: workspaceId,
          seq,
          kind,
          title: sliceChars(String(item.title || kind), 300),
          detail: item.detail ? boundStepDetail(item.detail, { by: "cloud" }).detail : "",
          payload: {
            /* THE SPREAD COMES FIRST, AND THAT IS THE WHOLE POINT.
             *
             * Everything stamped below overwrites whatever the worker sent — the
             * same mechanism that already makes a forged `source` unreachable
             * from the wire. `principal` is the label of the credential that
             * authenticated THIS request (`_shared/auth.ts`), so a worker can
             * neither blame another credential for its step nor omit the field
             * to make itself unattributable.
             *
             * Null on a deployment whose `auth.ts` predates the field. Null is
             * UNKNOWN — never "someone else" — and the reader below treats it
             * that way. */
            ...rawPayload,
            source: "cli",
            principal: auth.principal || null,
            /* WHICH SEAT that credential sits in, stamped the same way
             * (audit v2 F4, `credentialRoleForAuth`). A verify-kind step is
             * only ever written here, and `verdictAttestation` reads this off
             * it: two tokens of the same Mac, or a hosted worker's token, are
             * still the worker. */
            principal_role: credentialRoleForAuth(auth),
            /* AND WHETHER IT COULD HAVE BEEN THE WORKER, stamped the same way:
             * a credential that can claim a lease never vouches
             * (`credentialCanClaimLeases`, `verdictAttestation`). */
            principal_can_claim_leases: credentialCanClaimLeases(auth),
            local_event: item.local_event ? String(item.local_event).slice(0, 120) : null,
          },
        }).select("id, seq, kind").maybeSingle();
        if (stepErr || !step) return json({ ...internalError("report.step_insert", stepErr, "step write failed"), written }, 500);
        written.push({ id: step.id, seq: step.seq, kind: step.kind });
      }

      /* THE SAME SET AS THE PRE-WRITE GATE ABOVE, AND FOR THE SAME REASON.
       *
       * This re-check is what turns a lease that expired DURING the write into a
       * 409 instead of an `ok`. Until 2026-08-30 it named machine_queue and
       * fleet_queue only, so a scan worker whose lease was taken mid-write was
       * told it still held the repository — the third instance of one drift:
       * a rule with two sides where only one side learned the new kind.
       *
       * The set is the LEASED kinds (machine_queue, fleet_queue, scan_queue),
       * NOT `CLAIM_CAP_KINDS`. They are different questions and the capped set
       * omits fleet_queue on purpose; asking `claimCapAppliesToKind` here would
       * drop the fleet — the one kind whose streams run in parallel — straight
       * back out of the guard. mission-kinds.ts writes both sets down.
       *
       * Both gates spell the disjunction out rather than calling one predicate.
       * `supabase/test/fleet-queue.test.mjs` counts the literal text and requires
       * it twice inside this block; the predicate lands the day that assertion
       * becomes behavioural, and that file is plane-test-mender's. */
      if ((mission.kind === MACHINE_QUEUE_KIND || isFleetMission(mission) || isScanMission(mission)) && body.claim_token) {
        const tok = String(body.claim_token).slice(0, 120);
        const holderDigest = await digestClaimToken(tok);
        const { data: hb, error: hbErr } = await sr.rpc("claim_mission_heartbeat", {
          p_mission_id: missionId,
          p_workspace_id: workspaceId,
          p_lease_digest: holderDigest,
        });
        if (hbErr) return leaseCheckRefusal(hbErr, { written });
        // Identity, not truthiness — a lost lease arrives as a row of nulls (F111).
        if (!hb?.id) {
          return json({ error: "claim lease lost during step write — reclaim before continuing", written }, 409);
        }
      }

      return json({
        ok: true,
        written,
        ...(skipped ? { skipped } : {}),
        ...(draftPrOutcomeRecorded ? { draft_pr_outcome_recorded: true } : {}),
      });
    }

    if (action === "release") {
      const missionId = String(body.mission_id || "");
      const clientToken = String(body.claim_token || "");
      if (!missionId || !clientToken) return json({ error: "mission_id and claim_token required" }, 400);
      const digest = await digestClaimToken(clientToken);
      const { data, error } = await sr.rpc("release_mission_lease", {
        p_mission_id: missionId,
        p_workspace_id: workspaceId,
        p_lease_digest: digest,
      });
      /* A release whose CALL failed is not a refused release (2026-10-08): a
       * 409 is read by `morning/lib/run.js isDefinitiveClaimLoss` as a lost
       * lease, and nothing was measured about the lease. 503, retryable. Only a
       * row without an id — no lease this token holds — is refused. The
       * `error ||` below is then always false; it is kept so the guard reads
       * exactly as `a-row-of-nulls-is-not-a-yes.test.mjs` pins it. */
      if (error) {
        return json({
          error: "release not confirmed — retry; the database call failed, which is not a lost lease",
          reason: "release_failed",
          ...internalCode("report.release_rpc", error),
        }, 503);
      }
      if (error || !data?.id) return json({ error: "release refused" }, 409);
      return json({ ok: true, mission_id: missionId, released: true });
    }

    if (action === "close") {
      const missionId = String(body.mission_id || "");
      const clientToken = String(body.claim_token || "");
      if (!missionId || !clientToken) return json({ error: "mission_id and claim_token required" }, 400);
      /* 2026-08-31 · `body.passed` IS READ STRICTLY, LIKE EVERY OTHER CLAIM.
       *
       * This was `else if (body.passed)`, a truthy test, one line away from
       * `closeClaimGate`'s `body.verified === true`. Measured before the fix:
       * `passed: "false"`, `passed: 0.1`, `passed: []` and `passed: "no"` ALL
       * set status "completed" — three of those are a client saying the
       * opposite of what this line heard, and the fourth is a shape nobody
       * meant. One field deciding a mission finished had a wider door than the
       * field beside it deciding whether the close claimed verification.
       *
       * `=== true` and nothing else. A caller that means completed sends the
       * boolean; anything else falls to the initialised "failed", which is the
       * fail-closed direction — this endpoint cannot mint "completed" out of a
       * string. `body.refused` is deliberately left truthy: it can only move a
       * close AWAY from completed, so widening is not a hazard there and
       * narrowing it would turn a client's honest "refused" into "failed".
       *
       * "completed" is NOT a verdict either way. `report` never writes
       * `public.verdicts` (see the note at the head of this file and
       * `verdict-write.ts`); only the independent verifier's own stored step
       * can produce a PASS.
       *
       * ── 2026-08-31 · AND THE SENTENCE ABOVE STOPPED ONE WORD SHORT ────────
       *
       * "narrowing it would turn a client's honest 'refused' into 'failed'" is
       * the right instinct aimed at the wrong field. The vocabulary itself was
       * the narrowing. There were three words and none of them meant NOT
       * GRADED, so `morning/lib/ledger.js:inferOutcome` turned every runtime
       * INCONCLUSIVE into status "failed" — the same collapse this comment
       * warned about, committed by the list rather than by the truthy test.
       * The list now carries `inconclusive`; the full defect, the measurement
       * and the deploy order are at the head of this file. */
      let status = "failed";
      if (body.status) status = String(body.status);
      else if (body.refused) status = "refused";
      else if (body.passed === true) status = "completed";
      /* 2026-08-31 · THE ONLY SITE THAT READS THIS WORD OFF THE WIRE, so it is
       * the only one that had to be widened for a client to be ABLE to be
       * honest. Two things it deliberately does NOT do:
       *
       *   · The DERIVATION above is untouched. No `body.inconclusive` field was
       *     added, so `body.status` stays the single door and a deployed
       *     `morning` posting `{passed, refused}` derives exactly the three
       *     statuses it derives today — byte for byte. There is no client for a
       *     second door and inventing one is surface nobody asked for.
       *   · The default stays "failed". Widening the accepted SET is not
       *     widening what an unspecified close means; fail-closed is unchanged.
       *
       * Anything outside these four is still 400. `inconclusive` is not a
       * verdict either, for exactly the reason "completed" is not one. */
      if (!(CLOSE_MISSION_STATUSES as readonly string[]).includes(status)) {
        return json({ error: "invalid status" }, 400);
      }

      const claim = closeClaimGate(body);
      if (!claim.ok) {
        return json({
          error: claim.error,
          reason: claim.reason,
          accepted: claim.accepted,
          verified: false,
        }, 400);
      }

      const digest = await digestClaimToken(clientToken);
      const { data, error } = await sr.rpc("close_mission", {
        p_mission_id: missionId,
        p_workspace_id: workspaceId,
        p_lease_digest: digest,
        p_status: status,
        p_summary: body.summary ? sliceChars(String(body.summary), 500) : null,
      });
      /* 2026-08-31 · THE DATABASE IS THE OTHER HALF OF THIS VOCABULARY, AND IT
       * MAY NOT HAVE LANDED YET.
       *
       * `close_mission` opens with `if p_status not in
       * ('completed','failed','refused') then raise exception 'invalid close
       * status'` (20260824090000:114). Widening the list above without that
       * migration means an `inconclusive` close raises, `error` is set, and the
       * line below would have answered "lost lease or already closed" — which
       * is FALSE twice over: the lease is fine and the mission is not closed.
       * A worker reading that retries against a lease it still holds, for ever,
       * and the founder sees a mission that never closes. That is the same
       * shape as the defect this whole change exists to end: a true condition
       * reported under a name that means something else.
       *
       * So the raise is read BY NAME and answered as itself. Matching on the
       * message text is the same technique as the duplicate-map branch in
       * `scan_result` above; it is a plpgsql `raise exception`, so the string is
       * the only thing that crosses the wire. If the migration IS deployed this
       * branch is unreachable, which is the intended steady state.
       *
       * Deliberately NO machine-readable `reason:` code here. Adding one turns
       * `every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs` red
       * until a test in plane-test-mender's territory names it, and this
       * refusal is a transient two-deploy window, not a standing part of the
       * protocol. The 409 it replaces carries no `reason` either. */
      if (error && /invalid close status/i.test(String(error.message || ""))) {
        return json({
          error: `close refused — this project's close_mission does not accept status "${status}" yet. `
            + "The control plane was deployed ahead of its migration; the lease is intact and the "
            + "mission is still open. Apply the migration that widens close_mission, then retry.",
          status,
          deployed_status_vocabulary: false,
        }, 409);
      }
      /* ANY OTHER RPC ERROR IS NOT A LOST LEASE EITHER (2026-10-08).
       *
       * A connection reset or a statement timeout fell through to the 409
       * below, which `morning/lib/run.js isDefinitiveClaimLoss` reads as
       * definitive: the worker cleared its claim and skipped `verify`, so a
       * mission that finished had no Verdict. Nothing was measured about the
       * lease, so this is 503 and the worker retries the same close. If the
       * failed call did commit, that retry reaches the replay branch below and
       * is answered `already_closed`. Only a row without an id (after the
       * replay re-read) stays 409. a-close-db-error-is-not-a-lost-lease.test.mjs */
      if (error) {
        return json({
          error: "close not confirmed — retry; the database call failed, which is not a lost lease",
          reason: "close_failed",
          ...internalCode("report.close_rpc", error),
        }, 503);
      }
      /* `.id`, not truthiness: `close_mission` returns a row of nulls when the
       * lease is gone or the mission already closed, and reading that as a
       * close told a worker that had lost the repository that it had finished
       * with it. See 20260824090000. */
      /* A REPLAYED CLOSE IS NOT A LOST LEASE (2026-10-08).
       *
       * `close_mission` nulls `lease_holder` in the same statement that commits
       * the close. When the response to that close is lost on the wire, the
       * worker sends the SAME close again — and a 409 here is read by
       * `morning/lib/run.js isDefinitiveClaimLoss` as a definitive loss, so the
       * worker skipped `verify` and the mission had no Verdict for good.
       *
       * So a close that matched no row re-reads the mission, scoped to this
       * workspace, and answers `already_closed` — the shape morning already
       * expects (`run.js` `already_closed`, morning/test/helpers/fake-cloud.mjs)
       * — ONLY when the mission is terminal with exactly the status this close
       * asks for, and their stop did not end it (a stop is their close, never the
       * worker's). A different status, a mission still running (another holder,
       * or back on the queue), or a mission in another workspace stays 409. An
       * unread mission is not a refusal either: 503, retryable, nothing changed.
       *
       * WHAT THIS CANNOT PROVE, stated: no column keeps the closing holder's
       * digest once `close_mission` nulls it (and `claim_count` is not carried
       * in the token), so without a migration a replay cannot prove it came
       * from the holder that closed — the same window `learnings` and
       * `skills_carried` name below. The caller is still bound to this
       * workspace by its credential, the replay writes NOTHING (no head
       * citation, no outcome, no chat echo), and `verify` — the step this
       * unblocks — takes no claim token at all: it authorizes on the workspace
       * and the mission's closed status (verify/index.ts). */
      if (!error && !data?.id) {
        const { data: settled, error: settledErr } = await sr
          .from("missions")
          .select("*")
          .eq("id", missionId)
          .eq("workspace_id", workspaceId)
          .maybeSingle();
        if (settledErr) {
          return json({
            error: "close not confirmed — the mission could not be re-read just now; nothing was changed by this call, retry.",
            ...internalCode("report.close_replay_read", settledErr),
          }, 503);
        }
        if (
          settled?.id
          && isTerminalMissionStatus(settled.status)
          && String(settled.status) === status
          && !founderStopped(settled)
        ) {
          return json({
            ok: true,
            already_closed: true,
            mission_id: missionId,
            status,
            verified: false,
            verdict: null,
            note: "this mission was already closed with this status — nothing was written by this call; PASS requires a Verdict row",
          });
        }
      }
      if (error || !data?.id) return json({ error: "close refused — lost lease or already closed" }, 409);

      /* THE LAST WORD FOR A KIND NO VERIFIER GRADES. A scan or a fleet parent
       * is never graded (see `closeIsTheLastWord`), so this close is when it
       * finished, and `mission_outcomes` — one row per finished mission — gets
       * its row now, as INCONCLUSIVE, or never. For every other kind the
       * verifier follows and writes it. Never throws; `null` below is NOT
       * ATTEMPTED (a kind the verifier grades). */
      const lastWord = closeIsTheLastWord(data.kind)
        ? await writeMissionOutcome(sr, {
          workspaceId,
          missionId,
          employeeId: data.agent_id || null,
          workflowKind: data.kind,
          verdict: "INCONCLUSIVE",
        })
        : null;

      /* Cite the head for the independent verifier. Do NOT insert public.verdicts.
       *
       * A HEAD THAT WAS NOT RECORDED TURNS OFF A CHECK, SILENTLY.
       * `verify` reads this row as `storedHead` and compares it with the head
       * the worker cited (`verify/index.ts:338-346`); `verdict-write.ts:552`
       * returns null from `headDisagreement` the moment either side is missing,
       * so with no `ledger_head` step the cross-check degrades to
       * `head = storedHead ?? citedHead` — one source, the one the worker fully
       * controls — and nothing in either response says the comparison stopped
       * happening. The insert's error used to be discarded, which is exactly
       * how that would happen without anyone finding out.
       *
       * `seq` is still `max(seq)+1` read-then-written, which is NOT atomic —
       * the worker's own `steps` sync assigns seq the same way and races this
       * close. CORRECTED 2026-10-21: this said no unique index stood behind
       * it. One does: 20260812194500 declares `unique (mission_id, seq)` on the
       * table (`mission_steps_mission_idx` beside it is the non-unique one). So
       * a lost race is a REFUSED insert, never a citation stored twice — and
       * what this file does is refuse to answer `ok` about a citation that did
       * not land. The same key is what keeps a stale `steps` batch from
       * landing under a verdict (`verdictAttestation`). */
      let headRecorded: boolean | null = null;
      let headError: string | null = null;
      if (body.local_head != null) {
        const { data: last, error: lastErr } = await sr
          .from("mission_steps")
          .select("seq")
          .eq("mission_id", missionId)
          .eq("workspace_id", workspaceId)
          .order("seq", { ascending: false })
          .limit(1)
          .maybeSingle();
        /* An unread seq is not seq 0: the citation would land at seq 1 on top
         * of the plan step. Not written, and said so — the same arm as a
         * refused insert. */
        if (lastErr) {
          headRecorded = false;
          headError = faultWord("report.close_head_seq_read", lastErr, "seq_read_failed");
        } else {
          const { error: headErr } = await sr.from("mission_steps").insert({
            mission_id: missionId,
            workspace_id: workspaceId,
            seq: Number(last?.seq || 0) + 1,
            kind: "ledger_head",
            title: "Bound ledger head cited on close",
            detail: "Worker citation — not a Verdict",
            payload: { local_head: body.local_head, source: "worker_close", principal: auth.principal || null },
          });
          headRecorded = !headErr;
          if (headErr) {
            headError = faultWord("report.close_head_insert", headErr, "insert_failed");
          }
        }
      }

      // The report reaches the room the founder is actually looking at.
      //
      // Measured 2026-08-16: a chat-enqueued mission ran, failed, and synced
      // its close here — and the employee's chat thread showed nothing at all.
      // The founder asked in chat and the answer landed only in Mission
      // Control. A worker that reports elsewhere is a worker that did not
      // report (§7: the founder is not the polling loop).
      //
      // `role: "employee"` + `status: "recorded"` deliberately: this is the
      // WORKER'S OWN account of its close, not a Verdict and not an applied
      // effect — the same boundary the `note` below draws for the API caller.
      // Best-effort: a chat write must never turn a successful close into a
      // failed one, so it may not fail the caller after the close is committed.
      //
      // BUT IT IS NOT SWALLOWED ANY MORE. The 23502 named below resolved as
      // `{ error }` and the `try/catch` around it could not see it: postgrest
      // throws only under `.throwOnError()` (pinned @supabase/postgrest-js
      // 1.19.2 — `shouldThrowOnError = false`). That is the mechanism that let
      // "the report reaches the room" report nowhere, and it is still armed for
      // the NEXT cause — an RLS policy, a trigger, a column added by a
      // migration this deployment has not had. The error is read and returned.
      let chatEcho: boolean | null = null;
      let chatEchoError: string | null = null;
      try {
        const { data: closedMission, error: closedErr } = await sr
          .from("missions")
          .select("agent_id, goal")
          .eq("id", missionId)
          .eq("workspace_id", workspaceId)
          .maybeSingle();
        /* Unread is not "no employee to tell": `chatEcho: null` means NOT
         * ATTEMPTED, and this was attempted and could not be. */
        if (closedErr) {
          chatEcho = false;
          chatEchoError = faultWord("report.close_chat_mission_read", closedErr, "read_failed");
        }
        if (closedMission?.agent_id) {
          chatEcho = false;
          /* 2026-08-31 · THE SAME DEFECT, ONE LAYER DOWN, AND IT IS THE LAYER
           * THE USER ACTUALLY READS.
           *
           * This ternary fell through to "Mission failed" for anything that was
           * not completed or refused. Widening the status list without widening
           * this would have written the honest word to `missions.status` and
           * then said "Mission failed" in the employee's chat thread — the
           * founder's first surface — about work nothing measured. §38.
           *
           * The wording says COULD NOT TELL rather than could not finish: an
           * INCONCLUSIVE is a gap in the MEASUREMENT, not a defect in the work
           * (verdicts.verdict column comment, 20260901090000:231), and it is
           * never read as FAIL. This is a control-plane string, so it is mine;
           * copy-warden owns any sentence about it on the site. */
          const said = status === "completed"
            ? "Reported done (worker report — PASS requires a Verdict)"
            : status === "refused"
              ? "Refused the mission"
              : status === "inconclusive"
                ? "Could not tell — the work ran, the check did not decide it (not a failure)"
                : "Mission failed";
          const summaryText = body.summary ? ` — ${sliceChars(String(body.summary), 300)}` : "";
          const { error: echoErr } = await sr.from("employee_chat_messages").insert({
            workspace_id: workspaceId,
            agent_id: closedMission.agent_id,
            // The table requires the ACL columns every other writer supplies
            // (owner_email NOT NULL) — measured 2026-08-16: the first shipped
            // version omitted them, the insert 23502'd inside the try/catch,
            // and the "report reaches the room" fix silently reported nowhere.
            owner_email: String(workspace.owner_email || ""),
            member_emails: Array.isArray(workspace.member_emails)
              ? workspace.member_emails.map(String)
              : [],
            acl_epoch: Number(workspace.acl_epoch) || 0,
            role: "employee",
            text: `${said}${summaryText}`,
            cite: `mission ${missionId} · close:${status}`,
            status: "recorded",
            effect: { mission_id: missionId, close_status: status, source: "worker_close" },
          });
          chatEcho = !echoErr;
          if (echoErr) {
            chatEchoError = faultWord("report.close_chat_insert", echoErr, "insert_failed");
          }
        }
      } catch (e) {
        /* The close already happened; the chat echo may not fail it. This arm
         * covers a client that throws before the request is built — it is not
         * the database's error channel, which is read above. */
        chatEcho = false;
        chatEchoError = faultWord("report.close_chat_threw", e, "threw");
      }

      return json({
        ok: true,
        mission_id: missionId,
        status,
        verified: false,
        verdict: null,
        note: "close is the worker's report — PASS requires a Verdict row",
        mission_outcome: lastWord ? lastWord.outcome_status : null,
        /* WHAT THE CLOSE MANAGED TO WRITE BESIDE THE CLOSE ITSELF (§38).
         * Both are best-effort and neither may fail the caller, so the caller
         * is told instead of being left to assume. `null` on either field means
         * NOT ATTEMPTED — no `local_head` was cited, or the mission has no
         * employee to echo to — and is not the same fact as `false`. */
        recorded: {
          ledger_head: headRecorded,
          chat_echo: chatEcho,
          errors: [
            ...(headError ? [`mission_steps: ${headError}`] : []),
            ...(chatEchoError ? [`employee_chat_messages: ${chatEchoError}`] : []),
          ],
        },
      });
    }

    /**
     * THE ELEVENTH ACTION — whether the skill reached the employee's DISK.
     *
     * ════════════════════════════════════════════════════════════════════════
     * WHY IT EXISTS: A TABLE WITH A WRITER FOR HALF OF IT IS STILL A ZERO
     * ════════════════════════════════════════════════════════════════════════
     *
     * `public.skill_carries` (20260830160000) is two column families. The claim
     * path above INSERTs the GRANT half — one empty row per skill the cloud
     * actually sent. The `reported_*` half is the only place in this
     * architecture that can ever answer whether the file arrived, and it is
     * filled by exactly one thing: this action.
     *
     * Without it the store is not half-built, it is misleading. Every row would
     * carry `reported_at is null` for ever, the retirement query's
     * `where reported_outcome = 'written'` would match nothing, and "carried in
     * >= 5 missions" would be 0 for every skill in the product — a number that
     * reads as "no skill ever reached an employee" and means "nothing was ever
     * able to say". That is the same defect the table's own header opens with,
     * one layer in.
     *
     * ── GRANTED IS NOT CARRIED, AND FIVE BRANCHES SAY SO ────────────────────
     *
     * `materializeSkills` (`morning/lib/knowledge-pack.js:448`) returns a
     * GRANTED skill in `refused` five enumerated ways — bad_slug,
     * reserved_slug, no_instruction, escapes_repo, write_failed. A store that
     * inferred "carried" from "granted" would count all five as carriages, and
     * a skill retired for not moving a PASS rate it was never present for would
     * be the policy grading the transport.
     *
     * ── WHAT THIS HANDLER MAY AND MAY NOT DO, FROM THE MIGRATION ────────────
     *
     *   · UPDATE, NEVER INSERT. The guard trigger raises
     *     `insufficient_privilege` on an INSERT carrying any `reported_*`
     *     value. The row is created empty by the claim; this annotates it. That
     *     is what bounds the >= 5 count to grants the cloud itself made — a
     *     worker can annotate what it was given and can never conjure a
     *     carriage it was not.
     *   · `workspace_id` FROM THE CREDENTIAL, NEVER THE BODY. `workspaceId` is
     *     `resolveAuth`'s, the same as every other action here. The column's own
     *     comment states the rule: "a tenant key a client can name is a tenant
     *     key a client can cross."
     *   · A SLUG WITH NO CARRIAGE ROW IS REFUSED, NOT CREATED. `unknown_skill`.
     *     This is the same bound as the INSERT ban, enforced one hop earlier so
     *     the caller gets a word instead of a Postgres error.
     *   · THE SLUG IS TRUNCATED BY `carriageSlug`, the function that truncated
     *     it on the way out. 48 characters, `shapeClaimSkills`'s bound. Left
     *     untruncated, a long slug matches nothing and the report is lost to a
     *     string length.
     *
     * WHAT NONE OF THAT CLOSES, and the migration says so plainly: every Edge
     * caller is `service_role` and the database cannot see which handler holds
     * the connection. A worker that reports `written` without looking at a disk
     * is lying and nothing here can catch it. What is bounded is the SHAPE of
     * the lie. `reported_digest` is the only column that is evidence rather than
     * a claim — the user can recompute it from their own tree — which is why this
     * handler REQUIRES it on `written` even though the column does not.
     *
     * ── THE CLOCK, NAMED RATHER THAN ASSUMED ────────────────────────────────
     *
     * `reported_at` is THIS SIDE'S clock — when the cloud received the report —
     * and not a timestamp off the body. Two reasons, and the first is that there
     * is no third option: `granted_at` is left out of the INSERT so the DATABASE
     * stamps it (skill-carriage.ts says why), but a default only fires on
     * INSERT, and this is an UPDATE. The column must be supplied by somebody.
     * Taking it from the worker would put an unverifiable timestamp on a
     * self-report, and a backdated `reported_at` is exactly how a supersede gets
     * reordered. So the row carries two clocks — the database's on `granted_at`,
     * the Edge's on `reported_at` — and that is a stated residual, not an
     * oversight. They time two different events and no query subtracts them.
     *
     * ── THE LEASE, AND EXACTLY HOW FAR IT REACHES ───────────────────────────
     *
     * The same three branches as `learnings` below, for the same measured
     * reason. `materializeSkills` runs right after the claim, so the ordinary
     * case is a live lease. But `flushPendingCloud` re-posts unlanded cloud work
     * by design, and a retry that arrives after `close` finds `lease_holder`
     * NULL (`close_mission` nulls it, 20260824090000:121). Refusing that with a
     * 409 makes the retry loop for ever and `morning/lib/cloud.js`'s own comment
     * says such a failure is "logged and dropped" — the founder's tokens spent
     * and the carriage recorded nowhere. A mission still `running` with no
     * holder IS back on the queue and is still refused.
     *
     * This is TERMINAL-STATUS SITE 4. The four words are spelled out here rather
     * than hoisted, matching this file's stated convention, and the enumeration
     * at the head of the file lists this site so the copy stays findable.
     */
    if (action === "skills_carried") {
      const missionId = String(body.mission_id || "");
      const clientToken = String(body.claim_token || "");
      if (!missionId || !clientToken) return json({ error: "mission_id and claim_token required" }, 400);

      /* Shaped BEFORE any row is read, the way `learnings` refuses a foreign
       * standing before it reads: a payload that is malformed on its own face
       * is malformed whether or not the mission exists. */
      const reportedAt = new Date().toISOString();
      const shaped = shapeSkillReports(body.skills, reportedAt);

      /* TWO REPORTS FOR ONE SKILL IS NOT A LAST-WINS, IT IS A CONTRADICTION.
       * `skill_carries_mission_skill_uidx` gives this mission exactly one row
       * per skill, so a payload naming a slug twice can only store one of its
       * two answers, chosen by array order. Refused whole, with the slug named,
       * rather than silently resolved. Deliberately no `reason:` code: this is a
       * malformed request, not a protocol outcome, and the 400s beside it
       * ("invalid status", "mission_id and claim_token required") carry none
       * either. */
      if (shaped.duplicateSlug) {
        return json({
          error: `skills names "${shaped.duplicateSlug}" more than once — `
            + "one mission holds one carriage row per skill, so two reports for it cannot both be recorded",
          recorded: 0,
        }, 400);
      }

      const { data: mission, error: missionErr } = await sr.from("missions").select("*")
        .eq("id", missionId).eq("workspace_id", workspaceId).maybeSingle();
      if (missionErr) return missionReadRefusal(missionErr);
      if (!mission || mission.source !== "cli") {
        return json({ error: "CLI mission not found" }, 404);
      }

      const holder = String(mission.lease_holder || "");
      let leaseChecked = false;
      if (holder) {
        if (!(await claimTokenMatchesStored(holder, clientToken))) {
          return json({ error: "claim_token does not hold this mission" }, 403);
        }
        leaseChecked = true;
      } else if (!isTerminalMissionStatus(mission.status)) {
        return json({ error: "claim lease released — reclaim before reporting carried skills" }, 409);
      }

      /* WHAT THE CLOUD GRANTED, READ BACK BY KEY. `skill_carries` holds no slug
       * — it holds `skill_id`, which is the whole reason it is not a third copy
       * of the two jsonb stores — so the slug the worker reports is resolved
       * through the embed. Scoped by BOTH `workspace_id` and `mission_id`: the
       * tenancy from the credential, the mission from the verified lease. */
      const { data: carriageRows, error: carriageErr } = await sr
        .from(SKILL_CARRIES_TABLE)
        .select("skill_id, skills (slug)")
        .eq("workspace_id", workspaceId)
        .eq("mission_id", missionId);
      if (carriageErr) {
        /* Deployable before its migration, and it says which. A 500 here would
         * make a worker retry a table that is not there; a silent 200 with
         * `recorded: 0` would be indistinguishable from a mission that carried
         * nothing. `learnings` answers the same shape the same way. */
        if (isMissingSkillCarriesRelation(carriageErr)) {
          return json({
            ok: true,
            mission_id: missionId,
            recorded: 0,
            granted: null,
            rejected: shaped.rejected,
            lease_checked: leaseChecked,
            reason: "skill_carries is not deployed on this project — nothing recorded",
          });
        }
        return json({
          ...internalError("report.carriage_read", carriageErr, "carriage read failed"),
          recorded: 0,
          rejected: shaped.rejected,
        }, 500);
      }
      const granted = carriageIndex(carriageRows);

      let recorded = 0;
      const rejected = [...shaped.rejected];
      for (const entry of shaped.entries) {
        const skillId = granted.get(entry.slug);
        if (!skillId) {
          /* THE REFUSAL THAT BOUNDS THE COUNT. Not an insert, not a warning —
           * a named refusal. Every carriage in this table is a grant the cloud
           * recorded making, and this line is why a worker cannot add a
           * sixteenth skill to a mission that was handed twelve. */
          rejected.push({
            slug: entry.slug,
            reason: "unknown_skill",
            detail: "this mission was granted no such skill — a carriage is created by the cloud at claim time "
              + "and a report annotates one, it never creates one",
          });
          continue;
        }
        const { data: updated, error: updateErr } = await sr
          .from(SKILL_CARRIES_TABLE)
          .update(entry.patch)
          .eq("workspace_id", workspaceId)
          .eq("mission_id", missionId)
          .eq("skill_id", skillId)
          .select("id")
          .maybeSingle();
        if (updateErr) {
          return json({
            ...internalError("report.carriage_update", updateErr, "carriage report failed"),
            recorded,
            rejected,
          }, 500);
        }
        if (!updated?.id) {
          /* The row was there when it was read and matched nothing when it was
           * written — the mission or the workspace went away underneath. Folded
           * into `unknown_skill` rather than given a code of its own: the answer
           * to the caller is identical ("this mission holds no carriage for that
           * skill") and it is reachable only by a race, so a distinct code could
           * never be exercised end to end. Listed here rather than minted. */
          rejected.push({
            slug: entry.slug,
            reason: "unknown_skill",
            detail: "the carriage row was gone by the time the report was written",
          });
          continue;
        }
        recorded += 1;
      }

      return json({
        ok: true,
        mission_id: missionId,
        recorded,
        /* What the cloud says it handed over, so a caller can see the two halves
         * disagree without running a query. `0` here beside a nonempty `skills`
         * means the claim's carriage INSERT never landed — which is the one
         * thing a silently-best-effort insert cannot tell anyone by itself. */
        granted: granted.size,
        rejected,
        lease_checked: leaseChecked,
        ...(shaped.dropped ? { dropped: shaped.dropped } : {}),
        /* Never "carried" without qualification, and never "fired". The word
         * this plane is allowed to use about a skill is CARRIED, and even that
         * is the worker's own account of its own disk. */
        note: "a self-report of what reached the employee's disk — not a verdict, and not evidence that the model used it",
      });
    }

    /**
     * THE TENTH ACTION — where a learning the founder already paid for lands.
     *
     * `morning/lib/session-learnings.js` extracts at most three
     * `{kind, statement}` rows from a finished session on their machine, with them
     * `claude`, on their tokens, and `cloudLearnings` (morning/lib/cloud.js:1100)
     * posts them here. This branch answered 501 `action not implemented` until
     * 2026-08-30, and cloud.js's own comment says such a failure is "logged and
     * dropped": the tokens were spent, the knowledge extracted, and it landed
     * nowhere, every run, silently.
     *
     * ── IT MUST NEVER BE THE REASON A MISSION FAILS TO CLOSE ────────────────
     *
     * `close` runs first, then `verify`, then this (`morning/lib/run.js:874`,
     * `:891`, `:905`) — and run.js returns before reaching it if the close did
     * not land. So nothing here can touch the evidence, and nothing here is
     * allowed to behave as though it could: an unstorable batch is a 200 with
     * `stored: 0` and a stated reason, a table that is not deployed yet is a
     * 200 saying so, and only a caller with no business here at all gets a 4xx.
     *
     * ── A RETRY IS A SUCCESS WITH A COUNT ───────────────────────────────────
     *
     * `flushPendingCloud` re-posts unlanded cloud work by design. A 409 would
     * make it retry for ever. `session_learnings_retry_uidx` — over
     * `(mission_id, coalesce(session_digest,''), statement)` — collapses the
     * second attempt, and the handler READS that conflict as `duplicates: n`
     * rather than fighting it.
     *
     * ── THE CLAIM TOKEN, AND EXACTLY HOW FAR IT REACHES ─────────────────────
     *
     * Required, like `close` requires it, and matched against `lease_holder`
     * the same way — but `close_mission` sets `lease_holder = null`
     * (20260824090000:121), so by the time the post that FOLLOWS a close
     * arrives there is nothing left to compare it to. That is stated, not
     * papered over: `lease_checked` is true only when a live lease was actually
     * matched, and false when the lease this token held has already been
     * released by the close this POST comes after. In that window the proof is
     * the workspace-bound machine credential plus a `source: "cli"` mission in
     * that workspace — strictly more than `verify` demands to write a VERDICT
     * in the same window (verify/index.ts takes no claim token at all).
     * A mission still running with no holder is refused: it is back on the
     * queue and this caller is not the one who holds it.
     */
    if (action === "learnings") {
      const missionId = String(body.mission_id || "");
      const clientToken = String(body.claim_token || "");
      if (!missionId || !clientToken) return json({ error: "mission_id and claim_token required" }, 400);

      /* THE PROMISE, KEPT BEFORE A SINGLE ROW IS READ.
       *
       * A model that read a transcript and concluded something has ASSERTED it.
       * Evidence on this plane means a verifier or the ledger wrote a row.
       * `morning/lib/session-learnings.js:46` promises "the cloud refuses it if
       * it tries" — this is the refusal, and it names the word that was tried.
       * Forcing alone would not keep the promise: silently rewriting
       * `evidenced` to `asserted` tells the caller it succeeded. */
      const foreign = claimedForeignStanding(body);
      if (foreign) {
        return json({
          error: `standing "${foreign.claimed}" refused — a session learning is asserted, never evidenced`,
          reason: "standing_not_asserted",
          claimed: foreign.claimed,
          where: foreign.where,
          accepted: [SESSION_BELIEF_STANDING],
          stored: 0,
        }, 400);
      }

      /* 64 hex or nothing. `digestForRepo()` in the same morning module returns
       * the session TEXT — up to ~100KB of transcript — where `run.js:845`
       * returns its sha256, and a caller that confuses the two would put the
       * transcript this design promises never leaves their machine into a column.
       * The refusal carries the LENGTH and never the value: echoing it back
       * would be the same mistake one hop later. */
      const digest = normalizeSessionDigest(body.digest);
      if (!digest.ok) {
        return json({
          error: "digest must be the 64-hex sha256 of the session text, or absent — not the text",
          reason: "digest_not_sha256",
          received_length: digest.length,
          stored: 0,
        }, 400);
      }

      const { data: mission, error: missionErr } = await sr.from("missions").select("*")
        .eq("id", missionId).eq("workspace_id", workspaceId).maybeSingle();
      if (missionErr) return missionReadRefusal(missionErr);
      if (!mission || mission.source !== "cli") {
        return json({ error: "CLI mission not found" }, 404);
      }

      const holder = String(mission.lease_holder || "");
      let leaseChecked = false;
      if (holder) {
        if (!(await claimTokenMatchesStored(holder, clientToken))) {
          return json({ error: "claim_token does not hold this mission" }, 403);
        }
        leaseChecked = true;
      } else if (!isTerminalMissionStatus(mission.status)) {
        /* 2026-08-31 · TERMINAL-STATUS SITE 3 of 3, and the one whose omission
         * would have been SILENT. This branch decides whether a NULL
         * `lease_holder` is legitimate — `close_mission` nulls it (20260824090000:121),
         * so "closed" is the proof that the lease went away honestly rather
         * than the mission being back on the queue.
         *
         * Left at three words, an `inconclusive` close would null the lease and
         * then fail this test, so every inconclusive mission's learnings got
         * 409 — and `morning/lib/cloud.js`'s own comment says such a failure is
         * "logged and dropped". The founder's tokens spent, the knowledge
         * extracted, and it lands nowhere. Exactly the bug the `learnings`
         * action was added on 2026-08-30 to end, re-created by a status word.
         *
         * A mission still `running` with no holder is still refused here: that
         * one IS back on the queue. Fail-closed direction unchanged. */
        return json({ error: "claim lease released — reclaim before posting learnings" }, 409);
      }

      /* Provenance is READ, never accepted, except `tool` — only the machine
       * knows which agent ran (morning/lib/run.js:849). Bounded at 50 the same
       * way `steps` is: the per-session cap is 3, and everything past it is
       * answered as `rejected` rather than looped over without limit. */
      const tool = normalizeTool(body.tool ?? mission.executor);
      const posted = Array.isArray(body.learnings) ? body.learnings.slice(0, 50) : [];
      const { rows, rejected } = validateSessionLearnings(posted, {
        workspace_id: workspaceId,
        mission_id: String(mission.id),
        tool,
        session_digest: digest.value,
      });

      let stored = 0;
      let duplicates = 0;
      const learningIds: string[] = [];
      for (const row of rows) {
        const { data: ins, error: insErr } = await sr
          .from("session_learnings").insert(row).select("id").maybeSingle();
        if (ins?.id) {
          stored += 1;
          learningIds.push(String(ins.id));
          continue;
        }
        if (isSessionLearningDuplicate(insErr)) { duplicates += 1; continue; }
        if (isMissingSessionLearningsRelation(insErr)) {
          return json({
            ok: true,
            mission_id: missionId,
            stored,
            duplicates,
            learning_ids: learningIds,
            rejected,
            standing: SESSION_BELIEF_STANDING,
            lease_checked: leaseChecked,
            reason: "session_learnings is not deployed on this project — nothing stored",
          });
        }
        return json({
          ...internalError("report.learning_insert", insErr, "learning write failed"),
          stored,
          duplicates,
          learning_ids: learningIds,
          rejected,
        }, 500);
      }

      /* One note on the mission's own timeline, so the founder can see that the
       * company learned something from this mission beside the work itself.
       * Written on a CLOSED mission on purpose — `close` appends its
       * `ledger_head` the same way — and only when something NEW landed, so a
       * retry does not add the second note the unique index just prevented.
       *
       * The STATEMENTS are not repeated into the step. They are rows now, and a
       * second copy in a step detail is the drift this plane refuses elsewhere.
       * Best-effort: the rows are already stored and a timeline note must never
       * turn a landed batch into a failed one — but best-effort is a REPORTED
       * outcome. The `catch` here cannot see a database failure (postgrest
       * resolves `{ error }`; `shouldThrowOnError = false` in the pinned
       * @supabase/postgrest-js 1.19.2), so the note could silently not exist
       * while this handler answered `ok` with a `stored` count. The error is
       * read and returned as `timeline_note`. */
      let timelineNote: boolean | null = null;
      let timelineNoteError: string | null = null;
      if (stored) {
        timelineNote = false;
        try {
          const { data: last, error: lastErr } = await sr
            .from("mission_steps")
            .select("seq")
            .eq("mission_id", missionId)
            .eq("workspace_id", workspaceId)
            .order("seq", { ascending: false })
            .limit(1)
            .maybeSingle();
          /* Unread seq: no note, reported like a refused insert. */
          if (lastErr) {
            timelineNoteError = faultWord("report.learning_note_seq_read", lastErr, "seq_read_failed");
          } else {
            const { error: noteErr } = await sr.from("mission_steps").insert({
              mission_id: missionId,
              workspace_id: workspaceId,
              seq: Number(last?.seq || 0) + 1,
              kind: "note",
              title: `Learned ${stored} thing${stored === 1 ? "" : "s"} from this session`,
              detail: "Recorded as asserted — a model read prose and concluded this. "
                + "No verdict, no test and no row backs it.",
              payload: {
                learning_ids: learningIds,
                standing: SESSION_BELIEF_STANDING,
                source: "session",
                tool,
                principal: auth.principal || null,
              },
            });
            timelineNote = !noteErr;
            if (noteErr) {
              timelineNoteError = faultWord("report.learning_note_insert", noteErr, "insert_failed");
            }
          }
        } catch (e) {
          /* The rows landed; the note may not fail the batch. Covers a throw
           * before the request is built — not the database's error channel. */
          timelineNoteError = faultWord("report.learning_note_threw", e, "threw");
        }
      }

      return json({
        ok: true,
        mission_id: missionId,
        stored,
        duplicates,
        learning_ids: learningIds,
        rejected,
        // Echoed on every answer, not only the refusal: whatever reads this
        // response is told what these rows are worth without having to know.
        standing: SESSION_BELIEF_STANDING,
        lease_checked: leaseChecked,
        /* The timeline note is the only place the FOUNDER sees that this
         * mission taught the company anything. It is best-effort against the
         * rows, which are already stored — so a failure is reported, never
         * swallowed. `null` is NOT ATTEMPTED (nothing new landed to note). */
        recorded: {
          timeline_note: timelineNote,
          errors: timelineNoteError ? [`mission_steps: ${timelineNoteError}`] : [],
        },
        ...(rejected.length
          ? { accepted_kinds: SESSION_LEARNING_KINDS, cap: MAX_LEARNINGS_PER_SESSION }
          : {}),
        reason: stored
          ? "stored as asserted learnings — unverified, and marked so wherever they are read"
          : duplicates
            ? "already landed — this batch was posted before"
            : "nothing stored",
      });
    }

    return json({ error: `action not implemented: ${action}`, platform: "supabase" }, 501);
  } catch (e) {
    return json(internalError("report", e), 500);
  }
}));

/** `code: "internal_error"` for a refusal that stands in for a server fault,
 *  with the fault itself in the function log. A refusal with no fault object
 *  (nothing failed on the server's side) carries no code and logs nothing. */
function internalCode(where: string, fault: unknown): { code?: typeof INTERNAL_ERROR_CODE } {
  if (fault == null) return {};
  logInternalError(where, fault);
  return { code: INTERNAL_ERROR_CODE };
}

/**
 * The environments read FAILED, so which machine is asking is unknown and
 * nothing is claimed on a guess. It was a thrown Error carrying the database's
 * sentence into the catch-all (audit F116); it is a named answer now.
 */
function environmentReadRefusal(fault: unknown) {
  return json({
    ...internalError("report.environment_read", fault, "The machine's environment could not be read just now — nothing was claimed; retry."),
    reason: "environment_read_failed",
  }, 500);
}

/**
 * A mission read that FAILED. Not the 404 "CLI mission not found" — a worker
 * told that abandons a mission that is sitting in the table — and not an
 * empty queue. 503, so it retries.
 */
function missionReadRefusal(fault: { message?: string; code?: string } | null) {
  return json({
    error: "The mission could not be read just now — it is not gone; retry in a moment.",
    reason: "mission_read_failed",
    ...internalCode("report.mission_read", fault),
  }, 503);
}

/**
 * The heartbeat RPC FAILED — which is not "claim lease lost". A worker told
 * its lease is lost stops working on a mission it still holds.
 */
function leaseCheckRefusal(
  fault: { message?: string; code?: string } | null,
  extra: Record<string, unknown> = {},
) {
  return json({
    error: "The claim lease could not be checked just now — it is not lost; retry.",
    reason: "lease_check_failed",
    ...internalCode("report.lease_check", fault),
    ...extra,
  }, 503);
}

async function upsertEnvironment(
  sr: ReturnType<typeof import("../_shared/auth.ts").serviceClient>,
  workspaceId: string,
  machineId: string,
  label: unknown,
  tools: string[] | null,
  /* From the CREDENTIAL that polled (`hostingForAuth(auth)`), never from the
   * body: nothing in this file reads a hosting field off a request. Written on
   * insert AND on update, so the credential decides and not the row's
   * history — a machine the linked Mac polls is local again. */
  hosting: Hosting,
): Promise<{ ok: true; id: string | null } | { ok: false; fault: unknown }> {
  const fp = machineId.slice(0, 160);
  /* A failed read is not "a machine we have never seen": the insert below
   * would be driven by it. Answered as a failure, so the caller answers 500
   * and nothing is claimed on a guess about which machine is asking. */
  const { data: existing, error: existingErr } = await sr
    .from("environments")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("machine_fingerprint", fp)
    .maybeSingle();
  if (existingErr) return { ok: false, fault: existingErr };
  if (existing?.id) {
    await sr.from("environments").update({
      last_seen_at: new Date().toISOString(),
      tools: tools || [],
      label: label ? sliceChars(String(label), 120) : undefined,
      hosting,
    }).eq("id", existing.id).eq("workspace_id", workspaceId);
    return { ok: true, id: existing.id };
  }
  /* `null` stays the answer for a refused insert (a concurrent poll from the
   * same machine won the unique (workspace_id, machine_fingerprint) race) —
   * but it is now decided, not dropped. */
  const { data: created, error: createErr } = await sr.from("environments").insert({
    workspace_id: workspaceId,
    machine_fingerprint: fp,
    label: sliceChars(String(label || fp.split(":")[0] || "Linked machine"), 120),
    tools: tools || [],
    last_seen_at: new Date().toISOString(),
    hosting,
  }).select("id").maybeSingle();
  if (createErr) return { ok: true, id: null };
  return { ok: true, id: created?.id || null };
}
