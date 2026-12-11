/**
 * Billing — THE METER THAT CHARGES, AND WHAT IT IS ACTUALLY A METER OF.
 *
 * The company sells one thing: the Verified Unattended Hour. `vuh.js` derives
 * it, carefully, and says UNKNOWN when it cannot. This file charges. Measured on
 * 2026-08-11, the two had never met:
 *
 *   · `reserveMissionRun` writes `Workspace.runs_this_month` BEFORE a Mission
 *     row exists — at enqueue, from `chat`, `report`, `workspace`,
 *     `github-webhook` and the super-agent tick. Nothing about verification has
 *     happened yet, and nothing later reads back to adjust it.
 *   · the sentence the customer was shown when that counter hit its cap said
 *     "3 VERIFIED runs per month".
 *
 * So the unit that ran out was a mission START and the word on it was
 * "verified". A mission that ran six hours and came back FAIL cost exactly what
 * one an independent grader passed cost. That is the contradiction, and it was
 * a naming defect rather than an arithmetic one: THE COUNTER'S ORDERING IS
 * RIGHT. A cap has to close before work begins or it is not a cap — the counter
 * is the gate, and `a-run-is-charged-once-per-mission.test.js` already holds the
 * other half shut (a reserve that created nothing gives the run back). Charging
 * later, on verification, would mean running unbounded work first and finding
 * out afterwards whether it was allowed.
 *
 * What was fixable is the claim. The unit is now named for what it meters
 * (`METERED_UNIT`), and `billingTruth()` states the gap out loud instead of
 * hiding it behind one adjective: here is what was metered, here is what a
 * grader passed, here is the work that ran to a stop and nobody passed.
 *
 * ── WHAT THIS FILE IS NOT ALLOWED TO DECIDE ───────────────────────────────
 *
 * Whether a mission was verified. That answer exists — `missionVerdict()` in
 * `os-brief.js`, reached through `vuh.js` — and this file consults it and holds
 * no opinion of its own. THREE separate lanes on 2026-08-11 fixed the same
 * shape of bug (a status column read as a fact about the world) and the cure was
 * one derivation, not four; `missionRunState` is that derivation for "is work
 * happening" and `missionVerdict` for "did it work". Billing importing them is
 * the point. Billing re-deriving them would let the code that charges tune the
 * measure it charges by, which is the exact reason `vuh.js` refuses to import
 * anything from here — and a test in this repo keeps that arrow one-way.
 *
 * ── §38, APPLIED TO MONEY ─────────────────────────────────────────────────
 *
 * Two zeroes exist and they must not print the same. "No mission passed a
 * grader, so no verified hour is owed" is a finding over rows. "Something was
 * verified and no runtime reported how long it ran unattended" is an absence,
 * and it bills nothing. `HOURS_STATE` keeps them apart, along with a third case
 * that is neither: no mission rows were supplied at all, which says something
 * about the caller and nothing about the customer.
 */
import { createControlStore } from "./control-store.js";
import { unverifiedTerminalMissions, verifiedUnattendedHours } from "./vuh.js";
import { canReadMission } from "./access.js";
import { OS_LOAD_CAPS } from "./os-load.js";
import { VERDICT_CAP as OS_VERDICT_CAP } from "./os-snapshot.js";

/** Plan limits — shared by billing + chat gate. */
export const FREE_RUNS_PER_MONTH = 3;
/** Advertised free office: one employee. Founder / Pro / unset are unlimited. */
export const FREE_AGENTS = 1;
export const PRO_PRICE_LABEL = "$29/mo";

export function freeAgentCapReason() {
  return `Free plan: ${FREE_AGENTS} employee. Upgrade to the company for unlimited employees. `
    + "Claude and Cursor tokens stay on your subscription.";
}

export function canHireAgent(workspace, agents = []) {
  const plan = String(workspace?.plan || "");
  if (plan !== "free") return { ok: true };
  const live = (Array.isArray(agents) ? agents : []).filter((a) => {
    const status = String(a?.status || "active");
    const phase = String(a?.hire_phase || "ready");
    return status !== "archived" && phase !== "failed";
  });
  if (live.length >= FREE_AGENTS) {
    return { ok: false, error: freeAgentCapReason(), reason: "free_agent_cap" };
  }
  return { ok: true };
}

/**
 * What `runs_this_month` counts. Not a verified anything: the counter moves at
 * enqueue, and at enqueue there is nothing to verify yet.
 */
export const METERED_UNIT = "started_run";

/** The unit the product is sold in. `vuh.js` is the only thing that measures it. */
export const BILLABLE_UNIT = "verified_unattended_hour";

/** Canonical schema for the reconciliation `billingTruth()` returns. */
export const BILLING_TRUTH_SCHEMA = "sessiontwin.billing.truth.v1";

/** The regret window the pricing promise names. A decision, so it lives here. */
export const REGRET_WINDOW_DAYS = 7;

/**
 * The sentence a customer reads when the cap closes.
 *
 * It used to say "verified runs". It was the only place the product told the
 * customer what the user was buying by the unit, and the unit was mislabelled.
 */
export function freeCapReason() {
  return `Free plan: ${FREE_RUNS_PER_MONTH} runs per month, counted when a run starts — `
    + "not when a verifier passes it. Upgrade to Pro for the company (unlimited started runs). "
    + "Claude and Cursor tokens stay on your subscription.";
}

export function monthKey(d = new Date()) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * @param {{ plan?: string, runs_this_month?: number, runs_month_key?: string }} ws
 *
 * `unit` and `counted_at` travel with the number for the same reason every
 * other figure in this repository carries a `*_source`: a count whose unit lives
 * only in the prose beside it will eventually be rendered under a different one.
 */
export function usageForWorkspace(ws) {
  const mk = monthKey();
  const used = ws.runs_month_key === mk ? (ws.runs_this_month ?? 0) : 0;
  const plan = ws.plan === "pro" ? "pro" : "free";
  const limit = plan === "pro" ? null : FREE_RUNS_PER_MONTH;
  return {
    plan,
    used,
    limit,
    remaining: limit === null ? null : Math.max(0, limit - used),
    month_key: mk,
    unit: METERED_UNIT,
    counted_at: "mission_enqueue",
    /* Said in a field rather than only in a comment, so a surface rendering
     * this object cannot honestly print "verified" over it. */
    verification_consulted: false,
  };
}

/** @returns {{ allowed: boolean, usage: ReturnType<typeof usageForWorkspace>, reason?: string }} */
export function canStartMission(ws) {
  const usage = usageForWorkspace(ws);
  if (usage.plan === "pro") return { allowed: true, usage };
  if (usage.used >= FREE_RUNS_PER_MONTH) {
    return { allowed: false, usage, reason: freeCapReason() };
  }
  return { allowed: true, usage };
}

/** @returns {{ runs_this_month: number, runs_month_key: string }} */
export function bumpUsage(ws) {
  const mk = monthKey();
  const used = ws.runs_month_key === mk ? (ws.runs_this_month ?? 0) : 0;
  return { runs_this_month: used + 1, runs_month_key: mk };
}

function claimToken() {
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Attempts for the two-phase free-tier reserve. */
export const RESERVE_MAX_ATTEMPTS = 5;

/**
 * Reserve one free-tier run before creating a mission.
 *
 * NOT atomic — Base44 has no conditional update, so this is a soft mutex:
 *
 *   Phase 1 — write `usage_claim = token` (the counter is NOT touched), settle,
 *             re-read. Concurrent claimants collapse to one holder per settle
 *             window; the losers retry and re-gate.
 *   Phase 2 — the holder re-gates on the freshest counter, then writes
 *             `runs_this_month` behind a ControlStore cas whose preimage is
 *             `usage_claim = token`. If we lost the lock in between, the write
 *             is refused instead of counted.
 *
 * Why two phases: a single read-modify-write cannot enforce the cap at all
 * under concurrency. Every racer reads the same `runs_this_month`, every racer
 * passes the gate, and every racer is granted a run. Measured on the LWW
 * simulator (scripts/lww-bench.mjs) — see docs/CONTROL-PLANE-MIGRATION.md §8.
 *
 * Still soft: two holders are possible if their settle windows do not overlap.
 * See OPEN_RACES `billing-no-atomic-increment` in control-store.js.
 *
 * @param {any} sr service-role client
 * @param {any} workspace
 * @returns {Promise<{ ok: true, workspace: any } | { ok: false, gate: ReturnType<typeof canStartMission> }>}
 */
export async function reserveMissionRun(sr, workspace) {
  const store = createControlStore(sr);
  for (let attempt = 0; attempt < RESERVE_MAX_ATTEMPTS; attempt++) {
    const ws = attempt === 0
      ? workspace
      : await sr.entities.Workspace.get(workspace.id).catch(() => null);
    if (!ws) {
      return {
        ok: false,
        gate: { allowed: false, usage: usageForWorkspace({}), reason: "workspace not found" },
      };
    }
    const gate = canStartMission(ws);
    if (!gate.allowed) return { ok: false, gate };
    if (gate.usage.plan === "pro") return { ok: true, workspace: ws };

    const token = claimToken();
    // Phase 1 — take the counting lock. Counter untouched, so a lost lock costs
    // nothing: nobody can count on top of a value we never wrote.
    const locked = await store.cas("Workspace", ws.id, null, { usage_claim: token });
    if (!locked.ok || locked.value?.usage_claim !== token) continue;

    const held = locked.value;
    // Phase 2 — re-gate on the counter as it stands now, not as we first read it.
    const gate2 = canStartMission(held);
    if (!gate2.allowed) {
      await sr.entities.Workspace.update(ws.id, { usage_claim: null }).catch(() => {});
      return { ok: false, gate: gate2 };
    }
    const expected = gate2.usage.used;
    const counted = await store.cas(
      "Workspace",
      ws.id,
      { usage_claim: token },
      { ...bumpUsage(held), usage_claim: `used-${token}` },
      // settleMs 0: the counter is read-modify-set-absolute, so a delayed
      // confirm only widens the window for another writer to count on top of a
      // value we are about to abandon. The lock above is the real guard.
      { settleMs: 0 },
    );
    if (!counted.ok) continue; // lost the lock mid-write — re-gate and retry
    const fresh = counted.value;

    const usage = usageForWorkspace(fresh);
    if (usage.used !== expected + 1 || usage.used > FREE_RUNS_PER_MONTH) {
      // Overshot or inconsistent — roll back our bump when we still hold the claim
      if (fresh.usage_claim === `used-${token}`) {
        await sr.entities.Workspace.update(ws.id, {
          runs_this_month: Math.max(0, (fresh.runs_this_month ?? 1) - 1),
          runs_month_key: monthKey(),
          usage_claim: `rollback-${token}`,
        }).catch(() => {});
      }
      return {
        ok: false,
        gate: {
          allowed: false,
          usage: usageForWorkspace(await sr.entities.Workspace.get(ws.id).catch(() => fresh)),
          reason: freeCapReason(),
        },
      };
    }
    return { ok: true, workspace: fresh };
  }
  return {
    ok: false,
    gate: {
      allowed: false,
      usage: usageForWorkspace(workspace),
      reason: "could not reserve a free run — try again",
    },
  };
}

/**
 * Undo a free-tier reserve when mission creation fails after the slot was claimed.
 * No-op for Pro and for workspaces already at 0 used this month.
 *
 * @param {any} sr
 * @param {any} workspace
 * @returns {Promise<{ ok: boolean, workspace?: any }>}
 */
export async function releaseMissionRun(sr, workspace) {
  if (!workspace?.id || !sr?.entities?.Workspace?.update) return { ok: false };
  const store = createControlStore(sr);
  for (let attempt = 0; attempt < 5; attempt++) {
    const ws = await sr.entities.Workspace.get(workspace.id).catch(() => null);
    if (!ws) return { ok: false };
    if (ws.plan === "pro") return { ok: true, workspace: ws };

    const usage = usageForWorkspace(ws);
    if (usage.used <= 0) return { ok: true, workspace: ws };

    const token = claimToken();
    const next = Math.max(0, usage.used - 1);
    const released = await store.cas(
      "Workspace",
      ws.id,
      {
        usage_claim: ws.usage_claim ?? null,
        runs_this_month: ws.runs_this_month ?? null,
        runs_month_key: ws.runs_month_key ?? null,
      },
      {
        runs_this_month: next,
        runs_month_key: usage.month_key,
        usage_claim: `release-${token}`,
      },
      { settleMs: 0 }, // same reason as reserve — see the comment above
    );
    if (!released.ok) continue;
    const fresh = released.value;
    if (!fresh) return { ok: false };
    if (fresh.usage_claim !== `release-${token}`) continue;
    if (usageForWorkspace(fresh).used !== next) continue;
    return { ok: true, workspace: fresh };
  }
  return { ok: false };
}

/* ── what may be invoiced, and the two zeroes that must not look alike ─────── */

/**
 * The state of the one number the company sells by.
 *
 * Four values because there are four different things that could be true, and
 * three of them would otherwise render as the same "0".
 */
export const HOURS_STATE = Object.freeze({
  /** Rows exist, missions were graded, none passed. Nothing verified is owed. */
  NOTHING_VERIFIED: "NOTHING_VERIFIED",
  /** A grader passed work and no runtime reported how long it ran unattended. */
  UNKNOWN: "UNKNOWN",
  /** At least one `stwin.report.v1` snapshot reported hours. */
  MEASURED: "MEASURED",
  /** No mission rows were supplied. A fact about the caller, not the customer. */
  NO_ROWS: "NO_ROWS",
});

const HOURS_STATE_WHY = Object.freeze({
  [HOURS_STATE.NOTHING_VERIFIED]:
    "Missions were supplied and an independent grader passed none of them. Zero verified hours "
    + "is a finding over real rows here, not an absence — nothing verified is owed.",
  [HOURS_STATE.UNKNOWN]:
    "An independent grader passed work and no runtime snapshot reported unattended hours for it. "
    + "The elapsed time between created_date and closed_at is NOT the answer — elapsed time is not "
    + "evidence that anything was checked — so the hours are UNKNOWN and nothing is billed for a guess.",
  [HOURS_STATE.MEASURED]:
    "At least one stwin.report.v1 snapshot reported unattended_hours for a mission an independent "
    + "grader passed.",
  [HOURS_STATE.NO_ROWS]:
    "No mission rows were supplied. That says nothing about what this customer owes; it says the "
    + "caller handed this function an empty list. Reporting 0 here would turn a missing query into a bill.",
});

/**
 * WHERE THE ROWS CAME FROM, when the caller did not say.
 *
 * `billingTruth` queries nothing — it reconciles rows it is handed. So "are
 * these all of them?" is a question only the caller can answer, and a caller
 * that does not answer it gets this: nulls and a sentence, not an implied yes.
 *
 * `missions_supplied` is filled in regardless, because that one IS known here.
 */
const ROWS_UNSTATED = Object.freeze({
  scope: "unstated",
  source: null,
  missions_cap: null,
  missions_truncated: null,
  missions_hidden_from_reader: null,
  steps_truncated_missions: null,
  verdicts_truncated_missions: null,
  why: "The caller supplied mission rows without saying how it selected them, so nothing here can "
    + "say whether they are all of them. UNKNOWN — not a claim of completeness, and a count over an "
    + "unstated population must not be read as a total.",
});

/**
 * The one thing that is true of EVERY population, however it was selected.
 *
 * There is no query against this schema that returns "the missions this month's
 * charges paid for", because `runs_this_month` is one integer with no mission
 * ids and no timestamps. Selecting missions by month would look like that query
 * and would not be it — it would manufacture the very join
 * `charged_without_verification.why_not_joined` refuses. So the answer is fixed
 * at `false` and carries its reason, rather than being left for a reader to
 * assume either way.
 */
const COVERS_METERED_MONTH_WHY =
  "No selection of Mission rows can cover the metered count. runs_this_month is a single integer "
  + "with no mission ids and no timestamps, so there is no query that returns the missions it "
  + "counted. Choosing missions by month would resemble that query without being it.";

/**
 * WHAT WAS METERED, WHAT WAS VERIFIED, AND THE DISTANCE BETWEEN THEM.
 *
 * One object, assembled from rows the caller already loaded, holding no state
 * and storing nothing. A stored reconciliation would drift from the ledger it
 * claims to reconcile, which is the same reason `buildVUH` refuses to be a
 * rollup.
 *
 * Every verification question below is answered by `vuh.js`. This function
 * grades nothing; a test asserts it contains no grading.
 *
 * ONE JOIN IS DELIBERATELY NOT MADE. `metered.count` is an integer on the
 * Workspace row. `charged_without_verification.count` is derived from Mission
 * rows. They are not the same population and there is NO KEY between them — no
 * Mission row records that it was charged, no charge records which Mission it
 * was for, and `runs_this_month` resets monthly with no history. So this does
 * not subtract one from the other. Subtracting two differently-scoped counts to
 * produce "runs you paid for that failed" would be a fabricated number with a
 * very convincing name, and `joined_to_charges: false` is that refusal recorded
 * where a reader will hit it.
 *
 * @param {object} opts
 * @param {object} [opts.workspace]
 * @param {object[]} [opts.missions]
 * @param {Record<string, object[]>} [opts.stepsByMission]
 * @param {object[]} [opts.verdicts]
 * @param {object} [opts.rows] provenance for `missions` — see `loadBillingRows`
 */
export function billingTruth({
  workspace = {},
  missions = [],
  stepsByMission = {},
  verdicts = [],
  rows: provenance = null,
} = {}) {
  const usage = usageForWorkspace(workspace || {});
  const rows = Array.isArray(missions) ? missions : [];
  const verified = verifiedUnattendedHours({ missions: rows, stepsByMission, verdicts });
  const unverified = unverifiedTerminalMissions({ missions: rows, stepsByMission, verdicts });

  const state = rows.length === 0
    ? HOURS_STATE.NO_ROWS
    : verified.missions_verified === 0
      ? HOURS_STATE.NOTHING_VERIFIED
      : verified.hours == null
        ? HOURS_STATE.UNKNOWN
        : HOURS_STATE.MEASURED;

  /* The only branch that yields a number this file wrote rather than borrowed,
   * and it is a count of real rows: graded missions, none passing. Every other
   * branch either forwards `vuh.js`'s figure or forwards its null. */
  const hours = state === HOURS_STATE.NOTHING_VERIFIED ? 0 : verified.hours;

  const prov = provenance || ROWS_UNSTATED;

  return {
    schema: BILLING_TRUTH_SCHEMA,
    plan: usage.plan,
    month_key: usage.month_key,

    /* HOW DO YOU KNOW — asked of the population itself.
     *
     * Every figure under `billable` and `charged_without_verification` is a
     * count over THESE rows. Without this block a reader has two numbers and no
     * way to ask which missions they came from, and a partial answer rendered
     * beside a whole-month counter reads as a whole-month answer. */
    rows: {
      missions_supplied: rows.length,
      scope: prov.scope,
      source: prov.source,
      missions_cap: prov.missions_cap,
      missions_truncated: prov.missions_truncated,
      missions_hidden_from_reader: prov.missions_hidden_from_reader,
      steps_truncated_missions: prov.steps_truncated_missions,
      verdicts_truncated_missions: prov.verdicts_truncated_missions,
      covers_metered_month: false,
      covers_metered_month_why: COVERS_METERED_MONTH_WHY,
      why: prov.why,
    },

    /* THE METER THAT CHARGES. */
    metered: {
      unit: METERED_UNIT,
      count: usage.used,
      counted_at: "mission_enqueue",
      verification_consulted: false,
      why: "reserveMissionRun writes runs_this_month before the Mission row exists, because the "
        + "cap is the gate and a gate that closes after the work is not a cap. Nothing reads back "
        + "to adjust it once a grader has spoken.",
    },

    /* THE METER THAT VERIFIES — borrowed whole from `vuh.js`, not recomputed. */
    billable: {
      unit: BILLABLE_UNIT,
      state,
      hours,
      hours_source: state === HOURS_STATE.NOTHING_VERIFIED
        ? `graded_missions:0-of-${unverified.terminal_missions}-passed`
        : verified.hours_source,
      /* Forwarded as-is. `null` means nothing was verified at all, `true` means
       * the figure is a lower bound — a total invoiced off a floor is an
       * undercharge, and an undercharge silently corrected upward later is how
       * a trustworthy meter stops being one. */
      hours_is_floor: verified.hours_is_floor,
      wall_clock_used: verified.wall_clock_used,
      missions_verified: verified.missions_verified,
      missions_verified_without_hours: verified.missions_verified_without_hours,
      why: HOURS_STATE_WHY[state],
      citations: verified.citations,
    },

    /* WORK THAT RAN TO A STOP AND NOBODY PASSED. */
    charged_without_verification: {
      count: unverified.count,
      measured: unverified.measured,
      terminal_missions: unverified.terminal_missions,
      citations: unverified.citations,
      why: unverified.why,
      joined_to_charges: false,
      why_not_joined:
        "No row records which mission a charge was for. Workspace.runs_this_month is a counter, "
        + "not a ledger: no mission ids, no timestamps, no history across months. So this is a count "
        + "of unverified terminal missions, NOT a count of charges that bought nothing, and it must "
        + "not be subtracted from the metered count to invent one.",
    },

    /* THE MONEY. There is none per hour, and saying so is the finding. */
    amount: {
      usd: null,
      per_unit_usd: null,
      subscription_label: PRO_PRICE_LABEL,
      why: "No per-hour rate exists in this system. stripe.js opens one checkout in "
        + "mode:\"subscription\" with line_items[0][quantity] fixed at \"1\" — a flat seat charge "
        + "that never sees an hour, and no usage is ever reported to it. So verified hours have "
        + "nothing to multiply by. The rate the strategy documents name carries its own [UNVERIFIED] "
        + "marker there, and importing a number from a document into an invoice is how a plan "
        + "becomes a charge without anyone deciding it should.",
    },

    refund: refundIfAskedToday({ workspace }),
  };
}

/**
 * "WHAT WOULD THIS CUSTOMER GET BACK IF THE USER ASKED TODAY?"
 *
 * The seven-day regret refund is sold as part of the product, so the code is
 * entitled to be asked this. It cannot answer, and the honest form of that is a
 * refusal with the three specific absences named — not a `0` and not a silence.
 *
 * It takes only the workspace ON PURPOSE. Accepting missions, steps and verdicts
 * would suggest that some richer set of rows would produce an answer; none
 * would, because the rows that answer this question do not exist in
 * `base44/entities/` at all. `vuh.js` reached the same wall from the other side
 * and reported `customer_regret` as UNKNOWN for the same reason.
 *
 * @param {object} [opts]
 * @param {object} [opts.workspace]
 */
export function refundIfAskedToday({ workspace = {} } = {}) {
  const usage = usageForWorkspace(workspace || {});
  return {
    answerable: false,
    amount_usd: null,
    refundable_hours: null,
    window_days: REGRET_WINDOW_DAYS,
    plan: usage.plan,
    blockers: [
      {
        id: "no-charge-ledger",
        why: "Nothing records that a particular hour or mission was billed, or when. "
          + "Workspace.runs_this_month is a single integer that resets each month. A seven-day "
          + "window needs a t0 and there is no t0 to measure seven days from.",
      },
      {
        id: "no-refund-row",
        why: "None of the 25 entities in base44/entities is a refund, credit or invoice. The Stripe "
          + "webhook handles checkout.session.completed, customer.subscription.deleted and "
          + "invoice.payment_failed — there is no reversal path, in code or in schema.",
      },
      {
        id: "no-per-hour-rate",
        why: "The subscription is flat. Even with a repudiated hour identified, no amount attaches "
          + "to it, so there is no sum to return.",
      },
    ],
    why: "UNKNOWN, and no additional row this system holds would change that. Answering 0 would "
      + "report an empty table as a result, and it would be the most flattering number in the "
      + "product and the least earned.",
  };
}

/* ── reading the rows, and saying which rows they are ─────────────────────── */

/**
 * How much one reconciliation reads.
 *
 * Missions and steps are BORROWED from the OS loader rather than chosen again:
 * two cap lists over the same entity drift, and then the billing page and the
 * founder's dashboard disagree about how much of the company they looked at.
 *
 * `VERDICT_CAP` IS NOW BORROWED TOO, and this is the sentence that changed.
 *
 * It used to read: the OS loader takes one Verdict per mission
 * (`-created_date`, 1) because its pills only need the standing grade, so there
 * is no counterpart to borrow — and 20 was declared here, alone. That reasoning
 * was correct about the loader and wrong about the loader's read: taking one row
 * newest-by-write-time is a PROXY for highest-`attempt`, which is the rule
 * `vuh.js` and `selectVerdicts` actually grade by, and the two disagree on a
 * backfill and on `report/entry.js`'s repair path. The OS loader now reads the
 * attempt series with a ceiling of its own, `os-snapshot.js`'s `VERDICT_CAP`,
 * for exactly the reason this file reached 20 first.
 *
 * So the last locally-declared cap in this object becomes an import, and the
 * three caps a reconciliation reads by are the three the dashboard reads by. The
 * equality that `test/the-grader-sees-the-rows-that-exist.test.js` asserts is now
 * true by construction rather than by two authors agreeing; it is kept, because a
 * trivially-true guard still fails the day somebody re-declares the number here.
 *
 * 20 is still a ceiling and still reported when it bites — a mission whose
 * verdicts were cut off is named in `verdicts_truncated_missions`, because the
 * dropped rows are the oldest-WRITTEN and only usually the lowest-attempt.
 */
export const BILLING_LOAD_CAPS = Object.freeze({
  MISSION_CAP: OS_LOAD_CAPS.MISSION_CAP,
  STEP_CAP: OS_LOAD_CAPS.STEP_CAP,
  VERDICT_CAP: OS_VERDICT_CAP,
});

/** Provenance for a load that never happened. Not the same as loading nothing. */
function rowsUnavailable(why) {
  return {
    scope: "unavailable",
    source: null,
    missions_cap: null,
    missions_truncated: null,
    missions_hidden_from_reader: null,
    steps_truncated_missions: null,
    verdicts_truncated_missions: null,
    why,
  };
}

/**
 * THE ROWS THE RECONCILIATION IS OVER, AND THE ADMISSION OF WHICH ONES.
 *
 * `billingTruth` is a pure function over rows on purpose, so somebody has to do
 * the reading. Doing it here rather than in the handler is what makes it
 * testable: the handler is Deno-only and can be grepped but not run, and a
 * scope claim that is only ever grepped is a scope claim nobody has executed.
 *
 * Three admissions travel with the rows, because each one silently shrinks a
 * number a customer would otherwise read as a total:
 *
 *   · MISSIONS_TRUNCATED — a workspace with more missions than the cap has
 *     older ones this never saw.
 *   · MISSIONS_HIDDEN_FROM_READER — `canReadMission` is applied with the SAME
 *     rule the dashboard uses, so an auditor who cannot read a mission cannot
 *     learn its id from the billing page either. That makes their verified count
 *     smaller than the owner's, and a smaller number with no explanation is a
 *     wrong number. The count of what was withheld is reported; the ids are not.
 *   · STEPS/VERDICTS_TRUNCATED — a mission whose evidence was cut off may be
 *     graded off an incomplete series, which can only ever move a mission OUT of
 *     the verified set. Named per mission, so the reader can go look.
 *
 * @param {any} sr service-role client
 * @param {object} opts
 * @param {object} opts.workspace the live workspace row — membership is checked against it
 * @param {string} opts.readerEmail who is asking; rows they may not read are dropped
 * @param {object} [opts.caps]
 */
export async function loadBillingRows(sr, { workspace, readerEmail, caps = BILLING_LOAD_CAPS } = {}) {
  const empty = { missions: [], stepsByMission: {}, verdicts: [] };
  if (!workspace?.id || !sr?.entities?.Mission?.filter) {
    return {
      ...empty,
      rows: rowsUnavailable(
        "No workspace row or no Mission query was available, so no rows were read. This is a fact "
        + "about the call, not about the customer: it is not the same as a workspace with no missions.",
      ),
    };
  }
  if (!readerEmail) {
    return {
      ...empty,
      rows: rowsUnavailable(
        "No reader was named, and every mission row is read-gated per member. Loading rows for "
        + "nobody would either leak them or silently return none; both are worse than refusing.",
      ),
    };
  }

  const probe = await sr.entities.Mission
    .filter({ workspace_id: workspace.id }, "-created_date", caps.MISSION_CAP + 1)
    .catch(() => null);
  if (!Array.isArray(probe)) {
    return {
      ...empty,
      rows: rowsUnavailable(
        "The Mission query failed. Zero rows were read and that is NOT a finding that zero missions "
        + "exist — reporting the reconciliation over an empty list here would turn an outage into a bill.",
      ),
    };
  }

  const missionsTruncated = probe.length > caps.MISSION_CAP;
  const capped = probe.slice(0, caps.MISSION_CAP);
  const missions = capped.filter((m) => canReadMission(m, readerEmail, workspace));
  const hidden = capped.length - missions.length;

  const [stepLists, verdictLists] = await Promise.all([
    Promise.all(missions.map((m) => (
      sr.entities.Step?.filter
        ? sr.entities.Step.filter({ mission_id: m.id }, "-seq", caps.STEP_CAP).catch(() => [])
        : Promise.resolve([])
    ))),
    Promise.all(missions.map((m) => (
      sr.entities.Verdict?.filter
        ? sr.entities.Verdict.filter({ mission_id: m.id }, "-created_date", caps.VERDICT_CAP).catch(() => [])
        : Promise.resolve([])
    ))),
  ]);

  const stepsByMission = {};
  const stepsTruncated = [];
  const verdictsTruncated = [];
  const verdicts = [];
  missions.forEach((m, i) => {
    const newestFirst = stepLists[i] || [];
    /* `runtimeSnapshotFromSteps` walks backwards for the LAST snapshot, so the
     * array has to be oldest-first — the same reversal `os-snapshot.js` does. */
    stepsByMission[m.id] = newestFirst.slice().reverse();
    if (newestFirst.length >= caps.STEP_CAP) stepsTruncated.push(m.id);

    const vs = verdictLists[i] || [];
    if (vs.length >= caps.VERDICT_CAP) verdictsTruncated.push(m.id);
    for (const v of vs) verdicts.push(v);
  });

  return {
    missions,
    stepsByMission,
    verdicts,
    rows: {
      scope: "recent_missions_all_months",
      source: `Mission.filter({workspace_id}, "-created_date", ${caps.MISSION_CAP}) → canReadMission`,
      missions_cap: caps.MISSION_CAP,
      missions_truncated: missionsTruncated,
      missions_hidden_from_reader: hidden,
      steps_truncated_missions: stepsTruncated,
      verdicts_truncated_missions: verdictsTruncated,
      why: "The workspace's most recent missions, newest first, across ALL months, then filtered to "
        + "the ones this reader may read. Counts below are over exactly these rows and are a floor "
        + "on the workspace whenever anything above is truncated or hidden.",
    },
  };
}

/**
 * The reconciliation for one workspace, rows and all.
 *
 * One call so a handler cannot assemble half of it — a `billingTruth` built from
 * rows loaded some other way would carry a `rows` block describing a load that
 * did not happen, which is a worse failure than having no `rows` block at all.
 *
 * @param {any} sr
 * @param {object} opts
 * @param {object} opts.workspace
 * @param {string} opts.readerEmail
 */
export async function billingReconciliation(sr, { workspace, readerEmail, caps } = {}) {
  const loaded = await loadBillingRows(sr, { workspace, readerEmail, caps });
  return billingTruth({
    workspace,
    missions: loaded.missions,
    stepsByMission: loaded.stepsByMission,
    verdicts: loaded.verdicts,
    rows: loaded.rows,
  });
}
