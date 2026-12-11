/**
 * Deterministic presentation helpers for the cursor-grade Company OS.
 * Maps Runtime facts → approved UI labels. Never invents activity.
 *
 * Working (CLI): only when machineMissionUiState says working (lease + evidence).
 * Otherwise use closest truthful label — never manufacture "Working".
 *
 * `employeeState` reads `card.run_state` first. That field is `missionRunState`
 * — the same derivation the mission pill and `stats.running` read — stamped by
 * the producers in `os-brief.js` / `hire-agent.js`. The activity heuristics
 * below survive only for cards from producers that do not stamp it.
 *
 * `missionState` reads the same field, stamped by `buildMissionControl`, and
 * maps it through the same table. It used to keep a private heuristic that
 * arrived at the same answers a different way; that is a second implementation
 * of the judgment, and a second implementation is how one screen ends up
 * saying "Working" while the screen beside it says nobody is on shift.
 *
 * Base44 cutover step 2 (2026-08-30): `departments.js` and `machine-claim.js`
 * now come from their first-class `./` copies, not `base44/shared/`.
 * `customer-ops.js` stays on base44/shared for `ANSWERED_BY_HUMAN` /
 * `MERGED_DUPLICATE` — it is the 1,800-line customer-ops case engine, not a
 * presentation constant; see the cutover-step-2 report.
 */
import { ACTIVITY_LABELS, departmentMeta, parseExecutor } from "./departments.js";
import { ANSWERED_BY_HUMAN, MERGED_DUPLICATE } from "../../base44/shared/customer-ops.js";
import { hiredEmployees, NOT_STAFFED, NOT_MEASURED, UNKNOWN } from "./honest-display.js";
import {
  isCliMission,
  isTerminalMission,
  machineMissionUiState,
  missionRunState,
  RUN_STATE,
  RUN_STATE_LABEL,
} from "./machine-claim.js";
import { VERIFIED_LINE_WORKER_ATTESTED } from "./brief-overnight.js";

/**
 * THE IDENTITY OF ONE MISSION, whichever shape it arrived in.
 *
 * Two shapes reach this client and name it differently. A raw row from the `os`
 * handler's select carries `id` — there is no `mission_id` column on
 * `public.missions`, so no select could produce one. A card from
 * `buildOsBriefSnapshot` carries BOTH, because that producer stamps
 * `mission_id: m.id` with a comment saying it does so "because MissionsView
 * keys and opens rows by it while the raw rows carry only `id`".
 *
 * MissionsView was handed the raw rows and read the card's name, so every row's
 * key, click and owner lookup got `undefined` — and OS.runtime's detail pane is
 * guarded on the id, so clicking a mission replaced the list with nothing.
 *
 * The rule already existed twice, written by hand at the point of use:
 * `missionSummary` in OS.runtime.jsx and `verdictLabels` in
 * objective-presentation.js both accept either name. This is that rule, once.
 *
 * Returns `null`, never the string "undefined" and never an empty string: a
 * caller must be able to tell "no mission" from an id (§38).
 *
 * @param {object|null|undefined} m mission row, mission card, or team card
 * @returns {string|null}
 */
export function missionIdOf(m) {
  for (const v of [m?.mission_id, m?.id]) {
    if (typeof v === "string" && v.trim()) return v;
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

/** Grade words the Brief pill and mission cards share — never RUN/WAIT/QUEUED. */
const GRADE_LABELS = new Set(["PASS", "FAIL", "UNVERIFIED"]);

/**
 * FAILED TO READ must never render as "read, and nobody graded it".
 *
 * `verdict_label` is frozen byte-for-byte (existing suites pin it) and only
 * ever spells three words — it has no fourth word for "the read itself
 * failed", so it says UNVERIFIED whether the verdicts SELECT came back empty
 * or never came back at all. `os-brief-edge.ts` / `workspace/index.ts` (fixed
 * 2026-08-30, `b0e544b`) now stamp the difference beside it:
 * `missionVerdictState` spells a failed read `verdict_state: "UNKNOWN"`,
 * `verdict_state_source: "unreadable"` — never the "absence" a genuinely
 * ungraded mission gets. This is the one place that reads the two together, so
 * every surface stops repeating the `workspace/index.ts` mistake of turning a
 * dropped read into a fact about the mission.
 *
 * Deliberately does NOT consult `verdicts_loaded`: that key was a row COUNT
 * before 2026-08-30, `0` is a measured absence (falsy but not unreadable), and
 * `verdict_state`/`verdict_state_source` already carry the unreadable case on
 * every producer that sets them — so there is nothing this needs `!value` for.
 */
function gradeWord(card) {
  if (card?.verdict_state_source === "unreadable" || card?.verdict_state === "UNKNOWN") {
    return null;
  }
  const raw = card?.verdict_label || card?.label || null;
  return GRADE_LABELS.has(raw) ? raw : null;
}

/**
 * The pair Brief / Overview / Missions / Detail print for one mission.
 * Run word and grade word, from the one derivation — never a second opinion.
 */
export function missionHonestyLine(card) {
  const w = missionHonestyWords(card);
  /* A worker-attested PASS (audit v2 F4) keeps its word and says which PASS
   * it is — the line the producer stamped, never re-derived here. */
  if (w.verified_label === "PASS" && card?.verified_line === VERIFIED_LINE_WORKER_ATTESTED) {
    return `${w.state_label} · ${VERIFIED_LINE_WORKER_ATTESTED}`;
  }
  return w.verified_label ? `${w.state_label} · ${w.verified_label}` : w.state_label;
}

/**
 * IS THE PASS ON THIS MISSION-DETAIL PAYLOAD WORKER-ATTESTED? (audit v2 F4)
 *
 * The browser copy of the plane's one reader rule
 * (`verdictRowIsIndependentlyVerified`, `_shared/verdict-write.ts`), applied to
 * the verdict row `mission_detail` returns: independent only when the row says
 * its verdict came from a distinct credential, or its ledger head was
 * authenticated. No row, no attestation, or any other word is worker-attested —
 * absence is never separation. Callers ask it only beside a PASS.
 */
export function passIsWorkerAttested(detail) {
  const v = detail?.verdict;
  if (!v || typeof v !== "object") return true;
  return !(v.head_authenticated === true || v.attestation === "distinct_credential");
}

/** The note beside a worker-attested PASS pill, on every screen that draws one. */
export const PASS_WORKER_ATTESTED = "worker-attested — nothing shows that a credential separate from the worker's checked this work";

/**
 * THE-COMPANY.md §13 run state → approved employee state key.
 *
 * The producers (`buildTeamView`, `mergeAgentsIntoTeam`) now stamp `run_state`
 * on every card from `missionRunState`. When it is there it decides, and the
 * activity heuristics below are never consulted — they were the second opinion
 * that let a card read Working off `status: "running"` plus "a step was written
 * at some point", in a workspace whose every Environment was offline.
 *
 * Only WORKING may read as working, and only WORKING with a reviewing activity
 * reads as reviewing: both are states in which something is demonstrably in
 * flight, so the distinction is a nuance inside a true statement rather than a
 * claim of its own. No new words — this is §13's own list.
 *
 * COMPLETED is "done", never "waiting". G5 was four screens disagreeing about
 * one mission: Missions/Detail said Waiting while the Brief said PASS and the
 * producer stamped Complete/Done. Mapping a terminal run state to a pending
 * word is the completed→waiting inversion — delete it here, once, for both
 * card kinds.
 *
 * BOTH CARD KINDS COME THROUGH HERE. `missionState` used to keep a second
 * table of its own — `status_label` strings, then `machineMissionUiState`, then
 * a status guess — that mapped the same states to the same words by a different
 * route. Two tables that agree are still two tables, and the one that is never
 * exercised is the one that drifts. A mission card carries no `activity`, so
 * the `reading` clause is inert for it and the `verifying` clause is the whole
 * nuance; nothing else needed splitting.
 *
 * @param {string} run one of RUN_STATE
 * @param {object} card — a team card or a mission card
 * @returns {string|null} display state, or null when this run state maps to none
 */
function stateFromRunState(run, card) {
  switch (run) {
    case RUN_STATE.WORKING:
      return (card.activity === "reading" || String(card.status || "") === "verifying")
        ? "reviewing"
        : "working";
    case RUN_STATE.AWAITING_FOUNDER:
    case RUN_STATE.BLOCKED:
      return "blocked";
    case RUN_STATE.COMPLETED:
      return "done";
    /* 2026-08-31 SWEEP (same class as machine-claim.js / twin.js, one layer
     * over): this switch had no case for RUN_STATE.INCONCLUSIVE, so it fell
     * to `default: return null`, the caller's `if (derived) return derived`
     * skipped it, and a closed-but-ungraded mission kept falling through to
     * the raw-activity heuristics below — which is exactly how "Working"
     * gets said about a mission nobody is touching. Its own state, for the
     * same reason machine-claim.js gives it its own RUN_STATE: not done (it
     * was not graded a success) and not blocked (nothing is blocking it). */
    case RUN_STATE.INCONCLUSIVE:
      return "inconclusive";
    case RUN_STATE.STARTING:
    case RUN_STATE.READY:
      return "waiting";
    // Open work with no worker holding it. §13: "If the worker is offline, the
    // UI must not show it working" — and this card's worker is precisely that.
    case RUN_STATE.STALLED:
      return "offline";
    default:
      return null;
  }
}

/** Runtime activity → approved employee state key. */
export function employeeState(card) {
  if (!card) return "offline";
  if (card.needs_founder || card.activity === "looking-founder") return "blocked";
  const status = String(card.status || "");
  if (status === "failed" || status === "refused") return "blocked";
  // 2026-08-31 SWEEP: a raw status check reads only three terminal words.
  // `inconclusive` is a fourth one, and a card without a stamped `run_state`
  // (older producer) must not fall through this early-return into the
  // activity heuristics further down — that is the literal false-liveness
  // failure this same wave fixed at the RUN_STATE layer.
  if (status === "inconclusive") return "inconclusive";

  // The one derivation, when the producer supplied it.
  if (card.run_state) {
    const derived = stateFromRunState(card.run_state, card);
    if (derived) return derived;
  }

  // CLI / machine missions: prefer authoritative machine UI state when fields exist.
  if (card.source === "cli" || String(card.executor || card.executor_id || "").startsWith("cli://")) {
    const pseudo = {
      status: card.status,
      source: card.source || "cli",
      kind: card.kind,
      lease_holder: card.lease_holder || (card.lease_active ? "active" : null),
      leased_at: card.leased_at || null,
      executor: card.executor || card.executor_id,
    };
    if (isCliMission(pseudo) || card.lease_active != null || card.leased_at || card.kind === "machine_queue") {
      const ui = machineMissionUiState(pseudo, Date.now(), {
        hasEvidence: Boolean(card.has_evidence || card.step_count > 0 || card.last_step),
      });
      if (ui.state === "working") return "working";
      if (ui.state === "starting" || ui.state === "ready") return "waiting";
      if (ui.state === "completed") return "done";
      if (ui.state === "blocked" || ui.state === "failed") return "blocked";
      // 2026-08-31 SWEEP: same fourth state as the two branches above.
      if (ui.state === RUN_STATE.INCONCLUSIVE) return "inconclusive";
    }
  }

  const act = card.activity || "idle";
  // Do not map focused/typing → Working without machine evidence (honesty).
  // "reviewing" is OK for verify steps; running without evidence → waiting.
  if (act === "reading") return "reviewing";
  if (act === "typing" || act === "focused" || act === "walking") {
    if (card.has_evidence || (card.step_count > 0 && card.last_step)) return "working";
    return "waiting";
  }
  if (act === "waiting" || act === "relaxed") return "waiting";
  if (act === "idle") {
    return card.hired && !card.mission_id ? "offline" : "waiting";
  }
  return "waiting";
}

/**
 * DID THIS CARD REPORT A STATE? The one rule, beside the function it guards.
 *
 * `employeeState` above FALLS BACK when a card carries neither `run_state` nor
 * `activity`: a hire with a mission reads "waiting", one without reads
 * "offline". That is every card the Supabase plane's `teamFromAgents` builds,
 * so a hire whose first mission was running read Offline. Nobody measured it.
 *
 * A card reported a state only if it carries `run_state`, `activity` or
 * `needs_founder` — the Brief's `cardReportedState` (DailyBriefView.jsx), held
 * to this one by `test/a-stateless-roster-card-is-not-offline.test.js` over
 * every field combination. People · Chat re-exports it as `chatCardReported`.
 */
export function cardReportedState(card) {
  return Boolean(card && (card.run_state || card.activity || card.needs_founder));
}

/** `employeeState` when the card reported one, otherwise "unknown" (§38). */
export function reportedEmployeeState(card) {
  return cardReportedState(card) ? employeeState(card) : "unknown";
}

/** `missionHonestyLine` when the card reported a state, otherwise Unknown (§38). */
export function reportedRunLine(card) {
  return cardReportedState(card) ? missionHonestyLine(card) : UNKNOWN;
}

/**
 * AgentCharacter activity — derived from honest employeeState only.
 * Never animate "typing/walking" from raw Runtime activity without Working evidence.
 */
export function characterActivity(card) {
  const st = employeeState(card);
  if (st === "working") return "typing";
  if (st === "reviewing") return "reading";
  if (st === "blocked") return "looking-founder";
  if (st === "waiting") return "waiting";
  // 2026-08-31 SWEEP: without this, a closed-but-ungraded mission fell to the
  // default "idle" — "Standing by", the same flattering-default failure mode
  // `stateLabel`'s own "unknown" entry exists to avoid, one function down.
  if (st === "inconclusive") return "waiting";
  return "idle";
}

export function stateLabel(state) {
  return ({
    working: "Working",
    thinking: "Thinking",
    creating: "Creating",
    reviewing: "Reviewing",
    waiting: "Waiting",
    blocked: "Blocked",
    offline: "Offline",
    // Same spelling as RUN_STATE_LABEL[COMPLETED]. A terminal mission is Done,
    // not Waiting — the G5 inversion lived one layer above this table.
    done: "Done",
    // 2026-08-31 SWEEP: without an entry here, "inconclusive" fell to
    // `stateLabelFromActivity`, which has no such key either and defaults to
    // "Standing by" — a calm sentence about a mission that closed ungraded.
    inconclusive: "Inconclusive",
    // Named, so an underivable state renders as the absence it is. Without this
    // entry "unknown" fell through to ACTIVITY_LABELS and came out "Standing
    // by" — a calm, reassuring sentence about a state nobody could determine,
    // which is §38's flattering default exactly.
    unknown: "Unknown",
  })[state] || stateLabelFromActivity(state);
}

function stateLabelFromActivity(act) {
  return ACTIVITY_LABELS[act] || "Standing by";
}

export function displayStateLabel(card) {
  return stateLabel(employeeState(card));
}

export function deptLabel(departmentId) {
  if (!departmentId) return "Unassigned";
  return departmentMeta(departmentId)?.name || departmentId;
}

/**
 * Overview employee glance — hired Agent rows only.
 * Executor-derived cards are not headcount. Zero hires → Not staffed.
 *
 * @param {object[]} team snapshot.team
 * @returns {{ count: number, numberText: string, detail: string, hired: object[] }}
 */
export function overviewEmployeeGlance(team) {
  /* `team` is ABSENT when the agents read failed and an ARRAY when it
   * succeeded — os-brief-edge sets `snap.team` only inside `if (team)`, and
   * sets `headcount_source` in the same block precisely so an absent read is
   * distinguishable from an empty one.
   *
   * Without this branch, one failed SELECT told a founder with a staffed
   * company "Not staffed", and the People screen offered them a Hire button as
   * the next step. Empty and unread are different facts; only one of them is
   * about their company. */
  if (!Array.isArray(team)) {
    return { count: null, numberText: NOT_MEASURED, detail: "Employees could not be read", hired: [] };
  }
  const hired = hiredEmployees(team);
  if (!hired.length) {
    return { count: 0, numberText: NOT_STAFFED, detail: NOT_STAFFED, hired };
  }
  /* COUNT ONLY CARDS THAT REPORTED A STATE. `employeeState` FALLS BACK to
   * "waiting" / "offline" when a card carries neither `run_state` nor
   * `activity` — every card the Supabase plane's `teamFromAgents` builds — so
   * this tile read "0 working · 2 waiting · 0 offline" while a first mission
   * ran. Same rule as the Brief's `cardReportedState` (DailyBriefView.jsx),
   * which is this module's `cardReportedState` above;
   * `test/a-stateless-roster-card-is-not-offline.test.js` pins the result. A
   * card that reported nothing is named Unknown, never folded into a count,
   * and when none reported there is no count to print at all (§38, F122). */
  const reported = hired.filter(cardReportedState);
  const unreported = hired.length - reported.length;
  let detail;
  if (!reported.length) {
    detail = `State ${UNKNOWN} — no employee reported one`;
  } else {
    const working = reported.filter((e) => ["working", "reviewing"].includes(employeeState(e))).length;
    const waiting = reported.filter((e) => employeeState(e) === "waiting" || employeeState(e) === "blocked").length;
    const offline = reported.filter((e) => employeeState(e) === "offline").length;
    detail = `${working} working · ${waiting} waiting · ${offline} offline`;
    if (unreported > 0) detail += ` · ${unreported} ${UNKNOWN}`;
  }
  return {
    count: hired.length,
    numberText: String(hired.length),
    detail,
    hired,
  };
}

/**
 * WHO OWNS A PIECE OF WORK: the employee its row names, never the tool that ran it.
 *
 * Measured 2026-10-29 (COS-E2E, E2): a mission whose `missions.agent_id` was
 * Dana read "Owner: script" and the header UNASSIGNED, and the Needs You card
 * about it offered no "Talk to". Every view guessed the owner by matching
 * `team[].mission_id`, which is only an employee's LATEST mission
 * (`teamFromAgents`), so any older mission of theirs matched nobody. The plane
 * now carries `agent_id` on mission cards and Needs You items; this reads it
 * first and keeps the two older matches only as fallbacks for rows without it.
 *
 * An `agent_id` naming nobody on the roster falls through to the older
 * matches, and with none of them it is `null`: an owner is never invented.
 *
 * @param {object[]|null|undefined} team  snapshot.team
 * @param {{ agentId?: unknown, missionId?: unknown, judgmentItemId?: unknown }} ref
 * @returns {object|null}
 */
export function ownerOfWork(team, { agentId, missionId, judgmentItemId } = {}) {
  const list = Array.isArray(team) ? team.filter((a) => a && typeof a === "object") : [];
  const key = (v) => (v == null ? "" : String(v).trim());
  const aid = key(agentId);
  if (aid) {
    const named = list.find((a) => key(a.agent_id) === aid || key(a.id) === aid);
    if (named) return named;
  }
  const jid = key(judgmentItemId);
  if (jid) {
    const byJudgment = list.find((a) => key(a.judgment_item_id) === jid);
    if (byJudgment) return byJudgment;
  }
  const mid = key(missionId);
  if (mid) {
    const byLatest = list.find((a) => key(a.mission_id) === mid);
    if (byLatest) return byLatest;
  }
  return null;
}

export function executorLabel(card) {
  if (!card) return "—";
  if (card.tool) return card.tool;
  const raw = card.tool_uri || card.executor || card.executor_uri || card.executor_id || "";
  if (!raw) return "—";
  return parseExecutor(raw).name || String(raw);
}

/**
 * NO `agent://` ROLE HAS A RUNNER TODAY. `base44/shared/hire-agent.js`'s own
 * `DEFAULT_EXECUTOR_BY_DEPT` comment says it plainly: "The rest keep agent://
 * too. Nothing runs them." Only `cli://` executors reach a real worker
 * (`morning`, on a linked Mac) — and even that path is not one a customer can
 * complete yet (`morning`/`stwin` are private/UNLICENSED, unpublished; see
 * `ConnectWorkspacePreview.jsx`'s own "there is no installer for it yet").
 *
 * This label used to answer the founder's "Runs on" question with
 * "SessionTwin" for every `agent://` role — a claim that something executes
 * the mission when nothing does (§38 No Fiction). It does not say that for
 * `social://` executors either: the disarmed pg_cron social publisher
 * (`supabase/migrations/20260822120000_pg_cron_social_publish.sql`: "NOT
 * APPLIED. DISARMED BY DEFAULT.") is not a runner and must not become one by
 * accident of a broader prefix check — this only ever matches `agent://`.
 *
 * A bare refusal is a dead end on the founder's own card, so it is paired
 * with the one real next step the product has today: Setup's Connect-a-Mac
 * flow, whose own screen (`ConnectWorkspacePreview.jsx:401-411`) already
 * tells their honestly what that can and cannot do.
 */
export const NO_RUNNER_LABEL = "No runner on SessionTwin — connect a machine";

/** Founder-facing Execution Worker label. */
export function environmentLabel(card) {
  if (!card) return "Not assigned";
  if (card.environment_label) return card.environment_label;
  if (card.environment_status_label === "Offline") return "No linked environment";
  if (card.environment_id) return "Linked machine";
  const uri = String(card.tool_uri || card.executor_uri || card.executor || "");
  if (uri.startsWith("agent://")) return NO_RUNNER_LABEL;
  return "Not assigned";
}

export function relativeTime(iso) {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

/**
 * Mission card state for list UI — A READER OF THE ONE DERIVATION, not a second
 * opinion about it.
 *
 * `buildMissionControl` stamps `run_state` (from `missionRunState`, with the
 * ledger steps this view has never had) and `run_state_source` names the row it
 * came from. This maps that state to a word through `stateFromRunState` — the
 * same table the employee card reads.
 *
 * WHAT THIS REPLACED, and why it had to go even though it was giving right
 * answers: a `status_label` string match, then `machineMissionUiState` recomputed
 * from whatever lease fields happened to survive onto the card, then a status
 * ladder ending in `return "waiting"`. Mission cards were honest by that
 * heuristic on the day it was read — but it was a parallel implementation of
 * "is anybody working on this", which is the precise shape that let the brief
 * say "Organization is idle." above three missions in flight. The heuristic's
 * `status === "verifying" → "reviewing"` was already a live example: it
 * announced review of a mission with nothing in its ledger, on the strength of
 * a column.
 *
 * TWO FALLBACKS, both the same function rather than a guess:
 *   · No stamp — a caller handing us a raw Mission row (the harnesses do; so
 *     does any consumer of the API that has not been through the producer).
 *     `missionRunState` is exactly the function for that input, so it is asked
 *     directly. A card that reached us with no `run_state` gets a derivation,
 *     not a status ladder.
 *   · A TERMINAL status the stamp cannot have seen. `MissionDetailView` merges
 *     a card built from one snapshot with a `status` refetched later, so the
 *     stamp can predate the mission stopping. Terminal status is a fact about
 *     the row and `missionRunState` settles it from the status alone — needing
 *     no lease, no steps — so re-deriving is both safe and correct there.
 *
 * A run state with no word maps to "unknown", never to "waiting" (§38: unknown
 * is UNKNOWN, and "waiting" is a claim that something is expected).
 */
export function missionState(m) {
  if (!m) return "unknown";
  if (m.needs_founder) return "blocked";
  const run = (m.run_state && !isTerminalMission(m))
    ? m.run_state
    : missionRunState(m, [], Date.now());
  return stateFromRunState(run, m) || "unknown";
}

/**
 * THE WORDS ONE MISSION OWNS — run + grade — so Brief / Overview / Missions /
 * Detail cannot invent a second pair.
 *
 * Producers stamp `run_state` and (for completed work) `verified` /
 * `verdict_label` from `missionVerdict` / `highlightKind`. This is a reader:
 * it never grades from `status === "completed"` and never maps a terminal row
 * to Waiting. Surfaces that already render through `missionState` /
 * `stateLabel` get the run half; the verified half is the same label the Brief
 * pill prints.
 *
 * @param {object} card mission control card, brief highlight, or team card
 * @returns {{
 *   run_state: string,
 *   run_label: string,
 *   state: string,
 *   state_label: string,
 *   verified: boolean|null,
 *   verified_label: string|null,
 * }}
 */
export function missionHonestyWords(card) {
  if (!card) {
    return {
      run_state: RUN_STATE.UNKNOWN,
      run_label: RUN_STATE_LABEL[RUN_STATE.UNKNOWN] || "Unknown",
      state: "unknown",
      state_label: "Unknown",
      verified: null,
      verified_label: null,
    };
  }
  const state = missionState(card);
  const run = card.run_state
    || (isTerminalMission(card) ? missionRunState(card, [], Date.now()) : null)
    || RUN_STATE.UNKNOWN;
  const verified_label = gradeWord(card);
  let verified = null;
  if (verified_label != null && Object.prototype.hasOwnProperty.call(card, "verified")) {
    verified = card.verified;
  } else if (verified_label === "PASS") {
    const loopFailed = ["failed", "cancelled"].includes(String(card.status || "").toLowerCase());
    verified = loopFailed ? false : true;
  } else if (verified_label === "FAIL") verified = false;
  return {
    run_state: run,
    run_label: RUN_STATE_LABEL[run] || stateLabel(state),
    state,
    state_label: stateLabel(state),
    verified: verified_label != null ? verified : null,
    verified_label,
  };
}

/**
 * What a closed case may claim on screen, and what made it true.
 *
 * The employee card was just made to stop asserting five adjectives about work
 * nobody had measured; a case row is the same hazard with a customer on the
 * other end of it. So this is the ONE derivation for a case's resolution, and
 * like `run_state` it returns the field it read (`source`) — a badge that cannot
 * name what made it so does not get to make the claim.
 *
 * THE WORD THIS FUNCTION WILL NOT SAY IS "VERIFIED".
 * `closeCase` writes `closed_reason: answered_by_human` because OAuth here holds
 * `gmail.readonly` and no `messages/send` path exists in the repository — so
 * "answered" is a fact the FOUNDER asserts about a reply the user sent themselves, not
 * one this system observed. `docs/DIRECTION-2026-08-10.md` settled the general
 * rule when approve and deny once produced byte-identical behaviour: a founder
 * tapping a button is not an independent verifier, which is why approving an
 * `unverified_close` explicitly does not mean "call it done". A case badge
 * reading "Verified" or "Done" off their own click would re-make that mistake
 * with a customer's unanswered email inside it.
 *
 * `merged_duplicate` is deliberately NOT a resolution. `isRealClosure` already
 * excludes it from `stats.resolved` server-side, because a merged row is not a
 * customer who was answered; the surface must not promote it either.
 *
 * A terminal case that names no closer is UNKNOWN (§38) — never "Resolved" on
 * the strength of a status column alone. That row is exactly what a half-written
 * close looks like, and it renders with the hollow dot `.st.unknown` draws.
 *
 * @param {object} c a case row
 * @returns {{state:string,label:string,source:string|null,closedBy:string|null}}
 */
export function caseResolution(c) {
  if (!c) return { state: "unknown", label: "Unknown", source: null, closedBy: null };
  const status = String(c.status || "");
  if (!["resolved", "closed"].includes(status)) {
    return { state: "open", label: "Open", source: "case.status", closedBy: null };
  }
  const reason = String(c.closed_reason || "");
  if (reason === MERGED_DUPLICATE) {
    return {
      state: "merged",
      label: "Merged duplicate",
      source: "case.closed_reason:merged_duplicate",
      closedBy: null,
    };
  }
  const by = String(c.closed_by || "").trim();
  if (reason === ANSWERED_BY_HUMAN && by) {
    // WHO, always. `closeCase` refuses a close with no closer precisely so this
    // label can never be attributed to "the system".
    return { state: "answered", label: `Answered by ${by}`, source: "case.closed_by", closedBy: by };
  }
  return { state: "unknown", label: "Unknown", source: null, closedBy: null };
}

export function riskFromJudgment(item) {
  const r = String(item?.risk || item?.evidence?.risk || "").toLowerCase();
  if (r === "low" || r === "medium" || r === "high") {
    return r[0].toUpperCase() + r.slice(1);
  }
  if (item?.kind === "customer_case") return "—";
  return "—";
}

/**
 * "Urgent" has to be earned by a signal, never read off a column default.
 *
 * Was `r === "high" || r === "medium"`. But `medium` is not a judgement anyone
 * made: `_shared/judgment.ts` writes `String(a.risk || "medium")` for a row
 * that names no risk, and every escalation producer (super-agent-observe,
 * advance-blocked-judgment, the workspace stall/blocked paths) inserts
 * `risk: "medium"` as a literal. Measured on the live queue: 7 of 7 Needs You
 * items read "Urgent · Risk · Medium", so the pill said nothing — a word that
 * is on every row distinguishes no row.
 *
 * The signals that ARE produced: a customer waiting (customer_case), a worker
 * stuck mid-shift (stuck_worker), and a risk someone raised above the default
 * (`high`, or `critical` if a producer ever writes it). No producer writes an
 * urgent flag or a deadline on a queue item today, so none is read here —
 * reading a field nobody writes would be a check that cannot fire.
 */
export function isUrgentDecision(item) {
  if (!item) return false;
  if (item.kind === "customer_case" || item.kind === "stuck_worker") return true;
  const r = String(item.risk || "").toLowerCase();
  return r === "high" || r === "critical";
}

/**
 * THE-COMPANY.md §17 — the one count of what needs the founder.
 *
 * Reads the Judgment queue and nothing else. `stats.awaiting_you`,
 * `awaiting_approvals`, `items.length` beside a different field, and any
 * alerts tally are not a second opinion: two derivations are how the header
 * says 0 while Overview says 3.
 *
 * `items.length` is the queue the founder can open. `count` is a stamp that
 * can disagree with the list (Daily Brief vs nav). Missing queue → `null`
 * (unknown), never a fabricated all-clear. A stamp without `items` is not
 * a second opinion.
 *
 * @param {object|null|undefined} judgment
 * @returns {number|null}
 */
export function needsYouCount(judgment) {
  if (!judgment || typeof judgment !== "object") return null;
  if (Array.isArray(judgment.items)) return judgment.items.length;
  return null;
}
