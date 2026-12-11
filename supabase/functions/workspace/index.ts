/**
 * workspace — founder/machine enqueue surface (MVP) + Employee Chat.
 * Auth: same CLI token as report (morning-linked machine / seeded token).
 * Public: signup_status (anon or JWT) for invite-only Login banner — anonymous
 *   callers learn only whether the plane is invite-only; a signed-in caller
 *   learns their own admission. Never an answer about a typed address.
 */
import {
  resolveAuth,
  WorkspaceLookupFailed,
  json,
  corsPreflight,
  workspaceForEmail,
  workspacesForEmail,
  serviceClient,
} from "../_shared/auth.ts";
import { MACHINE_QUEUE_KIND, claimCapFailureEligible } from "../_shared/claim.ts";
/* The governor's copy of the worker door's claim-cap transition — one body,
 * two callers. claim-cap-terminal.ts says why advance needs it. */
import { failClaimCapExhausted } from "../_shared/claim-cap-terminal.ts";
/* The ONE writer of `mission_outcomes` — the same module `verify` calls. The
 * governor's terminal transitions (a founder stop, a reaped mission, a fleet
 * refused before it queued) are the ones the verifier can never grade, so
 * they write ABANDONED here through that writer rather than a second one. */
import { writeMissionOutcome } from "../_shared/mission-outcome-write.ts";
import { isFreePlan, monthKey, planHasUnlimitedRuns, planOf, runCapRefusal, runCapRemedy, runsAllowance } from "../_shared/plan-limits.ts";
import { hasOpenApproval } from "../_shared/open-approval.ts";
import { DONE_WHEN_VERIFIER_NAMES, doneWhenGate } from "../_shared/done-when.ts";
import { draftPrGate } from "../_shared/draft-pr.ts";
import {
  FLEET_MAX_STREAMS,
  FLEET_MIN_STREAMS,
  FLEET_QUEUE_KIND,
  fleetStreamRows,
  validateFleetStreams,
} from "../_shared/fleet-streams.ts";
import {
  declaredGate,
  HOSTED_WORKER_SCOPES,
  isWorkspaceOwner,
  requireMachineCredential,
  requireOwner,
  requireOwnerMutation,
  requireReadScope,
  requireScope,
} from "../_shared/iam.ts";
import {
  COMPANY_BRAIN_SCHEMA,
  brainDeliberationRow,
  tickCompanyBrainEdge,
} from "../_shared/company-brain-edge.ts";
import {
  TWIN_FOLD_CAPS,
  TWIN_FOLD_VERSION,
  diffTwin,
  foldCompany,
  isTwinDeltaKind,
  twinCursor,
  twinDigest,
  type TwinDelta,
  type TwinSnapshotState,
} from "../_shared/twin-fold.ts";
import {
  APPROVING_ANSWERS,
  GOAL_TEMPLATE_MAX_BYTES,
  GRADED_DEPARTMENTS,
  SUBSCRIPTION_PATTERN_PREFIX,
  SUBSCRIPTION_RAISED_BY,
  SUBSCRIBABLE_DELTAS,
  admissionFor,
  isGradedDepartment,
  isSubscribableDelta,
  matchSubscriptions,
} from "../_shared/department-subscriptions.ts";
import {
  OS_BRIEF_CAPS,
  briefAgentRows,
  buildOsBriefSnapshot,
  missionAgentIdsToResolve,
  missionsForWorkWindow,
  openApprovalMissionIds,
  parseWindowHours,
  type OsBriefRows,
} from "../_shared/os-brief-edge.ts";
import { missionVerdictState, verdictEvidence } from "../_shared/verdict-evidence.ts";
import { isMissingAttestationColumn } from "../_shared/verdict-write.ts";
import { answerFounderQueryEdge, type FounderQueryCtx } from "../_shared/founder-query-edge.ts";
import {
  closeAttestationEvidence,
  observeObjectiveAdvance,
  observeObjectiveClose,
  observeObjectivePlanAdvance,
  advanceDedupeKey,
  inheritAdvanceFields,
  lifetimeMissionCapDecision,
  normalizeStoredPlan,
  OBJECTIVE_LIFETIME_MISSION_CAP,
  validatePlanInput,
  verifierFromRepositoryEdge,
  OPEN_MISSION_STATUSES,
  stalledPattern,
  isLocalRunMission,
  MISSION_STALLED_MS,
  FOUNDER_STOP_COLUMN,
  founderStopSummary,
  isMissingFounderStopColumn,
} from "../_shared/super-agent-observe-edge.ts";
import {
  ACTIVE_RULES_CAP,
  applyPolicies,
  describePolicy,
  isMissingPoliciesRelation,
  normalizePolicy,
  readActiveRules,
} from "../_shared/policy-edge.ts";
import {
  listEmployeeChat,
  appendEmployeeChat,
  appendEmployeeChatEffect,
} from "../_shared/employee-chat.ts";
import {
  publicWorkspaceRow,
  briefStatsFromMissions,
  decideObjectiveAdvance,
  pickAgentForObjective,
  ADVANCE_ENQUEUE_CAP,
  normalizeRepoFullName,
  resolveMachineRepo,
  isRegisteredRepo,
  registeredRowNaming,
  repoNameKey,
  isUniqueDedupeViolation,
  CONNECTION_PROVIDERS,
  publicConnectionRow,
  publicRepositoryRow,
} from "../_shared/os-snapshot.ts";
import { observeRepositoryEdge } from "../_shared/repo-observe-edge.ts";
import {
  type ClaimSkillRow,
  NOT_CARRIED_TO_DISK,
  shapeClaimSkills,
  workerDiskSkills,
} from "../_shared/employee-claim.ts";
import { listGithubRepos } from "../_shared/github-repos-edge.ts";
import {
  buildGithubAuthorizeUrl,
  classifyUnusableState,
  exchangeGithubCode,
  GITHUB_OAUTH_MAX_LIVE_STATES,
  GITHUB_OAUTH_NOT_CONFIGURED,
  GITHUB_OAUTH_SCOPES,
  GITHUB_OAUTH_STATE_TTL_S,
  githubOAuthConfig,
  githubOAuthRedirectUri,
  hashOAuthState,
  mintOAuthState,
  oauthCodeShapeOk,
  oauthStateShapeOk,
  revokeGithubGrant,
} from "../_shared/github-oauth-edge.ts";
import { mintCliToken, hashCliToken } from "../_shared/cli-token.ts";
import { hashServiceToken, mintServiceToken } from "../_shared/service-token.ts";
import {
  HOSTED_TOKENS_PER_COMPANY,
  HOSTED_WORKER_PURPOSE,
  hostedTokenExpiry,
} from "../_shared/hosted-worker-token.ts";
import { ORPHANED_NOT_REMOVED_TABLES, TENANT_TABLES } from "../_shared/isolation-assert.ts";
import { answerDeleteWorkspace, openAccountDeletion, type AccountDeletion } from "../_shared/deletion.ts";
/* Which Terms the user agreed to (legal audit L-03) — `terms_acceptance` below. */
import { runTermsAction } from "../_shared/terms-acceptance.ts";
import { removeCompanyStorage } from "../_shared/company-storage.ts";
import {
  DEVICE_PAIR_TTL_MS,
  COMPANION_DEFAULT_PORT,
  mintPairId,
  mintExchangeToken,
  hashExchangeToken,
  devicePairIsActive,
  timingSafeEqualHex,
  supabaseFunctionsApiBase,
} from "../_shared/device-pair.ts";
import {
  DEVICE_CODE_TTL_MS,
  DEVICE_CODE_POLL_INTERVAL_S,
  DEVICE_CODE_MAX_POLLS,
  DEVICE_CODE_MAX_PENDING,
  DEVICE_CODE_MAX_PENDING_PER_SOURCE,
  DEVICE_PAIRING_START_MIGRATION,
  isMissingRpcSignature,
  DEVICE_CODE_MAX_MISSES,
  DEVICE_CODE_MISS_WINDOW_S,
  DEVICE_CODE_GRANT,
  mintUserCode,
  pairingSource,
  normalizeUserCode,
  decidedForHer,
  formatUserCode,
  sanitizeMachineLabel,
  requesterAgentFamily,
  requesterCountry,
  verificationUri,
} from "../_shared/device-code.ts";
import { SITE_URL_NOT_CONFIGURED, siteUrlRefusal } from "../_shared/site-origin.ts";
import {
  buildSupabaseWorkspaceHealth,
  HEALTH_MISSIONS_CAP,
  machineToolsFromEnvironments,
} from "../_shared/connection-health-edge.ts";
import {
  BILLING_EXHAUSTED_PATTERN,
  FOUNDER_BLOCKING_APPROVAL_KINDS,
  isFounderBlockingApproval,
  isMissingApprovalsRelation,
  judgmentFromApprovals,
} from "../_shared/judgment.ts";
import { rideBrainOptionsOnItems } from "../_shared/brain-judgment-edge.ts";
import {
  gmailInboxScan,
  customerOpsForOs,
  gateSendMail,
} from "../_shared/customer-ops-edge.ts";
import {
  caseClose,
  caseDraft,
  caseIntake,
  caseList,
  caseSendApproved,
  installReplyCheck,
  type SupportCtx,
} from "../_shared/support-cases-edge.ts";
import { salesDraftSubmit, salesDraftWork, type SalesDraftCtx } from "../_shared/sales-draft-edge.ts";
import { checkReplyDraft, draftReplyFromTemplate } from "../_shared/case-reply-honesty.ts";
installReplyCheck({ name: "case-reply-honesty", draftReplyFromTemplate, checkReplyDraft });
import {
  canAdmitSignup,
  grantSignupInvite,
  inviteRequiredBlocked,
  isInviteOnly,
  isSignupAdmin,
  markSignupInviteConsumed,
  normSignupEmail,
  revokeSignupInvite,
  SignupGateReadFailed,
} from "../_shared/signup-gate.ts";

import {
  SKILL_GRANTS_READ_CAP,
  SKILLS_LIST_CAP,
  composeSkill,
  guardSkillGrantTenancy,
  isMissingVersionColumn,
  nextSkillVersion,
  publicSkillRow,
  skillBytesUnchanged,
  skillLabel,
} from "../_shared/skills-edge.ts";

import {
  RULINGS_LIST_CAP,
  claimedServerOwnedField,
  composeFounderRuling,
  guardRulingSubjectTenancy,
  isMissingFounderRulingsRelation,
  publicFounderRulingRow,
  relationIsMissing,
  rulingStoreRefusal,
  subjectReference,
} from "../_shared/founder-ruling-edge.ts";

import {
  compensationPlan,
  composeEmployeeTemplate,
  type CompensationOp,
  type WrittenRows,
} from "../_shared/employee-template.ts";

import { refuseBlockedExecutor } from "../_shared/executor-gate.ts";
import {
  insertAgentWithRoster,
  isMissingRosterColumn,
  planRosterBackfill,
  resolveHireRoster,
} from "../_shared/roster-map.ts";
import {
  blockedApprovalPattern,
  BLOCKED_REASK_AFTER_MS,
  judgmentsFromBlocked,
} from "../_shared/advance-blocked-judgment.ts";
import {
  checkSubscriptionFields,
  isKnownPushServiceEndpoint,
  forgetSubscription,
  publicFanout,
  notificationForMachineApproval,
  pushApprovalToWorkspace,
  pushObjectiveToWorkspace,
  pushToWorkspace,
  PUSH_URGENCY,
} from "../_shared/web-push.ts";
/* `sliceChars` is `.slice(0, n)` for a bound whose n is a count of CHARACTERS —
 * it never cuts a surrogate pair in half — and `firstUnstorable` names a string
 * Postgres refuses as text before the insert does. Argued in
 * `_shared/char-length.ts`. */
import { firstUnstorable, sliceChars } from "../_shared/char-length.ts";

/**
 * Started runs a free workspace gets, per NOW.md §2 ("office + 1 employee + 3
 * started runs"). Named rather than inlined so the number the product SELLS and
 * the number it ENFORCES cannot drift apart silently.
 *
 * The free tier caps HIRING, never the MAP (NOW.md §2 rule 2). `Formation.jsx`
 * holds no plan check and must not gain one — a founder shown one employee is
 * looking at an agent, not a company. If a plan gate ever appears on the
 * formation map, it is a regression against the pricing model, not a feature.
 */
const FREE_PLAN_STARTED_RUNS = 3;

/**
 * THE TOOLS A HIRE MAY BE POINTED AT — one list, read by both doors.
 *
 * This was a `const KNOWN` local inside the `hire_agent` block until
 * `employee_create` needed the same answer. A second copy would have been the
 * `supabase-fake.js` defect one layer up: two lists for one question, drifting
 * without a single test going red, and the drift here would mean the factory
 * accepting an executor the hand-hire refuses (or the reverse) with no way to
 * tell which door a founder used.
 *
 * `agent://` is accepted by prefix as well — see the refusal at the two sites.
 */
const KNOWN_EXECUTORS = new Set([
  "cli://claude-code",
  "cli://script",
  "agent://worker",
  "agent://secretary",
  "agent://email",
  "agent://banking",
  "agent://procurement",
  // Social publish is a cloud-governed effect, like Gmail — not a CLI on
  // the founder's Mac. Listed here so the refusal below can name it.
  SOCIAL_PUBLISHER_EXECUTOR,
]);
import { resolveHireFirstWork, wantsHireFirstWork } from "../_shared/hire-first-work-edge.ts";
import {
  defaultExecutorForDepartment,
  existingDepartmentLead,
  isSocialDepartment,
  normalizeLeadFields,
  refuseSecondLead,
  SOCIAL_DEPARTMENT_ID,
  SOCIAL_PUBLISHER_EXECUTOR,
  SOCIAL_ROLE_TITLE,
} from "../_shared/social-lead-edge.ts";
import {
  canBeLive,
  composeSocialPost,
  isDue,
  reschedule as rescheduleSocialPost,
} from "../_shared/social-post-edge.ts";
import {
  connectableNetworks,
  encryptToken,
  publicSocialAccount,
} from "../_shared/social-account-edge.ts";
import {
  decidePublish,
  postUpdateFromOutcome,
  publishPost,
} from "../_shared/social-publish-edge.ts";
import { MAX_STRING_IN_AREA, SCAN_QUEUE_KIND } from "../_shared/repo-scan.ts";
/* A read that failed is not an empty company. `rows`/`row` are null on the
 * failure arm, so a dropped error cannot become `[]` or a 404 about a row
 * that is in the table. See `_shared/read-or-refuse.ts`. */
import { readRefusal, readRow, readRows } from "../_shared/read-or-refuse.ts";
import {
  agentTakesNoWork,
  FREE_AGENT_CAP_SENTENCE,
  freeSeatRefusal,
  publicRetiredAgent,
  restoreAgentDecision,
  retireAgentDecision,
  retireAgentId,
} from "../_shared/agent-retire.ts";
import {
  archiveEnvironmentDecision,
  environmentIdFrom,
  publicArchivedEnvironment,
  requireListedEnvironment,
  restoreEnvironmentDecision,
} from "../_shared/environment-archive.ts";
import {
  callModelLane,
  composeCommandSystem,
  labelAreasSystem,
  modelLaneConfigured,
  parseAreaLabels,
  parseComposeProposal,
  parseQuestionRoute,
  routeQuestionSystem,
} from "../_shared/model-lane.ts";
import {
  MODEL_LANE_CALLS_TABLE,
  MODEL_LANE_USAGE_ROW_CAP,
  isMissingModelLaneCallsRelation,
  recordModelLaneCall,
  summarizeModelLaneCalls,
} from "../_shared/model-lane-meter.ts";
import { modelLaneAllowanceRefusal } from "../_shared/model-lane-allowance.ts";
import {
  SCHEDULES_DUE_CAP,
  composeScheduleRow,
  isScheduleDue,
  nextDueAtIso,
  scheduleDedupeKey,
  scheduleLabel,
} from "../_shared/scheduled-instructions.ts";
import {
  fetchLinkedAccounts,
  NO_PUBLISHER,
  publisherConfigured,
  resolveAdapter,
} from "../_shared/social-adapter-edge.ts";
import {
  composeSlot,
  nextSlot,
  slotLabel,
} from "../_shared/social-slot-edge.ts";
import {
  checkPostMedia,
  MEDIA_BUCKET,
  planUpload,
  publicSocialMedia,
  storagePath,
} from "../_shared/social-media-edge.ts";
/* Per-employee billing — dark until armed. See `_shared/employee-seats.ts`. */
import {
  type SeatContext,
  seatAfterHire,
  seatGateBeforeHire,
  seatPutBack,
  seatPutBackConfirmed,
  seatReconcile,
  seatRequestKey,
} from "../_shared/employee-seats.ts";
import { employeeSeatArming, readStripeEnv } from "../_shared/stripe-checkout.ts";
import { composeCompanyState, parseCompanyStateCursor } from "../_shared/company-state.ts";
import { logged } from "../_shared/log.ts";
import { readJsonBody } from "../_shared/request-body.ts";
import { logPhases, phaseTimer } from "../_shared/phase-timer.ts";
import { applyDeclaredDefaults } from "../_shared/declared-default.ts";
import { inviteRedirect } from "../_shared/invite-redirect.ts";
import { authInviteOutcome, authInviteReply, type AuthInviteOutcome } from "../_shared/auth-invite-reply.ts";
import { internalError, logInternalError } from "../_shared/client-error.ts";
import { withReservedRun } from "../_shared/reserved-run.ts";
import {
  CLOCK_TOKEN_PREFIX,
  WORKER_PULSE_ENV_CAP,
  WORKER_PULSE_TOKEN_CAP,
  workerPulse,
} from "../_shared/worker-pulse.ts";

/**
 * What the browser is allowed to see of a post — and the last place a `live`
 * that cannot be opened is caught.
 *
 * The table's CHECK constraint makes this row impossible; reporting `unknown`
 * rather than trusting the column means a constraint dropped by a future
 * migration degrades into honesty instead of into a green card with a dead
 * link (§21). `created_by` is a user id and stays server-side.
 */
/**
 * How many due posts one clock pass may publish.
 *
 * Bounded like `ADVANCE_ENQUEUE_CAP`: a backlog after downtime must drain over
 * several passes rather than firing a month of scheduled posts in one burst at
 * whatever hour the clock came back.
 */
const SOCIAL_PUBLISH_CAP = 10;

/**
 * How many posts one calendar read returns, and which of them it may cut.
 *
 * The two status lists partition the `social_post` CHECK
 * (20260822101500_social_post.sql): a post that has not finished is never
 * cut to make room for one that has.
 */
const SOCIAL_POST_LIST_CAP = 500;
const SOCIAL_POST_OPEN_STATUSES = ["scheduled", "publishing", "blocked", "unknown"];
const SOCIAL_POST_DONE_STATUSES = ["live", "failed"];

/**
 * How long a publisher's read-link to a photo or video stays valid.
 *
 * Long enough for an aggregator to fetch a 200 MB video and retry once; short
 * enough that a URL captured from a log is dead before it is useful.
 */
const SOCIAL_MEDIA_URL_TTL_SEC = 900;

/**
 * How long a post may sit in `publishing` before this tick stops calling it
 * in flight.
 *
 * `publishing` is written by a compare-and-set the moment a post is claimed,
 * and everything that can go wrong happens after it: the network calls to each
 * connected account, an attempt row per network, the reconnect writes. If the
 * isolate is evicted or dies anywhere in there, the row stays `publishing` —
 * and NOTHING in this product ever reads that status again. The due-post select
 * takes only `scheduled`, no query anywhere ages it, and `reschedule` refuses
 * to move it ("This one is going out right now"). The founder's calendar showed
 * "Going out now." for ever, which is a §38 fiction: nothing measured says it is
 * going out. Their only move was to delete the post and write it again.
 *
 * Fifteen minutes is far past any real publish. The edge invocation that claimed
 * the row cannot outlive its own platform timeout by minutes, and the media
 * read-links it may still be using expire at SOCIAL_MEDIA_URL_TTL_SEC. A pass
 * still legitimately in flight also wins the race anyway: its terminal write
 * lands after this one and states what actually happened.
 */
const SOCIAL_PUBLISHING_STUCK_MS = 15 * 60 * 1000;

/**
 * What a reaped post says about itself.
 *
 * UNKNOWN, not "failed" — the honest word. The claim happened, so the publish
 * may or may not have reached each network; a "failed" here would be a verdict
 * nothing measured. `unknown` is already in the status vocabulary
 * (`_shared/social-post-edge.ts`) and in the column's CHECK, and `reschedule`
 * refuses only `live` and `publishing` — so this is a state the user can act on.
 */
const SOCIAL_PUBLISHING_STUCK_REASON =
  "This was handed to the publisher and never reported back. Whether the networks "
  + "received it is unknown — check the accounts before scheduling it again.";

/** The database refused a second post into an hour a fill already took
 * (`social_post_slot_instant_uq`, 20260929163000). Read by name, so no other
 * unique violation is mistaken for it. */
function isSlotInstantTaken(err: { code?: unknown; message?: unknown } | null | undefined): boolean {
  return String(err?.code || "") === "23505"
    && String(err?.message || "").includes("social_post_slot_instant_uq");
}

function publicSocialPost(row: Record<string, unknown>) {
  const claimsLive = String(row.status || "") === "live";
  return {
    id: row.id,
    body: row.body,
    scheduled_at: row.scheduled_at || null,
    timezone: row.timezone || "UTC",
    networks: Array.isArray(row.networks) ? row.networks : [],
    media_ids: Array.isArray(row.media_ids) ? row.media_ids : [],
    status: claimsLive && !canBeLive(row) ? "unknown" : row.status,
    blocked_reason: row.blocked_reason || null,
    permalink: row.permalink || null,
    external_post_id: row.external_post_id || null,
    agent_id: row.agent_id || null,
    objective_id: row.objective_id || null,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
  };
}

/**
 * Objective status vocabulary, partitioned ONCE so no two lists in this file
 * can disagree about what counts as terminal.
 *
 * 2026-08-21 · W3A (handoff from U4): the `os`/brief `live_objectives` filter
 * blocklisted ["completed","failed","cancelled"] and did NOT list "achieved".
 * Once U4 wired the terminal close (migration 20260821090000 admits the
 * "achieved" status, and observeObjectiveClose writes it), a FINISHED objective
 * closed as "achieved" was still counted LIVE — a completed outcome reported as
 * ongoing work. That is the exact "a second list that drifts" defect this repo
 * keeps naming: `OPEN` below (the advance whitelist) already excluded
 * "achieved" correctly, but the os-block blocklist had been written by hand and
 * never updated when "achieved" was introduced.
 *
 * src/components/os/views/ObjectivesView.jsx:218 is the founder-facing source
 * of truth and treats ["achieved","failed","cancelled"] as closed. The DB
 * CHECK (same migration) still admits legacy "completed" — a word no writer
 * produces and no UI renders, but old rows may carry it — so it stays terminal
 * here too, matching the pre-existing `OPEN` complement (OPEN never listed
 * "completed" as open either).
 *
 * OPEN is DERIVED as the complement, so adding a status to the vocabulary
 * forces a deliberate terminal/non-terminal choice and can never silently land
 * a new status in both sets or neither.
 */
const OBJECTIVE_STATUSES = Object.freeze([
  "open",
  "planning",
  "executing",
  "blocked",
  "completed",
  "achieved",
  "failed",
  "cancelled",
]);
const TERMINAL_OBJECTIVE_STATUSES = Object.freeze([
  "completed",
  "achieved",
  "failed",
  "cancelled",
]);
const OPEN_OBJECTIVE_STATUSES = Object.freeze(
  OBJECTIVE_STATUSES.filter((s) => !TERMINAL_OBJECTIVE_STATUSES.includes(s)),
);
/* How many verdict rows one advance tick reads per objective. Named because
 * a plan objective that hits this window is treated as UNKNOWN rather than
 * graded from a partial view — see the read in the advance block. */
const VERDICT_READ_WINDOW = 40;
/* How many of an objective's machine_queue missions one tick reads. The OTHER
 * input to the same step pointer, and it needed the same rule: a full window is
 * a truncated window, and a pointer placed from a prefix REGRESSES — the tick
 * re-dispatches a step that already holds a PASS Verdict, the duplicate lands
 * outside the window too, and it happens again every tick. It also decides
 * whether anything is still running, so unlike the verdicts window a truncated
 * one can OVERSTATE progress and let an objective close while work is live. */
const OBJECTIVE_MISSION_WINDOW = 40;
/* How many of ONE objective's approvals one advance tick reads, open and
 * answered alike.
 *
 * 2026-09-06 — the measured defect. These two reads used to be a single
 * WORKSPACE-WIDE `.limit(80)` taken once per tick and filtered per objective in
 * memory. Both of them answer per-PATTERN questions:
 *   · "is there already an open card for mission_stalled:<id>?" — if the answer
 *     is wrongly no, advance inserts a second identical, unanswerable card, and
 *     the insert enlarges the very window that hid the first one. A five-minute
 *     cron makes that 288 cards a day, growing, and nothing in this product
 *     ever deletes an approval (see _shared/open-approval.ts).
 *   · "did the user already answer about this pattern?" — if the answer is wrongly
 *     no, the decision the user made is thrown away and the user is asked again, which is
 *     the exact defect super-agent-observe-edge.ts documents as fixed.
 * Eighty unanswered approvals is not an exotic state: it is eighty stalled
 * missions the user has not answered, in a product whose promise is that the user stops
 * watching. Driven through the real handler
 * (test/harness/supabase-plane/workspace-handler-advance-approvals-probe.mjs),
 * the truncated read raised a duplicate card and re-asked an answered question;
 * the same fixture with no noise did neither.
 *
 * So the reads are scoped to the objective being decided — every pattern these
 * two answers are consulted for is written with THIS objective_id — and a full
 * window is treated as a truncated window: the objective is skipped, loudly,
 * rather than decided from a prefix. The one workspace-level pattern
 * (BILLING_EXHAUSTED_PATTERN, objective_id null) asks the database for that one
 * pattern through `hasOpenApproval` instead. */
const OBJECTIVE_APPROVAL_WINDOW = 200;

/**
 * HOW MANY OPEN OBJECTIVES ONE `advance` TICK EXAMINES, AND HOW IT CHOOSES.
 *
 * Each examined objective costs several reads, so a tick is bounded. It used
 * to be bounded by reading the 40 OLDEST open objectives and nothing else, and
 * an objective closes only on a PASS or a denied escalation — so forty
 * long-running ones kept every newer objective out of every tick, for good,
 * while `live_objectives` said 40 (audit F200). Measured on the real handler:
 * with 40 older objectives holding healthy work, the one the user had just stated
 * got no mission in three ticks; with 39 it got one on the first.
 *
 * So the ids of every open objective are read (two columns, oldest first, up
 * to ADVANCE_OBJECTIVE_ID_SCAN) and, when there are more than the window, the
 * window starts at a random place in that list and wraps. No objective can be
 * shut out by the ones ahead of it, the tick's enqueue budget is not always
 * spent from the same end, and the count is the table's, not the window's.
 */
const ADVANCE_OBJECTIVE_WINDOW = 40;
const ADVANCE_OBJECTIVE_ID_SCAN = 2000;

/**
 * HOW MANY LIVE EMPLOYEES `advance` ROUTES FROM. Work was routed from one
 * unfiltered, unordered `.limit(80)` over every `agents` row, so 80 retired
 * rows (live-smoke hires and retires one per run) left a live employee out
 * and their OWN objective came back "staffed employee — … or set
 * owner_agent_id" (audit F6). Routing now reads live rows only, oldest
 * first, cap + 1 so truncation is measured; an owner outside the window is
 * read by id. The Twin fold has its own read — every status, newest first,
 * `TWIN_FOLD_CAPS.agents` rows, and `people.truncated` when that is not all.
 */
const ADVANCE_LIVE_AGENT_WINDOW = 200;

/* ── THE TWIN'S FOUR CAPS, AND WHY EACH ONE IS THE NUMBER IT IS ─────────────
 *
 * Every one of these bounds a per-tick cost, and every one is chosen so that
 * hitting it is SAFE rather than lossy — the work waits for the next tick, it
 * is never dropped. For ADMIT that is true because the fold is pure: a tick
 * that ran out of budget recomputes the same state five minutes later. For
 * PROPOSE it is NOT, because a delta exists only in the one snapshot whose
 * diff produced it — so PROPOSE also re-reads the stored deltas of the last
 * TWIN_PROPOSE_REPLAY_SNAPSHOTS snapshots and asks whatever has no card yet.
 * Before that replay, a capped or failed proposal was lost for good while
 * its skip said "the rest wait for the next one" (audit F25).
 */

/** Answered proposals admitted per tick. A backlog after downtime drains over
 *  several ticks, exactly as ADVANCE_ENQUEUE_CAP makes the mission queue
 *  drain, and for the same reason: a tick that creates forty objectives at
 *  once is a tick nobody can read afterwards. */
const TWIN_ADMIT_CAP = 10;

/** New questions raised per tick. Deliberately smaller than the admit cap —
 *  cards cost their attention and admissions cost their nothing, because the user has
 *  already paid the attention for those. */
const TWIN_PROPOSE_CAP = 5;

/** Snapshots whose stored deltas PROPOSE re-reads each tick, so a proposal
 *  the cap (or a failed read or write) left unasked is asked on a later tick.
 *  Snapshots are written only on change, so this is twenty CHANGES back, not
 *  twenty ticks; a delta older than that is no longer proposed. */
const TWIN_PROPOSE_REPLAY_SNAPSHOTS = 20;

/** Subscription cards read to tell which replayed proposals are already
 *  asked. A full window cannot tell, so the replay is skipped, loudly. */
const TWIN_PROPOSE_REPLAY_CARD_WINDOW = 500;

/** Active subscriptions read per tick. Well above the one row this mechanism
 *  is expected to hold for months; a workspace that exceeds it has a
 *  configuration problem, not a capacity one. */
const TWIN_SUBSCRIPTION_CAP = 50;

/** Model-lane rows aggregated per tick, NEWEST FIRST. The count is a
 *  MEASUREMENT of the rows read, not of the table — so a full window carries
 *  `inference.truncated: true` and the UI says "at least N". Until audit F231
 *  the read had no order and no truncated bit, and a company past 500 calls
 *  was shown "500 calls in this window" for ever. */
const TWIN_INFERENCE_CAP = 500;

/** 42P01 on twin_snapshots — the migration has not been pushed. The same shape
 *  as `isMissingPoliciesRelation` and `isMissingModelLaneCallsRelation`: an
 *  unmigrated plane is the NORMAL case here, not the edge case, and it must be
 *  reported by name rather than as a generic failure. */
/**
 * THE FREE PLAN'S ONE SEAT, REFUSED BY THE DATABASE (F7). Each door that adds
 * a live employee reads the team first, and two hires sent together both read
 * an empty seat; the `agents_free_plan_one_live` trigger (20260929150000)
 * refuses the second write with the message `free_agent_cap`. This names that
 * refusal so each door can answer it as the plan's 402, not a server error.
 */
function isFreeSeatTaken(err: { message?: unknown } | null | undefined): boolean {
  return String(err?.message || "") === "free_agent_cap";
}

/**
 * EMPLOYEES BEYOND THE PLAN (docs/NOW.md §2). What each door that changes the
 * live headcount — `hire_agent`, `employee_create`, `restore_agent`,
 * `retire_agent` — hands `seatGateBeforeHire` / `seatReconcile`. The team is
 * read from rows at the moment of asking, with the free cap's own projection,
 * and the Stripe environment at call time. Unarmed, both calls return before
 * reading either, so a door that runs them is the door it was.
 */
function employeeSeatContext(
  // deno-lint-ignore no-explicit-any
  sr: any,
  workspace: Record<string, unknown>,
  workspaceId: string,
  body: Record<string, unknown>,
): SeatContext {
  return {
    env: readStripeEnv(),
    workspace,
    readTeam: () => readRows(sr.from("agents").select("id, status, hire_phase").eq("workspace_id", workspaceId)),
    requestKey: seatRequestKey(body),
    // One seat sync per company at a time — migration 20261005090000. A failed
    // RPC answers null, and the gate refuses the hire by name rather than run
    // unserialized.
    lease: {
      acquire: async (holder: string, ttlSeconds: number) => {
        const { data, error } = await sr.rpc("seat_sync_lease_acquire", {
          p_workspace: workspaceId,
          p_holder: holder,
          p_ttl_seconds: ttlSeconds,
        });
        if (error || typeof data !== "boolean") return null;
        return data;
      },
      release: async (holder: string) => {
        const { error } = await sr.rpc("seat_sync_lease_release", { p_workspace: workspaceId, p_holder: holder });
        if (error) throw new Error(`seat_sync_lease_release: ${error.message ?? "failed"}`);
      },
    },
  };
}

/**
 * THE ONE READER OF "THIS WORKSPACE'S ACTIVE REPOSITORIES".
 *
 * Until 2026-09-17 this chain was written out verbatim at six call sites —
 * hire_agent's first work, scan_now, founder_instruct, start_machine_mission,
 * start_fleet_mission and advance — and every one of them read
 * `const { data: … } = await …`, dropping the error. A failed SELECT and an
 * empty registry then produced the same value, `[]`, and the founder was
 * told "repository required — register a repo and bind it to this employee"
 * about a repository that was sitting in the table the whole time
 * (docs/open/DECISIONS-2026-09-06.md #2: fifteen founder-visible sites, six
 * of them this helper). Six copies also drift: 5689 had already grown three
 * extra columns the others lacked.
 *
 * `rows: null` means the read FAILED — UNKNOWN, never "no repositories" —
 * and every caller refuses by name (`repositories_read_failed`) instead of
 * resolving against an empty list. `columns` is the caller's projection; the
 * tenant predicate is not the caller's to write.
 *
 * NOT CAPPED, and that is the point (F199). Every caller decides ABSENCE
 * from this list — "repository not registered for this workspace", and in
 * schedules_due a spent occurrence — and an unordered `.limit(40)` cannot
 * say what is absent: the 41st active repository was refused as
 * unregistered. `register_repo` reads the same table unbounded for the same
 * reason; the rows are three short columns for one workspace.
 *
 * The return type is a UNION, not a pair of independently-nullable fields, so
 * that a caller which has refused on `.error` reads `.rows` as an array with
 * no `|| []` to write. That default is the defect itself: the type is what
 * keeps the next editor from typing it back in.
 */
/**
 * `environments.hosting` for machines a read has already listed — whether the
 * credential that last polled as each one was a hosted worker's (written by
 * `report` from the credential, _shared/hosted-worker-token.ts).
 *
 * A SECOND READ, ON PURPOSE. The Setup lists' own reads keep the column list
 * `a-fixture-machine-can-be-archived-and-brought-back.test.mjs` pins, so the
 * archived-machine guarantee it holds them to is untouched; this asks for the
 * one new column by id, scoped to the company and to live rows like the read
 * it follows. It answers the way postgrest-js does — `{ data, error }`, never
 * a throw — so each caller checks its error like every other read it makes.
 * `last_seen_at` rides along because every environments select on this plane
 * carries the one column presence is derived from
 * (connections-does-not-call-an-online-mac-offline.test.js); the merge below
 * takes `hosting` alone, so the first read's presence is never overwritten.
 */
async function readEnvironmentHosting(
  // deno-lint-ignore no-explicit-any
  sr: { from: (table: string) => any },
  workspaceId: string,
  rows: Array<Record<string, unknown>> | null | undefined,
): Promise<{ data: Array<Record<string, unknown>> | null; error: { message?: string; code?: string } | null }> {
  const ids = (rows || []).map((r) => r?.id).filter((id) => id != null).map(String);
  if (!ids.length) return { data: [], error: null };
  const { data, error } = await sr
    .from("environments")
    .select("id, hosting, last_seen_at")
    .eq("workspace_id", workspaceId)
    .is("archived_at", null)
    .in("id", ids);
  return error ? { data: null, error } : { data: data || [], error: null };
}

/**
 * Each listed machine with its `hosting`. `hostingRows: null` (the read
 * failed) or a row gone between the two reads gives `hosting: null` — unknown,
 * never "local", which would be a guess dressed as a fact (§38).
 */
function mergeEnvironmentHosting(
  rows: Array<Record<string, unknown>>,
  hostingRows: Array<Record<string, unknown>> | null,
): Array<Record<string, unknown>> {
  const by = new Map<string, unknown>((hostingRows || []).map((r) => [String(r.id), r.hosting]));
  return rows.map((r) => {
    const h = hostingRows ? by.get(String(r?.id)) : null;
    return { ...r, hosting: h == null ? null : String(h) };
  });
}

type ActiveRepositoriesRead =
  | { rows: Array<Record<string, unknown>>; error: null }
  | { rows: null; error: { message?: string } };

async function loadActiveRepositories(
  // deno-lint-ignore no-explicit-any
  sr: { from: (table: string) => any },
  workspaceId: string,
  columns = "id, full_name, status",
): Promise<ActiveRepositoriesRead> {
  const { data, error } = await sr
    .from("repositories")
    .select(columns)
    .eq("workspace_id", workspaceId)
    .eq("status", "active");
  if (error) return { rows: null, error };
  return { rows: (data || []) as Array<Record<string, unknown>>, error: null };
}

/**
 * TWO REGISTERED REPOSITORIES ARE NOT ZERO.
 *
 * `resolveMachineRepo` returns null for two different reasons: nothing is
 * registered, or more than one is and nothing says which. Until 2026-10-11
 * founder_instruct, start_machine_mission and start_fleet_mission read both
 * as the first, and a founder with a frontend repo and a backend repo was
 * told "repository required — register a repo" about two repositories the user
 * had registered. From chat the user could start no work at all
 * (supabase/test/a-refusal-names-the-remedy-that-exists.test.mjs).
 *
 * The distinct active owner/name repositories, one spelling per repository
 * (GitHub compares case-insensitively, as `resolveMachineRepo` does), sorted
 * so the sentence reads the same twice.
 */
function distinctActiveRepos(registered: Array<Record<string, unknown>>): string[] {
  const byKey = new Map<string, string>();
  for (const r of registered) {
    if (String(r?.status || "active") !== "active") continue;
    const name = normalizeRepoFullName(r?.full_name);
    const key = repoNameKey(name);
    if (name && key && !byKey.has(key)) byKey.set(key, name);
  }
  return [...byKey.values()].sort();
}

/**
 * THE REMEDY THE AMBIGUOUS REFUSAL NAMES, MADE TRUE: a message that STARTS
 * with a registered `owner/name:` runs there. Only the leading position
 * counts — "port the parser from acme/api" mid-sentence must not pick a
 * repository by accident — and only a name that is registered here, matched
 * the way GitHub matches it. Anything else is null and the door refuses.
 * Read only when `resolveMachineRepo` could not pick, so a body `repo` or a
 * bound employee always wins over the text.
 */
function repoLeadingMessage(text: unknown, registered: Array<Record<string, unknown>>): string | null {
  const lead = /^\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\s*:/.exec(String(text || ""));
  if (!lead) return null;
  const active = registered.filter((r) => String(r?.status || "active") === "active");
  const row = registeredRowNaming(lead[1], active);
  return row ? normalizeRepoFullName(row.full_name) : null;
}

/** How many names the sentence spells out before it says "and N more". */
const AMBIGUOUS_REPOS_NAMED = 5;

/**
 * The 400 for "two or more registered, none chosen", or null when fewer than
 * two are registered (the caller keeps its own "register a repo" sentence for
 * zero). `remedy` is the door's own `do`: the two moves that exist differ per
 * door — a chat message can lead with owner/name, a fleet takes a `repo`.
 */
function ambiguousRepoRefusal(
  registered: Array<Record<string, unknown>>,
  nothing: string,
  remedy: (example: string) => string,
): Record<string, unknown> | null {
  const names = distinctActiveRepos(registered);
  if (names.length < 2) return null;
  const shown = names.slice(0, AMBIGUOUS_REPOS_NAMED).join(", ");
  const more = names.length > AMBIGUOUS_REPOS_NAMED ? ` and ${names.length - AMBIGUOUS_REPOS_NAMED} more` : "";
  return {
    error: `${names.length} repositories are registered here (${shown}${more}) and this does not say which one, so ${nothing}.`,
    reason: "repository_ambiguous",
    repositories: names,
    blocked: {
      missing: "which repository",
      why: `${names.length} repositories are registered and nothing in this request picks one`,
      do: remedy(names[0]),
    },
  };
}

/**
 * THE FOUNDER'S RULES, ASKED AT EVERY START OF WORK — NOT ONLY AT DELEGATION.
 *
 * PoliciesView tells them "Rules you write bind every start of work and every
 * delegation by a lead — a matching start is held". Until 2026-09-29 only
 * `advance` read the `policies` table on this plane (the start-path call site
 * the view's comment named lived in `base44/functions/workspace/entry.js`, the
 * plane that was left). `start_machine_mission` — open to the `stwin_` CLI
 * token and the `stsa_` service token — `founder_instruct`,
 * `start_fleet_mission`, a hire's first work, `start_repo_scan` and
 * `schedules_due` all inserted a running mission past an `ask_before_repo`
 * rule on that very repo. Every one of those doors now calls this before it
 * reserves a run or writes a row.
 *
 * `applyPolicies` answers nothing without an objective, so a start is
 * described as one: the goal is its statement, the bar it names (`target`, or
 * the verifier its done_when resolved to) is its target, and the employee's
 * department is its department. `cap_attempts` needs a step and never fires on
 * a first start, which is its meaning.
 *
 * `unread` is not "no rules": a failed read refuses the start (the caller
 * answers `policies_read_failed`), because a rule that could not be read is
 * exactly the rule that would have held this. A plane whose `policies`
 * migration has not been pushed has no rules to read — the same exemption the
 * policy doors themselves make (`isMissingPoliciesRelation`).
 */
type StartPolicyGate =
  | { held: null; unread: null; truncated: false }
  | { held: { question: string | null; policy_id: string | null }; unread: null; truncated: false }
  | { held: null; unread: { message?: string }; truncated: false }
  | { held: null; unread: null; truncated: true };

async function policyGateForStart(
  // deno-lint-ignore no-explicit-any
  sr: { from: (table: string) => any },
  workspaceId: string,
  start: { goal: string; target?: unknown; department_id?: unknown; repo?: unknown },
): Promise<StartPolicyGate> {
  /* The same read `advance` and `schedules_due` make (register W1): these
   * doors read 60 rules unordered, so them 61st rule never held a start. */
  const rules = await readActiveRules(sr, workspaceId);
  if (rules.unread) return { held: null, unread: rules.unread, truncated: false };
  if (rules.truncated) return { held: null, unread: null, truncated: true };
  const ruled = applyPolicies(rules.rows, {
    objective: {
      statement: start.goal,
      target: String(start.target || "").trim(),
      department_id: String(start.department_id || ""),
    },
    repo: start.repo ? String(start.repo) : null,
  });
  if (!ruled.hold) return { held: null, unread: null, truncated: false };
  return { held: { question: ruled.question, policy_id: ruled.policy_id }, unread: null, truncated: false };
}

/** What a start door says when their rule set is wider than one read holds. */
const POLICIES_TRUNCATED_BLOCK = {
  missing: "every one of your rules",
  why: `you have more than ${ACTIVE_RULES_CAP} active rules and a start reads ${ACTIVE_RULES_CAP} — `
    + "it will not start work past a rule it did not see",
  do: "Retire the rules you no longer need in Setup · Policies, then start the work again.",
};

/** The answer a direct start door gives when `policyGateForStart` stops it —
 *  null when the start may proceed. Nothing has been reserved or written yet
 *  at any call site, so there is nothing to hand back. */
function policyStartRefusal(
  action: string,
  gate: StartPolicyGate,
): { body: Record<string, unknown>; status: number } | null {
  if (gate.unread) {
    return {
      body: {
        ...internalError(action, gate.unread, "Your rules could not be read, so nothing was started."),
        reason: "policies_read_failed",
      },
      status: 503,
    };
  }
  if (gate.truncated) {
    return {
      body: {
        error: `You have more than ${ACTIVE_RULES_CAP} active rules, so nothing was started past a rule it did not read.`,
        reason: "policies_truncated",
        blocked: POLICIES_TRUNCATED_BLOCK,
      },
      status: 409,
    };
  }
  if (gate.held) {
    return {
      body: {
        error: gate.held.question || "Held by your rule — the company is asking you first.",
        reason: "policy",
        policy_id: gate.held.policy_id,
        blocked: {
          missing: "founder judgment",
          why: "A rule you wrote asks you before this work starts.",
          do: "Change or retire the rule in Setup · Policies, then start the work again.",
        },
      },
      status: 409,
    };
  }
  return null;
}

function isMissingTwinSnapshots(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  if (String(err.code || "") === "42P01") return true;
  const m = String(err.message || "").toLowerCase();
  return m.includes("does not exist") && m.includes("twin_snapshots");
}

/** 42P01 on department_subscriptions. Same argument. */
function isMissingSubscriptions(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  if (String(err.code || "") === "42P01") return true;
  const m = String(err.message || "").toLowerCase();
  return m.includes("does not exist") && m.includes("department_subscriptions");
}

/**
 * How many still-open missions one advance tick examines for a stall,
 * regardless of which objective (if any) they belong to.
 *
 * 2026-09-06 — the measured hole. `inflightDecision` is the only thing on this
 * plane that notices a mission nothing is progressing, and it was reachable
 * from exactly one place: the per-objective loop's read, which is
 * `.eq("objective_id", …).eq("kind", MACHINE_QUEUE_KIND)` over OPEN objectives
 * only. Every other way a mission is created writes no objective_id at all —
 * `enqueue`, `schedules_due` (the standing instructions that exist so the user stops
 * watching), and the repository scan — so a standing instruction that fires at
 * 09:00 and whose machine never comes back is observed by nothing, escalated by
 * nothing, and reaped by nothing. It stays `running` for ever. So does any
 * mission whose objective has since closed, and any fleet stream.
 * `connection_health` counts those rows in `queue_waiting`/`stuck_leases`, but
 * no QUESTION ever reaches them, which is the state inflightDecision's own
 * docstring names: "the workspace reports a mission in progress that nothing on
 * earth is progressing".
 *
 * Bounded like every other read in this tick. Oldest-created first, because a
 * mission stalled for an hour was necessarily created more than an hour ago, so
 * the stalest candidates are always inside the window; and each one this sweep
 * resolves leaves the open set, so a backlog drains over ticks instead of
 * needing one unbounded pass.
 */
const STALL_SWEEP_CAP = 20;
/**
 * HOW MANY OPEN MISSIONS ONE SWEEP READS — more than it may act on. "Deny" on
 * a stall card means "leave it running": that mission stays open, is never
 * asked about again, and keeps its place among the oldest. Reading only
 * STALL_SWEEP_CAP rows let twenty such missions blind the sweep to every newer
 * silent one, for good (audit F203). So the sweep reads this many (+1, so
 * truncation is measured), examines them a STALL_SWEEP_CAP page at a time, and
 * still asks or stops at most STALL_SWEEP_CAP per tick; whatever it did not
 * examine is named in `stalled` as unmeasured.
 */
const STALL_SWEEP_READ = 200;

/**
 * `objectives_to_plan` pages through the unplanned open objectives, oldest
 * first, because "has no mission yet" is decided after the read: a single
 * window of the oldest was filled by objectives `advance` had already started,
 * and a newer one that wants a plan was never offered (audit F201). Bounded:
 * a scan that spends its pages before the rows run out says `truncated`.
 */
const PLAN_SCAN_PAGE = 20;
const PLAN_SCAN_PAGES = 5;

/**
 * WHETHER A MACHINE IS LINKED TO THIS COMPANY — the same answer `hire_agent`
 * reads before it queues first work (`buildSupabaseWorkspaceHealth` →
 * `cli_linked`: a workspace CLI token exists). `claim_mission_first` answers
 * only that token, so with none nothing can claim queued machine work.
 *
 * Used for the start doors' success copy: "queued on the linked machine" was
 * said to a company that had never linked one (§38).
 *
 * NOT YET A REFUSAL. Refusing `founder_instruct` / `start_machine_mission` /
 * `start_repo_scan` for an unlinked browser session (409
 * machine_not_connected, before the policy gate and the run reserve) was
 * planted one door at a time in swarm batch 2 lane workspace-handler-bundle
 * (2026-10-08), and every door's refusal contradicts an existing assertion:
 * start_machine_mission — the-money-path-walks-from-an-invite-to-a-paid-
 * fourth-run (three free runs on a company that never linked a Mac),
 * a-founder-can-stop-a-mission-without-a-service-role-write,
 * an-archived-machine-is-not-offered-work, a-retired-employee-takes-no-work;
 * founder_instruct — a-retired-employee-takes-no-work; start_repo_scan —
 * scan-now-scans-the-repository-it-names. So today an unlinked company still
 * spends a run per door. Whether it may is a product decision recorded for
 * the founder; a-company-with-no-machine-is-not-told-it-has-one.test.mjs
 * guards the copy only.
 */
function machineLinked(ws: Record<string, unknown> | null | undefined): boolean {
  return buildSupabaseWorkspaceHealth(ws, [], 0).cli_linked === true;
}

/** Open cards one machine credential may hold via `create_approval` — half of
 * Needs You's read (`OS_BRIEF_CAPS.approvals`), so its own cards can never fill
 * it (audit F237). */
const CREATE_APPROVAL_OPEN_CAP = 20;

/**
 * The kinds a worker takes a LEASE on, and therefore the kinds that can go
 * silent while holding one.
 *
 * Listed from `_shared/mission-kinds.ts`'s three constants rather than typed
 * out, and listed rather than derived: that module states the leased set is a
 * SUPERSET of the capped set and must never be computed from it. It exports no
 * value for the set itself (see its closing note on why the two readers spell
 * it out), so this is the third such spelling and it imports the same literals.
 */
const LEASED_MISSION_KINDS = [MACHINE_QUEUE_KIND, FLEET_QUEUE_KIND, SCAN_QUEUE_KIND];

/**
 * What the stall sweep reads: every leased kind, plus `kind IS NULL` — the
 * local run `report` action `start` inserts when their Mac starts work by itself.
 * `.in("kind", …)` alone is never true for NULL, which is how live mission
 * 580f2006 (kind null, last step 2026-09-02 15:09Z) stayed `running` for 27
 * days with no card (measured 2026-09-30, select-only).
 *
 * A local run is NOT judged by `leased_at` — nothing refreshes it after the
 * start. The sweep reads its newest `mission_steps` row and the observer
 * judges that (`isLocalRunMission`, super-agent-observe-edge.ts).
 *
 * Spelled as `eq` clauses, not `kind.in.(…)`: one PostgREST filter the plane
 * and the harness fake parse the same way.
 */
const SWEPT_MISSION_KINDS_FILTER = [
  ...LEASED_MISSION_KINDS.map((k) => `kind.eq.${k}`),
  "kind.is.null",
].join(",");

/**
 * THE WHOLE HANDLER, CALLABLE FROM INSIDE ITSELF. `company_state` composes the
 * company from the bodies `os` and `connection_health` already answer, by
 * calling this function with the caller's own headers — so it re-reads
 * nothing of its own, and every gate those two actions keep (auth, tenant,
 * read scope, §38 refusals) is kept by construction rather than copied.
 * `Deno.serve` below hands every request here unchanged.
 */
async function handleWorkspace(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const read = await readJsonBody(req);
  if (!read.ok) return read.response;
  const body = read.body;
  /* `let`, for one reassignment only: `delete_account` routes a request that
   * deletes a company into the `delete_workspace` block (see the door below).
   * Nothing else writes it. */
  let action = String(body.action || "");

  /* THE PUBLIC DOOR SAYS NOTHING ABOUT WHO BELONGS TO WHICH COMPANY.
   *
   * No bearer is required (gateway --no-verify-jwt + anon apikey): the Login
   * banner asks it before anyone has signed in. Until 2026-10-07 it took
   * `body.email` from ANY caller and answered `canAdmitSignup` for it —
   * `reason: "workspace_member"` for an address in some company,
   * `"signup_invite"` for an invited one, `"invite_required"` for a stranger.
   * Anyone holding the public anon key could ask whether an address belongs
   * to a company on this plane (pinned as an existence oracle in
   * test/two-companies-cannot-reach-each-other-through-any-other-function.test.js).
   *
   * Now the answer is decided by WHO IS ASKING, never by the address in the
   * body:
   *   · an anonymous caller (no bearer, the anon key, a machine token) learns
   *     only whether the plane is invite-only — one reply, identical for a
   *     member, an invited address and a stranger. Admission is decided after
   *     the user has verified their email, which is what `admission:
   *     "after_verification"` says;
   *   · a signed-in caller (a verified Supabase Auth session) learns their OWN
   *     admission, for the address Auth verified — never for an address the user
   *     typed. That is how Login tells an uninvited person, honestly and only
   *     after the user proved the address is theirs, that the user needs an invite.
   * `body.email` is still read, for one thing: a client that sent an address
   * (an older bundle, or Login asking before sign-up) is told plainly that it
   * was not judged (`address_judged: false`), so no client can read the reply
   * as an answer about it. Proven at runtime by
   * test/the-public-door-does-not-say-who-belongs-to-a-company.test.js. */
  if (action === "signup_status") {
    try {
      const sr = serviceClient();
      const inviteOnly = isInviteOnly();
      const askedAddress = normSignupEmail(body.email);
      const header = req.headers.get("authorization") || "";
      const bearer = header.match(/^Bearer\s+(\S+)/i)?.[1];
      let caller = "";
      if (
        bearer &&
        !String(bearer).startsWith("stwin_") &&
        !String(bearer).startsWith("stsa_")
      ) {
        /* The error is kept and branched on, not discarded: here it IS the
         * answer. The Login banner calls this with the anon key as its bearer,
         * which is not a user, so an unverifiable bearer is an anonymous
         * caller and the gate answers the anonymous question — never a
         * guessed email. Written out so a reader (and the C4 count) can see
         * that the failure arm was decided, not dropped. */
        const { data: who, error: whoErr } = await sr.auth.getUser(bearer);
        if (!whoErr) caller = normSignupEmail(who?.user?.email);
      }
      const addressJudged = askedAddress ? { address_judged: false } : {};
      if (!caller) {
        return json({
          ok: true,
          invite_only: inviteOnly,
          admission: inviteOnly ? "after_verification" : "open",
          ...addressJudged,
        });
      }
      const admit = await canAdmitSignup(sr, caller);
      return json({
        ok: true,
        invite_only: inviteOnly,
        admission: "decided",
        admitted: admit.ok,
        reason: admit.reason,
        ...(askedAddress && askedAddress !== caller ? addressJudged : {}),
      });
    } catch (e) {
      return json({ ...internalError(action, e) }, 500);
    }
  }

  /* A MAC ASKS TO BE CONNECTED — no browser, no credential (RFC 8628 shape).
   *
   * `morning connect` has nothing to authenticate with yet; that is the whole
   * reason it is here. What it gets back is a device_code it keeps (only its
   * hash is stored) and a user_code the user approves in the product. Nothing is
   * granted by this door: every write it makes goes through the service-role
   * RPC `device_pairing_start` (20260927120000; per-source cap from
   * 20260929100000; live definition DEVICE_PAIRING_START_MIGRATION), which
   * caps how many live pairings one source can hold open, and the plane under
   * that. The source is the caller's address, stored only as a hash. See
   * `_shared/device-code.ts`.
   *
   * EITHER DEPLOY ORDER (register M4). The Edge and the migrations ship by
   * separate commands. A plane that has only 20260927120000's five-argument
   * function answers the seven-name call PGRST202, so that call is retried
   * with the five names — the global cap alone, exactly as that plane always
   * ran. (The other order is the migration's half: the two newer arguments
   * have defaults.) */
  if (action === "device_code_start") {
    try {
      const sr = serviceClient();
      const device_code = mintExchangeToken();
      const device_code_hash = await hashExchangeToken(device_code);
      const source_hash = await hashExchangeToken(`source:${pairingSource(req.headers)}`);
      const expires_at = new Date(Date.now() + DEVICE_CODE_TTL_MS).toISOString();
      const machine_label = sanitizeMachineLabel(body.machine_label);
      const site = Deno.env.get("SITE_URL");
      /* No site, no pairing: the approval link would send their user code to
       * an office this plane does not own (`_shared/site-origin.ts`).
       * Refused by name before anything is written. */
      if (verificationUri(site) === null) {
        const refused = siteUrlRefusal("Nothing was paired.");
        return json(refused.body, refused.status);
      }
      /* A collision on the unique user code is retried with a fresh code; the
       * space is 20^8, so a second collision in a row is not expected. */
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const user_code = mintUserCode();
        const firstFive = {
          p_device_code_hash: device_code_hash,
          p_user_code: user_code,
          p_machine_label: machine_label,
          p_expires_at: expires_at,
          p_max_pending: DEVICE_CODE_MAX_PENDING,
        };
        let { data: started, error: startErr } = await sr.rpc("device_pairing_start", {
          ...firstFive,
          p_source_hash: source_hash,
          p_max_pending_per_source: DEVICE_CODE_MAX_PENDING_PER_SOURCE,
        });
        if (isMissingRpcSignature(startErr)) {
          /* A plane without 20260929100000: no per-source cap to ask for. The
           * miss is logged so an operator can see which plane is behind. */
          logInternalError(`${action}.five_argument_fallback`, startErr);
          ({ data: started, error: startErr } = await sr.rpc("device_pairing_start", firstFive));
        }
        if (startErr) {
          return json({
            ...internalError(action, startErr, "device pairing could not start"),
            reason: "device_code_start_failed",
            do: `Nothing was paired. If this plane is new, apply the migrations through ${DEVICE_PAIRING_START_MIGRATION}, where device_pairing_start is defined.`,
          }, 500);
        }
        if (started?.ok === true) {
          /* WHO IS ASKING, COARSELY (SEC-12): a country and a client family,
           * for the approver to read beside the label. Best effort by design —
           * a plane without 20261115120000 has no columns for it, and a
           * description that could not be written is a page that says "not
           * recorded", never a Mac that cannot pair. */
          if (started?.id) {
            try {
              const described = await sr.from("device_pairings").update({
                requester_country: requesterCountry(req.headers),
                requester_agent: requesterAgentFamily(req.headers.get("user-agent")),
              }).eq("id", String(started.id));
              if (described?.error) logInternalError(`${action}.requester_not_recorded`, described.error);
            } catch (e) {
              logInternalError(`${action}.requester_not_recorded`, e);
            }
          }
          return json({
            ok: true,
            device_code,
            user_code: formatUserCode(user_code),
            /* No verification_uri_complete (SEC-12): a link with their code
             * prefilled is a one-click phish. The Mac shows the code; the user
             * types it into the page this URI opens. */
            verification_uri: verificationUri(site),
            expires_in: Math.floor(DEVICE_CODE_TTL_MS / 1000),
            interval: DEVICE_CODE_POLL_INTERVAL_S,
            machine_label,
          });
        }
        if (started?.reason === "source_busy") {
          return json({
            error: "this address already has too many machines waiting to be approved — approve or let them expire, then try again",
            reason: "device_code_source_busy",
          }, 429);
        }
        if (started?.reason === "busy") {
          return json({
            error: "too many machines are waiting to be approved right now — try again in a few minutes",
            reason: "device_code_busy",
          }, 503);
        }
      }
      return json({ error: "could not issue a unique code — try again", reason: "device_code_collision" }, 503);
    } catch (e) {
      return json({ ...internalError(action, e) }, 500);
    }
  }

  /* THE MAC ASKS WHETHER THE USER APPROVED. The device_code is the only credential,
   * compared by its hash inside `device_pairing_poll`, which locks the row,
   * counts the attempt, and enforces the interval and the attempt cap. The
   * poll does NOT consume an approved pairing (20260929123000, audit F88): it
   * answers `approved` until the credential exists, so a redeem that failed
   * once is retried by the next poll instead of answering "already used".
   * Single use is held where the credential is written — `redeem_device_pair`
   * marks the pairing `consumed` in the same transaction as the token hash,
   * and of two polls told `approved` exactly one mints (the other gets a row
   * of nulls, answered 409).
   *
   * That poll is then handed to the EXISTING redeem below, unchanged: the
   * approval armed the workspace's device-pair challenge with this
   * device_code's hash as its secret, so `complete_device_pair` verifies it,
   * mints through `redeem_device_pair`, and returns the token once. This door
   * mints nothing itself — there is one minting path on this plane. */
  if (action === "device_code_poll") {
    try {
      const sr = serviceClient();
      const device_code = String(body.device_code || "").trim();
      if (!device_code) {
        return json({ error: "device_code is required", reason: "device_code_required" }, 400);
      }
      const { data: polled, error: pollErr } = await sr.rpc("device_pairing_poll", {
        p_device_code_hash: await hashExchangeToken(device_code),
        p_min_interval_seconds: DEVICE_CODE_POLL_INTERVAL_S - 1,
        p_max_attempts: DEVICE_CODE_MAX_POLLS,
      });
      if (pollErr) {
        return json({ ...internalError(action, pollErr, "device pairing could not be read"), reason: "device_code_poll_failed" }, 500);
      }
      const state = String(polled?.state || "unknown");
      if (state === "pending") {
        return json({ error: "authorization_pending", reason: "authorization_pending", interval: DEVICE_CODE_POLL_INTERVAL_S }, 400);
      }
      if (state === "slow_down") {
        return json({ error: "slow_down", reason: "slow_down", interval: DEVICE_CODE_POLL_INTERVAL_S + 5 }, 400);
      }
      if (state === "denied") {
        return json({ error: "access_denied", reason: "access_denied" }, 403);
      }
      if (state === "expired") {
        return json({ error: "expired_token", reason: "expired_token" }, 410);
      }
      if (state === "consumed") {
        return json({ error: "this pairing was already used", reason: "device_code_used" }, 410);
      }
      if (state !== "approved" || !polled?.workspace_id || !polled?.pair_id) {
        return json({ error: "unknown device code", reason: "device_code_unknown" }, 404);
      }
      body.workspace_id = String(polled.workspace_id);
      body.pair_id = String(polled.pair_id);
      body.exchange_token = device_code;
      action = "complete_device_pair";
    } catch (e) {
      return json({ ...internalError(action, e) }, 500);
    }
  }

  /* Device companion redeem — no browser session. Capability = exchange_token. */
  if (action === "complete_device_pair") {
    try {
      const sr = serviceClient();
      const workspace_id = String(body.workspace_id || "").trim();
      const pair_id = String(body.pair_id || "").trim();
      const exchange_token = String(body.exchange_token || "").trim();
      if (!workspace_id || !pair_id || !exchange_token) {
        return json({ error: "workspace_id, pair_id, and exchange_token are required" }, 400);
      }
      const wsRead = await readRow(sr.from("workspaces").select("*").eq("id", workspace_id).maybeSingle());
      /* "pair not found" about a pair that exists sends the founder back to
       * the CLI to start over, and the second attempt hits the same unreadable
       * table. A read that failed gets its own sentence. */
      if (wsRead.error) {
        /* No `detail`: this door answers before any sign-in, and the
         * database's sentence is not an anonymous caller's to read (F90). */
        logInternalError(action, wsRead.error);
        return json(readRefusal({
          reason: "workspace_read_failed",
          fault: null,
          sentence: "This pairing could not be checked — the company could not be read. Nothing was paired.",
        }), 500);
      }
      const ws = wsRead.row;
      if (!ws || String(ws.device_pair_id || "") !== pair_id) {
        return json({ error: "pair not found" }, 404);
      }
      if (!devicePairIsActive(ws)) {
        return json({ error: "pair expired or already used" }, 410);
      }
      const digest = await hashExchangeToken(exchange_token);
      if (!timingSafeEqualHex(digest, String(ws.device_pair_secret_hash || ""))) {
        return json({ error: "pair not found" }, 404);
      }

      const token = mintCliToken();
      const tokenHash = await hashCliToken(token);
      const { data: won, error: redeemErr } = await sr.rpc("redeem_device_pair", {
        p_workspace_id: ws.id,
        p_pair_id: pair_id,
        p_secret_hash: digest,
        p_token_hash: tokenHash,
        p_token_prefix: `${token.slice(0, 12)}…`,
      });
      if (redeemErr) {
        return json({ ...internalError(action, redeemErr, "pair redeem failed") }, 500);
      }
      if (!won?.id || String(won.cli_token_hash || "") !== tokenHash) {
        return json({ error: "pair already redeemed" }, 409);
      }
      return json({
        ok: true,
        token,
        workspace_id: ws.id,
        hint: "Store via morning companion / morning link — shown once",
      });
    } catch (e) {
      return json({ ...internalError(action, e) }, 500);
    }
  }

  const auth = await resolveAuth(req);
  /* Signed in, but their company could not be looked up (C4): a degraded
   * plane, not "who are you". Its own status and reason, so the SPA shows the
   * outage instead of an empty company or a sign-in wall. */
  if (auth.mode === "none" && auth.status) return json({ error: auth.error, reason: auth.reason }, auth.status);
  if (auth.mode === "none") return json({ error: auth.error || "Unauthorized" }, 401);
  /* FAIL CLOSED ON THE NAME (SEC-24). Every action this dispatcher serves is
   * declared with one gate in `WORKSPACE_ACTION_GATES` (_shared/iam.ts); one
   * that is not is refused here, before any handler, any write, or the
   * first-sign-in company creation below — the same `unknown action` answer
   * the end of this function gives. Placed after the credential is read so an
   * anonymous caller still learns nothing about which names exist (401 for
   * every name, as before). The pre-auth doors above are declared `pre_auth`. */
  if (declaredGate(action) === null) return json({ error: `unknown action: ${action}` }, 400);
  let { sr, workspace, email } = auth;

  /* THE USER AGREES TO THE TERMS — legal audit 2026-11-13, L-03.
   *
   * Dispatched HERE, beside `delete_account` and for its reason: after
   * `resolveAuth`, before the block below that mints a company for a session
   * that has none. A first sign-up agrees before any company exists, and an
   * address not yet admitted must still be able to say the user agreed without a
   * company being created for it on the way — or being refused one.
   *
   * Every decision is `runTermsAction`'s (_shared/terms-acceptance.ts): only a
   * browser session (403 person_required), `op` "status" or "record", and the
   * versions and hashes from the one constant there — never from this body.
   * The record is the PERSON's (`auth.userId`); no company is written on it. */
  if (action === "terms_acceptance") {
    try {
      /* At the door as well as inside `runTermsAction`, where a test executes
       * it: a machine credential does not agree to a contract for a person. */
      if (auth.mode !== "user_jwt") {
        return json({
          ok: false,
          error: "Only the person signed in can agree to the Terms, from their own browser session.",
          reason: "person_required",
        }, 403);
      }
      const out = await runTermsAction({
        auth,
        body,
        userAgent: req.headers.get("user-agent"),
        sr,
      });
      return json(out.body, out.status);
    } catch (e) {
      return json({ ...internalError(action, e) }, 500);
    }
  }

  /* A PERSON DELETES THEIR ACCOUNT, NOT ONLY A COMPANY.
   *
   * Dispatched HERE — after `resolveAuth`, before the block below that mints a
   * company for a session that has none. An account whose company is already
   * gone must still reach this door, and must not have an empty company
   * created for it on the way, nor meet the invite-only refusal a session with
   * no company gets.
   *
   * EVERY DECISION IS `openAccountDeletion`'s (_shared/deletion.ts), in the
   * order `delete_workspace` keeps its own: not a browser session (403
   * browser_owner_required — a machine credential deleting a person is the
   * worker acting as the Governor, §19), the owner gate
   * (`requireOwnerMutation`, 403 owner_only), their address typed back as
   * `confirm_account`, and while the user owns a company, its name typed back as
   * `confirm`. This door does one of two things with its answer: returns it,
   * or routes.
   *
   * ONE COMPANY PER CALL, BY THE SAME BLOCK. When the user owns one, `action`
   * becomes `delete_workspace` and the request falls through to that block —
   * its name check, its running-mission refusal, its counted cascade and its
   * workspace_deletions row — rather than to a second copy of it. The block's
   * one exit is `answerDeleteWorkspace`, which hands its answer to
   * `finishAccountDeletion`; that deletes the auth user only when the user owns
   * nothing more. A refusal inside the block is returned as the block returns
   * it; the account is untouched by every one of them.
   * `logged` records the action as the request sent it (`delete_account`).
   */
  let accountDeletion: AccountDeletion | null = null;
  if (action === "delete_account") {
    try {
      /* The two gates, at the door as well — where this plane's gate suite
       * reads for them before any write — and again inside
       * `openAccountDeletion`, where a test can execute them. */
      if (auth.mode !== "user_jwt") {
        return json({
          error: "a machine credential cannot delete a person's sign-in account",
          reason: "browser_owner_required",
          do: "Only the person signed in can delete their own account, from their own browser session",
        }, 403);
      }
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const opened = await openAccountDeletion(sr, {
        auth, workspace, body, deleteAuthUser: (id: string) => sr.auth.admin.deleteUser(id),
      });
      if ("respond" in opened) return json(opened.respond.body, opened.respond.status);
      accountDeletion = opened.route;
      action = "delete_workspace";
    } catch (e) {
      return json({ ...internalError(action, e) }, 500);
    }
  }

  // Browser JWT founders get a workspace on first call (no pasted CLI token).
  // Invite-only: refuse auto-create when email is not admitted.
  if (auth.mode === "user_jwt" && (!workspace?.id || workspace._pending_ensure)) {
    /* A lookup that failed here is not "the user has no company": answering it by
     * minting one below would give them a second company. Refuse by name. */
    let existing;
    try {
      existing = await workspaceForEmail(sr, email);
    } catch (e) {
      if (!(e instanceof WorkspaceLookupFailed)) throw e;
      return json(readRefusal({
        reason: "workspace_read_failed",
        fault: e.fault,
        sentence: "Your company could not be looked up just now — nothing is missing; try again in a moment.",
      }), 503);
    }
    if (existing) {
      workspace = existing;
    } else {
      /* An unreadable gate is neither "admitted" nor "invite required". */
      let admit;
      try {
        admit = await canAdmitSignup(sr, email);
      } catch (e) {
        if (!(e instanceof SignupGateReadFailed)) throw e;
        return json(readRefusal({
          reason: "signup_gate_read_failed",
          fault: e.fault,
          sentence: "Whether you may open a company could not be checked just now — try again in a moment.",
        }), 503);
      }
      if (!admit.ok) {
        return json(inviteRequiredBlocked(admit.reason), 403);
      }
      /* A CUSTOMER STARTS ON THE PLAN THE PRODUCT SELLS.
       *
       * Every workspace was born `founder`, which is the internal unlimited
       * plan — so a new customer silently received unlimited employees and
       * unlimited runs for nothing, and two things followed:
       *
       *   · the free cap below (`plan === "free"`, one employee) was DEAD code
       *     that could never fire for anyone;
       *   · `mayRenderCheckoutCta` (src/pages/Settings.jsx:78) requires
       *     `plan === "free"`, so the Subscribe button could never render. The
       *     checkout path could be perfect and nobody could ever reach it.
       *
       * NOW.md §2 states the plan: free is the office, one employee and three
       * STARTED runs; the company plan is unlimited employees, with their model
       * tokens still on their own subscription.
       *
       * DIRECTION CHANGED 2026-08-29, AND THIS CODE HAS NOT. NOW.md §2 now
       * prices the company plan as the recommended employees plus $10/mo for
       * each one beyond them — not "unlimited employees". Nothing here
       * implements that: there is one STRIPE_PRICE_ID, no quantity and no
       * meter, so `pro` is still unlimited in fact. The string this file
       * returns to a customer therefore stays truthful about TODAY and is
       * deliberately not updated to advertise a price we do not charge (§38).
       * When per-employee billing lands, this comment, that string and
       * `planSummary` in src/pages/Settings.jsx move together.
       *
       * Signup admins keep `founder` — that is the founder's own account, and
       * an internal plan is not a thing to sell to themselves. Existing workspaces
       * are untouched: this is the INSERT for a workspace that did not exist a
       * moment ago, so nobody is downgraded by this change. */
      const internal = isSignupAdmin(email);
      const { data: created, error: createErr } = await sr.from("workspaces").insert({
        name: "Company",
        owner_email: email,
        member_emails: [email],
        signup_email: email,
        plan: internal ? "founder" : "free",
        runs_used: 0,
        runs_limit: internal ? null : FREE_PLAN_STARTED_RUNS,
      }).select("*").maybeSingle();
      /* ONE FIRST SIGN-IN OPENS ONE COMPANY (F89). The lookup above and the
       * insert are two round trips, so them first requests arriving together
       * each found nothing and each inserted — four companies for one person.
       * `signup_email` is UNIQUE (20260929120000): the insert that loses the
       * race fails 23505, and the company the winner opened is theirs. */
      if (String(createErr?.code || "") === "23505") {
        let opened;
        try {
          opened = await workspaceForEmail(sr, email);
        } catch (e) {
          if (!(e instanceof WorkspaceLookupFailed)) throw e;
          return json(readRefusal({
            reason: "workspace_read_failed",
            fault: e.fault,
            sentence: "Your company could not be looked up just now — nothing is missing; try again in a moment.",
          }), 503);
        }
        if (!opened) {
          return json({ ...internalError(action, createErr, "could not create workspace") }, 500);
        }
        workspace = opened;
      } else {
        if (createErr || !created) {
          return json({ ...internalError(action, createErr, "could not create workspace") }, 500);
        }
        workspace = created;
        await markSignupInviteConsumed(sr, email).catch(() => null);
      }
    }
  }

  const workspaceId = String(workspace.id || "");
  if (!workspaceId) {
    return json({ error: "workspace not found — call ensure after sign-in" }, 404);
  }

  // Body workspace_id must match token workspace (no cross-tenant)
  if (body.workspace_id && String(body.workspace_id) !== workspaceId) {
    return json({ error: "workspace_id does not match token" }, 403);
  }

  /* A READ ASKS FOR ITS SCOPE. `workspace:read` / `mission:read` were minted
   * onto every service token and asked for by nothing, so an `stsa_` token
   * with no scopes read the whole company. One gate, before any action, over
   * the map in iam.ts (MACHINE_READ_SCOPES); a browser session passes it. */
  const readScope = requireReadScope(auth, action);
  if (!readScope.ok) return json({ error: readScope.error, reason: readScope.reason }, readScope.status);

  const members = Array.isArray(workspace.member_emails)
    ? (workspace.member_emails as string[]).map(String)
    : [];

  /**
   * `publicWorkspaceRow` is the shared sanitizer and stays the shape it is —
   * every other caller wants the minimum. Two facts the Settings page needs are
   * added HERE, on the caller's own row only, because without them two doors
   * report nothing:
   *
   *   · `member_emails` — Settings → Team renders `ws.member_emails`, so on
   *     this plane the Members list was permanently empty and a successful
   *     `invite` produced "Added." above a list that never showed the person.
   *     A write nobody can see is the same failure as a write that did not
   *     happen.
   *   · `cli_linked` / `cli_token_prefix` — the Revoke door renders off these.
   *     Never `cli_token_hash`: the digest never leaves the server.
   *
   * `sanitize` is applied to the caller's OWN workspaces only — the JWT branch
   * queries `owner_email = email`, and the machine branch has exactly one row,
   * its own. Nothing here widens what a principal may read.
   */
  const withOwnFacts = (row: Record<string, unknown>) => ({
    ...publicWorkspaceRow(row),
    member_emails: Array.isArray(row.member_emails)
      ? (row.member_emails as unknown[]).map(String)
      : [],
    cli_linked: Boolean(row.cli_token_hash),
    cli_token_prefix: row.cli_token_prefix || null,
  });

  try {
    if (action === "get" || action === "list" || action === "ensure") {
      if (auth.mode === "user_jwt") {
        /* THE SAME RULE THE SESSION WAS RESOLVED WITH.
         *
         * This asked `.eq("owner_email", email)` and only that. `get` and
         * `ensure` survived it because they fall back to the workspace
         * `resolveAuth` already resolved; `list` has no fallback and returned
         * `workspaces: []` for an invited member — and `list` is what every boot
         * path in the SPA keys off, none of which calls `ensure`. The user signed in,
         * was sent to /onboarding, and the create-a-company form told them "Your
         * company already exists: open Company OS", which sent them back. Nobody
         * the founder invited could reach the product. */
        /* A failed lookup THROWS (`WorkspaceLookupFailed`) rather than
         * answering `[]` — `workspaces: []` is what sends every SPA boot path
         * to /onboarding, an empty company shown exactly while the plane is
         * degraded. */
        let rows;
        try {
          rows = await workspacesForEmail(sr, email);
        } catch (e) {
          if (!(e instanceof WorkspaceLookupFailed)) throw e;
          return json(readRefusal({
            reason: "workspace_read_failed",
            fault: e.fault,
            sentence: "Your companies could not be listed just now — nothing is missing; try again in a moment.",
          }), 503);
        }
        const list = rows.map(withOwnFacts);
        if (action === "list") return json({ ok: true, workspaces: list });
        const one = list[0] || withOwnFacts(workspace);
        return json({ ok: true, workspace: one });
      }
      const pub = withOwnFacts(workspace);
      if (action === "list") return json({ ok: true, workspaces: [pub] });
      return json({ ok: true, workspace: pub });
    }

    if (action === "create_device_pair") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const pair_id = mintPairId();
      const exchange_token = mintExchangeToken();
      const secret_hash = await hashExchangeToken(exchange_token);
      const expires_at = new Date(Date.now() + DEVICE_PAIR_TTL_MS).toISOString();
      const { data: wrote, error: pairErr } = await sr.rpc("begin_device_pair", {
        p_workspace_id: workspaceId,
        p_pair_id: pair_id,
        p_secret_hash: secret_hash,
        p_expires_at: expires_at,
        p_replace: body.replace === true,
      });
      if (pairErr) {
        return json({
          ...internalError(action, pairErr, "device pair columns missing — apply the device_pair migration"),
        }, 500);
      }
      if (wrote !== true) {
        /* The 409 stands on the RPC's own answer; this re-read only names the
         * pending pair. Unreadable, the nulls below carry the reason with them
         * rather than reading as "no pair". */
        const { data: livePair, error: livePairErr } = await sr
          .from("workspaces")
          .select("device_pair_id, device_pair_expires_at")
          .eq("id", workspaceId)
          .maybeSingle();
        /* The database's sentence goes to the log, never the body (F90). */
        if (livePairErr) logInternalError(action, livePairErr);
        return json({
          error: "a device pair is already pending",
          pair_id: livePair?.device_pair_id || null,
          expires_at: livePair?.device_pair_expires_at || null,
          ...(livePairErr
            ? { pair_read_error: "the pending pair could not be read — the details were written to the function log" }
            : {}),
          replace: false,
          do: "Wait for this machine to finish pairing, or retry with replace: true",
        }, 409);
      }
      const api_base = supabaseFunctionsApiBase(Deno.env.get("SUPABASE_URL"));
      return json({
        ok: true,
        pair_id,
        exchange_token,
        workspace_id: workspaceId,
        expires_at,
        companion_port: COMPANION_DEFAULT_PORT,
        api_base,
        companion_cmd: "morning companion",
        hint: "Keep morning companion running, then Connect this machine in the browser — no token paste.",
      });
    }

    /* THE USER APPROVES A MAC BY THE CODE ON ITS SCREEN.
     *
     * The other half of `device_code_start` / `device_code_poll`. Three
     * actions, one gate, in the order `revoke_cli_token` uses:
     *
     *   · a browser session only. A machine credential approving a Mac would
     *     be a worker handing out the company's credential (§19) — refused by
     *     principal before the owner gate, with the way out named.
     *   · the owner only (`requireOwnerMutation`; all three names are in
     *     OWNER_ONLY_WORKSPACE_ACTIONS). An invited teammate cannot connect a
     *     machine to the company.
     *   · wrong codes are counted per signed-in approver
     *     (`device_pairing_note_miss`), and past DEVICE_CODE_MAX_MISSES in a
     *     window every lookup and decision refuses — a right guess would put a
     *     stranger's Mac to work for THEIR company, so guessing is capped here.
     *
     * `device_code_lookup` reads; approve/deny decide through
     * `device_pairing_decide`, which on approval arms this workspace's existing
     * device-pair challenge with the pairing's device_code hash. Nothing here
     * mints: the token is minted by `complete_device_pair`, reached from the
     * Mac's next poll. The grant sentences come from `DEVICE_CODE_GRANT`, so
     * what the page says approving grants is served by the plane that grants
     * it. */
    if (
      action === "device_code_lookup"
      || action === "device_code_approve"
      || action === "device_code_deny"
    ) {
      if (auth.mode !== "user_jwt") {
        return json({
          error: "a machine credential cannot approve or deny a machine",
          reason: "browser_owner_required",
          do: "Sign in as the workspace owner and approve from the page the machine printed",
        }, 403);
      }
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const actor = String(email || "").trim().toLowerCase();
      /* THE ATTEMPT IS COUNTED BEFORE THE CODE IS TRIED (F86). Reading the
       * counter, trying the code and counting the miss were three round trips,
       * so sixty concurrent approvals all read "0 misses" and fifty-nine wrong
       * codes were tried against a cap of ten. The increment is one statement
       * and returns this request's own count, so past the cap nothing is
       * tried. Only a code that matched no Mac keeps it: every other outcome
       * — found, decided, or a server failure — hands it back (`refund`).
       * `p_increment` is always true: since 20260930151000 (TECH-DEBT M9) the
       * function has no read-only path and refuses any other value; the name
       * is still sent so an Edge and a plane from either side of that file
       * resolve the same function. */
      const reserved = await sr.rpc("device_pairing_note_miss", {
        p_actor: actor,
        p_window_seconds: DEVICE_CODE_MISS_WINDOW_S,
        p_increment: true,
      });
      if (reserved.error) {
        return json({
          ...internalError(action, reserved.error, "the wrong-code counter could not be read"),
          reason: "device_code_misses_unreadable",
          do: "Nothing was approved. If this plane is new, apply migrations 20260927120000 and 20260929130000.",
        }, 500);
      }
      if (Number(reserved.data || 0) > DEVICE_CODE_MAX_MISSES) {
        return json({
          error: "Too many codes that matched no waiting machine. Wait 15 minutes, then read the code off the machine's screen again.",
          reason: "device_code_locked",
        }, 429);
      }
      /* A lost refund costs their one attempt, never the cap — so it is logged,
       * not refused on. */
      const refund = async () => {
        const refunded = await sr.rpc("device_pairing_refund_miss", {
          p_actor: actor,
          p_window_seconds: DEVICE_CODE_MISS_WINDOW_S,
        });
        if (refunded.error) logInternalError(action, refunded.error);
      };
      const miss = async () => {
        return json({
          error: "No machine is waiting with that code. Check the code on the machine's screen — codes expire 10 minutes after `morning connect` prints them.",
          reason: "device_code_not_found",
        }, 404);
      };
      /* A code the user already decided is not a wrong guess (F175): the user pressed
       * again after an answer the user never saw, or in another tab. Told what
       * happened and when, and never charged for it. */
      const alreadyDecided = async (
        decision: "approved" | "denied",
        row: { machine_label?: unknown; decided_at?: unknown; collected?: unknown },
      ) => {
        await refund();
        return json({
          error: decision === "approved"
            ? "This machine was already approved"
              + (row.decided_at ? ` at ${String(row.decided_at)}` : "")
              + ". Nothing more is needed here — to cut it off, use Settings → Connections."
            : "You already denied this machine"
              + (row.decided_at ? ` at ${String(row.decided_at)}` : "")
              + ". It was given nothing, and this code cannot be used again.",
          reason: "device_code_already_decided",
          decision,
          machine_label: String(row.machine_label || ""),
          decided_at: row.decided_at || null,
          ...(decision === "approved" ? { collected: row.collected === true } : {}),
        }, 409);
      };
      const user_code = normalizeUserCode(body.user_code);
      if (!user_code) return await miss();

      if (action === "device_code_lookup") {
        /* `*`, not a column list: a plane without 20261115120000 has no
         * requester columns, and naming them would turn every lookup there
         * into a refusal. Only the fields below leave this handler. */
        const pendingRead = await readRow(
          sr.from("device_pairings")
            .select("*")
            .eq("user_code", user_code)
            .eq("status", "pending")
            .maybeSingle(),
        );
        if (pendingRead.error) {
          await refund();
          return json(readRefusal({
            reason: "device_code_read_failed",
            fault: pendingRead.error,
            sentence: "The waiting machine could not be read. Nothing was approved.",
          }), 500);
        }
        const row = pendingRead.row;
        if (!row || Date.parse(String(row.expires_at || "")) <= Date.now()) {
          const decidedRead = await readRow(
            sr.from("device_pairings")
              .select("machine_label, status, approved_workspace_id, decided_by, decided_at")
              .eq("user_code", user_code)
              .maybeSingle(),
          );
          if (decidedRead.error) {
            await refund();
            return json(readRefusal({
              reason: "device_code_read_failed",
              fault: decidedRead.error,
              sentence: "The waiting machine could not be read. Nothing was approved.",
            }), 500);
          }
          const decided = decidedForHer(decidedRead.row, workspaceId, actor);
          if (decided) {
            return await alreadyDecided(decided, {
              ...decidedRead.row,
              collected: String(decidedRead.row?.status || "") === "consumed",
            });
          }
          return await miss();
        }
        await refund();
        return json({
          ok: true,
          user_code: formatUserCode(user_code),
          machine_label: String(row.machine_label || ""),
          requested_at: row.created_at || null,
          expires_at: row.expires_at || null,
          /* What the request reported about itself (SEC-12). Null is "not
           * recorded", never "nowhere". */
          requester: {
            country: typeof row.requester_country === "string" ? row.requester_country : null,
            agent: typeof row.requester_agent === "string" ? row.requester_agent : null,
            requested_at: row.created_at || null,
          },
          workspace_id: workspaceId,
          company: String(workspace.name || ""),
          grants: DEVICE_CODE_GRANT,
        });
      }

      const decision = action === "device_code_approve" ? "approve" : "deny";
      const { data: decided, error: decideErr } = await sr.rpc("device_pairing_decide", {
        p_user_code: user_code,
        p_workspace_id: workspaceId,
        p_decision: decision,
        p_actor: actor,
        p_pair_id: mintPairId(),
      });
      if (decideErr) {
        await refund();
        return json({
          ...internalError(action, decideErr, "the decision could not be recorded"),
          reason: "device_code_decide_failed",
          do: "Nothing was approved. Try again from the same page.",
        }, 500);
      }
      const state = String(decided?.state || "");
      if (state === "not_found") return await miss();
      if (state === "already_approved") return await alreadyDecided("approved", decided || {});
      if (state === "already_denied") return await alreadyDecided("denied", decided || {});
      await refund();
      if (state === "workspace_not_found") {
        return json({ error: "this company no longer exists", reason: "workspace_gone" }, 404);
      }
      if (state === "denied") {
        return json({
          ok: true,
          decision: "denied",
          machine_label: String(decided?.machine_label || ""),
          note: "Denied. That machine was given nothing, and this code cannot be used again.",
        });
      }
      if (state !== "approved") {
        return json({ error: `unexpected pairing state "${state}"`, reason: "device_code_decide_failed" }, 500);
      }
      /* TELL THEIR DEVICES (SEC-12). Approving hands a machine the company's
       * credential; if the session that pressed Approve was not theirs, the
       * phone the user registered is where the user finds out. The existing fan-out,
       * informational urgency, best effort: it never throws and never undoes
       * the approval, and its outcome is reported, not hidden. */
      let notified: Record<string, unknown> | null = null;
      try {
        const fan = await pushToWorkspace(sr, workspaceId, notificationForMachineApproval({
          workspace_id: workspaceId,
          machine_label: String(decided?.machine_label || ""),
        }), { urgency: PUSH_URGENCY.informational });
        notified = { sent: fan.sent, reason: fan.reason };
      } catch (e) {
        /* pushToWorkspace never throws by contract; if it ever does, the
         * approval stands and `notified` is null — "not known", not "none". */
        logInternalError(`${action}.notify`, e);
        notified = null;
      }
      return json({
        ok: true,
        decision: "approved",
        notified,
        machine_label: String(decided?.machine_label || ""),
        workspace_id: workspaceId,
        expires_at: decided?.expires_at || null,
        note: "Approved. The machine receives its credential on its next check, if `morning connect` is still "
          + "running there. Until then nothing has been handed over.",
      });
    }

    /* THERE IS ONE DOOR THAT MINTS A CLI TOKEN, AND IT IS NOT THIS FILE'S UI.
     *
     * `src/` sends `create_cli_token` from three places (Settings, Runtime,
     * OnboardingSetup) and this plane has never served it. The tempting fix is
     * to write the handler. It is the wrong fix, and the reason is a security
     * decision rather than a convenience one:
     *
     *   · A CLI token IS the workspace. `resolveAuth` trades `stwin_…` for the
     *     whole workspace row with `cli_token` mode, which `requireOwner` waves
     *     through on every owner-only action. Minting one is handing out the
     *     company.
     *   · `complete_device_pair` (above) already mints exactly one, and hands
     *     the raw string to the LOCAL companion process over the pair exchange
     *     — never through the browser, never into a page the founder could
     *     screenshot, paste, or leave open. `_shared/device-pair.ts` says so in
     *     its first line: "no raw CLI token in the UI". A `create_cli_token`
     *     handler would return the raw credential in an HTTP response to a
     *     browser: a SECOND minting door, with weaker handling, for a path the
     *     first door already covers.
     *   · `workspaces.cli_token_hash` is ONE column. A second mint is not an
     *     additional credential, it silently invalidates the paired Mac. A door
     *     whose real effect is "log out the machine that is running your work"
     *     should not be labelled "Create CLI token".
     *   · The client already knows this. `src/lib/company-mac-state.js`
     *     `canMintCliToken()` returns false for `platform === "supabase"`
     *     precisely so the button does not render here. This handler's absence
     *     is that decision, kept.
     *
     * So: no `create_cli_token` on this plane. `create_device_pair` +
     * `complete_device_pair` is the minting path, and the UI must use it.
     *
     * REVOKE is the opposite class and does belong here. Until now the plane
     * could mint a machine credential and had no door to cut one: a lost or
     * retired Mac kept a live token forever, and Settings' Revoke button sent
     * an action nothing answered. Revoking removes authority rather than
     * granting it, so it is strictly a reduction — and it is the second half
     * the pairing door has been missing.
     *
     * Browser-owner only. `requireOwner` waves `cli_token` mode through on
     * every owner-only action, which would let a WORKER cut the workspace's own
     * credential — the worker acting as the Governor (§19). It is refused here
     * by principal, with the way out named.
     *
     * The pending device pair is cleared in the same write. A pair challenge
     * that survived a revoke would let whoever holds the exchange token mint a
     * fresh token seconds later, and a revoke that can be undone by a
     * credential issued before it is not a revoke.
     */
    if (action === "revoke_cli_token") {
      if (auth.mode !== "user_jwt") {
        return json({
          error: "a machine credential cannot revoke itself",
          reason: "browser_owner_required",
          do: "Sign in as the workspace owner and revoke from Settings → Connections",
        }, 403);
      }
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const { data: liveWs, error: revokeLoadErr } = await sr
        .from("workspaces")
        .select("id, cli_token_hash, cli_token_prefix, device_pair_status")
        .eq("id", workspaceId)
        .maybeSingle();
      if (revokeLoadErr) return json({ ...internalError(action, revokeLoadErr) }, 500);
      if (!liveWs) return json({ error: "workspace not found" }, 404);
      const wasLinked = Boolean(liveWs.cli_token_hash);
      const hadPair = String(liveWs.device_pair_status || "") === "pending";
      const { data: cleared, error: revokeErr } = await sr
        .from("workspaces")
        .update({
          cli_token_hash: null,
          cli_token_prefix: null,
          device_pair_id: null,
          device_pair_secret_hash: null,
          device_pair_expires_at: null,
          device_pair_status: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", workspaceId)
        .select("id, cli_token_hash")
        .maybeSingle();
      if (revokeErr || !cleared) {
        return json({ ...internalError(action, revokeErr, "revoke wrote no row") }, revokeErr ? 500 : 409);
      }
      /* Counted from the row that came back, not asserted. `cli_linked` is
       * read off the write's own result so this cannot report a revoke the
       * database did not perform. */
      return json({
        ok: true,
        workspace_id: cleared.id,
        cli_linked: Boolean(cleared.cli_token_hash),
        was_linked: wasLinked,
        pending_pair_cleared: hadPair,
        note: wasLinked
          ? "Revoked. This machine stops authenticating on its next call; work already leased keeps running until it ends."
          : "Nothing was linked — the workspace already had no machine credential.",
        next: "Connect this machine again from Setup when you want work to run here.",
      });
    }

    /* THE HOSTED WORKER'S CREDENTIAL — MINT AND REVOKE (Company OS stage 2).
     *
     * A worker on a host that is not their Mac needs a credential of its own:
     * copying the Mac's `stwin_` token onto a server would make one leak cut
     * both, and `revoke_cli_token` would unlink their Mac to stop the server.
     * So the owner mints an `stsa_` service token with `purpose =
     * 'hosted_worker'` — exactly the Mac's scopes (HOSTED_WORKER_SCOPES is
     * CLI_TOKEN_SCOPES), an expiry (default 90 days, at most 365), and at most
     * HOSTED_TOKENS_PER_COMPANY unexpired at once. `report` reads the purpose
     * off the row (`auth.tokenPurpose`) and names the machine hosted; nothing
     * a worker sends can.
     *
     * Browser owner only, refused by principal first exactly as
     * revoke_cli_token is: a machine credential that could mint would mint its
     * own successor, and one that could revoke would cut a sibling's. Then the
     * list gate (both names are in OWNER_ONLY_WORKSPACE_ACTIONS), then the LIVE
     * row, as worker_pulse reads it: the session's snapshot is not trusted alone.
     *
     * Revoke expires the row (see below) rather than deleting it.
     *
     * The raw token is in the reply ONCE and nowhere else: the row keeps a
     * digest and a twelve-character prefix, and no line below logs either the
     * token or the reply. A failed read or write is a 5xx refusal — never
     * `ok`, and never a token whose row may not exist. */
    if (action === "mint_hosted_worker_token" || action === "revoke_hosted_worker_token") {
      if (auth.mode !== "user_jwt") {
        return json({
          error: "a machine credential cannot mint or revoke a hosted worker's token",
          reason: "browser_owner_required",
          do: "Sign in as the workspace owner and manage hosted workers from Settings",
        }, 403);
      }
      const hostedIam = requireOwner(auth, action, workspace);
      if (!hostedIam.ok) return json({ error: hostedIam.error, reason: hostedIam.reason }, hostedIam.status);
      const hostedWs = await readRow<Record<string, unknown>>(sr
        .from("workspaces").select("id, owner_email").eq("id", workspaceId).maybeSingle());
      if (hostedWs.error) {
        return json(readRefusal({
          reason: "workspace_read_failed",
          fault: hostedWs.error,
          sentence: "Your company could not be read just now, so nothing was minted or revoked.",
        }), 503);
      }
      if (!hostedWs.row) return json({ error: "workspace not found" }, 404);
      if (!isWorkspaceOwner(hostedWs.row, email)) {
        return json({ error: "owner only — members cannot manage hosted workers", reason: "owner_only" }, 403);
      }

      if (action === "revoke_hosted_worker_token") {
        const prefix = typeof body.token_prefix === "string" ? body.token_prefix.trim() : "";
        if (!prefix) {
          return json({ error: "token_prefix is required", reason: "token_prefix_required" }, 400);
        }
        /* Three keys, all of them: this company, a HOSTED token, this prefix
         * — and only a token still live. Another company's token, the Mac's
         * credential and a hand-minted `stsa_` token are all "not found" here:
         * this door cuts hosted workers and nothing else.
         *
         * REVOKED BY EXPIRING, NOT BY DELETING. No handler in this file deletes
         * outside `delete_workspace` (g0-leftovers.test.mjs holds that), and an
         * expired row is also the record that the credential existed and when it
         * was cut. `resolveAuth` refuses an expired token with a 401 on its next
         * call, the cap stops counting it, and the pulse shows it expired. One
         * second in the past, because `resolveAuth` admits a token whose expiry
         * is not yet strictly behind `Date.now()`. */
        const cutAt = new Date(Date.now() - 1000).toISOString();
        const { data: gone, error: revokeHostedErr } = await sr
          .from("service_tokens")
          .update({ expires_at: cutAt })
          .eq("workspace_id", workspaceId)
          .eq("purpose", HOSTED_WORKER_PURPOSE)
          .eq("token_prefix", prefix)
          .gte("expires_at", new Date().toISOString())
          .select("id");
        if (revokeHostedErr) {
          return json({ ...internalError(action, revokeHostedErr, "the hosted worker's token could not be revoked") }, 500);
        }
        const revoked = (gone || []).length;
        if (revoked === 0) {
          return json({
            error: "no hosted worker token of this company has that prefix",
            reason: "hosted_token_not_found",
          }, 404);
        }
        return json({ ok: true, revoked });
      }

      /* Mint. The cap counts what is live now: unexpired hosted-worker rows of
       * this company. Cap + 1 is read, so "at the cap" is measured, not
       * assumed from a short page. */
      const nowMs = Date.now();
      const live = await readRows<Record<string, unknown>>(sr
        .from("service_tokens")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("purpose", HOSTED_WORKER_PURPOSE)
        .gte("expires_at", new Date(nowMs).toISOString())
        .limit(HOSTED_TOKENS_PER_COMPANY + 1));
      if (live.error) {
        return json(readRefusal({
          reason: "service_tokens_read_failed",
          fault: live.error,
          sentence: "Your hosted workers' tokens could not be counted just now, so nothing was minted.",
        }), 503);
      }
      if (live.rows.length >= HOSTED_TOKENS_PER_COMPANY) {
        return json({
          error: `this company already holds ${HOSTED_TOKENS_PER_COMPANY} unexpired hosted worker tokens`,
          reason: "hosted_token_cap",
          do: "Revoke one you no longer use, then mint again",
        }, 409);
      }
      const raw = mintServiceToken();
      const tokenPrefix = `${sliceChars(raw, 12)}…`;
      const expiresAt = hostedTokenExpiry(body.expires_in_days, nowMs);
      const scopes = [...HOSTED_WORKER_SCOPES];
      const { data: minted, error: mintErr } = await sr
        .from("service_tokens")
        .insert({
          workspace_id: workspaceId,
          token_prefix: tokenPrefix,
          token_hash: await hashServiceToken(raw),
          scopes,
          expires_at: expiresAt,
          purpose: HOSTED_WORKER_PURPOSE,
        })
        .select("id, token_prefix, expires_at")
        .maybeSingle();
      if (mintErr || !minted) {
        return json({ ...internalError(action, mintErr, "the hosted worker's token could not be written") }, 500);
      }
      return json({
        ok: true,
        token: raw,
        token_prefix: tokenPrefix,
        expires_at: expiresAt,
        scopes,
        workspace_id: workspaceId,
      });
    }

    /* THE FOUNDER DELETES THEIR COMPANY.
     *
     * Until 2026-09-17 no door on this plane deleted a workspace; two
     * migrations said so and left the cascade NOT_MEASURED (20260830120000,
     * 20260830160000). The schema was built for one statement — every tenant
     * table is `references public.workspaces (id) on delete cascade`, and
     * every append-only guard exempts exactly "the parent workspace is
     * gone" — so this handler issues that one statement and MEASURES what it
     * did, rather than deleting table by table (which the guards on
     * mission_outcomes and twin_snapshots would refuse, correctly).
     *
     * Five refusals, in the order a reader meets them:
     *   1. not a browser session         403 browser_owner_required
     *   2. not the owner                  403 owner_only (the gate)
     *   3. `confirm` is not the name      400 confirm_mismatch
     *   4. a mission is `running`         409 mission_running
     *   5. a count could not be read      503 tenant_count_failed — a company
     *      whose contents cannot be seen is not deleted blind.
     * Nothing is written before the fifth is passed. Then the company's
     * uploaded files are removed from Storage, BEFORE any row:
     *   6. a file could not be removed    502 storage_delete_failed — no row
     *      is deleted, so the company stands and the call can be retried.
     *
     * The table list is TENANT_TABLES (isolation-assert.ts), which the tenant
     * suite derives from the migrations — never a second list kept here.
     * Every count is `select … count: exact, head: true` on `workspace_id`,
     * so a table without an `id` column (idempotency_keys) counts the same.
     *
     * The audit row (`workspace_deletions`, 20260917130000) is written AFTER
     * the root delete, from the after-counts: a row written before would
     * claim a deletion that might then fail. If the audit insert itself
     * fails the deletion has already happened, and the response says both
     * things (§38) — `deleted: true`, `audit: null`, `audit_error`, 500.
     *
     * NOT done here, named: called as `delete_workspace`, the founder's
     * `auth.users` row stays. Their next call meets the plane's standing rule
     * for a session with no workspace (the pre-dispatch block above):
     * invite-only refuses them 403; open signup would mint a fresh empty
     * company. A second `delete_workspace` is therefore that refusal, not a
     * 404 — this handler is never reached. Deleting the account as well is
     * `delete_account`, which routes into this block; its one exit,
     * `answerDeleteWorkspace`, hands the answer on when `accountDeletion` is
     * set (only the door above sets it).
     */
    if (action === "delete_workspace") {
      if (auth.mode !== "user_jwt") {
        return json({
          error: "a machine credential cannot delete the company it works for",
          reason: "browser_owner_required",
          do: "Sign in as the workspace owner and delete from Settings",
        }, 403);
      }
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);

      const { data: liveWs, error: liveErr } = await sr
        .from("workspaces")
        .select("id, name, owner_email")
        .eq("id", workspaceId)
        .maybeSingle();
      if (liveErr) return json({ ...internalError(action, liveErr) }, 500);
      if (!liveWs) return json({ error: "workspace not found", reason: "workspace_gone" }, 404);

      const expectedName = String(liveWs.name ?? "");
      const confirm = typeof body.confirm === "string" ? body.confirm : "";
      if (!expectedName || confirm !== expectedName) {
        return json({
          /* Settings shows `${error} — ${do}` verbatim (os-api.js
           * deleteCompany), so both are the founder's words: no field name,
           * no backtick. `reason` is what clients branch on. */
          error: expectedName
            ? "That doesn't match the company name — type it exactly as shown above."
            : "This company has no name yet, so there is nothing to type back — name it in Settings first.",
          reason: "confirm_mismatch",
          do: "Capitals, spaces and punctuation count: it has to match character for character.",
        }, 400);
      }

      const { data: runningRows, error: runningErr } = await sr
        .from("missions")
        .select("id, title, goal")
        .eq("workspace_id", workspaceId)
        .eq("status", "running")
        .limit(1);
      if (runningErr) {
        return json({
          ...internalError(action, runningErr, "could not read missions"),
          reason: "missions_unreadable",
          do: "Retry — a company whose running work cannot be seen is not deleted blind; nothing was removed",
        }, 503);
      }
      if ((runningRows || []).length) {
        /* Named, and linked from its id, because "a mission is running" sends
         * their looking through Work for which one. The stop is the button the user
         * has — Stop this mission, on the mission's page — not an API name. */
        const blocking = runningRows![0];
        const blockingId = String(blocking.id);
        const named = String(blocking.title || blocking.goal || "").trim().replace(/\s+/g, " ");
        const shortName = sliceChars(named, 120);
        const label = named
          ? `"${shortName === named ? named : `${sliceChars(named, 119)}…`}"`
          : "A mission";
        return json({
          error: `${label} is still running, so the company was not deleted — nothing was removed.`,
          reason: "mission_running",
          mission_id: blockingId,
          do: `Open it under Work (/os?view=missions&id=${encodeURIComponent(blockingId)}) and press Stop this mission, `
            + "or let it finish. Then delete the company.",
        }, 409);
      }

      /* Counted before, so the audit row can say what the cascade removed. A
       * count that fails refuses the whole deletion: nothing has been written
       * yet, and "we do not know how many rows this will remove" is not a
       * state to delete from. */
      const before: Record<string, number> = {};
      for (const table of TENANT_TABLES) {
        const { count, error: countErr } = await sr
          .from(table)
          .select("workspace_id", { count: "exact", head: true })
          .eq("workspace_id", workspaceId);
        if (countErr || typeof count !== "number") {
          return json({
            ...internalError(action, countErr, countErr ? `could not count ${table}` : `could not count ${table}: no count returned`),
            reason: "tenant_count_failed",
            do: "Retry — the deletion is refused rather than done blind, and nothing was removed",
          }, 503);
        }
        before[table] = count;
      }

      /* THEIR FILES, BEFORE THEIR ROWS (_shared/company-storage.ts). Uploaded
       * media lives in Storage, which no foreign key reaches — the cascade
       * below would remove the `social_media` rows and leave the images and
       * videos in the bucket. So every company-scoped bucket is emptied
       * FIRST, through the Storage API, under `<workspace_id>/`, and proved
       * empty by a second listing. If that fails, NO row is deleted: the
       * company stands and the same call can be retried, which it could not
       * be once the rows — the only thing that names this company — were
       * gone. */
      const storageSweep = await removeCompanyStorage(sr.storage, workspaceId);
      if (!storageSweep.ok) {
        /* The bucket and the stage are this repository's words; the Storage
         * API's own sentence is not, and goes to the log (F90). */
        logInternalError(action, storageSweep.error);
        return json({
          error: `could not remove this company's uploaded files (${storageSweep.bucket ?? "no bucket"}, ${storageSweep.stage}) — the details were written to the function log`,
          reason: "storage_delete_failed",
          deleted: false,
          files_removed: storageSweep.removed,
          ...(accountDeletion ? { account_deleted: false } : {}),
          do: "Retry — no row was removed and the company still stands. Files already counted under `files_removed` are gone; the retry removes the rest",
        }, 502);
      }

      /* THE ONE STATEMENT. The row that comes back is the proof it ran. */
      const { data: gone, error: delErr } = await sr
        .from("workspaces")
        .delete()
        .eq("id", workspaceId)
        .select("id");
      if (delErr) {
        return json({
          ...internalError(action, delErr, "delete failed"),
          reason: "workspace_delete_failed",
          do: "Nothing was removed — retry, or read the database error in the function log",
        }, 500);
      }
      if (!(gone || []).length) {
        return json({ error: "workspace not found", reason: "workspace_gone" }, 404);
      }

      /* Counted after: what the cascade actually did, table by table. A
       * non-zero here is a foreign key that did not cascade and is REPORTED,
       * not hidden; null is a count that could not be read. */
      const removed: Record<string, number | null> = {};
      const remaining: Record<string, number | null> = {};
      /* KEPT, NOT REMOVED. Two tables are `on delete set null`: the receipt for
       * a payment and the activation of a license key outlive the company, so
       * one cannot be spent twice (20260917140000). Their after-count by
       * workspace_id is zero for the same reason a cascaded table's is — the
       * rows no longer carry the id — and subtracting it would report them as
       * removed. They are counted separately and reported as what they are.
       * Found by review, 2026-09-17: the founder was reading "Deleted. Every
       * tenant table is empty for this company" over a row that is still
       * there, and the same number went into the audit row. */
      const orphaned: Record<string, number | null> = {};
      for (const table of TENANT_TABLES) {
        const { count, error: afterErr } = await sr
          .from(table)
          .select("workspace_id", { count: "exact", head: true })
          .eq("workspace_id", workspaceId);
        if (afterErr || typeof count !== "number") {
          removed[table] = null;
          remaining[table] = null;
          continue;
        }
        if (ORPHANED_NOT_REMOVED_TABLES.includes(table)) {
          /* Nothing was removed here, whatever the count says. `before` is what
           * the company had; the rows are still in the table with no company
           * on them, and no path can delete them. */
          removed[table] = 0;
          orphaned[table] = before[table];
          continue;
        }
        removed[table] = before[table] - count;
        if (count > 0) remaining[table] = count;
      }

      const ownerBytes = new TextEncoder().encode(normSignupEmail(liveWs.owner_email));
      const ownerDigest = await crypto.subtle.digest("SHA-256", ownerBytes);
      const owner_email_hash = [...new Uint8Array(ownerDigest)]
        .map((b) => b.toString(16).padStart(2, "0")).join("");

      const { data: audit, error: auditErr } = await sr
        .from("workspace_deletions")
        .insert({
          deleted_workspace_id: workspaceId,
          workspace_name: sliceChars(expectedName, 200),
          owner_email_hash,
          deleted_by: auth.userId || null,
          counts: removed,
          remaining,
          /* What the company kept rather than gave up. The column comment on
             `counts` says "rows each tenant table gave up to the cascade", and
             these did not — recording them under that name would make the
             permanent record of a deletion say the wrong thing. */
          orphaned,
          tables_counted: TENANT_TABLES.length,
        })
        .select("id, deleted_at")
        .maybeSingle();

      const cascadeTotal = Object.keys(remaining).length === 0;
      const company = {
        ok: !auditErr,
        deleted: true,
        workspace_id: workspaceId,
        removed,
        remaining,
        orphaned,
        cascade_total: cascadeTotal,
        tables_counted: TENANT_TABLES.length,
        /* Removed before the rows, per bucket (_shared/company-storage.ts). */
        files_removed: storageSweep.removed,
        audit: audit ? { id: audit.id, at: audit.deleted_at } : null,
        ...(auditErr ? { audit_error: internalError(action, auditErr, "the deletion record could not be written").error } : {}),
        note: auditErr
          ? "The company is deleted, and the record of that deletion could NOT be written — the database's reason is in the function log."
          : cascadeTotal
            ? (Object.values(orphaned).some((n) => (n ?? 0) > 0)
              ? "Deleted. Everything this company held is gone, except the receipts under `orphaned` — a payment's record "
                + "stays, with the company name removed, so it cannot be spent again. The record of the deletion is in workspace_deletions."
              : "Deleted. Every tenant table is empty for this company; the record of the deletion is in workspace_deletions.")
            : "Deleted, and NOT every table is empty — read `remaining`. Those rows belong to a table whose foreign key did not cascade.",
      };
      /* One exit, whichever door reached this block — see
       * answerDeleteWorkspace (_shared/deletion.ts). */
      const done = await answerDeleteWorkspace(sr, {
        accountDeletion,
        email,
        company,
        auditFailed: !!auditErr,
        deleteAuthUser: (id: string) => sr.auth.admin.deleteUser(id),
      });
      return json(done.body, done.status);
    }

    /* A DEVICE ASKS TO BE BUZZED.
     *
     * `register_push` stores where a browser can be reached and the two
     * client-held secrets needed to encrypt to it. It grants nothing else: a
     * push subscription cannot read the workspace, cannot answer an approval,
     * and carries no capability back into this API.
     *
     * The gate names ITSELF. `requireOwner` enforces only the actions listed in
     * `OWNER_ONLY_WORKSPACE_ACTIONS`, so a name absent from that list returns ok
     * for every member — which is why this shipped for one review borrowing
     * `create_device_pair`, the closest true statement, rather than passing a
     * floating string that would have read like a gate and been none. Both names
     * are in the list now, and deliberately NOT in `SERVICE_TOKEN_OWNER_ACTIONS`:
     * a machine token enqueues work, it does not choose whose phone rings.
     */
    if (action === "register_push") {
      const iam = requireOwnerMutation(auth, "register_push", workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const keys = (body.keys && typeof body.keys === "object")
        ? body.keys as Record<string, unknown>
        : {};
      const endpoint = String(body.endpoint || "").trim();
      const p256dh = String(body.p256dh ?? keys.p256dh ?? "").trim();
      const authSecret = String(body.auth ?? keys.auth ?? "").trim();
      if (!endpoint || !p256dh || !authSecret) {
        return json({ error: "endpoint, p256dh and auth are all required" }, 400);
      }
      if (!/^https:\/\//i.test(endpoint)) {
        return json({ error: "endpoint must be an https push service URL" }, 400);
      }
      /* The table's own bounds, answered as 400s by name rather than reaching
       * the insert. Argued in `_shared/web-push.ts`. */
      const badField = checkSubscriptionFields({ endpoint, p256dh, auth: authSecret });
      if (badField) return json(badField, 400);
      // SEC-25: only a browser push service's host (web-push.ts), not any URL.
      if (!isKnownPushServiceEndpoint(endpoint)) {
        return json({ error: "endpoint is not a known push service", reason: "push_service_not_allowed", field: "endpoint" }, 400);
      }
      /* user_agent is the browser's own string and is cut by character, but
       * a NUL or a lone surrogate in it still reached the insert and came
       * back as the generic 500. Refused here by name, before any read. */
      const userAgent = body.user_agent ? sliceChars(String(body.user_agent), 400) : null;
      const uaUnstorable = firstUnstorable({ user_agent: userAgent });
      if (uaUnstorable) {
        return json({ error: uaUnstorable.error, reason: "text_not_storable", field: uaUnstorable.field }, 400);
      }
      const nowIso = new Date().toISOString();
      /* One endpoint belongs to one workspace. Re-registering the same browser
       * refreshes its row; claiming a browser that another workspace registered
       * is refused rather than silently moved — that would take their buzz away
       * and hand it to somebody else's queue. */
      const heldRead = await readRow(sr
        .from("push_subscriptions")
        .select("id, workspace_id")
        .eq("endpoint", endpoint)
        .maybeSingle());
      /* THIS GUARD USED TO FAIL OPEN. With the error dropped, an unreadable
       * table looked exactly like "nobody holds this endpoint", the check
       * below could not fire, and the insert that follows would move another
       * workspace's buzz onto this one. A guard that cannot read is a guard
       * that must refuse. */
      if (heldRead.error) {
        return json(readRefusal({
          reason: "push_registration_read_failed",
          fault: heldRead.error,
          sentence: "This phone could not be registered — the existing registrations could not be read. Nothing changed.",
        }), 500);
      }
      const held = heldRead.row;
      if (held && String(held.workspace_id) !== workspaceId) {
        return json({ error: "this endpoint is registered to another workspace" }, 409);
      }
      const row = {
        workspace_id: workspaceId,
        endpoint,
        p256dh,
        auth: authSecret,
        user_agent: userAgent,
        last_seen_at: nowIso,
      };
      const { data: saved, error: pushErr } = held
        ? await sr.from("push_subscriptions").update(row)
          .eq("id", held.id).select("id, created_at, last_seen_at").maybeSingle()
        : await sr.from("push_subscriptions").insert(row)
          .select("id, created_at, last_seen_at").maybeSingle();
      if (pushErr || !saved) {
        /* NO `do:` LINE, AND ITS ABSENCE IS THE FIX. It read "Apply the
         * push_subscriptions migration" — the diagnosis for one cause, printed
         * for every cause, including a 23514 on an over-long endpoint when the
         * migration was applied. The causes it stood in for are refused above
         * by name (`checkSubscriptionFields`); what is left is genuinely
         * unknown here, and §38's answer to unknown is not a familiar guess. */
        return json({ ...internalError(action, pushErr, "register_push failed") }, 500);
      }
      /* The row is the whole answer. Nothing here says a notification will
       * arrive — that is the push service's word, not ours (§38). */
      return json({
        ok: true,
        subscription_id: saved.id,
        registered: true,
        note: "Registered. Whether a notification arrives is the push service's answer, not ours.",
      });
    }

    if (action === "unregister_push") {
      const iam = requireOwnerMutation(auth, "unregister_push", workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const endpoint = String(body.endpoint || "").trim();
      if (!endpoint) return json({ error: "endpoint is required" }, 400);
      /* The row's life belongs to `_shared/web-push.ts` — the same file that
       * sweeps endpoints the push service has retired. One owner, one rule. */
      const dropped = await forgetSubscription(sr, workspaceId, endpoint);
      /* `dropped.error` is the database's sentence, already flattened by the
       * helper — the log gets it, the caller does not (F157). */
      if (!dropped.ok) {
        return json({
          ...internalError(action, { message: dropped.error }, "the phone could not be unregistered"),
          reason: "push_unregister_failed",
        }, 500);
      }
      return json({ ok: true, removed: dropped.removed });
    }

    /**
     * THE FOUNDER ADDS A PERSON TO THEIR COMPANY.
     *
     * Settings → Team has sent `invite` since the page was written and this
     * plane has never answered it, so "Add teammate" returned
     * `unknown action: invite` — 400 on the one door the invite-only phase
     * gate is counted through. The action is not invented here: it is the same
     * name `base44/functions/workspace/entry.js` serves, doing the same three
     * things, with nothing this plane cannot already do.
     *
     * Three writes, because a teammate who cannot sign in is not a teammate
     * (numbered by what they are; since D1, 2026-10-29, `member_emails` is
     * written LAST, and only once Auth took the invite — see below):
     *   1. `member_emails` — the array `workspaceForEmail` reads. This is what
     *      makes them land in THIS company instead of a new empty one.
     *   2. a signup invite row — `canAdmitSignup` already admits anyone on a
     *      workspace, but the row is the audit trail of who let them in, and
     *      it survives being removed from the team.
     *   3. a hosted-Auth invite — public signup is OFF on this project, so
     *      without it an admitted email still has no account to sign in with.
     *      Reported as `auth_invite`: ready (an invite went out, or the address
     *      already has an account — which one is not said, since Auth is shared
     *      by every company), or the refusal rather than "Added." (§38).
     *
     * `acl_epoch` is the compare-and-set. Two invites racing on the same
     * workspace would otherwise write two member lists computed from the same
     * stale read and one person would silently vanish; the guarded update makes
     * the loser a 409 that names the retry.
     */
    if (action === "invite") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const target = normSignupEmail(body.email);
      if (!target || !target.includes("@")) {
        return json({ error: "a valid email address is required" }, 400);
      }
      /* The invite email's landing page is checked BEFORE anything is written:
       * a redirect_to off the site's origin is refused by name, not dropped
       * (`_shared/invite-redirect.ts`). */
      const inviteTo = inviteRedirect(body.redirect_to, Deno.env.get("SITE_URL"));
      if (!inviteTo.ok) return json({ error: inviteTo.error, reason: inviteTo.reason }, inviteTo.status);
      const { data: liveWs, error: inviteLoadErr } = await sr
        .from("workspaces")
        .select("id, owner_email, member_emails, acl_epoch")
        .eq("id", workspaceId)
        .maybeSingle();
      if (inviteLoadErr) return json({ ...internalError(action, inviteLoadErr) }, 500);
      if (!liveWs) return json({ error: "workspace not found" }, 404);
      const current = Array.isArray(liveWs.member_emails)
        ? (liveWs.member_emails as unknown[]).map((m) => normSignupEmail(m)).filter(Boolean)
        : [];
      const already = current.includes(target)
        || normSignupEmail(liveWs.owner_email) === target;
      /* Decided here, BEFORE Auth is asked and with nothing written; the write
       * itself waits for Auth's answer (D1, below). */
      let writeMember = false;
      if (!already) {
        /* ONE COMPANY PER PERSON, AND NOT BY SOMEBODY ELSE'S CHOICE (F84).
         * A session lands on `workspacesForEmail(email)[0]` — owned first,
         * then membered oldest first — and any other `workspace_id` is 403.
         * Writing a person who already belongs to another company into this
         * list would move their session here whenever this company is older,
         * with nothing asked of them and no door to leave by. So an address
         * that already reaches a DIFFERENT company is not written. A lookup
         * that failed is not "the user belongs nowhere" and is refused as such.
         *
         * AND THE CALLER IS NOT TOLD WHICH (2026-10-07). This answered 409
         * `already_in_another_company` — the refusal named no company, but it
         * told any owner, for any address the user typed, whether that person
         * belongs to some company on SessionTwin: an existence oracle across
         * tenants, measured by `every-function-across-two-tenants-probe.mjs`
         * (B's reply for A's member differed from B's reply for an address
         * that exists nowhere). The address is now left out SILENTLY: the
         * reply below is built from nothing that differs between the two
         * cases, so it is byte-for-byte the reply to a fresh address, and its
         * sentence is true of both. What still differs is B's own member list
         * read afterwards (`get`) — closing that needs a consent step, which
         * is a product decision, not this door's. */
        let reachable: Record<string, unknown>[];
        try {
          reachable = await workspacesForEmail(sr, target);
        } catch (e) {
          if (!(e instanceof WorkspaceLookupFailed)) throw e;
          logInternalError(`${action}:member_lookup`, e);
          return json({
            error: "Could not check that address just now — nothing was added; try again in a moment.",
            reason: "workspace_read_failed",
          }, 503);
        }
        const elsewhere = reachable.some((w) => String(w?.id ?? "") !== String(workspaceId));
        writeMember = !elsewhere;
      }
      /* Membership already admits signup (`canAdmitSignup` → workspace_member).
       * The row is written anyway so there is a record of WHO admitted them
       * that outlives the membership. A failure here is not fatal to the
       * invite and is reported rather than swallowed. */
      let invite_id: string | null = null;
      let invite_error: string | null = null;
      try {
        const granted = await grantSignupInvite(sr, target, email, {
          note: `workspace:${workspaceId}`,
        });
        invite_id = String(granted.invite?.id || "") || null;
      } catch (e) {
        invite_error = internalError(action, e, "the invite could not be recorded").error;
      }
      // Hosted Auth has public signup off — without this they have no account.
      // Auth is one user table for every company, so whether the address
      // already had an account is NOT repeated to this caller: it would tell
      // their another company had invited that person (`_shared/auth-invite-reply.ts`).
      let authOutcome: AuthInviteOutcome = "failed";
      try {
        const { error: invErr } = await sr.auth.admin.inviteUserByEmail(target, {
          redirectTo: inviteTo.redirectTo,
        });
        authOutcome = authInviteOutcome(invErr);
        // Already registered is fine — membership alone lets them sign in.
        // Any other Auth sentence is logged, and the caller gets a code.
        if (authOutcome === "failed") logInternalError(`${action}:auth_invite`, invErr);
      } catch (e) {
        logInternalError(`${action}:auth_invite`, e);
        authOutcome = "failed";
      }
      /* D1 (COS-SECURITY-2026-10-29): MEMBERSHIP ONLY ONCE AUTH TOOK THE INVITE.
       *
       * Membership is keyed on the address, so an address in `member_emails`
       * with no Auth account behind it is a door: whoever later holds a session
       * whose email becomes that address is a member. Until 2026-10-29 the
       * address was written FIRST and kept when Auth refused. Now it is written
       * only when Auth either sent the invite (the account exists, unconfirmed,
       * from this moment) or already holds an account for it. Auth refusing, or
       * the admin call throwing, writes nothing — and an address that was a
       * member before this call is not touched, since this call did not write it.
       * The reply below still does not depend on whether the address was
       * written (F84). */
      if (writeMember && authOutcome !== "failed") {
        const epoch = Number(liveWs.acl_epoch) || 0;
        const next = [...new Set([...current, target])];
        const { data: updated, error: inviteErr } = await sr
          .from("workspaces")
          .update({
            member_emails: next,
            acl_epoch: epoch + 1,
            updated_at: new Date().toISOString(),
          })
          .eq("id", workspaceId)
          /* The read above and this write are two round trips. Whoever bumped
           * the epoch in between wins, and this call says so instead of
           * overwriting their member list with one computed before it existed. */
          .eq("acl_epoch", epoch)
          .select("member_emails")
          .maybeSingle();
        if (inviteErr) return json({ ...internalError(action, inviteErr) }, 500);
        if (!updated) {
          return json({
            error: "membership changed while this invite was in flight",
            reason: "acl_epoch_race",
            do: "Reload Settings → Team and add the address again",
          }, 409);
        }
      }
      const authInvite = authInviteReply(authOutcome);
      /* NOTHING IN THIS REPLY DEPENDS ON WHETHER THE ADDRESS WAS WRITTEN (F84).
       * `members` was the list after the write, so it carried the address
       * exactly when the user was added — the same oracle as the old 409, one field
       * over. Settings re-reads the team with `get` and never read it. The
       * sentence says only what is true either way. */
      return json({
        ok: true,
        email: target,
        workspace_id: workspaceId,
        already_member: already,
        invite_id,
        invite_error,
        auth_invite: authInvite,
        note: authInvite.ready
          ? "Invited. They sign in with this email — Supabase Auth emails an invite to an address that has no account yet. An address that already belongs to another company is not added to this one."
          : "No invite email was sent, so this invite added nobody to the team — try again in a moment. An address that already belongs to another company is not added to this one.",
      });
    }

    if (action === "invite_signup") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const target = normSignupEmail(body.email);
      if (!target || !target.includes("@")) {
        return json({ error: "a valid email address is required" }, 400);
      }
      /* The invite email's landing page is checked BEFORE anything is written:
       * a redirect_to off the site's origin is refused by name, not dropped
       * (`_shared/invite-redirect.ts`). */
      const inviteTo = inviteRedirect(body.redirect_to, Deno.env.get("SITE_URL"));
      if (!inviteTo.ok) return json({ error: inviteTo.error, reason: inviteTo.reason }, inviteTo.status);
      const result = await grantSignupInvite(sr, target, email, {
        note: body.note ? String(body.note) : "",
        expiresAt: body.expires_at ? String(body.expires_at) : null,
      });
      // Hosted Auth has public signup off — mint an Auth invite so they can sign in.
      // An address another company already invited has an Auth user, and the
      // reply must not say so: `sent` and `exists` are one reply
      // (`_shared/auth-invite-reply.ts`), or B learns A invited this person.
      let authOutcome: AuthInviteOutcome = "failed";
      try {
        const { error: invErr } = await sr.auth.admin.inviteUserByEmail(target, {
          redirectTo: inviteTo.redirectTo,
        });
        authOutcome = authInviteOutcome(invErr);
        // Already registered is fine — open invite row is enough for ensure.
        // Any other Auth sentence is logged, and the caller gets a code.
        if (authOutcome === "failed") logInternalError(`${action}:auth_invite`, invErr);
      } catch (e) {
        logInternalError(`${action}:auth_invite`, e);
        authOutcome = "failed";
      }
      return json({
        ok: true,
        created: result.created,
        email: target,
        invite_id: result.invite?.id || null,
        auth_invite: authInviteReply(authOutcome),
      });
    }

    if (action === "revoke_signup_invite") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const target = normSignupEmail(body.email);
      if (!target || !target.includes("@")) {
        return json({ error: "a valid email address is required" }, 400);
      }
      const result = await revokeSignupInvite(sr, target, {
        createdBy: email,
        admin: isSignupAdmin(email),
      });
      return json({ ok: true, ...result, email: target });
    }

    if (action === "list_signup_invites") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      let inviteQ = sr
        .from("signup_invites")
        .select("*")
        .is("revoked_at", null);
      if (!isSignupAdmin(email)) {
        inviteQ = inviteQ.eq("created_by", normSignupEmail(email));
      }
      const { data: rows, error: invitesErr } = await inviteQ
        .order("created_at", { ascending: false })
        .limit(100);
      if (invitesErr) {
        return json({ ...internalError(action, invitesErr), reason: "signup_invites_read_failed" }, 500);
      }
      const invites = (rows || []).map((r) => ({
        id: r.id,
        email: r.email,
        created_by: r.created_by,
        note: r.note || "",
        expires_at: r.expires_at || null,
        consumed_at: r.consumed_at || null,
        created_at: r.created_at || null,
      }));
      return json({ ok: true, invite_only: isInviteOnly(), invites });
    }

    if (action === "employee_chat_list") {
      const listed = await listEmployeeChat(sr, workspace, body.agent_id, body.limit as number | undefined);
      if (!listed.ok) return json({ error: listed.error, ...("reason" in listed && listed.reason ? { reason: listed.reason } : {}) }, listed.status || 400);
      return json(listed);
    }

    if (action === "employee_chat_append") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      // Client path: founder text only. Role/status/effect from the body are ignored.
      if (body.role && String(body.role).toLowerCase() !== "founder") {
        return json({
          error: "client may only append founder messages — use employee_chat_effect for replies",
        }, 400);
      }
      const appended = await appendEmployeeChat(sr, {
        workspace,
        ownerEmail: email,
        members,
        agentId: body.agent_id,
        text: body.text,
        cite: body.cite,
      });
      if (!appended.ok) return json({ error: appended.error, ...("reason" in appended && appended.reason ? { reason: appended.reason } : {}) }, appended.status || 400);
      return json(appended);
    }

    if (action === "employee_chat_effect") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const appended = await appendEmployeeChatEffect(sr, {
        workspace,
        ownerEmail: email,
        members,
        agentId: body.agent_id,
        text: body.text,
        cite: body.cite,
        effect: body.effect && typeof body.effect === "object"
          ? body.effect as Record<string, unknown>
          : null,
        role: body.role,
      });
      if (!appended.ok) return json({ error: appended.error, ...("reason" in appended && appended.reason ? { reason: appended.reason } : {}) }, appended.status || 400);
      return json(appended);
    }

    if (action === "hire_agent") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      /* `sliceChars`, not `.slice` — 120 is a count of characters, and a name
       * cut at code unit 120 can end in half an emoji. See `char-length.ts`. */
      const displayName = sliceChars(String(body.display_name || "").trim(), 120);
      if (!displayName) return json({ error: "display_name is required" }, 400);
      const roleTitle = body.role_title ? sliceChars(String(body.role_title), 120) : null;
      const primaryMissionGoal = body.primary_mission_goal
        ? sliceChars(String(body.primary_mission_goal), 500)
        : null;
      /* The founder-typed strings of this hire, guarded AFTER the cut — the
       * cut value is what the insert carries — and BEFORE any write. The
       * first mission's goal is cut at 4000 from the raw body below, not from
       * the 500-character primary_mission_goal, so it is guarded here as its
       * own field: checked only at the mission insert, a bad character past
       * 500 would leave the employee hired and them first work refused. */
      const firstGoalField = body.first_work_goal ? "first_work_goal" : "primary_mission_goal";
      const hireUnstorable = firstUnstorable({
        display_name: displayName,
        role_title: roleTitle,
        primary_mission_goal: primaryMissionGoal,
        [firstGoalField]: sliceChars(String(body.first_work_goal || body.primary_mission_goal || "").trim(), 4000),
      });
      if (hireUnstorable) {
        return json({
          error: hireUnstorable.error,
          reason: "text_not_storable",
          field: hireUnstorable.field,
        }, 400);
      }
      const departmentId = String(body.department_id || "engineering").trim() || "engineering";
      // Social publishes from the cloud. Defaulting it to `cli://claude-code`
      // would tell a founder with no linked Mac that their Mac posts to LinkedIn.
      const departmentExecutor = defaultExecutorForDepartment(departmentId);
      let executor = String(body.executor_uri || departmentExecutor).trim() || departmentExecutor;
      const hireBlocked = refuseBlockedExecutor(executor);
      if (hireBlocked) return json({ error: hireBlocked.error }, 400);
      /* Refuse free-form shell text before any write, as start_machine_mission
       * does. Checked after the insert, a bare 400 hid a hire that happened:
       * the retry met free_agent_cap, or made a second employee. */
      const doneWhen = doneWhenGate(body.done_when);
      if (doneWhen.error) return doneWhen.error;
      /* WHICH ROSTER AGENT THE USER RUNS AS (docs/launch/integration/
       * ROSTER-WIRING.md §2, `_shared/roster-map.ts`), decided here — the one
       * place every door converges — and checked BEFORE any write: a slug the
       * caller names that is not one of the roster's roles is a 400 with the
       * accepted set, and nobody is hired. Unnamed, the plane chooses from the
       * department and the title the row will carry, and records the gap when
       * the roster lacks the role. */
      const hireRoster = resolveHireRoster(body.roster_slug, {
        department_id: departmentId,
        role_title: roleTitle ?? (isSocialDepartment(departmentId) ? SOCIAL_ROLE_TITLE : null),
      });
      if (!hireRoster.ok) return json(hireRoster.body, hireRoster.status);
      if (isFreePlan(workspace)) {
        /* THE PAID GATE FAILED OPEN. With the error dropped, an unreadable
         * `agents` table was a company with nobody in it, `live` was empty,
         * and a free workspace hired its second employee — past the thing the
         * product sells. Unknown is not an empty seat. */
        const capRead = await readRows(sr.from("agents")
          .select("id, status, hire_phase")
          .eq("workspace_id", workspaceId));
        if (capRead.error) {
          return json(readRefusal({
            reason: "free_plan_check_unreadable",
            fault: capRead.error,
            sentence: "The team could not be read, so nobody was hired. Nothing was charged.",
          }), 500);
        }
        const seatTaken = freeSeatRefusal(capRead.rows);
        if (seatTaken) return json(seatTaken, 402);
      }
      // KNOWN_EXECUTORS is module-level so `employee_create` reads the same
      // list — see its definition for why a second copy was refused.
      if (!KNOWN_EXECUTORS.has(executor) && !executor.startsWith("agent://")) {
        return json({
          error: "unknown executor — hire refuses unverified tools",
          accepted: [...KNOWN_EXECUTORS],
        }, 400);
      }
      const environmentId = body.environment_id ? String(body.environment_id) : null;
      if (environmentId) {
        /* Unread, not this company's, or archived — see requireListedEnvironment. */
        const envRefused = await requireListedEnvironment(sr, workspaceId, environmentId,
          "That machine could not be read, so nothing was started.");
        if (envRefused) return json(envRefused.body, envRefused.status);
      }
      let repo = body.repo ? normalizeRepoFullName(body.repo) : null;
      if (body.repo && !repo) {
        return json({ error: "repo must look like owner/name" }, 400);
      }
      if (repo) {
        /* "repository not registered for this workspace" about a repository
         * that IS registered is the sentence `loadActiveRepositories` was
         * written for — the user goes and registers it again. */
        const regRead = await readRow(sr
          .from("repositories")
          .select("id, full_name")
          .eq("workspace_id", workspaceId)
          .eq("full_name", repo)
          .eq("status", "active")
          .maybeSingle());
        if (regRead.error) {
          return json(readRefusal({
            reason: "repository_read_failed",
            fault: regRead.error,
            sentence: "The registered repositories could not be read, so nobody was hired.",
          }), 500);
        }
        if (!regRead.row) {
          return json({
            error: "repository not registered for this workspace",
            blocked: {
              missing: "registered repo",
              why: "hire with repo requires register_repo first",
              do: "Call register_repo then hire_agent",
            },
          }, 403);
        }
      }
      // Model C ownership. Social is the lead by construction (§2); every other
      // department still requires the founder to say so.
      const leadFields = normalizeLeadFields({
        department_id: departmentId,
        outcome_owner: body.outcome_owner,
      });
      if (leadFields.outcome_owner) {
        /* A failed read here says "the seat is free" and writes a SECOND lead
         * for the department. The unique index behind it decides a race; it
         * does not decide this, because an unreadable table produces no
         * candidate at all and the insert looks legal. */
        const leadSeat = await readRows(sr.from("agents")
          .select("id, display_name, status, hire_phase, outcome_owner, leads_department_id")
          .eq("workspace_id", workspaceId)
          .eq("leads_department_id", leadFields.leads_department_id));
        if (leadSeat.error) {
          return json(readRefusal({
            reason: "agents_read_failed",
            fault: leadSeat.error,
            sentence: "The team could not be read, so nobody was hired — a second owner for one department is not recoverable.",
          }), 500);
        }
        const taken = refuseSecondLead(
          existingDepartmentLead(leadSeat.rows, leadFields.leads_department_id),
          leadFields.leads_department_id,
        );
        // 409, not 400: the payload is well-formed, the seat is occupied. The
        // unique index behind this is what decides a race; this is the sentence.
        if (taken) return json(taken, 409);
      }

      /* EMPLOYEES BEYOND THE PLAN, LAST BEFORE THE WRITE. Armed, on a Company
       * workspace, a hire past N is refused by name unless its seat is on the
       * subscription first — never silently free, never silently charged.
       * Dark (unarmed, free, founder): nothing read, nothing called. */
      const hireSeats = employeeSeatContext(sr, workspace, workspaceId, body);
      const hireSeatGate = await seatGateBeforeHire(hireSeats);
      if (hireSeatGate.kind === "refuse") return json(hireSeatGate.body, hireSeatGate.status);

      const { data: agent, error: hireErr, roster: hireRosterReport } = await insertAgentWithRoster(sr, workspaceId, {
        workspace_id: workspaceId,
        display_name: displayName,
        department_id: departmentId,
        role_title: roleTitle
          ?? (isSocialDepartment(departmentId) ? SOCIAL_ROLE_TITLE : null),
        executor_uri: executor,
        outcome_owner: leadFields.outcome_owner,
        leads_department_id: leadFields.leads_department_id,
        environment_id: environmentId,
        status: "active",
        // Identity only — never claim Working without a live mission/worker.
        hire_phase: "ready",
        primary_mission_goal: primaryMissionGoal,
        repo,
      }, hireRoster.columns);
      /* The seat went on and the employee did not: `seatPutBack` sets the
       * quantity back to what the rows say and the answer carries the outcome
       * — `charged: false` only when Stripe is read holding that, `null` and
       * a named reason when it could not be confirmed. `{}` unless billed. */
      if (isFreeSeatTaken(hireErr)) {
        const back = await seatPutBack(hireSeatGate, hireSeats);
        return json({ error: FREE_AGENT_CAP_SENTENCE, reason: "free_agent_cap", ...back }, 402);
      }
      if (hireErr || !agent) {
        const back = await seatPutBack(hireSeatGate, hireSeats);
        return json({ ...internalError(action, hireErr, "hire failed"), ...back }, 500);
      }
      /* A hire sent beside this one may have moved the count between the gate
       * and the write; set the quantity to what the rows say now, and say on
       * every answer below what this hire was billed (`{}` when dark). */
      const hireSeatAnswer = await seatAfterHire(hireSeatGate, hireSeats);

      /* THE BUNDLE — what makes a department's employee that department's.
       *
       * Until 2026-09-05 this action granted ZERO skills, and `employee_create`
       * — the action built to hire WITH a role template — had no caller in the
       * product. Everything downstream was already wired and never fed: the
       * grant rows reach the claim payload, the payload reaches the worker, and
       * `materializeSkills` writes each skill into the customer's own
       * `.claude/skills/<slug>/`, where their Claude Code reads it before it
       * works. So every department was the same generic employee, and the
       * department was a label on a row.
       *
       * ADDITIVE ON PURPOSE. `employee_create` stays exactly as it is; nothing
       * here reimplements its compensating rollback, because there is nothing
       * to roll back — the agent above is already written and stays written.
       * This composes the template with the same function that action uses and
       * grants the bundle beside it.
       *
       * A TEMPLATE IS OPTIONAL. A caller that sends none hires exactly as
       * before, byte for byte.
       *
       * AND A PARTIAL BUNDLE SAYS SO. If a skill cannot be created or granted
       * the employee is still hired — undoing a good hire over one instruction
       * is worse — but `skills_granted` and `skills_failed` go back in the
       * response, named. A worker carrying four of six skills must never be
       * told it carries six; the missing two are the ones it will be blamed for
       * not using. */
      let skillsGranted = 0;
      const skillsFailed: string[] = [];
      const grantedRows: Record<string, unknown>[] = [];
      if (body.template) {
        const planned = composeEmployeeTemplate(body.template, {
          display_name: displayName,
          /* The SLICED, GUARDED title — the one the agent row above carries.
           * Raw `body.role_title` here meant a title of 121+ characters was
           * stored cut and then refused by the template at 120, so the
           * employee was hired with no bundle over a length this handler had
           * already accepted. */
          role_title: roleTitle,
          department_id: departmentId,
          executor_uri: executor,
        });
        if (!planned.ok) {
          skillsFailed.push(`template: ${planned.error}`);
        } else {
          const hireNow = new Date().toISOString();
          const wanted = planned.plan.skills.map((sk) => sk.slug);
          /* A failed read is not "this company has none of these skills":
           * dropped, every skill in the bundle was inserted again beside the
           * one the user already has, retired ones included. Nothing is granted
           * instead, and the bundle report says why. */
          const { data: existingSkills, error: existingSkillsErr } = await sr.from("skills")
            .select("*").eq("workspace_id", workspaceId).in("slug", wanted);
          /* The database's sentence goes to the log, never into this list:
           * /formation prints every entry to the founder. */
          if (existingSkillsErr) {
            skillsFailed.push(
              `template: this company's skills could not be read — none were granted (${internalError(action, existingSkillsErr, "read failed").error})`,
            );
          }
          const bySlug = new Map(
            (existingSkills || []).map((r) => [String(r.slug), r as Record<string, unknown>]),
          );
          for (const sk of existingSkillsErr ? [] : planned.plan.skills) {
            let row = bySlug.get(sk.slug);
            /* REUSED, NEVER OVERWRITTEN — the same rule employee_create states:
             * a template is meant to be run twice, and the second Engineer must
             * not rewrite the instruction the first one is carrying. */
            if (row && String(row.status || "active") !== "active") {
              skillsFailed.push(`${sk.slug}: retired in this company`);
              continue;
            }
            if (!row) {
              const { data: made, error: mkErr } = await sr.from("skills").insert({
                workspace_id: workspaceId,
                slug: sk.slug,
                title: sk.title,
                trigger: sk.trigger,
                body: sk.body,
                status: "active",
                created_by: email || null,
                owner_email: workspace.owner_email || email || null,
                workspace_member_emails: members,
                acl_epoch: Number(workspace.acl_epoch) || 0,
                updated_at: hireNow,
              }).select("*").maybeSingle();
              if (mkErr || !made) {
                skillsFailed.push(`${sk.slug}: ${internalError(action, mkErr, "could not create").error}`);
                continue;
              }
              row = made as Record<string, unknown>;
            }
            /* The tenant boundary, asserted by name — the same guard
             * employee_create runs, for the same reason: the `.eq()` above
             * already made a foreign skill invisible, and this is what still
             * refuses if that is ever lost. */
            const tenancy = guardSkillGrantTenancy({
              workspaceId,
              skill: row,
              agent: agent as Record<string, unknown>,
            });
            if (!tenancy.ok) {
              skillsFailed.push(`${sk.slug}: ${tenancy.error}`);
              continue;
            }
            const { error: grantErr } = await sr.from("employee_skills").insert({
              workspace_id: workspaceId,
              agent_id: String(agent.id),
              skill_id: String(row.id),
              granted_by: email || null,
            });
            if (grantErr) {
              skillsFailed.push(`${sk.slug}: ${internalError(action, grantErr, "could not grant").error}`);
              continue;
            }
            skillsGranted += 1;
            grantedRows.push(row);
          }
          /* GRANTED IS NOT LANDED (audit F35). The worker writes the role
           * standard and only the task skills that fit its own budget
           * (`workerDiskSkills`); on 16 of the 18 shipped templates that is
           * two or three of five, and this answer said "Carrying 5". A grant
           * the worker will not write is named here the way a failed grant
           * is, and is not counted as carried. Predicted in grant order, which
           * is the order the claim reads them back. */
          const landing = new Set(
            workerDiskSkills(shapeClaimSkills(grantedRows as ClaimSkillRow[]).skills).carried.map((sk) => sk.slug),
          );
          for (const row of grantedRows) {
            if (landing.has(String(row.slug))) continue;
            skillsGranted -= 1;
            skillsFailed.push(`${row.slug}: ${NOT_CARRIED_TO_DISK}`);
          }
        }
      }

      /* WHAT THE BUNDLE DID, IN EVERY ANSWER THIS ACTION GIVES.
       *
       * The block above counted grants and named failures since 2026-09-05 and
       * no `return json(...)` carried either, so a founder could not tell a hire
       * that granted six skills from one that granted none — the exact failure
       * the comment above it promised to prevent ("A worker carrying four of six
       * skills must never be told it carries six"). The counters were written
       * eight times and read zero times.
       *
       * NULL IS NOT ZERO, and this is the whole reason it is an object rather
       * than two bare numbers. A hire that sent NO template did not grant zero
       * skills — nobody looked, and there was no bundle to grant. `0` would say
       * the bundle was attempted and came back empty, which is a different fact
       * and a worse one. §38 / honest-display: absent is not empty. The shape is
       * `_shared/verdict-evidence.ts:575`'s, which draws the same line for
       * `skills_granted_count`.
       *
       * IT IS SPREAD INTO ALL FIVE `ok: true` EXITS, not just the last one. Four
       * of them are the ordinary first-run states — this Mac offline, no goal, no
       * registered repo, no billing capacity — and a founder hitting any of them
       * is exactly the founder who needs to know whether the employee the user just
       * hired arrived carrying its department's standard of work. */
      /* The seat outcome rides in the same spread, for the same reason: every
       * `ok: true` exit is a hire that happened, and an armed one was billed. */
      /* The roster choice rides in the same spread, into every `ok: true`
       * exit: `stored: false` on a plane whose migration is not pushed. */
      const bundleReport = body.template
        ? { skills_granted: skillsGranted, skills_failed: skillsFailed, ...hireSeatAnswer, roster: hireRosterReport }
        : { skills_granted: null, skills_failed: null, ...hireSeatAnswer, roster: hireRosterReport };

      /* THE SAME TWO READS connection_health checks (dadc671) — and here they
       * dropped their error, so an unreadable table told the founder "This
       * Mac is offline — hire does not invent a queue" about a Mac that was
       * online. The agent row already exists at this point; the honest
       * answer is the hire, standing by, with the health said to be UNKNOWN
       * and nothing queued — not a refusal that hides a hire that happened. */
      const { data: hireEnvs, error: hireEnvsErr } = await sr
        .from("environments")
        .select("id, label, last_seen_at, tools")
        .eq("workspace_id", workspaceId)
        .is("archived_at", null)
        .order("last_seen_at", { ascending: false })
        .limit(20);
      const { data: hireRepoRows, error: hireRepoRowsErr } = await sr
        .from("repositories")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("status", "active");
      if (hireEnvsErr || hireRepoRowsErr) {
        return json({
          ok: true,
          agent,
          activity: "standing_by",
          hire_phase: "ready",
          first_work: null,
          first_work_decision: null,
          health: null,
          unknown: true,
          reason: "hire_health_read_failed",
          ...bundleReport,
          blocked: {
            missing: "connection health",
            why: "whether this machine is online and which repositories are registered could not be read — hire does not guess",
            do: "Retry in a moment: Instruct or start work once the company can be read again.",
          },
          next: "Employee hired standing_by — connection health could not be read, so nothing was queued.",
        });
      }
      const hireHealth = {
        workspace: buildSupabaseWorkspaceHealth(
          workspace,
          hireEnvs || [],
          (hireRepoRows || []).length,
        ),
      };
      /* Only a cli:// tool runs on their Mac — `morning` claims nothing else
       * (morning/lib/executor-ready.js). A Social hire's `social://publisher`
       * put on the machine queue burned a run and was released unrun, so a
       * non-cli executor is never a machine enqueue. */
      const firstWorkDecision = resolveHireFirstWork({
        executorUri: executor,
        cloudDispatched: !executor.startsWith("cli://"),
        connectionHealth: hireHealth,
      });

      let firstMission = null;
      const firstGoal = String(body.first_work_goal || body.primary_mission_goal || "").trim();
      const wantFirst = wantsHireFirstWork(body, firstGoal);
      if (wantFirst && firstWorkDecision.action === "connections") {
        return json({
          ok: true,
          agent,
          activity: "standing_by",
          hire_phase: "ready",
          first_work: null,
          first_work_decision: firstWorkDecision,
          ...bundleReport,
          blocked: {
            missing: "this machine",
            why: firstWorkDecision.reason === "cli_unlinked"
              ? "This machine is not connected — hire does not invent a queue"
              : "This machine is offline — hire does not invent a queue",
            do: "Connect this machine and keep it online, then Instruct or start work.",
          },
          next: "Employee hired standing_by — nothing is queued until this machine is online.",
        });
      }
      if (wantFirst && firstWorkDecision.action === "enqueue") {
        if (!firstGoal) {
          return json({
            ok: true,
            agent,
            activity: "standing_by",
            hire_phase: "ready",
            first_work: null,
            ...bundleReport,
            blocked: {
              missing: "first_work_goal",
              why: "enqueue_first_work requires an explicit goal — hire does not invent work",
              do: "Pass first_work_goal or call start_machine_mission / founder_instruct",
            },
            next: "Employee hired standing_by — pass first_work_goal to enqueue, or Instruct in Chat.",
          });
        }
        if (!repo) {
          const registered = await loadActiveRepositories(sr, workspaceId, "full_name, status");
          if (registered.error) {
            return json({
              ok: true,
              agent,
              activity: "standing_by",
              hire_phase: "ready",
              first_work: null,
              unknown: true,
              reason: "repositories_read_failed",
              ...bundleReport,
              blocked: {
                missing: "repository list",
                why: "the registered repositories could not be read — hire does not guess which one to work in",
                do: "Retry in a moment, or start_machine_mission with an explicit repo.",
              },
              next: "Employee hired standing_by — the repository list could not be read, so nothing was queued.",
            });
          }
          const resolved = resolveMachineRepo({
            agentRepo: agent.repo,
            registered: registered.rows,
          });
          if (!resolved) {
            return json({
              ok: true,
              agent,
              activity: "standing_by",
              hire_phase: "ready",
              first_work: null,
              ...bundleReport,
              blocked: {
                missing: "registered repo",
                why: "first work needs one owner/name repo",
                do: "Call register_repo then hire with repo, or start_machine_mission",
              },
              next: "Employee hired standing_by — first work not queued.",
            });
          }
          repo = resolved;
        }
        /* The hire stands either way; only the first work waits on their rule.
         * An unread rule is not "no rule", so nothing is queued then either. */
        const firstGate = await policyGateForStart(sr, workspaceId, {
          goal: firstGoal,
          target: doneWhen.verifier,
          department_id: agent.department_id,
          repo,
        });
        if (firstGate.unread || firstGate.held || firstGate.truncated) {
          if (firstGate.unread) logInternalError(action, firstGate.unread);
          return json({
            ok: true,
            agent,
            activity: "standing_by",
            hire_phase: "ready",
            first_work: null,
            ...bundleReport,
            ...(firstGate.unread
              ? {
                unknown: true,
                reason: "policies_read_failed",
                blocked: {
                  missing: "your rules",
                  why: "your rules could not be read — first work does not start past a rule it could not see",
                  do: "Retry in a moment, or start the work from People · Chat.",
                },
                next: "Employee hired standing_by — your rules could not be read, so nothing was queued.",
              }
              : firstGate.truncated
              ? {
                reason: "policies_truncated",
                blocked: POLICIES_TRUNCATED_BLOCK,
                next: `Employee hired standing_by — you have more than ${ACTIVE_RULES_CAP} active rules, so nothing was queued.`,
              }
              : {
                reason: "policy",
                policy_id: firstGate.held!.policy_id,
                question: firstGate.held!.question,
                blocked: {
                  missing: "founder judgment",
                  why: "A rule you wrote asks you before this work starts.",
                  do: "Change or retire the rule in Setup · Policies, then start the work again.",
                },
                next: "Employee hired standing_by — your rule held the first work.",
              }),
          });
        }
        /* The run is reserved and handed back by `withReservedRun` (register
         * W2): kept once the first-work mission row exists (`spend`), handed
         * back when the mission was already queued (`existingFirst`, `raced`),
         * on a failed insert, AND on a throw — which none of the three
         * hand-written releases covered. Behaviour on every answered path is
         * what it was. The body answers the insert's error rather than the
         * 500, so the release runs before the 500 is logged, as it did. */
        const firstRun = await withReservedRun(sr, workspaceId, `${action}.first_work`, async (run) => {
          const firstDedupe = `hire:${agent.id}:first`;
          const { data: existingFirst } = await sr
            .from("missions")
            .select("id, goal, done_when")
            .eq("workspace_id", workspaceId)
            .eq("dedupe_key", firstDedupe)
            .maybeSingle();
          if (existingFirst) {
            return {
              queued: {
                mission_id: existingFirst.id,
                goal: existingFirst.goal || firstGoal,
                done_when: existingFirst.done_when || doneWhen.verifier,
                idempotent: true,
              },
              insErr: null,
            };
          }
          const { data: mission, error: insErr } = await sr.from("missions").insert({
            workspace_id: workspaceId,
            agent_id: agent.id,
            environment_id: environmentId,
            source: "cli",
            kind: MACHINE_QUEUE_KIND,
            status: "running",
            title: sliceChars(firstGoal, 120),
            goal: sliceChars(firstGoal, 4000),
            repo,
            executor,
            done_when: doneWhen.verifier,
            /* The typed bar a founder gave at hire travels with the first work,
               for the same reason it travels from start_machine_mission: the
               name alone would grade something else. */
            done_when_typed: doneWhen.typed ?? null,
            dedupe_key: firstDedupe,
            summary: "Queued as hire first-work",
          }).select("*").maybeSingle();
          if (insErr || !mission) {
            if (isUniqueDedupeViolation(insErr)) {
              const { data: raced } = await sr
                .from("missions")
                .select("id, goal, done_when")
                .eq("workspace_id", workspaceId)
                .eq("dedupe_key", firstDedupe)
                .maybeSingle();
              if (raced) {
                return {
                  queued: {
                    mission_id: raced.id,
                    goal: raced.goal || firstGoal,
                    done_when: raced.done_when || doneWhen.verifier,
                    idempotent: true,
                  },
                  insErr: null,
                };
              }
            }
            return { queued: null, insErr };
          }
          run.spend();
          return {
            queued: { mission_id: mission.id, goal: firstGoal, done_when: doneWhen.verifier },
            insErr: null,
          };
        });
        /* One answer for both refusals, as before: the hire stands, the first
         * work is not queued. */
        if (firstRun.status !== "ran") {
          return json({
            ok: true,
            agent,
            activity: "standing_by",
            hire_phase: "ready",
            first_work: null,
            ...bundleReport,
            blocked: {
              missing: "billing capacity",
              why: "run reserve refused for first work",
              do: "Check workspaces.plan / runs_limit",
            },
            next: "Employee hired standing_by — first work not queued.",
          });
        }
        if (!firstRun.value.queued) {
          /* The employee IS hired here and an armed hire was billed; this
           * answer says so too. `{}` when dark. */
          return json({ ...internalError(action, firstRun.value.insErr, "first-work enqueue failed"), ...hireSeatAnswer }, 500);
        }
        firstMission = firstRun.value.queued;
      }

      return json({
        ok: true,
        agent,
        activity: "standing_by",
        hire_phase: "ready",
        first_work: firstMission,
        first_work_decision: firstWorkDecision,
        ...bundleReport,
        next: firstMission
          ? "First work queued — keep this machine online; do not claim Working until it is claimed."
          : "Instruct them in People · Chat, or wait for the next tick.",
      });
    }

    /* ── Skills — the quality mechanism's inlet ──────────────────────────── *
     *
     * A skill is a durable instruction an employee carries into every mission.
     * `_shared/skills-edge.ts` has the full account; the short version is that
     * on 2026-08-30 four layers of transport existed — the two tables, the
     * claim join in `report/index.ts`, the shaping in `_shared/employee-claim.ts`
     * and morning's `materializeSkills` — and NOTHING in this repository could
     * create a row for any of them to carry. Every one of those layers moved an
     * empty list and reported success. These are the verbs that fill it.
     *
     * Three writes and one read. There is deliberately no delete: a verdict
     * written last week must stay able to answer which skills were in force
     * when the work was done, and a deleted row answers nothing.
     */

    if (action === "skills") {
      // Reading the company's instructions is member-wide; writing them is not.
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const { data: skillRows, error: skillsErr } = await sr.from("skills").select("*")
        .eq("workspace_id", workspaceId)
        .order("status", { ascending: true })
        .order("created_at", { ascending: false })
        .limit(SKILLS_LIST_CAP);
      if (skillsErr) return json({ ...internalError(action, skillsErr) }, 500);
      const rows = skillRows || [];
      /* Who carries what, in the same answer. A skill list with no grants beside
       * it cannot answer the one question the founder is actually asking —
       * whether anybody is carrying this — and a skill nobody carries reaches
       * nobody, which is the honest default the schema chose. */
      /* The `skills` read above IS checked; this one was not, so an unreadable
       * grants table rendered every skill as granted to nobody — an empty
       * roster presented as a measured fact, in the same return statement whose
       * `capped` flag exists to avoid exactly that.
       *
       * ONLY THE LISTED SKILLS' GRANTS. Read company-wide and cut at a limit,
       * grants on skills off the page used up the read and a carried skill on
       * it rendered as carried by nobody — the same lie by another road. */
      const listedIds = rows.map((row) => String(row.id));
      const { data: grantRows, error: grantsErr } = listedIds.length
        ? await sr.from("employee_skills")
          .select("skill_id, agent_id")
          .eq("workspace_id", workspaceId)
          .in("skill_id", listedIds)
          .limit(SKILL_GRANTS_READ_CAP)
        : { data: [], error: null };
      if (grantsErr) {
        return json({ ...internalError(action, grantsErr), reason: "employee_skills_read_failed" }, 500);
      }
      const carriedBy = new Map<string, string[]>();
      for (const grant of grantRows || []) {
        const key = String(grant.skill_id);
        const list = carriedBy.get(key) || [];
        list.push(String(grant.agent_id));
        carriedBy.set(key, list);
      }
      return json({
        ok: true,
        skills: rows.map((row) => ({
          ...publicSkillRow(row),
          label: skillLabel(row),
          granted_to: carriedBy.get(String(row.id)) || [],
        })),
        /* A cap that bit is said out loud. A page of fifty rendered as "that is
         * all of them" is the same lie as an unmeasured number. */
        capped: rows.length >= SKILLS_LIST_CAP,
        // …and the grants beside it: a cut roster is not "carried by nobody".
        grants_capped: (grantRows || []).length >= SKILL_GRANTS_READ_CAP,
      });
    }

    if (action === "skill_create") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      /* Every bound below is the CHECK constraint from
       * `20260827100000_skills.sql`, restated at the edge so the caller is told
       * WHICH field is wrong and by how much. Three of the refusals are
       * deliberate guards and are documented at their definition:
       * `reserved_slug` (the slug `employee` would overwrite who the worker is),
       * `body_too_long` (8001 chars is refused here, not as a constraint
       * violation), and `bad_slug` (on the far side of this wire a slug becomes
       * a directory name). */
      const composed = composeSkill({
        slug: body.slug,
        title: body.title,
        trigger: body.trigger,
        body: body.body,
      });
      if (!composed.ok) {
        return json({ error: composed.error, reason: composed.reason }, composed.status);
      }

      const { data: existing, error: existingErr } = await sr.from("skills").select("*")
        .eq("workspace_id", workspaceId).eq("slug", composed.row.slug).maybeSingle();
      if (existingErr) return json({ ...internalError(action, existingErr) }, 500);

      /* AN IDENTICAL RE-SAVE WRITES NOTHING. The `version` column's migration
       * (`20260830090000_a_skill_upsert_bumps_a_version.sql`) promises a bump
       * "when the instruction bytes change"; bumping over identical bytes would
       * let ACCEPTANCE-23 criterion 22's L3 ("the version rose after the ruling")
       * pass with nothing behind it. So an ACTIVE row with the same title,
       * trigger and body is answered from the row as read: no write, no version
       * bump, no `updated_at`. A RETIRED row never takes this path — re-creating
       * it is a revival and a real write (see `skillBytesUnchanged`).
       *
       * Because nothing is written, this path also does not refresh the row's
       * `owner_email` / `workspace_member_emails` / `acl_epoch`. That is
       * acceptable: those are base44 entity-ACL mirrors stamped only at write
       * time (member invites bump `workspaces.acl_epoch` and never re-stamp
       * child rows), no function on this plane reads them back, RLS on `skills`
       * is deny-all, and every real read is service_role scoped by
       * `workspace_id` (see the note in
       * `20260830103000_a_learning_the_founder_paid_for_has_somewhere_to_land.sql`).
       * An unchanged skill is as current as any other row nobody edited. */
      if (skillBytesUnchanged(existing, composed.row)) {
        const kept = existing as Record<string, unknown>;
        return json({
          ok: true,
          created: false,
          unchanged: true,
          skill: { ...publicSkillRow(kept), label: skillLabel(kept) },
          next: "Nothing changed — the title, trigger and instruction are identical, so nothing was written and the version stayed where it was.",
        });
      }

      /* UPSERT ON (workspace_id, slug) — the unique index the migration already
       * declares. Writing the same slug again with different bytes is an EDIT,
       * not a second skill: the founder rewrote the instruction and the employee
       * must carry the new one from its next claim. `version` is what makes that
       * legible after the fact — it is bumped here only because the identical
       * re-save returned above, so every write that reaches this point changed
       * something. Re-creating a RETIRED slug brings it back (and bumps) rather
       * than colliding with a row the founder can no longer see. */
      const nowIso = new Date().toISOString();
      const version = nextSkillVersion(existing);
      let saved: Record<string, unknown> | null = null;
      let saveErr: { message?: string; code?: string } | null = null;

      /* Two attempts, and the second one exists because `skills.version` is NOT
       * in the applied migration. Migrations are `migration-hand`'s file, not
       * this one's, so the write attempts the column and retries without it
       * when the deployment has not had the ALTER applied. Assuming the column
       * would make every skill_create fail on a plane one commit behind — which
       * is the exact class of failure this whole action exists to end. */
      for (const withVersion of [true, false]) {
        const patch: Record<string, unknown> = {
          title: composed.row.title,
          trigger: composed.row.trigger,
          body: composed.row.body,
          status: "active",
          retired_at: null,
          updated_at: nowIso,
          owner_email: workspace.owner_email || email || null,
          workspace_member_emails: members,
          acl_epoch: Number(workspace.acl_epoch) || 0,
        };
        if (withVersion) patch.version = version;
        if (existing?.id) {
          const { data, error } = await sr.from("skills").update(patch)
            .eq("id", String(existing.id)).eq("workspace_id", workspaceId)
            .select("*").maybeSingle();
          saved = (data || null) as Record<string, unknown> | null;
          saveErr = error;
        } else {
          const { data, error } = await sr.from("skills").insert({
            ...patch,
            workspace_id: workspaceId,
            slug: composed.row.slug,
            created_by: email || null,
          }).select("*").maybeSingle();
          saved = (data || null) as Record<string, unknown> | null;
          saveErr = error;
        }
        if (!saveErr) break;
        // Only a missing `version` column is retried. Any other write error is
        // reported under its own cause rather than blamed on the migration.
        if (!isMissingVersionColumn(saveErr)) break;
      }
      if (saveErr || !saved) {
        return json({ ...internalError(action, saveErr, "skill_create failed") }, 500);
      }

      /* REVIVING A RETIRED SLUG HANDS IT BACK TO WHOEVER USED TO CARRY IT.
       *
       * `skill_retire` does not remove the bindings (nothing in this handler
       * deletes — see the comment there), so re-creating a name that was
       * retired makes every one of those bindings live again on the next claim.
       * That is defensible and it must not be silent: the count is read back and
       * reported, so the founder learns that three employees just picked this up
       * from the same response that told them it was written. */
      let revived: number | null = null;
      /* Unread is a third answer, not zero: the bindings were never cut, so a
       * failed count must not tell their nobody carries it. */
      let revivalUnread = false;
      if (existing?.id && String(existing.status || "") === "retired") {
        const { data: revivedGrants, error: revivedErr } = await sr.from("employee_skills")
          .select("id").eq("skill_id", String(existing.id)).eq("workspace_id", workspaceId);
        revived = Array.isArray(revivedGrants) ? revivedGrants.length : null;
        if (revived == null) {
          revivalUnread = true;
          if (revivedErr) logInternalError(action, revivedErr);
        }
      }

      return json({
        ok: true,
        created: !existing?.id,
        skill: { ...publicSkillRow(saved), label: skillLabel(saved) },
        // Absent is not empty: omitted when it was not read, never rendered 0.
        ...(revived == null ? {} : { grants_revived: revived }),
        /* Written is not carried. Say so here rather than letting a green
         * response imply an employee got smarter. */
        next: revivalUnread
          ? "Back in force — whether employees already carried it could not be read; any who did pick it up on their next claim."
          : revived
          ? "Back in force — the employees who carried it before pick it up on their next claim."
          : "Grant it to an employee — a skill nobody carries reaches nobody.",
      });
    }

    if (action === "skill_grant") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const skillId = String(body.skill_id || "").trim();
      const agentId = String(body.agent_id || "").trim();
      if (!skillId) return json({ error: "skill_id is required" }, 400);
      if (!agentId) return json({ error: "agent_id is required" }, 400);

      /* BOTH ROWS ARE LOADED INSIDE THIS WORKSPACE. A skill or an employee that
       * belongs to another company is invisible to these two queries and the
       * answer is 404 — the boundary is the query filter, first. */
      const skillRead = await readRow(sr.from("skills").select("*")
        .eq("id", skillId).eq("workspace_id", workspaceId).maybeSingle());
      if (skillRead.error) {
        return json(readRefusal({
          reason: "skill_read_failed",
          fault: skillRead.error,
          sentence: "That instruction could not be read, so nothing was granted.",
        }), 500);
      }
      const skillRow = skillRead.row;
      if (!skillRow) return json({ error: "skill not found in this workspace" }, 404);
      const grantAgentRead = await readRow(sr.from("agents").select("id, display_name, workspace_id")
        .eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle());
      if (grantAgentRead.error) {
        return json(readRefusal({
          reason: "agent_read_failed",
          fault: grantAgentRead.error,
          sentence: "That employee could not be read, so nothing was granted.",
        }), 500);
      }
      const grantAgent = grantAgentRead.row;
      if (!grantAgent) return json({ error: "agent not found in this workspace" }, 404);

      /* …and then again, by name. `guardSkillGrantTenancy` re-asserts exactly
       * what the two filters above already enforced, and it is not decoration:
       * a tenant boundary that exists only as a `.eq()` is one tidy-up away
       * from being gone, and this form of it can be graded with two plain
       * objects and no database. Binding company A's instruction to company B's
       * employee would put A's words in B's worker on its next claim. */
      const tenancy = guardSkillGrantTenancy({
        workspaceId,
        skill: skillRow,
        agent: grantAgent,
      });
      if (!tenancy.ok) {
        return json({ error: tenancy.error, reason: tenancy.reason }, tenancy.status);
      }

      /* Granting a retired skill grants nothing — `shapeClaimSkills` drops every
       * row whose status is not `active`, so the binding would be written, the
       * response would say ok, and the employee would carry nothing. Refusing
       * beats succeeding emptily. */
      if (String(skillRow.status || "active") !== "active") {
        return json({
          error: "That skill is retired. Create it again before granting it.",
        }, 409);
      }

      const { data: granted, error: grantErr } = await sr.from("employee_skills").insert({
        workspace_id: workspaceId,
        agent_id: agentId,
        skill_id: skillId,
        granted_by: email || null,
      }).select("*").maybeSingle();
      if (grantErr) {
        // The unique index (agent_id, skill_id) is the real guard against
        // pressing Grant twice — the same shape as social_slot_create.
        if (/duplicate|unique/i.test(grantErr.message || "")) {
          return json({
            ok: true,
            already: true,
            agent_id: agentId,
            skill: { ...publicSkillRow(skillRow), label: skillLabel(skillRow) },
            next: "Already carried — nothing changed.",
          });
        }
        return json({ ...internalError(action, grantErr) }, 500);
      }
      return json({
        ok: true,
        grant_id: granted?.id || null,
        agent_id: agentId,
        skill: { ...publicSkillRow(skillRow), label: skillLabel(skillRow) },
        /* The skills travel WITH the lease. A mission already running was handed
         * its skills when it claimed, and this one is not among them. */
        next: "Carried from this employee's next claim — work already running keeps the skills it started with.",
      });
    }

    if (action === "skill_retire") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const skillId = String(body.skill_id || "").trim();
      if (!skillId) return json({ error: "skill_id is required" }, 400);

      /* RETIRED, NEVER DELETED — the same rule the policy and slot surfaces
       * follow, and here it is load-bearing rather than tidy: a verdict written
       * last Tuesday has to stay able to answer which instructions were in force
       * when the work was done, and a deleted row answers nothing.
       *
       * This one update is what stops the instruction reaching anybody:
       * `shapeClaimSkills` drops any row whose status is not `active`, and
       * morning's `materializeSkills` then REMOVES the directory it wrote last
       * run, because the slug is no longer among the granted ones. Retiring
       * reaches the customer's disk on the next claim, not before. */
      const nowIso = new Date().toISOString();
      /* CAS on status: only active → retired. A second retire (a double
       * click, a retry, a second tab) must not move retired_at, or every
       * verdict between the two reads as done while the skill was in force. */
      const { data: retired, error: retireSkillErr } = await sr.from("skills")
        .update({ status: "retired", retired_at: nowIso, updated_at: nowIso })
        .eq("id", skillId).eq("workspace_id", workspaceId).eq("status", "active")
        .select("*").maybeSingle();
      if (retireSkillErr) return json({ ...internalError(action, retireSkillErr) }, 500);
      if (!retired) {
        const already = await readRow(sr.from("skills").select("*")
          .eq("id", skillId).eq("workspace_id", workspaceId).maybeSingle());
        if (already.error) return json({ ...internalError(action, already.error) }, 500);
        if (!already.row) return json({ error: "skill not found in this workspace" }, 404);
        return json({
          ok: true,
          already_retired: true,
          skill: { ...publicSkillRow(already.row), label: skillLabel(already.row) },
          note: "already retired — its retired_at stays the moment it first stopped being in force",
        });
      }

      /* THE BINDINGS ARE NOT REMOVED, AND THAT IS NOT AN OVERSIGHT.
       *
       * The first draft of this handler revoked by deleting the
       * `employee_skills` rows. `supabase/test/g0-leftovers.test.mjs:38`
       * refused it — a raw source scan asserting this whole file never issues a
       * row removal at all, so even naming the call in a comment trips it — and
       * the guard is right for the reason this action already carries:
       * nothing in this handler deletes, not a policy, not a fixed hour, not a
       * standing instruction, not a repository, and a verdict written last
       * Tuesday must stay able to answer which instructions were in force AND
       * WHO WAS CARRYING THEM. `employee_skills` is the only row that answers
       * the second half.
       *
       * The revocation is real without the removal: `shapeClaimSkills` drops
       * every row whose status is not `active`, so the update above is what
       * stops the instruction reaching anybody. The binding survives as
       * history, pointing at a skill that is no longer in force.
       *
       * THE ONE CONSEQUENCE, SAID OUT LOUD: creating this slug again revives
       * those same bindings, because they were never cut. `skill_create`
       * reports `grants_revived` when that happens, so an old name landing back
       * on the employees who used to carry it is stated, not discovered. */
      const { data: inertGrants } = await sr.from("employee_skills")
        .select("id").eq("skill_id", skillId).eq("workspace_id", workspaceId);

      return json({
        ok: true,
        skill: { ...publicSkillRow(retired), label: skillLabel(retired) },
        // Absent is not empty: a count we did not get back is omitted, never 0.
        ...(Array.isArray(inertGrants) ? { grants_now_inert: inertGrants.length } : {}),
        kept: "The skill and its bindings stay on the record — work already done keeps its reason.",
        next: "Removed from each employee's repository on their next claim.",
      });
    }

    /* ── employee_create ─────────────────────────────────────────────────── *
     *
     * CRITERION 7 of `docs/ACCEPTANCE-23.md`, which read:
     *
     *     7 · Create employee — `employee_create` from role template →
     *         agents row + skill bundle granted.
     *         Decider: (action not built). State: NOT MET.
     *
     * IT IS A COMPOSITION, NOT A NEW MECHANISM. Every write below is one an
     * existing action already makes, in the order the plan named:
     *
     *     skill_create(the role's standard) → skill_create(each task skill)
     *       → hire_agent(identity + role)   → skill_grant(agent, each slug)
     *       → schedule_create(goal, cadence, done_when ∈ vocabulary)
     *
     * and every validator is imported from where that action already keeps it:
     * `composeSkill` (slug expression, reserved `employee`, the 8,000-char
     * body), `composeScheduleRow` (timezone, weekday, hour, goal length),
     * `doneWhenGate` (the vocabulary — the same call `schedule_create` makes,
     * not a copy of it), `guardSkillGrantTenancy` (the tenant boundary on a
     * grant), `KNOWN_EXECUTORS` and `refuseBlockedExecutor` (the tools), and
     * the free-plan cap in the words `hire_agent` already uses.
     *
     * WHAT THIS ACTION DELIBERATELY DOES NOT DO, so the surface stays the size
     * of the criterion: it enqueues no first mission (`hire_agent`'s
     * `first_work_goal` fork is not reproduced — that is billing and repo
     * resolution, and criterion 7 asks for an employee, not a run), it takes no
     * `outcome_owner` beyond what the department itself implies, and it writes
     * no `employee_definitions` row: that table has no reader
     * (20260901103000 says so in its own header), and a write nobody reads is
     * dead weight by that migration's own rule.
     *
     * ── THE PART TO READ BEFORE TRUSTING THE WORD "ATOMIC" ──────────────────
     *
     * There is no transaction here and this handler does not pretend otherwise.
     * PostgREST commits every `.insert()` on its own. The guarantee this plane
     * can actually make is narrower, and `_shared/employee-template.ts` states
     * it in full:
     *
     *     NO FAILURE PATH LEAVES AN EMPLOYEE THAT ANY READER ON THIS PLANE
     *     COUNTS AS HIRED. Some rows may survive. None of them is an employee.
     *
     * bought two ways. First, everything is VALIDATED before anything is
     * written, so the only failures left after the first write are database
     * faults. Second, the agent is inserted `archived`/`provisioning` and is
     * flipped to `active`/`ready` in ONE single-row update that is the LAST
     * write of the whole action — the commit marker. Every liveness reader on
     * this plane keys on `status !== "archived"`, so an interrupted create
     * leaves a row all of them already refuse.
     *
     * When a write does fail, `compensationPlan` neutralises what landed and
     * the response says `rolled_back`. When the compensating pass itself fails,
     * the response says so and names the rows — never `ok`. A green answer over
     * half an employee is the one outcome criterion 7 is worse off for.
     */
    if (action === "employee_create") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);

      /* ── 1 · VALIDATE THE WHOLE TEMPLATE. WRITE NOTHING. ─────────────────
       * The role template arrives in the body rather than out of a
       * `role_templates` table, because there is no such table and
       * `supabase/migrations/` is not this lane's to add one to. The exact
       * table this would read instead is specified at the bottom of
       * `_shared/employee-template.ts`. */
      const planned = composeEmployeeTemplate(body.template, {
        display_name: body.display_name,
        role_title: body.role_title,
        department_id: body.department_id,
        executor_uri: body.executor_uri,
        primary_mission_goal: body.primary_mission_goal,
      });
      if (!planned.ok) {
        return json({
          error: planned.error,
          reason: planned.reason,
          // Absent is not empty: omitted when the envelope itself was wrong.
          ...(planned.at ? { at: planned.at } : {}),
        }, planned.status);
      }
      const plan = planned.plan;

      /* THE VOCABULARY GATE, CALLED — not reimplemented. A typo'd verifier is
       * refused here with the accepted list, exactly as `schedule_create`
       * refuses it, so the founder hears "no" once at the keyboard instead of
       * spending every future occurrence as blocked. */
      let employeeSchedule: Record<string, unknown> | null = null;
      if (plan.schedule) {
        const templateDw = doneWhenGate(plan.schedule.done_when);
        if (templateDw.error) return templateDw.error;
        /* The same refusal `schedule_create` makes, for the same reason: this
         * template becomes a `scheduled_instructions` row, whose `done_when` is
         * text with nowhere to keep a path or a pattern. Keeping the verifier
         * name and dropping them would grade nothing, every time the schedule
         * fired. Found by review, 2026-09-17, alongside three other call sites
         * that dropped them silently. */
        if (templateDw.typed) {
          return json({
            error: "a hired employee's standing schedule cannot carry a parameterised bar yet",
            reason: "typed_done_when_not_on_schedules",
            blocked: {
              missing: "somewhere to keep the bar's parameters on a schedule",
              why: "scheduled_instructions stores done_when as a verifier name; the path and pattern have no column there",
              do: "Name one of the suite verifiers for the schedule, or start the work with start_machine_mission, "
                + "which does carry a parameterised bar.",
            },
          }, 400);
        }
        employeeSchedule = { ...plan.schedule, done_when: templateDw.verifier };
      }

      /* The roster agent the user runs as — the same check `hire_agent` makes, at
       * the same point: before anything is written. */
      const employeeRoster = resolveHireRoster(body.roster_slug, {
        department_id: plan.department_id,
        role_title: plan.role_title
          || (isSocialDepartment(plan.department_id) ? SOCIAL_ROLE_TITLE : null),
      });
      if (!employeeRoster.ok) return json(employeeRoster.body, employeeRoster.status);

      const employeeExecutor = plan.executor_uri
        || defaultExecutorForDepartment(plan.department_id);
      const employeeBlocked = refuseBlockedExecutor(employeeExecutor);
      if (employeeBlocked) return json({ error: employeeBlocked.error }, 400);
      if (!KNOWN_EXECUTORS.has(employeeExecutor) && !employeeExecutor.startsWith("agent://")) {
        return json({
          error: "unknown executor — hire refuses unverified tools",
          accepted: [...KNOWN_EXECUTORS],
        }, 400);
      }

      const employeeEnvId = body.environment_id ? String(body.environment_id) : null;
      if (employeeEnvId) {
        /* Unread, not this company's, or archived — see requireListedEnvironment. */
        const envRefused = await requireListedEnvironment(sr, workspaceId, employeeEnvId,
          "That machine could not be read, so nobody was hired.");
        if (envRefused) return json(envRefused.body, envRefused.status);
      }

      const employeeRepo = body.repo ? normalizeRepoFullName(body.repo) : null;
      if (body.repo && !employeeRepo) {
        return json({ error: "repo must look like owner/name" }, 400);
      }
      if (employeeRepo) {
        const repoCheck = await readRow(sr.from("repositories").select("id, full_name")
          .eq("workspace_id", workspaceId).eq("full_name", employeeRepo)
          .eq("status", "active").maybeSingle());
        if (repoCheck.error) {
          return json(readRefusal({
            reason: "repository_read_failed",
            fault: repoCheck.error,
            sentence: "The registered repositories could not be read, so nobody was hired.",
          }), 500);
        }
        if (!repoCheck.row) {
          return json({
            error: "repository not registered for this workspace",
            blocked: {
              missing: "registered repo",
              why: "employee_create with repo requires register_repo first",
              do: "Call register_repo then employee_create",
            },
          }, 403);
        }
      }

      /* The paid gate, in the same words and under the same code `hire_agent`
       * uses. A factory that could put a second employee on a free plan would
       * be a way around the thing the product sells. */
      const employeeOnFreePlan = isFreePlan(workspace);
      if (employeeOnFreePlan) {
        /* Same gate, same failure: see hire_agent. A factory that could put a
         * second employee on a free plan BECAUSE a read blinked is a way
         * around the thing the product sells. */
        const employeeCapRead = await readRows(sr.from("agents")
          .select("id, status, hire_phase")
          .eq("workspace_id", workspaceId));
        if (employeeCapRead.error) {
          return json(readRefusal({
            reason: "free_plan_check_unreadable",
            fault: employeeCapRead.error,
            sentence: "The team could not be read, so nobody was hired. Nothing was charged.",
          }), 500);
        }
        const seatTaken = freeSeatRefusal(employeeCapRead.rows);
        if (seatTaken) return json(seatTaken, 402);
      }

      const employeeLead = normalizeLeadFields({
        department_id: plan.department_id,
        outcome_owner: body.outcome_owner,
      });
      if (employeeLead.outcome_owner) {
        const employeeLeadSeat = await readRows(sr.from("agents")
          .select("id, display_name, status, hire_phase, outcome_owner, leads_department_id")
          .eq("workspace_id", workspaceId)
          .eq("leads_department_id", employeeLead.leads_department_id));
        if (employeeLeadSeat.error) {
          return json(readRefusal({
            reason: "agents_read_failed",
            fault: employeeLeadSeat.error,
            sentence: "The team could not be read, so nobody was hired — a second owner for one department is not recoverable.",
          }), 500);
        }
        const seatTaken = refuseSecondLead(
          existingDepartmentLead(employeeLeadSeat.rows, employeeLead.leads_department_id),
          employeeLead.leads_department_id,
        );
        if (seatTaken) return json(seatTaken, 409);
      }

      /* ── 2 · RESOLVE EVERY SLUG INSIDE THIS WORKSPACE, AND ONLY THIS ONE ──
       *
       * THIS QUERY IS THE CROSS-WORKSPACE REFUSAL. A template names skills by
       * SLUG and never by id, and the lookup is scoped by `workspace_id`, so a
       * slug that exists in another company is invisible here: the factory
       * creates this company's own row instead of binding to a stranger's. A
       * template CANNOT reach another tenant's instruction, because there is no
       * field in which to name one. `guardSkillGrantTenancy` then re-asserts
       * the same invariant per grant below — the second assertion exists for
       * the day someone simplifies this `.eq()` away, which is exactly how a
       * tenant boundary is usually lost. */
      const templateSlugs = plan.skills.map((s) => s.slug);
      const { data: existingSkillRows, error: slugLookupErr } = await sr.from("skills")
        .select("*")
        .eq("workspace_id", workspaceId)
        .in("slug", templateSlugs);
      if (slugLookupErr) return json({ ...internalError(action, slugLookupErr) }, 500);
      const skillBySlug = new Map<string, Record<string, unknown>>();
      for (const row of existingSkillRows || []) {
        skillBySlug.set(String(row.slug), row as Record<string, unknown>);
      }

      /* A RETIRED SLUG IS REFUSED RATHER THAN REVIVED.
       *
       * `skill_create` upserts, so writing this slug again would bring it back
       * — and `skill_retire` never cuts the bindings, so reviving it re-grants
       * it to every employee that used to carry it. `skill_create` reports that
       * as `grants_revived` because a founder pressing Create chose it. A
       * FACTORY must not make that choice on their behalf: hiring one Engineer
       * would silently hand an old instruction back to three other people. */
      for (const s of plan.skills) {
        const found = skillBySlug.get(s.slug);
        if (found && String(found.status || "active") !== "active") {
          return json({
            error:
              `"${s.slug}" already exists in this company and is retired. Creating an employee will not `
              + "bring it back, because reviving a retired skill also re-grants it to everyone who used to "
              + "carry it. Call skill_create for that slug first if that is what you want.",
            reason: "skill_retired",
            at: `template.skills:${s.slug}`,
          }, 409);
        }
      }

      /* EMPLOYEES BEYOND THE PLAN — after every refusal that writes nothing
       * and BEFORE the first row, so a seat refusal leaves nothing to roll
       * back and keeps its own reason, and no early `return` above can leave
       * a seat billed for an employee who was never made. From here every
       * failure goes through `undoAndRefuse`, which puts the seat back; the
       * flip at 3e re-syncs to the rows. */
      const employeeSeats = employeeSeatContext(sr, workspace, workspaceId, body);
      const employeeSeatGate = await seatGateBeforeHire(employeeSeats);
      if (employeeSeatGate.kind === "refuse") return json(employeeSeatGate.body, employeeSeatGate.status);

      /* ── 3 · WRITE. Every failure from here jumps to the compensating pass. ─ */
      const employeeNow = new Date().toISOString();
      const written: WrittenRows = { createdSkillIds: [], grantIds: [], agentId: null, scheduleId: null };
      const skillsCreated: Record<string, unknown>[] = [];
      const skillsReused: Record<string, unknown>[] = [];

      /* The compensating pass, and the only thing that may follow a failed
       * write. It never removes a row — nothing in this handler does
       * (`supabase/test/g0-leftovers.test.mjs`) — and when it cannot finish it
       * says so instead of answering ok. */
      const undoAndRefuse = async (
        failedAt: string,
        message: string,
        status: number,
      ): Promise<Response> => {
        const compensation = compensationPlan(written, new Date().toISOString());
        const neutralised: CompensationOp[] = [];
        const unrepaired: { table: string; id: string; error: string }[] = [];
        for (const op of compensation.ops) {
          const { error: undoErr } = await sr.from(op.table).update(op.patch)
            .eq("id", op.id).eq("workspace_id", workspaceId);
          if (undoErr) unrepaired.push({ table: op.table, id: op.id, error: internalError(action, undoErr, "the undo could not be written").error });
          else neutralised.push(op);
        }
        /* THE SEAT, AFTER THE ROWS. Put back from what the rows say once the
         * compensation has archived the employee: a `hire_commit` that failed
         * after the flip landed leaves the row live until the line above, and
         * a put-back read before it would count this employee and keep the
         * seat. `{}` unless the gate billed; otherwise `charged` false only
         * when Stripe is read holding the team's number. */
        const seatBack = await seatPutBack(employeeSeatGate, employeeSeats);
        if (unrepaired.length) {
          /* THE HONEST WORST CASE. The write failed AND the undo failed, so
           * rows this call made are still standing. The agent may still be
           * `archived`/`provisioning` — not live, because that is how it was
           * born — but this response must not imply the company is clean.
           * An agent row left standing may be the live one the seat was
           * put back FOR, so then nothing about the charge is claimed. */
          const agentLeft = unrepaired.some((u) => u.table === "agents");
          const seatSaid = "charged" in seatBack && agentLeft ? { ...seatBack, charged: null } : seatBack;
          return json({
            ok: false,
            error: `${message} — and the rollback could not finish.`,
            reason: "employee_create_rollback_incomplete",
            rolled_back: false,
            failed_at: failedAt,
            neutralised: neutralised.map((op) => ({ table: op.table, id: op.id })),
            unrepaired,
            left_in_place: compensation.left_in_place,
            ...seatSaid,
            blocked: {
              missing: "a clean workspace",
              why: "employee_create could not undo what it had already written; those rows are still there",
              do: "Archive the employee and deactivate the schedule named in `unrepaired` by hand, then try again",
            },
          }, 500);
        }
        if (!seatPutBackConfirmed(seatBack)) {
          /* Every row is undone, and the seat this call put on the Company
           * subscription could not be confirmed off it. Not rolled back: the
           * bill may still carry an employee nobody has. */
          return json({
            ok: false,
            error: `${message} — and the extra employee could not be confirmed as taken off the Company subscription.`,
            reason: "employee_create_rollback_incomplete",
            rolled_back: false,
            failed_at: failedAt,
            neutralised: neutralised.map((op) => ({ table: op.table, id: op.id, why: op.why })),
            unrepaired: [],
            left_in_place: compensation.left_in_place,
            ...seatBack,
            blocked: {
              missing: "the subscription put back",
              why: "Stripe did not confirm the employee count after this hire was undone",
              /* Settings has no Billing tab (General, Profile, Connections,
               * Plan, Team) and no screen compares the subscription with the
               * team; Plan's "Manage subscription" opens Stripe's own page,
               * which shows the quantity it bills. */
              do: "Compare the employee count on the subscription with your team: Settings → Plan → Manage subscription opens it in Stripe. Any next hire or dismiss sets it from the team again.",
            },
          }, 500);
        }
        return json({
          ok: false,
          ...seatBack,
          error: message,
          reason: "employee_create_rolled_back",
          rolled_back: true,
          failed_at: failedAt,
          /* What was undone, and what could not be. `employee_skills` rows
           * cannot be removed by this handler and are inert rather than gone —
           * said out loud, because a rollback that quietly leaves rows is the
           * same lie as a green over a half-made employee. */
          neutralised: neutralised.map((op) => ({ table: op.table, id: op.id, why: op.why })),
          left_in_place: compensation.left_in_place,
          next: "Nothing in this company counts that employee as hired. Fix the cause and call employee_create again.",
        }, status);
      };

      // 3a — the standard of work first, then each task skill.
      for (const s of plan.skills) {
        const found = skillBySlug.get(s.slug);
        if (found?.id) {
          /* REUSED, NEVER OVERWRITTEN. A template is meant to be run twice, and
           * the second Engineer must not rewrite the instruction the first one
           * is carrying. The employee gets the COMPANY'S current version of
           * this skill, which may differ from the template's text — reported,
           * not hidden. */
          skillsReused.push(found);
          continue;
        }
        const { data: newSkill, error: newSkillErr } = await sr.from("skills").insert({
          workspace_id: workspaceId,
          slug: s.slug,
          title: s.title,
          trigger: s.trigger,
          body: s.body,
          status: "active",
          created_by: email || null,
          owner_email: workspace.owner_email || email || null,
          workspace_member_emails: members,
          acl_epoch: Number(workspace.acl_epoch) || 0,
          updated_at: employeeNow,
        }).select("*").maybeSingle();
        if (newSkillErr || !newSkill) {
          return await undoAndRefuse(
            `skill_create:${s.slug}`,
            internalError(action, newSkillErr, `could not write the skill "${s.slug}"`).error,
            500,
          );
        }
        (written.createdSkillIds as string[]).push(String(newSkill.id));
        skillsCreated.push(newSkill as Record<string, unknown>);
      }

      /* 3b — THE EMPLOYEE, BORN NOT-LIVE.
       *
       * `archived`/`provisioning` is the commit-marker pattern: every liveness
       * reader on this plane (teamFromAgents, activeHireableAgents, the free
       * cap above, the chat gate, the social lead gate) keys on
       * `status !== "archived"`, so until the flip at 3e this row is an
       * employee to nobody. `provisioning` is a word no reader knows, which is
       * why it is paired with a status every reader does. */
      const { data: newAgent, error: newAgentErr, roster: employeeRosterReport } = await insertAgentWithRoster(sr, workspaceId, {
        workspace_id: workspaceId,
        display_name: plan.display_name,
        department_id: plan.department_id,
        role_title: plan.role_title
          || (isSocialDepartment(plan.department_id) ? SOCIAL_ROLE_TITLE : null),
        executor_uri: employeeExecutor,
        outcome_owner: employeeLead.outcome_owner,
        leads_department_id: employeeLead.leads_department_id,
        environment_id: employeeEnvId,
        status: "archived",
        hire_phase: "provisioning",
        primary_mission_goal: plan.primary_mission_goal,
        repo: employeeRepo,
      }, employeeRoster.columns);
      if (newAgentErr || !newAgent) {
        return await undoAndRefuse(
          "hire_agent",
          internalError(action, newAgentErr, "could not write the employee").error,
          500,
        );
      }
      written.agentId = String(newAgent.id);

      // 3c — the bundle.
      for (const row of [...skillsCreated, ...skillsReused]) {
        /* THE SECOND ASSERTION OF THE TENANT BOUNDARY. The `.eq()` at step 2
         * already made a foreign skill invisible and the agent was inserted
         * into this workspace a moment ago. This is what still refuses if
         * either of those is ever lost — and it is the form of the boundary a
         * unit test can drive with two plain objects. */
        const bundleTenancy = guardSkillGrantTenancy({
          workspaceId,
          skill: row,
          agent: newAgent as Record<string, unknown>,
        });
        if (!bundleTenancy.ok) {
          return await undoAndRefuse(
            `skill_grant:${String(row.slug)}`,
            bundleTenancy.error,
            bundleTenancy.status,
          );
        }
        const { data: grantRow, error: grantWriteErr } = await sr.from("employee_skills").insert({
          workspace_id: workspaceId,
          agent_id: String(newAgent.id),
          skill_id: String(row.id),
          granted_by: email || null,
        }).select("*").maybeSingle();
        if (grantWriteErr || !grantRow) {
          return await undoAndRefuse(
            `skill_grant:${String(row.slug)}`,
            internalError(action, grantWriteErr, `could not grant "${String(row.slug)}"`).error,
            500,
          );
        }
        (written.grantIds as string[]).push(String(grantRow.id));
      }

      // 3d — the rhythm, if the template named one.
      let employeeScheduleRow: Record<string, unknown> | null = null;
      if (employeeSchedule) {
        const { data: schedRow, error: schedWriteErr } = await sr
          .from("scheduled_instructions").insert({
            ...employeeSchedule,
            agent_id: String(newAgent.id),
            repo: employeeSchedule.repo || employeeRepo,
            executor: employeeSchedule.executor || employeeExecutor,
            workspace_id: workspaceId,
            next_due_at: nextDueAtIso(employeeSchedule, employeeNow),
            created_by: auth.userId || null,
          }).select("*").maybeSingle();
        if (schedWriteErr || !schedRow) {
          return await undoAndRefuse(
            "schedule_create",
            internalError(action, schedWriteErr, "could not write the standing instruction").error,
            500,
          );
        }
        written.scheduleId = String(schedRow.id);
        employeeScheduleRow = schedRow as Record<string, unknown>;
      }

      /* 3d½ — THE PAID GATE, ASKED AGAIN, IMMEDIATELY BEFORE THE FLIP.
       *
       * THIS REPAIRS A HOLE THE COMMIT MARKER ITSELF OPENED, and it is here for
       * that reason rather than as belt and braces. Because the row is inserted
       * `archived`, it does not count toward the free cap while this action is
       * mid-flight — so a `hire_agent` (or a second `employee_create`) landing
       * during the bundle writes would see a free workspace with zero live
       * employees and add one. Both would then be live. The window `hire_agent`
       * has is the gap between its own count and its own insert; without this
       * line, the window here would be the whole bundle.
       *
       * IT DOES NOT CLOSE THE RACE AND MUST NOT BE READ AS DOING SO. Nothing at
       * the Edge can: two callers can both pass this check and both flip. The
       * close is a partial unique index or a `reserve_agent_slot` RPC in
       * `supabase/migrations/`, the way `reserve_mission_run` already does it
       * for runs — another lane's file, named here so the gap is on the record.
       * What this does buy is that the window is no WIDER than the one the
       * hand-hire has always had, and a slot taken while the bundle was being
       * written is refused with the founder's own words instead of quietly
       * becoming a second employee on a plan that sells one. */
      if (employeeOnFreePlan) {
        /* THIS CHECK FAILED OPEN. With the error dropped an unreadable
         * `agents` table looked like a company with nobody in it, `takenNow`
         * was empty, and a free workspace got its second employee — on a plan
         * that sells one. Unknown is not "the slot is free". */
        const liveNowRead = await readRows(sr.from("agents")
          .select("id, status, hire_phase")
          .eq("workspace_id", workspaceId));
        if (liveNowRead.error) {
          return await undoAndRefuse(
            "free_plan_check_unreadable",
            "The team could not be read, so this hire was not completed. Nothing was charged and nothing was left half-made.",
            500,
          );
        }
        if (freeSeatRefusal(liveNowRead.rows, newAgent.id)) {
          return await undoAndRefuse("free_plan_slot_taken_while_provisioning", FREE_AGENT_CAP_SENTENCE, 402);
        }
      }

      /* 3e — THE COMMIT. One row, two columns, and nothing follows it.
       * Before this update the employee is invisible to every reader; after it
       * the whole bundle is already in place. This is the closest thing to an
       * atomic boundary this plane can offer without a plpgsql function, and
       * the exact function that WOULD offer one is specified in
       * `_shared/employee-template.ts`. */
      const { data: liveAgent, error: liveErr } = await sr.from("agents").update({
        status: "active",
        hire_phase: "ready",
        updated_at: new Date().toISOString(),
      }).eq("id", String(newAgent.id)).eq("workspace_id", workspaceId)
        .select("*").maybeSingle();
      if (isFreeSeatTaken(liveErr)) {
        return await undoAndRefuse("free_plan_slot_taken_while_provisioning", FREE_AGENT_CAP_SENTENCE, 402);
      }
      if (liveErr || !liveAgent) {
        return await undoAndRefuse(
          "hire_commit",
          internalError(action, liveErr, "the employee could not be made live").error,
          500,
        );
      }
      /* Live now: set the quantity to what the rows say (a hire beside this
       * one may have moved it) and say what this employee was billed. `{}`
       * when dark, so that answer is what it was. */
      const employeeSeatAnswer = await seatAfterHire(employeeSeatGate, employeeSeats);

      return json({
        ok: true,
        employee: liveAgent,
        role: plan.role,
        roster: employeeRosterReport,
        /* Which skills this call WROTE and which it found already here. They
         * are different facts and a founder needs both: a reused skill carries
         * the company's current text, not the template's. */
        skills_created: skillsCreated.map((row) => ({
          ...publicSkillRow(row),
          label: skillLabel(row),
        })),
        skills_reused: skillsReused.map((row) => ({
          ...publicSkillRow(row),
          label: skillLabel(row),
        })),
        grants: (written.grantIds as string[]).length,
        schedule: employeeScheduleRow
          ? { ...employeeScheduleRow, label: scheduleLabel(employeeScheduleRow) }
          : null,
        /* The bundle as a size, because "granted" is a number of bytes that has
         * to fit through a claim — see `shapeClaimSkills`. */
        bundle: {
          skills: plan.skills.length,
          chars: plan.bundle_chars,
          /* Granted, and not written to the employee's disk by the worker's
           * task-skill budget (audit F35) — named, in grant order, never only
           * counted. Empty when every granted skill lands. */
          not_carried: workerDiskSkills(
            shapeClaimSkills([...skillsCreated, ...skillsReused] as ClaimSkillRow[]).skills,
          ).notCarried,
          not_carried_reason: NOT_CARRIED_TO_DISK,
        },
        ...(skillsReused.length
          ? {
            reused_note:
              "Reused skills carry this company's current text, which may differ from the template's.",
          }
          : {}),
        ...employeeSeatAnswer,
        next: "Carried from this employee's first claim — a granted skill reaches the machine, not the browser.",
      });
    }

    /* ── Social calendar ────────────────────────────────────────────────── *
     *
     * docs/SOCIAL-SUPER-AGENT.md §5. There is no approve action here and there
     * will not be one: writing a time IS the founder's yes (§4), so the only
     * verbs are create, list, and move.
     */
    /* ── fixed hours ────────────────────────────────────────────────────── *
     *
     * A slot is a recurring TIME and never a post. §13 forbids auto-generated
     * content calendars; this generates no content. It answers one question —
     * which hour does the next thing the user writes go into.
     */
    if (action === "social_slots") {
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const { data, error: listErr } = await sr.from("social_slot").select("*")
        .eq("workspace_id", workspaceId)
        .order("weekday", { ascending: true })
        .order("hour", { ascending: true });
      if (listErr) {
        return json({ ...internalError(action, listErr), reason: "social_slots_read_failed" }, 500);
      }
      return json({
        ok: true,
        slots: (data || []).map((row) => ({
          id: row.id,
          weekday: row.weekday,
          hour: row.hour,
          minute: row.minute,
          timezone: row.timezone,
          networks: Array.isArray(row.networks) ? row.networks : [],
          active: row.active !== false,
          label: slotLabel(row),
        })),
      });
    }

    if (action === "social_slot_create") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const slot = composeSlot({
        weekday: body.weekday,
        hour: body.hour,
        minute: body.minute,
        timezone: body.timezone,
        networks: body.networks,
      });
      if (!slot.ok) return json({ error: slot.error, reason: slot.reason }, 400);
      const { data: row, error: slotErr } = await sr.from("social_slot").insert({
        ...slot.row,
        workspace_id: workspaceId,
        created_by: auth.userId || null,
      }).select("*").maybeSingle();
      if (slotErr) {
        // The unique index is the real guard against pressing Add twice.
        if (/duplicate|unique/i.test(slotErr.message || "")) {
          /* …but it has no WHERE clause, and a removed hour is deactivated,
           * never deleted — so the retired row still holds the key. Bring
           * THAT row back (only while it is inactive); an active row holding
           * the key is the double press, and still refused. */
          const revived = await readRow(sr.from("social_slot")
            .update({ active: true, timezone: slot.row.timezone, networks: slot.row.networks })
            .eq("workspace_id", workspaceId)
            .eq("weekday", slot.row.weekday)
            .eq("hour", slot.row.hour)
            .eq("minute", slot.row.minute)
            .eq("active", false)
            .select("*").maybeSingle());
          if (revived.error) return json({ ...internalError(action, revived.error) }, 500);
          if (revived.row) {
            return json({ ok: true, revived: true, slot: { ...revived.row, label: slotLabel(revived.row) } });
          }
          return json({
            error: "That hour is already one of your fixed times.",
            reason: "slot_exists",
          }, 409);
        }
        return json({ ...internalError(action, slotErr) }, 500);
      }
      return json({ ok: true, slot: { ...row, label: slotLabel(row) } });
    }

    if (action === "social_slot_retire") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const slotId = String(body.slot_id || "").trim();
      if (!slotId) return json({ error: "slot_id is required" }, 400);
      // Deactivated, never deleted — the same rule the policy surface follows.
      // A retired slot stops claiming new posts and stays legible: "why did
      // this go out on a Thursday" must remain answerable after the user has
      // changed their rhythm.
      const slotRetired = await readRow(sr.from("social_slot")
        .update({ active: false })
        .eq("id", slotId).eq("workspace_id", workspaceId)
        .select("*").maybeSingle());
      /* A write that failed is not an hour that was never there. Telling them
       * "not found" about their own slot invites them to add it again, and then
       * the user has two. */
      if (slotRetired.error) {
        return json(readRefusal({
          reason: "social_slot_retire_failed",
          fault: slotRetired.error,
          sentence: "That fixed hour could not be retired. It is still in force.",
        }), 500);
      }
      const retired = slotRetired.row;
      if (!retired) return json({ error: "fixed hour not found in this workspace" }, 404);
      // Posts already scheduled into that hour keep their time. Removing a
      // rhythm must not silently unschedule work the user already approved.
      return json({ ok: true, kept: "Posts already scheduled at that time keep it." });
    }

    /* ── standing instructions ──────────────────────────────────────────── *
     *
     * Stage 2 (2026-08-29): "every morning at 9, check the PRs" as a row the
     * clock reads, instead of a founder at the keyboard. The shape is the
     * Social calendar's; the spend gates are start_machine_mission's. A
     * schedule is a rhythm, not a permission.
     */

    if (action === "schedules") {
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const { data, error: listErr } = await sr.from("scheduled_instructions").select("*")
        .eq("workspace_id", workspaceId)
        .order("active", { ascending: false })
        .order("hour", { ascending: true })
        .order("minute", { ascending: true });
      if (listErr) {
        return json({ ...internalError(action, listErr), reason: "schedules_read_failed" }, 500);
      }
      return json({
        ok: true,
        schedules: (data || []).map((row) => ({
          id: row.id,
          agent_id: row.agent_id,
          goal: row.goal,
          weekday: row.weekday,
          hour: row.hour,
          minute: row.minute,
          timezone: row.timezone,
          repo: row.repo,
          executor: row.executor,
          done_when: row.done_when,
          active: row.active !== false,
          next_due_at: row.next_due_at,
          last_enqueued_at: row.last_enqueued_at,
          last_mission_id: row.last_mission_id,
          label: scheduleLabel(row),
        })),
      });
    }

    if (action === "schedule_create") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const composed = composeScheduleRow({
        goal: body.goal,
        weekday: body.weekday,
        hour: body.hour,
        minute: body.minute,
        timezone: body.timezone,
        agent_id: body.agent_id,
        repo: body.repo,
        executor: body.executor,
        done_when: body.done_when,
      });
      if (!composed.ok) return json({ error: composed.error, reason: composed.reason }, 400);
      /* Review finding (2026-08-29): validating done_when only at tick time is
       * a create-time check that cannot refuse what the tick will refuse
       * FOREVER — a typo'd verifier produced a schedule whose every occurrence
       * was spent as blocked, with nothing surfacing it. The same gate the
       * tick runs now runs here, so the founder hears "no" once, at the
       * keyboard, instead of never. */
      const createDw = doneWhenGate(composed.row.done_when);
      if (createDw.error) return createDw.error;
      /* A STANDING INSTRUCTION CANNOT CARRY A TYPED BAR YET, and says so rather
       * than keeping the verifier name and dropping the parameters — which
       * would grade "does the file exist" as "path-exists with no path", i.e.
       * nothing, every morning at 09:00, for ever. `scheduled_instructions`
       * stores `done_when` as text; giving it the parameters is a migration and
       * a decision about what a repeating bar means, not a line here. */
      if (createDw.typed) {
        return json({
          error: "a standing instruction cannot carry a parameterised bar yet",
          reason: "typed_done_when_not_on_schedules",
          blocked: {
            missing: "somewhere to keep the bar's parameters on a schedule",
            why: "scheduled_instructions stores done_when as a verifier name; the path and pattern have no column there, "
              + "and a name without them would grade nothing every time the schedule fired",
            do: "Name one of the suite verifiers for the schedule, or start the work with start_machine_mission, "
              + "which does carry a parameterised bar.",
          },
        }, 400);
      }
      composed.row.done_when = createDw.verifier;
      if (composed.row.agent_id) {
        const agentRowRead = await readRow(sr.from("agents").select("id")
          .eq("id", String(composed.row.agent_id)).eq("workspace_id", workspaceId).maybeSingle());
        if (agentRowRead.error) {
          return json(readRefusal({
            reason: "agent_read_failed",
            fault: agentRowRead.error,
            sentence: "That employee could not be read, so the standing instruction was not written.",
          }), 500);
        }
        if (!agentRowRead.row) return json({ error: "agent not found in this workspace" }, 404);
      }
      const nowIso = new Date().toISOString();
      const { data: row, error: schedErr } = await sr.from("scheduled_instructions").insert({
        ...composed.row,
        workspace_id: workspaceId,
        next_due_at: nextDueAtIso(composed.row, nowIso),
        created_by: auth.userId || null,
      }).select("*").maybeSingle();
      if (schedErr || !row) {
        if (/duplicate|unique/i.test(schedErr?.message || "")) {
          return json({
            error: "That employee already has a standing instruction at that time.",
            reason: "schedule_exists",
          }, 409);
        }
        return json({ ...internalError(action, schedErr, "schedule create failed") }, 500);
      }
      return json({ ok: true, schedule: { ...row, label: scheduleLabel(row) } });
    }

    if (action === "schedule_retire") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const scheduleId = String(body.schedule_id || "").trim();
      if (!scheduleId) return json({ error: "schedule_id is required" }, 400);
      // Deactivated, never deleted — "why did this run on a Thursday" must
      // stay answerable after the user changes the rhythm.
      const scheduleRetired = await readRow(sr.from("scheduled_instructions")
        .update({ active: false, updated_at: new Date().toISOString() })
        .eq("id", scheduleId).eq("workspace_id", workspaceId)
        .select("*").maybeSingle());
      /* The rhythm is still running. Saying "not found" would tell them it had
       * already stopped, and the next 9am would prove otherwise. */
      if (scheduleRetired.error) {
        return json(readRefusal({
          reason: "schedule_retire_failed",
          fault: scheduleRetired.error,
          sentence: "That standing instruction could not be retired. It is still running.",
        }), 500);
      }
      const retired = scheduleRetired.row;
      if (!retired) return json({ error: "standing instruction not found in this workspace" }, 404);
      // A mission already enqueued from this schedule keeps running: retiring
      // a rhythm must not silently cancel work already queued.
      return json({ ok: true, kept: "Work already enqueued from this instruction keeps running." });
    }

    if (action === "schedules_due") {
      // The clock's door. Machine credential + the enqueue scope — same
      // one-token-one-power split as social_publish_due: the social token's
      // integration:use will NOT enqueue missions, and this one will not
      // publish.
      const iam = requireMachineCredential(auth);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const scoped = requireScope(auth, "mission:enqueue");
      if (!scoped.ok) return json({ error: scoped.error, reason: scoped.reason }, scoped.status);
      const nowIso = new Date().toISOString();
      /* A TICK THAT COULD NOT READ ITS QUEUE HAS NOT CHECKED ZERO SCHEDULES.
       *
       * This read dropped `error`, so a failed SELECT was indistinguishable
       * from an empty due list and the handler answered
       * `{ok:true, checked:0, results:[]}` — proven by execution with one due
       * row present and only this table failing. The cron caller sees 200,
       * nothing retries, nothing alerts, and no row records that the work was
       * skipped: the founder's standing instructions simply do not run while
       * every surface reports a clean tick. `checked: 0` is the §38
       * prohibition exactly — absent rendered as a measured zero, on the one
       * number that would have revealed the outage.
       *
       * 500 so the caller retries, matching `social_post_list` below. */
      const { data: dueRows, error: dueRowsErr } = await sr.from("scheduled_instructions").select("*")
        .eq("workspace_id", workspaceId)
        .eq("active", true)
        .lte("next_due_at", nowIso)
        .order("next_due_at", { ascending: true })
        .limit(SCHEDULES_DUE_CAP);
      if (dueRowsErr) {
        return json({
          ...internalError(action, dueRowsErr, "due schedules could not be read"),
          reason: "schedules_due_read_failed",
        }, 500);
      }
      /* THE SAME SENTENCE, ON THE READ THAT DECIDES REGISTRATION — and it was
       * left behind when its sibling ten lines up was fixed. That is what a
       * partial sweep looks like a year later: the due-row read refuses, and
       * the read beside it still spends their mornings.
       *
       * `registeredRepos` is not a display. `isRegisteredRepo(repo, [])` is
       * false for EVERY repo, so a failed read sends every due row through
       * `skip("schedule_repo_unregistered")` — and `skip` WRITES the
       * `next_due_at` advance, by design: "The occurrence is spent either way."
       * The 09:00 the user set is therefore burned permanently, not delayed, and the
       * response tells their `status: "blocked"` for a reason that is not true,
       * about a repository that is registered. Nothing retries, because the
       * occurrence is gone.
       *
       * No row in this tick can be judged registered or unregistered without
       * this list, so no row in this tick may be spent. 500 — the answer the
       * due-row read already gives — so the cron retries and the 09:00 runs.
       *
       * Uncapped for the same reason as `loadActiveRepositories` (F199): a
       * `.limit(40)` here spent the 09:00 of a company's 41st repository as
       * `schedule_repo_unregistered`. */
      const { data: registeredRepos, error: registeredReposErr } = await sr
        .from("repositories")
        .select("id, full_name, status")
        .eq("workspace_id", workspaceId)
        .eq("status", "active");
      /* `!registeredRepos` is part of the guard, not decoration: a client that
       * returns neither an error nor rows has told us nothing, and "nothing"
       * is not "no repositories" — the whole point of this block. Guarding it
       * here is what lets the two uses below read the list with no `|| []`
       * anywhere, so no later editor can reintroduce the empty-list default
       * that burns them 09:00. */
      if (registeredReposErr || !registeredRepos) {
        return json({
          ...internalError(action, registeredReposErr, "registered repositories could not be read"),
          reason: "schedules_repos_read_failed",
        }, 500);
      }
      /* Their rules, read ONCE for the tick and before any occurrence is spent:
       * a failed read would otherwise run every 09:00 past a rule nobody
       * could see. 500 so the clock retries, like the two reads above. */
      const scheduleRulesRead = await readActiveRules(sr, workspaceId);
      if (scheduleRulesRead.unread) {
        return json({
          ...internalError(action, scheduleRulesRead.unread, "your rules could not be read"),
          reason: "policies_read_failed",
        }, 500);
      }
      /* A rule set wider than the read is not "no rule" (register W1). It does
       * not clear by itself — only the user can retire rules — so each due
       * occurrence is spent and reported like a held one, never retried
       * every five minutes. */
      const scheduleRulesTruncated = scheduleRulesRead.truncated;
      /* `rows` is null only on the truncated arm, which spends every due
       * occurrence below before a rule is applied. */
      const scheduleRules = scheduleRulesRead.rows === null ? [] : scheduleRulesRead.rows;

      const results = [];
      for (const row of dueRows || []) {
        // The row decides, not the query filter.
        if (!isScheduleDue(row, nowIso)) continue;
        const dueIso = String(row.next_due_at);
        const advance = {
          next_due_at: nextDueAtIso(row, nowIso),
          updated_at: nowIso,
        };
        const skip = async (reason: string) => {
          // The occurrence is spent either way: a blocked 09:00 must not
          // retry every five minutes until 09:00 exists again — it reports,
          // and the next occurrence gets its own chance.
          await sr.from("scheduled_instructions").update(advance)
            .eq("id", row.id).eq("workspace_id", workspaceId);
          results.push({ schedule_id: row.id, status: "blocked", reason, due: dueIso });
        };
        /* …but not for a failure that clears by itself — a read that failed,
         * an rpc that errored, an insert refused for any reason but the
         * dedupe key. Spending then burns them 09:00 to tomorrow for a blip,
         * the thing the repositories read above already refuses to do. The
         * row stays due, the tick answers 500, and the next tick runs it. */
        const defer = (reason: string, fault: unknown) => {
          logInternalError(action, fault);
          results.push({ schedule_id: row.id, status: "deferred", reason, due: dueIso });
        };

        let agent = null;
        if (row.agent_id) {
          /* "this employee is gone" and "we could not look" are different
           * facts and got the same word. The first is permanent and the user
           * should re-point the instruction; the second clears by itself and
           * the user should not touch anything. */
          const schedAgent = await readRow(sr.from("agents").select("*")
            .eq("id", String(row.agent_id)).eq("workspace_id", workspaceId).maybeSingle());
          if (schedAgent.error) { defer("schedule_agent_read_failed", schedAgent.error); continue; }
          agent = schedAgent.row;
          if (!agent) { await skip("schedule_agent_missing"); continue; }
          /* A retired (or never-hired) employee is not on the team, so a
           * standing instruction pointing at them does not run them. The
           * occurrence is spent and reported, exactly like a missing one. */
          if (String((agent as Record<string, unknown>).status || "") === "archived") {
            await skip("schedule_agent_retired");
            continue;
          }
        }
        const repo = resolveMachineRepo({
          bodyRepo: row.repo,
          agentRepo: agent?.repo,
          registered: registeredRepos,
        });
        if (!repo || !isRegisteredRepo(repo, registeredRepos)) {
          await skip("schedule_repo_unregistered");
          continue;
        }
        const executor = String(row.executor || agent?.executor_uri || "cli://claude-code");
        if (refuseBlockedExecutor(executor)) {
          await skip("schedule_executor_blocked");
          continue;
        }
        const doneWhen = doneWhenGate(row.done_when);
        if (doneWhen.error) { await skip("schedule_done_when_invalid"); continue; }
        if (scheduleRulesTruncated) { await skip("policies_truncated"); continue; }
        const scheduleHeld = applyPolicies(scheduleRules, {
          objective: {
            statement: String(row.goal || ""),
            target: String(doneWhen.verifier || ""),
            department_id: String(agent?.department_id || ""),
          },
          repo,
        });
        if (scheduleHeld.hold) { await skip("schedule_held_by_policy"); continue; }

        const { data: reserved, error: reserveErr } = await sr.rpc("reserve_mission_run", {
          p_workspace_id: workspaceId,
        });
        if (reserveErr) { defer("schedule_run_reserve_failed", reserveErr); continue; }
        if (!reserved?.id) { await skip("schedule_run_cap"); continue; }

        const dedupeKey = scheduleDedupeKey(row.id, dueIso);
        const { data: existing } = await sr.from("missions").select("id")
          .eq("workspace_id", workspaceId).eq("dedupe_key", dedupeKey).maybeSingle();
        if (existing) {
          await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
          await sr.from("scheduled_instructions").update(advance)
            .eq("id", row.id).eq("workspace_id", workspaceId);
          results.push({ schedule_id: row.id, status: "idempotent", mission_id: existing.id, due: dueIso });
          continue;
        }
        const { data: mission, error: insErr } = await sr.from("missions").insert({
          workspace_id: workspaceId,
          agent_id: agent?.id || null,
          environment_id: agent?.environment_id || null,
          source: "cli",
          kind: MACHINE_QUEUE_KIND,
          status: "running",
          title: sliceChars(`Scheduled: ${row.goal}`, 120),
          goal: String(row.goal),
          repo,
          executor,
          dedupe_key: dedupeKey,
          done_when: doneWhen.verifier,
          /* NULL today and correct tomorrow: `row.done_when` comes out of a
           * TEXT column, so the gate can never see an object here — the two
           * doors that write that column refuse a typed bar by name. Written
           * anyway so this row carries whatever the gate resolved, the day a
           * schedule learns to keep parameters. */
          done_when_typed: doneWhen.typed ?? null,
          summary: "Queued by standing instruction",
        }).select("*").maybeSingle();
        if (insErr || !mission) {
          if (isUniqueDedupeViolation(insErr)) {
            const { data: raced } = await sr.from("missions").select("id")
              .eq("workspace_id", workspaceId).eq("dedupe_key", dedupeKey).maybeSingle();
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            await sr.from("scheduled_instructions").update(advance)
              .eq("id", row.id).eq("workspace_id", workspaceId);
            results.push({ schedule_id: row.id, status: "idempotent", mission_id: raced?.id || null, due: dueIso });
            continue;
          }
          await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
          defer("schedule_enqueue_failed", insErr);
          continue;
        }
        await sr.from("scheduled_instructions").update({
          ...advance,
          last_enqueued_at: nowIso,
          last_mission_id: mission.id,
        }).eq("id", row.id).eq("workspace_id", workspaceId);
        results.push({ schedule_id: row.id, status: "enqueued", mission_id: mission.id, due: dueIso });
      }

      if (results.some((r) => r.status === "deferred")) {
        return json({
          ...internalError(action, null, "some due schedules could not be run this tick — they stay due"),
          reason: "schedules_due_deferred",
          checked: (dueRows || []).length,
          results,
        }, 500);
      }
      return json({ ok: true, checked: (dueRows || []).length, results });
    }

    /* ── media ──────────────────────────────────────────────────────────── *
     *
     * The browser uploads to Storage directly through a signed URL. The bytes
     * never pass through this function — a 200 MB video through an edge
     * function is a payload limit waiting to be hit at the worst moment, and
     * the founder said video.
     */
    if (action === "social_media_upload_url") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const plan = planUpload(body.mime_type, body.byte_size);
      if (!plan.ok) return json({ error: plan.error, reason: plan.reason }, 400);

      const mediaId = crypto.randomUUID();
      const path = storagePath(workspaceId, mediaId, plan.ext);
      const { data: signed, error: signErr } = await sr.storage
        .from(MEDIA_BUCKET)
        .createSignedUploadUrl(path);
      if (signErr || !signed) {
        return json({ ...internalError(action, signErr, "could not open an upload") }, 500);
      }
      // `pending` until the bytes are seen. This row is a receipt for an
      // upload that has been ALLOWED, not one that has happened.
      const { data: row, error: rowErr } = await sr.from("social_media").insert({
        id: mediaId,
        workspace_id: workspaceId,
        storage_path: path,
        kind: plan.kind,
        mime_type: String(body.mime_type).toLowerCase(),
        byte_size: Number(body.byte_size),
        status: "pending",
        uploaded_by: auth.userId || null,
      }).select("*").maybeSingle();
      if (rowErr || !row) return json({ ...internalError(action, rowErr, "could not record the upload") }, 500);

      return json({
        ok: true,
        media: publicSocialMedia(row),
        upload: { url: signed.signedUrl, token: signed.token, path },
      });
    }

    if (action === "social_media_confirm") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const mediaId = String(body.media_id || "").trim();
      if (!mediaId) return json({ error: "media_id is required" }, 400);
      const mediaRead = await readRow(sr.from("social_media").select("*")
        .eq("id", mediaId).eq("workspace_id", workspaceId).maybeSingle());
      if (mediaRead.error) {
        return json(readRefusal({
          reason: "social_media_read_failed",
          fault: mediaRead.error,
          sentence: "That upload could not be read, so nothing was confirmed. The file is untouched.",
        }), 500);
      }
      const row = mediaRead.row;
      if (!row) return json({ error: "upload not found in this workspace" }, 404);

      // LOOK BEFORE CLAIMING. The browser saying "done" is not the file being
      // there — a cancelled or half-finished PUT reports the same way, and a
      // post scheduled against bytes that do not exist fails at its own hour.
      const prefix = String(row.storage_path).split("/").slice(0, -1).join("/");
      const name = String(row.storage_path).split("/").pop();
      const { data: listed, error: listErr } = await sr.storage.from(MEDIA_BUCKET).list(prefix, {
        search: name,
        limit: 1,
      });
      /* A LISTING THAT FAILED IS NOT AN EMPTY BUCKET.
       *
       * Storage resolves its errors the same way postgrest does, so a dropped
       * `error` made an unreachable bucket look exactly like a file that never
       * arrived — and the branch below is not a report, it WRITES
       * `status: "failed"` on the row. `failed` is terminal: nothing re-checks
       * it, no post may attach it, and the founder is told "The upload did not
       * arrive. Nothing was attached." about a file that is in the bucket. The user
       * uploads it again, and pays for the storage twice.
       *
       * The row stays `pending`, which is exactly what it is — allowed, not yet
       * seen — so pressing confirm again asks the same question.
       *
       * The storage layer's own sentence goes to the function log, where the
       * operator reads it, and never to the founder: until 2026-10-11 it was
       * handed back under `why` and logged nowhere. */
      if (listErr) {
        return json({
          ...internalError(action, listErr, "We could not check whether the file arrived, so nothing was changed. "
            + "Try confirming again in a moment."),
          reason: "media_check_unavailable",
        }, 500);
      }
      const object = (listed || []).find((o) => o.name === name);
      if (!object) {
        await sr.from("social_media").update({ status: "failed" })
          .eq("id", mediaId).eq("workspace_id", workspaceId);
        return json({
          error: "The upload did not arrive. Nothing was attached — try the file again.",
          reason: "object_missing",
        }, 409);
      }
      const readyWrite = await readRow(sr.from("social_media").update({
        status: "ready",
        confirmed_at: new Date().toISOString(),
        byte_size: (object as { metadata?: { size?: number } })?.metadata?.size ?? row.byte_size,
      }).eq("id", mediaId).eq("workspace_id", workspaceId).select("*").maybeSingle());
      /* `ready || row` fell back to the PRE-update row on a failed write and
       * still answered ok:true — the user is shown a file marked ready that the
       * table still calls pending, and the post the user attaches it to is refused
       * at its own hour by a check the user cannot see. */
      if (readyWrite.error) {
        return json(readRefusal({
          reason: "social_media_confirm_failed",
          fault: readyWrite.error,
          sentence: "The file is in the bucket, but this upload could not be marked ready. Try confirming again.",
        }), 500);
      }
      return json({ ok: true, media: publicSocialMedia(readyWrite.row || row) });
    }

    if (action === "social_post_list") {
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      /* THE CAP MAY NOT CUT WHAT IS STILL AHEAD OF THEM.
       *
       * This was one read, oldest-first, `.limit(500)` — the 500 OLDEST posts.
       * Past 500 (about five months at three a day) every post the user scheduled
       * was cut from their calendar while it still published, and nothing said
       * the list was short. Measured by execution:
       * a-post-the-user-just-scheduled-is-on-their-calendar.test.mjs.
       *
       * Posts that have not finished are read first; the finished ones fill
       * the rest, newest first. A cut is said, with the total it cut from. */
      const { data: openPosts, error: openErr, count: openCount } = await sr.from("social_post")
        .select("*", { count: "exact" })
        .eq("workspace_id", workspaceId)
        .in("status", SOCIAL_POST_OPEN_STATUSES)
        .order("scheduled_at", { ascending: true, nullsFirst: false })
        .limit(SOCIAL_POST_LIST_CAP);
      if (openErr) return json({ ...internalError(action, openErr) }, 500);
      const room = Math.max(SOCIAL_POST_LIST_CAP - (openPosts || []).length, 0);
      const { data: donePosts, error: doneErr, count: doneCount } = await sr.from("social_post")
        .select("*", { count: "exact" })
        .eq("workspace_id", workspaceId)
        .in("status", SOCIAL_POST_DONE_STATUSES)
        .order("scheduled_at", { ascending: false, nullsFirst: false })
        .limit(room);
      if (doneErr) return json({ ...internalError(action, doneErr) }, 500);
      const posts = [...(openPosts || []), ...(donePosts || [])].sort((a, b) => {
        const x = String(a.scheduled_at || "￿");
        const y = String(b.scheduled_at || "￿");
        return x === y ? 0 : (x < y ? -1 : 1);
      });
      /* A count the client did not return is not a total — say nothing
       * rather than render the length of what was read as one. */
      const total = typeof openCount === "number" && typeof doneCount === "number"
        ? openCount + doneCount
        : null;
      return json({
        ok: true,
        posts: posts.map(publicSocialPost),
        truncated: total == null ? null : total > posts.length,
        total,
      });
    }

    if (action === "social_post_create") {
      /* WHO MAY PUT A POST ON THE CALENDAR.
       *
       * Until 2026-09-06 this was the founder alone, and the slot migration said
       * so in writing: "founder still writes every post; the slot only decides
       * which hour" (20260822140000_social_slot.sql:6). Measured the same day:
       * `createSocialPost` had exactly ONE caller in the entire product —
       * `src/pages/OS.runtime.jsx:902`, their own button — so a social employee
       * could write a post and had no way to schedule one. An employee that
       * cannot put its work on the calendar is an assistant.
       *
       * FOUNDER RULING 2026-09-06 reverses that, and this is the narrow shape it
       * takes: a machine carrying `social:fill_slot` may create a post ONLY into
       * an hour the user has already declared. It writes WHAT; their rhythm decides
       * WHEN. An arbitrary `scheduled_at` from a machine is refused — that is
       * the line between filling a slot and choosing one.
       *
       * WHAT STILL PROTECTS THEM, and it is more than a permission check:
       *   · no declared hours → no employee can post at all, ever;
       *   · deleting their slots stops every employee at once, with nothing to
       *     revoke and no token to rotate;
       *   · the publisher key is still theirs, so a post that reaches the calendar
       *     still cannot reach a network the user has not connected.
       * Three independent stops, any one of which the user controls alone. */
      const machineFill = auth.mode === "service_token"
        && requireScope(auth, "social:fill_slot").ok;
      if (machineFill) {
        if (!body.use_next_slot || body.scheduled_at) {
          return json({
            error: "an employee fills an hour you declared — it does not choose one."
              + " Send use_next_slot; scheduled_at is the founder's.",
            reason: "machine_must_use_slot",
          }, 403);
        }
      } else {
        const iam = requireOwnerMutation(auth, action, workspace);
        if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      }
      // "Put this in the next fixed hour" — the founder writes what, and the
      // rhythm the user already set decides when. Resolved to a real instant HERE,
      // so the row that reaches the clock carries a time like any other and
      // nothing downstream has to know a slot exists.
      let requestedAt = body.scheduled_at;
      let slotUsed: string | null = null;
      /* Who stands behind the hour. A service token carries no user, so a
       * machine fill used to write `created_by: null` and `decidePublish`
       * blocked it at its hour for ever, after this answer had said
       * "Scheduled." (audit F46). CTO decision 2026-09-29: the slot is them
       * standing instruction, so the post is attributed to whoever created
       * that slot. A slot with no creator on record leaves it null — and the
       * clock keeps blocking it, which is the point. */
      let slotCreator: string | null = null;
      /* Kept for the one retry below, when another fill took the same hour. */
      let slotHours: Record<string, unknown>[] = [];
      let bookedHours: string[] = [];
      if (!requestedAt && body.use_next_slot) {
        /* THEIR HOURS, AND A READ THAT FAILED IS SAID TO HAVE FAILED.
         *
         * This read dropped its error and was left on purpose as "fails
         * CLOSED": an unreadable list yields no slot and nothing is written.
         * True of the write and false of the sentence — the 409 below then told
         * them "You have no fixed hours yet" about hours the user had declared, and
         * re-adding one was refused as "already one of your fixed times".
         * an-unreadable-fixed-hour-is-not-no-fixed-hours.test.mjs executes it. */
        const slotRead = await readRows(sr.from("social_slot").select("*")
          .eq("workspace_id", workspaceId).eq("active", true));
        if (slotRead.error) {
          return json(readRefusal({
            reason: "slot_hours_unreadable",
            fault: slotRead.error,
            sentence: "We could not read your fixed hours, so nothing was scheduled. "
              + "Try again in a moment, or pick a time yourself.",
          }), 500);
        }
        const slotRows = slotRead.rows;
        /* THE HOURS ALREADY TAKEN — and the unique index behind this read
         * (`social_post_slot_instant_uq`, below) only holds the hours a FILL
         * took, so a failed read here must still refuse.
         * `social_slot` is unique on (workspace_id, weekday, hour, minute),
         * which stops two SLOTS at one hour and says nothing about two POSTS:
         * a failed read looks like an empty booking list, `nextSlotTime` hands
         * back the next slot as free, and the row is written at an instant that
         * is already occupied. Two posts then go out in the same minute, under
         * the company's own accounts, which this file's header calls the one
         * unrecallable effect.
         *
         * Nothing is written. The user keeps the sheet the user is looking at, and a
         * second attempt asks again. */
        const { data: booked, error: bookedErr } = await sr.from("social_post")
          .select("scheduled_at")
          .eq("workspace_id", workspaceId)
          .eq("status", "scheduled");
        if (bookedErr) {
          return json(readRefusal({
            reason: "slot_bookings_unreadable",
            fault: bookedErr,
            sentence: "We could not read which hours are already taken, so nothing was scheduled. "
              + "Try again in a moment, or pick a time yourself.",
          }), 500);
        }
        slotHours = slotRows;
        bookedHours = (booked || []).map((r) => String(r.scheduled_at || "")).filter(Boolean);
        const picked = nextSlot(slotRows, new Date().toISOString(), bookedHours);
        const when = picked?.at ?? null;
        if (!when) {
          return json({
            error: slotRows.length
              ? "Every fixed hour in the next two weeks is taken. Add another, or pick a time."
              : "You have no fixed hours yet. Add one, or pick a time for this post.",
            reason: "no_free_slot",
          }, 409);
        }
        requestedAt = when;
        slotUsed = when;
        slotCreator = picked?.slot.created_by ? String(picked.slot.created_by) : null;
      }

      const composed = composeSocialPost({
        body: body.body,
        scheduled_at: requestedAt,
        timezone: body.timezone,
        networks: body.networks,
      });
      if (!composed.ok) return json({ error: composed.error, reason: composed.reason }, 400);

      // Media is checked HERE, while the user is still looking at the sheet: an
      // upload that never finished, or a network that will not take what the user
      // attached, must not become a card that fails at its own hour (§4).
      const mediaIds = Array.isArray(body.media_ids)
        ? body.media_ids.map(String).filter(Boolean).slice(0, 10)
        : [];
      /* A FAILED READ IS NOT A FILE THAT IS NOT THEIRS. The refusal below
       * accuses their of attaching another company's file; an unreadable table
       * produced the same sentence, and the only thing the user can do about it is
       * re-upload something the user already owns. */
      let mediaRows: Record<string, unknown>[] = [];
      if (mediaIds.length) {
        const postMedia = await readRows(sr.from("social_media").select("*")
          .eq("workspace_id", workspaceId).in("id", mediaIds));
        if (postMedia.error) {
          return json(readRefusal({
            reason: "social_media_read_failed",
            fault: postMedia.error,
            sentence: "The attached files could not be read, so nothing was scheduled.",
          }), 500);
        }
        mediaRows = postMedia.rows;
      }
      if (mediaIds.length !== (mediaRows || []).length) {
        return json({
          error: "One of those files is not in this workspace.",
          reason: "media_not_found",
        }, 404);
      }
      const mediaCheck = checkPostMedia(mediaRows || [], composed.row.networks as string[]);
      if (!mediaCheck.ok) {
        return json({ error: mediaCheck.error, reason: mediaCheck.reason }, 400);
      }

      // The post belongs to the Social lead when there is one. There may not be
      // — the calendar is usable before the hire — and inventing an agent_id to
      // fill the column would put work on a person who does not exist.
      /* A failed read here does not refuse — it writes the post to NOBODY,
       * permanently, and the calendar then shows work with no owner that no
       * later read repairs. The post is worth more than the tick: refuse, and
       * the user posts the same thing a minute later with an owner on it. */
      const postLead = await readRows(sr.from("agents")
        .select("id, display_name, status, hire_phase, outcome_owner, leads_department_id")
        .eq("workspace_id", workspaceId)
        .eq("leads_department_id", SOCIAL_DEPARTMENT_ID));
      if (postLead.error) {
        return json(readRefusal({
          reason: "agents_read_failed",
          fault: postLead.error,
          sentence: "The team could not be read, so this post was not scheduled — it would have been filed under nobody.",
        }), 500);
      }
      const lead = existingDepartmentLead(postLead.rows, SOCIAL_DEPARTMENT_ID);

      /* TWO FILLS OF ONE HOUR. The booked read above and this insert are two
       * statements, so two fills arriving together read the same list and
       * pick the same hour. `slot_instant` carries the hour a fill took, and
       * `social_post_slot_instant_uq` holds one scheduled post per filled
       * hour: the loser of that race is refused by the database, marks the
       * hour taken, and takes the next free one — once. A time the user picked
       * themselves carries no `slot_instant` and is never refused here.
       * two-fills-of-one-fixed-hour-hold-two-hours.test.mjs executes it. */
      const insertPost = (slotAt: string | null) => sr.from("social_post").insert({
        ...composed.row,
        ...(slotAt ? { scheduled_at: slotAt } : {}),
        slot_instant: slotAt,
        media_ids: mediaIds,
        workspace_id: workspaceId,
        agent_id: lead?.id || null,
        created_by: machineFill ? slotCreator : (auth.userId || null),
      }).select("*").maybeSingle();
      let { data: post, error: postErr } = await insertPost(slotUsed);
      if (slotUsed && isSlotInstantTaken(postErr)) {
        const retry = nextSlot(slotHours, new Date().toISOString(), [...bookedHours, slotUsed]);
        if (!retry) {
          return json({
            error: "Every fixed hour in the next two weeks is taken. Add another, or pick a time.",
            reason: "no_free_slot",
          }, 409);
        }
        slotUsed = retry.at;
        slotCreator = retry.slot.created_by ? String(retry.slot.created_by) : null;
        ({ data: post, error: postErr } = await insertPost(slotUsed));
      }
      if (postErr || !post) {
        return json({ ...internalError(action, postErr, "could not save this post") }, 500);
      }
      /* WHAT WILL HAPPEN TO IT, ASKED OF THE ROWS. This said "Publishing needs
       * a connected account" to everyone with a lead, connected or not — the
       * accounts were never read on this path. The sentence is now the clock's
       * own rule (`decidePublish`, as `social_publish_due` applies it at the
       * hour) over the accounts as they are now. The post is already saved, so
       * a failed read changes the sentence and never the answer.
       * scheduled-says-what-will-happen-to-the-post.test.mjs executes it. */
      let next = "Scheduled. Hire Social to put someone on the calendar.";
      if (lead) {
        const postAccounts = await readRows(sr.from("social_account").select("*")
          .eq("workspace_id", workspaceId));
        if (postAccounts.error) {
          next = "Scheduled. Your connected accounts could not be read, so whether it can go out is not known yet.";
        } else {
          const willPublish = decidePublish({ post, lead, accounts: postAccounts.rows });
          next = !willPublish.allow
            ? `Scheduled. ${willPublish.error}`
            : !publisherConfigured()
              ? `Scheduled. ${NO_PUBLISHER}`
              : `Scheduled. It goes out on ${(willPublish.networks || []).join(", ")} at its time.`;
        }
      }
      return json({
        ok: true,
        post: publicSocialPost(post),
        staffed: Boolean(lead),
        slot_used: slotUsed,
        next,
      });
    }

    if (action === "social_post_reschedule") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const postId = String(body.post_id || "").trim();
      if (!postId) return json({ error: "post_id is required" }, 400);
      const postRead = await readRow(sr.from("social_post").select("*")
        .eq("id", postId).eq("workspace_id", workspaceId).maybeSingle());
      if (postRead.error) {
        return json(readRefusal({
          reason: "social_post_read_failed",
          fault: postRead.error,
          sentence: "That post could not be read, so it was not moved. It still goes out at the time it has.",
        }), 500);
      }
      const existing = postRead.row;
      if (!existing) return json({ error: "post not found in this workspace" }, 404);
      const moved = rescheduleSocialPost(existing, body.scheduled_at);
      if (!moved.ok) return json({ error: moved.error, reason: moved.reason }, 409);
      /* A compare-and-set on the status the user read. This write was unconditional,
       * so a tick that claimed and published the post between the read above
       * and this line had `scheduled` written back over `live` — and the next
       * tick published it a second time. A lost CAS is the tick's post now. */
      /* A post the user moves is theirs to time: it gives back the fixed hour a fill
       * put it in (`slot_instant`), or that hour stays held by a post that is
       * no longer in it. */
      const { data: post, error: moveErr } = await sr.from("social_post")
        .update({ ...moved.row, slot_instant: null, updated_at: new Date().toISOString() })
        .eq("id", postId).eq("workspace_id", workspaceId)
        .eq("status", String(existing.status || ""))
        .select("*").maybeSingle();
      if (moveErr) {
        return json({ ...internalError(action, moveErr, "could not move this post") }, 500);
      }
      if (!post?.id) {
        return json({
          error: "This one started going out while you were moving it, so it was not moved. "
            + "Wait for it to land, then look again.",
          reason: "in_flight",
        }, 409);
      }
      return json({ ok: true, post: publicSocialPost(post) });
    }

    if (action === "social_accounts") {
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      /* A failed read here rendered EVERY network "not connected yet" — a
       * measured-looking fact about accounts that may well be connected. */
      const { data, error: accountsErr } = await sr.from("social_account").select("*")
        .eq("workspace_id", workspaceId);
      if (accountsErr) {
        return json({ ...internalError(action, accountsErr, "social accounts could not be read"), reason: "social_accounts_read_failed" }, 500);
      }
      const rows = new Map((data || []).map((r) => [String(r.network), r]));
      // Every connectable network is listed, whether or not it has a row. A
      // network missing from the response reads as "not offered"; a network
      // present with status disconnected reads as "not connected yet", and only
      // the second one is true (§5.3).
      const publisherReady = publisherConfigured();
      return json({
        ok: true,
        publisher_configured: publisherReady,
        accounts: connectableNetworks(publisherReady).map((cfg) => {
          const row = rows.get(cfg.network);
          const base = row
            ? publicSocialAccount(row)
            : { network: cfg.network, display_name: null, status: "disconnected",
                token_expires_at: null, adapter: "none", connected_at: null,
                disconnected_reason: null };
          return { ...base, configured: cfg.configured, blocked_reason: cfg.blocked_reason };
        }),
      });
    }

    if (action === "social_connect_key") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const apiKey = String(body.api_key || "").trim();
      if (!apiKey) return json({ error: "A publisher key is required.", reason: "no_key" }, 400);

      // ASK BEFORE CLAIMING. The key is verified against the publisher and the
      // rows written are exactly the networks it reports — never the four
      // buttons, never what the founder hoped the user linked. §12.4: no Connected
      // without a stored account row, and no stored row without a real answer.
      const linked = await fetchLinkedAccounts(apiKey);
      if (!linked.ok) {
        return json({
          error: linked.error || "The publisher did not accept that key.",
          reason: "key_rejected",
        }, 400);
      }
      if (!linked.accounts.length) {
        return json({
          error: "That key works, but no accounts are linked to it yet. Link your pages with the publisher first — nothing was connected here.",
          reason: "nothing_linked",
        }, 409);
      }

      let sealed: string;
      try {
        sealed = await encryptToken(apiKey);
      } catch (e) {
        return json({ ...internalError(action, e), reason: "encryption_unavailable" }, 503);
      }
      const nowIso = new Date().toISOString();
      const connected = [];
      /* Networks whose write failed in THIS request. The loop does not stop at
       * the first one: it used to, answering "this key was not connected"
       * while every network written before it was already connected with them
       * credential. The answer below lists both halves, so what it says is
       * what the rows say. */
      const notSaved: Array<{ network: string; reason: string }> = [];
      let firstWriteFault: Parameters<typeof readRefusal>[0]["fault"] = null;
      for (const account of linked.accounts) {
        const accountWrite = await readRow(sr.from("social_account").upsert({
          workspace_id: workspaceId,
          network: account.network,
          external_id: account.external_id,
          display_name: account.display_name,
          status: "connected",
          token_ciphertext: sealed,
          adapter: "ayrshare",
          connected_at: nowIso,
          disconnected_reason: null,
          updated_at: nowIso,
        }, { onConflict: "workspace_id,network" }).select("*").maybeSingle());
        /* The credential is already sealed and the key already accepted. A
         * dropped error here silently left that network out of `accounts` —
         * the user reads "connected" over a list that is missing the network the user
         * came to connect, and nothing says which one failed or why. */
        if (accountWrite.error) {
          notSaved.push({ network: account.network, reason: "social_account_write_failed" });
          firstWriteFault = firstWriteFault || accountWrite.error;
          continue;
        }
        if (accountWrite.row) connected.push(publicSocialAccount(accountWrite.row));
      }
      if (notSaved.length) {
        const savedNames = connected.map((a) => String(a.network)).join(", ");
        const failedNames = notSaved.map((f) => f.network).join(", ");
        return json({
          ...readRefusal({
            reason: "social_account_write_failed",
            fault: firstWriteFault,
            sentence: connected.length
              ? `Connected with this key: ${savedNames}. Not saved: ${failedNames} — left as it was before. `
                + "Nothing was posted. Connect the key again to finish."
              : `${failedNames} could not be saved, so this key was not connected. Nothing was posted.`,
          }),
          accounts: connected,
          failed: notSaved,
        }, 500);
      }
      return json({ ok: true, accounts: connected });
    }

    if (action === "social_disconnect") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const network = String(body.network || "").trim().toLowerCase();
      if (!network) return json({ error: "network is required" }, 400);
      // The credential goes, the row stays: "this used to be connected and you
      // disconnected it" is a different sentence from "this was never set up",
      // and the founder is owed the difference.
      const cut = await readRow(sr.from("social_account").update({
        status: "disconnected",
        token_ciphertext: null,
        disconnected_reason: "you disconnected this account",
        updated_at: new Date().toISOString(),
      }).eq("workspace_id", workspaceId).eq("network", network).select("*").maybeSingle());
      /* THE MOST EXPENSIVE OF THESE TO GET WRONG. A failed update answered
       * 404 "that network is not connected here" — the user reads that as done,
       * closes the page, and the credential is still live and still able to
       * post under the company's name. */
      if (cut.error) {
        return json(readRefusal({
          reason: "social_disconnect_write_failed",
          fault: cut.error,
          sentence: `${network} could NOT be disconnected — the credential is still active. Try again.`,
        }), 500);
      }
      const row = cut.row;
      if (!row) return json({ error: "that network is not connected here" }, 404);
      return json({ ok: true, account: publicSocialAccount(row) });
    }

    if (action === "social_publish_due") {
      // The clock's door. Machine credential only — a browser must not be able
      // to make posts go out early, and the founder never presses publish (§4).
      //
      // Plus the scope: publishing is using a connected third-party integration,
      // so a service token must carry `integration:use` for it. Without the
      // second gate any stsa_ token minted for any purpose could put a post on
      // the company's LinkedIn — an outward-facing effect is not covered by
      // "is a machine" alone.
      const iam = requireMachineCredential(auth);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const scoped = requireScope(auth, "integration:use");
      if (!scoped.ok) return json({ error: scoped.error, reason: scoped.reason }, scoped.status);
      const nowIso = new Date().toISOString();
      const adapter = resolveAdapter();

      /* THE POSTS THE LAST TICK CLAIMED AND NEVER FINISHED.
       *
       * Before anything is published, the rows stranded in `publishing` get an
       * answer. See SOCIAL_PUBLISHING_STUCK_MS: this status had no reader, no
       * ager and no way out, so an isolate that died mid-publish left the post
       * reading "Going out now." on their calendar until the user deleted it.
       *
       * Read oldest-first and bounded, so this cannot become the expensive half
       * of the tick, and aged HERE rather than in the query — an unparseable
       * `updated_at` is not evidence of anything and must not reap a post.
       *
       * The write is a compare-and-set on `status = 'publishing'`, which is the
       * race resolution: a pass genuinely still in flight writes its real
       * outcome afterwards and that stands. A read error is reported, never
       * treated as "nothing stuck". */
      const stuckReaped: Array<{ post_id: string; from: string; to: string }> = [];
      const stuckUnread: string[] = [];
      const stuckBefore = Date.parse(nowIso) - SOCIAL_PUBLISHING_STUCK_MS;
      const { data: inFlightRows, error: inFlightErr } = await sr.from("social_post")
        .select("id, status, updated_at, networks")
        .eq("workspace_id", workspaceId)
        .eq("status", "publishing")
        .order("updated_at", { ascending: true })
        .limit(SOCIAL_PUBLISH_CAP);
      if (inFlightErr) {
        stuckUnread.push(inFlightErr.message || "in-flight posts could not be read");
      }
      for (const row of inFlightRows || []) {
        const since = Date.parse(String(row.updated_at || ""));
        if (!Number.isFinite(since) || since >= stuckBefore) continue;
        /* A PUBLISHED POST IS NOT UNKNOWN. The pass that claimed this row may
         * have published it and then failed only the write that says so — the
         * per-network attempt rows are the witness, written first. When every
         * network the post named has a live attempt (the same pessimistic fold
         * as `publishPost`), the post went out, and it is written `live` with
         * its permalink. `unknown` would be a state `reschedule` accepts: the
         * next move offered to them would be posting it twice. An unreadable
         * witness reaps nothing this tick — it is not evidence either way. */
        const { data: liveAttempts, error: liveAttemptsErr } = await sr.from("social_publish_attempt")
          .select("network, permalink, external_post_id")
          .eq("workspace_id", workspaceId)
          .eq("post_id", row.id)
          .eq("status", "live");
        if (liveAttemptsErr) {
          stuckUnread.push(`${row.id}: ${liveAttemptsErr.message}`);
          continue;
        }
        const namedNetworks = Array.isArray(row.networks) ? row.networks.map((n: unknown) => String(n)) : [];
        const witnessed = (liveAttempts || []).filter((a) =>
          a.permalink && a.external_post_id && namedNetworks.includes(String(a.network)));
        const wentOut = namedNetworks.length > 0
          && namedNetworks.every((n: string) => witnessed.some((a) => String(a.network) === n));
        const reapTo = wentOut
          ? {
            status: "live",
            permalink: String(witnessed[0].permalink),
            external_post_id: String(witnessed[0].external_post_id),
            blocked_reason: null,
          }
          : { status: "unknown", blocked_reason: SOCIAL_PUBLISHING_STUCK_REASON };
        const { data: freed, error: freeErr } = await sr.from("social_post")
          .update({ ...reapTo, updated_at: nowIso })
          .eq("id", row.id)
          .eq("workspace_id", workspaceId)
          .eq("status", "publishing")
          .select("id")
          .maybeSingle();
        if (freeErr) {
          stuckUnread.push(`${row.id}: ${freeErr.message}`);
          continue;
        }
        if (freed?.id) stuckReaped.push({ post_id: String(row.id), from: "publishing", to: reapTo.status });
      }

      /* Same defect, same clock: an unreadable queue answered
       * `{ok:true, checked:0}` and no post was published. See the reasoning on
       * `schedules_due` above. */
      const { data: duePosts, error: duePostsErr } = await sr.from("social_post").select("*")
        .eq("workspace_id", workspaceId)
        .eq("status", "scheduled")
        .lte("scheduled_at", nowIso)
        .order("scheduled_at", { ascending: true })
        .limit(SOCIAL_PUBLISH_CAP);
      if (duePostsErr) {
        return json({
          ...internalError(action, duePostsErr, "due posts could not be read"),
          reason: "social_publish_due_read_failed",
          /* The reaper above already ran and already wrote. Dropping its result
           * because the NEXT read failed would hide a state change from the one
           * caller that can see it. */
          stuck_reaped: stuckReaped.length ? stuckReaped : undefined,
          stuck_unreadable: stuckUnread.length ? stuckUnread : undefined,
        }, 500);
      }
      /* THE TWO READS `decidePublish` IS MADE OF, AND WHAT THEY BLOCK.
       *
       * Neither is a display: an empty `leadRows` is "Nobody runs Social" and
       * an empty `accountRows` is "connect linkedin" — both `needs_you`, both
       * WRITTEN onto the post as `status: "blocked"` with a reason that is not
       * true, and both minting a card in the one queue that is supposed to hold
       * only real decisions. `blocked` is not a state the clock leaves: no tick
       * ever re-reads it, so a post blocked on a bad minute never goes out and
       * the founder is told their account is disconnected when it is connected.
       *
       * Every due post in this pass depends on these two rows, so a pass that
       * could not read them decides nothing and writes nothing. 500, matching
       * the due-post read above, and the reaper's own result still travels —
       * it already ran and already wrote. */
      const { data: accountRows, error: accountRowsErr } = await sr.from("social_account").select("*")
        .eq("workspace_id", workspaceId);
      const { data: leadRows, error: leadRowsErr } = await sr.from("agents")
        .select("id, display_name, status, hire_phase, outcome_owner, leads_department_id")
        .eq("workspace_id", workspaceId)
        .eq("leads_department_id", SOCIAL_DEPARTMENT_ID);
      if (accountRowsErr || leadRowsErr) {
        const failed = accountRowsErr || leadRowsErr;
        return json({
          ...internalError(action, failed, "the accounts and lead this tick publishes under could not be read"),
          reason: accountRowsErr ? "social_accounts_read_failed" : "social_lead_read_failed",
          stuck_reaped: stuckReaped.length ? stuckReaped : undefined,
          stuck_unreadable: stuckUnread.length ? stuckUnread : undefined,
        }, 500);
      }
      const lead = existingDepartmentLead(leadRows || [], SOCIAL_DEPARTMENT_ID);

      const results = [];
      /* The first write that failed to record a published post's outcome, if
       * any — set once, and it ends the pass (see below). */
      let outcomeWriteFailure: unknown = null;
      for (const post of duePosts || []) {
        // Re-checked here rather than trusted from the query: the row is what
        // decides, and a status filter is not the invariant.
        if (!isDue(post, nowIso)) continue;
        const decision = decidePublish({ post, lead, accounts: accountRows || [], now: nowIso });
        if (!decision.allow) {
          await sr.from("social_post").update({
            status: "blocked",
            blocked_reason: decision.error,
            updated_at: nowIso,
          }).eq("id", post.id).eq("workspace_id", workspaceId);
          /* THE DECISION SAID THE USER WAS NEEDED, AND NOBODY TOLD THEM.
           *
           * `decidePublish` sets `needs_you: true` for exactly the cases §4 calls
           * escalations — no lead, no founder approval on record, no connected
           * account, a dead token. Until now that field was read at ZERO sites:
           * the post was marked blocked, a reason went into a column, and the
           * loop moved on. A credential that died was caught BEFORE publishing
           * and produced silence, while the same credential dying DURING a
           * publish minted an approval sixty lines below.
           *
           * The promise is that only real decisions reach them. This was the
           * inverse and the more dangerous half: a real decision that reached
           * nobody. Deduped on the exact open question, the shape the reconnect
           * path already uses, so a clock ticking every five minutes cannot turn
           * one dead token into a queue of identical cards. */
          if (decision.needs_you) {
            const blockedQuestion = `Social: ${decision.error}`;
            /* `hasOpenApproval`, not `maybeSingle()`: two open duplicates made
             * that read answer `{data: null, error: PGRST116}` and the guard
             * inserted a third, for ever. See _shared/open-approval.ts. */
            const openAlready = await hasOpenApproval(sr, workspaceId, { question: blockedQuestion });
            if (!openAlready.open) {
              await sr.from("approvals").insert({
                workspace_id: workspaceId,
                question: blockedQuestion,
                kind: "judgment",
                options: ["fix it", "leave it"],
                raised_by: lead?.display_name || "Social",
                owner_email: workspace.owner_email,
                workspace_member_emails: members,
                acl_epoch: workspace.acl_epoch || 0,
              });
            }
          }
          results.push({
            post_id: post.id,
            status: "blocked",
            reason: decision.reason,
            needs_you: Boolean(decision.needs_you),
          });
          continue;
        }
        if (!adapter) {
          await sr.from("social_post").update({
            status: "blocked",
            blocked_reason: NO_PUBLISHER,
            updated_at: nowIso,
          }).eq("id", post.id).eq("workspace_id", workspaceId);
          results.push({ post_id: post.id, status: "blocked", reason: "no_publisher" });
          continue;
        }
        // The publisher fetches the file itself, so it needs a URL it can read
        // — signed, short-lived, and minted only now. A permanently public
        // bucket would mean every unpublished campaign is one guessed path away
        // from being readable by anyone.
        const postMediaIds = Array.isArray(post.media_ids) ? post.media_ids.map(String) : [];
        const mediaUrls: string[] = [];
        if (postMediaIds.length) {
          /* An unreadable attachment list is not a missing attachment.
           * `checkPostMedia([], …)` answers "media_required" or "did not
           * finish uploading" and the post is WRITTEN `blocked` on a file that
           * is sitting in the bucket, ready — a terminal state for a post that
           * was fine. This post keeps its `scheduled` status and its hour, and
           * is reported as skipped rather than silently missing from the run's
           * own results. The next tick reads it again. */
          const { data: rows, error: mediaRowsErr } = await sr.from("social_media").select("*")
            .eq("workspace_id", workspaceId).in("id", postMediaIds);
          if (mediaRowsErr) {
            results.push({
              post_id: post.id,
              status: "skipped",
              reason: "media_read_failed",
              why: mediaRowsErr.message || "the attached files could not be read",
            });
            continue;
          }
          const ready = checkPostMedia(rows || [], decision.networks);
          if (!ready.ok) {
            // §4 names "required media missing" as an escalation, not a skip.
            await sr.from("social_post").update({
              status: "blocked",
              blocked_reason: ready.error,
              updated_at: nowIso,
            }).eq("id", post.id).eq("workspace_id", workspaceId);
            results.push({ post_id: post.id, status: "blocked", reason: ready.reason });
            continue;
          }
          for (const row of rows || []) {
            /* A refused signature leaves the count short, and the check below
             * blocks the post — decided here, not dropped. */
            const { data: signed, error: signErr } = await sr.storage.from(MEDIA_BUCKET)
              .createSignedUrl(String(row.storage_path), SOCIAL_MEDIA_URL_TTL_SEC);
            if (!signErr && signed?.signedUrl) mediaUrls.push(signed.signedUrl);
          }
          if (mediaUrls.length !== (rows || []).length) {
            // Publishing half the attachments is not publishing the post the user
            // wrote. Unknown would be a lie too — nothing was sent.
            await sr.from("social_post").update({
              status: "blocked",
              blocked_reason: "The attached files could not be prepared for the publisher. Nothing was sent.",
              updated_at: nowIso,
            }).eq("id", post.id).eq("workspace_id", workspaceId);
            results.push({ post_id: post.id, status: "blocked", reason: "media_unreadable" });
            continue;
          }
        }
        /* THE CLAIM, AND IT HAS TO BE ABLE TO LOSE.
         *
         * This was an unconditional UPDATE — no `.eq("status", …)`, no
         * `.select()`, no check of what it matched. An unconditional write
         * cannot lose a race, so it cannot detect one: two overlapping ticks
         * both "claimed" the post and both published it, under the company's
         * own accounts, and a published post is the one effect this file's
         * header names as unrecallable.
         *
         * The window is not milliseconds. Everything between the due-post
         * select and this line is inside it — the accounts read, the agents
         * read, decidePublish, the media read, a signed-URL round trip per
         * attachment, and for the Nth post of a batch every network publish for
         * posts 1..N-1. The clock fires every five minutes and returns
         * immediately, so a run still inside that window when the next tick
         * lands has its rows re-selected as `scheduled`.
         *
         * `.eq("status", "scheduled")` makes it a compare-and-set, and `?.id`
         * reads the answer the way the rest of this plane learned to on
         * 2026-08-17: an UPDATE that matched no row hands back a composite of
         * nulls, which is truthy (see 20260824090000). A lost claim is REPORTED
         * — a post missing from the run's own results reads exactly like a post
         * that was never due.
         *
         * `.lte("scheduled_at", nowIso)` because the status alone does not say
         * the post is still due: the user can move it while this batch is with the
         * network, and reschedule keeps it `scheduled`. Without this the claim
         * matched and the post went out now, from the stale row
         * (a-post-the-user-moved-is-not-published-at-the-old-time.test.mjs). */
        const { data: claimed, error: claimErr } = await sr.from("social_post")
          .update({ status: "publishing", updated_at: nowIso })
          .eq("id", post.id)
          .eq("workspace_id", workspaceId)
          .eq("status", "scheduled")
          .lte("scheduled_at", nowIso)
          .select("id")
          .maybeSingle();
        /* A refused claim publishes nothing and the post stays `scheduled` for
         * the next tick — but it is not "another tick has it", and the run's
         * results must not say so. */
        if (claimErr) {
          results.push({
            post_id: post.id,
            status: "skipped",
            reason: "post_claim_write_failed",
            why: sliceChars(String(claimErr.message || claimErr.code || "update failed"), 300),
          });
          continue;
        }
        if (!claimed?.id) {
          results.push({
            post_id: post.id,
            status: "skipped",
            reason: "already_claimed_by_another_tick",
            why: "another tick took it, or it was moved after this tick read it",
          });
          continue;
        }
        const outcome = await publishPost({
          post: { ...post, media_urls: mediaUrls },
          accounts: accountRows || [],
          networks: decision.networks,
          adapter,
        });
        /* THE RECORD OF AN UNRECALLABLE EFFECT IS READ BACK, NOT ASSUMED.
         *
         * Both writes below used to drop their `error`. With only the terminal
         * update failing, the tick answered ok:true with the post "live", the
         * row stayed `publishing`, and the reaper later called it `unknown` —
         * a state `reschedule` accepts — about a post that went out. Now a
         * failed attempt row or a terminal update that fails twice is
         * reported on the post (`outcome_write_failed`), logged, the tick
         * answers 500, and nothing further is published this pass. The
         * attempt rows go first: they are what the reaper reads to tell a
         * published post from an unknown one. */
        let outcomeWriteErr: unknown = null;
        for (const attempt of outcome.attempts) {
          const { error: attemptErr } = await sr.from("social_publish_attempt").insert({
            workspace_id: workspaceId,
            post_id: post.id,
            network: attempt.network,
            status: attempt.status,
            external_post_id: attempt.external_post_id,
            permalink: attempt.permalink,
            error: attempt.error,
          });
          if (attemptErr) {
            logInternalError(`${action}.attempt_write`, attemptErr);
            outcomeWriteErr = outcomeWriteErr || attemptErr;
          }
        }
        // A dead credential is the account's problem, not the post's: marking
        // it here is what turns the next tick's refusal into "reconnect
        // Instagram" rather than a second identical failure (§4).
        for (const network of outcome.reconnect) {
          await sr.from("social_account").update({
            status: "needs_reconnect",
            disconnected_reason: "the platform rejected this account's access",
            updated_at: nowIso,
          }).eq("workspace_id", workspaceId).eq("network", network);
          // §5.5 — into the ONE queue, as an ordinary judgment item. Not a
          // Social inbox, not a badge counted somewhere else. Deduped on the
          // open question so a network that fails every five minutes asks them
          // once rather than filling the queue it exists to keep short.
          const question = `Reconnect ${network} — its access expired and posts cannot go out.`;
          // See _shared/open-approval.ts — an existence check is not maybeSingle().
          const already = await hasOpenApproval(sr, workspaceId, { question });
          if (!already.open) {
            await sr.from("approvals").insert({
              workspace_id: workspaceId,
              question,
              kind: "judgment",
              options: ["reconnect", "leave it"],
              raised_by: lead?.display_name || "Social",
              owner_email: workspace.owner_email,
              workspace_member_emails: members,
              acl_epoch: workspace.acl_epoch || 0,
            });
          }
        }
        const update = postUpdateFromOutcome(outcome);
        /* Written at most twice: a transient fault on this one write strands
         * a published post in `publishing`, so it is tried once more. */
        let finalErr: unknown = null;
        for (const writeLabel of ["post_outcome_write", "post_outcome_write_retry"]) {
          ({ error: finalErr } = await sr.from("social_post").update({ ...update, updated_at: nowIso })
            .eq("id", post.id).eq("workspace_id", workspaceId));
          if (!finalErr) break;
          logInternalError(`${action}.${writeLabel}`, finalErr);
        }
        if (finalErr) outcomeWriteErr = outcomeWriteErr || finalErr;
        if (outcomeWriteErr) {
          results.push({
            post_id: post.id,
            status: update.status,
            outcome_write_failed: true,
            post_row_written: !finalErr,
            reconnect: outcome.reconnect,
          });
          outcomeWriteFailure = outcomeWriteErr;
          break;
        }
        results.push({ post_id: post.id, status: update.status, reconnect: outcome.reconnect });
      }
      if (outcomeWriteFailure) {
        return json({
          ...internalError(
            action,
            outcomeWriteFailure,
            "A post went out but its outcome could not be fully recorded — nothing further was published this pass.",
          ),
          ok: false,
          reason: "social_outcome_write_failed",
          checked: (duePosts || []).length,
          results,
          stuck_reaped: stuckReaped.length ? stuckReaped : undefined,
          stuck_unreadable: stuckUnread.length ? stuckUnread : undefined,
        }, 500);
      }
      return json({
        ok: true,
        checked: (duePosts || []).length,
        results,
        /* Named only when there was something to say. A post that was stranded
         * mid-publish and has now been told the truth about itself is a fact
         * about this tick, and the cron's own log is the only place it exists.
         * `stuck_unreadable` is the §38 half: rows this pass could not read or
         * could not write are NOT reported as "none stuck". */
        stuck_reaped: stuckReaped.length ? stuckReaped : undefined,
        stuck_unreadable: stuckUnread.length ? stuckUnread : undefined,
      });
    }

    if (action === "create_objective") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const statement = sliceChars(String(body.statement || body.goal || "").trim(), 4000);
      if (!statement) return json({ error: "statement is required" }, 400);
      let ownerAgentId = body.owner_agent_id ? String(body.owner_agent_id) : null;
      if (!ownerAgentId && body.agent_id) ownerAgentId = String(body.agent_id);
      if (ownerAgentId) {
        const ownerRead = await readRow(sr.from("agents").select("id, status, hire_phase")
          .eq("id", ownerAgentId).eq("workspace_id", workspaceId).maybeSingle());
        if (ownerRead.error) {
          return json(readRefusal({
            reason: "agent_read_failed",
            fault: ownerRead.error,
            sentence: "That owner could not be read, so the objective was not created.",
          }), 500);
        }
        if (!ownerRead.row) return json({ error: "owner agent not found in this workspace" }, 404);
        // An archived employee — retired, or a hire that never happened — is
        // off the team, and `advance` never routes to one (its owner read is
        // `.neq("status", "archived")`), so the user cannot own an objective (audit F8).
        const ownerNotActive = String(ownerRead.row.status || "") === "archived"
          ? agentTakesNoWork(ownerRead.row, "the objective was not created")
          : null;
        if (ownerNotActive) return json({ error: ownerNotActive, reason: "agent_not_active" }, 409);
      }
      /* THEIR STEPS, WHEN THE USER WROTE ANY (2026-08-21). The UI has sent
       * `body.plan` since the Objectives editor shipped and this handler
       * silently discarded it. Now: a malformed plan is a 400 with a
       * sentence (never a silent drop), a MISSING plan stays fine, and a
       * valid plan is stored bounded — ≤12 steps, goals trimmed/capped,
       * done_when only a verifier NAME (G-4: command text is refused, not
       * stored). The advance loop then delegates the steps one at a time. */
      const planCheck = validatePlanInput(body.plan, DONE_WHEN_VERIFIER_NAMES);
      if (!planCheck.ok) {
        return json({ error: planCheck.error, accepted_done_when: DONE_WHEN_VERIFIER_NAMES }, 400);
      }
      const { data: objective, error: objErr } = await sr.from("objectives").insert({
        workspace_id: workspaceId,
        statement,
        target: body.target ? sliceChars(String(body.target), 500) : null,
        horizon: body.horizon ? sliceChars(String(body.horizon), 120) : null,
        department_id: body.department_id ? String(body.department_id) : null,
        owner_agent_id: ownerAgentId,
        status: "open",
        ...(planCheck.plan ? { plan: planCheck.plan } : {}),
      }).select("*").maybeSingle();
      if (objErr || !objective) {
        // The database's sentence is only CLASSIFIED here, never returned.
        const msg = objErr?.message || "";
        // A schema refusal names its migration instead of being a bare 500.
        const hint = planCheck.plan && /\bplan\b/i.test(msg)
          ? " — apply supabase/migrations/20260821100000_objective_plan.sql, then retry"
          : "";
        return json(internalError(action, objErr || "create_objective wrote no row", `create_objective failed${hint}`), 500);
      }
      return json({
        ok: true,
        objective,
        objective_id: objective.id,
        next: "Nothing has run yet — the next tick picks this up if an employee, a repo, and this machine are online.",
      });
    }

    /**
     * The founder STOPS an outcome — the counterpart of stating one.
     *
     * `src/lib/os-api.js:cancelObjective` and `OS.runtime.jsx:638` have sent
     * this since the Objectives surface shipped; the Supabase plane answered
     * `unknown action: cancel_objective` (400) for every one of them, so the
     * only exit from an objective on the live plane was `advance` closing it
     * from a verdict. A founder could start work the user could not stop.
     *
     * Cancelling is NOT achieving. This handler writes `status: "cancelled"`
     * and a sentence naming who did it, and deliberately writes NO
     * `outcome_evidence` and NO verdict — `outcome_evidence` is the audit
     * wire for a close that a stranger can recompute (migration
     * 20260821090000), and a founder pressing Stop is not a recomputation.
     * `advance`'s observe close is the only writer of that field.
     *
     * Missions already delegated are NOT killed here. They are leased by a
     * real machine and stopping one is `stwin`'s job — the cloud claiming to
     * have stopped a live tool session is the most expensive kind of fiction.
     * Cancelling means the manager creates no MORE work, and the answer says
     * exactly that, counted from rows rather than asserted.
     */
    if (action === "cancel_objective") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const objectiveId = String(body.objective_id || "").trim();
      if (!objectiveId) return json({ error: "objective_id is required" }, 400);
      const { data: objective, error: loadErr } = await sr
        .from("objectives")
        .select("*")
        .eq("id", objectiveId)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (loadErr) return json({ ...internalError(action, loadErr) }, 500);
      if (!objective) return json({ error: "objective not found" }, 404);
      const currentStatus = String(objective.status || "");
      if (TERMINAL_OBJECTIVE_STATUSES.includes(currentStatus)) {
        return json({
          error: `objective is ${currentStatus} — a finished outcome cannot be cancelled`,
          status_now: currentStatus,
        }, 409);
      }
      const cancelledAt = new Date().toISOString();
      const { data: cancelled, error: cancelErr } = await sr
        .from("objectives")
        .update({
          status: "cancelled",
          outcome_summary: `Cancelled by ${email}.`,
          updated_at: cancelledAt,
        })
        .eq("id", objectiveId)
        .eq("workspace_id", workspaceId)
        /* The same status guard `advance` uses: a tick that closed this
         * objective between the read above and this write must WIN, and this
         * call must report that rather than overwrite a real outcome with a
         * cancellation. */
        .in("status", [...OPEN_OBJECTIVE_STATUSES])
        .select("*")
        .maybeSingle();
      if (cancelErr || !cancelled) {
        // The database's sentence is only CLASSIFIED here, never returned.
        const msg = cancelErr?.message || "";
        // A schema refusal names its migration instead of being a bare 500.
        const hint = /outcome_summary/i.test(msg)
          ? " — apply supabase/migrations/20260821090000_objective_terminal_close.sql, then retry"
          : "";
        return json(internalError(
          action,
          cancelErr,
          cancelErr
            ? `the objective could not be cancelled${hint}`
            : "objective cancel wrote no row — status raced to terminal, or the schema refused it",
        ), cancelErr ? 500 : 409);
      }
      /* Counted, never asserted. `null` when the read failed is the honest
       * answer — the note then says nothing about missions rather than
       * claiming there were none. */
      // A plan proposed for an objective that no longer exists is not a
      // question: close its card, so Needs You does not offer a plan nothing
      // will ever run (review 2026-09-24).
      await sr.from("approvals")
        .update({ answered: true, answer: "deny", answered_by: "policy", answered_at: cancelledAt, updated_at: cancelledAt })
        .eq("workspace_id", workspaceId).eq("objective_id", objectiveId)
        .eq("pattern", "plan_proposal").eq("answered", false);
      const { data: inFlight, error: inFlightErr } = await sr
        .from("missions")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("objective_id", objectiveId)
        /* "running" is the only open mission status this plane writes — a
         * mission is inserted running and claimed by lease; there is no
         * "queued" row to count. Matches report/index.ts's claim read. */
        .eq("status", "running")
        .limit(40);
      const runningCount = inFlightErr ? null : (inFlight || []).length;
      return json({
        ok: true,
        objective: cancelled,
        objective_id: cancelled.id,
        was: currentStatus,
        missions_still_running: runningCount,
        note: runningCount == null
          ? "Cancelled. The company creates no more work for this outcome; missions already delegated were not counted (mission read failed)."
          : runningCount > 0
            ? `Cancelled. ${runningCount} mission(s) already delegated keep running under the Runtime — open each one in Mission Control and press "Stop this mission" (cancel_mission).`
            : "Cancelled. The company creates no more work for this outcome; nothing was left running.",
      });
    }


    /**
     * The founder STOPS ONE MISSION — the control the sentence above pointed at.
     *
     * Found live 2026-08-26 (BACKLOG P0 part C): `cancel_objective`'s note said
     * "stop those from Mission Control", and Mission Control had no such
     * control, because this plane served no `cancel_mission`. Clearing a
     * zombie mission — leased by a machine that went away, or one the founder
     * simply no longer wanted — meant a service-role write against the live
     * database. That is the Governor's job done by hand at the console, which
     * is the opposite of a control plane.
     *
     * WHAT THIS DOES, AND THE WORD IT USES.
     *
     *   · Sets `status: "failed"`. NOT `cancelled`: the mission status
     *     vocabulary on this plane is the four words `close_mission` accepts —
     *     `completed | failed | refused | inconclusive` (20260901130000), and
     *     that migration's own header says adding a word is a migration that
     *     must first resolve a naming collision, not a string a handler picks.
     *     `failed` is the word this plane ALREADY writes for the one founder
     *     stop it had — `advance`'s `reap` of a silent mission the founder
     *     approved stopping ("mission … marked failed") — and for a capped
     *     mission (20260821170000). The tension is real and stated: §38 says
     *     Failed means FAILED, and a stopped mission was not measured to have
     *     failed. So the `summary` says who stopped it, the `mission_steps`
     *     note says so, `mission_outcomes` records ABANDONED (the outcome
     *     vocabulary's word for "nobody finished it"), and the response says
     *     `status_now: "failed"` out loud rather than letting a reader infer
     *     it. A `cancelled` mission status is a later migration's decision.
     *   · RELEASES THE LEASE: `lease_holder` and `leased_at` go to NULL, the
     *     same two columns `close_mission` clears. A worker still holding the
     *     old claim token cannot report a step (the lease check refuses),
     *     cannot close (`close_mission` requires `status = 'running'`), and
     *     cannot re-claim (only `running` rows are claimable). It cannot keep
     *     the mission. It CAN still call `verify`, which grades closed
     *     missions; the outcome row written here is the first word and a
     *     later grading does not overwrite it.
     *   · Does NOT kill a tool session. A session already running on the
     *     founder's Mac is stwin's to stop; the cloud claiming to have stopped
     *     it is the most expensive fiction this product could tell. The note
     *     says so.
     *   · Does NOT refund the run. `reserve_mission_run` was spent when the
     *     mission was enqueued, and a stop is not an enqueue failure — the
     *     capped-mission transition does not refund either.
     *   · NEVER records a PASS or a FAIL. This branch has no write to the
     *     grading table and a test says so. A founder pressing Stop is not a
     *     measurement (§21).
     *   · A person, not a machine. A CLI token is the workspace's own machine
     *     credential; a worker stopping missions is the worker acting as the
     *     Governor (§19), the same reason `revoke_cli_token` refuses it. So
     *     after the owner gate, every non-browser principal is refused.
     *
     * The status guard `.in("status", OPEN)` is the race resolution, exactly
     * as in `reap`: a worker that closed this mission between the read and the
     * write WINS, and this call reports that instead of overwriting a real
     * close with a stop.
     *
     * (This comment sits inside the PREVIOUS branch's test window —
     * `founder-can-stop-and-clarify.test.mjs`'s `branch()` slices from one
     * `if (action ===` to the next — and inside the tenant scan's text search
     * for `.from("<table>")`. That is why it names no table with that syntax
     * and avoids that test's forbidden words. Measured, not stylistic.)
     */
    if (action === "cancel_mission") {
      /* Principal first, gate second — the order `revoke_cli_token` uses.
       * Until 2026-09-17 the owner gate waved `cli_token` through, so this
       * refusal was the only thing standing between a worker and the stop
       * button; now the gate refuses every machine mode itself, and had it
       * run first this named reason would have become unreachable — a dead
       * refusal that `every-refusal-this-plane-can-emit-is-named-somewhere`
       * would still count as covered. The worker is told WHY (§19), not just
       * that it is not the owner. */
      if (auth.mode !== "user_jwt") {
        return json({
          error: "a mission is stopped by a person — a machine credential cannot stop the work it may be running (§19)",
          reason: "machine_cannot_stop_mission",
        }, 403);
      }
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const missionId = String(body.mission_id || "").trim();
      if (!missionId) return json({ error: "mission_id is required" }, 400);
      const stopReason = sliceChars(String(body.reason || "").trim(), 300);
      const { data: mission, error: missionLoadErr } = await sr
        .from("missions")
        .select("id, status, agent_id, kind, lease_holder, leased_at")
        .eq("id", missionId)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (missionLoadErr) return json({ ...internalError(action, missionLoadErr) }, 500);
      if (!mission) return json({ error: "mission not found" }, 404);
      const STOPPABLE = ["running", "verifying"];
      const wasStatus = String(mission.status || "");
      if (!STOPPABLE.includes(wasStatus)) {
        return json({
          error: `mission is ${wasStatus} — a finished mission cannot be stopped`,
          reason: "mission_already_terminal",
          status_now: wasStatus,
        }, 409);
      }
      const leaseWasHeld = Boolean(mission.lease_holder);
      const stoppedAt = new Date().toISOString();
      /* THEIR STOP IS A COLUMN (TECH-DEBT E5). `founder_stopped_at` is what
       * `founderStopped` (_shared/super-agent-observe-edge.ts) reads, so
       * `advance` holds an objective's work the user stopped and asks them, instead
       * of re-enqueueing it as a retry. Only this handler writes it. The
       * summary is the sentence the user reads; it is parsed only for a row from a
       * plane that has no column yet. A plane the migration has not reached
       * refuses the column by name, and the stop is written without it — a
       * stop button that 500s until `db push` is the outage the retry exists
       * to prevent. */
      const stopSummary = founderStopSummary(email, stopReason);
      const stopWrite = (withMarker: boolean) => sr
        .from("missions")
        .update({
          status: "failed",
          summary: stopSummary,
          lease_holder: null,
          leased_at: null,
          updated_at: stoppedAt,
          ...(withMarker ? { [FOUNDER_STOP_COLUMN]: stoppedAt } : {}),
        })
        .eq("id", missionId)
        .eq("workspace_id", workspaceId)
        .in("status", STOPPABLE)
        .select("id, status, agent_id, kind")
        .maybeSingle();
      let { data: stopped, error: stopErr } = await stopWrite(true);
      if (stopErr && isMissingFounderStopColumn(stopErr)) {
        ({ data: stopped, error: stopErr } = await stopWrite(false));
      }
      if (stopErr) return json({ ...internalError(action, stopErr) }, 500);
      if (!stopped) {
        return json({
          error: "mission stop wrote no row — it reached a terminal status between the read and the write, and that result stands",
          reason: "mission_already_terminal",
        }, 409);
      }
      /* The record of who stopped it and why, as a `note` — the one step kind
       * that can never be read as evidence (`verdict-write.ts` reads only
       * `kind === "verify"`). Best-effort after the stop is committed: a
       * missing note must not un-stop the mission, and the response says
       * whether it landed rather than assuming. */
      let stepRecorded = false;
      try {
        const { data: lastStep, error: seqErr } = await sr
          .from("mission_steps")
          .select("seq")
          .eq("mission_id", missionId)
          .eq("workspace_id", workspaceId)
          .order("seq", { ascending: false })
          .limit(1)
          .maybeSingle();
        /* An unread seq is not seq 0 — the note would land on top of step 1.
         * Not written, and `step_recorded: false` says so. */
        const { error: stepErr } = seqErr ? { error: seqErr } : await sr.from("mission_steps").insert({
          mission_id: missionId,
          workspace_id: workspaceId,
          seq: Number(lastStep?.seq || 0) + 1,
          kind: "note",
          title: "Stopped by the founder",
          detail: stopSummary,
          payload: {
            source: "founder_stop",
            stopped_by: email,
            reason: stopReason || null,
            was_status: wasStatus,
            lease_released: leaseWasHeld,
            status_written: "failed",
          },
        });
        stepRecorded = !stepErr;
      } catch {
        stepRecorded = false;
      }
      /* Nobody finished it: ABANDONED, the outcome vocabulary's own word,
       * through `mission-outcome-write.ts` — `human_touches` is counted off
       * `approvals`, every cost column is NULL (nothing here measures one).
       * Idempotent on the unique mission_id; never throws. */
      const outcome = await writeMissionOutcome(sr, {
        workspaceId,
        missionId,
        verdict: "ABANDONED",
        employeeId: stopped.agent_id,
        workflowKind: stopped.kind,
      });
      return json({
        ok: true,
        mission_id: missionId,
        was: wasStatus,
        status_now: "failed",
        lease_released: leaseWasHeld,
        step_recorded: stepRecorded,
        mission_outcome: outcome.outcome_status,
        note: (leaseWasHeld
          ? "Stopped. Its machine lease is released — no worker can report on, close or re-claim it. "
          : "Stopped. It was not leased — no worker can claim it now. ")
          + "Recorded as failed, the only terminal word this plane has for a mission nobody finished; "
          + "the summary says you stopped it. A tool session already running on your machine is not killed "
          + "from here — stop it there. No verdict was written.",
      });
    }

    /**
     * The founder names what success means on an objective that has none.
     *
     * The actable answer to a Super Agent `no_target` block. Same gate as
     * stating an outcome — direction is the founder's job. It writes ONE
     * field, `target`, and starts nothing: the next tick plans.
     *
     * A terminal objective refuses (409). Rewriting what success meant for an
     * outcome that already ended would rewrite the record of whether it was
     * reached — the same reason `cancel_objective` refuses one.
     */
    if (action === "clarify_objective") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const objectiveId = String(body.objective_id || "").trim();
      if (!objectiveId) return json({ error: "objective_id is required" }, 400);
      const target = String(body.target || "").trim();
      if (!target) {
        return json({ error: "target is required — what would be true if this succeeded?" }, 400);
      }
      const { data: objective, error: clarifyLoadErr } = await sr
        .from("objectives")
        .select("*")
        .eq("id", objectiveId)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (clarifyLoadErr) return json({ ...internalError(action, clarifyLoadErr) }, 500);
      if (!objective) return json({ error: "objective not found" }, 404);
      const statusNow = String(objective.status || "");
      if (TERMINAL_OBJECTIVE_STATUSES.includes(statusNow)) {
        return json({
          error: `objective is ${statusNow} — its definition of success cannot change`,
          status_now: statusNow,
        }, 409);
      }
      /* Unstick a block that was waiting on this exact answer. Only from
       * "blocked": every other open status is already something the tick can
       * act on, and moving it would invent a transition nobody asked for. */
      const patch: Record<string, unknown> = {
        target: sliceChars(target, 500),
        updated_at: new Date().toISOString(),
      };
      if (statusNow === "blocked") patch.status = "planning";
      const { data: clarified, error: clarifyErr } = await sr
        .from("objectives")
        .update(patch)
        .eq("id", objectiveId)
        .eq("workspace_id", workspaceId)
        .in("status", [...OPEN_OBJECTIVE_STATUSES])
        .select("*")
        .maybeSingle();
      if (clarifyErr || !clarified) {
        return json({
          ...internalError(
            action,
            clarifyErr,
            clarifyErr
              ? "the objective's target could not be written"
              : "objective target wrote no row — status raced to terminal before the write",
          ),
        }, clarifyErr ? 500 : 409);
      }
      /* Counted, never asserted. This was a fixed "Nothing has run yet" for
       * every objective, executing ones with finished missions included — a
       * fact about work nothing here had read. A read that fails says nothing
       * about history rather than guess
       * (naming-success-does-not-say-nothing-has-run-when-work-has.test.mjs). */
      const { data: priorWork, error: priorWorkErr } = await sr
        .from("missions")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("objective_id", objectiveId)
        .limit(1);
      const next = priorWorkErr
        ? "Target recorded. Its missions could not be read, so nothing is said here about what has run."
        : (priorWork || []).length
          ? "Target recorded. Work already started for this objective stays as it is; the new target is checked on the next tick."
          : "Target recorded. Nothing has run yet — the next tick picks this up if an employee, a repo, and this machine are online.";
      return json({
        ok: true,
        objective: clarified,
        objective_id: clarified.id,
        state: String(clarified.status || statusNow),
        next,
      });
    }

    if (action === "start_repo_scan") {
      /* Stage 3: enqueue a deterministic local scan of a registered repo. A
       * copy of start_machine_mission's gate order on purpose — every refusal
       * precedes reserve_mission_run — with three deliberate differences:
       * kind is scan_queue (an old worker cannot see it), the executor is
       * cli://scan (no model, no tokens), and dedupe is scan:<repo>:<day> so
       * "scan now" pressed twice in one day is one scan. */
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);

      const scanRegistered = await loadActiveRepositories(sr, workspaceId);
      if (scanRegistered.error) {
        return json({ ...internalError(action, scanRegistered.error, "registered repositories could not be read"), reason: "repositories_read_failed" }, 500);
      }
      const scanRepos = scanRegistered.rows;
      const scanRepo = resolveMachineRepo({
        bodyRepo: body.repo,
        agentRepo: null,
        registered: scanRepos,
      });
      if (!scanRepo || !isRegisteredRepo(scanRepo, scanRepos)) {
        return json({
          error: "repository required — register the repo before scanning it",
          reason: "scan_repo_unregistered",
          blocked: {
            missing: "registered repo",
            why: "a company map binds to a registered repository row",
            do: "Register owner/name, then scan again",
          },
        }, scanRepo ? 403 : 400);
      }

      /* A scan is work on the repository, so "ask me before any work on" it
       * holds it. Its bar is intrinsic — it is done when the map is derived —
       * so a require_target rule is answered by naming that bar. */
      const scanRuled = policyStartRefusal(action, await policyGateForStart(sr, workspaceId, {
        goal: `Derive the company map of ${scanRepo}`,
        target: `the company map of ${scanRepo}`,
        repo: scanRepo,
      }));
      if (scanRuled) return json(scanRuled.body, scanRuled.status);

      const { data: reserved, error: reserveErr } = await sr.rpc("reserve_mission_run", {
        p_workspace_id: workspaceId,
      });
      /* A reserve that ERRORED is a server fault, not the run cap (audit F113). */
      if (reserveErr) {
        return json({
          ...internalError(action, reserveErr, "The run could not be reserved just now — nothing was started; retry in a moment."),
          reason: "run_reserve_failed",
        }, 503);
      }
      if (!reserved?.id) {
        return json({ error: runCapRefusal(workspace?.plan), upgrade: true }, 402);
      }

      const day = new Date().toISOString().slice(0, 10);
      /* Review finding (2026-08-29): the plain daily key made a FAILED scan
       * unretryable until UTC midnight — "Scan now" answered idempotent:true
       * pointing at a dead mission. The key now carries the count of prior
       * closed attempts, so a closed scan opens exactly one new slot (two
       * rapid clicks still collapse via the unique index) while a live scan
       * stays idempotent. */
      /* Unread is not "no scan today": the key below would be computed from a
       * count of zero, and "Scan now" would answer idempotent over today's
       * FAILED scan — the exact defect the retry key exists to close. */
      const scanDayKey = `scan:${scanRepo}:${day}`;
      const { data: priorScanRows, error: priorScansErr } = await sr.from("missions").select("id, status, dedupe_key")
        .eq("workspace_id", workspaceId)
        .like("dedupe_key", `${scanDayKey}%`);
      if (priorScansErr) {
        await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
        return json(readRefusal({
          reason: "mission_read_failed",
          fault: priorScansErr,
          sentence: "Today's scans of this repository could not be read, so no scan was queued.",
        }), 503);
      }
      /* The LIKE is only the coarse read: `_` is a LIKE wildcard and a
       * GitHub name may carry it, so `scan:acme/web_app:<day>%` also matches
       * today's scan of acme/web-app (F92). Only this repository's own keys
       * — the daily key and its `:rN` retry slots — count. */
      const priorScans = (priorScanRows || []).filter((m) => {
        const key = String(m.dedupe_key ?? "");
        return key === scanDayKey
          || (key.startsWith(scanDayKey) && /^:r\d+$/.test(key.slice(scanDayKey.length)));
      });
      /* "Already queued" is true only of a scan still open. A scan that
       * closed today — completed, inconclusive, cancelled, failed — is not
       * queued, so "Rescan" after it opens the next slot; counting it as
       * idempotent answered "already queued today" and queued nothing until
       * UTC midnight (F210). */
      const openScan = priorScans.find((m) =>
        (OPEN_MISSION_STATUSES as readonly string[]).includes(String(m.status)));
      if (openScan) {
        await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
        return json({ ok: true, queued: true, mission_id: openScan.id, idempotent: true });
      }
      const failedAttempts = priorScans.length;
      const dedupeKey = failedAttempts
        ? `${scanDayKey}:r${failedAttempts}`
        : scanDayKey;

      const { data: mission, error: insErr } = await sr.from("missions").insert({
        workspace_id: workspaceId,
        agent_id: null,
        environment_id: null,
        source: "cli",
        kind: SCAN_QUEUE_KIND,
        status: "running",
        title: sliceChars(`Scan ${scanRepo}`, 120),
        goal: `Derive the company map of ${scanRepo} — deterministic local scan, no model`,
        repo: scanRepo,
        executor: "cli://scan",
        dedupe_key: dedupeKey,
        done_when: null,
        summary: "Queued as repo scan",
      }).select("*").maybeSingle();
      if (insErr || !mission) {
        if (isUniqueDedupeViolation(insErr)) {
          const { data: raced } = await sr.from("missions").select("id")
            .eq("workspace_id", workspaceId).eq("dedupe_key", dedupeKey).maybeSingle();
          if (raced) {
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            return json({ ok: true, queued: true, mission_id: raced.id, idempotent: true });
          }
        }
        await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
        return json({ ...internalError(action, insErr, "scan enqueue failed") }, 500);
      }
      return json({ ok: true, queued: true, mission_id: mission.id, repo: scanRepo, scan: true });
    }

    if (action === "company_map") {
      /* The newest stored map for a repository — §38 shape: a missing map is
       * absent, never {}; a read error is named, never swallowed. */
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const repoName = String(body.repo || "").trim();
      if (!repoName) return json({ error: "repo is required" }, 400);
      /* Matched the way GitHub matches (`repoNameKey`), never by
       * lowercasing one side of an `.eq`: that answered "not registered" to
       * every repository registered with a capital letter (F91). */
      const mapRepos = await readRows(sr.from("repositories")
        .select("id, full_name").eq("workspace_id", workspaceId));
      /* "repository not registered" about a repository that is registered is
       * the exact sentence DECISIONS-2026-09-06 #2 names as founder-visible
       * fiction: the user goes and registers it again. */
      if (mapRepos.error) {
        return json(readRefusal({
          reason: "repository_read_failed",
          fault: mapRepos.error,
          sentence: "The registered repositories could not be read, so this map could not be looked up.",
        }), 500);
      }
      const repoKey = repoNameKey(repoName);
      /* Every row naming it: a workspace may still hold one repository under
       * two spellings from before the fix, with its map on either. */
      const repoIds = repoKey
        ? mapRepos.rows
          .filter((r) => repoNameKey(r.full_name) === repoKey)
          .map((r) => String(r.id))
        : [];
      if (!repoIds.length) return json({ error: "repository not registered", reason: "scan_repo_unregistered" }, 404);
      const { data: mapRow, error: mapErr } = await sr.from("company_maps")
        .select("id, map, schema, scanned_at, mission_id")
        .eq("workspace_id", workspaceId)
        .in("repository_id", repoIds)
        .order("scanned_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (mapErr) {
        const failed = internalError(action, mapErr);
        return json({ ok: false, map: null, map_error: failed.error, code: failed.code }, 500);
      }
      if (!mapRow) return json({ ok: true, map: null, map_loaded: false });
      return json({
        ok: true,
        map_loaded: true,
        map: mapRow.map,
        schema: mapRow.schema,
        scanned_at: mapRow.scanned_at,
        mission_id: mapRow.mission_id,
      });
    }

    if (action === "model_lane_usage") {
      /* WHAT THE ONE METERED THING IN THIS PRODUCT ACTUALLY COST.
       *
       * `model_lane_status` below answers "is the lane armed". It could never
       * answer "and what has it spent", because until 2026-09-04 nothing in
       * this repository recorded that a model call had happened at all — no
       * table, no counter, no log. The founder asked whether to move to cheaper
       * open models and the honest answer was that there is no number to
       * improve. `_shared/model-lane-meter.ts` is the writer; this is the
       * reader, shipping in the same commit, because a table nothing reads is
       * exactly the dead weight `mission_outcomes` diagnoses in its own header.
       *
       * IT SITS ABOVE THE STATUS HANDLER ON PURPOSE.
       * `the-model-drafts-and-never-decides.test.mjs` carves each model-lane
       * handler out of this file by slicing between the guard lines of
       * consecutive handlers, and asserts the status slice contains no
       * `.from(`. That assertion is about the STATUS probe — "asking whether
       * the lane is armed must not arm it" — so a table-reading handler placed
       * between the status guard and the routing guard would be swept into it
       * and turn it red for a reason it is not about. Above them both, the test
       * keeps measuring exactly what it means to measure.
       *
       * (Those slices are wider than their subjects: they run to the NEXT
       * handler's guard rather than to the end of their own, so any neighbour's
       * code counts as the handler's. This comment cannot quote the marker
       * strings for the same reason — doing so moved the slice into the comment
       * and turned two assertions red. Both are in the handoff, not worked
       * around silently.)
       *
       * OWNER-ONLY, AND IN THE LIST. `requireOwner` enforces only the actions
       * it has been TOLD are owner-only, so the gate below is a gate only
       * because `model_lane_usage` is named in OWNER_ONLY_WORKSPACE_ACTIONS.
       * These rows are what the company spent. */
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      // Not named `window`: a global of that name has existed in this runtime
      // family, and a query that silently read one would be the quietest
      // possible defect in a handler about honest numbers.
      const usageWindow = parseWindowHours(body.window_hours);
      if (!usageWindow.ok) return json({ error: usageWindow.error }, 400);
      let q = sr
        .from(MODEL_LANE_CALLS_TABLE)
        .select("lane_use, outcome, decision, model_served, input_tokens, output_tokens", { count: "exact" })
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(MODEL_LANE_USAGE_ROW_CAP);
      if (usageWindow.since) q = q.gte("created_at", usageWindow.since);
      /* The exact count is what makes a cut visible when the server's page
       * (`max_rows`) is smaller than the cap asked for (F191). */
      const { data: usageRows, error: usageErr, count: usageCount } = await q;
      if (usageErr) {
        /* THE LIVE STATE TODAY, not an edge case: the migration is written and
         * NOT applied — `supabase db push` is the founder's act. `measured:
         * false` with a named reason, never an empty summary: absent is not
         * empty, and a caller handed zeros here would render "0 calls" for a
         * lane that has been armed and answering all week. */
        if (isMissingModelLaneCallsRelation(usageErr)) {
          return json({
            ok: true,
            measured: false,
            reason: "model_lane_meter_absent",
            error: "the model-lane meter table has not been created on this deployment yet",
          });
        }
        return json({ ok: false, measured: false, ...internalError(action, usageErr) }, 500);
      }
      return json({
        ok: true,
        measured: true,
        ...summarizeModelLaneCalls(usageRows || [], {
          windowHours: usageWindow.hours,
          since: usageWindow.since,
          rowCap: MODEL_LANE_USAGE_ROW_CAP,
          windowRows: usageCount,
        }),
      });
    }

    if (action === "model_lane_status") {
      /* Whether the lane is ARMED, never what it is armed with.
       *
       * Added 2026-09-04 because `bin/check-secrets.js` carried
       * SESSIONTWIN_ANTHROPIC_KEY in NOT_READABLE_FROM_HERE — "no endpoint
       * reports whether it is set" — so a founder who set the secret had no
       * way to measure that the user had, and a `?` that could have been a
       * measurement is that file's own named defect. Same shape as
       * `publisher_configured` on `social_accounts` (§presence, never value):
       * a boolean and the NAMES of what is missing, both of which the caller
       * could already read in this repository. No model call, no table. */
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const armed = modelLaneConfigured();
      return json({
        ok: true,
        model_lane_configured: armed.configured,
        missing: armed.missing,
      });
    }

    if (action === "route_question") {
      /* Stage 6, ROUTING. Free prose in → the NAME of a deterministic answer
       * out, or nothing. The answer itself is composed on the client by
       * `employee-chat-facts.js` from mission rows it already holds, and that
       * module still does not know this lane exists — the model picks which
       * ledger question to ask, never what the ledger says. Same cage as the
       * other two: owner gate, dark until armed, output validated against a
       * closed set and refused when it does not fit. */
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const text = sliceChars(String(body.text || "").trim(), 500);
      if (!text) return json({ error: "text is required" }, 400);
      const armed = modelLaneConfigured();
      if (!armed.configured) {
        return json({
          ok: false,
          kind: null,
          reason: "model_lane_unconfigured",
          error: `The routing layer is dark — set ${armed.missing.join(", ")} in the function secrets to arm it.`,
        }, 503);
      }
      /* The free plan's allowance, read from the meter BEFORE the call
       * (audit F229) — see `modelLaneAllowanceRefusal`. */
      const routeAllowance = await modelLaneAllowanceRefusal(sr, workspace);
      if (routeAllowance) return json({ kind: null, ...routeAllowance.body }, routeAllowance.status);
      const lane = await callModelLane({ system: routeQuestionSystem(), prompt: text, maxTokens: 8 });
      // "none", or a word outside the closed set — an honest null either way.
      // Never the nearest match: a repaired route answers a question the user did
      // not ask, and cites a row that does not bear on it.
      const kind = lane.ok ? parseQuestionRoute(lane.text) : null;
      const routeWasNone = lane.ok
        && lane.text.trim().toLowerCase().replace(/[.\s]+$/, "") === "none";
      /* THE METER. One call, after the decision is known and above every
       * return, so a call that timed out or was refused by the decider is
       * counted exactly like one that worked — see `_shared/model-lane-meter.ts`
       * for why a success-only counter would be worse than none. It cannot
       * throw, it cannot change any answer below, and on a plane where the
       * migration has not been pushed it reports `meter_relation_missing` and
       * the route is returned unchanged. */
      const routeMeter = await recordModelLaneCall(sr, {
        workspaceId,
        use: "routing",
        meter: lane.meter,
        decision: !lane.ok ? null : kind ? "accepted" : routeWasNone ? "declined" : "invalid",
      });
      if (!lane.ok) {
        return json({ ok: false, kind: null, reason: lane.reason, error: lane.error, ...routeMeter }, 502);
      }
      if (!kind) {
        return json({
          ok: true,
          kind: null,
          ...(routeWasNone ? {} : { reason: "model_route_invalid" }),
          ...routeMeter,
        });
      }
      return json({ ok: true, kind, model: lane.model, ...routeMeter });
    }

    if (action === "compose_command") {
      /* Stage 5, LANGUAGE half. Free prose in → a PROPOSED typed command out.
       * The proposal fills the composer client-side; the founder's send is
       * the declared intent. The model's output is validated against the
       * closed grammar and refused when it does not fit — drafted, never
       * trusted. Dark until the lane is armed; the refusal names the switch. */
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const text = sliceChars(String(body.text || "").trim(), 500);
      if (!text) return json({ error: "text is required" }, 400);
      const armed = modelLaneConfigured();
      if (!armed.configured) {
        return json({
          ok: false,
          proposal: null,
          reason: "model_lane_unconfigured",
          error: `The language layer is dark — set ${armed.missing.join(", ")} in the function secrets to arm it.`,
        }, 503);
      }
      // The free plan's allowance, as in route_question above.
      const composeAllowance = await modelLaneAllowanceRefusal(sr, workspace);
      if (composeAllowance) return json({ proposal: null, ...composeAllowance.body }, composeAllowance.status);
      const lane = await callModelLane({ system: composeCommandSystem(), prompt: text });
      // NONE, or an output outside the grammar — both are an honest null,
      // never a repaired guess (model_proposal_invalid names the second).
      const proposal = lane.ok ? parseComposeProposal(lane.text) : null;
      const composeWasNone = lane.ok && lane.text.trim().toUpperCase() === "NONE";
      // The meter, as in route_question above: one call, above every return.
      const composeMeter = await recordModelLaneCall(sr, {
        workspaceId,
        use: "language",
        meter: lane.meter,
        decision: !lane.ok ? null : proposal ? "accepted" : composeWasNone ? "declined" : "invalid",
      });
      if (!lane.ok) {
        return json({ ok: false, proposal: null, reason: lane.reason, error: lane.error, ...composeMeter }, 502);
      }
      if (!proposal) {
        return json({
          ok: true,
          proposal: null,
          ...(composeWasNone ? {} : { reason: "model_proposal_invalid" }),
          ...composeMeter,
        });
      }
      return json({ ok: true, proposal, model: lane.model, ...composeMeter });
    }

    if (action === "label_company_map") {
      /* Stage 5, NAMING half. Friendly labels for scanned areas — Inferred,
       * returned beside the map and never written into it: company_maps rows
       * stay pure Detected facts. */
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const areasIn = Array.isArray(body.areas) ? body.areas.slice(0, 40) : [];
      /* The count was capped and the strings were not: 40 paths of 50 KB put
       * 2 MB on the platform's key in one call (F192). A stored map never
       * carries an area string past MAX_STRING_IN_AREA, so a longer one names
       * no area the user has — refused whole, before the lane is touched. */
      const tooLong = areasIn.filter((a: Record<string, unknown>) =>
        String(a?.path || "").length > MAX_STRING_IN_AREA
        || String(a?.language || "").length > MAX_STRING_IN_AREA);
      if (tooLong.length) {
        return json({
          error: `an area's path or language is longer than ${MAX_STRING_IN_AREA} characters — no scanned map carries one`,
          reason: "area_too_long",
        }, 400);
      }
      const sent = areasIn
        .map((a: Record<string, unknown>) => ({
          path: String(a?.path || ""),
          language: a?.language ? String(a.language) : null,
          files: Number(a?.files) || 0,
        }))
        .filter((a: { path: string }) => a.path);
      if (!sent.length) return json({ error: "areas are required" }, 400);
      const armed = modelLaneConfigured();
      if (!armed.configured) {
        return json({
          ok: false,
          labels: null,
          reason: "model_lane_unconfigured",
          error: `The naming layer is dark — set ${armed.missing.join(", ")} in the function secrets to arm it.`,
        }, 503);
      }
      // The free plan's allowance, as in route_question above.
      const labelAllowance = await modelLaneAllowanceRefusal(sr, workspace);
      if (labelAllowance) return json({ labels: null, ...labelAllowance.body }, labelAllowance.status);
      const lane = await callModelLane({
        system: labelAreasSystem(),
        prompt: JSON.stringify(sent),
      });
      const labels = lane.ok
        ? parseAreaLabels(lane.text, sent.map((a: { path: string }) => a.path))
        : null;
      /* The meter, as in the other two. NAMING has no `declined`: there is no
       * NONE in this grammar — an answer either validates against the sent
       * paths or is refused whole — so the vocabulary genuinely has two values
       * here and inventing a third to make the three uses look symmetric would
       * be a decision word for a decision nobody made. */
      const labelMeter = await recordModelLaneCall(sr, {
        workspaceId,
        use: "naming",
        meter: lane.meter,
        decision: !lane.ok ? null : labels ? "accepted" : "invalid",
      });
      if (!lane.ok) {
        return json({ ok: false, labels: null, reason: lane.reason, error: lane.error, ...labelMeter }, 502);
      }
      if (!labels) {
        return json({ ok: true, labels: null, reason: "model_labels_invalid", ...labelMeter });
      }
      return json({ ok: true, labels, source: "inferred", model: lane.model, ...labelMeter });
    }

    if (action === "founder_instruct") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const instruction = sliceChars(String(body.instruction || body.text || "").trim(), 8000);
      if (!instruction) return json({ error: "instruction is required" }, 400);
      // The same gate `start_machine_mission` runs, for the same reason: refuse
      // free-form shell text before any billing reserve or Mission write.
      // Measured 2026-08-16: a chat instruction ending "Done when: test -f …"
      // enqueued with done_when NULL, the machine fell back to the repo's
      // committed contract.json (a stale proof-note outcome), and the employee
      // did the asked work yet could never pass verification for it. Chat and
      // Queue-on-machine now speak the same field.
      const instructDoneWhen = doneWhenGate(body.done_when);
      if (instructDoneWhen.error) return instructDoneWhen.error;
      let agent = null;
      if (body.agent_id) {
        const instructAgent = await readRow(sr.from("agents").select("*")
          .eq("id", String(body.agent_id)).eq("workspace_id", workspaceId).maybeSingle());
        if (instructAgent.error) {
          return json(readRefusal({
            reason: "agent_read_failed",
            fault: instructAgent.error,
            sentence: "That employee could not be read, so nothing was started.",
          }), 500);
        }
        agent = instructAgent.row;
        if (!agent) {
          return json({ error: "agent not found" }, 404);
        }
        // Before the reserve: a retired employee or a hire that never happened
        // takes no work (audit F17). See `agentTakesNoWork`.
        const instructNotActive = agentTakesNoWork(agent);
        if (instructNotActive) return json({ error: instructNotActive, reason: "agent_not_active" }, 409);
      }
      const instructExecutor = String(agent?.executor_uri || "cli://claude-code");
      const instructBlocked = refuseBlockedExecutor(instructExecutor);
      if (instructBlocked) return json({ error: instructBlocked.error }, 400);
      const instructRegistered = await loadActiveRepositories(sr, workspaceId, "full_name, status");
      if (instructRegistered.error) {
        return json({ ...internalError(action, instructRegistered.error, "registered repositories could not be read"), reason: "repositories_read_failed" }, 500);
      }
      const instructRepo = resolveMachineRepo({
        bodyRepo: body.repo,
        agentRepo: agent?.repo,
        registered: instructRegistered.rows,
      }) || repoLeadingMessage(instruction, instructRegistered.rows);
      if (!instructRepo) {
        const instructAmbiguous = ambiguousRepoRefusal(instructRegistered.rows, "nothing was started", (example) =>
          `Start the message with the repository's owner/name, as "${example}: …", or hire an employee with one of them as its repository`);
        if (instructAmbiguous) return json(instructAmbiguous, 400);
        return json({
          error: "repository required — register a repo and bind it to this employee",
          blocked: {
            missing: "registered repo",
            why: "machine work needs one owner/name repo",
            do: "Register owner/name, then instruct again",
          },
        }, 400);
      }
      if (!isRegisteredRepo(instructRepo, instructRegistered.rows)) {
        return json({
          error: "repository not registered for this workspace",
          blocked: {
            missing: "registered repo",
            why: "repository not registered for this workspace",
            do: "Register the repo before instruct",
          },
        }, 403);
      }
      const scoped = agent?.display_name && !instruction.toLowerCase().includes(String(agent.display_name).toLowerCase())
        ? `For employee ${agent.display_name} (${agent.id}): ${instruction}`
        : instruction;
      const instructRuled = policyStartRefusal(action, await policyGateForStart(sr, workspaceId, {
        goal: instruction,
        target: instructDoneWhen.verifier,
        department_id: agent?.department_id,
        repo: instructRepo,
      }));
      if (instructRuled) return json(instructRuled.body, instructRuled.status);
      /* The run is reserved and handed back by `withReservedRun` (register
       * W2): kept once the mission row exists (`spend`), handed back on a
       * failed insert AND on a throw, which the hand-written release on the
       * failure branch never covered. Behaviour on every answered path is
       * what it was.
       *
       * `!reserved` was not a check. `reserve_mission_run` is declared
       * `returns public.workspaces`, and a plpgsql `returning … into` that
       * matches no row leaves a COMPOSITE OF NULLS — which PostgREST hands back
       * as an object, and an object is truthy. Its WHERE is the free-plan cap
       * (`plan = 'founder' or runs_limit is null or runs_used < runs_limit`),
       * so the workspace that had used its three runs matched nothing, nothing
       * was incremented, and this 402 never fired. The same row-of-nulls trap
       * measured live on the claim path 2026-08-17; the identity is the
       * evidence, and `withReservedRun` reads it (`capped`). Migration
       * 20260824090000 fixes the other half.
       * A reserve that ERRORED is a server fault, not the run cap (audit F113). */
      const instructRun = await withReservedRun(sr, workspaceId, action, async (run) => {
        const { data: mission, error: insErr } = await sr.from("missions").insert({
          workspace_id: workspaceId,
          agent_id: agent?.id || null,
          environment_id: agent?.environment_id || null,
          source: "cli",
          kind: MACHINE_QUEUE_KIND,
          status: "running",
          title: sliceChars(scoped, 120),
          goal: scoped,
          repo: instructRepo,
          executor: instructExecutor,
          done_when: instructDoneWhen.verifier,
          done_when_typed: instructDoneWhen.typed ?? null,
          summary: "Queued from founder instruct",
        }).select("*").maybeSingle();
        if (insErr || !mission) return { mission: null, insErr };
        run.spend();
        return { mission, insErr: null };
      });
      if (instructRun.status === "reserve_failed") {
        return json({
          ...internalError(action, instructRun.error, "The run could not be reserved just now — nothing was started; retry in a moment."),
          reason: "run_reserve_failed",
        }, 503);
      }
      if (instructRun.status === "capped") {
        return json({ error: runCapRefusal(workspace?.plan), upgrade: true }, 402);
      }
      const { mission, insErr } = instructRun.value;
      if (!mission) {
        return json({ ...internalError(action, insErr, "instruct enqueue failed") }, 500);
      }
      return json({
        ok: true,
        parent_mission_id: mission.id,
        mission_id: mission.id,
        chain: [{ step: "enqueue", mission_id: mission.id }],
        completed: false,
        /* "the linked machine" only when one is linked (see machineLinked):
         * an unlinked company reaches this line today. */
        answer: machineLinked(workspace)
          ? (agent?.display_name
            ? `Instruction queued for ${agent.display_name} on the linked machine.`
            : "Instruction queued on the linked machine.")
          : (agent?.display_name
            ? `Instruction queued for ${agent.display_name}. No machine is linked yet — it waits until one is.`
            : "Instruction queued. No machine is linked yet — it waits until one is."),
        next: machineLinked(workspace)
          ? "Keep the Execution Worker running — it will claim and execute."
          : "Connect this machine in Setup — nothing claims queued work until a machine is linked.",
      });
    }

    if (action === "start_machine_mission") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const goal = String(body.goal || "").trim();
      if (!goal) return json({ error: "goal is required" }, 400);

      // Refuse free-form shell text before any billing reserve or Mission write.
      const doneWhen = doneWhenGate(body.done_when);
      if (doneWhen.error) return doneWhen.error;
      /* Their opt-in to a DRAFT pull request after a PASS (`missions.draft_pr`,
       * _shared/draft-pr.ts). Before the reserve, like the bar: a value that
       * only looks like a yes is refused, never guessed at. */
      const draftPr = draftPrGate(body.draft_pr);
      if (!draftPr.ok) return json(draftPr.body, draftPr.status);

      let agent = null;
      if (body.agent_id) {
        const startAgent = await readRow(sr.from("agents").select("*")
          .eq("id", String(body.agent_id)).eq("workspace_id", workspaceId).maybeSingle());
        if (startAgent.error) {
          return json(readRefusal({
            reason: "agent_read_failed",
            fault: startAgent.error,
            sentence: "That employee could not be read, so nothing was started.",
          }), 500);
        }
        agent = startAgent.row;
        if (!agent) {
          return json({ error: "agent not found" }, 404);
        }
        // Before the reserve: a retired employee or a hire that never happened
        // takes no work (audit F17). See `agentTakesNoWork`.
        const startNotActive = agentTakesNoWork(agent);
        if (startNotActive) return json({ error: startNotActive, reason: "agent_not_active" }, 409);
      }

      const startRegistered = await loadActiveRepositories(sr, workspaceId);
      if (startRegistered.error) {
        return json({ ...internalError(action, startRegistered.error, "registered repositories could not be read"), reason: "repositories_read_failed" }, 500);
      }
      const registeredRepos = startRegistered.rows;
      const repo = resolveMachineRepo({
        bodyRepo: body.repo,
        agentRepo: agent?.repo,
        registered: registeredRepos,
      }) || repoLeadingMessage(goal, registeredRepos);
      if (!repo) {
        const startAmbiguous = ambiguousRepoRefusal(registeredRepos, "nothing was started", (example) =>
          `Send repo as owner/name, or start the goal with the repository, as "${example}: …", or hire an employee with one of them as its repository`);
        if (startAmbiguous) return json(startAmbiguous, 400);
        return json({
          error: "repository required — register a repo and bind it to this employee",
          blocked: {
            missing: "registered repo",
            why: "machine work needs one owner/name repo",
            do: "Register owner/name, then hire or chat again",
          },
        }, 400);
      }
      if (!isRegisteredRepo(repo, registeredRepos)) {
        return json({
          error: "repository not registered for this workspace",
          blocked: {
            missing: "registered repo",
            why: "repository not registered for this workspace",
            do: "Register the repo before enqueue",
          },
        }, 403);
      }

      const environmentId = body.environment_id
        ? String(body.environment_id)
        : (agent?.environment_id || null);
      if (environmentId) {
        /* Unread, not this company's, or archived — see requireListedEnvironment. */
        const envRefused = await requireListedEnvironment(sr, workspaceId, String(environmentId),
          "That machine could not be read, so nothing was started.");
        if (envRefused) return json(envRefused.body, envRefused.status);
      }

      const executor = String(body.executor || agent?.executor_uri || "cli://claude-code");
      const startBlocked = refuseBlockedExecutor(executor);
      if (startBlocked) return json({ error: startBlocked.error }, 400);

      // Their rules, before the reserve — this door is open to the CLI and
      // service tokens, so it is where a rule is most often walked around.
      const startRuled = policyStartRefusal(action, await policyGateForStart(sr, workspaceId, {
        goal,
        target: body.target || doneWhen.verifier,
        department_id: agent?.department_id,
        repo,
      }));
      if (startRuled) return json(startRuled.body, startRuled.status);

      const { data: reserved, error: reserveErr } = await sr.rpc("reserve_mission_run", {
        p_workspace_id: workspaceId,
      });
      /* A reserve that ERRORED is a server fault, not the run cap (audit F113). */
      if (reserveErr) {
        return json({
          ...internalError(action, reserveErr, "The run could not be reserved just now — nothing was started; retry in a moment."),
          reason: "run_reserve_failed",
        }, 503);
      }
      if (!reserved?.id) {
        return json({
          error: runCapRefusal(workspace?.plan),
          reason: "run_cap_reached",
          /* An upgrade is the remedy only on a plan that caps runs; on founder
           * or pro a refusal is a fault (`runCapRemedy` says which). */
          upgrade: !planHasUnlimitedRuns(planOf(workspace)),
          blocked: {
            missing: "billing capacity",
            why: "run reserve refused",
            do: runCapRemedy(workspace),
          },
        }, 402);
      }
      const dedupeKey = body.dedupe_key ? String(body.dedupe_key).slice(0, 160) : null;

      if (dedupeKey) {
        const dedupeRead = await readRow<{ id: string }>(sr
          .from("missions")
          .select("id")
          .eq("workspace_id", workspaceId)
          .eq("dedupe_key", dedupeKey)
          .maybeSingle());
        /* Unread is not "no such key": nothing is written yet but the run
         * reservation, so it is handed back and the user is told. */
        if (dedupeRead.error) {
          await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
          return json(readRefusal({
            reason: "mission_read_failed",
            fault: dedupeRead.error,
            sentence: "Whether this was already queued could not be read, so nothing was started.",
          }), 503);
        }
        const existing = dedupeRead.row;
        if (existing) {
          await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
          return json({
            ok: true,
            queued: true,
            mission_id: existing.id,
            idempotent: true,
            environment_id: environmentId,
          });
        }
      }

      const { data: mission, error: insErr } = await sr.from("missions").insert({
        workspace_id: workspaceId,
        agent_id: agent?.id || null,
        environment_id: environmentId,
        source: "cli",
        kind: MACHINE_QUEUE_KIND,
        status: "running",
        title: sliceChars(String(body.title || goal), 120),
        goal,
        repo,
        path: body.path ? String(body.path) : null,
        executor,
        dedupe_key: dedupeKey,
        done_when: doneWhen.verifier,
        /* A typed bar keeps its parameters here; `done_when` above still
           carries the verifier NAME, so every reader that expects a name —
           the claim response, the fleet parent check, the schedule template —
           reads what it always read. NULL for a plain vocabulary bar. */
        done_when_typed: doneWhen.typed ?? null,
        /* Written only when the user asked: the column defaults to false, so a
         * mission that did not ask is byte for byte the insert that shipped
         * before 2026-10-07 — and a plane whose draft_pr migration is not yet
         * pushed refuses only the request that needs the column. */
        ...(draftPr.value ? { draft_pr: true } : {}),
        summary: "Queued on machine",
      }).select("*").maybeSingle();

      if (insErr || !mission) {
        if (dedupeKey && isUniqueDedupeViolation(insErr)) {
          const { data: raced } = await sr
            .from("missions")
            .select("id")
            .eq("workspace_id", workspaceId)
            .eq("dedupe_key", dedupeKey)
            .maybeSingle();
          if (raced) {
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            return json({
              ok: true,
              queued: true,
              mission_id: raced.id,
              idempotent: true,
              environment_id: environmentId,
            });
          }
        }
        await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
        return json({ ...internalError(action, insErr, "enqueue failed") }, 500);
      }

      return json({
        ok: true,
        queued: true,
        mission_id: mission.id,
        agent_id: agent?.id || null,
        environment_id: environmentId,
        /* What the ROW says, not what was asked: the page reads this back to
         * tell their whether the request was recorded. */
        draft_pr: mission.draft_pr === true,
        route: {
          ok: true,
          goal,
          workspace_id: workspaceId,
          source: "cli",
          executor,
          repo,
          repo_registered: Boolean(repo),
        },
        plan: reserved.plan,
        // One derivation for the whole allowance — never the stored
        // `runs_limit`, which is written once at signup (_shared/plan-limits.ts).
        usage: runsAllowance(reserved),
        next: machineLinked(workspace)
          ? "Keep the linked Execution Worker running — it will claim and execute."
          : "Connect this machine in Setup — nothing claims queued work until a machine is linked.",
      });
    }

    /**
     * start_fleet_mission — one parent goal, N streams, one machine.
     *
     * MEASURED 2026-08-16 on this machine: `stwin fleet` runs two streams in two
     * git worktrees on two branches and merges both onto one integration branch,
     * 2/2 verified in 6.8s. What did NOT exist was a way for the COMPANY to ask
     * for one: `morning fleet` is push-only, typed by the operator, and the two
     * fields `cloudStart` already sends (`fleet`, `max_streams`) are read by
     * nothing. This action is the missing half — the cloud can now enqueue a
     * fleet, and `report.claim` hands the streams to a worker that can run them.
     *
     * It enqueues. It does not decide, schedule, or verify (§21). Every refusal
     * below happens BEFORE the billing reserve and before the mission row, so a
     * fleet the runtime could not have run leaves nothing behind.
     */
    if (action === "start_fleet_mission") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const goal = String(body.goal || "").trim();
      if (!goal) {
        return json({
          error: "goal is required — a fleet needs a parent goal",
          blocked: {
            missing: "the parent goal",
            why: "The streams say what to change; the parent goal says what the fleet is for.",
            do: "Send goal alongside streams.",
          },
        }, 400);
      }

      // Free-form shell text is refused at the wire — parent and every stream.
      const fleetDoneWhen = doneWhenGate(body.done_when);
      if (fleetDoneWhen.error) return fleetDoneWhen.error;

      /* A fleet's PARENT needs its own verifier, not just its streams.
       *
       * `doneWhenGate` allows an ABSENT done_when (verifier null) because a
       * single machine_queue mission falls back to the machine's own default.
       * A fleet has no such fallback: MEASURED 2026-08-17, the cloud accepted a
       * fleet whose parent carried no done_when, the claim returned
       * `done_when: null`, morning wrote `"done_when": null` into the parent of
       * its streams file, and `stwin fleet init` refused it — so `morning watch`
       * re-claimed and re-refused the same fleet every cycle, a queue that
       * looked busy and produced nothing.
       *
       * `fleetDoneWhen.verifier` is null ONLY when done_when was absent: an
       * unrecognised string returned `fleetDoneWhen.error` above and never
       * reaches here, and a recognised one is a NAME. So this is a real check,
       * not a vacuous one — the single input that trips it is "the caller sent
       * no parent verifier", which is exactly the state that loops the worker. */
      if (!fleetDoneWhen.verifier) {
        return json({
          error: "done_when is required for a fleet — its parent goal needs a verifier of its own",
          reason: "fleet_parent_done_when_missing",
          accepted: DONE_WHEN_VERIFIER_NAMES,
          blocked: {
            missing: "the parent fleet done_when",
            why: "Each stream proves its own slice, but the MERGED result the fleet "
              + "produces has no verifier unless the parent names one. Absent, the worker's "
              + "`stwin fleet init` refuses `\"done_when\": null` and the queue re-claims it forever.",
            do: `Send done_when as one of: ${DONE_WHEN_VERIFIER_NAMES.join(", ")}.`,
          },
        }, 400);
      }
      /* The repo-tests bar is the repository's tests AND a guard over its test
       * files, and only a single mission's contract carries that guard — the
       * machine refuses it on a fleet parent (`resolveRepoTestsBar`,
       * `carriesGuard`). Refused here, by name, instead of queuing a fleet the
       * worker will refuse on every claim. */
      if (fleetDoneWhen.typed?.verifier === "repo-tests") {
        return json({
          error: "the repo-tests bar cannot be a fleet's bar — only a single mission carries its guard over the test files",
          reason: "repo_tests_bar_not_on_fleets",
          accepted: DONE_WHEN_VERIFIER_NAMES,
          blocked: {
            missing: "a contract that can carry the repo-tests guard",
            why: "repo-tests runs the repository's own tests and FAILS a mission that edited them; a fleet's contract "
              + "has no place for that guard, so the machine refuses this bar on a fleet.",
            do: "Start it with start_machine_mission, or send the fleet's done_when as one of: "
              + `${DONE_WHEN_VERIFIER_NAMES.join(", ")}.`,
          },
        }, 400);
      }

      const validated = validateFleetStreams(body.streams);
      if (!validated.ok) {
        return json({
          error: validated.error,
          reason: validated.reason,
          ...(validated.accepted ? { accepted: validated.accepted } : {}),
          blocked: validated.blocked,
          min_streams: FLEET_MIN_STREAMS,
          max_streams: FLEET_MAX_STREAMS,
        }, validated.status);
      }
      const streams = validated.streams;

      let fleetAgent: Record<string, unknown> | null = null;
      if (body.agent_id) {
        const fleetAgentRead = await readRow(sr.from("agents").select("*")
          .eq("id", String(body.agent_id)).eq("workspace_id", workspaceId).maybeSingle());
        if (fleetAgentRead.error) {
          return json(readRefusal({
            reason: "agent_read_failed",
            fault: fleetAgentRead.error,
            sentence: "That employee could not be read, so no fleet was started.",
          }), 500);
        }
        fleetAgent = fleetAgentRead.row;
        if (!fleetAgent) return json({ error: "agent not found" }, 404);
        // Same rule as start_machine_mission: a retired, failed or still-hiring
        // employee takes no work (audit F8). See `agentTakesNoWork`.
        const fleetNotActive = agentTakesNoWork(fleetAgent, "no fleet was started");
        if (fleetNotActive) return json({ error: fleetNotActive, reason: "agent_not_active" }, 409);
      }

      const fleetRegistered = await loadActiveRepositories(sr, workspaceId);
      if (fleetRegistered.error) {
        return json({ ...internalError(action, fleetRegistered.error, "registered repositories could not be read"), reason: "repositories_read_failed" }, 500);
      }
      const fleetRepos = fleetRegistered.rows;
      // Same resolution as start_machine_mission — one repo, one answer.
      const fleetRepo = resolveMachineRepo({
        bodyRepo: body.repo,
        agentRepo: fleetAgent?.repo,
        registered: fleetRepos,
      });
      if (!fleetRepo) {
        const fleetAmbiguous = ambiguousRepoRefusal(fleetRepos, "no fleet was started", (example) =>
          `Send repo as owner/name with the fleet (for example "${example}"), or send agent_id for an employee hired with one of them as its repository`);
        if (fleetAmbiguous) return json(fleetAmbiguous, 400);
        return json({
          error: "repository required — a fleet runs in one checkout",
          blocked: {
            missing: "registered repo",
            why: "Every stream is a worktree of the same repository; without one there is nothing to branch from",
            do: "Register owner/name, then send repo with the fleet",
          },
        }, 400);
      }
      if (!isRegisteredRepo(fleetRepo, fleetRepos)) {
        return json({
          error: "repository not registered for this workspace",
          blocked: {
            missing: "registered repo",
            why: "repository not registered for this workspace",
            do: "Register the repo before enqueue",
          },
        }, 403);
      }

      const fleetEnvironmentId = body.environment_id
        ? String(body.environment_id)
        : ((fleetAgent?.environment_id as string | null) || null);
      if (fleetEnvironmentId) {
        /* Unread, not this company's, or archived — see requireListedEnvironment. */
        const fleetEnvRefused = await requireListedEnvironment(sr, workspaceId, fleetEnvironmentId,
          "That machine could not be read, so no fleet was started.");
        if (fleetEnvRefused) return json(fleetEnvRefused.body, fleetEnvRefused.status);
      }

      const fleetExecutor = String(body.executor || fleetAgent?.executor_uri || "cli://claude-code");
      const fleetBlocked = refuseBlockedExecutor(fleetExecutor);
      if (fleetBlocked) return json({ error: fleetBlocked.error }, 400);

      const fleetRuled = policyStartRefusal(action, await policyGateForStart(sr, workspaceId, {
        goal,
        target: fleetDoneWhen.verifier,
        department_id: fleetAgent?.department_id,
        repo: fleetRepo,
      }));
      if (fleetRuled) return json(fleetRuled.body, fleetRuled.status);

      /* Everything above refuses without writing. From here on there is state to
       * unwind, and each failure path unwinds its own. */
      const { data: fleetReserved, error: fleetReserveErr } = await sr.rpc("reserve_mission_run", {
        p_workspace_id: workspaceId,
      });
      /* A reserve that ERRORED is a server fault, not the run cap (audit F113). */
      if (fleetReserveErr) {
        return json({
          ...internalError(action, fleetReserveErr, "The run could not be reserved just now — nothing was started; retry in a moment."),
          reason: "run_reserve_failed",
        }, 503);
      }
      if (!fleetReserved?.id) {
        return json({
          error: runCapRefusal(workspace?.plan),
          reason: "run_cap_reached",
          /* An upgrade is the remedy only on a plan that caps runs; on founder
           * or pro a refusal is a fault (`runCapRemedy` says which). */
          upgrade: !planHasUnlimitedRuns(planOf(workspace)),
          blocked: {
            missing: "billing capacity",
            why: "run reserve refused",
            do: runCapRemedy(workspace),
          },
        }, 402);
      }

      const { data: fleetMission, error: fleetInsErr } = await sr.from("missions").insert({
        workspace_id: workspaceId,
        agent_id: fleetAgent?.id || null,
        environment_id: fleetEnvironmentId,
        source: "cli",
        // A DISTINCT kind. `machine_queue` means one goal / one worker / one
        // branch, and `isClaimableByMachine` (claim.ts) matches on it — so a
        // worker that predates fleets cannot see this row at all, let alone run
        // the parent goal as a single stream.
        kind: FLEET_QUEUE_KIND,
        status: "running",
        title: sliceChars(String(body.title || goal), 120),
        goal,
        repo: fleetRepo,
        executor: fleetExecutor,
        done_when: fleetDoneWhen.verifier,
        /* The fleet PARENT is a missions row, so it keeps its parameters like
         * every other one. Dropping them here produced exactly the loop the
         * comment above this block describes from 2026-08: the claim returns a
         * bar the machine refuses, `morning watch` re-claims, and the same
         * fleet is refused every cycle. */
        done_when_typed: fleetDoneWhen.typed ?? null,
        summary: `Fleet queued on machine — ${streams.length} streams`,
      }).select("*").maybeSingle();

      if (fleetInsErr || !fleetMission) {
        await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
        return json({ ...internalError(action, fleetInsErr, "fleet enqueue failed") }, 500);
      }

      const { error: streamsErr } = await sr
        .from("fleet_streams")
        .insert(fleetStreamRows(workspaceId, String(fleetMission.id), streams));
      if (streamsErr) {
        /* A fleet mission with no streams is a job no worker can run and no
         * founder can read. It must not survive as a CLAIMABLE row — but this
         * function deletes nothing (the same rule retire_policy lives under, and
         * `supabase/test/g0-leftovers.test.mjs` holds the whole file to it). So
         * the row is closed as refused: it stops being claimable
         * (`isClaimableByMachine` requires status "running"), and it stays on
         * the record saying what happened, which §38 prefers to a silent gap. */
        const { data: refusedFleet, error: refuseErr } = await sr.from("missions").update({
          status: "refused",
          summary: "Fleet refused — its streams could not be stored, so nothing was queued",
        }).eq("id", fleetMission.id).eq("workspace_id", workspaceId)
          .select("id, agent_id, kind").maybeSingle();
        /* If the close itself was refused the parent is still `running`, and
         * the response below may not say it was rolled back. The caller is
         * told that fact; the database's sentence goes to the log, never the
         * body (F57 — it reached the caller as `parent_refuse_error`). */
        const parentStillRunning = Boolean(refuseErr);
        if (refuseErr) internalError(action, refuseErr);
        /* Terminal, and no worker will ever run it: nobody finished it, so
         * the `mission_outcomes` row is ABANDONED and written here. */
        if (refusedFleet?.id) {
          await writeMissionOutcome(sr, {
            workspaceId,
            missionId: String(refusedFleet.id),
            verdict: "ABANDONED",
            employeeId: refusedFleet.agent_id,
            workflowKind: refusedFleet.kind,
          });
        }
        await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
        return json({
          ...internalError(action, streamsErr, "fleet streams could not be stored"),
          reason: "fleet_streams_write_failed",
          blocked: {
            missing: "the fleet_streams relation",
            why: parentStillRunning
              ? "The parent mission could not be closed either — it may still read as queued with no streams"
              : "The parent mission was rolled back rather than left queued without its streams",
            do: "Apply the fleet_streams migration, then enqueue again",
          },
          ...(parentStillRunning ? { parent_still_running: true } : {}),
        }, 500);
      }

      return json({
        ok: true,
        queued: true,
        fleet: true,
        mission_id: fleetMission.id,
        kind: FLEET_QUEUE_KIND,
        agent_id: fleetAgent?.id || null,
        environment_id: fleetEnvironmentId,
        repo: fleetRepo,
        executor: fleetExecutor,
        max_streams: FLEET_MAX_STREAMS,
        streams,
        plan: fleetReserved.plan,
        // One derivation for the whole allowance — never the stored
        // `runs_limit`, which is written once at signup (_shared/plan-limits.ts).
        usage: runsAllowance(fleetReserved),
        next: "A fleet-capable Execution Worker will claim it and run the streams on your machine.",
      });
    }

    if (action === "list_environments") {
      const { data, error: envsListErr } = await sr
        .from("environments")
        .select("id, machine_fingerprint, label, tools, last_seen_at")
        .eq("workspace_id", workspaceId)
        .is("archived_at", null)
        .order("last_seen_at", { ascending: false })
        .limit(40);
      /* `environments: []` on a failed read said "no Mac has ever linked". */
      if (envsListErr) {
        return json({ ...internalError(action, envsListErr, "environments could not be read"), reason: "environments_read_failed" }, 500);
      }
      /* Hosted or local, from the credential that last polled. Unread is the
       * same refusal — not a list of machines all quietly called local. */
      const { data: listHosting, error: listHostingErr } = await readEnvironmentHosting(sr, workspaceId, data);
      if (listHostingErr) {
        return json({ ...internalError(action, listHostingErr, "environments could not be read"), reason: "environments_read_failed" }, 500);
      }
      return json({ ok: true, environments: mergeEnvironmentHosting(data || [], listHosting) });
    }

    if (action === "assign_agent_environment") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const agentId = String(body.agent_id || "");
      const environmentId = body.environment_id ? String(body.environment_id) : null;
      if (!agentId) return json({ error: "agent_id required" }, 400);
      const assignAgent = await readRow(sr.from("agents").select("*")
        .eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle());
      if (assignAgent.error) {
        return json(readRefusal({
          reason: "agent_read_failed",
          fault: assignAgent.error,
          sentence: "That employee could not be read, so nothing was reassigned.",
        }), 500);
      }
      if (!assignAgent.row) return json({ error: "agent not found" }, 404);
      if (environmentId) {
        /* Unread, not this company's, or archived — see requireListedEnvironment. */
        const assignEnvRefused = await requireListedEnvironment(sr, workspaceId, environmentId,
          "That machine could not be read, so nothing was reassigned.");
        if (assignEnvRefused) return json(assignEnvRefused.body, assignEnvRefused.status);
      }
      /* `agent: updated` with the error dropped answered ok:true and
       * `agent: null` — a green response carrying nothing, which the SPA
       * renders as an employee with no Mac. The write may not have landed at
       * all; either way the user is owed the difference. */
      const assigned = await readRow(sr.from("agents").update({ environment_id: environmentId })
        .eq("id", agentId).eq("workspace_id", workspaceId).select("*").maybeSingle());
      if (assigned.error) {
        return json(readRefusal({
          reason: "agent_environment_write_failed",
          fault: assigned.error,
          sentence: "That machine could not be assigned. The employee still has the one it had.",
        }), 500);
      }
      return json({ ok: true, agent: assigned.row });
    }

    /* ── retire_agent ────────────────────────────────────────────────────── *
     *
     * The plane could hire and could not let anyone go. Retiring is ONE
     * single-row update to `archived`/`retired` — every liveness reader on this
     * plane already refuses `archived`, so the employee drops out of the team,
     * the headcount, the free-plan cap and routing without any of them being
     * taught a new word. Nothing is deleted: missions, verdicts, chat and
     * skill grants keep resolving the name. `_shared/agent-retire.ts` holds the
     * transition and says why each branch exists.
     *
     * Owner-only, workspace-scoped on the read AND the write, and absent from
     * both machine-token lists: a worker's credential does not decide who is
     * on the payroll, in either direction. */
    if (action === "retire_agent") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const retireId = retireAgentId(body.agent_id);
      if (!retireId) {
        return json({
          error: "agent_id (a uuid) is required",
          reason: "agent_id_required",
          blocked: {
            missing: "which employee to retire",
            why: "retire names exactly one employee, by id",
            do: "Pass agent_id from the team list",
          },
        }, 400);
      }
      const retireRead = await readRow(sr.from("agents")
        .select("id, display_name, status, hire_phase")
        .eq("id", retireId).eq("workspace_id", workspaceId).maybeSingle());
      if (retireRead.error) {
        return json(readRefusal({
          reason: "agent_read_failed",
          fault: retireRead.error,
          sentence: "That employee could not be read, so nobody was retired.",
        }), 500);
      }
      const retireNow = new Date().toISOString();
      const retire = retireAgentDecision(retireRead.row, retireNow);
      if (retire.kind === "not_found") {
        return json({ error: "employee not found in this workspace", reason: "agent_not_found" }, 404);
      }
      if (retire.kind === "refuse_provisioning") {
        return json({
          error: "this employee is still being created — retire it once the hire has finished or failed",
          reason: "agent_still_provisioning",
        }, 409);
      }
      if (retire.kind === "already_retired" || retire.kind === "not_live") {
        return json({
          ok: true,
          agent: publicRetiredAgent(retire.row),
          retired: false,
          already_retired: retire.kind === "already_retired",
          note: retire.kind === "already_retired"
            ? "already retired — the row stays on the record, off the team"
            : `not a live employee (archived/${retire.phase}) — nothing to retire, nothing written`,
        });
      }
      /* `.neq("status", "archived")` is the race guard: two retires, or a
       * retire racing a failed hire, write at most once. */
      const retiredWrite = await readRow(sr.from("agents").update(retire.patch)
        .eq("id", retireId).eq("workspace_id", workspaceId).neq("status", "archived")
        .select("id, display_name, status, hire_phase").maybeSingle());
      if (retiredWrite.error) {
        return json(readRefusal({
          reason: "agent_retire_write_failed",
          fault: retiredWrite.error,
          sentence: "That employee could not be retired. They are still on the team.",
        }), 500);
      }
      if (!retiredWrite.row) {
        return json({
          ok: true,
          agent: publicRetiredAgent(retire.row),
          retired: false,
          already_retired: true,
          note: "retired by another request a moment ago — nothing written twice",
        });
      }
      /* THE DISMISS LOWERS THE SEAT COUNT, AND BILLING NEVER BLOCKS IT. The
       * row is already retired; a sync that fails comes back flagged and
       * named, is logged, and is healed by the next sync of any kind (the
       * quantity is set from the rows, never decremented). `null` — unarmed,
       * free, founder — adds nothing to this answer. */
      const retireSeats = await seatReconcile(employeeSeatContext(sr, workspace, workspaceId, body));
      return json({
        ok: true,
        agent: publicRetiredAgent(retiredWrite.row),
        retired: true,
        note: "retired, not deleted — the row, its missions, chat and grants stay on the record;"
          + " restore_agent brings them back",
        ...(retireSeats ? { employee_seats: retireSeats } : {}),
      });
    }

    /* ── roster_backfill ──────────────────────────────────────────────── *
     *
     * docs/launch/integration/ROSTER-WIRING.md §7: employees hired before
     * `agents.roster_slug` existed get the slug a hire today would store —
     * `planRosterBackfill` over their own department and title, nothing else,
     * so the same company always gets the same plan.
     *
     * A DRY RUN UNLESS THE USER SAYS OTHERWISE. `dry_run` is true unless the body
     * says exactly `false`; a dry run writes nothing and returns one row per
     * undecided employee: who, which slug, how it fits, what the roster lacks.
     * A write names the employees it binds (`agent_ids`) — an employee whose
     * method changes under them without their seeing it is the "department was a
     * label on a row" defect in reverse. A write touches only rows nobody has
     * decided (`roster_slug_source is null`, on the update itself, so a hire or
     * their own choice landing in between is never overwritten), and records
     * `roster_slug_source = 'backfill'`. Owner only. */
    if (action === "roster_backfill") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const dryRun = body.dry_run !== false;
      let wanted: string[] = [];
      if (!dryRun) {
        const ids = Array.isArray(body.agent_ids) ? body.agent_ids : [];
        if (!ids.length || ids.length > 500 || !ids.every((id: unknown) => typeof id === "string" && id.trim())) {
          return json({
            error: "a backfill that writes names the employees it binds",
            reason: "agent_ids_required",
            blocked: {
              missing: "which employees to bind",
              why: "nothing is applied without their seeing it — run with dry_run first, then name the rows the user accepts",
              do: "Pass agent_ids (1-500 ids from the dry run's rows)",
            },
          }, 400);
        }
        wanted = [...new Set(ids.map((id: string) => id.trim()))].sort();
      }
      const teamRead = await readRows(sr.from("agents")
        .select("id, display_name, department_id, role_title, status, roster_slug, roster_slug_source")
        .eq("workspace_id", workspaceId));
      if (teamRead.error) {
        if (isMissingRosterColumn(teamRead.error as { code?: string; message?: string })) {
          return json({
            error: "this plane has no roster columns yet — migration 20261021120000 is not applied",
            reason: "roster_columns_missing",
          }, 409);
        }
        return json(readRefusal({
          reason: "agents_read_failed",
          fault: teamRead.error,
          sentence: "The team could not be read, so nothing was proposed and nothing was written.",
        }), 500);
      }
      const rows = planRosterBackfill(teamRead.rows);
      if (dryRun) return json({ ok: true, dry_run: true, rows });

      const planned = new Map(rows.map((r) => [r.agent_id, r]));
      const onTeam = new Set(teamRead.rows.map((r) => String(r.id)));
      const applied: string[] = [];
      const skipped: Array<{ agent_id: string; reason: string }> = [];
      const failed: string[] = [];
      for (const id of wanted) {
        const plan = planned.get(id);
        if (!plan) {
          skipped.push({ agent_id: id, reason: onTeam.has(id) ? "already_decided" : "agent_not_found" });
          continue;
        }
        const { data: wrote, error: writeErr } = await sr.from("agents")
          .update({
            roster_slug: plan.slug,
            roster_slug_source: "backfill",
            roster_fit: plan.fit,
            roster_gap: plan.gap,
          })
          .eq("id", id)
          .eq("workspace_id", workspaceId)
          .is("roster_slug_source", null)
          .select("id");
        if (writeErr) {
          logInternalError(`${action}.write`, writeErr);
          failed.push(id);
        } else if (!Array.isArray(wrote) || wrote.length === 0) {
          skipped.push({ agent_id: id, reason: "already_decided" });
        } else {
          applied.push(id);
        }
      }
      return json({
        ok: failed.length === 0,
        dry_run: false,
        rows,
        applied,
        skipped,
        failed,
        ...(failed.length ? { reason: "roster_backfill_partial" } : {}),
      }, failed.length ? 500 : 200);
    }

    /* ── restore_agent ───────────────────────────────────────────────────── *
     *
     * `retire_agent` run backwards: a row that is `archived`/`retired` — and
     * no other archived row — goes back to `active`/`ready`, the only live
     * state this plane writes. Coming back takes a seat, so the free plan's
     * one-employee cap runs here exactly as `hire_agent` runs it (same read,
     * same filter, same words, same codes), and a returning department lead
     * meets the same one-lead-per-department refusal a new hire would.
     *
     * Owner-only, workspace-scoped on every read and on the write, absent
     * from both machine-token lists. `_shared/agent-retire.ts` holds the
     * transition. */
    if (action === "restore_agent") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const restoreId = retireAgentId(body.agent_id);
      if (!restoreId) {
        return json({
          error: "agent_id (a uuid) is required",
          reason: "agent_id_required",
          blocked: {
            missing: "which employee to bring back",
            why: "restore names exactly one retired employee, by id",
            do: "Pass agent_id from the team list",
          },
        }, 400);
      }
      const restoreRead = await readRow(sr.from("agents")
        .select("id, display_name, status, hire_phase, outcome_owner, leads_department_id")
        .eq("id", restoreId).eq("workspace_id", workspaceId).maybeSingle());
      if (restoreRead.error) {
        return json(readRefusal({
          reason: "agent_read_failed",
          fault: restoreRead.error,
          sentence: "That employee could not be read, so nobody was brought back.",
        }), 500);
      }
      const restore = restoreAgentDecision(restoreRead.row, new Date().toISOString());
      if (restore.kind === "not_found") {
        return json({ error: "employee not found in this workspace", reason: "agent_not_found" }, 404);
      }
      if (restore.kind === "not_retired") {
        return json({
          ok: true,
          agent: publicRetiredAgent(restore.row),
          restored: false,
          already_on_team: true,
          note: "already on the team — nothing to restore, nothing written",
        });
      }
      if (restore.kind === "not_restorable") {
        return json({
          error: `only a retired employee can be restored — this row is archived/${restore.phase}, a hire that never finished`,
          reason: "agent_not_retired",
        }, 409);
      }
      if (isFreePlan(workspace)) {
        /* The same gate `hire_agent` runs, read for read: an unreadable team
         * is not an empty seat. */
        const restoreCapRead = await readRows(sr.from("agents")
          .select("id, status, hire_phase")
          .eq("workspace_id", workspaceId));
        if (restoreCapRead.error) {
          return json(readRefusal({
            reason: "free_plan_check_unreadable",
            fault: restoreCapRead.error,
            sentence: "The team could not be read, so nobody was brought back. Nothing was charged.",
          }), 500);
        }
        const seatTaken = freeSeatRefusal(restoreCapRead.rows);
        if (seatTaken) return json(seatTaken, 402);
      }
      /* Coming back takes a seat, so it is billed the way a hire is. */
      const restoreSeats = employeeSeatContext(sr, workspace, workspaceId, body);
      const restoreSeatGate = await seatGateBeforeHire(restoreSeats);
      if (restoreSeatGate.kind === "refuse") return json(restoreSeatGate.body, restoreSeatGate.status);
      const returningLead = restore.row.outcome_owner === true && restore.row.leads_department_id
        ? String(restore.row.leads_department_id)
        : null;
      if (returningLead) {
        /* The partial unique index would refuse a second ready lead with a
         * constraint error; this is the sentence, said first. */
        const restoreSeat = await readRows(sr.from("agents")
          .select("id, display_name, status, hire_phase, outcome_owner, leads_department_id")
          .eq("workspace_id", workspaceId)
          .eq("leads_department_id", returningLead));
        if (restoreSeat.error) {
          /* After a billed gate every exit that brings nobody back takes the
           * seat off again and says so (`seatPutBack`, `{}` unless billed). */
          const back = await seatPutBack(restoreSeatGate, restoreSeats);
          return json({
            ...readRefusal({
              reason: "agents_read_failed",
              fault: restoreSeat.error,
              sentence: "The team could not be read, so nobody was brought back — a second owner for one department is not recoverable.",
            }),
            ...back,
          }, 500);
        }
        const seatTaken = refuseSecondLead(
          existingDepartmentLead(restoreSeat.rows, returningLead, restoreId),
          returningLead,
        );
        if (seatTaken) {
          const back = await seatPutBack(restoreSeatGate, restoreSeats);
          return json({ ...seatTaken, ...back }, 409);
        }
      }
      /* Guarded on BOTH retired columns: two restores, or a restore racing a
       * second retire, write at most once, and only ever a retired row. */
      const restoredWrite = await readRow(sr.from("agents").update(restore.patch)
        .eq("id", restoreId).eq("workspace_id", workspaceId)
        .eq("status", "archived").eq("hire_phase", "retired")
        .select("id, display_name, status, hire_phase").maybeSingle());
      if (isFreeSeatTaken(restoredWrite.error)) {
        const back = await seatPutBack(restoreSeatGate, restoreSeats);
        return json({ error: FREE_AGENT_CAP_SENTENCE, reason: "free_agent_cap", ...back }, 402);
      }
      if (restoredWrite.error) {
        const back = await seatPutBack(restoreSeatGate, restoreSeats);
        return json({
          ...readRefusal({
            reason: "agent_restore_write_failed",
            fault: restoredWrite.error,
            sentence: "That employee could not be brought back. They are still retired.",
          }),
          ...back,
        }, 500);
      }
      /* Landed, or another request brought them back first: either way the
       * employee is on the team, so the rows set the quantity (a restore
       * beside this one may have moved it) and the answer says what is
       * billed. `{}` when dark. */
      const restoreSeatAnswer = await seatAfterHire(restoreSeatGate, restoreSeats);
      if (!restoredWrite.row) {
        return json({
          ok: true,
          agent: publicRetiredAgent(restore.row),
          restored: false,
          already_on_team: true,
          note: "restored by another request a moment ago — nothing written twice",
          ...restoreSeatAnswer,
        });
      }
      return json({
        ok: true,
        agent: publicRetiredAgent(restoredWrite.row),
        restored: true,
        note: "back on the team — the same row, with every mission, chat and grant it had",
        ...restoreSeatAnswer,
      });
    }

    /* ── archive_environment / restore_environment ───────────────────────── *
     *
     * A machine could be registered and never forgotten: fixture machines
     * from probes and harness runs sat in the Setup view's list for good.
     * Archiving sets `environments.archived_at` (20260928100000) and every
     * list the Setup view reads — `list_environments`, `connection_health`,
     * the OS brief, hire's auto-pick — reads `archived_at is null`. Restoring
     * sets it back to null. Nothing is deleted: agents and missions that name
     * the machine keep resolving it. `_shared/environment-archive.ts` holds
     * the two transitions.
     *
     * Owner-only, workspace-scoped on the read AND the write, absent from both
     * machine-token lists: a worker does not get to hide the machine it runs on. */
    if (action === "archive_environment" || action === "restore_environment") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const archiving = action === "archive_environment";
      const envId = environmentIdFrom(body.environment_id);
      if (!envId) {
        return json({
          error: "environment_id (a uuid) is required",
          reason: "environment_id_required",
          blocked: {
            missing: "which machine",
            why: `${archiving ? "archive" : "restore"} names exactly one machine, by id`,
            do: "Pass environment_id from the machines list",
          },
        }, 400);
      }
      const envRead = await readRow(sr.from("environments")
        .select("id, label, last_seen_at, archived_at")
        .eq("id", envId).eq("workspace_id", workspaceId).maybeSingle());
      if (envRead.error) {
        return json(readRefusal({
          reason: "environment_read_failed",
          fault: envRead.error,
          sentence: "That machine could not be read, so nothing was changed.",
        }), 500);
      }
      if (!envRead.row) {
        return json({ error: "machine not found in this workspace", reason: "environment_not_found" }, 404);
      }
      if (archiving) {
        const decision = archiveEnvironmentDecision(envRead.row, new Date().toISOString());
        if (decision.kind !== "archive") {
          return json({
            ok: true,
            environment: publicArchivedEnvironment(envRead.row),
            archived: false,
            already_archived: true,
            note: "already archived — off the list, still on the record",
          });
        }
        /* `.is("archived_at", null)` is the race guard: two archives write once. */
        const archivedWrite = await readRow(sr.from("environments").update(decision.patch)
          .eq("id", envId).eq("workspace_id", workspaceId).is("archived_at", null)
          .select("id, label, archived_at").maybeSingle());
        if (archivedWrite.error) {
          return json(readRefusal({
            reason: "environment_archive_write_failed",
            fault: archivedWrite.error,
            sentence: "That machine could not be archived. It is still on the list.",
          }), 500);
        }
        if (!archivedWrite.row) {
          return json({
            ok: true,
            environment: publicArchivedEnvironment(envRead.row),
            archived: false,
            already_archived: true,
            note: "archived by another request a moment ago — nothing written twice",
          });
        }
        return json({
          ok: true,
          environment: publicArchivedEnvironment(archivedWrite.row),
          archived: true,
          note: "archived, not deleted — off the machines list; restore_environment brings it back",
        });
      }
      const decision = restoreEnvironmentDecision(envRead.row);
      if (decision.kind !== "restore") {
        return json({
          ok: true,
          environment: publicArchivedEnvironment(envRead.row),
          restored: false,
          already_listed: true,
          note: "not archived — nothing to restore, nothing written",
        });
      }
      const restoredEnvWrite = await readRow(sr.from("environments").update(decision.patch)
        .eq("id", envId).eq("workspace_id", workspaceId).not("archived_at", "is", null)
        .select("id, label, archived_at").maybeSingle());
      if (restoredEnvWrite.error) {
        return json(readRefusal({
          reason: "environment_restore_write_failed",
          fault: restoredEnvWrite.error,
          sentence: "That machine could not be restored. It is still archived.",
        }), 500);
      }
      if (!restoredEnvWrite.row) {
        return json({
          ok: true,
          environment: publicArchivedEnvironment(envRead.row),
          restored: false,
          already_listed: true,
          note: "restored by another request a moment ago — nothing written twice",
        });
      }
      return json({
        ok: true,
        environment: publicArchivedEnvironment(restoredEnvWrite.row),
        restored: true,
        note: "back on the machines list",
      });
    }

    // Advance: Brain records order; observe/retry/escalate then enqueue
    // (capped). decideObjectiveAdvance is the cold-start skip/enqueue fork;
    // observeObjectiveAdvance adds one retry then a Judgment escalation.
    // The Brain cannot create a mission or close an objective. Auto-close of
    // "empty" objectives is NOT done — inventing completion would be dishonest.
    // 2026-08-21 · U4: a terminal close DOES exist now, but only from evidence
    // — an independent verdicts row (verify/index.ts) closes "achieved", and
    // the founder's denied recovery escalation closes "failed". Before this,
    // the only objectives status write on the whole plane was the
    // open→"executing" line below, so no objective could ever finish.
    /* ═══════════════════════════════════════════════════════════════════════
     * THE TWIN, READ.
     *
     * `twin` returns the newest snapshot; `twin_deltas` returns what changed
     * across the last N of them. Both are READS and neither folds: a GET that
     * quietly recomputed and stored state would make the number the user is looking
     * at depend on the fact that the user looked. Folding happens in `advance`, on
     * the clock, and nowhere else.
     * ═══════════════════════════════════════════════════════════════════════ */
    if (action === "twin") {
      const { data: snap, error: snapErr } = await sr
        .from("twin_snapshots")
        .select("seq, digest, prev_digest, fold_version, cursor, state, deltas, computed_at")
        .eq("workspace_id", workspaceId)
        .order("seq", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (snapErr && isMissingTwinSnapshots(snapErr)) {
        /* 503 with a NAMED reason, not an empty snapshot. "No Twin has been
         * computed" and "this plane has no table to compute one into" are
         * different facts, and rendering the second as the first would show
         * them an empty company. */
        return json({
          ok: false,
          reason: "twin_snapshots_relation_missing",
          error: "twin_snapshots is not on this plane — the migration has not been pushed",
          fold_version: TWIN_FOLD_VERSION,
        }, 503);
      }
      if (snapErr) return json({ ...internalError(action, snapErr) }, 500);
      if (!snap) {
        /* A real, honest state: the company exists and nothing has been folded
         * yet. `snapshot: null` and `seq: null` — never a zeroed state object,
         * which would read as "a company with nothing in it". */
        return json({
          ok: true,
          snapshot: null,
          seq: null,
          fold_version: TWIN_FOLD_VERSION,
          note: "no snapshot yet — the Twin is folded on advance, and advance has not run since the migration landed",
        });
      }
      return json({
        ok: true,
        seq: Number(snap.seq),
        digest: snap.digest,
        prev_digest: snap.prev_digest ?? null,
        fold_version: snap.fold_version,
        computed_at: snap.computed_at,
        cursor: snap.cursor ?? {},
        snapshot: snap.state,
        deltas: Array.isArray(snap.deltas) ? snap.deltas : [],
      });
    }

    if (action === "twin_deltas") {
      const limit = Math.min(50, Math.max(1, Number(body.limit) || 20));
      const { data: snaps, error: snapErr } = await sr
        .from("twin_snapshots")
        .select("seq, digest, deltas, computed_at")
        .eq("workspace_id", workspaceId)
        .order("seq", { ascending: false })
        .limit(limit);
      if (snapErr && isMissingTwinSnapshots(snapErr)) {
        return json({
          ok: false,
          reason: "twin_snapshots_relation_missing",
          error: "twin_snapshots is not on this plane — the migration has not been pushed",
        }, 503);
      }
      if (snapErr) return json({ ...internalError(action, snapErr) }, 500);
      const rows = snaps || [];
      return json({
        ok: true,
        /* Flattened, newest first, each delta carrying the seq it belongs to
         * so a reader can order them without re-joining. */
        deltas: rows.flatMap((r) =>
          (Array.isArray(r.deltas) ? r.deltas : []).map((d: Record<string, unknown>) => ({
            ...d,
            seq: Number(r.seq),
            at: r.computed_at,
          }))
        ),
        snapshots_read: rows.length,
        /* The window bit. `>= limit` and not `> limit`: a full page MAY have
         * been cut and we cannot tell from here, so it reports UNKNOWN-and-more
         * rather than a total. Same rule as the fold's own `truncated`. */
        truncated: rows.length >= limit,
        limit,
      });
    }

    if (action === "department_subscriptions") {
      /* What is FIRING first: the 50 newest rows of any status let 50 newer
       * retired rows push an active subscription off the list while
       * `advance` kept raising cards from it (F247). `status` is
       * check (status in ('active', 'retired')), so ascending is active
       * first. One row past the cap is read so `capped` says a cut that
       * happened, not a list that merely filled. */
      const { data: subs, error: subsErr } = await sr
        .from("department_subscriptions")
        .select("id, on_delta, department_id, status, title_template, goal_template, done_when, created_at, retired_at")
        .eq("workspace_id", workspaceId)
        .order("status", { ascending: true })
        .order("created_at", { ascending: false })
        .limit(TWIN_SUBSCRIPTION_CAP + 1);
      if (subsErr && isMissingSubscriptions(subsErr)) {
        return json({
          ok: false,
          reason: "department_subscriptions_relation_missing",
          error: "department_subscriptions is not on this plane — the migration has not been pushed",
        }, 503);
      }
      if (subsErr) return json({ ...internalError(action, subsErr) }, 500);
      return json({
        ok: true,
        subscriptions: (subs || []).slice(0, TWIN_SUBSCRIPTION_CAP),
        capped: (subs || []).length > TWIN_SUBSCRIPTION_CAP,
        /* What a subscription is ALLOWED to be, sent with the list so a client
         * can refuse a bad one before the round trip and so the two lists
         * cannot silently diverge from the ones the wire enforces. */
        subscribable_deltas: SUBSCRIBABLE_DELTAS,
        graded_departments: GRADED_DEPARTMENTS,
      });
    }

    if (action === "department_subscription_create") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);

      const onDelta = String(body.on_delta || "").trim();
      const departmentId = String(body.department_id || "").trim();
      const titleTemplate = sliceChars(String(body.title_template || "").trim(), 200);
      const goalTemplate = sliceChars(String(body.goal_template || "").trim(), 4000);
      /* A TYPED BAR ARRIVES AS AN OBJECT. Stringifying it first turned
       * {"verifier":"path-exists",…} into "[object Object]" and refused a
       * value the user never sent (audit F32). The object goes to the gate whole. */
      const doneWhenTypedRaw = body.done_when && typeof body.done_when === "object" && !Array.isArray(body.done_when)
        ? body.done_when
        : null;
      const doneWhenRaw = doneWhenTypedRaw ? "" : String(body.done_when || "").trim();

      /* FOUR REFUSALS, EACH NAMING WHAT WOULD HAVE HAPPENED. A subscription
       * that cannot fire is worse than none: it looks like coverage. */
      if (!isTwinDeltaKind(onDelta)) {
        return json({
          error: `on_delta must be one of: ${["product_changed", "verdict_landed", "objective_closed", "approval_answered", "employee_hired", "map_refreshed"].join(", ")}`,
          reason: "unknown_delta_kind",
        }, 400);
      }
      if (!isSubscribableDelta(onDelta)) {
        return json({
          error: `${onDelta} can be stored but cannot cause a question today — only ${SUBSCRIBABLE_DELTAS.join(", ")} does. `
            + "A row you cannot see fire is not coverage.",
          reason: "delta_not_subscribable",
        }, 400);
      }
      if (!isGradedDepartment(departmentId)) {
        return json({
          error: `${departmentId || "(none)"} has no mechanical grader, so a mission proposed to it could only ever close UNVERIFIED. `
            + `Departments with a grader: ${GRADED_DEPARTMENTS.join(", ")}.`,
          reason: "department_has_no_grader",
        }, 400);
      }
      if (!titleTemplate || !goalTemplate) {
        return json({
          error: "a subscription needs a title_template and a goal_template — they are what the founder is shown and what the worker is given",
          reason: "template_missing",
        }, 400);
      }
      /* Bytes, not characters: the card this row raises must fit
       * approvals_proposal_bounded, or it is accepted here and refused by the
       * database on every propose (F33). */
      const goalTemplateBytes = new TextEncoder().encode(goalTemplate).length;
      if (goalTemplateBytes > GOAL_TEMPLATE_MAX_BYTES) {
        return json({
          error: `the goal_template is ${goalTemplateBytes} bytes of UTF-8; a subscription's card can carry at most `
            + `${GOAL_TEMPLATE_MAX_BYTES}, so this one could never be raised. Shorten it and create it again.`,
          reason: "goal_template_too_large",
        }, 400);
      }
      /* The done_when NAME goes through the same gate as every other mission
       * start. Checked HERE as well as at admit: refusing at write time means
       * the user finds out now, refusing at admit means the user finds out weeks later
       * when a card the user approved does nothing. */
      let doneWhen: string | null = null;
      /* The same refusal `schedule_create` makes, for the same reason:
       * `department_subscriptions.done_when` is text, with nowhere to keep a
       * path or a pattern. Keeping the verifier name and dropping them would
       * grade nothing on every proposal the subscription raised. */
      if (doneWhenTypedRaw) {
        const typedGate = doneWhenGate(doneWhenTypedRaw);
        if (typedGate.error) return typedGate.error;
        return json({
          error: "a department subscription cannot carry a parameterised bar yet",
          reason: "typed_done_when_not_on_subscriptions",
          blocked: {
            missing: "somewhere to keep the bar's parameters on a subscription",
            why: "department_subscriptions stores done_when as a verifier name; the path and pattern have no column there, "
              + "and a name without them would grade nothing every time the subscription proposed work",
            do: "Name one of the suite verifiers for the subscription, or omit done_when.",
          },
        }, 400);
      }
      if (doneWhenRaw) {
        const gate = doneWhenGate(doneWhenRaw);
        if ("error" in gate && gate.error) {
          return json({
            error: `done_when ${JSON.stringify(sliceChars(doneWhenRaw, 120))} is not a verifier name. `
              + `Send one of: ${DONE_WHEN_VERIFIER_NAMES.join(", ")} — or omit it.`,
            reason: "done_when_not_a_verifier",
          }, 400);
        }
        doneWhen = doneWhenRaw;
      }

      const { data: created, error: createErr } = await sr
        .from("department_subscriptions")
        .insert({
          workspace_id: workspaceId,
          on_delta: onDelta,
          department_id: departmentId,
          status: "active",
          title_template: titleTemplate,
          goal_template: goalTemplate,
          done_when: doneWhen,
        })
        .select("*")
        .maybeSingle();
      if (createErr && isMissingSubscriptions(createErr)) {
        return json({
          ok: false,
          reason: "department_subscriptions_relation_missing",
          error: "department_subscriptions is not on this plane — the migration has not been pushed",
        }, 503);
      }
      if (createErr) {
        const dup = String(createErr.code || "") === "23505";
        return json({
          error: dup
            ? `an active subscription for ${departmentId} on ${onDelta} already exists — retire it before writing another`
            : internalError(action, createErr).error,
          ...(dup ? {} : { code: "internal_error" }),
          reason: dup ? "already_subscribed" : "create_failed",
        }, dup ? 409 : 500);
      }
      return json({ ok: true, subscription: created });
    }

    if (action === "department_subscription_retire") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const subId = String(body.subscription_id || "").trim();
      if (!subId) return json({ error: "subscription_id is required" }, 400);
      const nowIso = new Date().toISOString();
      /* CAS on status, like every other retire on this plane: only active →
       * retired, so a double click reports what actually happened instead of
       * silently rewriting a retired_at that already meant something. */
      const { data: retired, error: retireErr } = await sr
        .from("department_subscriptions")
        .update({ status: "retired", retired_at: nowIso })
        .eq("id", subId)
        .eq("workspace_id", workspaceId)
        .eq("status", "active")
        .select("*")
        .maybeSingle();
      if (retireErr) return json({ ...internalError(action, retireErr) }, 500);
      if (!retired) return json({ error: "no active subscription with that id", reason: "not_active" }, 404);
      return json({ ok: true, subscription: retired });
    }

    if (action === "advance") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const now = new Date().toISOString();
      /* Same instant as `now`, in ms — parsed once so the stall check and the
       * strings it may write cannot disagree about what time this tick is. */
      const nowMs = Date.parse(now);
      /* WHERE THIS TICK'S TIME GOES, one number per phase, logged once at the
       * end — see `_shared/phase-timer.ts` for the slow ticks that asked. */
      const phases = phaseTimer();

      // 2026-08-21 · W3A: was an inline ["open","planning","executing","blocked"]
      // literal. Now the non-terminal partition of OBJECTIVE_STATUSES (value
      // unchanged) so this advance whitelist and the os-block live_objectives
      // terminal set cannot drift. Spread to a mutable string[] for `.in()`.
      const OPEN = [...OPEN_OBJECTIVE_STATUSES];
      /* The billing period the runs-exhausted read below asks about — see
       * "THE ONE QUESTION THIS TICK MAY ASK THAT IS NOT ABOUT AN OBJECTIVE". */
      const periodStart = `${monthKey(new Date(nowMs))}-01T00:00:00.000Z`;

      /* THE HEAD READS START TOGETHER (LOG-1, 2026-09-30).
       *
       * The tick stamp, the objective ids, the fold's employees, the live
       * employees, the brain's missions, the runs-exhausted card and their rule
       * set depend on the workspace id and nothing else, and each used to wait
       * for the one before it. Measured live: a 15.9 s tick whose calls took
       * ~50–160 ms of database time each but arrived ~0.7–1.0 s apart — the
       * cost is per ROUND TRIP, so seven serial trips cost seven of them.
       * They are now in flight at once and each is still awaited, and its
       * error still read, exactly where it was — so every refusal below keeps
       * its order, its status and its words. A read whose answer is not used
       * because an earlier one refused is a read, never a write; the only
       * write here is the tick stamp, which ran before any of them anyway.
       * PostgREST resolves its faults rather than rejecting; `inFlight` still
       * marks each promise handled, so a throw in one is met at its own
       * `await` and not as an unhandled rejection while an earlier one fails. */
      const inFlight = <T,>(q: PromiseLike<T>): Promise<T> => {
        const p = Promise.resolve(q);
        p.catch(() => {});
        return p;
      };
      const tickStampWrite = inFlight(sr.from("workspaces").update({
        last_tick_at: now,
        management_state: "live",
        updated_at: now,
      }).eq("id", workspaceId));
      const openIdsRead = inFlight(sr
        .from("objectives")
        .select("id", { count: "exact" })
        .eq("workspace_id", workspaceId)
        .in("status", OPEN)
        .order("created_at", { ascending: true })
        .limit(ADVANCE_OBJECTIVE_ID_SCAN));
      const foldAgentsRead = inFlight(sr
        .from("agents")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(TWIN_FOLD_CAPS.agents));
      const liveAgentsRead = inFlight(sr
        .from("agents")
        .select("*")
        .eq("workspace_id", workspaceId)
        .neq("status", "archived")
        .order("created_at", { ascending: true })
        .limit(ADVANCE_LIVE_AGENT_WINDOW + 1));
      const brainMissionsRead = inFlight(sr
        .from("missions")
        .select("id, kind, status, objective_id")
        .eq("workspace_id", workspaceId)
        .eq("kind", MACHINE_QUEUE_KIND)
        .order("created_at", { ascending: false })
        .limit(80));
      const billingOpenRead = inFlight(sr
        .from("approvals")
        .select("id, pattern")
        .eq("workspace_id", workspaceId)
        .eq("pattern", BILLING_EXHAUSTED_PATTERN)
        .or(`answered.eq.false,created_at.gte.${periodStart}`)
        .limit(1));
      const rulesRead = inFlight(readActiveRules(sr, workspaceId));
      await tickStampWrite;
      /* A TICK THAT COULD NOT READ ITS OBJECTIVES HAS NOT ADVANCED ZERO OF
       * THEM. These three reads dropped their error, so a failed SELECT was
       * the same as an empty company and the clock answered
       * `{ok:true, advanced:[], blocked:[]}` — a clean tick over a table it
       * could not read, the shape dadc671 fixed for schedules_due and
       * social_publish_due. 500 so the cron caller retries, and the founder's
       * management line says the clock could not read rather than that
       * nothing needed them. */
      /* A ROTATING WINDOW, NOT THE OLDEST FORTY — see ADVANCE_OBJECTIVE_WINDOW. */
      const { data: openObjectiveIds, error: openIdsReadErr, count: openObjectiveCount } = await openIdsRead;
      if (openIdsReadErr) {
        return json({ ...internalError(action, openIdsReadErr, "objectives could not be read"), reason: "advance_objectives_read_failed" }, 500);
      }
      const openIds: string[] = (openObjectiveIds || []).map((r) => String(r.id));
      const openObjectiveTotal = typeof openObjectiveCount === "number" ? openObjectiveCount : openIds.length;
      let windowIds = openIds;
      if (openIds.length > ADVANCE_OBJECTIVE_WINDOW) {
        const start = Math.floor(Math.random() * openIds.length);
        windowIds = Array.from({ length: ADVANCE_OBJECTIVE_WINDOW }, (_, i) => openIds[(start + i) % openIds.length]);
      }
      const { data: windowRows, error: objectivesReadErr } = windowIds.length
        ? await sr
          .from("objectives")
          .select("*")
          .eq("workspace_id", workspaceId)
          .in("status", OPEN)
          .in("id", windowIds)
        : { data: [], error: null };
      if (objectivesReadErr) {
        return json({ ...internalError(action, objectivesReadErr, "objectives could not be read"), reason: "advance_objectives_read_failed" }, 500);
      }
      const windowById = new Map((windowRows || []).map((r) => [String(r.id), r]));
      const objectives = windowIds.map((id) => windowById.get(id)).filter(Boolean);
      const examinedCount = objectives.length;
      const objectiveWindow = openObjectiveTotal > examinedCount
        ? { open: openObjectiveTotal, examined: examinedCount, not_examined: openObjectiveTotal - examinedCount }
        : undefined;

      /* THE TWIN FOLD'S EMPLOYEES — every status, NEWEST FIRST, the fold's own
       * cap (register W8). This was an unordered `.limit(80)` with a literal
       * 80, described as "every row": past eighty rows (live-smoke hires and
       * retires one per run) whichever eighty the database returned decided
       * whether a new hire was in the Twin at all, so `employee_hired` could
       * never fire for them. Newest first keeps a new hire inside the window;
       * what falls out is the oldest rows, and the fold says so
       * (`people.truncated`). */
      const { data: agents, error: agentsReadErr } = await foldAgentsRead;
      if (agentsReadErr) {
        return json({ ...internalError(action, agentsReadErr, "agents could not be read"), reason: "advance_agents_read_failed" }, 500);
      }
      /* LIVE EMPLOYEES FOR ROUTING, ON THEIR OWN READ — see
       * ADVANCE_LIVE_AGENT_WINDOW. `agents` above is the fold's window, not
       * the team: routing never reads it. */
      const { data: liveAgentRows, error: liveAgentsReadErr } = await liveAgentsRead;
      if (liveAgentsReadErr) {
        return json({ ...internalError(action, liveAgentsReadErr, "agents could not be read"), reason: "advance_agents_read_failed" }, 500);
      }
      const liveAgents = (liveAgentRows || []).slice(0, ADVANCE_LIVE_AGENT_WINDOW);
      const liveAgentsTruncated = (liveAgentRows || []).length > ADVANCE_LIVE_AGENT_WINDOW;

      const { data: missionsForBrain, error: missionsReadErr } = await brainMissionsRead;
      if (missionsReadErr) {
        return json({ ...internalError(action, missionsReadErr, "missions could not be read"), reason: "advance_missions_read_failed" }, 500);
      }

      const brain = tickCompanyBrainEdge({
        objectives: objectives || [],
        missions: missionsForBrain || [],
      });

      const advanced: Array<{
        objective_id: string;
        mission_id: string;
        agent_id?: string | null;
        agent_match?: string;
        /** "2/5" when the mission is a founder-plan step. */
        plan_step?: string;
      }> = [];
      const blocked: Array<{
        objective_id?: string;
        missing: string;
        why: string;
        do: string;
        /** Set when the block is a failed READ, not a missing thing. */
        reason?: string;
        /** The refused bar and its plan step, on the two done_when blocks. */
        done_when?: string | null;
        step?: number | null;
      }> = [];
      const skipped: Array<{ objective_id: string; why: string }> = [];
      const escalated: Array<{
        objective_id: string;
        approval_id: string | null;
        reason: string;
        via: string;
      }> = [];
      /* 2026-08-21 · U4 — objectives closed this tick, with the evidence that
       * closed them. Empty on most ticks; a close without an entry here (or a
       * blocked entry naming the refusal) does not happen. */
      const closed: Array<{
        objective_id: string;
        to: "achieved" | "failed";
        verdict_ids: string[];
        approval_id: string | null;
        why: string;
        /* What their phone actually did: true/false when push is configured,
         * "not_configured", or "not_sent: <reason>". Never omitted — a silent
         * phone under a green response is the fiction §38 forbids. */
        notified: string | boolean;
      }> = [];
      let enqueuedThisTick = 0;
      /* One billing question per tick, however many objectives hit the wall. */
      let billingAsked = false;

      /* 2026-08-21 · U4 — advance used to read only UNANSWERED approvals,
       * because all it did with an escalation was avoid raising a duplicate.
       * The terminal-close path needs the other half: the founder's ANSWER.
       * A denied super-agent recovery escalation is the only honest way an
       * objective may fail closed (auto-failing would delete the judgment
       * gate the escalation exists to provide).
       *
       * 2026-09-06 — both halves used to be read here, once per tick, as a
       * workspace-wide `.limit(80)` filtered per objective in memory. See
       * OBJECTIVE_APPROVAL_WINDOW: they are now read per objective, inside the
       * loop, and a full window refuses to decide. */
      /* THE ONE QUESTION THIS TICK MAY ASK THAT IS NOT ABOUT AN OBJECTIVE.
       *
       * "Have we already told them the runs ran out?" is workspace-level
       * (objective_id null), so it cannot come from the per-objective reads
       * inside the loop. It used to be a `.some()` over a workspace-wide
       * `.limit(80)` of every unanswered approval — at eighty open cards the
       * billing row simply fell off the end and the user got a duplicate. Asked of
       * the database by pattern, exactly, it cannot be truncated: one row or
       * none.
       *
       * A FAILED read is UNKNOWN, and UNKNOWN must read as "already open" so
       * this tick asks nothing and the next one asks again — the same rule
       * `_shared/open-approval.ts` states for the three callers that use it.
       * "The read failed" and "nothing is open" are the two facts that must
       * never be collapsed; collapsing them is what turns one bad minute into
       * a permanent duplicate.
       *
       * OPEN, OR ANSWERED THIS PERIOD (2026-09-17, decision #8). This read
       * was `.eq("answered", false)` alone, and `answer/index.ts` cannot raise
       * a limit — so the moment the user pressed Approve the card was answered,
       * this read saw nothing open, the reserve refused again, and a fresh
       * identical card was written every five minutes for as long as the
       * plan stayed free. The limit is "per month" (runs_month_key), so the
       * fact "you ran out this period" is one fact per period: a card the user
       * answered since the period began — either way — is still their answer,
       * and this tick does not ask again. A new period with the runs spent
       * again is a new fact and gets one new card. The same `.or()` shape
       * `_shared/claim-cap-terminal.ts` puts in its WHERE. */
      const { data: billingOpenRows, error: billingOpenErr } = await billingOpenRead;
      const billingOpenUnknown = Boolean(billingOpenErr);
      if (billingOpenErr) {
        blocked.push({
          missing: "the runs-exhausted question",
          why: `could not read open approvals: ${billingOpenErr.message}`,
          do: "retry advance — asking now could duplicate a card the user already has",
        });
      }
      /* THEIR WHOLE RULE SET, OR NOTHING STARTS. `readActiveRules` is the one
       * read every start of work makes (register W1): ordered, cap + 1, so a
       * rule set wider than ACTIVE_RULES_CAP starts nothing
       * (`policies_truncated`, audit F242). A FAILED READ OF THEIR RULES IS NOT
       * "NO RULES" (audit F151): one bad SELECT once started every piece of
       * work their rules would have held, with no card and `blocked: null`. Only
       * a plane whose policies migration was never pushed has no rules. */
      const advanceRules = await rulesRead;
      phases.mark("head_reads");
      const policiesTruncated = advanceRules.truncated;
      const policiesUnread = Boolean(advanceRules.unread);
      /* `rows` is null only when truncated or unread, and each objective is
       * blocked on those two before a rule is applied. */
      const activePolicies = advanceRules.rows === null ? [] : advanceRules.rows;

      if (!objectives?.length) {
        blocked.push({
          missing: "open objectives",
          why: "no open objectives to advance",
          do: "create_objective then call advance again",
        });
      } else {
        for (const objective of objectives) {
          const objectiveId = String(objective.id);
          /* 2026-08-21 — the founder's stored plan, if any. null (absent,
           * empty, or a hand-edited row the loop cannot trust) keeps every
           * line below on the exact pre-plan path: obj-advance/obj-retry
           * keys, statement-derived goal, inherited done_when. A plan
           * objective reads deeper history (12 steps × retries would blow
           * the old limit of 5); the no-plan read stays limit(5) unchanged. */
          const objectivePlan = normalizeStoredPlan(objective.plan);
          /* A plan the Mac proposed is waiting for them (propose_plan). Starting
           * the one-mission fallback now would run work the user has not agreed to
           * and make the proposal moot the moment the user approves it. */
          if (!objectivePlan && objective.proposed_plan && !objective.plan_decision) {
            /* Hold ONLY while the card the user answers is actually open. A proposal
             * whose card is gone (answered by something that is not them, a
             * rollback that failed, a row removed) would otherwise hold the
             * objective for ever behind a question Needs You no longer shows
             * (review 2026-09-24). Such a proposal is recorded as declined and
             * the objective goes on as it did before. */
            const { data: openCards, error: cardErr } = await sr.from("approvals")
              .select("id").eq("workspace_id", workspaceId).eq("objective_id", objectiveId)
              .eq("pattern", "plan_proposal").eq("answered", false).limit(1);
            if (cardErr) {
              blocked.push({
                objective_id: objectiveId,
                missing: "the plan card's state",
                why: `could not read approvals: ${cardErr.message || "unknown"}`,
                do: "retry advance — nothing was started for this objective",
              });
              continue;
            }
            if ((openCards || []).length) {
              blocked.push({
                objective_id: objectiveId,
                missing: "their answer to the proposed plan",
                why: "a plan for this objective is waiting in Needs You",
                do: "approve or deny the plan — nothing runs for this objective until then",
              });
              continue;
            }
            await sr.from("objectives")
              .update({ plan_decision: "declined", plan_decided_at: now, updated_at: now })
              .eq("id", objectiveId).eq("workspace_id", workspaceId)
              .is("plan", null).is("plan_decision", null);
            /* THE CARD MAY HAVE LANDED SINCE THE READ ABOVE (audit F196):
             * propose_plan sets the proposal first and inserts its card second.
             * Written "declined" first and looked for second, so of this tick
             * and propose_plan's own re-read, one always sees the other — a
             * card offering a plan this tick has declined is closed here. */
            await sr.from("approvals")
              .update({ answered: true, answer: "deny", answered_by: "policy", answered_at: now, updated_at: now })
              .eq("workspace_id", workspaceId).eq("objective_id", objectiveId)
              .eq("pattern", "plan_proposal").eq("answered", false);
          }
          /* `founder_stopped_at` is their stop (TECH-DEBT E5): read beside the
           * columns below, and on a plane the migration has not reached the
           * read is repeated without it, so the rows carry no marker and
           * `founderStopped` falls back to the summary. Refusing the whole
           * tick for a missing column would stall every objective. */
          const LINKED_MISSION_COLUMNS = "id, status, done_when, goal, summary, leased_at, created_at, kind, source, claim_count, lease_holder";
          const linkedQuery = (withMarker: boolean) => readRows(sr
            .from("missions")
            /* leased_at/created_at are the mission's pulse: claim_mission_heartbeat
             * refreshes leased_at on every worker check-in, and without them
             * read here the stall check below has nothing to judge and every
             * running mission looks alive forever.
             *
             * kind/source/claim_count/lease_holder are what
             * `claimCapFailureEligible` asks. Without them a mission the
             * database had already refused a fourth lease to was, here, a
             * running row that had merely gone quiet — see the sweep below. */
            .select(withMarker ? `${LINKED_MISSION_COLUMNS}, ${FOUNDER_STOP_COLUMN}` : LINKED_MISSION_COLUMNS)
            .eq("workspace_id", workspaceId)
            .eq("objective_id", objectiveId)
            .eq("kind", MACHINE_QUEUE_KIND)
            .order("created_at", { ascending: true })
            /* One window for BOTH branches. The unplanned read was `.limit(5)`:
             * ascending, so the OLDEST five, and from the sixth mission on the
             * tick counted failures, "is anything running" and the verdicts it
             * would close on without the newest mission — a paid retry the user
             * never approved, and a PASS that never closed the objective
             * (audit F53, 2026-09-29). */
            .limit(OBJECTIVE_MISSION_WINDOW));
          let linkedRead = await linkedQuery(true);
          if (linkedRead.error && isMissingFounderStopColumn(linkedRead.error)) {
            linkedRead = await linkedQuery(false);
          }
          /* A DROPPED ERROR HERE WAS A DUPLICATE MISSION, NOT A WRONG NUMBER.
           * `linked` is how this tick answers "is anything already running for
           * this objective". With the error discarded an unreadable `missions`
           * table answered "nothing", and the loop enqueued a second mission
           * against work that was already in flight — paid for twice, and
           * landing in the same checkout. Same rule the approvals reads below
           * state for themselves: UNKNOWN is not "nothing", and a tick that
           * cannot see decides nothing here. */
          if (linkedRead.error) {
            skipped.push({
              objective_id: objectiveId,
              why: "could not read this objective's missions — "
                + `${linkedRead.error.message || "unknown database error"}. `
                + "Starting work without them could enqueue a second mission "
                + "for work already running, so this tick decides nothing here",
            });
            continue;
          }
          const linked = linkedRead.rows;
          /* A full window is a truncated window — the same sentence the verdicts
           * read below applies to itself. Rows exist that this tick cannot see,
           * so neither the step pointer nor "is anything still running" can be
           * answered from what came back. The no-plan branch is NOT exempt: it
           * places no pointer, but it counts failures against grants and asks
           * "is anything still running" from exactly this list. */
          const linkedTruncated = (linked || []).length >= OBJECTIVE_MISSION_WINDOW;
          /* This objective's approvals, open and answered, read from the
           * database rather than sliced out of a workspace-wide page — see
           * OBJECTIVE_APPROVAL_WINDOW for the defect that cost. A read ERROR is
           * UNKNOWN, never "nothing open": the whole point of both lists is to
           * stop advance asking a question it has already asked or the user has
           * already answered, and a guard that fails open is not a guard. */
          const { data: openApprovals, error: openApprovalsErr } = await sr
            .from("approvals")
            .select("id, pattern, objective_id, answered")
            .eq("workspace_id", workspaceId)
            .eq("objective_id", objectiveId)
            .eq("answered", false)
            .order("created_at", { ascending: true })
            .limit(OBJECTIVE_APPROVAL_WINDOW);
          const { data: answeredApprovals, error: answeredApprovalsErr } = await sr
            .from("approvals")
            .select("id, pattern, objective_id, answer, answered, answered_by, answered_at, created_at")
            .eq("workspace_id", workspaceId)
            .eq("objective_id", objectiveId)
            .eq("answered", true)
            .order("answered_at", { ascending: false, nullsFirst: false })
            .limit(OBJECTIVE_APPROVAL_WINDOW);
          if (openApprovalsErr || answeredApprovalsErr) {
            skipped.push({
              objective_id: objectiveId,
              why: "could not read this objective's approvals — "
                + `${openApprovalsErr?.message || answeredApprovalsErr?.message}. `
                + "Deciding without them would re-ask a question already open or "
                + "already answered, so this tick decides nothing here",
            });
            continue;
          }
          /* The `.eq("objective_id", …)` above already scoped both reads; the
           * filter is restated at the point of use so these two names keep
           * meaning "this objective's", not "whatever the read above happened
           * to return", if either read is ever widened again. */
          const openForObjective = (openApprovals || []).filter(
            (a) => String(a.objective_id || "") === objectiveId,
          );
          /* A full window is a truncated window — the same sentence the
           * missions and verdicts reads above apply to themselves. The row that
           * decides may be the one this read could not see, and both directions
           * of that are harmful: a missed OPEN row raises a duplicate card the user
           * cannot answer, a missed ANSWERED row throws away a decision the user
           * already made. Neither is worth guessing. */
          if (
            openForObjective.length >= OBJECTIVE_APPROVAL_WINDOW
            || (answeredApprovals || []).length >= OBJECTIVE_APPROVAL_WINDOW
          ) {
            skipped.push({
              objective_id: objectiveId,
              why: `this objective holds at least ${OBJECTIVE_APPROVAL_WINDOW} approvals, so the `
                + "read was truncated — the open card or the answer that decides may be outside "
                + "it, and asking again or ignoring their answer are both worse than waiting",
            });
            continue;
          }

          /* 2026-09-17 · A MISSION AT THE CLAIM CAP IS NOT A SILENT ONE.
           *
           * The worker doors (`report` pending/claim) fail a machine_queue
           * mission that is at MACHINE_CLAIM_CAP with an expired lease —
           * but only when a worker polls, and a lease expires because the
           * worker that held it died. Measured on HEAD 87cecb2: this tick
           * read no claim_count, so such a row was "running" to it, and
           * `inflightDecision` waited 60 minutes and asked the founder
           * whether the machine might still be working. It cannot be: the
           * database refuses the next lease. The cap is measured, not
           * silence, so the governor runs the SAME conditional UPDATE the
           * worker door runs — exactly-once under a racing worker, ABANDONED
           * outcome row included — and moves on; the next tick retries or
           * escalates the ordinary way, the way it does after a reap. The
           * stall path below is untouched for a row that is merely quiet. */
          const cappedInflight = (linked || []).find((m) =>
            claimCapFailureEligible(m as Record<string, unknown>, nowMs)
          );
          if (cappedInflight) {
            const capTransition = await failClaimCapExhausted(
              sr,
              workspaceId,
              cappedInflight as Record<string, unknown>,
              nowMs,
            );
            /* A refused UPDATE is not a lost race: the row is still running
             * and nobody moved it (audit F150). The database's sentence is in
             * the function log; this names the failure by code. */
            if (capTransition === "refused") {
              blocked.push({
                objective_id: objectiveId,
                missing: "the claim-cap transition",
                why: `mission ${String(cappedInflight.id)} is at the claim cap with its lease expired, `
                  + "but the database refused the update that marks it failed — it is still running "
                  + "and nobody transitioned it",
                do: "retry advance — the next tick runs the same transition again",
                reason: "claim_cap_transition_refused",
              });
              continue;
            }
            skipped.push({
              objective_id: objectiveId,
              why: capTransition === "failed_at_cap"
                ? `mission ${String(cappedInflight.id)} was at the claim cap `
                  + `(claim_count ${Number(cappedInflight.claim_count) || 0}) with its lease expired `
                  + "— marked failed at the cap; the next tick retries or escalates the ordinary way"
                : `mission ${String(cappedInflight.id)} looked claim-capped but the transition matched `
                  + "no row — a worker got there first; nothing was overwritten",
            });
            continue;
          }

          /* 2026-08-21 · U4 — the measured defect: grep across
           * supabase/functions showed the ONLY objectives status update was
           * the open→"executing" write further down. No code path wrote
           * achieved/failed/cancelled, so a mission with an independent PASS
           * Verdict never closed the objective that spawned it and
           * observeObjectiveAdvance skipped it forever ("completed is the
           * worker report"). Nothing in this product ever finished.
           *
           * The close is wired to EVIDENCE, never to a model's opinion:
           *   · achieved — only when a verdicts row (written by
           *     verify/index.ts, keyed mission_id → this objective's
           *     machine_queue missions) has passed=true and no mission is
           *     still running/verifying. The verdict id(s) are recorded on
           *     the objective row (outcome_evidence).
           *   · failed — only when every mission is terminal, no PASS
           *     Verdict exists, and the founder DENIED the super-agent
           *     recovery escalation (the bounded retry advance already
           *     tracks: one retry, then escalate). The denial's approval id
           *     is the recorded reason.
           * A verdicts read error refuses to grade — UNKNOWN is not FAIL —
           * and a schema refusal (migration
           * 20260821090000_objective_terminal_close.sql not applied) lands
           * in `blocked`, loudly, instead of being swallowed. */
          const linkedIds = (linked || [])
            .map((m) => (m?.id != null ? String(m.id) : ""))
            .filter(Boolean);
          let verdictRowsForClose: Array<Record<string, unknown>> | null = [];
          if (linkedIds.length) {
            /* `attestation` and `head_authenticated` say WHO vouches for the
             * PASS the close rests on (audit v2 F4): `observeObjectiveClose`
             * still closes on a worker-attested PASS, but no longer calls it
             * independent. A plane without the attestation column is read
             * again without it — those rows then read worker-attested, the
             * conservative direction — rather than refusing every close. The
             * close records the answer: `closeAttestationEvidence`. */
            /* Widened to the row shape both reads share: the fallback below
             * selects fewer columns, and a destructured `let` would be typed
             * by the first read's columns alone (TS2322 under the pinned
             * supabase-js — the edge-function type-check gate). */
            const verdictFirstRead = await sr
              .from("verdicts")
              .select("id, mission_id, passed, attestation, head_authenticated")
              .eq("workspace_id", workspaceId)
              .in("mission_id", linkedIds)
              /* Ordered, because the plan step pointer is derived from this
               * read: an unordered read is a different set under truncation
               * on two racing clocks, and two clocks that disagree mint two
               * different step dedupe keys — both of which insert. */
              .order("created_at", { ascending: true })
              .limit(VERDICT_READ_WINDOW);
            let verdictRows: Array<Record<string, unknown>> | null = verdictFirstRead.data;
            let verdictReadErr = verdictFirstRead.error;
            if (verdictReadErr && isMissingAttestationColumn(verdictReadErr)) {
              /* The same read, the same order and window, without the column. */
              const verdictFallbackRead = await sr
                .from("verdicts")
                .select("id, mission_id, passed")
                .eq("workspace_id", workspaceId)
                .in("mission_id", linkedIds)
                .order("created_at", { ascending: true })
                .limit(VERDICT_READ_WINDOW);
              verdictRows = verdictFallbackRead.data;
              verdictReadErr = verdictFallbackRead.error;
            }
            verdictRowsForClose = verdictReadErr ? null : ((verdictRows || []) as Array<Record<string, unknown>>);
            /* A full window is a truncated window: rows exist that this tick
             * cannot see, so the pointer would be placed from a partial view.
             * For a plan objective that is UNKNOWN, not progress — hand it to
             * the refuse-to-guess branch below. Closing is unaffected:
             * truncation can only understate progress, never overstate it. */
            if (
              objectivePlan && verdictRowsForClose &&
              verdictRowsForClose.length >= VERDICT_READ_WINDOW
            ) {
              verdictRowsForClose = null;
            }
          }
          /* Hoisted out of the close block: an ANSWERED escalation is an input
           * to both halves of the tick. Denied closes the objective (below);
           * approved is an attempt the founder granted, which the advance
           * decision must spend — before this it was thrown away and the user was
           * asked the same question on the next tick, forever. */
          const answeredForObjective = (answeredApprovals || []).filter(
            (a) => String(a.objective_id || "") === objectiveId,
          );
          /* `!linkedTruncated`, because a close is the one direction a truncated
           * MISSION list can overstate: "achieved" requires that no mission is
           * still running, and a running mission can be one of the rows this
           * read could not see. The verdicts window cannot do that — it only
           * ever hides evidence of progress — which is why its own comment says
           * closing is unaffected and this one does not. */
          if (verdictRowsForClose && !linkedTruncated) {
            const closeDecision = observeObjectiveClose(linked || [], verdictRowsForClose, {
              answeredEscalations: answeredForObjective,
              /* With a plan, "achieved" needs a PASS Verdict for the LAST
               * step's mission (prior steps completed+verified). A PASS on
               * step 1 of 2 must NOT close the objective. */
              plan: objectivePlan,
            });
            if (closeDecision.action === "close") {
              const { data: closedRow, error: closeErr } = await sr
                .from("objectives")
                .update({
                  status: closeDecision.to,
                  outcome_summary: closeDecision.why,
                  outcome_evidence: {
                    verdict_ids: closeDecision.verdict_ids,
                    approval_id: closeDecision.approval_id,
                    ...closeAttestationEvidence(closeDecision),
                    closed_by: "advance-observe",
                    closed_at: now,
                  },
                  updated_at: now,
                })
                .eq("id", objectiveId)
                .eq("workspace_id", workspaceId)
                .in("status", OPEN)
                .select("id, status")
                .maybeSingle();
              if (closeErr || !closedRow) {
                blocked.push({
                  objective_id: objectiveId,
                  missing: "terminal close",
                  why: closeErr?.message
                    || "objective close wrote no row — status raced or schema refused it",
                  do: "apply supabase/migrations/20260821090000_objective_terminal_close.sql, then retry advance",
                });
                continue;
              }
              /* Tell them the outcome finished — once, and only here.
               *
               * This is the ONE moment an objective becomes terminal: the
               * update above carries `.in("status", OPEN)`, so a second tick
               * matches no row and never reaches this line. That is the whole
               * re-send guard — `notify send_objective` has no "already
               * announced" flag and cannot have one without `notify` writing
               * state, so the announcement belongs at the transition, not at a
               * door anyone may knock on twice.
               *
               * Informational, never a decision: `pushObjectiveToWorkspace`
               * pins low urgency inside itself and composes "Objective
               * achieved" from the row's own status word. It does not ask them
               * for anything, and it cannot borrow the Needs You channel.
               *
               * Strictly downstream. The close is already written and already
               * visible; a push failure must not unwind it, so the throw is
               * swallowed and the tick reports what happened either way. An
               * unevidenced row makes the composer throw rather than announce
               * — the same refusal the notify door returns as 409. */
              let closeNotified: string | boolean = false;
              try {
                const fan = await pushObjectiveToWorkspace(sr, workspaceId, {
                  id: objectiveId,
                  workspace_id: workspaceId,
                  statement: objective.statement,
                  status: closeDecision.to,
                  outcome_evidence: { verdict_ids: closeDecision.verdict_ids },
                });
                closeNotified = fan.configured ? fan.sent > 0 : "not_configured";
              } catch (e) {
                closeNotified = `not_sent: ${(e as Error)?.message || "push refused"}`;
              }
              closed.push({
                objective_id: objectiveId,
                to: closeDecision.to,
                verdict_ids: closeDecision.verdict_ids,
                approval_id: closeDecision.approval_id,
                why: closeDecision.why,
                notified: closeNotified,
              });
              continue;
            }
          }

          /* Step-aware fork. The plan observer needs the verdicts read to
           * place the step pointer; if that read errored (null), UNKNOWN is
           * neither "step done" nor "step pending" — refuse to decide rather
           * than re-enqueue a verified step or skip an unverified one. The
           * no-plan branch is the pre-plan call, untouched. */
          /* The unplanned branch's half of the same refusal: a failure count
           * taken from a prefix spends a grant the user never gave, and a running
           * mission outside the window reads as "nothing running". */
          if (!objectivePlan && linkedTruncated) {
            skipped.push({
              objective_id: objectiveId,
              why: `missions read was truncated at ${OBJECTIVE_MISSION_WINDOW} rows — the failure `
                + "count and whether anything is still running cannot be read from the oldest of "
                + "them, refusing to guess",
            });
            continue;
          }
          if (objectivePlan && (!verdictRowsForClose || linkedTruncated)) {
            skipped.push({
              objective_id: objectiveId,
              why: linkedTruncated
                ? `missions read was truncated at ${OBJECTIVE_MISSION_WINDOW} rows — the step `
                  + "pointer would be placed from the oldest of them and would regress onto a "
                  + "step that already passed, refusing to guess"
                : "verdicts read failed or was truncated — cannot place the plan step pointer, refusing to guess",
            });
            continue;
          }
          let decision = objectivePlan
            ? observeObjectivePlanAdvance(objectivePlan, linked || [], verdictRowsForClose, {
              openEscalations: openForObjective,
              answeredEscalations: answeredForObjective,
              nowMs: nowMs,
            })
            : observeObjectiveAdvance(linked || [], {
              openEscalations: openForObjective,
              answeredEscalations: answeredForObjective,
              nowMs: nowMs,
            });

          /* 2026-09-17 · THE LIFETIME CAP, AT THE ENQUEUE SITE. Every decision
           * above is per attempt; this is the one that counts. The count is
           * derived here, from rows, at read time — never a stored counter
           * (plan-limits.ts's header is why). The read window is the cap plus
           * every answered card this tick loaded plus one, so a full window
           * still lands at/over whatever `allowed` the grants add up to. A
           * read that FAILS is UNKNOWN, and UNKNOWN does not enqueue: the
           * objective is blocked, out loud, and the next tick asks again. */
          if (decision.action === "enqueue") {
            const lifetimeWindow = OBJECTIVE_LIFETIME_MISSION_CAP + answeredForObjective.length + 1;
            const { data: lifetimeRows, error: lifetimeErr } = await sr
              .from("missions")
              .select("id")
              .eq("workspace_id", workspaceId)
              .eq("objective_id", objectiveId)
              .eq("kind", MACHINE_QUEUE_KIND)
              .order("created_at", { ascending: true })
              .limit(lifetimeWindow);
            if (lifetimeErr) {
              blocked.push({
                objective_id: objectiveId,
                missing: "lifetime mission count",
                why: `missions read failed: ${lifetimeErr.message} — the count is UNKNOWN, refusing to enqueue`,
                do: "retry advance — a count that cannot be measured is not zero",
              });
              continue;
            }
            const lifetimeCount = (lifetimeRows || []).length;
            const lastLifetime = lifetimeRows?.[lifetimeRows.length - 1];
            const capDecision = lifetimeMissionCapDecision(lifetimeCount, {
              openEscalations: openForObjective,
              answeredEscalations: answeredForObjective,
              lastMissionId: lastLifetime?.id != null ? String(lastLifetime.id) : null,
            });
            if (capDecision) decision = capDecision;
          }

          if (decision.action === "skip") {
            skipped.push({
              objective_id: objectiveId,
              why: decision.why,
            });
            continue;
          }

          /* The founder approved stopping a mission that went silent. This is
           * the only place advance may end a mission it did not start, and it
           * ends exactly one row, by id, only while that row is still open —
           * a worker that woke up and finished in the meantime wins the race
           * and its result stands. The status guard IS the race resolution;
           * without it an approval from an hour ago could overwrite a real
           * completion with "stopped". */
          if (decision.action === "reap") {
            const { data: reaped, error: reapErr } = await sr
              .from("missions")
              .update({ status: "failed", summary: decision.summary, updated_at: now })
              .eq("id", decision.mission_id)
              .eq("workspace_id", workspaceId)
              .in("status", ["running", "verifying"])
              .select("id, agent_id, kind")
              .maybeSingle();
            if (reapErr) {
              blocked.push({
                objective_id: objectiveId,
                missing: "stop the stalled mission",
                why: reapErr.message,
                do: "retry advance — the mission is still marked running",
              });
              continue;
            }
            /* A reaped mission went silent and nobody finished it — ABANDONED,
             * by the `mission_outcomes` migration's own definition. No worker
             * ledger will ever reach the verifier for it, so the terminal
             * transition writes the outcome row itself. Idempotent, never
             * throws, and the stop above is already committed. */
            if (reaped?.id) {
              await writeMissionOutcome(sr, {
                workspaceId,
                missionId: String(reaped.id),
                verdict: "ABANDONED",
                employeeId: reaped.agent_id,
                workflowKind: reaped.kind,
              });
            }
            skipped.push({
              objective_id: objectiveId,
              why: reaped
                ? `${decision.why} — mission ${decision.mission_id} marked failed; the next tick retries or escalates the ordinary way`
                : "the stalled mission finished on its own before the stop landed — nothing was overwritten",
            });
            continue;
          }

          if (decision.action === "escalate") {
            const { data: approval, error: escErr } = await sr.from("approvals").insert({
              workspace_id: workspaceId,
              mission_id: decision.mission_id,
              objective_id: objectiveId,
              question: decision.question,
              options: ["approve", "deny"],
              risk: decision.risk,
              kind: decision.kind,
              pattern: decision.pattern,
              raised_by: "super-agent",
              answered: false,
              owner_email: workspace.owner_email || email,
              workspace_member_emails: members,
              acl_epoch: Number(workspace.acl_epoch) || 0,
            }).select("id").maybeSingle();
            if (escErr || !approval) {
              blocked.push({
                objective_id: objectiveId,
                missing: "escalation",
                why: escErr?.message || "approval create failed",
                do: "retry advance after checking approvals",
              });
              continue;
            }
            escalated.push({
              objective_id: objectiveId,
              approval_id: approval.id,
              reason: decision.reason,
              via: decision.mission_id ? "approval" : "objective_queue",
            });
            continue;
          }

          if (enqueuedThisTick >= ADVANCE_ENQUEUE_CAP) {
            blocked.push({
              objective_id: objectiveId,
              missing: "enqueue capacity this tick",
              why: `advance enqueue cap ${ADVANCE_ENQUEUE_CAP} reached this tick`,
              do: "call advance again on the next tick — remaining objectives wait",
            });
            continue;
          }

          /* A RULE SET READ ONLY IN PART IS NOT "NO RULE" — see ACTIVE_RULES_CAP.
           *
           * BEFORE THE RESERVE, NOT AFTER IT (register W2). Both flags come
           * from the one `readActiveRules` read made before this loop, so they
           * are facts about the whole tick: this objective cannot start whatever
           * the rest of the loop finds. They were tested after
           * `reserve_mission_run`, which spent a reserve and a hand release per
           * objective on a tick that could start nothing — and a throw between
           * the two would have kept the run. Checked here, nothing is reserved
           * and there is nothing to hand back. */
          if (policiesTruncated) {
            blocked.push({
              objective_id: objectiveId,
              missing: "every one of your rules",
              why: `you have more than ${ACTIVE_RULES_CAP} active rules and advance read ${ACTIVE_RULES_CAP} — `
                + "it will not start work past a rule it did not see",
              do: "Retire the rules you no longer need in Setup · Policies, then retry advance",
              reason: "policies_truncated",
            });
            continue;
          }
          if (policiesUnread) {
            blocked.push({
              objective_id: objectiveId,
              missing: "your rules",
              why: "your rules could not be read — advance will not start work a rule of yours might hold",
              do: "Nothing to change; retry advance once the company can be read again",
              reason: "policies_read_failed",
            });
            continue;
          }

          const { data: reserved, error: reserveErr } = await sr.rpc("reserve_mission_run", {
            p_workspace_id: workspaceId,
          });
          if (reserveErr || !reserved?.id) {
            blocked.push({
              objective_id: objectiveId,
              missing: "billing capacity",
              why: reserveErr ? `run reserve errored: ${reserveErr.message}` : "run reserve refused",
              /* An errored reserve is UNKNOWN, not their cap (see below) — its
               * remedy is a retry, never an upgrade or a plan-row check. */
              do: reserveErr
                ? "Nothing to change on your plan — the run reserve errored, which says nothing about your runs; retry advance"
                : runCapRemedy(workspace),
            });
            /* `blocked` goes to whoever called advance. On this path that is a
             * cron, and a cron does not read. Every other reserve site in this
             * file answers a founder who is looking at the screen — the user gets a
             * 402 and knows instantly. Here the company simply stops, quietly,
             * for as long as nobody happens to open the app: objectives the user
             * asked for stay open, no mission is enqueued, no question is
             * raised, and the one thing standing between them and a working
             * company is a number in a billing row nobody told them about.
             *
             * So it asks. Once — deduped on the pattern like every other
             * escalation, and workspace-level with objective_id null, because
             * running out of runs is a fact about the company and not about
             * the objective that happened to discover it. (Attaching it to the
             * objective would also let judgment.ts's terminal-objective filter
             * hide it the moment that objective ends.)
             *
             * Only when the reserve REFUSED. An RPC error is UNKNOWN — the
             * limit may be nowhere near — and billing their attention for a
             * network blip is its own kind of noise. */
            if (!reserveErr && !billingAsked) {
              billingAsked = true;
              const alreadyOpen = billingOpenUnknown || (billingOpenRows || []).some(
                (a) => String(a.pattern || "") === BILLING_EXHAUSTED_PATTERN,
              );
              if (!alreadyOpen) {
                const billingWrite = await readRow(sr.from("approvals").insert({
                  workspace_id: workspaceId,
                  mission_id: null,
                  objective_id: null,
                  /* A statement, not a question: no answer on this card can
                   * raise a limit (answer/index.ts returns limit_raised:false),
                   * so the Needs You renderer turns its approve into a link to
                   * /settings#plan (src/lib/os-ui.js approvalOptionLink). */
                  question:
                    "Your company has used every run on its plan for this period, so it has "
                    + "stopped starting new work. Nothing has failed and nothing was lost — the "
                    + "open objectives are waiting. Subscribing on the Plan page restarts work.",
                  options: ["approve", "deny"],
                  risk: "high",
                  kind: "payment",
                  pattern: BILLING_EXHAUSTED_PATTERN,
                  raised_by: "super-agent",
                  answered: false,
                  owner_email: workspace.owner_email || email,
                  workspace_member_emails: members,
                  acl_epoch: Number(workspace.acl_epoch) || 0,
                }).select("id").maybeSingle());
                /* THE ONE CARD THAT SAYS THE COMPANY STOPPED. A dropped error
                 * here meant it simply was not raised and the tick said
                 * nothing about it — the user reads a green advance over a company
                 * that has stopped starting work and has not been told why. */
                if (billingWrite.error) {
                  blocked.push({
                    objective_id: objectiveId,
                    missing: "the runs-exhausted question",
                    why: `the card could not be written: ${billingWrite.error.message || "unknown database error"}`,
                    do: "retry advance — your company has stopped starting work and has not been told",
                  });
                } else if (billingWrite.row) {
                  escalated.push({
                    objective_id: objectiveId,
                    approval_id: String(billingWrite.row.id),
                    reason: "runs_exhausted",
                    via: "approval",
                  });
                }
              }
            }
            continue;
          }

          /* THEIR OWNER IS NEVER "NOT STAFFED" BECAUSE OF THE ROWS AHEAD OF IT.
           * An owner outside the live window is read by id; a failed read is
           * UNKNOWN and said so, never routed around. */
          let routingPool = liveAgents;
          const ownerAgentId = objective.owner_agent_id ? String(objective.owner_agent_id) : "";
          if (ownerAgentId && !liveAgents.some((a) => String(a.id) === ownerAgentId)) {
            const ownerRead = await readRow(sr.from("agents").select("*")
              .eq("id", ownerAgentId).eq("workspace_id", workspaceId).neq("status", "archived").maybeSingle());
            if (ownerRead.error) {
              await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
              blocked.push({
                objective_id: objectiveId,
                missing: "the owning employee",
                why: "the employee this objective names as owner could not be read — advance does not route around them",
                do: "Nothing to hire or set; retry advance once the company can be read again",
                reason: "owner_agent_read_failed",
              });
              continue;
            }
            if (ownerRead.row) routingPool = [...liveAgents, ownerRead.row];
          }
          const picked = pickAgentForObjective(objective, routingPool);
          const agent = picked.agent;
          if (!agent) {
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            blocked.push({
              objective_id: objectiveId,
              missing: "staffed employee",
              why: "advance will not invent a worker — no honest agent match",
              do: "Hire an Engineering Claude employee or set owner_agent_id, then retry advance",
            });
            continue;
          }
          const advanceExecutor = agent?.executor_uri
            ? String(agent.executor_uri)
            : "cli://claude-code";
          const advanceBlocked = refuseBlockedExecutor(advanceExecutor);
          if (advanceBlocked) {
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            blocked.push({
              objective_id: objectiveId,
              missing: "founder-available executor",
              why: advanceBlocked.error,
              do: "Hire or assign cli://claude-code, then retry advance",
            });
            continue;
          }

          /* The observation columns come with: the cold-start bar below is
           * derived from what the repository IS, and reading only its name
           * would leave that derivation with nothing to read. */
          const advanceRegistered = await loadActiveRepositories(
            sr, workspaceId, "id, full_name, status, language, package_manager, has_tests",
          );
          if (advanceRegistered.error) {
            /* Not "registered repo" missing — the LIST could not be read.
             * The reserved run goes back, the objective is reported blocked
             * with the read named, and the tick goes on: this is the clock,
             * and a founder reading the tick's answer must see UNKNOWN, not a
             * repository the user registered yesterday reported missing. */
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            blocked.push({
              objective_id: objectiveId,
              missing: "repository list",
              why: "the registered repositories could not be read — advance does not guess",
              do: "Nothing to register; retry advance once the company can be read again",
              reason: "repositories_read_failed",
            });
            continue;
          }
          const registeredForAdvance = advanceRegistered.rows;
          const advanceRepo = resolveMachineRepo({
            agentRepo: agent?.repo,
            registered: registeredForAdvance,
          });
          if (!advanceRepo || !isRegisteredRepo(advanceRepo, registeredForAdvance)) {
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            blocked.push({
              objective_id: objectiveId,
              missing: "registered repo",
              why: "advance will not enqueue a machine_queue with no owner/name",
              do: "Register owner/name and bind it to the employee, then retry advance",
            });
            continue;
          }

          /* 2026-08-21 — a plan-step enqueue carries the STEP's contract:
           * goal and done_when come from the founder's step, never from the
           * statement or from inheritance. done_when was stored as a
           * verifier NAME at create; the gate re-runs anyway so a hand-
           * edited row is refused loudly, not executed. */
          const planStep = decision.reason === "plan_step" || decision.reason === "plan_step_retry"
            ? decision
            : null;
          const inherited = inheritAdvanceFields(linked || []);
          /* A COLD START HAS NO PREVIOUS MISSION, so it inherits no bar.
           *
           * Measured on the live plane 2026-08-23: 138 of 172 machine_queue
           * missions carried `done_when: null`. That is not a bug in any one of
           * them — it is what a cold start is. And a mission with nothing to
           * prove can be reported complete but never graded, so it never closes
           * the objective that spawned it. Two objectives on this plane hold a
           * genuine PASS Verdict and are recorded "cancelled", for want of a bar.
           *
           * So when nothing is inherited and no plan step names one, the bar
           * comes from the repository as OBSERVED — package manager, language,
           * tests present — and from nothing else. Not the objective's wording,
           * which is a wish. Not a model's guess about how this repo is probably
           * tested, because a wrong verifier fails work that actually succeeded.
           * Nothing observed still means no bar, exactly as before.
           *
           * The base44 plane has done this for weeks. This is the live one.
           *
           * ONLY THE MISSION'S OWN REPOSITORY. The derivation returns the first
           * row with observed tests, and it used to be handed every registered
           * repository — so an employee bound to an npm repo with no tests
           * observed had its first mission graded by another repo's pytest.
           * Matched the way GitHub matches (`repoNameKey`). */
          const advanceRepoKey = repoNameKey(advanceRepo);
          const coldStartBar = !planStep && !inherited.done_when
            ? verifierFromRepositoryEdge(
              registeredForAdvance.filter((r) => repoNameKey(r.full_name) === advanceRepoKey),
              DONE_WHEN_VERIFIER_NAMES,
            )
            : null;
          const rawDoneWhen = planStep
            ? planStep.done_when
            : (inherited.done_when || coldStartBar?.verifier || null);
          const inheritedDone = rawDoneWhen
            ? doneWhenGate(rawDoneWhen)
            : { verifier: null as string | null };
          if ("error" in inheritedDone && inheritedDone.error) {
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            blocked.push({
              objective_id: objectiveId,
              missing: planStep ? "plan step done_when" : "inherited done_when",
              why: planStep
                ? `plan step ${planStep.step_index + 1} done_when is not an accepted verifier`
                : "previous mission done_when is not an accepted verifier",
              do: planStep
                ? "Fix objectives.plan so done_when is a vocabulary name, then retry advance"
                : "PATCH the prior mission done_when to a vocabulary name (proof-note) then retry advance",
              /* The bar itself, so the Needs You card can quote what THE USER wrote
               * rather than the sentence above (audit F59). */
              done_when: sliceChars(typeof rawDoneWhen === "string" ? rawDoneWhen : JSON.stringify(rawDoneWhen), 400),
              step: planStep ? planStep.step_index + 1 : null,
            });
            continue;
          }
          const statement = String(objective.statement || "").trim();
          const goal = planStep
            ? sliceChars(planStep.goal, 4000)
            : statement
            ? sliceChars(`Advance objective: ${statement}`, 4000)
            : sliceChars(inherited.goal || `Advance objective ${objectiveId}`, 4000);
          const dedupeKey = advanceDedupeKey(objectiveId, decision);

          const policyContext = {
            objective,
            step: planStep
              ? { order: planStep.step_index + 1, attempts: planStep.attempt }
              : decision.reason === "retry"
              ? { order: 1, attempts: 1 }
              : null,
            /* The repository the mission below will CARRY, not the one written
             * on the employee row. `advanceRepo` falls back to the workspace's
             * only registered repository when the employee is unbound, and
             * normalises a URL-shaped binding; checking `agent.repo` instead
             * let an unbound employee start work on a repository the founder
             * asked to be consulted about, with no card (F152). */
            repo: advanceRepo,
          };
          /* 2026-09-29 · THEIR ANSWER TO A POLICY CARD IS AN ANSWER (F60).
           *
           * applyPolicies is stateless on purpose — no policy may ever make the
           * company ask less — so it holds this enqueue on every tick. Before
           * this block the only thing between that hold and a new card was a
           * check for an OPEN one: them "approve" started nothing, them "deny"
           * stopped nothing, and the next tick asked the same question again,
           * for ever.
           *
           * The card is keyed to the ENQUEUE it holds (`dedupeKey`, a pure
           * function of DB state — the key missions_dedupe_uq collapses on), so
           * one approve starts this one mission and nothing after it: a retry
           * or the next plan step has another key, and the policy asks again.
           * Only their own answer (`answered_by === "human"`) releases the hold —
           * the rule the user wrote so the company would ask THEM is never answered
           * by a machine, a Twin, or itself. A deny parks this enqueue and says
           * so; it does not close the objective (a policy deny cannot fail an
           * objective — objective-terminal-close.test.mjs). The Twin keys on the
           * question text, not on this pattern, so the class does not split. */
          const herPolicyWordFor = (h: { hold: boolean; policy_id: string | null }) => {
            if (!h.hold) return "";
            const pattern = `${h.policy_id ? `policy:${h.policy_id}` : "policy:hold"}:${dedupeKey}`;
            const theirs = answeredForObjective.find(
              (a) => String(a.pattern || "") === pattern
                && String((a as { answered_by?: unknown }).answered_by || "") === "human",
            );
            return String(theirs?.answer || "").trim().toLowerCase();
          };
          /* ONE ANSWER IS AN ANSWER TO ONE RULE (review of 3325c0b).
           * applyPolicies names only the FIRST rule that holds. Their approve of
           * that rule's card is not an answer to any other rule holding the
           * same enqueue: an approve of "ask before engineering" let a retry
           * past their attempt cap, and past "ask before acme/app", without
           * either rule ever raising a card. So the rules the user has approved
           * for this enqueue are set aside one at a time and the rest are
           * asked again — until none holds (start), one the user denied (park), or
           * one the user has not answered (raise THAT rule's card). policy-edge.ts
           * is untouched: every rule still holds on its own. A hold with no
           * policy id cannot be tied to one rule, so no approve releases it. */
          let rulesStillAsking = activePolicies;
          let held = applyPolicies(rulesStillAsking, policyContext);
          let herPolicyWord = herPolicyWordFor(held);
          while (held.hold && held.policy_id && herPolicyWord === "approve") {
            const approvedRule = held.policy_id;
            rulesStillAsking = rulesStillAsking.filter((p) => String(p?.id ?? "") !== approvedRule);
            held = applyPolicies(rulesStillAsking, policyContext);
            herPolicyWord = herPolicyWordFor(held);
          }
          const policyBase = held.policy_id ? `policy:${held.policy_id}` : "policy:hold";
          const policyPattern = `${policyBase}:${dedupeKey}`;
          if (held.hold && (herPolicyWord !== "approve" || !held.policy_id)) {
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            if (herPolicyWord === "deny") {
              skipped.push({
                objective_id: objectiveId,
                why: "you said no when your policy asked before starting this — it stays held; "
                  + "retire the policy or cancel the objective to change that",
              });
              continue;
            }
            /* A card raised before 2026-09-29 carries the bare `policy:<id>`
             * pattern. While one is still open it is the question on them
             * screen, so it is not asked a second time. */
            const alreadyPolicy = openForObjective.find(
              (a) => String(a.pattern || "") === policyPattern || String(a.pattern || "") === policyBase,
            );
            if (alreadyPolicy) {
              skipped.push({
                objective_id: objectiveId,
                why: "open policy escalation already exists",
              });
              continue;
            }
            const { data: policyApproval, error: policyEscErr } = await sr.from("approvals").insert({
              workspace_id: workspaceId,
              mission_id: null,
              objective_id: objectiveId,
              question: held.question,
              options: ["approve", "deny"],
              kind: "judgment",
              pattern: policyPattern,
              raised_by: "policy",
              answered: false,
              owner_email: workspace.owner_email || email,
              workspace_member_emails: members,
              acl_epoch: Number(workspace.acl_epoch) || 0,
            }).select("id").maybeSingle();
            if (policyEscErr || !policyApproval) {
              blocked.push({
                objective_id: objectiveId,
                missing: "policy escalation",
                why: policyEscErr?.message || "approval create failed",
                do: "retry advance after checking approvals",
              });
              continue;
            }
            escalated.push({
              objective_id: objectiveId,
              approval_id: policyApproval.id,
              reason: "policy",
              via: "approval",
            });
            continue;
          }

          /* A plan proposal can land between this tick's read of the objective
           * and this insert (propose_plan checks for missions, then sets the
           * proposal). The one-mission fallback re-reads first, so the two
           * never both happen (review 2026-09-24). */
          if (!planStep) {
            const { data: fresh, error: freshErr } = await sr.from("objectives")
              .select("proposed_plan, plan_decision").eq("id", objectiveId).eq("workspace_id", workspaceId).limit(1);
            const f = (fresh || [])[0];
            if (freshErr || (f && f.proposed_plan && !f.plan_decision)) {
              await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
              skipped.push({
                objective_id: objectiveId,
                why: freshErr
                  ? `could not re-read the objective before starting it: ${freshErr.message || "unknown"}`
                  : "a plan was proposed for this objective while this tick ran — it waits for their answer",
              });
              continue;
            }
          }

          /* The key's own read, and the same rule as the one below it: a key
           * we could not read is not a key that is free. Nothing is written
           * yet but the reservation, which is handed back. */
          const { data: existing, error: existingErr } = await sr
            .from("missions")
            .select("id")
            .eq("workspace_id", workspaceId)
            .eq("dedupe_key", dedupeKey)
            .maybeSingle();
          if (existingErr) {
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            skipped.push({
              objective_id: objectiveId,
              why: `could not read whether this objective's mission is already queued: ${existingErr.message || "unknown"}`,
            });
            continue;
          }
          if (existing) {
            /* THE RESERVATION IS HANDED BACK ONLY ON THE PATHS THAT SKIP.
             *
             * It used to be released here, on entry, before the split below. The
             * two skips needed that; the take-over did not — it clears the stale
             * key and falls through to the insert, so the new mission ran with
             * its run handed back: uncounted against their cap, and released a
             * second time by any later failure on this path (insert refused,
             * objective closed mid-tick). */
            /* THIS READ DECIDES WHETHER A LIVE MISSION KEEPS ITS IDEMPOTENCY KEY.
             *
             * `error` was dropped, so a failed SELECT read as "no such row" and
             * fell through to the else branch, which is not a no-op: it runs
             * `UPDATE missions SET dedupe_key = null` on a mission that may be
             * RUNNING right now, and then inserts a second mission for the same
             * objective. `missions_dedupe_uq` cannot catch the duplicate,
             * because the key it would have collided with was just erased by
             * the line above it. The cost is a reserved run, a second worker on
             * one objective, and the model tokens both of them spend.
             *
             * A key we could not read is not a key that is free. The reserve is
             * released on the skip itself, so skipping writes nothing at all, and
             * `advanceDedupeKey` is a pure function of database state — the next
             * tick computes the same key and asks the same question. */
            const { data: existingFull, error: existingFullErr } = await sr.from("missions")
              .select("id, status")
              .eq("id", existing.id).eq("workspace_id", workspaceId).maybeSingle();
            if (existingFullErr) {
              await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
              skipped.push({
                objective_id: objectiveId,
                why: "could not read the mission holding this dedupe key: "
                  + `${existingFullErr.message || "unknown"} — its key was left intact`,
              });
              continue;
            }
            if (existingFull?.status === "running") {
              await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
              skipped.push({
                objective_id: objectiveId,
                why: "dedupe mission already running",
              });
              continue;
            }
            await sr.from("missions").update({ dedupe_key: null })
              .eq("id", existing.id).eq("workspace_id", workspaceId);
          }

          const { data: mission, error: insErr } = await sr.from("missions").insert({
            workspace_id: workspaceId,
            agent_id: agent ? String(agent.id) : null,
            environment_id: agent?.environment_id ? String(agent.environment_id) : null,
            objective_id: objectiveId,
            source: "cli",
            kind: MACHINE_QUEUE_KIND,
            status: "running",
            title: planStep ? planStep.title : sliceChars(goal, 120),
            goal,
            repo: advanceRepo,
            executor: agent?.executor_uri ? String(agent.executor_uri) : "cli://claude-code",
            done_when: inheritedDone.verifier || null,
            dedupe_key: dedupeKey,
            summary: planStep
              ? `Queued by advance plan step ${planStep.step_index + 1}/${planStep.step_count}`
                + (planStep.reason === "plan_step_retry" ? " retry" : "")
              : decision.reason === "retry"
              ? "Queued by advance retry"
              /* Where the bar came from, in the row itself. A verifier that
               * appeared from nowhere is the thing this product refuses to be:
               * whoever reads this mission can see it was the repository that
               * set the standard, and what was observed to set it. */
              : coldStartBar
              ? `Queued by advance cold-start — bar from ${coldStartBar.full_name || "the registered repository"} (${coldStartBar.observed.join(", ")})`
              : "Queued by advance cold-start",
          }).select("*").maybeSingle();

          if (insErr || !mission) {
            await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
            if (isUniqueDedupeViolation(insErr)) {
              skipped.push({
                objective_id: objectiveId,
                why: "dedupe mission already exists",
              });
              continue;
            }
            blocked.push({
              objective_id: objectiveId,
              missing: "mission enqueue",
              why: insErr?.message || "enqueue failed",
              do: "retry advance after checking missions constraints",
            });
            continue;
          }

          /* THE OBJECTIVE IS ASKED AGAIN NOW THAT THE MISSION EXISTS.
           *
           * This tick read the objective as open once, at the top of the walk.
           * `cancel_objective` (or a second tick's observe-close) can land at
           * any await since then. The flip used to be an unguarded UPDATE, so it
           * overwrote "cancelled" with "executing" after cancel had answered
           * "nothing was left running". The cancel was then undone for good, and
           * a run was spent on the outcome the user stopped (QA F158). An objective
           * already executing got no write at all, so its orphan mission ran
           * unnoticed.
           *
           * So the flip is a CAS on the OPEN statuses, and an executing
           * objective is re-read under the same guard. It happens AFTER the
           * insert on purpose. Cancel writes the objective and then reads
           * missions; this writes the mission and then reads the objective. At
           * least one of the two sees the other: either cancel counts this
           * mission, or this sees the cancellation and withdraws the mission.
           * A failed re-read keeps the mission, which is what this code did
           * before. */
          const { data: stillOpen, error: stillOpenErr } = String(objective.status) === "open"
            ? await sr.from("objectives")
              .update({ status: "executing", updated_at: now })
              .eq("id", objectiveId).eq("workspace_id", workspaceId)
              .in("status", [...OPEN_OBJECTIVE_STATUSES])
              .select("id").maybeSingle()
            : await sr.from("objectives")
              .select("id")
              .eq("id", objectiveId).eq("workspace_id", workspaceId)
              .in("status", [...OPEN_OBJECTIVE_STATUSES])
              .maybeSingle();
          if (!stillOpenErr && !stillOpen) {
            /* Closed the way the fleet refusal above closes a mission nobody
             * may run: `refused` stops it being claimable and clears any lease,
             * the outcome is ABANDONED, and the run is handed back. Nothing is
             * deleted. */
            const { data: withdrawn, error: withdrawErr } = await sr.from("missions").update({
              status: "refused",
              summary: "Withdrawn by the tick that queued it — its objective was closed while the tick ran, so no worker may run it",
              lease_holder: null,
              leased_at: null,
              updated_at: now,
            }).eq("id", mission.id).eq("workspace_id", workspaceId).eq("status", "running")
              .select("id, agent_id, kind").maybeSingle();
            if (withdrawn?.id) {
              await writeMissionOutcome(sr, {
                workspaceId,
                missionId: String(withdrawn.id),
                verdict: "ABANDONED",
                employeeId: withdrawn.agent_id,
                workflowKind: withdrawn.kind,
              });
              await sr.rpc("release_mission_run", { p_workspace_id: workspaceId });
              skipped.push({
                objective_id: objectiveId,
                why: "the objective was closed while this tick queued its mission — the mission was withdrawn and its run handed back",
              });
            } else {
              blocked.push({
                objective_id: objectiveId,
                missing: "withdrawing a mission queued for an objective that closed during this tick",
                why: withdrawErr
                  ? `mission ${mission.id} could not be closed`
                  : `mission ${mission.id} had already left running before it could be withdrawn`,
                do: "open the mission in Mission Control and press \"Stop this mission\" (cancel_mission)",
              });
            }
            continue;
          }

          enqueuedThisTick += 1;
          advanced.push({
            objective_id: objectiveId,
            mission_id: mission.id,
            agent_id: agent ? String(agent.id) : null,
            agent_match: picked.match,
            ...(planStep
              ? { plan_step: `${planStep.step_index + 1}/${planStep.step_count}` }
              : {}),
          });
        }
      }

      /* EVERY OTHER MISSION NOTHING IS PROGRESSING.
       *
       * The loop above can only see missions that carry an objective_id AND
       * whose objective is still open AND whose kind is machine_queue. That is
       * a minority of the rows a worker can hold a lease on. See
       * STALL_SWEEP_CAP: a standing instruction, a hand `enqueue`, a repository
       * scan and every fleet stream all write objective_id null, and a mission
       * whose objective has since closed drops out of the loop too. None of
       * them was ever observed. The founder's Mac not coming back is the
       * ordinary case, not the exotic one.
       *
       * Nothing new is DECIDED here. The same `observeObjectiveAdvance` the
       * loop calls is handed this one mission, so the silence threshold, the
       * per-mission pattern, the words of the question and the rule that only
       * their answer stops it all come from the one module that owns them — a
       * second copy of that reasoning is the failure this repository has
       * already paid for twice.
       *
       * It runs AFTER the loop on purpose: a mission the loop just escalated or
       * just reaped is already answered for, and reading both tables now sees
       * that rather than racing it inside one tick.
       *
       * §38: a read that fails is not an empty queue. Every refusal here lands
       * in `stalled` with the reason, and none of them is reported as "nothing
       * was stuck". */
      phases.mark("objectives");
      const stalled: Array<{
        mission_id: string;
        objective_id: string | null;
        action: "escalate" | "reap" | "unmeasured";
        approval_id?: string | null;
        why: string;
      }> = [];
      const { data: openMissions, error: openMissionsErr } = await sr
        .from("missions")
        .select("id, status, objective_id, kind, summary, leased_at, created_at")
        .eq("workspace_id", workspaceId)
        .in("status", [...OPEN_MISSION_STATUSES])
        /* THE LEASED KINDS, AND THE LOCAL RUN, WHOSE KIND IS NULL — see
         * SWEPT_MISSION_KINDS_FILTER. */
        .or(SWEPT_MISSION_KINDS_FILTER)
        .order("created_at", { ascending: true })
        .limit(STALL_SWEEP_READ + 1);
      if (openMissionsErr) {
        blocked.push({
          missing: "the open-mission sweep",
          why: `could not read still-open missions: ${openMissionsErr.message}`,
          do: "retry advance — a mission that went silent is not being watched until this read works",
        });
      }
      const sweepRead = openMissions || [];
      const sweepCandidates = sweepRead.slice(0, STALL_SWEEP_READ);
      /* Questions raised and stops attempted this tick — the bound
       * STALL_SWEEP_CAP always meant — and how many candidates were looked at. */
      let sweepActions = 0;
      let sweepExamined = 0;
      for (let page = 0; page < sweepCandidates.length && sweepActions < STALL_SWEEP_CAP; page += STALL_SWEEP_CAP) {
        const sweepRows = sweepCandidates.slice(page, page + STALL_SWEEP_CAP);
        if (sweepRows.length) {
          /* The approvals that decide, asked for BY PATTERN — the same lesson as
           * OBJECTIVE_APPROVAL_WINDOW: a page of the workspace's approvals is not
           * an answer about this mission. `stalledPattern` is the module's own,
           * so this cannot ask about a key the observer does not use. */
          const sweepPatterns = sweepRows.map((m) => stalledPattern(m?.id != null ? String(m.id) : null));
          const sweepWindow = sweepPatterns.length * 4;
          const { data: sweepApprovals, error: sweepApprovalsErr } = await sr
            .from("approvals")
            .select("id, pattern, objective_id, answer, answered, answered_at, created_at")
            .eq("workspace_id", workspaceId)
            .in("pattern", sweepPatterns)
            .order("created_at", { ascending: false })
            .limit(sweepWindow);
          if (sweepApprovalsErr || (sweepApprovals || []).length >= sweepWindow) {
            /* Unreadable, or a full window that may be hiding the row that
             * decides. Either way this sweep asks nothing and stops nothing —
             * the next tick asks again. Reported, never silent. */
            stalled.push({
              mission_id: "",
              objective_id: null,
              action: "unmeasured",
              why: sweepApprovalsErr
                ? `could not read the stall approvals: ${sweepApprovalsErr.message}`
                : `the stall approvals read filled its window of ${sweepWindow} rows, so an open `
                  + "card or an answer may be outside it — refusing to ask or stop on a partial view",
            });
            break;
          } else {
            const sweepOpen = (sweepApprovals || []).filter((a) => a.answered === false);
            const sweepAnswered = (sweepApprovals || []).filter((a) => a.answered === true);
            for (const m of sweepRows) {
              if (sweepActions >= STALL_SWEEP_CAP) break;
              sweepExamined += 1;
              const missionId = m?.id != null ? String(m.id) : "";
              if (!missionId) continue;
              const missionObjective = m.objective_id != null ? String(m.objective_id) : null;
              /* A LOCAL RUN'S PULSE IS ITS NEWEST STEP. `report` writes a
               * `mission_steps` row on every step it is sent and never moves
               * this row's `leased_at`, so the observer is handed
               * `last_step_at` and judges that (isLocalRunMission).
               *
               * Read only for a run older than MISSION_STALLED_MS: a younger
               * one cannot be stalled whatever its steps say (its fallback
               * pulse is `created_at`), so the read would decide nothing.
               * Newest by `seq` — `mission_steps_mission_idx (mission_id, seq)`
               * answers it, and `report` numbers each step max + 1, the same
               * "last step" it reads itself.
               *
               * A FAILED READ DECIDES NOTHING. Guessing "no steps" would ask
               * them about a run that may be working; guessing "alive" would
               * hide one that is not. It lands in `stalled` as unmeasured and
               * the next tick reads again. */
              let observed: typeof m & { last_step_at?: unknown } = m;
              if (isLocalRunMission(m)) {
                const bornMs = new Date(String(m.created_at ?? "")).getTime();
                if (Number.isFinite(bornMs) && nowMs - bornMs > MISSION_STALLED_MS) {
                  const { data: lastStep, error: lastStepErr } = await sr
                    .from("mission_steps")
                    .select("created_at")
                    .eq("mission_id", missionId)
                    .eq("workspace_id", workspaceId)
                    .order("seq", { ascending: false })
                    .limit(1)
                    .maybeSingle();
                  if (lastStepErr) {
                    stalled.push({
                      mission_id: missionId,
                      objective_id: missionObjective,
                      action: "unmeasured",
                      why: "could not read the last step of a run started on their machine, which is the only "
                        + `sign it is still working: ${lastStepErr.message} — nothing was asked or stopped`,
                    });
                    continue;
                  }
                  observed = { ...m, last_step_at: lastStep?.created_at ?? null };
                }
              }
              /* One mission, handed to the observer that owns the rule. Passing a
               * single open row means the only branch it can reach is the
               * in-flight one — which is exactly the question being asked. */
              const d = observeObjectiveAdvance([observed], {
                openEscalations: sweepOpen,
                answeredEscalations: sweepAnswered,
                nowMs,
              });
              if (d.action === "reap") {
                sweepActions += 1;
                const { data: reaped, error: reapErr } = await sr
                  .from("missions")
                  .update({ status: "failed", summary: d.summary, updated_at: now })
                  .eq("id", d.mission_id)
                  .eq("workspace_id", workspaceId)
                  .in("status", [...OPEN_MISSION_STATUSES])
                  .select("id, agent_id, kind")
                  .maybeSingle();
                /* ABANDONED, exactly as the loop's reap writes it: nobody
                 * finished this mission and no verifier will ever grade it.
                 * Without it every mission stopped here — a fleet, a scan, a
                 * schedule, a hand enqueue — was terminal with no row in the
                 * outcome ledger (audit F56). Idempotent, never throws. */
                if (reaped?.id) {
                  await writeMissionOutcome(sr, {
                    workspaceId,
                    missionId: String(reaped.id),
                    verdict: "ABANDONED",
                    employeeId: reaped.agent_id,
                    workflowKind: reaped.kind,
                  });
                }
                stalled.push({
                  mission_id: missionId,
                  objective_id: missionObjective,
                  action: reapErr ? "unmeasured" : "reap",
                  why: reapErr
                    ? `could not stop the stalled mission: ${reapErr.message}`
                    : reaped
                    ? d.why
                    : "the stalled mission finished on its own before the stop landed — nothing was overwritten",
                });
                continue;
              }
              if (d.action !== "escalate") continue;
              sweepActions += 1;
              const { data: approval, error: escErr } = await sr.from("approvals").insert({
                workspace_id: workspaceId,
                mission_id: d.mission_id,
                /* Null when the mission has no objective, which is the whole
                 * reason this sweep exists. Never invented. */
                objective_id: missionObjective,
                question: d.question,
                options: ["approve", "deny"],
                risk: d.risk,
                kind: d.kind,
                pattern: d.pattern,
                raised_by: "super-agent",
                answered: false,
                owner_email: workspace.owner_email || email,
                workspace_member_emails: members,
                acl_epoch: Number(workspace.acl_epoch) || 0,
              }).select("id").maybeSingle();
              stalled.push({
                mission_id: missionId,
                objective_id: missionObjective,
                action: escErr || !approval ? "unmeasured" : "escalate",
                approval_id: approval?.id ?? null,
                why: escErr || !approval
                  ? `the question could not be raised: ${escErr?.message || "approval create failed"}`
                  : d.reason,
              });
            }
          }
        }
      }
      const sweepUnexamined = sweepCandidates.length - sweepExamined;
      if (!openMissionsErr && (sweepUnexamined > 0 || sweepRead.length > STALL_SWEEP_READ)) {
        stalled.push({
          mission_id: "",
          objective_id: null,
          action: "unmeasured",
          why: `${sweepUnexamined}${sweepRead.length > STALL_SWEEP_READ ? " or more" : ""} open missions were not examined `
            + "this tick — the sweep asks or stops at most "
            + `${STALL_SWEEP_CAP} and reads at most ${STALL_SWEEP_READ}; the next tick reads again from the oldest`,
        });
      }

      /* A block that only the founder can clear has to REACH them.
       *
       * Everything above already refuses honestly and says what would fix it —
       * into `blocked`, which is returned in this response. Since 2026-08-21
       * the caller is pg_cron, which reads nothing: the answer lands in
       * `net._http_response` and is never looked at. An objective nobody can be
       * staffed to was refused every five minutes, in silence, forever.
       *
       * `judgmentsFromBlocked` keeps the list short on purpose — only blocks no
       * later tick can clear AND that are theirs to clear (see its docstring for
       * what is deliberately excluded, and why a missing migration is not them
       * question). Deduped on a per-objective pattern exactly like the Social
       * reconnect path above, so a clock that fails every five minutes asks
       * once instead of filling the queue it exists to keep short.
       *
       * Best-effort by construction: this is downstream of work already
       * refused, so a failure to raise the flag must not also break the tick.
       * The count is reported rather than assumed. */
      phases.mark("stall_sweep");
      const blockedJudgments = judgmentsFromBlocked(blocked);
      let founderFlagged = 0;
      /* Why a flag did not reach them, when one did not.
       *
       * `if (!raiseErr) founderFlagged += 1` was the whole error handling: a
       * refused insert — a missing column, an RLS rule, a constraint — left
       * the counter one lower and said nothing else, and the response reported
       * only the count, never how many were WANTED. So the one number that
       * could have exposed a notification channel that has stopped working had
       * nothing to be compared against, and the failure looked exactly like a
       * tick with fewer blocks. The silence this whole block exists to fix
       * reappeared one layer up, in the code that fixes it.
       *
       * These land in `blocked`, which is where every other refusal in this
       * tick already lands, and which is read below. Still best-effort: this
       * is downstream of work already refused and must not break the tick. */
      const flagFailures: Array<{ objective_id: string; why: string }> = [];
      for (const j of blockedJudgments) {
        try {
          const pattern = blockedApprovalPattern(j);
          // See _shared/open-approval.ts — an existence check is not maybeSingle(),
          // and an unreadable answer is UNKNOWN, so this tick asks nothing.
          // An answer the user gave in the last day is still their answer: none of
          // these options but the stop is carried out by the plane, so an
          // answered card must not be re-raised on the very next tick.
          const answeredSince = new Date(nowMs - BLOCKED_REASK_AFTER_MS).toISOString();
          const alreadyOpen = await hasOpenApproval(sr, workspaceId, { pattern, answeredSince });
          if (!alreadyOpen.measured) {
            flagFailures.push({
              objective_id: j.objective_id,
              why: `could not read open approvals: ${alreadyOpen.why || "unknown"}`,
            });
            continue;
          }
          if (alreadyOpen.open) continue;
          const { error: raiseErr } = await sr.from("approvals").insert({
            workspace_id: workspaceId,
            objective_id: j.objective_id,
            question: j.question,
            kind: j.kind,
            risk: j.risk,
            options: j.options,
            pattern,
            raised_by: "super-agent",
            answered: false,
            owner_email: workspace.owner_email || email,
            workspace_member_emails: members,
            acl_epoch: Number(workspace.acl_epoch) || 0,
          });
          if (raiseErr) {
            flagFailures.push({ objective_id: j.objective_id, why: raiseErr.message });
          } else {
            founderFlagged += 1;
          }
        } catch (e) {
          /* The block itself is already reported; this records that the
           * ATTEMPT to tell their also failed, which is strictly worse news. */
          flagFailures.push({
            objective_id: j.objective_id,
            why: (e as Error)?.message || "approval insert threw",
          });
        }
      }
      for (const f of flagFailures) {
        blocked.push({
          objective_id: f.objective_id,
          missing: "a decision the founder can see",
          why: `this objective is blocked and raising the question failed: ${f.why}`,
          do: "check the approvals table — the block is real and nothing has told them about it",
        });
      }

      // Persist the order. Missing table is reported, not swallowed, and
      // does not create a mission or close an objective.
      phases.mark("flags");
      const deliberation = brainDeliberationRow(workspaceId, brain);
      const { data: brainRow, error: brainPersistErr } = await sr
        .from("deliberations")
        .insert({
          ...deliberation,
          workspace_id: workspaceId,
        })
        .select("id")
        .maybeSingle();
      phases.mark("brain_persist");

      /* ═══════════════════════════════════════════════════════════════════
       * THE TWIN: FOLD, THEN ADMIT WHAT THE USER APPROVED, THEN ASK ABOUT WHAT
       * CHANGED.
       * ═══════════════════════════════════════════════════════════════════
       *
       * Three steps, in an order chosen rather than inherited:
       *
       *   1. ADMIT runs FIRST and does not depend on the fold. An approval the user
       *      answered ten minutes ago must become an objective on this tick
       *      even if the fold read fails — the founder's decision is not
       *      contingent on our bookkeeping succeeding. It reads the approvals
       *      table directly for exactly that reason.
       *   2. FOLD produces the state and, against the previous snapshot, the
       *      deltas. Written only when the digest changed, so `seq` counts
       *      changes to the company rather than ticks of the cron.
       *   3. PROPOSE turns a delta into ONE QUESTION and nothing else. No
       *      objective, no mission — see the department_subscriptions
       *      migration header for why parking a proposal as a `blocked`
       *      objective would have put it inside advance's own reading set.
       *
       * EVERY STEP IS BEST-EFFORT AND NAMED. A failure anywhere here leaves
       * `twin.error` on the response and changes nothing else about the tick:
       * missions still get enqueued, objectives still close, escalations still
       * reach them. The Twin is an addition to advance, and an addition that
       * can take the tick down with it is not an addition.
       */
      const twinReport: Record<string, unknown> = { fold_version: TWIN_FOLD_VERSION };
      /* THE TWIN'S FAULTS GO TO THE LOG; THE REPORT SAYS WHAT HAPPENED IN OUR
       * OWN WORDS (register W7). `twinReport` is returned to every caller of
       * advance — browser, member, service token, CLI token — and it carried
       * the database's sentence at every fault site below, in shapes the
       * source-regex leak guard never matched. Each site now logs the fault
       * and writes a fixed sentence; `twin-fault-marker-probe` executes every
       * one of them with a marker and fails if the marker reaches the body. */
      const twinFault = (step: string, err: unknown, sentence: string): string => {
        logInternalError(`advance.twin.${step}`, err);
        return sentence;
      };

      /* ── 1. ADMIT ─────────────────────────────────────────────────────── */
      const admitted: Array<{
        approval_id: string;
        objective_id: string;
        department_id: string;
        subject_id: string;
      }> = [];
      const admitRefused: Array<{ approval_id: string; reason: string; why: string }> = [];
      try {
        const { data: answeredProposals, error: apErr } = await sr
          .from("approvals")
          .select("id, pattern, answered, answered_by, answer, objective_id, proposal")
          .eq("workspace_id", workspaceId)
          .eq("answered", true)
          .is("objective_id", null)
          /* `raised_by`, an EXACT match on the column that exists to answer
           * exactly this question — not a LIKE over `pattern`.
           *
           * The first version asked `.like("pattern", "twin-subscription:%")`
           * and it was wrong twice. It is a prefix scan where an equality
           * exists; and `like` is not part of every client that speaks to this
           * plane — measured 2026-09-06, the local-plane rig's translated
           * client implements eq/neq/gte/is/in/order/limit and nothing else, so
           * the call threw, the whole admit block fell into its catch, and NO
           * APPROVED FOLLOW-UP WAS EVER ADMITTED while `advance` answered 200.
           * A founder would have clicked approve and watched nothing happen.
           *
           * `admissionFor` still re-checks the pattern, so this narrows the
           * read without becoming the only thing that decides. */
          .eq("raised_by", SUBSCRIPTION_RAISED_BY)
          /* ONLY ROWS THAT CAN BE ADMITTED MAY TAKE A SLOT IN THIS WINDOW.
           *
           * A card the user answered "deny", or one a machine credential answered
           * (`answered_by` null — answer/index.ts), is refused by
           * `admissionFor` and nothing ever links it to an objective. Read
           * here, it stayed in the oldest-first window on every tick for
           * ever, and once TWIN_ADMIT_CAP of them existed every card the user
           * approved afterwards was never read: no objective, no mission,
           * `advance` 200 with `admitted: []` (audit F24, 2026-09-29,
           * `workspace-handler-advance-admits-past-declined-follow-ups`).
           *
           * `answer` is stored exactly as one of the card's `options`
           * (`validateApprovalAnswer` is an exact match, and PROPOSE writes
           * `["approve", "deny"]`), so an exact `in` over APPROVING_ANSWERS
           * loses nothing `isApprovingAnswer` would admit. `admissionFor`
           * still re-checks both; this narrows the read, it does not decide. */
          .eq("answered_by", "human")
          .in("answer", [...APPROVING_ANSWERS])
          .order("answered_at", { ascending: true })
          .limit(TWIN_ADMIT_CAP);
        if (apErr) {
          /* UNKNOWN, not "none". The next tick asks again; nothing is created
           * on a read we could not perform. */
          twinReport.admit_error = twinFault("admit", apErr,
            "the answered proposals could not be read — none was admitted; the next tick reads them again");
        } else {
          for (const row of answeredProposals || []) {
            const verdict = admissionFor(row);
            if (!verdict.ok) {
              admitRefused.push(verdict.refusal);
              continue;
            }
            const proposal = (row.proposal && typeof row.proposal === "object")
              ? row.proposal as Record<string, unknown>
              : null;
            if (!proposal) {
              admitRefused.push({
                approval_id: verdict.admission.approval_id,
                reason: "no_proposal",
                why: "the approval carries no prepared action — nothing to create",
              });
              continue;
            }
            const dept = String(proposal.department_id || verdict.admission.department_id || "").trim();
            /* RE-CHECKED AT ADMIT, not trusted from the row. `proposal` is our
             * own jsonb, but "our own row" is exactly what hand-written SQL
             * also looks like, and the cost of re-asking is one comparison. */
            if (!isGradedDepartment(dept)) {
              admitRefused.push({
                approval_id: verdict.admission.approval_id,
                reason: "department_has_no_grader",
                why: `${dept || "unset"} has no mechanical grader`,
              });
              continue;
            }
            const goal = sliceChars(String(proposal.goal || "").trim(), 4000);
            const title = sliceChars(String(proposal.title || "").trim(), 120) || sliceChars(goal, 120);
            if (!goal) {
              admitRefused.push({
                approval_id: verdict.admission.approval_id,
                reason: "no_goal",
                why: "the prepared action has no goal — a step with no goal is not a step",
              });
              continue;
            }
            /* The done_when NAME is re-resolved against the fifteen-verifier
             * vocabulary by the same gate `create_objective` and
             * `schedule_create` use. A stored name that is not in the
             * vocabulary is refused here rather than executed later. */
            const storedDw = String(proposal.done_when || "").trim();
            let doneWhenName: string | null = null;
            if (storedDw) {
              const gate = doneWhenGate(storedDw);
              if ("error" in gate && gate.error) {
                admitRefused.push({
                  approval_id: verdict.admission.approval_id,
                  reason: "done_when_not_a_verifier",
                  why: `${sliceChars(storedDw, 80)} is not one of ${DONE_WHEN_VERIFIER_NAMES.join(", ")}`,
                });
                continue;
              }
              doneWhenName = storedDw;
            }

            /* ONE OBJECTIVE, WITH A ONE-STEP PLAN — and that plan is the whole
             * reason no new enqueue path exists. `observeObjectivePlanAdvance`
             * already turns a stored plan step into a mission carrying that
             * step's goal, title and done_when; putting the subscription's
             * contract there means the follow-up is enqueued by the machinery
             * that enqueues everything else, graded by the grader that grades
             * everything else, and closed by the verdict path that closes
             * everything else. A second enqueue would have been a second queue
             * wearing a different name. */
            const { data: createdObjective, error: objErr } = await sr
              .from("objectives")
              .insert({
                workspace_id: workspaceId,
                statement: title,
                department_id: dept,
                status: "open",
                plan: [{ goal, title, done_when: doneWhenName }],
              })
              .select("id")
              .maybeSingle();
            if (objErr || !createdObjective?.id) {
              admitRefused.push({
                approval_id: verdict.admission.approval_id,
                reason: "objective_create_failed",
                why: objErr
                  ? twinFault("admit.objective", objErr, "the objective could not be created")
                  : "insert returned no row",
              });
              continue;
            }

            /* THE LINK IS WHAT MAKES THIS IDEMPOTENT, and it is written after
             * the objective exists. If this update fails, the next tick reads
             * the same approval with objective_id still null and creates a
             * SECOND objective — so the failure is recorded loudly rather than
             * swallowed, and it is the one residual this path has. It is the
             * safe direction: a duplicate objective is visible in their list and
             * cancellable, where a lost link would silently drop work the user
             * approved.
             *
             * THE LINK IS ALSO THE CLAIM: `.is("objective_id", null)` makes it
             * a compare-and-set. `advance` has more than one driver (pg_cron
             * and each linked Mac's tick), and two ticks in flight both read
             * this card with objective_id null and both created an objective;
             * an unconditional link let the second overwrite the first, and
             * the orphan was enqueued beside it on the next tick — one
             * approval, two missions, two run reservations (audit F26,
             * `an-approved-follow-up-is-admitted-once`). The tick whose link
             * matches no row lost the race and admits nothing. The objective
             * it just made is CLOSED, not deleted — no handler but
             * delete_workspace deletes (g0-leftovers) — as `cancelled`, a
             * status the objectives CHECK admits and every surface already
             * treats as terminal, so it is never enqueued and never reads as
             * live work. Its outcome says why, and names the approval. */
            const { data: linked, error: linkErr } = await sr
              .from("approvals")
              .update({ objective_id: createdObjective.id, updated_at: now })
              .eq("id", verdict.admission.approval_id)
              .eq("workspace_id", workspaceId)
              .is("objective_id", null)
              .select("id");
            if (!linkErr && (linked || []).length === 0) {
              const { data: closedDup, error: closeDupErr } = await sr
                .from("objectives")
                .update({
                  status: "cancelled",
                  outcome_summary: "Not started: another tick admitted the same approval first. "
                    + "This duplicate was closed before any work was queued for it.",
                  outcome_evidence: {
                    approval_id: verdict.admission.approval_id,
                    reason: "admitted_by_another_tick",
                    closed_by: "advance-admit",
                    closed_at: now,
                  },
                  updated_at: now,
                })
                .eq("id", createdObjective.id)
                .eq("workspace_id", workspaceId)
                .eq("status", "open")
                .select("id")
                .maybeSingle();
              if (closeDupErr) logInternalError(action, closeDupErr);
              admitRefused.push({
                approval_id: verdict.admission.approval_id,
                reason: "admitted_by_another_tick",
                why: closeDupErr || !closedDup
                  ? `another tick linked this approval first; objective ${createdObjective.id} is a duplicate `
                    + "and could not be closed — it may show as open until cancelled"
                  : `another tick linked this approval first — duplicate objective ${createdObjective.id} `
                    + "was closed as cancelled before any work was queued",
              });
              continue;
            }
            if (linkErr) {
              admitRefused.push({
                approval_id: verdict.admission.approval_id,
                reason: "link_write_failed",
                why: twinFault("admit.link", linkErr,
                  `objective ${createdObjective.id} was created but the approval could not be linked to it — `
                    + "the next tick may create a duplicate"),
              });
            }
            admitted.push({
              approval_id: verdict.admission.approval_id,
              objective_id: String(createdObjective.id),
              department_id: dept,
              subject_id: verdict.admission.subject_id,
            });
          }
        }
      } catch (e) {
        twinReport.admit_error = twinFault("admit", e,
          "admitting the answered proposals failed — the next tick reads them again");
      }

      /* ── 1b. SAY WHY THE REST WERE NOT ADMITTED ─────────────────────────
       *
       * The ADMIT read above takes only rows that can be admitted, so a card
       * the user declined or a machine answered never reaches `admissionFor` there
       * — and the first repair of F24 stopped there, which made every
       * `not_approving` and `not_human` refusal SILENT: a machine's "approve"
       * admitted nothing and `admit_refused` said nothing about why
       * (`scripts/twin-chain-check.sh`, "and the refusal names why, rather than
       * failing silently").
       *
       * This is a SEPARATE read, and that is the point: it reports, it never
       * admits, so however many refused rows exist they cannot take a slot from
       * a card the user approved. Newest answer first, so the refusal of the card
       * answered just now is the one that is named. Only `admissionFor`'s own
       * refusals are reported here; a row it would admit is the ADMIT read's
       * business (and an admitted one is already linked, so is not read). */
      try {
        const { data: unadmitted, error: urErr } = await sr
          .from("approvals")
          .select("id, pattern, answered, answered_by, answer, objective_id")
          .eq("workspace_id", workspaceId)
          .eq("answered", true)
          .is("objective_id", null)
          .eq("raised_by", SUBSCRIPTION_RAISED_BY)
          .order("answered_at", { ascending: false })
          .limit(TWIN_ADMIT_CAP);
        if (urErr) {
          twinReport.admit_refused_error = twinFault("admit_refused", urErr,
            "the refused proposals could not be read, so why they were not admitted is not named this tick");
        } else {
          const named = new Set(admitRefused.map((r) => r.approval_id));
          for (const row of unadmitted || []) {
            const verdict = admissionFor(row);
            if (verdict.ok || named.has(verdict.refusal.approval_id)) continue;
            admitRefused.push(verdict.refusal);
          }
        }
      } catch (e) {
        twinReport.admit_refused_error = twinFault("admit_refused", e,
          "naming the refused proposals failed, so why they were not admitted is not named this tick");
      }

      /* ── 2. FOLD ──────────────────────────────────────────────────────── */
      let twinDeltas: TwinDelta[] = [];
      /* True when this tick lost the snapshot-write race to another tick —
       * the winner proposes; this tick must not replay beside it. */
      let twinSnapshotRaceLost = false;
      let twinSeq: number | null = null;
      let twinDigestHex: string | null = null;
      try {
        /* `attestation` (audit v2 F4) lets the Twin say which PASS is
         * worker-attested. A plane without the column is read again without
         * it — those rows fold with `attestation: null`, never independent —
         * rather than abandoning the fold on every tick. */
        const readTwinVerdicts = async () => {
          const withAttestation = await sr.from("verdicts")
            .select("id, mission_id, verdict, attempt, evidence, head_authenticated, attestation, created_at")
            .eq("workspace_id", workspaceId)
            .order("created_at", { ascending: false })
            .limit(TWIN_FOLD_CAPS.verdicts);
          if (!withAttestation.error || !isMissingAttestationColumn(withAttestation.error)) return withAttestation;
          return await sr.from("verdicts")
            .select("id, mission_id, verdict, attempt, evidence, head_authenticated, created_at")
            .eq("workspace_id", workspaceId)
            .order("created_at", { ascending: false })
            .limit(TWIN_FOLD_CAPS.verdicts);
        };
        const [
          twinMissions,
          twinVerdicts,
          twinObjectives,
          twinApprovals,
          twinRepos,
          twinMaps,
        ] = await Promise.all([
          sr.from("missions")
            /* NO `department_id` — `public.missions` has no such column
             * (measured 2026-09-06). `objective_id` and `agent_id` are what
             * `resolveDepartment` in the fold reads instead, and selecting a
             * column that does not exist would fail this read and, by the
             * fail-closed rule below, abandon the fold on every single tick. */
            .select("id, status, kind, objective_id, repo, agent_id, updated_at")
            .eq("workspace_id", workspaceId)
            .order("created_at", { ascending: false })
            .limit(TWIN_FOLD_CAPS.missions),
          readTwinVerdicts(),
          /* ALL objectives, not the open ones the loop above read: a delta
           * `objective_closed` is by definition about a terminal row, and
           * folding only the open set would make closing one invisible. */
          sr.from("objectives")
            .select("id, status, department_id, updated_at")
            .eq("workspace_id", workspaceId)
            .order("created_at", { ascending: false })
            .limit(TWIN_FOLD_CAPS.objectives),
          sr.from("approvals")
            .select("id, answered, pattern, kind, created_at")
            .eq("workspace_id", workspaceId)
            .order("created_at", { ascending: false })
            .limit(TWIN_FOLD_CAPS.approvals),
          /* ACTIVE ONLY, NEWEST FIRST — the same set `loadActiveRepositories`
           * and `list_repos` answer with. Read with no status filter, a repo
           * the user retired stayed in `product.repositories`, which is what
           * TwinView lists and what every worker brief's context pack
           * carries; and read with no order, retired rows past the cap could
           * crowd a live one out of the window (audit F154,
           * `a-retired-repository-leaves-the-twin`). */
          sr.from("repositories")
            .select("id, full_name, default_branch, language, has_tests")
            .eq("workspace_id", workspaceId)
            .eq("status", "active")
            .order("created_at", { ascending: false })
            .limit(TWIN_FOLD_CAPS.repositories),
          sr.from("company_maps")
            .select("id, repository_id, created_at")
            .eq("workspace_id", workspaceId)
            .order("created_at", { ascending: false })
            .limit(TWIN_FOLD_CAPS.company_maps),
        ]);

        /* A FAILED READ IS NOT AN EMPTY TABLE, and the difference decides
         * whether a subscription fires. Folding `[]` for a verdicts read that
         * errored would produce a state with no verified work; the next
         * successful fold would then see every verdict as NEW and fire
         * `product_changed` for all of them at once. So any read error
         * abandons the fold for this tick — no snapshot, no deltas, no
         * questions — and says so. */
        const foldErrors = [
          ["missions", twinMissions.error],
          ["verdicts", twinVerdicts.error],
          ["objectives", twinObjectives.error],
          ["approvals", twinApprovals.error],
          ["repositories", twinRepos.error],
          ["company_maps", twinMaps.error],
        ].filter(([, e]) => e).map(([name, e]) => {
          logInternalError(`advance.twin.fold.${name}`, e);
          return String(name);
        });

        if (foldErrors.length) {
          twinReport.error = sliceChars(`fold skipped — a read failed and an unread table is UNKNOWN, not empty: ${foldErrors.join(", ")}`, 400);
        } else {
          /* Model-lane usage, aggregated. The relation may not exist on this
           * plane (its migration is the founder's push), and that is reported
           * as NOT_MEASURED — `null`, never 0. A 0 here would tell them the
           * company made no model calls when in fact nothing counted them. */
          let inference: {
            calls: number | null;
            input_tokens: number | null;
            output_tokens: number | null;
            unmeasured_calls: number | null;
            truncated: boolean;
          } = {
            calls: null,
            input_tokens: null,
            output_tokens: null,
            unmeasured_calls: null,
            truncated: false,
          };
          const { data: laneRows, error: laneErr } = await sr
            .from("model_lane_calls")
            .select("input_tokens, output_tokens")
            .eq("workspace_id", workspaceId)
            .order("created_at", { ascending: false })
            .limit(TWIN_INFERENCE_CAP);
          if (!laneErr && Array.isArray(laneRows)) {
            let inTok: number | null = null;
            let outTok: number | null = null;
            let unmeasured = 0;
            /* ABSENT IS CHECKED BEFORE THE COERCION — `Number(null)` is 0, not
             * NaN, so a timed-out or 5xx row (tokens null, NOT_MEASURED —
             * model-lane.ts) used to add a finite 0 and three such calls
             * folded to "0 in · 0 out": calls that cost tokens, shown free
             * (audit F230). The same guard as the fold's `countOrNull`, which
             * sits one step too late to see a sum. */
            const tokenOrNull = (v: unknown): number | null => {
              if (v === null || v === undefined || v === "") return null;
              const n = Number(v);
              return Number.isFinite(n) ? n : null;
            };
            for (const r of laneRows) {
              const i = tokenOrNull(r?.input_tokens);
              const o = tokenOrNull(r?.output_tokens);
              if (i === null && o === null) unmeasured++;
              if (i !== null) inTok = (inTok || 0) + i;
              if (o !== null) outTok = (outTok || 0) + o;
            }
            /* `calls` is the row count — a measurement. The token sums stay
             * null unless at least one row carried one, because a sum over
             * rows that all reported null is not 0 tokens, it is unmeasured.
             * `unmeasured_calls` is how many rows carried no count, so a sum
             * over a mixed window reads as the lower bound it is. */
            inference = {
              calls: laneRows.length,
              input_tokens: inTok,
              output_tokens: outTok,
              unmeasured_calls: unmeasured,
              /* A full window is a lower bound, never a total (§38). */
              truncated: laneRows.length >= TWIN_INFERENCE_CAP,
            };
          } else if (laneErr) {
            twinReport.inference_status = "model_lane_calls_unreadable";
          }

          const foldInput = {
            missions: twinMissions.data || [],
            verdicts: twinVerdicts.data || [],
            objectives: twinObjectives.data || [],
            approvals: twinApprovals.data || [],
            agents: agents || [],
            repositories: twinRepos.data || [],
            company_maps: twinMaps.data || [],
            inference,
          };
          const state = foldCompany(foldInput);
          const digest = await twinDigest(state);
          const cursor = twinCursor(foldInput);

          const { data: prevSnap, error: prevErr } = await sr
            .from("twin_snapshots")
            .select("seq, digest, state")
            .eq("workspace_id", workspaceId)
            .order("seq", { ascending: false })
            .limit(1)
            .maybeSingle();

          if (prevErr && isMissingTwinSnapshots(prevErr)) {
            twinReport.error = "twin_snapshots relation missing — the migration has not been pushed";
            twinReport.digest = digest;
          } else if (prevErr) {
            twinReport.error = twinFault("fold.snapshot_read", prevErr,
              "the last snapshot could not be read — nothing was stored or proposed this tick");
          } else if (prevSnap && String(prevSnap.digest) === digest) {
            /* Nothing changed. No row, no deltas, no questions. */
            twinSeq = Number(prevSnap.seq);
            twinDigestHex = digest;
            twinReport.unchanged = true;
          } else {
            const prevState = (prevSnap?.state && typeof prevSnap.state === "object")
              ? prevSnap.state as TwinSnapshotState
              : null;
            twinDeltas = diffTwin(prevState, state);
            const seq = Number(prevSnap?.seq || 0) + 1;
            const { data: snapRow, error: snapErr } = await sr
              .from("twin_snapshots")
              .insert({
                workspace_id: workspaceId,
                seq,
                digest,
                prev_digest: prevSnap?.digest || null,
                fold_version: TWIN_FOLD_VERSION,
                cursor,
                state,
                deltas: twinDeltas,
                /* The tick's own clock, written rather than defaulted: PROPOSE's
                 * replay compares it with a subscription's created_at, so a
                 * subscription is never asked about a delta folded before it
                 * existed. */
                computed_at: now,
              })
              .select("seq, digest")
              .maybeSingle();
            if (snapErr) {
              /* Two ticks racing for the same seq: one wins, one gets 23505.
               * The loser re-folds next tick and loses nothing, because the
               * fold is pure — but it must NOT go on to propose from deltas
               * computed against a snapshot that was never stored, or the same
               * question would be raised twice from two different rows. */
              twinDeltas = [];
              twinSnapshotRaceLost = true;
              twinReport.error = twinFault("fold.snapshot_write", snapErr,
                "the snapshot could not be written (another tick may have stored it first) — nothing is proposed from it");
            } else {
              twinSeq = Number(snapRow?.seq ?? seq);
              twinDigestHex = String(snapRow?.digest ?? digest);
              twinReport.written = true;
            }
          }
          twinReport.deltas = twinDeltas.length;
          twinReport.delta_kinds = Array.from(new Set(twinDeltas.map((d) => d.kind))).sort();
        }
      } catch (e) {
        twinReport.error = twinFault("fold", e, "the fold failed — nothing was stored or proposed this tick");
      }

      /* ── 3. PROPOSE ───────────────────────────────────────────────────── */
      const proposed: Array<{
        approval_id: string;
        department_id: string;
        on_delta: string;
        subject_id: string;
      }> = [];
      const proposeSkipped: Array<{ reason: string; why: string; subscription_id?: string }> = [];
      /* REPLAY. A delta lives only in the snapshot whose diff produced it, and
       * that snapshot is written before its cards are raised — so a proposal
       * the cap cut, or one a failed read or insert skipped, had no second
       * chance: the next tick's diff was empty (audit F25,
       * `a-follow-up-cut-by-the-cap-is-asked-later`). The stored deltas of the
       * last TWIN_PROPOSE_REPLAY_SNAPSHOTS snapshots are re-read here, and the
       * ones with no card yet join this tick's queue behind its own deltas. A
       * tick that lost the snapshot race replays nothing: the winner asks. */
      const replay: Array<{ delta: TwinDelta; at: number }> = [];
      if (!twinSnapshotRaceLost) {
        try {
          const { data: recentSnaps, error: recentErr } = await sr
            .from("twin_snapshots")
            .select("seq, deltas, computed_at")
            .eq("workspace_id", workspaceId)
            .order("seq", { ascending: false })
            .limit(TWIN_PROPOSE_REPLAY_SNAPSHOTS);
          if (recentErr) {
            if (!isMissingTwinSnapshots(recentErr)) {
              twinReport.replay_status = twinFault("replay", recentErr,
                "earlier snapshots could not be read, so nothing was replayed this tick");
            }
          } else {
            const seen = new Set(twinDeltas.map((d) => `${d.kind}:${d.subject_id}`));
            for (const snap of recentSnaps || []) {
              const at = Date.parse(String(snap?.computed_at || ""));
              if (!Number.isFinite(at)) continue;
              for (const d of Array.isArray(snap?.deltas) ? snap.deltas : []) {
                if (!isSubscribableDelta(d?.kind)) continue;
                const key = `${d.kind}:${d.subject_id}`;
                if (seen.has(key)) continue;
                seen.add(key);
                replay.push({ delta: d as TwinDelta, at });
              }
            }
          }
        } catch (e) {
          twinReport.replay_status = twinFault("replay", e,
            "reading earlier snapshots failed, so nothing was replayed this tick");
        }
      }
      if (twinDeltas.length || replay.length) {
        try {
          const { data: subs, error: subsErr } = await sr
            .from("department_subscriptions")
            .select("id, on_delta, department_id, status, title_template, goal_template, done_when, created_at")
            .eq("workspace_id", workspaceId)
            .eq("status", "active")
            .limit(TWIN_SUBSCRIPTION_CAP);
          if (subsErr) {
            twinReport.subscriptions_status = isMissingSubscriptions(subsErr)
              ? "department_subscriptions relation missing — the migration has not been pushed"
              : twinFault("subscriptions", subsErr,
                "the subscriptions could not be read, so nothing was proposed this tick");
          } else {
            const matched = matchSubscriptions(twinDeltas, subs || []);
            for (const r of matched.refusals) {
              proposeSkipped.push({ subscription_id: r.subscription_id, reason: r.reason, why: r.why });
            }
            const queue = [...matched.proposals];
            if (replay.length) {
              /* Only deltas folded at or after the subscription existed — a
               * replay must not ask about work that was already history when
               * the user subscribed. Refusals are not re-reported: they were named
               * on the tick the delta was new. */
              const subSince = new Map((subs || []).map((s) => [String(s.id), Date.parse(String(s.created_at || ""))]));
              const atByKey = new Map(replay.map((r) => [`${r.delta.kind}:${r.delta.subject_id}`, r.at]));
              const replayed = matchSubscriptions(replay.map((r) => r.delta), subs || []).proposals.filter((p) => {
                const since = subSince.get(p.subscription_id);
                const at = atByKey.get(`${p.delta.kind}:${p.delta.subject_id}`);
                return since !== undefined && at !== undefined && Number.isFinite(since) && at >= since;
              });
              if (replayed.length) {
                /* One read for every replayed pattern: the subscription cards
                 * raised since the oldest replayed snapshot (less an hour, for
                 * the edge clock against the database's). A card for a delta
                 * is always raised after that delta's snapshot was written. */
                const oldest = Math.min(...replayed.map((p) => atByKey.get(`${p.delta.kind}:${p.delta.subject_id}`) as number));
                const { data: raisedRows, error: raisedErr } = await sr
                  .from("approvals")
                  .select("pattern")
                  .eq("workspace_id", workspaceId)
                  .eq("raised_by", SUBSCRIPTION_RAISED_BY)
                  .gte("created_at", new Date(oldest - 3_600_000).toISOString())
                  .order("created_at", { ascending: false })
                  .limit(TWIN_PROPOSE_REPLAY_CARD_WINDOW);
                if (raisedErr) {
                  twinReport.replay_status = twinFault("replay.asked", raisedErr,
                    "could not tell which earlier proposals were already asked, so none was replayed");
                } else if ((raisedRows || []).length >= TWIN_PROPOSE_REPLAY_CARD_WINDOW) {
                  twinReport.replay_status = `${TWIN_PROPOSE_REPLAY_CARD_WINDOW} or more cards in the replay window — `
                    + "which earlier proposals were asked is UNKNOWN, so none was replayed";
                } else {
                  const asked = new Set((raisedRows || []).map((r: { pattern?: unknown }) => String(r?.pattern ?? "")));
                  for (const p of queue) asked.add(p.pattern);
                  for (const p of replayed) {
                    if (asked.has(p.pattern)) continue;
                    asked.add(p.pattern);
                    queue.push(p);
                  }
                }
              }
            }
            let raised = 0;
            for (const proposal of queue) {
              if (raised >= TWIN_PROPOSE_CAP) {
                proposeSkipped.push({
                  reason: "propose_cap",
                  why: `this tick already raised ${TWIN_PROPOSE_CAP} questions — the rest wait for the next one, `
                    + `which re-reads them from the last ${TWIN_PROPOSE_REPLAY_SNAPSHOTS} snapshots`,
                });
                break;
              }
              /* `hasOpenApproval` and its UNKNOWN semantics: a read that
               * FAILED must not become "nothing open", which is how one bad
               * minute turns into a permanent duplicate card. */
              const already = await hasOpenApproval(sr, workspaceId, { pattern: proposal.pattern });
              if (already.open) {
                proposeSkipped.push({
                  subscription_id: proposal.subscription_id,
                  reason: already.measured ? "already_open" : "open_unknown",
                  why: already.measured
                    ? "the user already has this card"
                    : `could not tell whether this card is already open, so nothing was raised: ${already.why || ""}`,
                });
                continue;
              }
              /* AND an ANSWERED one is a refusal to repeat the question. A
               * founder who declined this exact follow-up must not be asked
               * again every time the tick runs — `hasOpenApproval` only sees
               * unanswered rows, so the answered case needs its own read. */
              const { data: answeredSame, error: answeredErr } = await sr
                .from("approvals")
                .select("id")
                .eq("workspace_id", workspaceId)
                .eq("pattern", proposal.pattern)
                .eq("answered", true)
                .limit(1);
              if (answeredErr) {
                proposeSkipped.push({
                  subscription_id: proposal.subscription_id,
                  reason: "answered_unknown",
                  why: "could not tell whether the user has already answered this exact question, so nothing was raised",
                });
                continue;
              }
              if ((answeredSame || []).length) {
                proposeSkipped.push({
                  subscription_id: proposal.subscription_id,
                  reason: "already_answered",
                  why: "the user has already answered this exact question — asking again would be nagging, not asking",
                });
                continue;
              }

              const { data: card, error: cardErr } = await sr.from("approvals").insert({
                workspace_id: workspaceId,
                mission_id: null,
                objective_id: null,
                question: sliceChars(proposal.question, 1000),
                options: ["approve", "deny"],
                risk: "low",
                /* `judgment`, not `operational`: nothing is leased and nothing
                 * resumes on an answer. `answer/index.ts` releases a mission
                 * lease only for `operational`, and a kind that promised a
                 * resume nobody performs would be a lie in a column. */
                kind: "judgment",
                pattern: proposal.pattern,
                raised_by: SUBSCRIPTION_RAISED_BY,
                answered: false,
                proposal: {
                  kind: "department_subscription",
                  subscription_id: proposal.subscription_id,
                  department_id: proposal.department_id,
                  on_delta: proposal.on_delta,
                  title: proposal.title,
                  goal: proposal.goal,
                  done_when: proposal.done_when,
                  delta: proposal.delta,
                },
                owner_email: workspace.owner_email || email,
                workspace_member_emails: members,
                acl_epoch: Number(workspace.acl_epoch) || 0,
              }).select("id").maybeSingle();
              if (cardErr || !card?.id) {
                proposeSkipped.push({
                  subscription_id: proposal.subscription_id,
                  reason: "approval_create_failed",
                  why: cardErr
                    ? twinFault("propose.card", cardErr, "the card could not be written")
                    : "insert returned no row",
                });
                continue;
              }
              raised += 1;
              proposed.push({
                approval_id: String(card.id),
                department_id: proposal.department_id,
                on_delta: proposal.on_delta,
                subject_id: proposal.delta.subject_id,
              });
            }
          }
        } catch (e) {
          twinReport.propose_error = twinFault("propose", e,
            "proposing failed — this tick's deltas are replayed on a later tick");
        }
      }

      twinReport.seq = twinSeq;
      twinReport.digest = twinDigestHex ?? twinReport.digest ?? null;
      twinReport.admitted = admitted;
      twinReport.proposed = proposed;
      if (admitRefused.length) twinReport.admit_refused = admitRefused;
      if (proposeSkipped.length) twinReport.propose_skipped = proposeSkipped;
      phases.mark("twin");
      /* SILENCE APPLIES THE DEFAULT. A ledger question whose declared deadline
       * has passed is answered with its declared default, author `policy`,
       * exactly once — see `_shared/declared-default.ts`. It never throws, and
       * what it could not decide is in its report. */
      const declaredDefaults = await applyDeclaredDefaults(sr, workspaceId, nowMs);
      phases.mark("declared_defaults");
      logPhases("workspace", "advance", workspaceId, phases);

      return json({
        ok: true,
        heartbeat: true,
        advanced,
        blocked: blocked.length ? blocked : undefined,
        /* How many of those blocks became a decision the user will actually see.
         * Reported even when 0, so "blocked but nobody was told" is legible in
         * the tick itself rather than inferred. */
        /* How many of those blocks became a decision the user will actually see,
         * against how many should have. Reported even when 0 — "blocked but
         * nobody was told" has to be legible in the tick itself rather than
         * inferred, and a bare count has nothing to be inferred from. */
        founder_flagged: blockedJudgments.length
          ? {
            raised: founderFlagged,
            wanted: blockedJudgments.length,
            failed: flagFailures.length ? flagFailures : undefined,
          }
          : undefined,
        skipped: skipped.length ? skipped : undefined,
        escalated: escalated.length ? escalated : undefined,
        closed: closed.length ? closed : undefined,
        /* What the workspace-level sweep did about missions nothing is
         * progressing — including the ones it could NOT decide, which carry
         * action "unmeasured" and the reason. Named only when it did something,
         * so an ordinary tick is unchanged. */
        stalled: stalled.length ? stalled : undefined,
        /* Present only when this tick examined fewer open objectives than
         * exist — the rest wait for a later tick's window, and this says so. */
        objective_window: objectiveWindow,
        /* Present only when there were more live employees than routing read. */
        live_agents_truncated: liveAgentsTruncated || undefined,
        enqueue_cap: ADVANCE_ENQUEUE_CAP,
        enqueued_this_tick: enqueuedThisTick,
        workspace_id: workspaceId,
        last_tick_at: now,
        management: {
          last_tick_at: now,
          state: "live",
          age_ms: 0,
          live_objectives: openObjectiveTotal,
          stale_after_ms: 1_800_000,
        },
        brain: {
          schema: COMPANY_BRAIN_SCHEMA,
          order: brain.order,
          decision: brain.decision,
          why: brain.why,
          citations: brain.citations,
        },
        brain_persisted: Boolean(brainRow?.id),
        brain_row_id: brainRow?.id || null,
        brain_persist_error: brainPersistErr
          ? (brainPersistErr.code || brainPersistErr.message)
          : undefined,
        /* WHAT THE TWIN DID THIS TICK. Present on every advance, including
         * the ones where it did nothing, because "the Twin ran and saw no
         * change" and "the Twin did not run" are different facts and a caller
         * that can only see an absent key cannot tell them apart. */
        twin: twinReport,
        /* WHICH OPEN QUESTIONS SILENCE ANSWERED THIS TICK, and every one it
         * left open with the reason. Present on every advance: "nothing was
         * due" and "the approvals could not be read" (`ran: false`) differ. */
        declared_defaults: declaredDefaults,
        note: "Brain records order only — enqueue is cold-start; no auto-close of empty objectives",
      });
    }

    // Manual repo registration (owner/name string) — no GitHub OAuth / PAT.
    if (action === "list_repositories" || action === "list_repos") {
      /* EVERY COLUMN `publicRepositoryRow` WILL READ.
       *
       * That mapper reads seven observation fields as `row.x ?? null`, and its
       * own comment states what a null means there: "not observed". This select
       * asked for none of them, so every repository the product had already read
       * came back looking unread — /formation printed "Registered: acme/app
       * (stack unknown until observe completes)" about a repo whose language,
       * framework and test presence were sitting in the row.
       *
       * The mapper is right and is untouched: making it invent a default would
       * be the lie the null exists to prevent. The question was what was wrong.
       *
       * One literal, not a `+` chain: a concatenated string is typed `string`,
       * and PostgREST's select parser answers a non-literal with
       * GenericStringError instead of rows — `deno check` TS2345 below. */
      const { data: rows, error: reposListErr } = await sr
        .from("repositories")
        .select(
          "id, workspace_id, full_name, default_branch, status, created_at, language, framework, package_manager, has_tests, visibility, observed_at, understanding",
        )
        .eq("workspace_id", workspaceId)
        .eq("status", "active")
        .order("created_at", { ascending: false })
        .limit(100);
      /* `repositories: []` on a failed read is the Settings page telling them
       * to register a repository the user registered. OS.runtime's readRepoAction
       * already renders a refused call as Unknown; give it the refusal. */
      if (reposListErr) {
        return json({ ...internalError(action, reposListErr, "repositories could not be read"), reason: "repositories_list_read_failed" }, 500);
      }
      return json({
        ok: true,
        repositories: (rows || []).map((r) => publicRepositoryRow(r)),
      });
    }

    if (action === "list_github_repos") {
      const { data: rows, error: ghListErr } = await sr
        .from("repositories")
        .select("id, workspace_id, full_name, default_branch, status, created_at")
        .eq("workspace_id", workspaceId)
        .eq("status", "active")
        .order("created_at", { ascending: false })
        .limit(100);
      if (ghListErr) {
        return json({ ...internalError(action, ghListErr, "repositories could not be read"), reason: "github_repos_read_failed" }, 500);
      }
      return json({
        ok: true,
        repos: (rows || []).map((r) => ({
          full_name: r.full_name,
          registered: true,
          private: null,
          description: null,
        })),
        github_oauth: false,
        github_login: null,
        note: "No GitHub connection is kept on this plane — these are registered owner/name repos. Sign-in with GitHub lists repositories once and revokes its token. Type owner/name to add one.",
      });
    }

    /* WHAT A PASTED GITHUB TOKEN CAN SEE — the list half of "pick company repos
     * from a list" on the plane with no GitHub sign-in. `list_github_repos`
     * above cannot be that list: it has no session to ask GitHub with, so it
     * answers from `repositories`. The whole contract — token used once and
     * stored nowhere, four fields per repository, every failure named and none
     * of them an empty list — is in `_shared/github-repos-edge.ts`.
     *
     * Owner-only, and in OWNER_ONLY_WORKSPACE_ACTIONS for the reason that list
     * exists: what this feeds is `register_repo`, which is theirs, and a machine
     * credential has no business using this plane as a GitHub proxy. It reads
     * no table and writes none. */
    if (action === "github_repos") {
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const listed = await listGithubRepos(body.token);
      if (!listed.ok) {
        const { status: refusedWith, ...refusal } = listed;
        return json(refusal, refusedWith);
      }
      return json({
        ok: true,
        repos: listed.repos,
        truncated: listed.truncated,
        unreadable: listed.unreadable,
        order_moved: listed.order_moved,
        note: "Listed from GitHub with the token in this request; the token was not stored. "
          + "Nothing is registered until register_repo is called.",
      });
    }

    /* GITHUB SIGN-IN FOR THE PICKER (PLAN-TO-100 A3) — the same list as
     * `github_repos` above, with no token pasted. The whole contract — the
     * `repo` scope and why, the state bound to this company + this owner +
     * ten minutes + one use, the token exchanged here, used for one listing,
     * revoked at GitHub and stored nowhere — is in `_shared/github-oauth-edge.ts`.
     *
     * Three gates, in the order the device-code doors use: a browser session
     * only (a machine credential has no business signing in to GitHub as them),
     * the owner only (all three names are in OWNER_ONLY_WORKSPACE_ACTIONS), and
     * GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET set — unset is a named refusal,
     * so the page can say so instead of opening a GitHub error page. */
    if (action === "github_oauth_status" || action === "github_oauth_start" || action === "github_oauth_callback") {
      if (auth.mode !== "user_jwt") {
        return json({
          error: "a machine credential cannot sign in to GitHub for the company",
          reason: "browser_owner_required",
          do: "Sign in as the workspace owner in the browser and press Connect GitHub",
        }, 403);
      }
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const oauthCfg = githubOAuthConfig((k) => Deno.env.get(k));
      /* null without SITE_URL — there is no fallback origin
       * (`_shared/site-origin.ts`), so GitHub is never told to send the code
       * to an office this plane does not own. */
      const redirectUri = githubOAuthRedirectUri(Deno.env.get("SITE_URL"));

      if (action === "github_oauth_status") {
        const notConfigured = !oauthCfg.configured
          ? { reason: GITHUB_OAUTH_NOT_CONFIGURED.reason, error: GITHUB_OAUTH_NOT_CONFIGURED.error }
          : redirectUri === null
          ? { reason: SITE_URL_NOT_CONFIGURED.reason, error: SITE_URL_NOT_CONFIGURED.error }
          : null;
        return json({
          ok: true,
          configured: notConfigured === null,
          ...(notConfigured ?? {}),
          scopes: [...GITHUB_OAUTH_SCOPES],
          redirect_uri: redirectUri,
        });
      }
      if (!oauthCfg.configured) {
        const { status: refusedWith, ...refusal } = GITHUB_OAUTH_NOT_CONFIGURED;
        return json(refusal, refusedWith);
      }
      if (redirectUri === null) {
        const refused = siteUrlRefusal();
        return json(refused.body, refused.status);
      }
      const actor = String(email || "").trim().toLowerCase();
      /* `resolveAuth` sets both for every browser session. An empty one would
       * be stored as '' and refused by the column's CHECK, so it cannot become
       * a state that matches anyone. */
      const userId = String(auth.userId || "");
      const nowIso = new Date().toISOString();

      if (action === "github_oauth_start") {
        /* EVERY UNEXPIRED ROW COUNTS, CONSUMED OR NOT. The callback consumes
         * the state BEFORE GitHub is asked, so a cap over unconsumed rows
         * only was met by nobody: start → callback with any well-shaped junk
         * code, forty times, left forty rows (a consumed row is not
         * recyclable until it expires) and spent forty code exchanges made
         * with the platform's client secret — while the retention migration
         * (20260927150000) excludes this table as "bounded by construction"
         * (audit F223, `github-sign-in-states-are-bounded-by-construction`).
         * Counted this way the table holds at most the cap plus expired rows
         * the next start recycles, and a company gets at most
         * GITHUB_OAUTH_MAX_LIVE_STATES sign-ins per state lifetime. */
        const liveRead = await readRows(
          sr.from("github_oauth_states")
            .select("id")
            .eq("workspace_id", workspaceId)
            .gte("expires_at", nowIso),
        );
        if (liveRead.error) {
          return json(readRefusal({
            reason: "github_oauth_state_read_failed",
            fault: liveRead.error,
            sentence: "GitHub sign-in could not be started. If this plane is new, apply migration 20260927140000.",
          }), 500);
        }
        if (liveRead.rows.length >= GITHUB_OAUTH_MAX_LIVE_STATES) {
          return json({
            error: `${GITHUB_OAUTH_MAX_LIVE_STATES} GitHub sign-ins were started for this company in the last `
              + "ten minutes. Wait for the oldest to expire, then press Connect GitHub again.",
            reason: "github_oauth_busy",
          }, 429);
        }
        const state = mintOAuthState();
        const fresh = {
          state_hash: await hashOAuthState(state),
          actor,
          user_id: userId,
          expires_at: new Date(Date.now() + GITHUB_OAUTH_STATE_TTL_S * 1000).toISOString(),
          consumed_at: null,
        };
        /* AN EXPIRED ROW IS RECYCLED, NOT DELETED. This handler never deletes
         * (the only delete on this plane is `delete_workspace`'s), so a
         * state past its expiry — which can never be used again — is
         * overwritten by the next start instead of piling up. The UPDATE
         * re-checks the expiry in its WHERE, so two starts racing for one
         * expired row cannot both take it: the loser inserts. Consumed rows
         * are kept until they expire; they are what makes a replay read
         * "already used" rather than "unknown". */
        let stateErr: unknown = null;
        const expiredRead = await readRows(
          sr.from("github_oauth_states")
            .select("id")
            .eq("workspace_id", workspaceId)
            .or(`expires_at.lt.${nowIso}`)
            .limit(1),
        );
        const recycleId = expiredRead.rows?.[0]?.id;
        let recycled = false;
        if (recycleId) {
          const { data: reused, error: reuseErr } = await sr.from("github_oauth_states")
            .update(fresh)
            .eq("workspace_id", workspaceId)
            .eq("id", recycleId)
            .or(`expires_at.lt.${nowIso}`)
            .select("id");
          stateErr = reuseErr;
          recycled = !reuseErr && Array.isArray(reused) && reused.length === 1;
        }
        if (!recycled && !stateErr) {
          const { error: insertErr } = await sr.from("github_oauth_states").insert({
            workspace_id: workspaceId,
            ...fresh,
          });
          stateErr = insertErr;
        }
        if (stateErr) {
          return json({
            error: "GitHub sign-in could not be started — its one-time state was not saved. "
              + "If this plane is new, apply migration 20260927140000.",
            reason: "github_oauth_state_write_failed",
          }, 500);
        }
        /* THE CAP, RE-COUNTED AFTER THE WRITE. The read above and the write
         * are two statements, so starts fired together all read the count
         * before any of them wrote: twelve concurrent starts left twelve live
         * states against a cap of five (audit F225). Counting again after
         * our own row exists closes that — of any set of starts that all
         * kept their row, the last one to write counted every one of them,
         * so more than the cap cannot all survive. The cost is the other
         * direction: a burst at the edge may refuse every start in it, and
         * the owner presses the button again. A start over the cap, or one
         * that cannot re-count, gives its row back by expiring it — never
         * used, recyclable by the next start — and answers busy. */
        const recount = await readRows(
          sr.from("github_oauth_states")
            .select("id")
            .eq("workspace_id", workspaceId)
            .gte("expires_at", nowIso),
        );
        if (recount.error || recount.rows.length > GITHUB_OAUTH_MAX_LIVE_STATES) {
          /* Our row is the one holding our state's hash (unique). */
          await sr.from("github_oauth_states")
            .update({ expires_at: new Date(0).toISOString() })
            .eq("workspace_id", workspaceId)
            .eq("state_hash", fresh.state_hash);
          if (recount.error) {
            return json(readRefusal({
              reason: "github_oauth_state_read_failed",
              fault: recount.error,
              sentence: "GitHub sign-in could not be started. If this plane is new, apply migration 20260927140000.",
            }), 500);
          }
          return json({
            error: `${GITHUB_OAUTH_MAX_LIVE_STATES} GitHub sign-ins were started for this company in the last `
              + "ten minutes. Wait for the oldest to expire, then press Connect GitHub again.",
            reason: "github_oauth_busy",
          }, 429);
        }
        return json({
          ok: true,
          auth_url: buildGithubAuthorizeUrl({ clientId: oauthCfg.clientId, redirectUri, state }),
          state,
          redirect_uri: redirectUri,
          scopes: [...GITHUB_OAUTH_SCOPES],
          expires_in: GITHUB_OAUTH_STATE_TTL_S,
        });
      }

      /* github_oauth_callback. Shapes first — a malformed code must not burn
       * a good state, and a malformed state never reaches the database. */
      if (!oauthStateShapeOk(body.state)) {
        return json({
          error: "The sign-in came back without a state this plane issued. Nothing was listed — "
            + "press Connect GitHub again.",
          reason: "github_oauth_state_invalid",
        }, 400);
      }
      if (!oauthCodeShapeOk(body.code)) {
        return json({
          error: "GitHub sent no usable authorization code. Nothing was listed — press Connect GitHub again.",
          reason: "github_oauth_code_missing",
        }, 400);
      }
      const stateHash = await hashOAuthState(body.state);
      /* THE ONE WRITE THAT DECIDES. Right hash, right company, right person,
       * never consumed, not expired — all in the WHERE of one UPDATE, so two
       * tabs racing on one state cannot both pass: the second matches nothing. */
      const { data: consumed, error: consumeErr } = await sr.from("github_oauth_states")
        .update({ consumed_at: nowIso })
        .eq("workspace_id", workspaceId)
        .eq("state_hash", stateHash)
        .eq("actor", actor)
        .eq("user_id", userId)
        .is("consumed_at", null)
        .gte("expires_at", nowIso)
        .select("id");
      if (consumeErr) {
        return json({
          error: "The sign-in's one-time state could not be checked. Nothing was listed.",
          reason: "github_oauth_state_read_failed",
        }, 500);
      }
      if (!Array.isArray(consumed) || consumed.length !== 1) {
        const why = await readRow(
          sr.from("github_oauth_states")
            .select("actor, user_id, consumed_at, expires_at")
            .eq("workspace_id", workspaceId)
            .eq("state_hash", stateHash)
            .maybeSingle(),
        );
        if (why.error) {
          return json(readRefusal({
            reason: "github_oauth_state_read_failed",
            fault: why.error,
            sentence: "The sign-in's one-time state could not be read. Nothing was listed.",
          }), 500);
        }
        const { status: refusedWith, ...refusal } = classifyUnusableState(why.row, { actor, userId });
        return json(refusal, refusedWith);
      }

      const exchanged = await exchangeGithubCode({
        clientId: oauthCfg.clientId,
        clientSecret: oauthCfg.clientSecret,
        code: body.code,
        redirectUri,
      });
      if (!exchanged.ok) {
        const { status: refusedWith, ...refusal } = exchanged;
        return json(refusal, refusedWith);
      }
      const listed = await listGithubRepos(exchanged.token);
      const revoked = await revokeGithubGrant({
        clientId: oauthCfg.clientId,
        clientSecret: oauthCfg.clientSecret,
        token: exchanged.token,
      });
      if (!listed.ok) {
        const { status: refusedWith, ...refusal } = listed;
        return json({ ...refusal, token_stored: false, grant_revoked: revoked, token_revoked: revoked }, refusedWith);
      }
      return json({
        ok: true,
        repos: listed.repos,
        truncated: listed.truncated,
        unreadable: listed.unreadable,
        order_moved: listed.order_moved,
        scopes_granted: exchanged.scopes,
        token_stored: false,
        /* The authorization is removed, and every token with it — so both
         * are the one answer GitHub gave to DELETE …/grant (F224). */
        grant_revoked: revoked,
        token_revoked: revoked,
        note: "Listed from GitHub with a sign-in token that was not stored"
          + (revoked === true
            ? " and the authorization was removed at GitHub right after. "
            : "; GitHub did not confirm removing the authorization. ")
          + "Nothing is registered until register_repo is called.",
      });
    }

    if (action === "register_repo") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const fullName = normalizeRepoFullName(body.full_name || body.repo);
      if (!fullName) {
        return json({
          error: "full_name owner/name is required",
          blocked: {
            missing: "owner/name",
            why: "repository full_name must look like owner/name",
            do: "Pass full_name like acme/my-app (no GitHub OAuth required on Supabase tip)",
          },
        }, 400);
      }
      const defaultBranch = body.default_branch
        ? String(body.default_branch).trim().slice(0, 120) || "main"
        : "main";
      /* Unread is not "never registered": the insert below would be driven
       * by it, over a retired row it should have revived. */
      /* Matched case-insensitively (`registeredRowNaming`): GitHub's spelling
       * from the picker and a hand-typed lowercase one are one repository, and
       * `unique (workspace_id, full_name)` is case-sensitive, so an exact `.eq`
       * here inserted a second active row for it (F91). */
      const { data: existingRows, error: existingErr } = await sr
        .from("repositories")
        .select("*")
        .eq("workspace_id", workspaceId);
      const existing = existingErr
        ? null
        : registeredRowNaming(fullName, (existingRows || []) as Array<Record<string, unknown>>);
      if (existingErr) {
        return json(readRefusal({
          reason: "repository_read_failed",
          fault: existingErr,
          sentence: "The registered repositories could not be read, so nothing was registered.",
        }), 503);
      }
      /* BACKFILL AN OBSERVATION THAT NEVER HAPPENED.
       *
       * Observation ran exactly once, on first insert. GitHub allows sixty
       * unauthenticated calls an hour per egress IP and every workspace shares
       * this function's — so one founder registering twenty repositories in an
       * hour exhausted it for everyone, and every registration that landed in
       * that window kept `observed_at` NULL forever. Re-registering hit the
       * already-registered early return, which observed nothing, so the company
       * stayed undefined with no way back short of deleting the row.
       *
       * Registering again is exactly when a founder is asking for it, so this is
       * where it is retried. It runs only when nothing was observed before — an
       * existing observation is never re-fetched or overwritten. */
      const observeIfNever = async (row: Record<string, unknown>) => {
        if (!row) return row;
        if (row.observed_at && !row.understanding) {
          const lines = [`- Repository — ${fullName}`];
          if (row.language) lines.push(`- Language — ${row.language}`);
          if (row.framework) lines.push(`- Framework — ${row.framework}`);
          if (row.package_manager) lines.push(`- Package manager — ${row.package_manager}`);
          if (row.has_tests !== null && row.has_tests !== undefined) {
            lines.push(`- Tests — ${row.has_tests ? "present" : "none found"}`);
          }
          if (row.visibility) lines.push(`- Visibility — ${row.visibility}`);
          /* A refused backfill leaves the stored row as it was, and that row is
           * the true answer. */
          const { data: filled, error: fillErr } = await sr.from("repositories").update({
            understanding: { code_context_lines: lines, source: "postcard" },
          }).eq("id", row.id as string).select("*").maybeSingle();
          return fillErr ? row : (filled || row);
        }
        if (row.observed_at) return row;
        let obs = null;
        try {
          obs = await observeRepositoryEdge(fullName, defaultBranch, null);
        } catch {
          obs = null;
        }
        if (!obs || obs.source !== "github") return row;
        const { data: filled, error: fillErr } = await sr.from("repositories").update({
          // What GitHub named, where it named one (audit F94).
          ...(obs.default_branch ? { default_branch: obs.default_branch } : {}),
          language: obs.language ?? null,
          framework: obs.framework ?? null,
          package_manager: obs.package_manager ?? null,
          has_tests: obs.has_tests ?? null,
          visibility: obs.visibility ?? null,
          observed_at: obs.observed_at,
          understanding: { code_context_lines: obs.code_context_lines, source: obs.source },
        }).eq("id", row.id as string).eq("workspace_id", workspaceId).select("*").maybeSingle();
        return fillErr ? row : (filled || row);
      };

      if (existing && String(existing.status) === "active") {
        const current = await observeIfNever(existing);
        return json({
          ok: true,
          repository: publicRepositoryRow(current),
          already_registered: true,
          note: current.observed_at
            ? "already registered — observation present"
            : "already registered — the repository still could not be read (private, rate-limited, or unreachable)",
        });
      }
      if (existing) {
        const { data: revived, error: reviveErr } = await sr.from("repositories").update({
          status: "active",
          default_branch: defaultBranch,
        }).eq("id", existing.id).select("*").maybeSingle();
        if (reviveErr || !revived) {
          return json({ ...internalError(action, reviveErr, "register_repo revive failed") }, 500);
        }
        const revivedRow = await observeIfNever(revived);
        return json({
          ok: true,
          repository: publicRepositoryRow(revivedRow),
          revived: true,
          note: "registered without GitHub OAuth — routing uses full_name only",
        });
      }
      /* OBSERVE, THEN REGISTER — but never let observing stop registering.
       *
       * A registration is the founder's instruction and it must land. An
       * observation is a fact about the world that may be unavailable: a private
       * repository with no token, a rate limit, a network failure. So this is
       * wrapped, its failure is a set of null columns, and `observed_at` staying
       * NULL is the honest record of "registered by name only".
       *
       * No token is passed. GitHub serves a public repository's metadata,
       * languages and file contents unauthenticated, which is why this can be
       * true today rather than after the OAuth app ships. */
      let observation = null;
      try {
        observation = await observeRepositoryEdge(fullName, defaultBranch, null);
      } catch {
        observation = null;
      }
      const observed = observation && observation.source === "github" ? observation : null;

      const { data: created, error: regErr } = await sr.from("repositories").insert({
        workspace_id: workspaceId,
        full_name: fullName,
        /* The branch the observation actually read at, where there was one
         * (audit F94); the caller's own value only when nothing was observed. */
        default_branch: observed?.default_branch || defaultBranch,
        status: "active",
        language: observed?.language ?? null,
        framework: observed?.framework ?? null,
        package_manager: observed?.package_manager ?? null,
        has_tests: observed?.has_tests ?? null,
        visibility: observed?.visibility ?? null,
        observed_at: observed ? observed.observed_at : null,
        understanding: observed
          ? { code_context_lines: observed.code_context_lines, source: observed.source }
          : null,
      }).select("*").maybeSingle();
      /* ANOTHER REQUEST REGISTERED IT WHILE THIS ONE WAS OBSERVING. The read
       * above and this insert are seconds apart (the GitHub observation), so
       * a double submit or a second tab both pass the read, and
       * `unique (workspace_id, full_name)` refuses the loser with 23505. That
       * repository IS registered — answered as the 500 "register_repo
       * failed", Settings told them the opposite (audit F160,
       * `a-repository-registered-twice-at-once-is-registered`). Re-read and
       * give the already-registered answer; the winner is observing it. */
      if (regErr && String((regErr as { code?: string }).code || "") === "23505") {
        const { data: raceRows, error: raceErr } = await sr
          .from("repositories")
          .select("*")
          .eq("workspace_id", workspaceId);
        const winner = raceErr
          ? null
          : registeredRowNaming(fullName, (raceRows || []) as Array<Record<string, unknown>>);
        if (winner && String(winner.status) === "active") {
          return json({
            ok: true,
            repository: publicRepositoryRow(winner),
            already_registered: true,
            note: "already registered — another request registered it a moment ago",
          });
        }
      }
      if (regErr || !created) {
        return json({ ...internalError(action, regErr, "register_repo failed") }, 500);
      }
      return json({
        ok: true,
        repository: publicRepositoryRow(created),
        note: observed
          ? "registered and observed — public repository read without a token"
          : "registered by name only — the repository could not be read (private, rate-limited, or unreachable)",
      });
    }

    /* Retire a repository — the counterpart `register_repo` never had.
     *
     * MEASURED 2026-08-17: a workspace held 20 active registrations, 19 of them
     * stale `smoke-live/*` rows from old tests. `resolveMachineRepo` needs a repo
     * bound to the employee OR exactly ONE active registration, so every chat
     * instruction to an unbound employee was refused `repository required`, and
     * the machine heartbeat failed every cycle with `repo_mismatch` — which
     * rendered every machine PAUSED in `/os`. `register_repo` could create and
     * revive; nothing could retire, so the only cleanup was a service-role write
     * by hand.
     *
     * RETIRE IS NOT DELETE. A mission's `repo` is the stored full_name string, so
     * a deleted registration would leave missions citing a name the workspace no
     * longer admits is real — the ledger would stop being legible, which §38
     * forbids. So this only flips `status` to "retired": the row stays on the
     * record, `resolveMachineRepo`/`isRegisteredRepo` (which filter on
     * status === "active") stop counting it, and re-registering the same
     * owner/name later revives the very same row. It removes nothing — the
     * no-delete rule `supabase/test/g0-leftovers.test.mjs` holds this whole file
     * to, and the same rule `retire_policy` lives under.
     *
     * (The repositories table carries no `retired_at` column, so the honest
     * record of WHEN is the row's continued existence with status "retired", not
     * a timestamp this handler cannot write without a migration.) */
    if (action === "retire_repo") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const repoId = String(body.repo_id || "").trim();
      const fullName = normalizeRepoFullName(body.full_name || body.repo);
      if (!repoId && !fullName) {
        return json({
          error: "repo_id or full_name owner/name is required",
          blocked: {
            missing: "which repository to retire",
            why: "retire names one registered repository — by id, or by owner/name",
            do: "Pass repo_id (from the Connections list) or full_name like acme/my-app",
          },
        }, 400);
      }
      const query = sr.from("repositories").select("*").eq("workspace_id", workspaceId);
      const retireTarget = repoId
        ? await readRow(query.eq("id", repoId).maybeSingle())
        : await readRow(query.eq("full_name", fullName).maybeSingle());
      if (retireTarget.error) {
        return json(readRefusal({
          reason: "repository_read_failed",
          fault: retireTarget.error,
          sentence: "The registered repositories could not be read, so nothing was retired.",
        }), 500);
      }
      const existing = retireTarget.row;
      if (!existing) return json({ error: "repository not found in this workspace" }, 404);
      if (String(existing.status) === "retired") {
        return json({
          ok: true,
          repository: publicRepositoryRow(existing),
          already_retired: true,
          note: "already retired — the row stays on the record, unrouted",
        });
      }
      const { data: retired, error: retireErr } = await sr.from("repositories").update({
        status: "retired",
      }).eq("id", existing.id).eq("workspace_id", workspaceId).select("*").maybeSingle();
      if (retireErr || !retired) {
        return json({ ...internalError(action, retireErr, "retire_repo failed") }, 500);
      }
      return json({
        ok: true,
        repository: publicRepositoryRow(retired),
        retired: true,
        note: "retired, not deleted — the row stays legible and missions citing it still resolve a name",
      });
    }

    // Honest connection stubs (github|gmail|stripe → not_configured until real OAuth).
    if (action === "list_connections") {
      const now = new Date().toISOString();
      for (const provider of CONNECTION_PROVIDERS) {
        /* Unread is not "no row for this provider": the stub insert would be
         * driven by it. Skipped; the list read below names its own failure. */
        const { data: existing, error: existingErr } = await sr
          .from("connections")
          .select("id")
          .eq("workspace_id", workspaceId)
          .eq("provider", provider)
          .maybeSingle();
        if (existingErr) continue;
        if (!existing) {
          await sr.from("connections").insert({
            workspace_id: workspaceId,
            provider,
            status: "not_configured",
            meta: { tip: "OAuth not on Supabase tip yet" },
            created_at: now,
            updated_at: now,
          });
        }
      }
      const { data: rows, error: connErr } = await sr
        .from("connections")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("provider", { ascending: true })
        .limit(20);
      if (connErr) {
        return json({
          ok: true,
          connections: CONNECTION_PROVIDERS.map((provider) => ({
            id: null,
            workspace_id: workspaceId,
            provider,
            status: "not_configured",
            meta: { tip: "connections table missing or unreadable — treat as not_configured" },
            created_at: null,
            updated_at: null,
          })),
          deferred: true,
          note: internalError(action, connErr, "connections query failed").error,
        });
      }
      return json({
        ok: true,
        connections: (rows || []).map((r) => publicConnectionRow(r)),
        note: "OAuth/Stripe Checkout still deferred — rows are status stubs",
      });
    }

    if (action === "connection_health") {
      /* EVERY READ IN THIS BLOCK IS LOAD-BEARING, SO EVERY READ IS CHECKED.
       *
       * The rule was stated below for `missions` and applied to that read
       * alone; `environments` and `repositories` dropped their `error` and
       * coerced to []/0. Proven by running this handler with only those two
       * selects failing: it answered 200 ok:true with worker_online:false,
       * claude_code_connected:false, repos_registered:0 and
       * ready_for_git_routing:false — seven measured-looking facts derived
       * from two reads that never happened.
       *
       * That is not a cosmetic §38 slip. This is the most-consumed read in the
       * product (use-workspace-health, Onboarding, Runtime, Formation,
       * company-mac-state, founder-next, formation-recommend). founder-next
       * branches on `!(repos_registered > 0)` and formation-recommend prints
       * "Missing: registered repos" — so a transient database error steers the
       * founder to re-register repositories and re-link a Mac that are both
       * fine.
       *
       * Refusing is the honest answer AND the one the SPA already handles:
       * `use-workspace-health.js` catches a failed call and stores null, and
       * `companyMacState(null)` renders "Unknown — this Mac has not been
       * measured." Unknown is true here; "offline with no repos" is not. */
      const { data: liveWs, error: liveWsErr } = await sr
        .from("workspaces").select("*").eq("id", workspaceId).maybeSingle();
      const { data: envRows, error: envsErr } = await sr
        .from("environments")
        .select("id, label, last_seen_at, tools, machine_fingerprint")
        .eq("workspace_id", workspaceId)
        .is("archived_at", null)
        .order("last_seen_at", { ascending: false })
        .limit(20);
      /* Which of those machines a hosted worker's credential last polled as
       * (`hosted_workers_online`). Checked with the rest, below. */
      const { data: envHostingRows, error: envHostingErr } = envsErr
        ? { data: null, error: null }
        : await readEnvironmentHosting(sr, workspaceId, envRows);
      const envs = mergeEnvironmentHosting(envRows || [], envHostingRows);
      const { data: repos, error: reposErr } = await sr
        .from("repositories")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("status", "active");
      /* A hosted worker's credential links the company as surely as the Mac's
       * CLI token does (Company OS stage 2). One unexpired hosted-worker row is
       * the whole question, so one row is read. Checked like every read here:
       * an unread table is the refusal below, never `hosted_worker_linked:
       * false` — which would raise `cli_unlinked` over a company whose hosted
       * worker is claiming their work. */
      const { data: hostedRows, error: hostedErr } = await sr
        .from("service_tokens")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("purpose", HOSTED_WORKER_PURPOSE)
        .gte("expires_at", new Date().toISOString())
        .limit(1);
      const healthReadErr = liveWsErr || envsErr || reposErr || hostedErr || envHostingErr;
      if (healthReadErr) {
        return json({
          ...internalError(action, healthReadErr, "connection health could not be read"),
          reason: "connection_health_unreadable",
        }, 500);
      }
      // A failed read must not read as an empty queue — pass null, not [].
      // Only queued kinds are read (a non-queued kind once used up the
      // window, F246), oldest first, cap + 1: a cut read says "at least"
      // instead of printing the loaded rows as the whole queue.
      //
      // scan_queue is read as well as machine_queue (audit F95): the builder
      // counts every kind `claim_mission_first` leases, but this read handed
      // it machine_queue alone, so a scan queued by "Scan now" with their Mac
      // offline raised no blocker. fleet_queue is NOT read yet:
      // a-machine-queue-past-the-health-read-says-at-least.test.mjs pins that
      // 200 running fleet_queue rows ahead of one machine mission count as 1,
      // and counting fleets here turns that assertion red. Which of the two
      // is right is that suite's owner's decision, not this read's.
      const { data: healthMissionsRead, error: healthMissionsErr } = await sr
        .from("missions")
        .select("kind, status, repo, lease_holder, leased_at")
        .eq("workspace_id", workspaceId)
        .in("kind", [MACHINE_QUEUE_KIND, SCAN_QUEUE_KIND])
        .eq("status", "running")
        .order("created_at", { ascending: true })
        .limit(HEALTH_MISSIONS_CAP + 1);
      const healthMissionsTruncated = (healthMissionsRead || []).length > HEALTH_MISSIONS_CAP;
      const healthMissions = (healthMissionsRead || []).slice(0, HEALTH_MISSIONS_CAP);
      const workspaceHealth = buildSupabaseWorkspaceHealth(
        liveWs || workspace,
        envs || [],
        (repos || []).length,
        Date.now(),
        {
          includePrefix: isWorkspaceOwner(liveWs || workspace, email),
          missions: healthMissionsErr ? null : healthMissions,
          missionsTruncated: !healthMissionsErr && healthMissionsTruncated,
          hostedWorkerLinked: (hostedRows || []).length > 0,
        },
      );
      return json({
        ok: true,
        platform: "supabase",
        workspace: workspaceHealth,
        machine_tools: machineToolsFromEnvironments(envs || []),
        github: { status: "not_configured", note: "OAuth deferred — use register_repo" },
        gmail: { status: "not_configured", note: "OAuth deferred" },
        stripe: { status: "not_configured", note: "Checkout deferred" },
        cli: {
          status: workspaceHealth.cli_linked ? "linked" : "missing",
          environments: (envs || []).length,
          repositories: (repos || []).length,
        },
        deferred: ["github", "gmail", "stripe"],
      });
    }

    /* THE WORKER PULSE — PRIVATE. Is anything working for this company right
     * now, and how long will its credential last. `health/index.ts` answers
     * anyone and deliberately reveals nothing (audit F117), so these facts
     * live behind the owner gate instead: their browser session, their company.
     * A machine credential is refused — the worker does not read its own
     * report card — and so is a member: credential prefixes and expiries are
     * the founder's to see. What each field can and cannot know is written in
     * `_shared/worker-pulse.ts`. Every read is checked: an unread table is a
     * refusal, never a zero (§38). */
    if (action === "worker_pulse") {
      if (auth.mode !== "user_jwt") {
        return json({
          error: "The worker pulse is the founder's read — a machine credential cannot read it.",
          reason: "browser_owner_required",
        }, 403);
      }
      /* The list gate (iam.ts names `worker_pulse`), then the live row below:
       * the session's snapshot of the company is not trusted alone. */
      const pulseIam = requireOwner(auth, action, workspace);
      if (!pulseIam.ok) {
        return json({ error: "owner only — members cannot read the worker pulse", reason: pulseIam.reason }, pulseIam.status);
      }
      const pulseWs = await readRow<Record<string, unknown>>(sr
        .from("workspaces").select("*").eq("id", workspaceId).maybeSingle());
      if (pulseWs.error) {
        return json(readRefusal({
          reason: "workspace_read_failed",
          fault: pulseWs.error,
          sentence: "Your company could not be read just now, so the worker pulse was not measured.",
        }), 503);
      }
      if (!pulseWs.row) return json({ error: "workspace not found" }, 404);
      if (!isWorkspaceOwner(pulseWs.row, email)) {
        return json({ error: "owner only — members cannot read the worker pulse", reason: "owner_only" }, 403);
      }
      const pulseEnvs = await readRows<Record<string, unknown>>(sr
        .from("environments")
        .select("id, last_seen_at, archived_at, hosting")
        .eq("workspace_id", workspaceId)
        .is("archived_at", null)
        .order("last_seen_at", { ascending: false })
        .limit(WORKER_PULSE_ENV_CAP + 1));
      if (pulseEnvs.error) {
        return json(readRefusal({
          reason: "environments_read_failed",
          fault: pulseEnvs.error,
          sentence: "Your machines could not be read just now, so the worker pulse was not measured.",
        }), 503);
      }
      const pulseTokens = await readRows<Record<string, unknown>>(sr
        .from("service_tokens")
        .select("token_prefix, expires_at, created_at, purpose")
        .eq("workspace_id", workspaceId)
        .neq("token_prefix", CLOCK_TOKEN_PREFIX)
        .order("created_at", { ascending: false })
        .limit(WORKER_PULSE_TOKEN_CAP + 1));
      if (pulseTokens.error) {
        return json(readRefusal({
          reason: "service_tokens_read_failed",
          fault: pulseTokens.error,
          sentence: "Your machine credentials could not be read just now, so the worker pulse was not measured.",
        }), 503);
      }
      const measuredAt = Date.now();
      return json({
        ok: true,
        workspace_id: workspaceId,
        measured_at: new Date(measuredAt).toISOString(),
        ...workerPulse({
          environments: pulseEnvs.rows,
          serviceTokens: pulseTokens.rows,
          cliLinked: Boolean(pulseWs.row.cli_token_hash),
          nowMs: measuredAt,
        }),
      });
    }

    /* THE COMPANY IN ONE SHAPE (Company OS stage 3) — objectives, people and
     * AI employees, Needs You, money, machines, and what changed since them
     * previous read, composed by `_shared/company-state.ts`.
     *
     * NOTHING HERE READS A TABLE. The two bodies it composes are the ones
     * `os` and `connection_health` answer, asked of this same handler with
     * their own headers, so the one read cannot drift from the screens it
     * summarises: the same rows, the same caps, the same §38 refusals, the
     * same tenant gate (a body naming another company is 403 inside them as
     * it is above). Proven field for field on a seeded plane by
     * supabase/test/company-state-equals-the-separate-reads.test.mjs.
     *
     *   · A person's read: a machine credential is refused by principal. The
     *     scope map names it (`workspace:read`) for completeness; the worker
     *     has no use for the founder's summary and is never handed it.
     *   · `os` failing is this read failing — its status and body unchanged.
     *   · `connection_health` failing is the machines section "unknown",
     *     never a company with no machines (`health = null`).
     *   · The bill is billing's derivation over the same row
     *     (`runsAllowance`); Stripe is never called from here, so a seat
     *     count Stripe holds is "unknown", by name. */
    if (action === "company_state") {
      if (auth.mode !== "user_jwt") {
        return json({
          error: "The company state is a person's read — a machine credential cannot read it.",
          reason: "browser_member_required",
        }, 403);
      }
      const cursor = parseCompanyStateCursor(body.since);
      if (!cursor.ok) return json({ error: cursor.error, reason: cursor.reason }, 400);
      const askSelf = (asked: string) =>
        handleWorkspace(new Request(req.url, {
          method: "POST",
          headers: req.headers,
          body: JSON.stringify({ action: asked, workspace_id: workspaceId, window_hours: body.window_hours }),
        }));
      const osRes = await askSelf("os");
      if (osRes.status !== 200) {
        return new Response(await osRes.text(), { status: osRes.status, headers: osRes.headers });
      }
      const osBody = await osRes.json() as Record<string, unknown>;
      const healthRes = await askSelf("connection_health");
      const health = healthRes.status === 200
        ? await healthRes.json() as Record<string, unknown>
        : null;
      return json({
        ...osBody,
        company: composeCompanyState({
          workspace,
          os: osBody,
          health,
          nowMs: Date.now(),
          since: cursor.since,
          seatArming: employeeSeatArming(readStripeEnv()),
        }),
      });
    }

    /* TEAM OFFBOARDING — the other half of `invite`.
     *
     * `invite` writes an address into `member_emails`; nothing took one out,
     * so a teammate who left kept the company for as long as the row lived.
     * Membership on this plane IS that array: `workspacesForEmail` lands a
     * session by it and RLS reads it live, so removing the address is what
     * revokes the access — their next request no longer reaches this company.
     *
     * There are no roles here beyond owner and member: one `owner_email` per
     * company, and everyone else in `member_emails`. So:
     *   · owner-only, read off the LIVE row, and never a machine credential;
     *   · the owner cannot be removed — the user is always the last owner, and a
     *     company with no owner has nobody who can pay for it or close it;
     *   · only an address on THIS company's list can be removed. The company
     *     is the caller's own (`workspaceId` comes from the session, and a
     *     body naming another is 403 above), so another company's teammate is
     *     "not on this team" and nothing anywhere is written.
     * The write is compare-and-set on `acl_epoch`, as `invite`'s is, so two
     * membership changes in flight cannot overwrite each other.
     *
     * The open signup invite THIS owner granted that address is revoked too.
     * Without that, the invite `invite` recorded stays open, and the removed
     * teammate's next sign-in is admitted by it and opens a fresh company of
     * their own — a removal that hands out a company. Only invites this owner
     * created are touched; an admin's, or another company's, stay as they are.
     *
     * Gated under its own name: `remove_member` is in
     * OWNER_ONLY_WORKSPACE_ACTIONS (iam.ts) since 2026-10-07 — before that it
     * borrowed `invite`'s, because `requireOwner` returns ok for an action it
     * was never told about. The live-row owner check below does not depend on
     * that list either way. */
    if (action === "remove_member") {
      if (auth.mode !== "user_jwt") {
        return json({
          error: "Removing a teammate is the founder's — a machine credential cannot.",
          reason: "browser_owner_required",
        }, 403);
      }
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: "owner only — members cannot remove a teammate", reason: iam.reason }, iam.status);
      const target = normSignupEmail(body.email);
      if (!target || !target.includes("@")) {
        return json({ error: "a valid email address is required", reason: "email_required" }, 400);
      }
      const teamRead = await readRow<Record<string, unknown>>(sr
        .from("workspaces")
        .select("id, owner_email, member_emails, acl_epoch")
        .eq("id", workspaceId)
        .maybeSingle());
      if (teamRead.error) {
        return json(readRefusal({
          reason: "workspace_read_failed",
          fault: teamRead.error,
          sentence: "The team could not be read just now, so nobody was removed.",
        }), 503);
      }
      const team = teamRead.row;
      if (!team) return json({ error: "workspace not found" }, 404);
      if (!isWorkspaceOwner(team, email)) {
        return json({ error: "owner only — members cannot remove a teammate", reason: "owner_only" }, 403);
      }
      if (normSignupEmail(team.owner_email) === target) {
        return json({
          error: "This address is the company's owner, and a company keeps its one owner. Nothing was removed.",
          reason: "last_owner",
        }, 409);
      }
      const onTeam = Array.isArray(team.member_emails)
        ? (team.member_emails as unknown[]).map((m) => normSignupEmail(m)).filter(Boolean)
        : [];
      if (!onTeam.includes(target)) {
        return json({
          error: "That address is not on this company's team, so nothing was removed.",
          reason: "not_a_member",
        }, 404);
      }
      const teamEpoch = Number(team.acl_epoch) || 0;
      const remaining = onTeam.filter((m) => m !== target);
      const { data: removed, error: removeErr } = await sr
        .from("workspaces")
        .update({
          member_emails: remaining,
          acl_epoch: teamEpoch + 1,
          updated_at: new Date().toISOString(),
        })
        .eq("id", workspaceId)
        .eq("acl_epoch", teamEpoch)
        .select("member_emails")
        .maybeSingle();
      if (removeErr) return json({ ...internalError(action, removeErr, "the teammate could not be removed") }, 500);
      if (!removed) {
        return json({
          error: "membership changed while this removal was in flight — nobody was removed",
          reason: "acl_epoch_race",
          do: "Reload Settings → Team and remove the address again",
        }, 409);
      }
      /* After the removal, never before it: a revoke that failed must not
       * leave them on the team. Its own outcome is reported, not assumed. */
      let invitesRevoked: number | null = null;
      let inviteRevokeReason: string | null = null;
      try {
        invitesRevoked = (await revokeSignupInvite(sr, target, { createdBy: email, admin: false })).revoked;
      } catch (e) {
        if (!(e instanceof SignupGateReadFailed)) throw e;
        logInternalError(`${action}:invite_revoke`, e);
        inviteRevokeReason = "signup_invites_read_failed";
      }
      return json({
        ok: true,
        removed: true,
        email: target,
        workspace_id: workspaceId,
        members: Array.isArray(removed.member_emails)
          ? (removed.member_emails as unknown[]).map(String)
          : remaining,
        invites_revoked: invitesRevoked,
        ...(inviteRevokeReason ? { invites_revoked_absent_because: inviteRevokeReason } : {}),
        note: inviteRevokeReason
          ? "Removed from the team. The signup invite you sent them could not be checked just now, so it may still be open."
          : "Removed from the team. Their next request no longer reaches this company.",
      });
    }

    /* THE ANSWER HAS TO BE ABLE TO GET HOME.
     *
     * A machine could RAISE a Needs You item and never learn what the founder
     * said. `os` assembles the approval rows but emits only `judgment.items`,
     * and `judgmentFromApprovals` filters to `!answered` — by construction it
     * drops exactly the rows a worker needs. `answer` is the wrong door: a
     * machine calling it would BE the answer, which is the one thing a worker
     * may never be (§19). So the mission-blocking questions the founder answers
     * on their phone reached them and then stopped there, and the decision stayed
     * open on the Mac until its own deadline default fired. Measured while
     * wiring morning's decision bridge, 2026-08-17.
     *
     * Read-only, and narrow on purpose:
     *   · machine credential ONLY — this exists for a worker, and a browser has
     *     the OS for the same rows.
     *   · answered rows only. An unanswered approval is not news to the machine
     *     that raised it, and shipping the open queue to a worker invites it to
     *     act on a question nobody has answered yet.
     *   · `answered_by` travels verbatim. A `twin` or `policy` answer is not a
     *     human one, and the relay must be able to tell them apart (§21).
     * It grants no authority: nothing here decides, and the worker still has to
     * take the answer to its own runtime, which runs its own guards.
     */
    if (action === "list_approvals") {
      const machine = requireMachineCredential(auth);
      if (!machine.ok) return json({ error: machine.error, reason: machine.reason }, machine.status);
      // A read of the company's answered questions: the read scope, like `os`.
      const scoped = requireScope(auth, "workspace:read");
      if (!scoped.ok) return json({ error: scoped.error, reason: scoped.reason }, scoped.status);
      const missionFilter = body.mission_id ? String(body.mission_id) : null;
      let q = sr
        .from("approvals")
        .select("id, mission_id, objective_id, question, answered, answer, answered_by, answered_by_email, answered_at, created_at")
        .eq("workspace_id", workspaceId)
        .eq("answered", true)
        .order("answered_at", { ascending: false, nullsFirst: false })
        .limit(Math.min(200, Math.max(1, Number(body.limit) || 50)));
      if (missionFilter) q = q.eq("mission_id", missionFilter);
      const { data: rows, error: listErr } = await q;
      if (listErr) {
        // A relation that is not there is a different fact from a query that
        // failed, and the caller must not read either as "the user said nothing".
        if (isMissingApprovalsRelation(listErr)) {
          return json({ error: "approvals relation is not deployed", reason: "no_approvals_relation" }, 503);
        }
        return json({ ...internalError(action, listErr, "list_approvals failed") }, 500);
      }
      return json({ ok: true, approvals: rows || [], answered_only: true });
    }

    /* A QUESTION THE MAC ALREADY SETTLED IS NOT STILL A QUESTION.
     *
     * Measured 2026-09-23: the worker waits a bounded time for an answer, then
     * stwin applies the decision's declared default. The approval it mirrored
     * here stayed `answered = false`, so Needs You kept offering the buttons,
     * and a click hours later answered `ok: true` while the worker's bridge
     * refused it locally as "no longer open". The founder was told their answer
     * went through, and it had been decided without them.
     *
     * The worker now reports the settlement: this closes the ONE approval it
     * names, in its own workspace, for the mission it names, and only while
     * the approval is still open — a human answer that got there first wins,
     * and a late click then meets `answer`'s existing 409. `answered_by` is
     * never "human": a declared default is `policy`, a Twin ruling is `twin`,
     * and any other author — their own `stwin decide` included — is null,
     * UNKNOWN, because a machine credential cannot prove who answered. */
    if (action === "settle_approval") {
      const machine = requireMachineCredential(auth);
      if (!machine.ok) return json({ error: machine.error, reason: machine.reason }, machine.status);
      // Closing a question IS answering it — the `mission:answer` gate, which this door skipped.
      const scoped = requireScope(auth, "mission:answer");
      if (!scoped.ok) return json({ error: scoped.error, reason: scoped.reason }, scoped.status);
      const approvalId = String(body.approval_id || "").trim();
      const missionId = String(body.mission_id || "").trim();
      const choice = sliceChars(String(body.choice || "").trim(), 80);
      if (!approvalId || !missionId || !choice) {
        return json({ error: "approval_id, mission_id and choice are required" }, 400);
      }
      /* Who settled it, as far as a machine credential can prove. stwin's
       * ledger names three authors — "human" (`stwin decide`), "default" (a
       * declared default) and "twin" — and the bridge forwards them verbatim,
       * or "UNKNOWN". A declared default IS the policy answer. Anything else,
       * "human" included, is null (the column's UNKNOWN): this credential
       * cannot prove a person, and precedent() folds only "human" rows into
       * the Twin, so a machine must not be able to write it. It used to be
       * "policy", which printed their own answer as a machine's. Same rule as
       * answer/index.ts (`byHuman ? "human" : null`). */
      const authorSaid = String(body.author || "").trim().toLowerCase();
      const settledBy = authorSaid === "twin" ? "twin"
        : authorSaid === "policy" || authorSaid === "default" ? "policy"
        : null;
      const at = new Date().toISOString();
      // A list, not maybeSingle: `id` is the key, so this is at most one row,
      // and a list says so without turning "more than one" into "none".
      /* Only a card the worker's bridge raised for itself: no objective, no
       * pattern, not raised by the super-agent or a policy. Those carry the
       * founder's decisions (escalations, plans, policies), and a machine
       * token may not settle them (review 2026-09-24). And only one of the
       * card's own options. */
      const { data: cardRows, error: cardErr } = await sr.from("approvals")
        .select("id, options, objective_id, pattern, raised_by")
        .eq("id", approvalId).eq("workspace_id", workspaceId).eq("mission_id", missionId).limit(1);
      if (cardErr) return json({ ...internalError(action, cardErr, "the approval could not be read") }, 500);
      const card = (cardRows || [])[0] || null;
      if (!card) return json({ error: "approval not found for this mission in this workspace" }, 404);
      /* "decision_bridge" exactly: `create_approval` writes it for the linked
       * CLI token and nothing else, so a card the founder or a service token
       * raised — or one from before `raised_by` was written, null — is not the
       * worker's (audit F238: a null used to pass, and nothing wrote the tag). */
      if (card.objective_id || card.pattern || card.raised_by !== "decision_bridge") {
        return json({ error: "a machine may settle only a question its own worker raised", reason: "not_a_worker_question" }, 403);
      }
      const options = Array.isArray(card.options) ? card.options.map(String) : ["approve", "deny"];
      if (!options.includes(choice)) {
        return json({ error: `"${choice}" is not one of this question's options (${options.join(", ")})`, reason: "not_an_option" }, 400);
      }
      const { data: settledRows, error: settleErr } = await sr.from("approvals")
        .update({ answered: true, answer: choice, answered_by: settledBy, answered_at: at, updated_at: at })
        .eq("id", approvalId)
        .eq("workspace_id", workspaceId)
        .eq("mission_id", missionId)
        .is("objective_id", null)
        .is("pattern", null)
        .eq("answered", false)
        .select("id, answer, answered_by");
      if (settleErr) {
        if (isMissingApprovalsRelation(settleErr)) {
          return json({ error: "approvals relation is not deployed", reason: "no_approvals_relation" }, 503);
        }
        return json({ ...internalError(action, settleErr, "settle_approval failed") }, 500);
      }
      const settled = (settledRows || [])[0] || null;
      if (!settled) {
        // Nothing was open to close. Say which of the two facts that is — and a
        // read that failed is neither of them.
        const { data: latestRows, error: latestErr } = await sr.from("approvals")
          .select("id, answered, answer, answered_by")
          .eq("id", approvalId).eq("workspace_id", workspaceId).eq("mission_id", missionId)
          .limit(1);
        if (latestErr) return json({ ...internalError(action, latestErr, "could not read the approval after settling") }, 500);
        const latest = (latestRows || [])[0] || null;
        if (!latest) return json({ error: "approval not found for this mission in this workspace" }, 404);
        return json({ error: "already answered", answer: latest.answer, answered_by: latest.answered_by }, 409);
      }
      return json({ ok: true, approval_id: settled.id, answer: settled.answer, answered_by: settled.answered_by });
    }

    /* THE OBJECTIVES THAT WANT A PLAN, AND THE PLAN THE MAC PROPOSES.
     *
     * An objective with no founder-written plan used to become one mission,
     * "Advance objective: <statement>". The company's own worker now proposes
     * a decomposition (morning/lib/objective-plan.js, their `claude`, their Mac),
     * and — founder's ruling 2026-09-23 — the user approves it before any of it
     * runs. So `propose_plan` stores a PROPOSAL beside the plan and raises one
     * approval; only `answer` turns it into `plan`. The worker never writes
     * `plan`, and a proposal is refused once the objective has a plan, a
     * decision, a pending proposal, or any mission of its own.
     *
     * Machine credential for both: this is the linked Mac's work. */
    if (action === "objectives_to_plan") {
      const machine = requireMachineCredential(auth);
      if (!machine.ok) return json({ error: machine.error, reason: machine.reason }, machine.status);
      // A read of the company's open objectives: the read scope, like `os`.
      const scoped = requireScope(auth, "workspace:read");
      if (!scoped.ok) return json({ error: scoped.error, reason: scoped.reason }, scoped.status);
      // Filter, then page: the "no mission yet" test runs after each read, so
      // one window of started objectives must not end the search.
      const objectives: Record<string, unknown>[] = [];
      const seen = new Set<string>();
      let truncated = false;
      for (let page = 0; objectives.length < 3; page++) {
        if (page >= PLAN_SCAN_PAGES) { truncated = true; break; }
        const { data: rows, error: readErr } = await sr.from("objectives")
          .select("id, statement, target, created_at")
          .eq("workspace_id", workspaceId)
          .in("status", [...OPEN_OBJECTIVE_STATUSES])
          .is("plan", null)
          .is("proposed_plan", null)
          .is("plan_decision", null)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(page * PLAN_SCAN_PAGE, (page + 1) * PLAN_SCAN_PAGE - 1);
        if (readErr) return json({ ...internalError(action, readErr, "objectives could not be read") }, 500);
        const fresh = (rows || []).filter((r) => !seen.has(String(r.id)));
        for (const r of fresh) seen.add(String(r.id));
        const ids = fresh.map((r) => r.id);
        let started = new Set<string>();
        if (ids.length) {
          const { data: ms, error: mErr } = await sr.from("missions")
            .select("objective_id").eq("workspace_id", workspaceId).in("objective_id", ids);
          if (mErr) return json({ ...internalError(action, mErr, "missions could not be read") }, 500);
          started = new Set((ms || []).map((m) => String(m.objective_id)));
        }
        objectives.push(...fresh.filter((r) => !started.has(String(r.id))).slice(0, 3 - objectives.length));
        if ((rows || []).length < PLAN_SCAN_PAGE) break;
      }
      return json({ ok: true, objectives, truncated, verifier_names: [...DONE_WHEN_VERIFIER_NAMES] });
    }

    if (action === "propose_plan") {
      const machine = requireMachineCredential(auth);
      if (!machine.ok) return json({ error: machine.error, reason: machine.reason }, machine.status);
      // Offering the queue a decomposition: the enqueue scope `advance` and `create_approval` ask for.
      const scoped = requireScope(auth, "mission:enqueue");
      if (!scoped.ok) return json({ error: scoped.error, reason: scoped.reason }, scoped.status);
      const objectiveId = String(body.objective_id || "").trim();
      if (!objectiveId) return json({ error: "objective_id is required" }, 400);
      const check = validatePlanInput(body.plan, DONE_WHEN_VERIFIER_NAMES);
      if (!check.ok) return json({ error: check.error }, 400);
      if (!check.plan || check.plan.length < 2) {
        return json({ error: "a proposed plan has at least 2 steps — one step is the objective restated" }, 400);
      }
      /* The user approves what the user can read — ALL of it. `answer` adopts the whole
       * proposed_plan, so a goal the card would cut with "…" is text the user would
       * approve without seeing (audit F61). Refuse before anything is stored;
       * the budget is computed against the longest head the card can have, so
       * every line that passes here renders whole below. */
      const headLead = "Plan proposed for: ";
      const foot = "Approve to run these steps in order. Deny and the objective runs as one mission, as before.";
      const lines = check.plan.map((st, i) => {
        const line = `${i + 1}. ${st.goal}${st.done_when ? ` [done when: ${st.done_when}]` : ""}`;
        return line;
      });
      const budget = Math.floor((1000 - (headLead.length + 160) - foot.length - 4 - check.plan.length) / check.plan.length);
      const tooLong = lines.findIndex((line) => line.length > budget);
      if (tooLong >= 0) {
        return json({
          error: `step ${tooLong + 1} is too long to show on the approval card whole (${budget} characters per step for ${check.plan.length} steps) — propose shorter goals`,
          reason: "plan_too_long_to_show",
        }, 400);
      }
      const { data: missionRows, error: missionErr } = await sr.from("missions")
        .select("id").eq("workspace_id", workspaceId).eq("objective_id", objectiveId).limit(1);
      if (missionErr) return json({ ...internalError(action, missionErr, "missions could not be read") }, 500);
      if ((missionRows || []).length) {
        return json({ error: "that objective already has work started — a plan now would not be the plan it ran", reason: "objective_started" }, 409);
      }
      const at = new Date().toISOString();
      // Compare-and-set: only an objective still waiting for a plan takes one.
      const { data: claimed, error: casErr } = await sr.from("objectives")
        .update({ proposed_plan: check.plan, plan_proposed_at: at, updated_at: at })
        .eq("id", objectiveId)
        .eq("workspace_id", workspaceId)
        .in("status", [...OPEN_OBJECTIVE_STATUSES])
        .is("plan", null)
        .is("proposed_plan", null)
        .is("plan_decision", null)
        .select("id, statement");
      if (casErr) return json({ ...internalError(action, casErr, "propose_plan failed") }, 500);
      const objective = (claimed || [])[0] || null;
      if (!objective) {
        // The CAS took no row. Say which fact that is: an id not in this
        // workspace is not found, like every other body-id door (audit F198),
        // and a re-read that failed is neither.
        const { data: existing, error: existErr } = await sr.from("objectives")
          .select("id").eq("id", objectiveId).eq("workspace_id", workspaceId).limit(1);
        if (existErr) return json({ ...internalError(action, existErr, "objectives could not be read") }, 500);
        if (!(existing || []).length) return json({ error: "objective not found in this workspace" }, 404);
        return json({ error: "that objective is not waiting for a plan (it has one, has a proposal, or was decided)", reason: "not_waiting" }, 409);
      }
      // The other half of the race advance re-checks: a mission that started
      // while this proposal was being set means the proposal is moot.
      const { data: lateMissions, error: lateErr } = await sr.from("missions")
        .select("id").eq("workspace_id", workspaceId).eq("objective_id", objectiveId).limit(1);
      if (lateErr || (lateMissions || []).length) {
        await sr.from("objectives").update({ proposed_plan: null, plan_proposed_at: null })
          .eq("id", objectiveId).eq("workspace_id", workspaceId).is("plan_decision", null);
        return json({
          ...internalError(action, lateErr, lateErr ? "missions could not be re-read" : "work started on that objective while the plan was being proposed"),
          reason: "objective_started",
        }, lateErr ? 500 : 409);
      }
      /* The user approves what the user can read. Every step appears with its GOAL — the
       * text that actually runs — and the whole card fits the column's 1000
       * characters without losing a step or the closing line: each step gets
       * an equal share of what is left, and a plan with a step that would not
       * fit its share was refused above, so no goal is cut here.
       * (Review 2026-09-24: titles only, cut at 1000, hid steps the user approved.) */
      const head = `${headLead}${sliceChars(String(objective.statement || ""), 160)}`;
      const question = [head, "", ...lines, "", foot].join("\n");
      const { data: approvalRows, error: apprErr } = await sr.from("approvals").insert({
        workspace_id: workspaceId,
        objective_id: objectiveId,
        question,
        options: ["approve", "deny"],
        kind: "judgment",
        risk: "low",
        pattern: "plan_proposal",
        raised_by: "worker_plan",
        owner_email: email,
        workspace_member_emails: members,
        acl_epoch: Number(workspace.acl_epoch) || 0,
      }).select("id");
      if (apprErr || !(approvalRows || [])[0]) {
        // Never leave a proposal nobody can see: take it back. If even that
        // fails, advance's own check (no open card) records it declined.
        const { error: backErr } = await sr.from("objectives").update({ proposed_plan: null, plan_proposed_at: null })
          .eq("id", objectiveId).eq("workspace_id", workspaceId).is("plan_decision", null);
        return json({
          ...internalError(action, apprErr, "could not raise the plan for approval"),
          ...(backErr ? { rollback_error: internalError(action, backErr, "the proposal could not be taken back").error } : {}),
        }, 500);
      }
      /* A TICK MAY HAVE DECIDED BETWEEN THE COMPARE-AND-SET AND THE CARD
       * (audit F196): it saw a proposal with no card, recorded it declined and
       * started the one-mission fallback. Card first, then this re-read — the
       * tick writes "declined" first and looks for a card second — so one of
       * the two always sees the other. A card for a proposal that is already
       * decided, or whose objective already has work, is closed, never shown. */
      const approvalId = String(approvalRows[0].id);
      const { data: settledRows, error: settledErr } = await sr.from("objectives")
        .select("plan_decision").eq("id", objectiveId).eq("workspace_id", workspaceId).limit(1);
      const { data: startedRows, error: startedErr } = settledErr
        ? { data: null, error: null }
        : await sr.from("missions").select("id").eq("workspace_id", workspaceId).eq("objective_id", objectiveId).limit(1);
      const decided = Boolean((settledRows || [])[0]?.plan_decision);
      if (settledErr || startedErr || decided || (startedRows || []).length) {
        await sr.from("approvals")
          .update({ answered: true, answer: "deny", answered_by: "policy", answered_at: at, updated_at: at })
          .eq("id", approvalId).eq("workspace_id", workspaceId).eq("answered", false);
        if (settledErr || startedErr) {
          await sr.from("objectives").update({ proposed_plan: null, plan_proposed_at: null })
            .eq("id", objectiveId).eq("workspace_id", workspaceId).is("plan_decision", null);
        }
        return json({
          ...internalError(
            action,
            settledErr || startedErr,
            settledErr || startedErr
              ? "the objective could not be re-read after the plan was raised"
              : "work started on that objective while the plan was being raised — the card was closed",
          ),
          reason: "objective_started",
        }, settledErr || startedErr ? 500 : 409);
      }
      return json({ ok: true, objective_id: objectiveId, approval_id: approvalId, steps: check.plan.length });
    }

    /* THE SALES EMPLOYEE'S DRAFTS: WORK OUT, DRAFTS IN, NOTHING SENT.
     *
     * morning's idle tick (lib/sales-draft-tick.js) asks for one lead to write
     * a first email to, drafts it on their Mac with their own Claude, and hands it
     * back; the plane checks it with something that is not the drafter and
     * puts the whole email on one card in Needs You. Nothing on this plane can
     * send it. The logic is _shared/sales-draft-edge.ts; these blocks decide
     * only who may ask: the company's worker credential. The submit asks for
     * enqueue, as `propose_plan` above does. The work asks for the read AND
     * enqueue: it is not only a read — when their card was answered it settles
     * that batch (sales_batches.status / decided_at), the same write the
     * submit makes, and a read-scoped token causes no writes. */
    const salesCtx = (): SalesDraftCtx => ({
      workspaceId,
      ownerEmail: workspace.owner_email ? String(workspace.owner_email) : email,
      memberEmails: members,
      aclEpoch: Number(workspace.acl_epoch) || 0,
      openObjectiveStatuses: OPEN_OBJECTIVE_STATUSES,
    });

    if (action === "sales_draft_work") {
      const machine = requireMachineCredential(auth);
      if (!machine.ok) return json({ error: machine.error, reason: machine.reason }, machine.status);
      const scoped = requireScope(auth, "workspace:read");
      if (!scoped.ok) return json({ error: scoped.error, reason: scoped.reason }, scoped.status);
      const writes = requireScope(auth, "mission:enqueue");
      if (!writes.ok) return json({ error: writes.error, reason: writes.reason }, writes.status);
      const out = await salesDraftWork(sr, salesCtx());
      return json(out.body, out.status);
    }

    if (action === "sales_draft_submit") {
      const machine = requireMachineCredential(auth);
      if (!machine.ok) return json({ error: machine.error, reason: machine.reason }, machine.status);
      const scoped = requireScope(auth, "mission:enqueue");
      if (!scoped.ok) return json({ error: scoped.error, reason: scoped.reason }, scoped.status);
      const out = await salesDraftSubmit(sr, salesCtx(), {
        objective_id: body.objective_id,
        step: body.step,
        drafter: body.drafter,
        drafts: body.drafts,
      });
      return json(out.body, out.status);
    }

    // Raise a Needs You item (smoke + Chat). Owner mutation.
    if (action === "create_approval") {
      const iam = requireOwnerMutation(auth, "start_machine_mission", workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      /* Characters, not code units — the same reason as `hire_agent`. */
      const question = sliceChars(String(body.question || "").trim(), 1000);
      if (!question) return json({ error: "question is required" }, 400);
      const questionUnstorable = firstUnstorable({ question });
      if (questionUnstorable) {
        return json({
          error: questionUnstorable.error,
          reason: "text_not_storable",
          field: questionUnstorable.field,
        }, 400);
      }
      let missionId = body.mission_id ? String(body.mission_id) : null;
      if (missionId) {
        /* LEFT AS IT WAS, ON PURPOSE. These two by-id existence checks are the
         * two `a-read-that-failed-is-not-an-empty-company-executed.test.mjs`
         * pins by source as representatives of the 22 fail-closed 404 lookups
         * DECISIONS-2026-09-06 #2 parked: converting the class is the
         * founder's call, not a sweep's. Every 404 this pass DID convert is
         * one that states a FALSEHOOD about the company — "that repository is
         * not registered", "that network is not connected" — rather than
         * merely declining to raise a card nobody sees. */
        const { data: m } = await sr.from("missions").select("id")
          .eq("id", missionId).eq("workspace_id", workspaceId).maybeSingle();
        if (!m) return json({ error: "mission not found in this workspace" }, 404);
      }
      let objectiveId = body.objective_id ? String(body.objective_id) : null;
      if (objectiveId) {
        const { data: o } = await sr.from("objectives").select("id")
          .eq("id", objectiveId).eq("workspace_id", workspaceId).maybeSingle();
        if (!o) return json({ error: "objective not found in this workspace" }, 404);
      }
      /* Only options the user can answer: `answer` trims what the user sends and
       * compares it exactly, so a padded, blank or repeated option made a card
       * nobody could ever answer (audit F239). Trimmed, blanks dropped,
       * de-duplicated; options that leave nothing are refused. */
      const options = Array.isArray(body.options) && body.options.length
        ? [...new Set(body.options.map((o) => sliceChars(String(o).trim(), 80)).filter(Boolean))].slice(0, 8)
        : ["approve", "deny"];
      if (!options.length) return json({ error: "options must name at least one non-empty choice" }, 400);
      /* 80 is a per-option character bound; the outer `.slice(0, 8)` is over
       * an ARRAY and stays. */
      const optionUnstorable = firstUnstorable(
        Object.fromEntries(options.map((o: string, i: number) => [`options[${i}]`, o])),
      );
      if (optionUnstorable) {
        return json({
          error: optionUnstorable.error,
          reason: "text_not_storable",
          field: optionUnstorable.field,
        }, 400);
      }
      const raisedBy = auth.mode === "cli_token" ? "decision_bridge" : auth.mode === "service_token" ? "service" : "founder";
      /* A MACHINE MAY NOT FILL NEEDS YOU. Needs You is one capped read, and a
       * credential that can raise cards without limit can push a real open
       * decision out of it in one burst (audit F237). So a machine holds at
       * most CREATE_APPROVAL_OPEN_CAP open cards of its own; the user answers one
       * and it may raise another. Their own cards are not capped. */
      if (raisedBy !== "founder") {
        const { count: openOwn, error: openOwnErr } = await sr.from("approvals")
          .select("id", { count: "exact", head: true })
          .eq("workspace_id", workspaceId)
          .eq("answered", false)
          .eq("raised_by", raisedBy);
        if (openOwnErr) return json({ ...internalError(action, openOwnErr, "open approvals could not be counted") }, 500);
        if ((openOwn ?? 0) >= CREATE_APPROVAL_OPEN_CAP) {
          return json({
            error: `this credential already has ${openOwn} open questions waiting for them — at most ${CREATE_APPROVAL_OPEN_CAP}; wait for an answer before raising another`,
            reason: "open_card_cap",
          }, 429);
        }
      }
      const { data: approval, error: apprErr } = await sr.from("approvals").insert({
        workspace_id: workspaceId,
        mission_id: missionId,
        objective_id: objectiveId,
        question,
        options,
        /* A risk only when the caller named one. Absent is stored as NULL —
         * "nobody assessed this" — not as a medium nobody chose (audit F212). */
        ...(["low", "medium", "high"].includes(String(body.risk)) ? { risk: String(body.risk) } : {}),
        kind: ["operational", "payment", "judgment"].includes(String(body.kind))
          ? String(body.kind)
          : "judgment",
        // Who raised it. `settle_approval` lets a machine close only the
        // "decision_bridge" ones — the linked CLI token's, morning's bridge.
        raised_by: raisedBy,
        owner_email: email,
        workspace_member_emails: members,
        acl_epoch: Number(workspace.acl_epoch) || 0,
      }).select("*").maybeSingle();
      if (apprErr || !approval) {
        return json({ ...internalError(action, apprErr, "create_approval failed") }, 500);
      }
      /* THE APPROVAL IS THE TRUTH; THE BUZZ IS A COURTESY.
       *
       * The row above is already written and already visible in Needs You. The
       * notification exists so the founder does not have to remember to look —
       * §7, the user should not be the polling loop — and it is strictly downstream:
       * `pushApprovalToWorkspace` never throws, and this try/catch makes it
       * structurally impossible for a push failure to unwind an approval that
       * has already been raised.
       *
       * `push` is reported honestly rather than omitted: with no VAPID secret
       * it says `configured: false, sent: 0`, and with no registered device it
       * says `no_subscriptions`. A silent phone with a green response would be
       * exactly the fiction §38 forbids. Endpoint URLs are never echoed.
       *
       * ONLY A FOUNDER-BLOCKING APPROVAL BUZZES THE PHONE.
       *
       * 2026-08-21 · W3A (handoff from U5): U5 gated the Needs You QUEUE with
       * isFounderBlockingApproval (judgmentFromApprovals), but this PUSH path is
       * separate and read `kind` nowhere — pushApprovalToWorkspace fans out to
       * every registered device for EVERY created approval. So an `operational`
       * approval (routine worker traffic the Twin might answer) still woke the
       * founder's phone. The queue said "not for you"; the phone buzzed anyway.
       * Gate the buzz with the SAME predicate the queue uses: payment/judgment
       * buzz; a missing or unknown kind BUZZES too (fail toward waking them —
       * see judgment.ts). The withheld case is reported, never silently dropped
       * (§38): `reason: "not_founder_blocking"`, sent 0. */
      let push: Record<string, unknown> | null = null;
      if (isFounderBlockingApproval(approval)) {
        try {
          push = publicFanout(await pushApprovalToWorkspace(sr, workspaceId, approval));
        } catch {
          push = null;
        }
      } else {
        push = {
          configured: null,
          sent: 0,
          reason: "not_founder_blocking",
          kind: approval.kind ?? null,
        };
      }
      return json({ ok: true, approval, approval_id: approval.id, ...(push ? { push } : {}) });
    }

    // OS snapshot — Morning reads `management`; React /os needs team + objectives + judgment.
    // founder_query answers from the same payload — never a second producer.
    if (action === "os" || action === "brief" || action === "founder_query") {
      /* THE PARAMETER THE CLIENT HAS ALWAYS SENT AND THIS HANDLER THREW AWAY.
       *
       * `src/lib/os-api.js:72-95` puts `window_hours` on the wire for os, brief
       * and founder_query, `Formation.jsx:150` sends it too, and the MCP server
       * declares it on three tools (mcp/src/tools.js:99,126,154). Nothing here
       * read it. The missions select was `order created_at desc limit 80` with
       * no time filter at all, so "the last 24 hours" and "ever" returned the
       * same eighty rows — and the UI knew, which is why DailyBriefView carries
       * a comment forbidding either of its sentences to name a window: "the
       * count prints; the window does not."
       *
       * Validated before any query runs: a bad window must not cost eight
       * reads, and it must not be silently ignored either. See parseWindowHours
       * for why absent means all-time rather than a day. */
      const windowAsked = parseWindowHours(body.window_hours);
      if (!windowAsked.ok) return json({ error: windowAsked.error }, 400);
      const windowSince = windowAsked.since;
      const windowHours = windowAsked.hours;
      const { data: ws } = await sr.from("workspaces").select("*").eq("id", workspaceId).maybeSingle();
      const row = ws || workspace;
      const STALE_MS = 1_800_000;
      const lastMs = row.last_tick_at ? Date.parse(String(row.last_tick_at)) : NaN;
      const ageMs = Number.isFinite(lastMs) ? Math.max(0, Date.now() - lastMs) : null;
      /* FOUR STATES, BECAUSE THE PRESENTER SPEAKS FOUR.
       *
       * This emitted only "live" and "stale". With `last_tick_at` NULL — every
       * brand-new workspace, the first screen after signup — it sent
       * `{state:"stale", age_ms:null}`, and `managementLine` rendered
       * "The management layer last ran ${ago(null)}" as the four-letter word
       * NULL, over a detail line asserting "0 open objectives have been
       * waiting" about work that does not exist.
       *
       * `never` and `no_objectives` were already written, already exported, and
       * unreachable — the producer never said them. Same shape as the other
       * defects closed today: the honest answer existed and nothing asked for
       * it. `no_objectives` is only chosen when the clock has ALSO never run,
       * so a live clock over an empty company still reports itself live. */
      let state = "stale";
      if (ageMs != null && ageMs <= STALE_MS) state = "live";
      else if (!row.last_tick_at) state = "never";
      const { data: objectives, error: objectivesErr } = await sr
        .from("objectives")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(OS_BRIEF_CAPS.objectives);
      /* 2026-08-21 · W3A (handoff from U4): this filter blocklisted
       * ["completed","failed","cancelled"] and OMITTED "achieved", so once U4's
       * terminal close began writing status="achieved" a finished objective was
       * counted LIVE — the founder's OS reporting a done outcome as ongoing.
       * Now reads the single TERMINAL_OBJECTIVE_STATUSES partition (which adds
       * "achieved") so it agrees with the advance `OPEN` set and with
       * ObjectivesView.jsx:218. */
      const liveObjectives = !objectivesErr
        ? (objectives || []).filter((o) =>
          !TERMINAL_OBJECTIVE_STATUSES.includes(String(o.status))
        ).length
        : null;
      /* A company with nothing stated has nothing to manage, and saying "the
       * management layer has never run" to a founder who has not asked it for
       * anything is a warning about their own inaction. The presenter's own words
       * for this state: "not evidence that it is running, and not evidence that
       * it is not." */
      if (state === "never" && liveObjectives === 0) state = "no_objectives";
      const management = {
        state,
        last_tick_at: Number.isFinite(lastMs) ? new Date(lastMs).toISOString() : null,
        age_ms: ageMs,
        live_objectives: liveObjectives,
        stale_after_ms: STALE_MS,
      };
      /* TWO READS, BECAUSE TWO QUESTIONS.
       *
       * The newest rows of ANY state feed memory (precedent is answered rows).
       * Needs You is a different question — every OPEN row — and it was
       * answered from the same capped read: once 40 answered approvals were
       * newer than an open one, the open one never reached Judgment, and
       * founder_query told them "Nothing in Judgment needs you right now." while
       * the decision sat open (measured 2026-09-29 on the real handler). Answered
       * rows are never deleted and the Twin settles worker questions all day,
       * so that state is ordinary. The open read is its own, cap + 1, so a cut
       * open queue is MEASURED and said ("At least N"), never counted as all.
       * And it asks only for the kinds Needs You shows: 40 open operational
       * cards (a machine can raise them in one burst) filled it and pushed a
       * real escalation out, count 0 (audit F237). `kind` is not null in the
       * table (20260813020000), so the filter drops no founder-blocking row. */
      const { data: approvalRowsRecent, error: approvalsRecentErr } = await sr
        .from("approvals")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(OS_BRIEF_CAPS.approvals);
      const { data: openApprovalsProbed, error: openApprovalsErr } = await sr
        .from("approvals")
        .select("*")
        .eq("workspace_id", workspaceId)
        .eq("answered", false)
        .in("kind", [...FOUNDER_BLOCKING_APPROVAL_KINDS])
        .order("created_at", { ascending: false })
        .limit(OS_BRIEF_CAPS.approvals + 1);
      const approvalsErr = approvalsRecentErr || openApprovalsErr;
      const approvalRowsRaw = approvalRowsRecent;
      const openApprovalsTruncated = (openApprovalsProbed || []).length > OS_BRIEF_CAPS.approvals;
      /* Only rows that are really open, and never the cap+1 probe row. */
      const openApprovalRows = ((openApprovalsProbed || []) as Array<Record<string, unknown>>)
        .slice(0, OS_BRIEF_CAPS.approvals)
        .filter((a) => a.answered !== true);
      /* `lease_holder` / `leased_at` are selected because `missionRunState`
       * (base44/shared/machine-claim.js) cannot say WORKING without them:
       * `leaseIsActive` reads exactly those two fields, and a mission Claude was
       * actively working on could therefore never render as working on this
       * plane — it fell through to a "waiting" heuristic. Evidence beats
       * structure there, so without the lease the whole ladder collapses.
       *
       * `source` is selected for the half of the same ladder one step up: the
       * lease only decides anything for work that needs a linked machine, and
       * `isCliMission` — the question that chooses that branch — reads exactly
       * this column. Without it every row on this plane answered "cloud work",
       * where a lease is not expected and the ledger alone says Working. */
      /* READ ONE ROW PAST THE CAP so `missions_truncated` is a measurement and
       * not the `loaded >= cap` guess. It costs one row and it is what
       * `OsBriefRows.probes` was built for. */
      const { data: missionsForJudgment, error: missionsErr } = await sr
        .from("missions")
        .select(
          "id, status, goal, title, kind, repo, agent_id, created_at, updated_at,"
            + " executor, objective_id, source, claim_count, lease_holder, leased_at",
        )
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(OS_BRIEF_CAPS.missions + 1);
      /* LIVE EMPLOYEES ON THEIR OWN READ. This was one unordered
       * `limit(80)` over every row, archived included, so retired employees
       * and failed hires took slots in the cap and a live employee could fall
       * off the end. The archived rows a mission still names are read by id
       * below, once the missions are in hand (`briefAgentRows`). Cap + 1 so
       * truncation of the LIVE roster is measured, not guessed. */
      const { data: liveAgentRows, error: agentsErr } = await sr
        .from("agents")
        .select("*")
        .eq("workspace_id", workspaceId)
        .neq("status", "archived")
        .order("created_at", { ascending: true })
        .limit(OS_BRIEF_CAPS.agents + 1);
      const { data: environmentRows, error: environmentsErr } = await sr
        .from("environments")
        .select("id, machine_fingerprint, label, tools, last_seen_at")
        .eq("workspace_id", workspaceId)
        .is("archived_at", null)
        .order("last_seen_at", { ascending: false })
        .limit(OS_BRIEF_CAPS.environments);
      /* Hosted or local, from the credential that last polled. If only this
       * second read fails the machines are still listed, each with
       * `hosting: null` — unknown, never "local" (see mergeEnvironmentHosting). */
      const { data: environmentHosting } = environmentsErr
        ? { data: null }
        : await readEnvironmentHosting(sr, workspaceId, environmentRows);
      const environments = environmentsErr ? null : mergeEnvironmentHosting(environmentRows || [], environmentHosting);
      /* ACTIVE RULES FIRST, ON THEIR OWN READ. One read of the 60 newest rows
       * of any status let 60 newer retired rows push out a rule that still
       * binds: the page said "No policies" while `advance` kept holding work
       * under it (audit F243). Active rules are read cap + 1; the newest
       * retired rows fill what is left of the window; and the probe is the
       * number of rows seen, so `policies_truncated` is measured. */
      const { data: activePolicyRows, error: activePoliciesErr } = await sr
        .from("policies")
        .select("*")
        .eq("workspace_id", workspaceId)
        .eq("status", "active")
        .order("created_at", { ascending: false })
        .limit(OS_BRIEF_CAPS.policies + 1);
      const { data: retiredPolicyRows, error: retiredPoliciesErr } = await sr
        .from("policies")
        .select("*")
        .eq("workspace_id", workspaceId)
        .eq("status", "retired")
        .order("created_at", { ascending: false })
        .limit(OS_BRIEF_CAPS.policies + 1);
      const policiesErr = activePoliciesErr || retiredPoliciesErr;
      const activePoliciesKept = (activePolicyRows || []).slice(0, OS_BRIEF_CAPS.policies);
      const policyRows = [
        ...activePoliciesKept,
        ...(retiredPolicyRows || []).slice(0, OS_BRIEF_CAPS.policies - activePoliciesKept.length),
      ];
      const policiesProbe = Math.min(
        (activePolicyRows || []).length + (retiredPolicyRows || []).length,
        OS_BRIEF_CAPS.policies + 1,
      );
      // THE-COMPANY §26 §38 — case ≠ mission. Missing table → omit `cases`, never [].
      const { data: caseRows, error: casesErr } = await sr
        .from("customer_cases")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(40);

      const { data: deliberationRows, error: deliberationsErr } = await sr
        .from("deliberations")
        .select("objective_id, decision, why, options, order_ids, citations, schema, created_at, updated_at")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(40);
      const latestDeliberation = !deliberationsErr && deliberationRows?.[0]
        ? {
          schema: deliberationRows[0].schema || COMPANY_BRAIN_SCHEMA,
          decision: deliberationRows[0].decision,
          why: deliberationRows[0].why || null,
          order: Array.isArray(deliberationRows[0].order_ids)
            ? deliberationRows[0].order_ids
            : [],
          citations: Array.isArray(deliberationRows[0].citations)
            ? deliberationRows[0].citations
            : [],
          recorded_at: deliberationRows[0].created_at || null,
        }
        : null;
      const approvalsMissing = isMissingApprovalsRelation(approvalsErr);
      const judgment_source = !approvalsErr
        ? "approvals"
        : (approvalsMissing ? "approvals_table_missing" : "approvals_query_failed");
      // Narrowed once here: the client types a failed select as an error array,
      // and `missionsErr` has already decided which case this is.
      const missionsProbed = (!missionsErr ? (missionsForJudgment || []) : []) as unknown as Array<
        Record<string, unknown>
      >;
      /* The cap+1 row is a measurement, not a row anyone gets to see. */
      const missionsProbe = missionsProbed.length;
      const missionsRaw = missionsProbed.slice(0, OS_BRIEF_CAPS.missions);

      /* EVIDENCE FOR THE MISSIONS THAT COULD STILL BE MOVING.
       *
       * Only unsettled rows are measured: a completed mission's card is already
       * graded by its Verdict, and counting steps for all 80 would be a large
       * read on every 15s poll for no gain. Bounded twice — by that filter and
       * by a row cap — because this runs on the founder's snapshot path.
       *
       * A failed or unattempted read leaves `step_count` / `last_step` ABSENT,
       * not zero: `os-brief-edge` maps absent to null, and `missionRunState`
       * treats "no evidence measured" as not-yet-working rather than as proof
       * of an idle worker (§38). */
      const UNSETTLED = new Set(["running", "claimed", "verifying", "awaiting_approval"]);
      const liveIds = missionsRaw
        .filter((m: Record<string, unknown>) => UNSETTLED.has(String(m.status || "")))
        .map((m: Record<string, unknown>) => String(m.id))
        .slice(0, 24);

      /* ONE READ PER LIVE MISSION: the exact count and the newest row.
       *
       * This was one `order seq asc limit 2000` read shared by up to 24
       * missions, so two 1,500-step runs kept seq 1..~1000 of each: Needs You
       * printed "Evidence 999 steps" as measured, and `last_step` was a step
       * from the middle of the run (audit F211). `count: "exact"` counts every
       * row the filter matches whatever the limit, and seq descending limit 1
       * is the true newest. A mission whose read failed is left out — absent,
       * never zero. */
      const evidence = new Map<string, { step_count: number; last_step: Record<string, unknown> }>();
      await Promise.all(liveIds.map(async (id: string) => {
        const { data: newest, count, error: liveStepsErr } = await sr
          .from("mission_steps")
          .select("mission_id, seq, kind, title, created_at", { count: "exact" })
          .eq("workspace_id", workspaceId)
          .eq("mission_id", id)
          .order("seq", { ascending: false })
          .limit(1);
        if (liveStepsErr || typeof count !== "number") return;
        const row = ((newest || []) as Array<Record<string, unknown>>)[0];
        if (!row) return;
        evidence.set(id, {
          step_count: count,
          last_step: { title: row.title, kind: row.kind, at: row.created_at, seq: row.seq },
        });
      }));

      /* Every mission the read returned, evidence attached — the unwindowed
       * set. It never leaves this handler; `missions` below is what does. */
      const missionsCapped = missionsRaw.map((m: Record<string, unknown>) => {
        const found = evidence.get(String(m.id));
        return found ? { ...m, step_count: found.step_count, last_step: found.last_step } : m;
      });

      /* A MISSION A QUESTION NAMES IS IN HAND, EVEN PAST THE CAP.
       *
       * The capped read is the newest 80 by created_at. A mission that went
       * silent six days ago in a busy workspace is older than that, and it is
       * precisely the one a stale-mission approval asks them to stop. Without
       * this read Needs You named a mission the Work window could not show and
       * the judgment subtitle could not resolve. Bounded by the approvals cap
       * (one id per approval at most), workspace-scoped, and only for ids the
       * capped read did not already return. A failed read adds nothing and
       * changes nothing else — the rows it would have added stay absent, as
       * they were before. */
      const cappedIds = new Set(missionsCapped.map((m: Record<string, unknown>) => String(m.id)));
      const askedAboutIds = (approvalsErr || missionsErr)
        ? []
        : openApprovalMissionIds(openApprovalRows)
          .filter((id) => !cappedIds.has(id))
          .slice(0, OS_BRIEF_CAPS.approvals);
      let missionsAskedAbout: Array<Record<string, unknown>> = [];
      if (askedAboutIds.length) {
        const { data: askedRows, error: askedErr } = await sr
          .from("missions")
          /* The same columns as the capped read above — keep the two in step. */
          .select(
            "id, status, goal, title, kind, repo, agent_id, created_at, updated_at,"
              + " executor, objective_id, source, claim_count, lease_holder, leased_at",
          )
          .eq("workspace_id", workspaceId)
          .in("id", askedAboutIds)
          .limit(askedAboutIds.length);
        if (!askedErr) missionsAskedAbout = (askedRows || []) as unknown as Array<Record<string, unknown>>;
      }
      const missionsLoaded = [...missionsCapped, ...missionsAskedAbout];

      /* THE VERDICTS FOR THE MISSIONS IN HAND, NOT THE NEWEST 80 IN THE COMPANY.
       *
       * This was the workspace's newest 80 verdict rows — one row PER ATTEMPT —
       * capped apart from the 80 missions it grades. One re-verified mission
       * made 81 rows, the oldest mission's PASS fell out of the read, and its
       * card said UNVERIFIED / "absence": nothing graded it, over a mission
       * that PASSED (audit F241). Read by the ids being graded, room for three
       * attempts each, newest first and one row past the cap, so a mission
       * with ANY row in hand has its latest attempt in hand. A cut read is
       * MEASURED, and `buildOsBriefSnapshot` then grades a mission whose rows
       * were not reached UNKNOWN — never UNVERIFIED. No missions, no read. */
      const verdictMissionIds = missionsErr ? [] : missionsLoaded.map((m: Record<string, unknown>) => String(m.id));
      const verdictsCap = Math.max(OS_BRIEF_CAPS.verdicts, verdictMissionIds.length * 3);
      let verdictRows: Array<Record<string, unknown>> = [];
      let verdictsErr: unknown = missionsErr ? missionsErr : null;
      if (verdictMissionIds.length) {
        const { data: verdictRowsRead, error: verdictsReadErr } = await sr
          .from("verdicts")
          .select("*")
          .eq("workspace_id", workspaceId)
          .in("mission_id", verdictMissionIds)
          .order("created_at", { ascending: false })
          .limit(verdictsCap + 1);
        verdictsErr = verdictsReadErr;
        verdictRows = (verdictRowsRead || []) as unknown as Array<Record<string, unknown>>;
      }
      const verdictsProbe = verdictRows.length;
      verdictRows = verdictRows.slice(0, verdictsCap);

      /* THE RETIRED EMPLOYEES A MISSION STILL NAMES. The live read above
       * leaves archived rows out on purpose; a mission card whose employee has
       * since been retired still needs their name. Read by id, workspace-scoped,
       * bounded by the missions in hand. A failed read adds nothing and changes
       * nothing else — the live roster, the headcount and the hired set stand
       * on the live read alone, exactly as `missionsAskedAbout` stands beside
       * the capped missions read. */
      let agents: Array<Record<string, unknown>> | null = null;
      let agentsProbe: number | undefined;
      if (!agentsErr) {
        const liveRows = (liveAgentRows || []) as unknown as Array<Record<string, unknown>>;
        const namedIds = missionAgentIdsToResolve(
          missionsLoaded,
          liveRows.slice(0, OS_BRIEF_CAPS.agents).map((a) => String(a.id)),
        );
        let namedRows: Array<Record<string, unknown>> = [];
        if (namedIds.length) {
          const { data: namedAgentRows, error: namedAgentsErr } = await sr
            .from("agents")
            .select("*")
            .eq("workspace_id", workspaceId)
            .in("id", namedIds)
            .limit(namedIds.length);
          if (!namedAgentsErr) namedRows = (namedAgentRows || []) as unknown as Array<Record<string, unknown>>;
        }
        const roster = briefAgentRows({ live: liveRows, named: namedRows, cap: OS_BRIEF_CAPS.agents });
        agents = roster.rows;
        agentsProbe = roster.probe;
      }

      /* THE WINDOW IS APPLIED HERE, AFTER THE READ, AND ON PURPOSE.
       *
       * A `.or(updated_at.gte,created_at.gte)` on the select would have been one
       * fewer row over the wire and THREE regressions on surfaces nobody asked
       * to narrow, because this one array feeds four different questions:
       *
       *   · `missions_in_flight` / `work_waiting` (below) drive morning's
       *     dispatch decision. A mission that has been running for three days is
       *     in flight whatever window the browser asked for, and a windowed
       *     count would report 0 in flight with a worker actively holding the
       *     lease — the clock would then start a second one.
       *   · `judgmentFromApprovals` resolves each Needs You item's subtitle and
       *     its measured `step_count` through this array. Windowing it would
       *     have blanked the evidence line on a decision about older work.
       *   · `missionRunState` needs the lease rows for the same missions.
       *
       * So the window narrows what the founder is LOOKING AT — the mission list,
       * the cards, the stats — and nothing else.
       *
       * WHAT THIS COSTS, STATED RATHER THAN HIDDEN. Filtering after a
       * `created_at desc` capped read means a mission created before the 80th
       * newest row but UPDATED inside the window is not in hand to be kept. That
       * gap exists only when the cap truncated, and when it did not the loaded
       * set IS every mission in the workspace and the window is therefore exact.
       * `missions_window_exact` in `data_limits` carries precisely that
       * distinction, so a reader is never left guessing which case it has.
       *
       * AND THE WINDOW MAY NOT HIDE WHAT NEEDS YOU ASKS ABOUT. A silent
       * mission's `updated_at` is as old as its last check-in, so a pure time
       * filter dropped exactly the in-flight rows a stale-mission approval
       * asks them to stop. `missionsForWorkWindow` keeps every open mission and
       * every mission an unanswered approval names, inside any window. */
      const missions = missionsForWorkWindow(
        missionsLoaded,
        windowSince,
        approvalsErr ? [] : openApprovalRows,
      );
      const missionsCapTruncated = missionsProbe > OS_BRIEF_CAPS.missions;
      const missionWindow = {
        hours: windowHours,
        since: windowSince,
        dropped: missionsLoaded.length - missions.length,
        exact: !missionsCapTruncated,
      };

      /* IS THERE WORK THAT A TICK WOULD ACTUALLY MOVE?
       *
       * `morning`'s clock only POSTed `advance` once the company had already
       * gone STALE (>30 min). Pairing starts the watch, whose first cycle
       * advances an empty workspace and stamps `last_tick_at` — so an objective
       * created two minutes later waited for staleness to come back around, and
       * the first real dispatch was the +40 MINUTE attempt. The clock was
       * behaving as a staleness heartbeat when a dispatcher was wanted.
       *
       * Answered HERE and not in the client, because the client would have to
       * restate the server's own dispatch rules to compute it — which is the
       * cross-plane drift this codebase already pays a guard to prevent. The
       * server knows; it says.
       *
       * `null` when either input failed to load: unknown is not "no work"
       * (§38), and the driver treats unknown as no reason to hurry, falling
       * back to the staleness heartbeat it already had. */
      const inFlight = missionsRaw.filter((m: Record<string, unknown>) =>
        UNSETTLED.has(String(m.status || ""))
      ).length;
      (management as Record<string, unknown>).missions_in_flight = missionsErr ? null : inFlight;
      (management as Record<string, unknown>).work_waiting =
        (liveObjectives == null || missionsErr) ? null : (liveObjectives > 0 && inFlight === 0);
      /* THE OBJECTIVES NEEDS YOU ASKS ABOUT, READ BY ID.
       *
       * Objectives that have already ended — an escalation about one of these
       * is dead work and must not reach Needs You (measured 2026-08-21: 4
       * zombie retry-approvals for cancelled objectives). That set was built
       * from the newest 40 objectives of ANY status, and from `[]` when that
       * read failed, so 40 newer objectives or one failed SELECT brought the
       * dead card back (audit F202). Now read by exactly the ids the open
       * approvals name, bounded by the approvals cap, the way
       * `missionsAskedAbout` is. A failed read is not an empty set: Needs You
       * is omitted as unreadable rather than counted unfiltered. Reuses the one
       * TERMINAL_OBJECTIVE_STATUSES partition, so it cannot drift from the
       * advance/live_objectives readers of the same set. */
      const askedObjectiveIds = approvalsErr ? [] : [
        ...new Set(
          openApprovalRows
            .map((a: Record<string, unknown>) => (a.objective_id ? String(a.objective_id) : ""))
            .filter(Boolean),
        ),
      ];
      let terminalObjectiveIds = new Set<string>();
      let askedObjectivesErr: unknown = null;
      if (askedObjectiveIds.length) {
        const { data: askedObjectives, error: askedObjectivesReadErr } = await sr
          .from("objectives")
          .select("id, status")
          .eq("workspace_id", workspaceId)
          .in("id", askedObjectiveIds)
          .limit(askedObjectiveIds.length);
        askedObjectivesErr = askedObjectivesReadErr;
        if (!askedObjectivesReadErr) {
          terminalObjectiveIds = new Set<string>(
            ((askedObjectives || []) as Array<Record<string, unknown>>)
              .filter((o) => TERMINAL_OBJECTIVE_STATUSES.includes(String(o.status)))
              .map((o) => String(o.id)),
          );
        }
      }
      const judgment = approvalsErr
        ? { omitted: true as const, reason: judgment_source }
        : askedObjectivesErr
        ? { omitted: true as const, reason: "objectives_query_failed" as const }
        : (() => {
          /* THE UNWINDOWED SET, DELIBERATELY. A Needs You item about a mission
           * older than the browser's window still needs its subtitle and its
           * measured step_count; a display window may not blank the evidence
           * behind a decision the user is being asked to make. */
          const judgmentBase = judgmentFromApprovals(
            openApprovalRows,
            missionsLoaded,
            terminalObjectiveIds,
          );
          return {
            ...judgmentBase,
            /* The open read was cut: `count` is a floor, not the queue. */
            ...(openApprovalsTruncated ? { truncated: true as const } : {}),
            items: rideBrainOptionsOnItems(
              judgmentBase.items,
              deliberationsErr ? [] : (deliberationRows || []),
            ),
          };
        })();

      const snapRows: OsBriefRows = {
        /* The verdicts cap is the read's own, sized to the missions in hand. */
        caps: { ...OS_BRIEF_CAPS, verdicts: verdictsCap },
        /* Two scissors, two reports. `probes.missions` is the cap+1 read, so
         * `missions_truncated` is measured rather than inferred from
         * `loaded >= cap`; `windows.missions` is the time filter, and it names
         * itself in `missions_truncated_by` instead of hiding inside the same
         * boolean. */
        probes: missionsErr ? undefined : { missions: missionsProbe },
        windows: missionsErr ? undefined : { missions: missionWindow },
      };
      if (!missionsErr) snapRows.missions = missions;
      if (!agentsErr) snapRows.agents = agents || [];
      /* The live roster's own cap + 1 read, so `agents_truncated` measures
       * whether LIVE employees were cut — archived rows no longer compete. */
      if (agentsProbe !== undefined) snapRows.probes = { ...(snapRows.probes || {}), agents: agentsProbe };
      if (!objectivesErr) snapRows.objectives = objectives || [];
      if (!environmentsErr) snapRows.environments = environments || [];
      if (!approvalsErr) snapRows.approvals = approvalRowsRaw || [];
      if (!policiesErr) snapRows.policies = policyRows;
      if (!policiesErr) snapRows.probes = { ...(snapRows.probes || {}), policies: policiesProbe };
      if (!verdictsErr) snapRows.verdicts = verdictRows;
      /* The verdicts read's own cap + 1, so a cut read is measured, not guessed. */
      if (!verdictsErr) snapRows.probes = { ...(snapRows.probes || {}), verdicts: verdictsProbe };
      const snap = buildOsBriefSnapshot(snapRows);

      // Gmail is not on Edge. Scan refuses an inbox; never default an empty messages array.
      const gmailScan = gmailInboxScan({ onTip: false });
      const gmail = {
        on_tip: false,
        omitted: true as const,
        reason: gmailScan.omitted ? gmailScan.reason : "not_on_tip",
        status: 503 as const,
        error: gmailScan.omitted ? gmailScan.error : "Gmail OAuth is not on Edge",
      };
      const cxOps = customerOpsForOs(
        casesErr
          ? { casesError: casesErr }
          : { cases: caseRows || [] },
      );
      const customer_ops = cxOps.omitted
        ? { omitted: true as const, reason: cxOps.reason }
        : cxOps.customer_ops;
      const cxCases = !cxOps.omitted ? { cases: cxOps.customer_ops.cases } : {};

      const needsYouN = !approvalsErr && "items" in judgment && Array.isArray(judgment.items)
        ? judgment.items.length
        : null;
      const openCut = !approvalsErr && openApprovalsTruncated;
      const headlinePrimary = needsYouN
        ? `${openCut ? "At least " : ""}${needsYouN} decision${needsYouN === 1 ? "" : "s"} need you`
        : openCut
        ? "Unknown — more open approvals than one read holds"
        : liveObjectives
          ? `${liveObjectives} open objective${liveObjectives === 1 ? "" : "s"}`
          : (approvalsErr || objectivesErr || askedObjectivesErr)
            ? "Unknown — Needs You or objectives did not load"
            : "Company is linked on Supabase";

      const brief = {
        management,
        organization_running: state === "live",
        headline: {
          primary: headlinePrimary,
        },
        judgment,
        judgment_source,
        /* Counted over the WINDOWED set now, which is the whole point: "N
         * completed" answered a different question from the one the caller
         * asked whenever `window_hours` was on the wire. `brief.window` below
         * says which question was answered, so no renderer has to assume. */
        ...(!missionsErr ? { stats: briefStatsFromMissions(missions) } : {}),
        window: {
          hours: windowHours,
          since: windowSince,
          applied: windowSince != null,
        },
        gmail,
        customer_ops,
        ...cxCases,
        ...(latestDeliberation ? { brain: latestDeliberation } : {}),
        ...(snap.memory ? { memory: snap.memory } : {}),
        ...(snap.policies ? { policies: snap.policies } : {}),
        ...(snap.departments ? { departments: snap.departments } : {}),
        ...(snap.headcount_source
          ? { headcount: snap.headcount, headcount_source: snap.headcount_source }
          : {}),
        ...(snap.mission_cards ? { mission_cards: snap.mission_cards } : {}),
      };
      if (action === "founder_query") {
        const query = String(body.query || "").trim();
        if (!query) return json({ error: "query is required" }, 400);
        const result = answerFounderQueryEdge(query, {
          management,
          judgment,
          judgment_source,
          headcount: snap.headcount,
          headcount_source: snap.headcount_source,
          roster_truncated: (snap.data_limits as Record<string, unknown> | undefined)?.agents_truncated === true,
          departments: snap.departments as FounderQueryCtx["departments"],
          ...(!objectivesErr ? { objectives: objectives || [] } : {}),
          mission_cards: snap.mission_cards as FounderQueryCtx["mission_cards"],
          memory: snap.memory,
          brain: latestDeliberation,
        });
        return json({
          ok: true,
          query,
          mode: "query",
          answer: result.answer,
          citations: result.citations,
          data_limits: snap.data_limits || null,
          window: brief.window,
          platform: "supabase",
        });
      }
      if (action === "brief") {
        return json({
          ok: true,
          brief,
          data_limits: snap.data_limits || null,
          window: brief.window,
          platform: "supabase",
        });
      }
      return json({
        ok: true,
        workspace_id: workspaceId,
        workspace: publicWorkspaceRow(row),
        plan: planOf(row),
        management,
        brief,
        ...(!agentsErr
          ? {
            ...("team" in snap ? { team: snap.team } : {}),
            ...("hired" in snap ? { hired: snap.hired } : {}),
            agents: agents || [],
          }
          : {}),
        headcount: snap.headcount,
        headcount_source: snap.headcount_source,
        /* The windowed list, because this is the array the mission screens
         * render. `missionsLoaded` never leaves this handler — it exists so the
         * in-flight count and the Needs You subtitles keep telling the truth
         * about work older than the window. */
        ...(!missionsErr ? { missions } : {}),
        window: brief.window,
        ...(!objectivesErr ? { objectives: objectives || [] } : {}),
        judgment,
        judgment_source,
        ...(!environmentsErr ? { environments: environments || [] } : {}),
        gmail,
        customer_ops,
        ...cxCases,
        ...(latestDeliberation ? { brain: latestDeliberation } : {}),
        ...(snap.memory ? { memory: snap.memory } : {}),
        ...(snap.policies ? { policies: snap.policies } : {}),
        ...(snap.departments ? { departments: snap.departments } : {}),
        ...(snap.mission_cards ? { mission_cards: snap.mission_cards } : {}),
        data_limits: snap.data_limits || null,
        platform: "supabase",
      });
    }

    if (action === "create_policy") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const shaped = normalizePolicy(body);
      if (!shaped.ok) return json({ error: shaped.error }, 400);
      const { data: row, error: polErr } = await sr.from("policies").insert({
        workspace_id: workspaceId,
        schema: shaped.policy.schema,
        kind: shaped.policy.kind,
        params: shaped.policy.params,
        note: shaped.policy.note,
        status: shaped.policy.status,
        created_by: email,
        owner_email: workspace.owner_email || email,
        workspace_member_emails: members,
        acl_epoch: Number(workspace.acl_epoch) || 0,
      }).select("*").maybeSingle();
      if (isMissingPoliciesRelation(polErr)) {
        return json({ error: "Policy table is not deployed yet" }, 503);
      }
      if (polErr || !row) {
        return json({ ...internalError(action, polErr, "create_policy failed") }, 500);
      }
      return json({
        ok: true,
        policy: { ...row, description: describePolicy(row) },
        next: "The company will apply this on the next tick. It can only make it ask you more often.",
      });
    }

    /* SUPPORT CASES (Company OS stage 1). A customer writes, a case opens, the
     * support employee drafts, a check that is not the drafter reads the
     * draft, the founder approves it in Needs You, and the reply leaves
     * through the connector once. The logic is _shared/support-cases-edge.ts;
     * these blocks decide only who may ask. The four that write or send are
     * theirs alone: a machine credential is refused first (as delete_workspace
     * does), then the owner gate, whose list in iam.ts names all four. The
     * five-action CX stub below is untouched and still sends nothing. */
    const supportCtx = (): SupportCtx => ({
      workspaceId,
      email,
      ownerEmail: workspace.owner_email ? String(workspace.owner_email) : null,
      memberEmails: members,
      aclEpoch: Number(workspace.acl_epoch) || 0,
      companyName: workspace.name ? String(workspace.name) : null,
    });
    const browserOwnerOnly = () =>
      json({
        error: "a machine credential cannot act on a customer's case — the founder does this from Company OS",
        reason: "browser_owner_required",
        do: "Sign in as the workspace owner",
      }, 403);

    if (action === "case_list") {
      const scoped = requireScope(auth, "case:read");
      if (!scoped.ok) return json({ error: scoped.error, reason: scoped.reason }, scoped.status);
      const out = await caseList(sr, supportCtx(), { case_id: String(body.case_id || "") });
      return json(out.body, out.status);
    }

    if (action === "case_intake") {
      if (auth.mode !== "user_jwt") return browserOwnerOnly();
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const out = await caseIntake(sr, supportCtx(), {
        source: body.source,
        customer_email: body.customer_email,
        customer_name: body.customer_name,
        subject: body.subject,
        body: body.body,
        channel: body.channel,
      });
      return json(out.body, out.status);
    }

    if (action === "case_draft") {
      if (auth.mode !== "user_jwt") return browserOwnerOnly();
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const out = await caseDraft(sr, supportCtx(), {
        case_id: String(body.case_id || ""),
        body: body.body,
      });
      return json(out.body, out.status);
    }

    if (action === "case_send_approved") {
      if (auth.mode !== "user_jwt") return browserOwnerOnly();
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const out = await caseSendApproved(sr, supportCtx(), {
        case_id: String(body.case_id || ""),
        draft_id: String(body.draft_id || ""),
      });
      return json(out.body, out.status);
    }

    if (action === "case_close") {
      if (auth.mode !== "user_jwt") return browserOwnerOnly();
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const out = await caseClose(sr, supportCtx(), {
        case_id: String(body.case_id || ""),
        note: body.note,
      });
      return json(out.body, out.status);
    }

    if (
      action === "sync_gmail_cases"
      || action === "approve_case_reply"
      || action === "send_case_reply"
      || action === "spawn_case_mission"
      || action === "close_case"
    ) {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      if (action === "send_case_reply" || action === "approve_case_reply") {
        const gated = gateSendMail({
          caseId: String(body.case_id || ""),
          judgment: body.judgment && typeof body.judgment === "object" ? body.judgment : null,
        });
        if (!gated.ok) {
          return json({
            error: gated.error,
            reason: gated.reason,
            sent: false,
          }, gated.status);
        }
      }
      const scan = gmailInboxScan({ onTip: false });
      /* NARROWED, not asserted. `GmailInboxResult` is a discriminated union and
       * only the omitted arm carries `error`/`reason`/`status`; reading them off
       * the union was three of this file's eight type errors. It happened to
       * work because `onTip: false` can only produce the omitted arm — but that
       * is a fact about this call, not about the type, and the day someone
       * passes a real `onTip` this would have shipped `error: undefined,
       * reason: undefined` with `json(..., undefined)` for a status.
       *
       * The `else` cannot be reached today. It is here so that if it ever is,
       * it says something true instead of a row of undefineds. */
      if (scan.omitted) {
        return json({
          error: scan.error,
          reason: scan.reason,
          sent: false,
          hint: "Gmail OAuth + CX cases are not on Supabase tip yet. No inbox scan. No mail is sent.",
        }, scan.status);
      }
      return json({
        error: "inbox scan returned messages on a plane that cannot send",
        reason: "unexpected_inbox_load",
        sent: false,
        hint: "gmailInboxScan was called with onTip:false and did not omit — the caller and the scanner disagree.",
      }, 500);
    }

    if (action === "mission_detail") {
      const missionId = String(body.mission_id || "").trim();
      if (!missionId) return json({ error: "mission_id is required" }, 400);
      const mr = await readRow(sr.from("missions").select("*")
        .eq("id", missionId).eq("workspace_id", workspaceId).maybeSingle());
      if (mr.error) {
        return json(readRefusal({ reason: "mission_read_failed", fault: mr.error,
          sentence: "This mission could not be read — try again." }), 500);
      }
      const mission = mr.row;
      if (!mission) return json({ error: "mission not found" }, 404);
      const { data: verdicts, error: verdictsErr } = await sr
        .from("verdicts")
        .select("*")
        .eq("mission_id", missionId)
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(20);
      /* THE ERROR THIS READ USED TO DROP, AND WHY DROPPING IT BECAME FATAL.
       *
       * This explanation sits BELOW the query on purpose, and must stay there:
       * `supabase/test/device-pair-plane.test.mjs` proves the verdicts read is
       * scoped to `workspace_id` by slicing 900 characters from
       * `action === "mission_detail"`, and prose above the query pushes the
       * query out of that window and turns an RLS guard red. A comment is not
       * worth blinding a tenancy check.
       *
       * It was `const { data: verdicts } = await sr...` — no `error` — and that
       * was survivable while `verdict: null` said nothing in particular. It
       * stopped being survivable the moment UNVERIFIED was DERIVED from that
       * null (below): from then on a transient PostgREST failure produced
       * `verdicts === null`, then `verdict === null`, then UNVERIFIED, then the
       * customer-facing sentence "This mission closed with no verdict on
       * record. Nothing graded it, so nothing here says it worked" — over a
       * mission that may have PASSED. A read that FAILED and a read that found
       * NOTHING are different facts and must never render alike (§38). The
       * steps read below already had this right; this is the same rule applied
       * to the read the whole surface turns on.
       *
       * `verdict` stays null in both cases, because there is no third value a
       * row-shaped field can take — which is exactly why the distinction is
       * carried by `verdict_state_source` and `verdicts_loaded` instead.
       * Nothing may read `verdict === null` alone and conclude anything. */
      const verdictsLoaded = !verdictsErr;
      const verdict = verdictsLoaded ? (verdicts?.[0] || null) : null;

      /* THE LEFT JOIN THE MISSION PAGE COULD NOT SEE, AND THE EVIDENCE BEHIND IT.
       *
       * `verdict: null` was already on the wire and said nothing in particular:
       * a mission nobody graded rendered as a mission with a blank pill, which
       * reads exactly like a mission still being graded. `report/index.ts:859`
       * has always told the API caller the right sentence — "close is the
       * worker's report — PASS requires a Verdict row" — and the customer never
       * saw it. `verdict_state` is that sentence, derived from the absence
       * itself and never from a row: nothing writes UNVERIFIED and nothing may
       * (migration 20260830093000). Deriving it from absence is also what made
       * the dropped `error` above fatal, and the fix is above rather than here:
       * only a MEASURED absence may derive UNVERIFIED.
       *
       * `verdict_evidence` reads out the five columns that migration added, and
       * carries their two standing rules unbroken: a NULL `self_critique_path`
       * is ABSENT-which-is-data and never a FAIL — provable here by the fact
       * that `missionVerdictState` is computed from `passed`/`unbound` alone and
       * never sees the critique — and a missing `attempt_cost.usd` is UNKNOWN
       * and never 0, because a subscription customer has no metered dollars to
       * report. `verdictEvidence` returns null when there is no row at all,
       * rather than an object of nulls that would imply a row was read.
       *
       * The third argument is the read itself. Without it this call cannot tell
       * "the LEFT JOIN found nothing" from "the LEFT JOIN did not happen", and
       * would report the first when the second is true — see the comment above
       * the query. `{ ok: false }` yields `UNKNOWN` / `unreadable` /
       * `verdict_read_failed`, which is ignorance of a grade and never a grade. */
      const verdictState = missionVerdictState(
        mission as Record<string, unknown>,
        verdict as Record<string, unknown> | null,
        { ok: verdictsLoaded },
      );
      const verdictEvidenceOut = verdictEvidence(verdict as Record<string, unknown> | null);

      /* THE EVIDENCE THE FOUNDER IS ALLOWED TO WATCH.
       *
       * `morning` pushes ledger events into `mission_steps` every 12s while the
       * agent works (morning/lib/run.js syncDelta), each with a real title and
       * detail. Three finished renderers already draw a step timeline from
       * `detail.steps` — MissionDetailView, EmployeeDetailView and the evidence
       * rail — and until 2026-08-16 this handler never selected the table, so
       * all three showed "No Runtime steps recorded yet" one hundred per cent of
       * the time in production. It looked alive only in local preview, where
       * `src/lib/dev-client.js` returns steps the real plane did not, which is
       * why it went unnoticed. The shape below is that client's, deliberately.
       *
       * Ordered by `seq` (monotonic per mission, assigned in report/index.ts) —
       * never by created_at, which ties when a sync lands several at once.
       * Capped: a long mission can produce thousands and the renderers show the
       * last handful. `steps_truncated` says so rather than silently implying
       * the mission was short (§38).
       *
       * THE NEWEST END, NOT THE OLDEST. This read was seq ascending, so on a
       * 405-step mission it kept steps 1..400: `card.last_step` was step 400
       * and the close/verify tail the renderers show never reached the page
       * (audit F58). Read newest first and handed on in ledger order — the
       * move `verify/index.ts` made for the same reason — so a cut drops the
       * OLDEST steps and `last_step` is the mission's real last step. */
      const STEP_LIMIT = 400;
      const { data: stepRows, error: stepsErr } = await sr
        .from("mission_steps")
        .select("id, seq, kind, title, detail, payload, created_at")
        .eq("mission_id", missionId)
        .eq("workspace_id", workspaceId)
        .order("seq", { ascending: false })
        .limit(STEP_LIMIT + 1);
      /* A failed read is UNKNOWN, not "no evidence". Returning [] here would
       * render an empty timeline that reads exactly like a mission which did
       * nothing — the §38 failure this whole surface exists to avoid. */
      const stepsLoaded = !stepsErr;
      const allSteps = stepsErr ? [] : (stepRows || []);
      const steps = allSteps.slice(0, STEP_LIMIT).reverse();
      const last = steps.length ? steps[steps.length - 1] : null;

      const APPROVAL_LIMIT = 200;
      const approvalsRead = await readRows(sr
        .from("approvals")
        .select("id, mission_id, objective_id, answered, answered_by, kind, risk, created_at")
        .eq("mission_id", missionId)
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(APPROVAL_LIMIT + 1));
      /* THE MISSION'S OWN QUESTIONS — criterion 18, shown per mission.
       *
       * The mission page has printed `detail.approvals` since it was written,
       * and until 2026-10-04 this handler never selected the table, so on the
       * plane that list was empty one hundred per cent of the time — the
       * steps read's story above, repeated. The page now prints a count of
       * answered questions from this read, so the read reports itself in the
       * same vocabulary as steps and verdicts: `approvals: null` with
       * `approvals_loaded: false` when it FAILED (never `[]`), and
       * `approvals_truncated` when the cap cut it, so the page says "at
       * least" rather than implying the mission asked less than it did.
       *
       * Scoped by `mission_id` AND `workspace_id`: an objective-scoped row has
       * no `mission_id` and is not this mission's, and another company's row
       * naming this id is not this company's. `answered_by` is carried
       * verbatim — human, twin and policy are different answerers, and a row
       * that names none stays null rather than becoming a person.
       *
       * Newest first, like the steps read, so a cut drops the OLDEST
       * questions. A failure here does not refuse the page: the mission, its
       * verdict and its steps are still true without it. */
      const approvalsLoaded = !approvalsRead.error;
      const approvalRows = approvalsRead.rows;

      /* THEIR DRAFT PULL REQUEST'S OUTCOME travels only when the user asked — on the
       * row this page reads and at the top level alike (see below). */
      const draftPrAsked = mission.draft_pr === true;
      const draftPrOutcome = draftPrAsked && mission.draft_pr_outcome
        && typeof mission.draft_pr_outcome === "object" ? mission.draft_pr_outcome : null;

      return json({
        ok: true,
        mission: { ...mission, draft_pr_outcome: draftPrOutcome },
        verdict,
        verdict_state: verdictState.state,
        verdict_state_source: verdictState.state_source,
        verdict_state_reason: verdictState.state_reason,
        verdict_present: verdictState.verdict_present,
        loop_failed: verdictState.loop_failed,
        verdict_evidence: verdictEvidenceOut,
        /* THEIR DRAFT PULL REQUEST — what the user asked and what the worker reported
         * (`missions.draft_pr` / `draft_pr_outcome`, report/index.ts steps).
         * Read off this workspace's own row, so another company never reaches
         * it. The outcome travels only when the user asked: a row that did not ask
         * says nothing, whatever the column holds (its CHECK already forbids
         * that). `null` beside `draft_pr: true` is "no outcome reported yet". */
        draft_pr: draftPrAsked,
        draft_pr_outcome: draftPrOutcome,
        steps: stepsLoaded ? steps : null,
        steps_loaded: stepsLoaded,
        steps_error: stepsErr ? internalError(action, stepsErr, "the steps could not be read").error : null,
        steps_truncated: allSteps.length > STEP_LIMIT,
        card: {
          status: mission.status,
          // Null, never 0, when the read failed: see above.
          step_count: stepsLoaded ? steps.length : null,
          last_step: last ? { title: last.title, kind: last.kind, at: last.created_at, seq: last.seq } : null,
          /* Carried on the card too, because `missionSummary` prefers cards and
           * MissionDetailView derives its pill from whichever it is given. Two
           * places holding one derivation is exactly the drift this repo pays
           * for elsewhere, so both read the same function — never two rules. */
          verdict_state: verdictState.state,
          verdict_state_source: verdictState.state_source,
          /* The card carries the read's own status, for the same reason
           * `step_count` above goes null rather than 0: a reader holding only
           * the card must still be able to tell absence from ignorance. */
          verdicts_loaded: verdictsLoaded,
        },
        /* THE READ, REPORTED — in the vocabulary the steps read beside it
         * already uses: `<thing>_loaded` and `<thing>_error`.
         *
         * `verdicts_loaded` was a NUMBER here until 2026-08-30 (`(verdicts ||
         * []).length`), nothing consumed it, and a number is the wrong shape
         * for this question twice over: `0` is falsy, so `if
         * (!detail.verdicts_loaded)` read "the read failed" over a mission that
         * was simply never graded — the very conflation this payload now
         * exists to prevent. It is a boolean now, matching `steps_loaded`
         * beside it, and the count moved to `verdicts_count`, which is null
         * rather than 0 when there was no read to count.
         *
         * NOT the same field as `data_limits.verdicts_loaded` in the `os`
         * brief (`_shared/os-brief-edge.ts`), which is a row count and stays
         * one. Different payloads, and they must not be harmonised into one
         * meaning. */
        verdicts_loaded: verdictsLoaded,
        verdicts_error: verdictsErr ? internalError(action, verdictsErr, "the verdicts could not be read").error : null,
        verdicts_count: verdictsLoaded ? (verdicts || []).length : null,
        approvals: Array.isArray(approvalRows) ? approvalRows.slice(0, APPROVAL_LIMIT) : null,
        approvals_loaded: approvalsLoaded,
        approvals_error: approvalsRead.error
          ? internalError(action, approvalsRead.error, "the questions could not be read").error
          : null,
        approvals_truncated: approvalRows ? approvalRows.length > APPROVAL_LIMIT : null,
      });
    }

    if (action === "retire_policy") {
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const policyId = String(body.policy_id || "").trim();
      if (!policyId) return json({ error: "policy_id is required" }, 400);
      const { data: row, error: loadErr } = await sr
        .from("policies")
        .select("*")
        .eq("id", policyId)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (isMissingPoliciesRelation(loadErr)) {
        return json({ error: "Policy table is not deployed yet" }, 503);
      }
      if (loadErr) return json({ ...internalError(action, loadErr) }, 500);
      if (!row) return json({ error: "policy not found" }, 404);
      /* CAS on status, as skill_retire: a second retire keeps the first
       * retired_at — the moment the rule stopped holding work. */
      if (String(row.status || "active") !== "active") {
        return json({ ok: true, policy: row, already_retired: true });
      }
      const now = new Date().toISOString();
      const { data: updated, error: updErr } = await sr.from("policies").update({
        status: "retired",
        retired_at: now,
        updated_at: now,
      }).eq("status", "active").eq("id", policyId).eq("workspace_id", workspaceId).select("*").maybeSingle();
      if (updErr) {
        return json({ ...internalError(action, updErr, "retire_policy failed") }, 500);
      }
      if (!updated) {
        // Lost the race to another retire: answer with the row it wrote.
        const raced = await readRow(sr.from("policies").select("*")
          .eq("id", policyId).eq("workspace_id", workspaceId).maybeSingle());
        if (raced.error || !raced.row) {
          return json({ ...internalError(action, raced.error, "retire_policy failed") }, 500);
        }
        return json({ ok: true, policy: raced.row, already_retired: true });
      }
      return json({ ok: true, policy: updated });
    }

    /* ── THE FOUNDER RULES ON ONE PIECE OF WORK ────────────────────────────
     *
     * `20260830120000_a_model_generated_row_cannot_become_a_founder_ruling.sql`
     * ends with: "Nothing writes these rows yet — the handler is `edge-hand`'s".
     * These two actions are that handler. Measured 2026-09-03, before them,
     * nothing anywhere in `supabase/functions/`, `src/` or `morning/` named the
     * table: with RLS denying `anon` and `authenticated` outright, the only way
     * to put a row in the company's most valuable table was raw service-role SQL
     * at the founder's own terminal.
     *
     * `founder_rulings` — read their corpus, newest first, capped.
     * `founder_ruling`  — record one decision. Append-only; the table refuses
     *                     UPDATE by trigger, so changing their mind is a new row
     *                     and the latest ruling for a subject wins.
     */
    if (action === "founder_rulings") {
      const iam = requireOwner(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const { data: ruledRows, error: rulingsErr } = await sr
        .from("founder_rulings")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(RULINGS_LIST_CAP);
      if (rulingsErr) {
        /* ABSENT IS NOT EMPTY. A missing table answers an empty list AND says
         * why — a page rendering "no rulings yet" over a table that does not
         * exist would report an unbuilt corpus as an unused one. */
        if (isMissingFounderRulingsRelation(rulingsErr)) {
          return json({
            ok: true,
            rulings: [],
            capped: false,
            relation_missing: true,
            note:
              "The rulings table is not on this project yet — the migration is "
              + "written and has not been pushed. Nothing has been lost; nothing "
              + "has been recorded either.",
          });
        }
        return json({ ...internalError(action, rulingsErr) }, 500);
      }
      const rulings = ruledRows || [];
      return json({
        ok: true,
        rulings: rulings.map((row) => publicFounderRulingRow(row)),
        relation_missing: false,
        /* A cap that bit is said out loud. A page of fifty rendered as "that is
         * all of them" is the same lie as an unmeasured number. */
        capped: rulings.length >= RULINGS_LIST_CAP,
      });
    }

    if (action === "founder_ruling") {
      /* A RULING IS A HUMAN ACT, AND THIS IS WHERE THAT IS TRUE OR NOT.
       *
       * The migration's own honest gap: "The Edge runs under `service_role` and
       * the database cannot see where a handler got a uuid. A handler that takes
       * `ruled_by` from the verified JWT is correct; one that takes it from the
       * request body is a forgery surface."
       *
       * So the principal must be a REAL Supabase session. `resolveAuth` sets
       * `userId` only after `sr.auth.getUser(bearer)` has verified the token
       * against Supabase Auth — it is not read from a header, a claim or the
       * body, and no `Bearer stwin_…` / `stsa_…` path sets it at all. A machine
       * credential therefore cannot reach the insert, which is the same shape as
       * `revoke_cli_token` above and the mirror of `requireMachineCredential`.
       *
       * The database says the same thing from the other side and does not take
       * this handler's word for it: `founder_rulings_guard()` refuses any
       * `ruled_by` that is not an `auth.users` row belonging to this workspace. */
      if (auth.mode !== "user_jwt") {
        return json({
          error:
            "a machine credential cannot record a founder ruling — a ruling is a "
            + "human decision, and a service token has no account to attribute it to",
          reason: "browser_owner_required",
          do: "Sign in as the workspace owner and rule from Company OS",
        }, 403);
      }
      const iam = requireOwnerMutation(auth, action, workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
      const ruledBy = String(auth.userId || "").trim();
      if (!ruledBy) {
        /* Belt and braces, and it fails CLOSED. If `resolveAuth` ever hands back
         * a `user_jwt` with no id, the write must not proceed under a guessed
         * one — the whole table is worthless the first time a row is attributed
         * to nobody. */
        return json({
          error: "this session has no account id, so a ruling cannot be attributed",
          reason: "browser_owner_required",
          do: "Sign out and sign in again, then rule",
        }, 403);
      }

      /* REFUSED BY NAME, NOT DROPPED. `session-learnings.ts` refuses a payload
       * that CLAIMS a standing rather than silently rewriting it, because a
       * handler that quietly corrects a forged field tells the forger it worked.
       * Same rule, applied to the field the migration calls a forgery surface. */
      const claimed = claimedServerOwnedField(body);
      if (claimed) {
        return json({
          error:
            `${claimed.field} is not yours to send. It is written from your `
            + "verified session, and a request that names it is refused rather "
            + "than quietly corrected.",
        }, 400);
      }

      const composed = composeFounderRuling(body);
      if (!composed.ok) {
        return json(
          composed.reason
            ? { error: composed.error, reason: composed.reason }
            : { error: composed.error },
          composed.status,
        );
      }

      /* THE SUBJECT MUST BE THIS COMPANY'S. Every foreign key in the table
       * proves only that the row EXISTS — nothing joins the subject to
       * `workspace_id`, so citing another company's verdict from inside this
       * workspace passes every constraint in the migration, and the row could
       * never be corrected because the trigger refuses UPDATE. */
      const subject = subjectReference(composed.row);
      if (subject) {
        const { data: subjectRow, error: subjectErr } = await sr
          .from(subject.table)
          .select("id, workspace_id")
          .eq("id", subject.id)
          .eq("workspace_id", workspaceId)
          .maybeSingle();
        if (subjectErr) {
          if (relationIsMissing(subjectErr, subject.table)) {
            return json({
              error:
                `The ${composed.row.subject_kind} table is not on this project yet, `
                + "so there is nothing to rule on.",
            }, 503);
          }
          return json({ ...internalError(action, subjectErr) }, 500);
        }
        const found = (subjectRow || null) as Record<string, unknown> | null;
        if (!found) {
          return json({
            error: `that ${composed.row.subject_kind} was not found in this workspace`,
          }, 404);
        }
        /* …and then again, by name. The `.eq` above already makes a foreign row
         * invisible; this is the assertion that survives someone simplifying the
         * query, and unlike the 404 path it can be graded without a database. */
        const tenancy = guardRulingSubjectTenancy({ workspaceId, subject: found });
        if (!tenancy.ok) {
          return json({ error: tenancy.error, reason: tenancy.reason }, tenancy.status);
        }
      }

      /* …AND SO MUST ITS PROVENANCE. `mission_id` (a document or skill ruling)
       * is a foreign key too, and it proves only that the mission exists. A row
       * in this company pointing at another company's mission could never be
       * removed — the table is append-only — and the FK (`on delete no action`)
       * would then refuse THAT company's own deletion. A foreign mission and a
       * missing one get the same 404, so this door is no existence oracle. */
      if (composed.row.mission_id) {
        const { data: missionRow, error: missionErr } = await sr
          .from("missions")
          .select("id, workspace_id")
          .eq("id", composed.row.mission_id)
          .eq("workspace_id", workspaceId)
          .maybeSingle();
        if (missionErr) return json({ ...internalError(action, missionErr) }, 500);
        if (!missionRow) {
          return json({ error: "that mission was not found in this workspace" }, 404);
        }
        const tenancy = guardRulingSubjectTenancy({
          workspaceId,
          subject: missionRow as Record<string, unknown>,
        });
        if (!tenancy.ok) {
          return json({ error: tenancy.error, reason: tenancy.reason }, tenancy.status);
        }
      }

      /* THE TWO COLUMNS THE CALLER MAY NOT CHOOSE ARE WRITTEN AFTER THE ROW,
       * NEVER MERGED WITH IT. `composeFounderRuling` has no parameter that could
       * carry either, and they are spread LAST here — the same shape that makes
       * `payload.source: "cloud_claim"` unreachable from the wire one lane over
       * (`report/index.ts` overwrites `source` after spreading the caller's
       * payload). A body field cannot win this assignment. */
      const { data: written, error: ruleErr } = await sr
        .from("founder_rulings")
        .insert({
          ...composed.row,
          workspace_id: workspaceId,
          ruled_by: ruledBy,
        })
        .select("*")
        .maybeSingle();

      if (ruleErr) {
        /* NOT SWALLOWED. The user is at the keyboard, the user has just made a decision,
         * and the user pressed a button: answering ok over a table that took nothing
         * would leave their believing their judgement was recorded when it is
         * nowhere. That is the worst failure this feature has. */
        if (isMissingFounderRulingsRelation(ruleErr)) {
          return json({
            error:
              "The rulings table is not on this project yet, so nothing was "
              + "recorded. The migration is written and has not been pushed.",
            do: "Run `supabase db push` against this project, then rule again",
          }, 503);
        }
        const refusal = rulingStoreRefusal(ruleErr);
        if (refusal) return json({ error: refusal.error }, refusal.status);
        return json({ ...internalError(action, ruleErr, "founder_ruling failed") }, 500);
      }
      if (!written) {
        return json({ error: "the ruling wrote no row" }, 500);
      }

      return json({
        ok: true,
        /* Read back off the write's own result, never echoed from the request —
         * so this response cannot report a ruling the database did not take. */
        ruling: publicFounderRulingRow(written),
        /* WHAT THIS DID AND DID NOT DO, in the same breath as the success. The
         * corpus is an index; the bytes stay on their machine, and no mechanical
         * comparison against it exists yet (docs/PLAN-EMPLOYEES.md §8). */
        next:
          "Recorded. Rulings are append-only — if you change your mind, rule again "
          + "and the latest one for this subject wins.",
      });
    }

    return json({ error: `unknown action: ${action}` }, 400);
  } catch (e) {
    return json({ ...internalError(action, e) }, 500);
  }
}

Deno.serve(logged("workspace", async (req) => {
  return handleWorkspace(req);
}));
