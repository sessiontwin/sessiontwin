/**
 * VUH — Verified Unattended Hours, and the regret that stands against them.
 *
 * THE COMPANY SAYS IT RUNS ON ONE NUMBER. Measured on 2026-08-11, that number
 * was computed nowhere: `grep -rn "regret" base44/shared src` returned zero
 * hits, and the only hours arithmetic in the repository was
 * `verifiedHoursFromMissions()` — a summing helper hung on one field of the
 * morning brief, with no denominator, no repudiation term, and no name that
 * matched the metric the strategy documents talk about. A single metric nobody
 * derives is a slogan.
 *
 * This file derives it, from rows that already exist, and derives nothing else.
 * It adds no billing, touches no price, and issues no refund: those are
 * decisions, and this is a measurement. The two are kept apart on purpose —
 * a metric that lives inside the code that charges for it can be tuned by the
 * code that charges for it.
 *
 * ── WHAT IS REUSED RATHER THAN RESTATED ───────────────────────────────────
 *
 * Four rules already exist in `os-brief.js` and are imported, not copied:
 *
 *   · `verifiedHoursFromMissions()` — sums `unattended_hours` off
 *     `stwin.report.v1` runtime snapshots and returns `null`, never a
 *     wall-clock fallback, when nothing was measured. Its own comment records
 *     why the `else` branch was deleted: elapsed time is not evidence that
 *     anything was checked. VUH inherits that refusal by calling it rather
 *     than re-deriving hours. There is no `Date.parse` in this file, and a
 *     test asserts there is none.
 *   · `missionVerdict()` — the two independent graders (a Verdict row, a
 *     verified runtime snapshot) and the rule that a passing verdict citing no
 *     ledger chain is a claim, not a proof. Every "was this verified" question
 *     below goes through it, so this file and the founder's pill cannot
 *     disagree about one mission.
 *   · `runtimeSnapshotFromSteps()` — one reader for the snapshot payload.
 *   · `verdictsByMissionOrdered()` — WHICH VERDICT IS THE STANDING ONE. This was
 *     a local loop here that sorted on `attempt` alone. `attempt` is the field
 *     the verifier writes and the only ordering the schema guarantees, but it is
 *     not in the schema's `required` and nothing stops two rows sharing one — and
 *     `Array.prototype.sort` is stable, so a tie fell back to whatever order the
 *     query returned. The pills broke the same tie on `created_date` and then
 *     `id`, off the row rather than off the array, and `buildOSSnapshot` hands
 *     ONE `verdicts` array to both. Two comparators over one array is two
 *     standing grades for one mission in one payload. The loop is gone and the
 *     import is called directly at all three sites below — no local alias, whose
 *     initialiser would read the partner module while the cycle below is still
 *     evaluating. It also keeps this file clock-free: the comparator's date
 *     arithmetic lives on the other side of the import, where the grep in
 *     `test/vuh.test.js` does not reach and where its own tests do.
 *
 * The import edge is `vuh.js → os-brief.js` for those primitives and
 * `os-brief.js → vuh.js` for `buildVUH` alone, which `buildOSSnapshot` calls at
 * run time. Nothing in either file reads the other at module-evaluation time,
 * so the cycle is inert; `test/vuh.test.js` loads the pair in both orders to
 * keep it that way.
 *
 * ── §38, APPLIED ──────────────────────────────────────────────────────────
 *
 * Every number here is `null` when no row produced it. `null` is not zero, and
 * a UI that renders it as zero is reporting a measurement nobody made. Zero is
 * reserved for a real count of real rows: "no mission was ever repudiated" is a
 * finding; "nothing records repudiation" is an absence, and they are different
 * fields.
 */

import {
  missionVerdict,
  runtimeSnapshotFromSteps,
  verdictsByMissionOrdered,
  verifiedHoursFromMissions,
} from "./os-brief.js";
import { isTerminalMission } from "./machine-claim.js";
import { ESCALATION_PATTERN, escalationAnswerMeaning } from "./super-agent.js";

/** Canonical schema for the VUH block on the OS snapshot. */
export const VUH_SCHEMA = "sessiontwin.vuh.v1";

/**
 * The shape every unmeasurable component returns.
 *
 * It carries `count: null` and `measured: false` TOGETHER on purpose. A caller
 * that reads only `count` gets `null` and cannot accidentally add it to a sum;
 * a caller that renders the block gets a sentence explaining why the row does
 * not exist, instead of a zero that reads like good news.
 *
 * @param {string} why
 * @param {object} [extra]
 */
function unknown(why, extra = {}) {
  return { count: null, measured: false, why, citations: [], ...extra };
}

/** @param {string} why @param {object[]} citations @param {object} [extra] */
function measured(why, citations, extra = {}) {
  return { count: citations.length, measured: true, why, citations, ...extra };
}

/**
 * VERIFIED UNATTENDED HOURS.
 *
 * Two conditions, both from rows, and the mission must satisfy both:
 *
 *   1. an INDEPENDENT grader said it worked — `missionVerdict().verified ===
 *      true`. Not `status === "completed"`, which is the worker's own report.
 *   2. a `stwin.report.v1` runtime snapshot reported `unattended_hours` for it.
 *
 * A mission that passes (1) and not (2) contributes NOTHING and is counted
 * separately as `missions_verified_without_hours`. That is the honest shape:
 * we know it was verified, we do not know how long it ran unattended, and the
 * one thing we must never do is guess from `created_date → closed_at`. When
 * that count is above zero the reported figure is a FLOOR, and `hours_is_floor`
 * says so rather than leaving the reader to assume a total.
 *
 * `verifiedHoursFromMissions` filters to `status === "completed"` itself, so
 * this filters to the same set before calling it — otherwise the count of
 * contributing missions here and the count it summed there could differ, and
 * two numbers in one payload that disagree are worse than one number missing.
 *
 * @param {object} opts
 * @param {object[]} opts.missions
 * @param {Record<string, object[]>} [opts.stepsByMission]
 * @param {object[]} [opts.verdicts]
 */
export function verifiedUnattendedHours({
  missions = [],
  stepsByMission = {},
  verdicts = [],
}) {
  const latestVerdict = new Map();
  for (const [id, rows] of verdictsByMissionOrdered(verdicts)) {
    latestVerdict.set(id, rows[rows.length - 1]);
  }

  const contributing = [];
  const citations = [];
  let withoutHours = 0;

  for (const m of Array.isArray(missions) ? missions : []) {
    if (!m?.id) continue;
    if (m.status !== "completed") continue;
    const steps = stepsByMission[m.id] || [];
    const snap = runtimeSnapshotFromSteps(steps);
    const graded = missionVerdict(m, {
      verdict: latestVerdict.get(m.id) || null,
      snapshot: snap,
    });
    if (graded.verified !== true) continue;

    if (snap?.unattended_hours != null) {
      contributing.push(m);
      citations.push({
        type: "mission",
        id: m.id,
        verdict_source: graded.source,
        snapshot_schema: snap.schema,
        unattended_hours: snap.unattended_hours,
      });
    } else {
      withoutHours += 1;
    }
  }

  /* THE ONE ARITHMETIC, borrowed — AND HANDED THE EVIDENCE.
   *
   * `contributing` is already filtered to completed-and-independently-graded, so
   * the helper's own snapshot rule decides the sum and its own `null` decides the
   * absence. It used to be called with two arguments, which meant "trust me, I
   * graded these": the helper skipped `missionVerdict` entirely and the trust was
   * held open by an allowlist in a test naming this call site.
   *
   * `latestVerdict` is the same map the loop above graded from, so passing it
   * makes the helper re-derive the same verdict over the same rows and reach the
   * same set. Behaviour is unchanged and the trust is gone — the grade is now
   * checked on both sides of the handoff instead of asserted on one. Nothing in
   * `base44/shared` calls the two-argument form any more. */
  const hours = verifiedHoursFromMissions(contributing, stepsByMission, latestVerdict);
  const verifiedCount = contributing.length + withoutHours;

  return {
    /* null when no verified mission reported unattended hours. Never 0: zero
     * verified hours and no measurement of verified hours are different
     * claims, and only one of them is true here. */
    hours,
    hours_source: hours == null
      ? null
      : `runtime_snapshot:stwin.report.v1 × ${contributing.length}`,
    /* A LOWER BOUND, said out loud. `null` when nothing was verified at all —
     * there is no floor under an empty set. */
    hours_is_floor: verifiedCount === 0 ? null : withoutHours > 0,
    /* Pinned by a test. The wall-clock fallback was removed from
     * `verifiedHoursFromMissions` once; this constant is how the next reader
     * finds out it must not come back. */
    wall_clock_used: false,
    missions_verified: verifiedCount,
    missions_with_hours: contributing.length,
    missions_verified_without_hours: withoutHours,
    citations,
  };
}

/**
 * WORK THAT RAN TO A STOP AND NO INDEPENDENT GRADER PASSED.
 *
 * The counterpart to the function above, and the one the meter needs. VUH
 * counts what the company can stand behind; this counts what it cannot, over
 * the same rows and through the same grader, so the two numbers are complements
 * rather than two opinions.
 *
 * "Terminal" is `isTerminalMission` from `machine-claim.js` — the existing
 * spelling of completed/failed/refused — imported rather than restated. A
 * fourth list of terminal statuses is exactly the kind of drift that lets one
 * surface call a mission finished while another still counts it in flight.
 *
 * Three shapes land here and they are told apart by `grade`, not merged:
 *
 *   · `FAIL`        — a grader looked and said no.
 *   · `UNVERIFIED`  — nobody graded it, or a verdict passed it while citing no
 *                     ledger chain. `missionVerdict` already refuses to promote
 *                     that second case, and the refusal arrives here intact.
 *
 * `status === "completed"` buys nothing. That is the worker's own report, and a
 * worker's report is the one thing this whole file exists to not accept.
 *
 * WHY THIS IS A MEASUREMENT AND NOT A CHARGE. It counts missions; it does not
 * know what any of them cost, whether any of them was billed, or against which
 * month. Joining it onto money is a decision, it is made elsewhere, and the
 * caller that makes it has to say out loud that the join has no key.
 *
 * @param {object} opts
 * @param {object[]} opts.missions
 * @param {Record<string, object[]>} [opts.stepsByMission]
 * @param {object[]} [opts.verdicts]
 */
export function unverifiedTerminalMissions({
  missions = [],
  stepsByMission = {},
  verdicts = [],
} = {}) {
  const latestVerdict = new Map();
  for (const [id, rows] of verdictsByMissionOrdered(verdicts)) {
    latestVerdict.set(id, rows[rows.length - 1]);
  }

  const citations = [];
  let terminal = 0;

  for (const m of Array.isArray(missions) ? missions : []) {
    if (!m?.id) continue;
    if (!isTerminalMission(m)) continue;
    terminal += 1;

    const snap = runtimeSnapshotFromSteps(stepsByMission[m.id] || []);
    const graded = missionVerdict(m, {
      verdict: latestVerdict.get(m.id) || null,
      snapshot: snap,
    });
    if (graded.verified === true) continue;

    citations.push({
      type: "mission",
      id: m.id,
      status: m.status,
      grade: graded.label,
      verdict_source: graded.source,
    });
  }

  return measured(
    "A mission reached a terminal status and no independent grader passed it. Its own "
    + "status column is not a grader.",
    citations,
    { terminal_missions: terminal },
  );
}

/** The Approval pattern the tick writes for an escalated unverified close. */
const UNVERIFIED_CLOSE_PATTERN = `${ESCALATION_PATTERN}: unverified_close`;

/**
 * REGRET — work that was verified and then repudiated.
 *
 * The pricing thesis is "$9/VUH, refunded on 7-day regret". The rate that
 * thesis needs is a CUSTOMER's repudiation of an hour the user was billed for,
 * inside a seven-day window. Nothing in this repository records one. There is
 * no refund row, no regret row, no repudiation event; `billing.js` counts
 * mission starts — it used to call them "verified runs", and stopped once this
 * file made the difference legible — and it has no inverse operation at all
 * still. So `customer_regret` is UNKNOWN, and it says so
 * rather than reporting the zero that an empty table would otherwise produce.
 * That zero would have been the most flattering number in the product and the
 * least earned.
 *
 * What IS derivable is the system's repudiation of its OWN verifications, and
 * that is reported under its own name so nobody mistakes it for the customer's:
 *
 *   · `verdict_contradicted` — a Verdict row said PASS at attempt k and a later
 *     Verdict row said FAIL at attempt > k. The verifier withdrew its own
 *     grade. Sourced from Verdict rows, which carry `attempt` for exactly this.
 *   · `verified_then_terminal_failure` — the mission currently stands verified
 *     by an independent grader and its final status is `failed` or `refused`.
 *     The runtime declined to call done something a grader had passed.
 *
 * Both enter the rate. Its denominator is every mission an independent grader
 * EVER passed — not the currently-passing set, because a mission that was
 * repudiated no longer looks verified and would silently leave the denominator
 * it belongs in, deflating the rate exactly when it should rise.
 *
 * Two more things are recordable, are reported, and deliberately do NOT enter
 * the rate. Each says why in its own `why`.
 *
 * @param {object} opts
 * @param {object[]} opts.missions
 * @param {Record<string, object[]>} [opts.stepsByMission]
 * @param {object[]} [opts.verdicts]
 * @param {object[]} [opts.objectives]
 * @param {object[]} [opts.approvals]
 */
export function regret({
  missions = [],
  stepsByMission = {},
  verdicts = [],
  objectives = [],
  approvals = [],
}) {
  const byMission = verdictsByMissionOrdered(verdicts);
  const missionRows = (Array.isArray(missions) ? missions : []).filter((m) => m?.id);

  const everVerified = [];
  const contradicted = [];
  const terminalFailure = [];

  for (const m of missionRows) {
    const rows = byMission.get(m.id) || [];
    const snap = runtimeSnapshotFromSteps(stepsByMission[m.id] || []);

    /* Walk the verdicts in attempt order, grading each ONE through
     * `missionVerdict` so the ledger-binding rule applies here too: an unbound
     * pass is a claim, and a claim cannot be repudiated because it was never a
     * verification in the first place. */
    let sawPass = false;
    let passSource = null;
    let contradictedBy = null;
    for (const v of rows) {
      const graded = missionVerdict(m, { verdict: v, snapshot: null });
      if (graded.verified === true) {
        sawPass = true;
        passSource = v;
        continue;
      }
      if (graded.verified === false && sawPass && contradictedBy == null) {
        contradictedBy = v;
      }
    }
    /* A verified runtime snapshot is the second independent grader — through
     * `missionVerdict`, not off the boolean raw. An UNBOUND close still writes
     * `snapshot.verified: true`; that is the reporting machine's own word, and
     * reading it here while the pill reads UNVERIFIED would put a claim in the
     * denominator the founder was told was never a verification. */
    const snapGraded = missionVerdict(m, {
      verdict: rows[rows.length - 1] || null,
      snapshot: snap,
    });
    const snapPassed = snapGraded.verified === true;
    if (snapPassed) sawPass = true;

    if (!sawPass) continue;
    everVerified.push({
      type: "mission",
      id: m.id,
      verdict_id: passSource?.id ?? null,
      snapshot_verified: snapPassed,
    });

    if (contradictedBy) {
      contradicted.push({
        type: "mission",
        id: m.id,
        passed_at_attempt: Number(passSource?.attempt) || null,
        contradicted_at_attempt: Number(contradictedBy.attempt) || null,
        verdict_id: contradictedBy.id ?? null,
      });
      continue; // one mission is repudiated once, whichever way it was.
    }

    if (m.status === "failed" || m.status === "refused") {
      const standing = missionVerdict(m, {
        verdict: rows[rows.length - 1] || null,
        snapshot: snap,
      });
      if (standing.verified === true) {
        terminalFailure.push({
          type: "mission",
          id: m.id,
          status: m.status,
          verdict_source: standing.source,
        });
      }
    }
  }

  const repudiated = contradicted.length + terminalFailure.length;
  const denominator = everVerified.length;

  /* OBJECTIVE-LEVEL WITHDRAWAL, reported beside the rate and not inside it.
   *
   * An Objective carries `evidence` citations copied from Runtime facts at the
   * moment they were observed, so an objective whose evidence names a Verdict
   * and whose status is `cancelled` or `failed` is an outcome that had
   * independent verification behind it and ended repudiated anyway.
   *
   * It stays out of the rate because the rate's denominator counts MISSIONS,
   * and an objective's verdict evidence may belong to a step that really did
   * work inside an outcome that did not. Folding it in would count one thing in
   * two units. Reported because the founder should see it: it is the closest
   * row this system has to "we delivered and it was not wanted".
   */
  const withdrawn = (Array.isArray(objectives) ? objectives : [])
    .filter((o) => o?.id
      && (o.status === "cancelled" || o.status === "failed")
      && (Array.isArray(o.evidence) ? o.evidence : [])
        .some((e) => e?.type === "verdict" && e.id))
    .map((o) => ({
      type: "objective",
      id: o.id,
      status: o.status,
      verdict_ids: (o.evidence || [])
        .filter((e) => e?.type === "verdict" && e.id)
        .map((e) => e.id),
    }));

  /* THE FOUNDER SAYING NO TO A CLAIMED CLOSE.
   *
   * `super-agent.js` escalates `unverified_close` when a mission reaches a
   * terminal status with no Verdict and no verified snapshot, and the tick
   * writes that escalation as an Approval whose `pattern` is the reason token.
   * A `deny` on one is the founder repudiating a claim of success.
   *
   * It is NOT regret over verified work — by construction an `unverified_close`
   * was never verified, and the escalation's own question says so ("That is a
   * claim, not proof"). Counting it in the rate would let the numerator include
   * work the denominator never contained, which inflates a number the company
   * has every incentive to want small. So: measured, named, excluded.
   */
  const deniedClaims = (Array.isArray(approvals) ? approvals : [])
    .filter((a) => a?.id
      && a.answered === true
      && a.pattern === UNVERIFIED_CLOSE_PATTERN
      && escalationAnswerMeaning(a.answer) === "stop")
    .map((a) => ({
      type: "approval",
      id: a.id,
      mission_id: a.mission_id || null,
      objective_id: a.objective_id || null,
      answer: a.answer,
    }));

  return {
    /* THE NUMBER THE PRICING THESIS NEEDS. UNKNOWN, and it will stay UNKNOWN
     * until a row records a customer repudiating a billed hour. */
    customer_regret: unknown(
      "No row records a customer repudiating billed work. There is no refund entity, no "
      + "regret event and no seven-day window anywhere in base44/entities; billing.js counts "
      + "mission starts and has no inverse. Reporting 0% here would be reporting an empty "
      + "table as a result.",
      { rate_percent: null, rate_source: null },
    ),

    /* What the rows DO support, under a name that cannot be mistaken for the
     * customer's verdict on the work. */
    internal_repudiation: {
      /* null when nothing was ever verified — a rate over an empty denominator
       * is not 0%, it is undefined, and 0% would read as a perfect record. */
      rate_percent: denominator === 0
        ? null
        : Math.round((repudiated / denominator) * 1000) / 10,
      rate_source: denominator === 0
        ? null
        : `repudiated:${repudiated}-of-${denominator}-verified-missions`,
      repudiated,
      verified_ever: denominator,
      verified_ever_citations: everVerified,
    },

    components: {
      verdict_contradicted: measured(
        "A Verdict row passed this mission and a later Verdict row, at a higher attempt, failed it.",
        contradicted,
        { in_rate: true },
      ),
      verified_then_terminal_failure: measured(
        "An independent grader passed this mission and its final status is failed or refused.",
        terminalFailure,
        { in_rate: true },
      ),
      objective_outcome_withdrawn: measured(
        "An Objective citing Verdict evidence ended cancelled or failed. Counted in objectives, not "
        + "missions, so it is reported beside the rate rather than inside it.",
        withdrawn,
        { in_rate: false },
      ),
      claim_denied_by_founder: measured(
        "The founder denied a super-agent escalation for an unverified close. That repudiates a CLAIM "
        + "of success, not a verification — an unverified close was never verified — so it is excluded "
        + "from a rate whose denominator is verified work.",
        deniedClaims,
        { in_rate: false },
      ),
      /* The two components a real regret rate would need and no row carries. */
      refund_requested: unknown(
        "No entity records a refund request. Adding one is a billing decision, not a measurement.",
        { in_rate: false },
      ),
      repudiation_window_days: unknown(
        "The 7-day regret window is a pricing promise with no timestamp behind it: nothing records when "
        + "an hour was billed, so nothing can record whether a repudiation fell inside seven days of it.",
        { in_rate: false },
      ),
    },
  };
}

/**
 * The block `buildOSSnapshot` hangs under `vuh`.
 *
 * Assembled from the same rows the founder's dashboard already loaded — there
 * is no second query and no stored rollup. A stored VUH would drift from the
 * ledger it claims to summarise, and the whole point of this number is that
 * somebody can follow it back to a row.
 *
 * @param {object} opts
 */
export function buildVUH({
  missions = [],
  stepsByMission = {},
  verdicts = [],
  objectives = [],
  approvals = [],
} = {}) {
  return {
    schema: VUH_SCHEMA,
    verified_unattended_hours: verifiedUnattendedHours({
      missions,
      stepsByMission,
      verdicts,
    }),
    regret: regret({ missions, stepsByMission, verdicts, objectives, approvals }),
  };
}
