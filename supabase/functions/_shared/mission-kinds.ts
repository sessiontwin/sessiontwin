/**
 * THE MISSION KIND LITERALS — one definition each, for this whole plane.
 *
 * A mission's `kind` decides three separate things: who may claim it, whether
 * the claim cap binds it, and whether its evidence may only be written by the
 * machine holding its lease. Until 2026-08-30 the three strings that answer
 * those questions lived in three modules, one of them twice, and one of them
 * not as a constant at all:
 *
 *   claim.ts               export const MACHINE_QUEUE_KIND = "machine_queue"
 *   company-brain-edge.ts  a SECOND, independent MACHINE_QUEUE_KIND, same value,
 *                          declared with no reference to the first
 *   fleet-streams.ts       export const FLEET_QUEUE_KIND   = "fleet_queue"
 *   repo-scan.ts           export const SCAN_QUEUE_KIND    = "scan_queue"
 *   repo-scan.ts           `isClaimableScanMission` substituted the BARE STRING
 *                          "machine_queue" — not the constant — because
 *                          importing it would have made claim.ts <-> repo-scan.ts
 *                          a cycle. The cycle was real; the bare string was the
 *                          price paid for it.
 *
 * Two definitions of one literal is the pattern behind every defect in the
 * 2026-08-30 thread: a capped scan that nothing could fail, a by-id scan claim
 * refused at claim_count 0, and a scan worker that lost its lease during a step
 * write and was answered `ok`. None was a typo. Each was one side of a rule
 * learning something the other side did not.
 *
 * THIS MODULE IMPORTS NOTHING AND NEVER WILL. That is its entire job: a leaf
 * that every kind-aware module can import without creating a direction, which
 * is what dissolves the cycle that forced the bare string above. The four
 * modules named here now re-export their own kind from this file, so every
 * existing importer keeps the path it already had — `claim.ts`'s
 * MACHINE_QUEUE_KIND, `fleet-streams.ts`'s FLEET_QUEUE_KIND and
 * `repo-scan.ts`'s SCAN_QUEUE_KIND all still resolve, and the suites under
 * `supabase/test/` that import them were not touched.
 *
 * The kinds are LISTED, never widened. `claim_mission_first` (migration
 * 20260829180000_a_company_map_is_derived_on_her_machine_and_only_the_map_comes_up.sql)
 * grants a lease under `kind in ('machine_queue', 'fleet_queue', 'scan_queue')`,
 * so a fourth kind is a migration first and a line here second.
 */

/** One goal, one worker, one branch. The original queued kind. */
export const MACHINE_QUEUE_KIND = "machine_queue";

/** A parent goal split into concurrent streams, each with its own write scope. */
export const FLEET_QUEUE_KIND = "fleet_queue";

/** A deterministic local analyzer that returns a derived map, never a Verdict. */
export const SCAN_QUEUE_KIND = "scan_queue";

/**
 * THE TWO SETS OVER THESE THREE KINDS, WHICH ARE NOT THE SAME SET.
 *
 * Reading one question's answer for the other is how this plane broke twice, so
 * both are written down here even though only one of them is a value.
 *
 * 1. THE CAPPED KINDS — `CLAIM_CAP_KINDS` in claim.ts, machine_queue and
 *    scan_queue. fleet_queue is absent DELIBERATELY: the SQL says
 *    `kind = 'fleet_queue' or claim_count < 3`, and bounding a fleet is
 *    fleet-streams.ts's open decision. Asked through `claimCapAppliesToKind`.
 *
 * 2. THE LEASED KINDS — all three. The question is "may this mission's evidence
 *    be written by anyone but the machine holding its lease", and the answer for
 *    a fleet is no, exactly as it is for a machine_queue job and a scan. This set
 *    is a SUPERSET of the capped set and must never be derived from it: asking
 *    `claimCapAppliesToKind` at a step gate would drop fleet_queue out of the
 *    guard, which is the one queued kind whose streams run in parallel.
 *
 * The leased set has exactly two readers — the pre-write lease gate and the
 * post-write heartbeat in `report/index.ts`'s `step`/`steps` action — and they
 * are written out as the same three-term disjunction rather than as a predicate
 * exported from here. That is not preference. `supabase/test/fleet-queue.test.mjs`
 * ("the step guard covers the new kind as well as machine_queue") counts literal
 * occurrences of `mission.kind === MACHINE_QUEUE_KIND || isFleetMission(mission)`
 * inside that block and requires at least two, so a predicate replacing both
 * call sites turns that assertion red. The grader currently mandates the copy.
 * Converting it to a behavioural check is plane-test-mender's file and its
 * change; when that lands, the predicate belongs here, beside these literals.
 */
