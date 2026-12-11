/**
 * Machine claim — cloud → linked morning/stwin.
 *
 * Only missions with kind === "machine_queue" are claimable. Local `morning run`
 * starts (kind unset / other) keep their own lease and are never stolen by watch.
 *
 * SECURITY: Mission RLS lets workspace members read full rows. Therefore the
 * durable `lease_holder` field must NEVER store the raw claim_token — only a
 * keyed digest. The raw token is returned once from the claim API response
 * (service-role path) and held by the worker process.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 2), run by
 * src/lib/os-presentation.js, src/lib/objective-presentation.js and
 * src/components/os/views/OverviewView.jsx. This module imports nothing (by
 * its own design, see `missionRunState` below).
 *
 * It is NOT a verbatim copy of `base44/shared/machine-claim.js`, and the two
 * are not kept in sync by hand. The base44 copy is the frozen base44 plane's
 * (base44/functions/workspace/entry.js, base44/functions/report/entry.js, and
 * most machine-claim suites import it). This copy differs on purpose: it knows
 * the Supabase plane's `inconclusive` terminal status, and its stalled /
 * unclaimable labels say "Mac" where base44 says "worker".
 *
 * What keeps the difference to exactly that is a test, not this comment:
 * test/the-spa-machine-claim-copy-is-graded-against-the-graded-one.test.js
 * runs both copies over one matrix of mission rows and declares every allowed
 * difference by value (audit F125).
 */

export const MACHINE_CLAIM_TTL_MS = 15 * 60 * 1000;
/**
 * How many machine leases one mission gets, ever.
 *
 * Restated here rather than imported because this module imports nothing on
 * purpose (see `missionRunState` — that is what lets every surface reach the
 * same derivation). The literal is enforced in three places and they must
 * agree: `MACHINE_CLAIM_CAP` in supabase/functions/_shared/claim.ts, the
 * `claim_count < 3` in `claim_mission_first`
 * (migrations/20260821170000_bounded_claims.sql), and this one. A test pins all
 * three together, so a fourth copy is a red suite rather than a drift.
 *
 * 3 is measured, not chosen: mission 6dbda619 was claimed and abandoned three
 * consecutive times on 2026-08-21, and that is the count at which retry stopped
 * being recovery and became a loop.
 */
export const MACHINE_CLAIM_CAP = 3;
export const MACHINE_CLAIM_PREFIX = "morning:";
export const MACHINE_QUEUE_KIND = "machine_queue";
/** Prefix marks digests so legacy plaintext holders (pre-fix) still verify. */
export const CLAIM_DIGEST_PREFIX = "claimdig:";

export function isCliMission(mission) {
  return mission?.source === "cli";
}

export function isMachineQueueMission(mission) {
  return isCliMission(mission) && mission?.kind === MACHINE_QUEUE_KIND;
}

/*
 * 2026-08-31 REGRESSION (same class, one layer over): `report/index.ts` began
 * closing an undecided mission as `status: "inconclusive"` — a fourth
 * terminal status the SPA's own copy of this list did not know. Measured
 * before this line existed: `missionRunState` fell through every branch to
 * the lease/evidence logic below and answered `working` / `Working` /
 * `missionIsRunning: true` for a mission that had already closed, ungraded.
 * §38 lists agent activity first — the founder was shown work in progress on
 * a mission nobody was touching. `inconclusive` closes here so every reader
 * of `isTerminalMission` (claimability, the claim seam, run-state) treats it
 * as finished without guessing whether it succeeded.
 */
export function isTerminalMission(mission) {
  return ["completed", "refused", "failed", "inconclusive"].includes(mission.status);
}

export function isClaimDigest(stored) {
  return String(stored || "").startsWith(CLAIM_DIGEST_PREFIX);
}

/** SHA-256 digest of claim token — safe to persist on member-readable Mission rows. */
export async function digestClaimToken(raw) {
  const data = new TextEncoder().encode(`sessiontwin-claim-v1:${String(raw || "")}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${CLAIM_DIGEST_PREFIX}${hex}`;
}

/**
 * Lease still held (fresh leased_at).
 *
 * FAIL CLOSED ON FORWARD CLOCK SKEW. `leased_at` is stamped by the cloud
 * function that granted the claim; every consumer of this predicate — the
 * worker, the browser, another cloud tick — reads it against its own clock. A
 * `leased_at` slightly in the future is therefore an ordinary, benign state on
 * a healthy system. The previous implementation returned `false` for any future
 * stamp (`heldFor < 0`), and `false` here means "expired" — so a second machine
 * could claim a lease whose holder was actively working. A lease we cannot yet
 * reason about must be treated as HELD, not free.
 *
 * SEMANTICS: active while `nowMs < leased_at + ttl`, whatever the sign of the
 * skew. Consequences, deliberately:
 *   - Skew of `s` into the future extends the hold to `s + ttl` from now, then
 *     it expires by itself. Nothing becomes permanently un-reclaimable, because
 *     the expiry is anchored to `leased_at` — a fixed instant — not to `now`.
 *     (Anchoring a skew allowance to `now` was the other candidate rule and is
 *     unsound: the window would slide forward forever and never fire.)
 *   - A deliberately far-future stamp costs availability on that one mission
 *     for `skew + ttl`. That is the correct trade: writing `leased_at` requires
 *     service-role or claim-token access already, and stalling one mission is
 *     strictly cheaper than two machines pushing to the same branch.
 *
 * UNPARSEABLE `leased_at` FAILS THE OTHER WAY — not active, i.e. reclaimable.
 * This is not an inconsistency, it is the same rule applied honestly: fail
 * closed is only safe when the closed state still terminates. NaN has no
 * expiry, so treating it as held would strand the mission forever with no TTL
 * that could ever fire and no in-band recovery. And unlike forward skew, a
 * non-timestamp cannot arise by accident — it needs a writer on the row, and
 * anyone who can write `leased_at` can equally clear `lease_holder`. Refusing
 * to reclaim buys no security there, only deadlock. The stale holder still
 * self-fences: report/entry.js gates its own step writes on leaseIsActive.
 *
 * MISSING `leased_at` (null) is likewise not active — with `lease_holder` null
 * that is simply the unclaimed state, and with a holder set it is a half-
 * written lease that, again, has no clock and so no expiry.
 *
 * A non-finite `nowMs`/`ttlMs` is caller garbage and fails closed (held): a
 * comparison against NaN is false, which would otherwise read as "expired".
 */
export function leaseIsActive(mission, nowMs = Date.now(), ttlMs = MACHINE_CLAIM_TTL_MS) {
  if (!mission?.lease_holder || !mission?.leased_at) return false;
  const leasedAtMs = new Date(mission.leased_at).getTime();
  if (!Number.isFinite(leasedAtMs)) return false;
  if (!Number.isFinite(nowMs) || !Number.isFinite(ttlMs)) return true;
  return nowMs < leasedAtMs + ttlMs;
}

/**
 * Queued for a machine: machine_queue CLI, not terminal, no active lease.
 * Expired leases are reclaimable (crash / disconnect recovery).
 */
export function isClaimableByMachine(mission, nowMs = Date.now(), ttlMs = MACHINE_CLAIM_TTL_MS) {
  if (!isMachineQueueMission(mission)) return false;
  if (isTerminalMission(mission)) return false;
  if (mission.status !== "running") return false;
  if (leaseIsActive(mission, nowMs, ttlMs)) return false;
  return true;
}

/**
 * Same machine renewing / reclaiming its own lease.
 * Digest-only: legacy plaintext lease_holder values are rejected so member-readable
 * Mission rows cannot keep raw tokens as valid claim secrets after upgrade.
 */
export async function claimTokenMatchesStored(stored, claimToken) {
  if (!claimToken || !stored) return false;
  if (!isClaimDigest(stored)) return false;
  const dig = await digestClaimToken(claimToken);
  return dig === stored;
}

/**
 * Sync helper for legacy plaintext holders / fixtures only.
 * Digest-backed leases always return false here — use claimTokenMatchesStored.
 */
export function isSameClaimHolder(mission, claimToken) {
  const stored = mission?.lease_holder;
  if (!claimToken || !stored) return false;
  if (isClaimDigest(stored)) return false;
  return stored === claimToken;
}

/**
 * Normalize owner/name. Exact match only — no suffix tricks.
 * Empty mission.repo → NOT claimable (fail closed). A machine_queue mission
 * without a repo would run in whatever checkout the worker happens to watch.
 *
 * Accepts:
 *   owner/name
 *   https://github.com/owner/name(.git)
 * Rejects multi-segment paths like evil/acme/billing from collapsing to acme/billing.
 */
export function normalizeRepoId(repo) {
  const raw = String(repo || "").trim().toLowerCase().replace(/\.git$/, "");
  if (!raw) return "";
  const host = raw.match(
    /^(?:https?:\/\/)?(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org)[/:]([^/]+)\/([^/]+)$/i,
  );
  if (host) return `${host[1]}/${host[2]}`;
  const parts = raw.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (parts.length === 2) return `${parts[0]}/${parts[1]}`;
  if (parts.length === 1) return parts[0];
  // Keep full multi-segment form so it cannot equal a two-part owner/name.
  return parts.join("/");
}

/**
 * @returns {boolean} true only when both sides normalize to the same non-empty id
 */
export function repoMatchesMission(missionRepo, machineRepo) {
  const want = normalizeRepoId(missionRepo);
  if (!want) return false;
  const have = normalizeRepoId(machineRepo);
  if (!have) return false;
  return want === have;
}

/** machine_queue missions must name a repo before they are claimable. */
export function missionHasClaimableRepo(mission) {
  return Boolean(normalizeRepoId(mission?.repo));
}

/**
 * Has this mission used up its leases? Same arithmetic as the Edge claim seam.
 *
 * ABSENT IS NOT EXHAUSTED. `claim_count` is `not null default 0` in Postgres,
 * so a missing value here means the reader never loaded the column — and the
 * migration that added it settled the reading: history from before the counter
 * existed is UNKNOWN, and the honest reading of UNKNOWN is "give it its three
 * chances", not "assume the worst". A row nobody measured must not be accused
 * of exhausting anything.
 */
export function claimCapExhausted(mission) {
  return Number(mission?.claim_count || 0) >= MACHINE_CLAIM_CAP;
}

/**
 * What could pick this row up, as it stands. Vocabulary of the claimability
 * derivation — the companion question to `missionRunState`, one step over.
 */
export const CLAIMABLE_BY = Object.freeze({
  /** A linked machine can claim it through the machine queue. */
  MACHINE: "machine",
  /** SessionTwin is the executor; there is no lease and nothing claims it. */
  CLOUD: "cloud",
  /** Nothing can take it as the row stands. Not "not yet" — not ever. */
  NOBODY: "nobody",
  /** The row does not carry the facts to answer. §38: never a flattering default. */
  UNKNOWN: "unknown",
});

/** Why claimability answered what it did — a token, so no reader parses prose. */
export const CLAIM_REASON = Object.freeze({
  NO_MISSION: "no_mission_row",
  TERMINAL: "mission_terminal",
  QUEUED_FOR_MACHINE: "machine_queue_names_a_repo",
  QUEUE_WITHOUT_REPO: "machine_queue_names_no_repo",
  /** Used up its leases. The claim seam has finished refusing this row. */
  CLAIM_CAP_EXHAUSTED: "machine_queue_claim_cap_reached",
  LOCAL_CLI: "cli_mission_outside_the_machine_queue",
  CLOUD_EXECUTOR: "cloud_executor",
});

/**
 * CAN THIS EVER BE PICKED UP, AND BY WHAT? — the second derivation, beside the
 * first, for the same reason `missionRunState` lives here: every surface must
 * reach one answer, and `run_state_source` has to be able to name where it came
 * from.
 *
 * `missionRunState` answers "is work happening". That is not the same question.
 * A mission with no lease and no steps is not working — and READY, the word the
 * founder reads for exactly that shape, means *waiting for a worker*. It is a
 * claim that a worker could arrive. For one row shape that claim is false, and
 * provably so:
 *
 *   A `machine_queue` mission with NO REPO is claimable by no machine, ever.
 *
 * Not a guess about the fleet — arithmetic on the claim seam. Both the queue
 * listing and the claim in `functions/report/entry.js` gate on
 * `repoMatchesMission(mission.repo, machineRepo)`, whose first line is
 * `if (!want) return false` — `want` being the MISSION's repo. An empty mission
 * repo fails that test against every possible machine repo, including a machine
 * that also sends none. So such a row is filtered out of `matched` for every
 * worker that ever polls, is never selected by the repo-less `claim` path, and
 * is refused 409 `repo mismatch` if a worker names it by id. Three exits, one
 * conclusion, and no fleet state changes it.
 *
 * Meanwhile `isClaimableByMachine` says TRUE for it — because that predicate
 * asks queue membership and lease freedom, which is the right question AT the
 * claim seam where a concrete machine repo is in hand to compare against. It is
 * deliberately left alone: it is the CAS guard, and it is what puts these rows
 * in the worker's `repo_mismatched` diagnostic, the only place an operator can
 * see them at all. The founder-facing word is what was wrong, so the founder-
 * facing derivation is what changed.
 *
 * WHAT THIS WILL NOT DO IS GUESS. A CLI mission outside the machine queue is a
 * local `morning run` whose own process owns it (see the module docstring); this
 * function cannot see that process, so it answers UNKNOWN and says which
 * question it could not answer, rather than picking NOBODY because that would
 * have made a screen look decisive.
 *
 * @param {object|null} mission
 * @returns {{claimable_by: string, reason: string, claimable_source: string|null}}
 */
export function missionClaimability(mission) {
  if (!mission) {
    return {
      claimable_by: CLAIMABLE_BY.UNKNOWN,
      reason: CLAIM_REASON.NO_MISSION,
      claimable_source: null,
    };
  }
  /* Same shape as `run_state_source`: the row this answer was read off, or null
   * when there is no row to name. A value whose source cannot be stated is the
   * thing this codebase keeps deleting. */
  const claimable_source = mission.id ? `mission_claimability:${mission.id}` : null;
  const answer = (claimable_by, reason) => ({ claimable_by, reason, claimable_source });

  // A row that stopped is not waiting for anybody. True, and not a complaint.
  if (isTerminalMission(mission)) return answer(CLAIMABLE_BY.NOBODY, CLAIM_REASON.TERMINAL);
  if (isMachineQueueMission(mission)) {
    if (!missionHasClaimableRepo(mission)) {
      return answer(CLAIMABLE_BY.NOBODY, CLAIM_REASON.QUEUE_WITHOUT_REPO);
    }
    /* THE SECOND CLOSED FORM, and it arrived after the first was fixed.
     *
     * Bounded claims (2026-08-21) gave a mission three leases and no more. Past
     * the cap `claim_mission_first`'s WHERE matches nothing, the Edge's
     * `isClaimableByMachine` refuses, and a worker asking by id is told the
     * mission "is failed, not offered again". Three exits, one conclusion — the
     * same arithmetic that makes a repo-less row unclaimable, one column over.
     *
     * The row survives to be looked at because the cap is reached exactly when
     * the worker is NOT polling: the report handler transitions a capped
     * mission to `failed` on the next poll, and 6dbda619's own history is the
     * case where the worker had to be parked. While it is parked this word is
     * all the founder has, and it read Ready. */
    if (claimCapExhausted(mission)) {
      return answer(CLAIMABLE_BY.NOBODY, CLAIM_REASON.CLAIM_CAP_EXHAUSTED);
    }
    return answer(CLAIMABLE_BY.MACHINE, CLAIM_REASON.QUEUED_FOR_MACHINE);
  }
  if (needsLinkedMachine(mission)) return answer(CLAIMABLE_BY.UNKNOWN, CLAIM_REASON.LOCAL_CLI);
  return answer(CLAIMABLE_BY.CLOUD, CLAIM_REASON.CLOUD_EXECUTOR);
}

export function mintClaimToken(machineId = "machine") {
  const id = String(machineId || "machine").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 48) || "machine";
  const nonce = (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  return `${MACHINE_CLAIM_PREFIX}${id}:${nonce}`;
}

/** Extract done-when hint from the frozen local-done contract description. */
export function doneWhenFromContract(contract) {
  const checks = Array.isArray(contract?.checks) ? contract.checks : [];
  const local = checks.find((c) => c?.id === "local-done") || checks[0];
  const desc = String(local?.description || "");
  const m = desc.match(/^Local verification:\s*(.+)$/i);
  return m ? m[1].trim() : null;
}

/** Vocabulary of the one run derivation. */
export const RUN_STATE = Object.freeze({
  WORKING: "working",
  STARTING: "starting",
  READY: "ready",
  STALLED: "stalled",
  /* Open, unheld, and nothing can take it. Distinct from STALLED on purpose:
   * STALLED is "no worker is on this", which leaves the founder waiting for one
   * to arrive, and this is "none can". Same screen, opposite thing to do. */
  UNCLAIMABLE: "unclaimable",
  AWAITING_FOUNDER: "awaiting_founder",
  COMPLETED: "completed",
  BLOCKED: "blocked",
  /* 2026-08-31: its own state, not a synonym. COMPLETED would say the work
   * succeeded and it did not; BLOCKED would say something is stopping it and
   * nothing is — the mission closed and no verdict graded it. Borrowing
   * either word here is the same fiction §38 exists to refuse, one layer
   * over from the verdict vocabulary this status mirrors. */
  INCONCLUSIVE: "inconclusive",
  UNKNOWN: "unknown",
});

/** Founder-facing word per run state. One spelling each, exported, so no
 * surface can invent a second one. */
export const RUN_STATE_LABEL = Object.freeze({
  [RUN_STATE.WORKING]: "Working",
  [RUN_STATE.STARTING]: "Starting",
  [RUN_STATE.READY]: "Ready",
  [RUN_STATE.STALLED]: "No machine online",
  [RUN_STATE.UNCLAIMABLE]: "No machine can take this",
  [RUN_STATE.AWAITING_FOUNDER]: "Needs you",
  [RUN_STATE.COMPLETED]: "Done",
  [RUN_STATE.BLOCKED]: "Blocked",
  [RUN_STATE.INCONCLUSIVE]: "Inconclusive",
  [RUN_STATE.UNKNOWN]: "Unknown",
});

/** Work that needs a linked machine to happen at all. */
function needsLinkedMachine(mission) {
  return isCliMission(mission)
    || String(mission?.executor || mission?.executor_uri || "").startsWith("cli://");
}

/**
 * Is a worker demonstrably on shift for this mission? — THE ONE DERIVATION.
 *
 * It lives HERE, beside the lease it reads, and not in `os-brief.js` where it
 * was written, because `hire-agent.js` needs it too and `os-brief.js` imports
 * `hire-agent.js`. A second copy on the employee side is exactly how the
 * employee card ended up saying `running` about a workspace with no machine
 * while the mission card beside it said no worker was on shift. This module
 * imports nothing, so every surface can reach the same function.
 *
 * `!TERMINAL.includes(m.status)` is not that question. It answers "has this row
 * stopped moving", and a row that never started has not stopped moving either.
 * A workspace with no linked machine and three `running` Mission rows scored 3
 * on that test and rendered a green RUNNING pill directly above a banner saying
 * nobody was on shift — two surfaces, two answers, one workspace.
 *
 * `status` is a field the worker (or the enqueue path) wrote, so it cannot be
 * the evidence. What can:
 *
 *   · For work that needs a linked machine (`cli://`), the LEASE. It is the one
 *     field on a Mission row a worker must keep renewing to hold, so it is the
 *     only one that goes stale by itself when the worker walks away. No held
 *     lease means no machine is on this mission, whatever the status says — and
 *     this is exactly the rule `machineMissionUiState` already applies on the
 *     Missions screen, so that screen and the brief now share it rather than
 *     each keeping a private opinion.
 *   · For cloud work (`agent://`), SessionTwin itself is the executor and there
 *     is no lease to hold, so the evidence is the ledger: steps the run actually
 *     wrote. That is the same bar `employeeState` already uses before it will
 *     say "Working" (`step_count > 0 && last_step`) — reused, not re-invented.
 *
 * Neither branch will call a mission running because a status column said so.
 *
 * @param {object|null} mission
 * @param {object[]} [steps] — ledger steps for this mission
 * @param {number} [nowMs]
 * @returns {string} one of RUN_STATE
 */
export function missionRunState(mission, steps = [], nowMs = Date.now()) {
  if (!mission) return RUN_STATE.UNKNOWN;
  const status = String(mission.status || "");
  if (status === "completed") return RUN_STATE.COMPLETED;
  if (status === "failed" || status === "refused") return RUN_STATE.BLOCKED;
  /* 2026-08-31 REGRESSION, same class as the `isTerminalMission` note above:
   * with no branch here, `inconclusive` fell all the way through to the
   * lease/evidence logic below and read WORKING/STARTING for a mission that
   * had already closed. Must sit above the lease check, not beside it. */
  if (status === "inconclusive") return RUN_STATE.INCONCLUSIVE;
  if (status === "awaiting_approval") return RUN_STATE.AWAITING_FOUNDER;

  const hasEvidence = (Array.isArray(steps) ? steps.length : 0) > 0
    || Number(mission.step_count) > 0
    || Boolean(mission.has_evidence);

  if (leaseIsActive(mission, nowMs)) {
    return hasEvidence ? RUN_STATE.WORKING : RUN_STATE.STARTING;
  }
  /* READY MEANS "WAITING FOR A WORKER", SO IT MAY ONLY BE SAID WHERE ONE COULD
   * COME. Asked here and not inside `isClaimableByMachine` — see
   * `missionClaimability` for why that predicate keeps its meaning — and asked
   * AFTER the lease, because evidence beats structure: if some machine is
   * demonstrably holding this row and writing to it, that is a fact and this is
   * an inference, and the fact wins.
   *
   * Terminal statuses have already returned above, so the only way to reach
   * NOBODY here is the repo-less machine_queue row: open, unheld, on the board,
   * and invisible to every worker that will ever poll. It read `Ready` — the
   * word for a mission whose worker has not arrived yet — beside two live
   * workers that could not see it, and nothing anywhere said so. */
  if (missionClaimability(mission).claimable_by === CLAIMABLE_BY.NOBODY) {
    return RUN_STATE.UNCLAIMABLE;
  }
  if (isClaimableByMachine(mission, nowMs)) return RUN_STATE.READY;
  // Machine work with nobody holding the lease. This is the Elena case: the
  // mission is open, the status says `running`, and no machine is linked.
  if (needsLinkedMachine(mission)) return RUN_STATE.STALLED;
  // Cloud work: no lease exists to hold, so the ledger is the only evidence.
  return hasEvidence ? RUN_STATE.WORKING : RUN_STATE.READY;
}

/**
 * The single predicate every "running" surface asks. Nobody holding the mission
 * and nothing written to its ledger means nothing is running, whatever the
 * status column says.
 */
export function missionIsRunning(mission, steps = [], nowMs = Date.now()) {
  const state = missionRunState(mission, steps, nowMs);
  return state === RUN_STATE.WORKING || state === RUN_STATE.STARTING;
}

/**
 * Working requires an active lease. Ready = claimable queue. Starting = lease
 * expired mid-flight (brief window before reclaim).
 *
 * The non-CLI branch used to return `{ state: mission.status || "running" }` —
 * the only place in the repository that emitted the token `"running"` as a UI
 * state, produced by copying the status column into a field whose name promises
 * it was derived. It now answers with the same derivation as everything else.
 */
export function machineMissionUiState(mission, nowMs = Date.now(), { hasEvidence = false } = {}) {
  if (!mission) return { state: "unknown", label: "Unknown" };
  if (mission.status === "completed") return { state: "completed", label: "Completed" };
  if (mission.status === "refused" || mission.status === "failed") {
    return { state: "blocked", label: mission.status === "refused" ? "Blocked" : "Failed" };
  }
  // 2026-08-31: same terminal close as `missionRunState` — its own state, not
  // borrowed from Done or Blocked. See the RUN_STATE.INCONCLUSIVE note above.
  if (mission.status === "inconclusive") {
    return { state: RUN_STATE.INCONCLUSIVE, label: RUN_STATE_LABEL[RUN_STATE.INCONCLUSIVE] };
  }
  if (!isCliMission(mission)) {
    const run = missionRunState(
      hasEvidence ? { ...mission, has_evidence: true } : mission,
      [],
      nowMs,
    );
    return { state: run, label: RUN_STATE_LABEL[run] || run };
  }
  if (leaseIsActive(mission, nowMs)) {
    if (hasEvidence) return { state: "working", label: "Working" };
    return { state: "starting", label: "Starting" };
  }
  /* The same question in the same order as `missionRunState`, because os-brief
   * puts `machine_ui.state` and `run_state` in ONE payload and its comment there
   * is law: they cannot disagree. This branch carries the reason and its source
   * as well — a founder told their mission can never be picked up is owed the
   * field that says why, and `machine_ui` is the object the mission card already
   * spreads to the client. */
  const claim = missionClaimability(mission);
  if (missionRunState(mission, [], nowMs) === RUN_STATE.UNCLAIMABLE) {
    return {
      state: RUN_STATE.UNCLAIMABLE,
      label: RUN_STATE_LABEL[RUN_STATE.UNCLAIMABLE],
      claimable_by: claim.claimable_by,
      reason: claim.reason,
      claimable_source: claim.claimable_source,
    };
  }
  if (isClaimableByMachine(mission, nowMs)) {
    return { state: "ready", label: "Ready" };
  }
  return { state: "starting", label: "Starting" };
}

/**
 * Soft CAS helper: whether an update from `before` → new holder is still valid.
 * Caller must re-read after write and confirm lease_holder.
 */
export function expectedLeasePreimage(mission) {
  return {
    lease_holder: mission?.lease_holder ?? null,
    leased_at: mission?.leased_at ?? null,
  };
}

export function leasePreimageMatches(mission, expected) {
  const a = mission?.lease_holder ?? null;
  const b = expected?.lease_holder ?? null;
  const ta = mission?.leased_at ?? null;
  const tb = expected?.leased_at ?? null;
  return a === b && ta === tb;
}

/**
 * True when a member-readable Mission row JSON contains the raw claim token.
 * Used by adversarial tests — digest storage must keep this false.
 */
export function memberMissionExposesClaimSecret(missionRow, rawClaimToken) {
  if (!rawClaimToken) return false;
  const blob = JSON.stringify(missionRow || {});
  return blob.includes(String(rawClaimToken));
}
