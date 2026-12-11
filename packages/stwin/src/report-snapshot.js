/**
 * Structured morning report — same truth as `stwin report`, machine-readable.
 * Deterministic: same ledger → same JSON bytes (modulo timestamps in meta).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * DEPLOY ORDER. READ THIS BEFORE SHIPPING A BUILD THAT CONTAINS THIS FILE.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `status` below is the LAST PRODUCER in the deploy chain, and 2026-08-31 it
 * gained a fourth word, `inconclusive`. This file is the end of the chain, not
 * the start, so it must be the LAST thing that ships:
 *
 *   0. `public.close_mission` widened to accept the fourth word.
 *      DONE — the host product's 2026-09-01 migration, and the gate was WATCHED
 *      REFUSING on a live throwaway cluster: `'completed'`, `'failed'`,
 *      `'refused'` and `'inconclusive'` each closed one mission; `'INCONCLUSIVE'`,
 *      `'banana'` and `''` each raised `invalid close status` and left the
 *      mission `running` with its lease held.
 *   1. Deploy the Edge functions — `report` AND `verify`. BOTH. `report`
 *      allow-lists the close status and `verify` holds its own CLOSED set; a
 *      word one of them knows and the other does not is a mission that closes
 *      and then cannot be read back.
 *   2. ONLY THEN may this file emit the word.
 *
 * WHAT HAPPENS IF THE ORDER IS BROKEN, so nobody has to derive it under
 * pressure: the operator tool's runner sends `snapshot?.status` straight through
 * to `cloudClose`. Ship this file ahead of step 1 and every mission that ends
 * INCONCLUSIVE is refused at close with HTTP 400 and the message
 * `invalid close status` — the mission stays `running`, holding its lease, and
 * the founder's Missions list stops advancing. The undo is to ship step 1, not
 * to narrow this file.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fold, fmtDuration } from "./state.js";
import { costIsReported, costState, unenforceable } from "./budget.js";
import { triage } from "./review.js";
import { graphContext, estimateGraphTokenSavings } from "./graph.js";
import { hashEvent, GENESIS } from "./log.js";

/** The one schema name for a head citation. Consumers match on this, not shape. */
export const LOCAL_HEAD_SCHEMA = "stwin.ledger.head.v1";

/**
 * The head of the hash chain this report was folded from.
 *
 * WHAT THIS PROVES, AND WHAT IT DOES NOT.
 *
 * It proves the report and the ledger are the same run: the head hash, the
 * sequence and the chain length are read off the events the fold consumed, and
 * `chain_ok` is the result of re-hashing every one of them here. A report whose
 * numbers were typed by hand cannot carry a head, because there is no chain
 * behind it to read one from.
 *
 * It does NOT prove the client is honest. Everything below is computed on the
 * machine that ran the mission, by the same process that wrote the ledger. A
 * client that forges an entire chain forges a valid head with it. `head_hmac`
 * is a MAC the RUNTIME holds the key for — it is carried so a holder of that key
 * can check the head later, OFFLINE; nothing on the receiving side can verify
 * it, and nothing downstream may present it as remote attestation. This is
 * binding, not attestation: it ties a verdict to a chain, so that a fabricated
 * verdict has to fabricate a chain too, and so that a real chain can be re-read
 * afterwards and disagreed with.
 *
 * `null` means "this ledger has no head to cite" — an empty log, or events that
 * never came from `Log.append` at all. `null` is not zero and must never render
 * as bound; see the operator tool's cloud consumer and the report function.
 *
 * @param {object[]} events   the exact events this snapshot was folded from
 * @param {string} [repo]     mission repo, for the `.stwin/head.json` sidecar
 * @returns {object|null}
 */
export function localLedgerHead(events, repo) {
  if (!Array.isArray(events) || events.length === 0) return null;
  const tail = events[events.length - 1];
  // No hash on the tail ⇒ these events did not come off a hash chain. Refuse to
  // invent one: an unknown head is null, never a zeroed or partial head object.
  if (!tail || typeof tail.hash !== "string" || !/^[0-9a-f]{64}$/.test(tail.hash)) return null;

  // Re-walk the chain we are about to cite. `verifyChain()` does this over the
  // file; this does it over the array the fold actually consumed, so the head
  // cannot describe a different set of events than the numbers beside it.
  let prev = GENESIS;
  let expectedSeq = 1;
  let chain_ok = true;
  let chain_reason = null;
  for (const e of events) {
    const { prev: p, hash, ...core } = e;
    if (p !== prev) { chain_ok = false; chain_reason = `prev-hash mismatch at seq ${e.seq}`; break; }
    if (e.seq !== expectedSeq) { chain_ok = false; chain_reason = `sequence gap at seq ${e.seq}`; break; }
    if (hashEvent(prev, core) !== hash) { chain_ok = false; chain_reason = `payload tampered at seq ${e.seq}`; break; }
    prev = hash;
    expectedSeq++;
  }

  // The keyed sidecar, when there is one to read. Unreadable is `null` — the
  // state "we did not look / could not tell" — and never `false`, which here
  // would claim we looked and found no signature.
  let keyed = null;
  let head_hmac = null;
  let head_json_agrees = null;
  if (repo) {
    try {
      const meta = JSON.parse(readFileSync(join(repo, ".stwin", "head.json"), "utf8"));
      keyed = typeof meta.head_hmac === "string" && meta.head_hmac.length > 0;
      head_hmac = keyed ? meta.head_hmac : null;
      head_json_agrees = meta.seq === tail.seq && meta.hash === tail.hash;
    } catch {
      keyed = null;
      head_hmac = null;
      head_json_agrees = null;
    }
  }

  return {
    schema: LOCAL_HEAD_SCHEMA,
    hash: tail.hash,
    seq: tail.seq,
    chain_length: events.length,
    chain_ok,
    chain_reason,
    keyed,
    head_hmac,
    head_json_agrees,
  };
}

/**
 * How this mission closes, in the MISSION STATUS vocabulary — four words, all
 * lowercase: `completed`, `failed`, `refused`, `inconclusive`.
 *
 * ── THE DEFECT THIS REPLACES, MEASURED ─────────────────────────────────────
 *
 *     status: verified ? "completed" : s.phase === "QUARANTINED" ? "refused" : "failed"
 *
 * Three words for a four-word verdict vocabulary, and none of the three means
 * "not graded". So every INCONCLUSIVE closed as `failed`: the founder's Missions
 * list said **Failed** while Mission Detail said **INCONCLUSIVE**, for the same
 * mission, at the same moment — two surfaces contradicting each other, and the
 * one the user scans first was the wrong one. Failed means FAILED; that said failed
 * about work nothing measured. The verdict word was already right here in the
 * fold and this line simply never read it.
 *
 * ── THE CASE TRAP. LOWERCASE, AND IT IS NOT A STYLE CHOICE. ────────────────
 *
 * STATUSES ARE LOWERCASE. VERDICTS ARE UPPERCASE. The asymmetry is how a reader
 * tells which vocabulary the user is holding, and the control plane ENFORCES it:
 * `public.close_mission` compares against exact lowercase literals with no
 * `lower()` anywhere in the predicate, so a close of `'INCONCLUSIVE'` raises
 * `invalid close status` and comes back as HTTP 400 — measured on a live
 * cluster, 2026-08-31. Do not "tidy" these four strings to match the verdict
 * words two lines below; that is not a cleanup, it is an outage.
 *
 * ── ABANDONED, DECIDED AND JUSTIFIED ───────────────────────────────────────
 *
 * ABANDONED maps to `failed`. Not to a new `abandoned` status and not to
 * `refused`, and both refusals are load-bearing:
 *
 *   `abandoned`  is deliberately NOT in the status vocabulary. The bounded-
 *                claims path already transitions a mission "claimed and
 *                abandoned 3x" to `failed`, so adding the word would put two
 *                opposite meanings on one string inside one vocabulary — the
 *                live collision at src/fleet/coordinator.js:472, where a fleet
 *                phase ends ABANDONED for a parent contract that WAS measured
 *                and FAILED. Mapping to `failed` keeps this file agreeing with
 *                the plane it reports to instead of coining a fifth word here.
 *   `refused`    already means "the Runtime refused an effect" in this product
 *                — it is what QUARANTINED closes as, one line up. Reusing it
 *                for "the supervisor gave up" would be a second collision, and
 *                worse than the first because both live in this function.
 *
 * A mission that was abandoned made a claim on the founder's budget and did not
 * deliver; `failed` is the honest word for that and it is not the lie this
 * change is fixing. The lie was calling UNMEASURED work failed.
 *
 * ── THE ORDER, AND WHY EACH BRANCH IS WHERE IT IS ──────────────────────────
 *
 * `verified` first, and it is NOT widened here. It is still phase COMPLETED and
 * at least one verdict and every verdict PASS — the whole forgery boundary a
 * hand-typed report has to get past. Nothing below can promote to `completed`.
 *
 * Then QUARANTINED and ABANDONED, because those are facts about the MISSION
 * that outrank what any predicate said. Then the verdict word, derived from
 * `s.verdicts` the same way src/verify.js derives it — a FAIL outranks an
 * INCONCLUSIVE, because one measured predicate that is wrong is a measurement.
 *
 * The remaining case is a mission that measured green and did not close
 * (phase VERIFYING, REPAIRING, RECOVERING, or a report taken mid-flight), and a
 * mission with no verdicts at all. Both are `inconclusive`: `completed` is
 * refused by `verified`, `refused` is untrue, and `failed` is the exact lie
 * being removed. Nothing measured this mission to a close, and that is what the
 * word says.
 *
 * @param {ReturnType<typeof fold>} s
 * @param {boolean} verified
 * @returns {"completed"|"failed"|"refused"|"inconclusive"}
 */
function missionStatus(s, verified) {
  if (verified) return "completed";
  if (s.phase === "QUARANTINED") return "refused";
  if (s.phase === "ABANDONED") return "failed";

  // The verdict word, derived from the per-predicate rulings this snapshot
  // already renders under `verdicts` — not from a self-declared word, for the
  // same reason `verified` is not: a report that names its own verdict is a
  // report that can type one. An empty list is NOT a pass here; that is the
  // `[].every` scar, and it falls through to `inconclusive` below.
  let failed = 0;
  let inconclusive = 0;
  for (const v of s.verdicts) {
    if (v.status === "FAIL") failed += 1;
    else if (v.status !== "PASS") inconclusive += 1;
  }
  if (failed > 0) return "failed";
  if (inconclusive > 0) return "inconclusive";

  // Everything left over: no verdicts at all, a `VerificationVerdict` whose
  // results could not be read (`s.verdictResultsMissing`), or every predicate
  // green in a mission that never reached COMPLETED. Not measured to a close.
  return "inconclusive";
}

/**
 * @param {object[]} events
 * @param {{ repo?: string, gitBase?: string, gitHead?: string }} [opts]
 */
export function compileReportSnapshot(events, opts = {}) {
  const s = fold(events);
  const eff = [...s.effects.values()];
  const generated_at = new Date().toISOString();

  let triageResult = null;
  if (s.baseRev && opts.repo) {
    try {
      const t = triage(opts.repo, s.baseRev, opts.gitHead || "HEAD", {
        protectedPaths: (s.contract?.invariants || []).flatMap((i) => i.paths || []),
      });
      if (!t.error) {
        triageResult = {
          semantic_count: t.semantic?.length ?? 0,
          mechanical_count: t.mechanical?.length ?? 0,
          semantic: (t.semantic || []).slice(0, 20).map((h) => ({
            file: h.file,
            reason: h.reason,
          })),
        };
      }
    } catch {
      triageResult = null;
    }
  }

  const verified = s.phase === "COMPLETED"
    && s.verdicts.length > 0
    && s.verdicts.every((v) => v.status === "PASS");
  /* Human inputs are the decisions a HUMAN resolved — `stwin decide` appends
   * DecisionResolved{author:"human"}, folded into `decisions_resolved`.
   *
   * This used to count `s.decisions`, which is folded from DecisionRecorded:
   * the participant's own `stwin record decision` body, spread verbatim. So a
   * night where a human answered two questions reported 0, and a night where
   * nobody answered anything but the participant wrote `"author":"human"` into
   * three records reported 3. Authorship is never read from a payload the
   * participant wrote. */
  const humanInputs = s.decisions_resolved.filter((d) => d.author === "human").length;

  let codeContext = null;
  let graphTokenSavingsEstimate = null;
  if (opts.repo && s.goal) {
    const ctx = graphContext(opts.repo, s.goal);
    if (ctx?.lines?.length) {
      codeContext = {
        digest: ctx.digest,
        lines: ctx.lines,
        shown: ctx.shown,
        node_count: ctx.nodeCount,
        truncated: ctx.truncated,
      };
      graphTokenSavingsEstimate = estimateGraphTokenSavings(ctx);
    }
  }

  return {
    schema: "stwin.report.v1",
    generated_at,
    mission_id: s.id,
    goal: s.goal,
    phase: s.phase,
    verified,
    passed: verified,
    // lowercase, DELIBERATELY. See missionStatus() — the next reader will want
    // to "fix" this to match the UPPERCASE verdict words, and the control plane
    // answers a close of `'INCONCLUSIVE'` with HTTP 400.
    status: missionStatus(s, verified),
    unattended_ms: s.unattendedMs,
    unattended_hours: Math.round((s.unattendedMs / 3600000) * 100) / 100,
    unattended_human: fmtDuration(s.unattendedMs),
    spend_usd: costIsReported(s) ? s.spendUsd : null,
    // The state beside the number, because a consumer holding `null` cannot
    // otherwise tell "nobody reported" from "reports arrived carrying no money"
    // — and those are different findings about a mission. `measured` is the
    // only state in which `spend_usd` is a number.
    spend_usd_state: costState(s),
    spend_usd_estimated: (s.costEstimated || 0) > 0 ? s.spendUsdEstimated : null,
    cost_reports: s.costReports || 0,
    cost_measured: s.costMeasured ?? null,
    cost_unavailable: s.costUnavailable ?? null,
    // Which declared caps could not have refused anything on this mission. A
    // morning report that shows a $200 ceiling beside `spend_usd: null` is
    // showing a gate nobody could have tripped; this names it.
    budget_unenforceable: unenforceable(s),
    // Same honesty as spend_usd: a sum nobody measured is null, never 0. The
    // unmeasured count rides beside it so a consumer can tell "0 reported"
    // from "reports arrived without measurements".
    spend_tokens: (s.tokenReports || 0) > 0 ? s.spendTokens.input + s.spendTokens.output : null,
    tokens_unmeasured: s.tokensUnmeasured || 0,
    graph: s.graph
      ? { digest: s.graph.digest, node_count: s.graph.nodeCount, build_ms: s.graph.buildMs }
      : null,
    code_context: codeContext,
    graph_token_savings_estimate: graphTokenSavingsEstimate,
    effects_count: eff.length,
    crashes_count: s.crashes.length,
    swaps_count: s.swaps.length,
    handovers_count: s.handovers.length,
    human_inputs: humanInputs,
    verdicts: s.verdicts.map((v) => ({
      id: v.id,
      status: v.status,
      detail: v.detail || null,
    })),
    denials: s.denials.map((d) => ({
      kind: d.kind,
      target: d.target,
      rule: d.rule,
    })),
    crashes: s.crashes.map((c) => ({
      ts: c.ts,
      reason: c.reason,
    })),
    triage: triageResult,
    summary: buildSummaryText(s, verified, humanInputs, triageResult),
    citations: {
      ledger_events: events.length,
      last_seq: events.length ? (events[events.length - 1]?.seq ?? events.length - 1) : 0,
      // The two integers above are a count and an index — a caller can type them.
      // This is the thing only the chain can produce, and it is the ONE copy:
      // every wire field and every row downstream carries this object verbatim
      // rather than re-deriving a second head from the same events.
      local_head: localLedgerHead(events, opts.repo),
    },
  };
}

/**
 * Why the night ended, in the words of whatever ended it.
 *
 * First choice is the reason recorded on the terminal phase change itself, which
 * every abandon path now carries. The scan over supervisor decisions stays for
 * ledgers written before that existed — and it no longer requires the decision
 * to be LABELLED "abandon": a rehearsal ended on `verdict-refused` with the
 * sentence "refused by work-happened, and no repair headroom" sitting in the
 * ledger, and this function returned null, so the report said only ABANDONED.
 * Silence reads as nothing-to-say rather than did-not-look.
 *
 * Any decision that ends a mission is a decision worth quoting; the last one
 * with something to say is the one that ended it.
 */
export function lastAbandonReason(s) {
  if (typeof s?.phaseReason === "string" && s.phaseReason.trim()) return s.phaseReason;
  const rows = Array.isArray(s.supervisorDecisions) ? s.supervisorDecisions : [];
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i]?.reason) return String(rows[i].reason);
  }
  return null;
}

function buildSummaryText(s, verified, humanInputs, triageResult) {
  const parts = [
    s.goal,
    verified ? "COMPLETE · VERIFIED" : s.phase,
    `${fmtDuration(s.unattendedMs)} unattended`,
    `human inputs: ${humanInputs}`,
  ];
  if (triageResult?.semantic_count) {
    parts.push(`${triageResult.semantic_count} semantic hunks for review`);
  }
  if (s.denials.length) parts.push(`${s.denials.length} blocked effect(s)`);
  if (s.crashes.length) parts.push(`${s.crashes.length} crash(es) recovered`);
  const abandon = s.phase === "ABANDONED" ? lastAbandonReason(s) : null;
  if (abandon) parts.push(abandon.slice(0, 240));
  return parts.join(" · ");
}
