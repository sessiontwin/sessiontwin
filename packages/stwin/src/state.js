// MissionState is derived. It is never written, never patched, never migrated.
// Delete it and it comes back identical.

// The only import this module has, and it is a PREDICATE rather than data: the
// fold stays pure and total. `EffectProposed` has to answer "does this identity
// already have a live claim on the lifecycle", and that question is also asked
// in `bin/stwin.js` before the event is appended — so it is asked once, here and
// there, from one definition.
import { reattemptable } from "./effects.js";

/**
 * Derive MissionState from the ledger. Pure, total, and the only way state is
 * ever produced — there is no setter anywhere in this codebase.
 * @param {object[]} events
 * @returns {object} MissionState
 */

/** A token report counts only when it is a complete, finite, non-negative
 *  measurement. Anything else — absent, NaN, a string, a negative — folds to
 *  "unmeasured", never to zero. */
const finiteCount = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
function isMeasuredTokens(t) {
  return !!t && finiteCount(t.input) && finiteCount(t.output) &&
    (t.cachedInput == null || finiteCount(t.cachedInput));
}

/**
 * What state is ONE cost report's money in?
 *
 * The single place the three states are derived, and they are derived from the
 * values rather than read from a `state:` field somebody wrote beside them — a
 * record whose declared state contradicts its number is a record with no
 * readable answer at all.
 *
 *   measured     `usd` is a finite, non-negative number. A provider said so.
 *   estimated    no usable `usd`, but a usable `usdEstimated`. Somebody computed
 *                it. Summed SEPARATELY, never into `spendUsd`, and never
 *                printed without a `~`.
 *   unavailable  neither. Nobody knows what this cost.
 *
 * `usd: null` is the third case and it is the one that mattered:
 * `src/supervise.js:726` writes exactly that whenever a launch reported tokens
 * and no money, and the fold used to add `0` and count an arrival — which is
 * how one tokens-only launch turned `$—` into `$0` on the status line, the
 * brief and the morning report at once.
 *
 * @param {object|null|undefined} p  a BudgetConsumed payload
 * @returns {{state: "measured"|"estimated"|"unavailable", usd: number|null}}
 */
export function usdMeasurement(p) {
  if (finiteCount(p?.usd)) return { state: "measured", usd: p.usd };
  if (finiteCount(p?.usdEstimated)) return { state: "estimated", usd: p.usdEstimated };
  return { state: "unavailable", usd: null };
}

/**
 * WHAT A PARTICIPANT WRITES, AND WHAT ITS SUCCESSOR READS — one vocabulary.
 *
 * `stwin record` appended the body verbatim and the fold below spread it with
 * `...p`, so every shape was accepted and no shape was guaranteed. The CLI's
 * own usage string said `{"text":"…"}` while `brief.js` read `d.choice` and
 * `recover.js` built the handover answer key from the same field. A
 * participant that obeyed the instruction the runtime printed produced, run
 * end to end on 2026-08-30:
 *
 *     $ stwin record decision '{"text":"use sqlite, not postgres, …"}'   → exit 0
 *     ## DECISIONS ALREADY MADE — do not relitigate
 *     - seq 6: undefined
 *              ↳ undefined
 *
 * The usage string was the SYMPTOM. Measured underneath it: `record` validated
 * nothing at all, so `{}` and `{"foo":1}` were hash-chained into an append-only
 * ledger and folded into `s.decisions` — a record that asserts nothing, that no
 * reader can render and that nobody can ever contradict. And because
 * `gradeGate()` stringifies the answer key, `[undefined]` became the string
 * `"undefined"`, so answering `"u"` passed the handover gate with
 * `vacuous:false` — rule 11 exactly: the check did not fail, it ceased to
 * exist, and the ledger recorded its absence as a pass.
 *
 * So the vocabulary lives HERE, in the fold, and not in each renderer. The fold
 * is the only way state is ever produced, which makes `s.decisions[i].choice`
 * a string for every reader written afterwards — including the ones nobody has
 * written yet. Patching `brief.js` alone is how `recover.js` was missed.
 *
 * Generous on the way IN, strict on the way OUT: every shape this runtime has
 * ever advertised is accepted, and what comes out is either a string or an
 * explicit `null` that a renderer must handle. A successor reading a brief is
 * the last person who can afford a schema argument, and an OLD ledger written
 * in the wrong shape must still read — a fix that blanks existing records is
 * worse than the bug it closes.
 */
/**
 * A usage field whose example must be LIVE, not a placeholder.
 *
 * `recordUsage()` was generated from the fields the READERS read, which is what
 * closed the `{"text":"…"}` drift — and nothing compared it against what the
 * WRITER accepts. So the CLI printed
 * `stwin record assumption '{"claim":"…","expiresAt":"…"}'` and then refused
 * that exact body, because `cmdRecord`'s expiry check cannot parse `"…"` as a
 * date. The same defect as `- seq 6: undefined` with its sign flipped: the two
 * halves of one vocabulary, still not compared. An instruction you cannot obey
 * is not an instruction.
 */
const LIVE_TIMESTAMP = "@iso-timestamp";

export const RECORD_KINDS = Object.freeze({
  decision:    { event: "DecisionRecorded",    head: "choice",   body: "rationale",
                 usage: { choice: "…", rationale: "…" } },
  "ruled-out": { event: "ApproachRuledOut",    head: "approach", body: "why",
                 usage: { approach: "…", why: "…" } },
  assumption:  { event: "AssumptionRecorded",  head: "claim",    body: null,
                 usage: { claim: "…", expiresAt: LIVE_TIMESTAMP } },
  constraint:  { event: "ConstraintRecorded",  head: "path",     body: null,
                 usage: { path: "…" } },
});

/** Every spelling a head field has been written under, canonical name first. */
const HEAD_ALIASES = ["choice", "approach", "claim", "path", "decision", "constraint",
                      "text", "summary", "title"];
/** Every spelling a body field has been written under. */
const BODY_ALIASES = ["rationale", "why", "because", "reason", "detail", "details", "evidence"];

/** The first non-empty string among `keys`, or null. A non-string is not a
 *  sentence a successor can read, so it is not a candidate. */
function firstString(p, keys) {
  for (const k of keys) {
    const v = p?.[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** `RECORD_KINDS[kind]`, or null — never `Object.prototype.toString`.
 *  `kind` is chosen by the participant, and an object literal answers to eight
 *  names nobody put in it (src/adapters.js:226 closed the same hole for effect
 *  kinds; this is the `record` end of it). */
export function recordKind(kind) {
  return Object.hasOwn(RECORD_KINDS, kind) ? RECORD_KINDS[kind] : null;
}

/**
 * Split a recorded body into the line a reader scans and the text they read
 * when it matters.
 *
 * Both, always: truncating to the headline throws away the measurement that
 * made the record worth keeping, and showing only the body makes a list of
 * decisions unscannable.
 *
 * @param {string} kind  a key of RECORD_KINDS
 * @param {object} p     the recorded payload, in any shape
 * @returns {{head: string|null, body: string|null}}  head null ⇒ nothing readable
 */
export function readRecord(kind, p) {
  if (!recordKind(kind)) return { head: null, body: null };
  const k = RECORD_KINDS[kind];
  const order = (canon, aliases) => [canon, ...aliases.filter((a) => a !== canon)];
  const head = firstString(p, order(k.head, HEAD_ALIASES));
  const body = k.body ? firstString(p, order(k.body, BODY_ALIASES)) : null;
  // A rationale with no choice still says something. Promote it rather than
  // dropping a record whose author wrote only the half they cared about.
  if (head === null) return { head: body, body: null };
  const nl = head.indexOf("\n");
  if (nl === -1) return { head, body };
  const rest = head.slice(nl + 1).trim() || null;
  return { head: head.slice(0, nl).trim(), body: body && rest ? `${body}\n${rest}` : (body || rest) };
}

/** Does this body carry anything any reader will ever show? Asked at the
 *  keyboard, where whoever typed it can still fix it. */
export function isRenderableRecord(kind, p) {
  return readRecord(kind, p).head !== null;
}

/** The exact JSON the CLI and the brief print as the way to write this kind.
 *  Generated, not spelled — the two strings drifted apart once already, and a
 *  string that is computed from the reader's own field names cannot drift. */
export function recordUsage(kind) {
  const k = recordKind(kind);
  if (!k) return null;
  // Every printed example must be a body this CLI would accept if it were
  // pasted back — see LIVE_TIMESTAMP above for the one that was not.
  return JSON.stringify(Object.fromEntries(Object.entries(k.usage).map(
    ([f, v]) => [f, v === LIVE_TIMESTAMP ? new Date(Date.now() + 2 * 3600e3).toISOString() : v])));
}

/** What a reader prints when a record carries nothing readable. Never
 *  `undefined`: on a successor's screen that is indistinguishable from "there
 *  was nothing to say", which is the one thing it does not mean. */
export const UNREADABLE_RECORD =
  "(this record carried no field any reader renders — `stwin log` has the raw entry)";

export function fold(events) {
  const s = {
    id: null,
    goal: null,
    phase: "DRAFT",
    participant: null,
    participantAlive: false,
    startedAt: null,
    unattendedMs: 0,
    lastAttendedAt: null,
    fencingToken: 0,
    effects: new Map(),
    decisions: [],
    ruledOut: [],
    constraints: [],
    assumptions: [],
    contract: null,
    policy: null,
    budget: null,
    baseRev: null,
    // What the start-check's runner reported it executed (src/spec.js). `null`,
    // not `{}`: a mission started before this existed has NOT been found clean.
    spec: null,
    budgetExhausted: false,
    budgetWarnings: [],
    handoverAcknowledged: false,
    lastStrategy: null,
    verdicts: [],
    // `false` before any verdict, because nothing has failed to be read yet.
    verdictResultsMissing: false,
    denials: [],
    crashes: [],
    handovers: [],
    envelopes: new Map(),
    decisions_pending: new Map(),
    decisions_resolved: [],
    // Time this mission spent blocked on a human, and the still-open window.
    // `awaitedHumanMs` is closed windows only; a wait that has not ended yet is
    // charged live by `consumed()` from `awaitSince`, so a mission sitting on an
    // unanswered question does not quietly accrue budget while it waits.
    awaitedHumanMs: 0,
    awaitOpen: 0,
    awaitSince: null,
    // `DecisionQueued` events whose id was already open. Concurrent proposals
    // of one effect queue the same id twice; each is counted here instead of
    // in `awaitOpen`, so one answer still closes the wait.
    decisionsQueuedDuplicate: 0,
    receipts: [],
    twinDecisions: [],
    twinOverrides: [],
    swaps: [],
    repairs: 0,
    quarantine: null,
    completedAt: null,
    spendUsd: 0,
    // ARRIVALS, not measurements. Kept because a report that arrived is a fact
    // about the mission whatever it carried — `test/tokens.test.js` pins it —
    // and deliberately no longer the thing any money surface reads.
    costReports: 0,
    costMeasured: 0,
    costEstimated: 0,
    costUnavailable: 0,
    spendUsdEstimated: 0,
    spendTokens: { input: 0, output: 0, cachedInput: 0 },
    tokenReports: 0,
    tokensUnmeasured: 0,
    graph: null,
    effectsProposed: 0,
    supervisorDecisions: [],
    phaseReason: null,
    // SEC-18: content this machine did not author reached the participant's
    // context without an effect the ledger could name (an allowlisted MCP read
    // is inert to the policy — no proposal — but its RESULT is external text).
    // Read by `deriveTaint` (src/init.js). Append-only; nothing folds it away.
    untrustedContent: [],
  };

  for (const e of events) {
    const p = e.payload;
    switch (e.type) {
      case "MissionCreated":
        s.id = p.id; s.goal = p.goal; s.startedAt = e.ts;
        s.contract = p.contract; s.policy = p.policy;
        s.constraints = p.constraints || [];
        s.budget = p.budget || null;
        s.baseRev = p.baseRev || null;
        s.spec = p.spec || null;
        break;

      case "MissionPhaseChanged":
        s.phase = p.to;
        // Why the last move happened, when the mover said. A terminal phase with
        // no cause is a night nobody can triage in the morning.
        s.phaseReason = p.reason || null;
        break;

      case "ComprehensionGateResult":
        if (p.passed !== false) s.handoverAcknowledged = true;
        break;

      // Legacy ledgers — superseded by ComprehensionGateResult (2026-08-07).
      case "ComprehensionGatePassed":
        s.handoverAcknowledged = true;
        break;

      case "LeaseAcquired":
        s.fencingToken = p.fencingToken;
        s.participant = p.participant;
        s.participantAlive = true;
        break;

      case "ParticipantDied":
        s.participantAlive = false;
        s.handoverAcknowledged = false; // successor must receive a fresh handover record
        (p.clean ? s.handovers : s.crashes).push({ ts: e.ts, reason: p.reason, participant: s.participant });
        break;

      case "ParticipantSwapped":
        s.swaps.push({ ts: e.ts, from: p.from, to: p.to, reason: p.reason });
        break;

      case "EffectProposed":
        // An id names one effect for the life of a mission.
        //
        // This used to `set` unconditionally, so a second proposal for the same
        // identity reset a live effect's status (`5-c`). `reversibility` is
        // outside the identity, so re-proposing with a different one hashes the
        // same and the fold overwrote a `STARTED` write with `PROPOSED` — and
        // once policy denied that second proposal, with `DENIED`. Either value
        // empties the ambiguity set, which is the *only* guard on
        // EXECUTING → VERIFYING, while the write is still outstanding. Worse,
        // `reconcile()` filters on `status === "STARTED"` (src/recover.js:37),
        // so the effect becomes permanently invisible to the mechanism that
        // exists to resolve it.
        //
        // The event is still in the ledger; nothing is discarded. What changes
        // is that the derived state never walks backwards.
        //
        // …and "never walks backwards" is not the same sentence as "never walks
        // again", which is what this guard said for a year. `reattemptable`
        // (src/effects.js) draws the line the two layers were missing: a live
        // effect is still protected exactly as `5-c` requires, and a SETTLED
        // effect of a re-runnable kind — `test.run`, `build.run`, `file.read` —
        // may begin a second attempt under its own identity. Without this, a
        // second `npm test` after a fix landed on a record still carrying the
        // first attempt's `evidence` and `resolvedSeq`, and `reconcile()` would
        // have been reading attempt 1's baseline for attempt 2.
        //
        // One rule, one implementation. `bin/stwin.js` asks the same function
        // before it appends — the `relPath`/`sameTree` scar in hooks/lib.mjs is
        // what one question with two implementations costs, and the copy that
        // gets missed is always the one that authorises.
        if (reattemptable(s.effects.get(p.id))) {
          s.effects.set(p.id, { ...p, status: "PROPOSED", proposedSeq: e.seq });
        }
        // Counted from the events rather than from `effects.size` because two
        // effects can collide onto one identity (finding 5-b) and the map would
        // then under-report what the participant actually did. Deliberately
        // outside the guard above, so `work.proposed` keeps the meaning D0.2's
        // completion guard reads.
        s.effectsProposed++;
        break;

      case "EffectDenied": {
        const ef = s.effects.get(p.id);
        if (ef) ef.status = "DENIED";
        s.denials.push({ ts: e.ts, id: p.id, kind: ef?.kind, target: ef?.target, rule: p.rule, reason: p.reason });
        break;
      }

      case "EffectAuthorized": {
        const ef = s.effects.get(p.id);
        if (ef) { ef.status = "AUTHORIZED"; ef.rule = p.rule; }
        break;
      }

      case "EffectStarted": {
        const ef = s.effects.get(p.id);
        // `headBefore` must survive onto the folded effect, because the probe
        // that reads it runs during `reconcile()` after a crash — where the only
        // thing that exists is the fold. Written by the runtime at the fsync'd
        // start moment; absent on ledgers recorded before it was, which the
        // probe treats as "cannot tell" rather than as failure.
        if (ef) { ef.status = "STARTED"; ef.startedSeq = e.seq; if (p.headBefore) ef.headBefore = p.headBefore; }
        break;
      }

      case "EffectResolved": {
        const ef = s.effects.get(p.id);
        if (ef) { ef.status = p.outcome; ef.evidence = p.evidence; ef.resolvedSeq = e.seq; }
        break;
      }

      // The raw payload is kept whole — the fold never discards what was
      // written — and the canonical pair is DERIVED on top of it, so
      // `d.choice` is a string or an explicit null for every reader, including
      // ones written years from now. See RECORD_KINDS above for the measurement
      // that made this necessary.
      case "DecisionRecorded": {
        const r = readRecord("decision", p);
        s.decisions.push({ seq: e.seq, ts: e.ts, ...p, choice: r.head, rationale: r.body });
        break;
      }

      case "ApproachRuledOut": {
        const r = readRecord("ruled-out", p);
        s.ruledOut.push({ seq: e.seq, ts: e.ts, ...p, approach: r.head, why: r.body });
        break;
      }

      case "ConstraintRecorded": {
        // Constraints were the one kind that already normalised its aliases —
        // which is why nobody noticed the other three did not.
        const path = readRecord("constraint", p).head;
        if (path && !s.constraints.includes(path)) s.constraints.push(path);
        break;
      }

      case "AssumptionRecorded":
        s.assumptions.push({ seq: e.seq, claim: readRecord("assumption", p).head,
                             expiresAt: p.expiresAt, valid: true });
        break;

      case "AssumptionInvalidated": {
        const a = s.assumptions.find((x) => x.claim === p.claim);
        if (a) a.valid = false;
        break;
      }

      case "VerificationVerdict":
        // One malformed event must not take down every reader of the evidence.
        //
        // This was `s.verdicts = p.results`, unguarded, and `s.verdicts` is read
        // by `brief.js` (`.find`), by `state.js` itself (`for…of`, `.length`)
        // and by `report-snapshot.js` (`.length`). A `VerificationVerdict`
        // whose `results` is absent — a hand-written event, a truncated append,
        // an older writer — therefore made all three throw.
        //
        // And the throw is not where it stops. `morning`'s
        // `stwinReportSnapshot()` catches it and returns `null`, so the mission
        // closes in the cloud with **no evidence blob at all**. A single
        // malformed line deletes the record of everything that happened.
        //
        // Coerced to an array so nothing throws, and the coercion is RECORDED
        // rather than hidden: `verdictResultsMissing` distinguishes "this
        // verdict listed no outcomes" from "this verdict's outcomes could not
        // be read", which is the same unknown-is-not-empty rule this fold
        // already keeps for `uncommitted`, `drift` and `tokens`.
        s.verdicts = Array.isArray(p.results) ? p.results : [];
        s.verdictResultsMissing = !Array.isArray(p.results);
        s.lastVerdict = p.verdict;
        s.lastVerifier = p.verifier;
        break;

      case "CompletionRejected":
        break;

      case "RepairStarted":
        s.repairs++;
        s.lastStrategy = p.strategy || null;
        break;

      case "MissionQuarantined":
        s.quarantine = p;
        break;

      case "MissionCompleted":
        s.completedAt = e.ts;
        break;

      case "PreauthorizationIssued":
        s.envelopes.set(p.id, { ...p, uses: 0, revoked: false });
        break;

      case "PreauthorizationUsed": {
        const env = s.envelopes.get(p.id);
        if (env) env.uses++;
        break;
      }

      case "PreauthorizationRevoked": {
        const env = s.envelopes.get(p.id);
        if (env) env.revoked = true;
        break;
      }

      // Queueing a question defers the effect that raised it. These were once
      // two events, and a reader that landed between them saw an open question
      // whose effect was not yet deferred — resolved the question, skipped the
      // effect, and left the mission unable to complete. One fact, one event.
      case "DecisionQueued": {
        // The clock stops while the mission is waiting for a person.
        //
        // MEASURED on a live self-build mission, 2026-08-10: it spent **14 of
        // its 60 wall-clock minutes** blocked on four queued decisions — all of
        // them harmless (`grep`, a module load, its own test suite) — and then
        // died at the wall budget with the work written but not committed. The
        // ledger recorded "budget exhausted". The truth was that it had been
        // waiting for a human for 23% of its life, and that was with someone
        // answering within minutes.
        //
        // A founder who walks away for eight hours would lose every mission
        // that asks anything, and the record would blame the budget rather than
        // their absence. That inverts the product: the whole point is that the user can
        // leave. A wall-clock budget is a bound on how long the RUNTIME may work
        // unattended; charging it for their response latency makes them the
        // dispatcher by way of the stopwatch.
        //
        // Only the OUTER window counts. Four decisions queued together are one
        // wait, not four, and summing per-decision would subtract more than the
        // mission was ever blocked for — a budget that runs backwards.
        //
        // One open question is one wait, however many times it was queued.
        // `decisions_pending` is keyed by id (a hash of effect and question),
        // so two concurrent proposals of one effect queue the SAME id twice.
        // Counting both left `awaitOpen` at 1 after the single DecisionResolved
        // that answers them: `awaitSince` never cleared, `consumed()` subtracted
        // an open wait growing as fast as the clock, and the mission's
        // wall-clock budget stopped for good. The duplicate is recorded, not
        // dropped silently. Keyed on "currently pending", never "ever seen":
        // the same question asked again after its answer is a new wait.
        if (s.decisions_pending.has(p.id)) {
          s.decisionsQueuedDuplicate += 1;
        } else {
          if (s.awaitOpen === 0) s.awaitSince = e.ts;
          s.awaitOpen += 1;
        }
        s.decisions_pending.set(p.id, { ...p, queuedAt: e.ts });
        const ef = s.effects.get(p.effectId);
        if (ef) { ef.status = "DEFERRED"; ef.decision = p.id; }
        break;
      }

      case "EffectDeferralLifted": {
        const ef = s.effects.get(p.id);
        if (ef) ef.status = "PROPOSED";
        break;
      }


      case "DecisionResolved": {
        const d = s.decisions_pending.get(p.id);
        // Close the wait only when the LAST open decision resolves, and only if
        // this id was actually open — a duplicate or replayed resolution must
        // not drive the counter negative and start crediting time that was
        // never spent waiting.
        if (d && s.awaitOpen > 0) {
          s.awaitOpen -= 1;
          if (s.awaitOpen === 0 && s.awaitSince) {
            const ms = new Date(e.ts).getTime() - new Date(s.awaitSince).getTime();
            // A clock that went backwards is not evidence of anything. Skipped,
            // not clamped to something plausible.
            if (Number.isFinite(ms) && ms > 0) s.awaitedHumanMs += ms;
            s.awaitSince = null;
          }
        }
        s.decisions_pending.delete(p.id);
        s.decisions_resolved.push({ ...(d || {}), ...p, resolvedAt: e.ts });
        break;
      }

      case "DecisionMade":
        s.twinDecisions.push({ seq: e.seq, ts: e.ts, ...p });
        break;

      case "TwinOverridden":
        s.twinOverrides.push({ seq: e.seq, ts: e.ts, ...p });
        break;

      case "ReceiptIssued":
        s.receipts.push({ ...p, ts: e.ts });
        break;

      case "BudgetExhausted":
        s.budgetExhausted = true;
        break;

      case "BudgetWarning":
        s.budgetWarnings.push({ dimension: p.dimension, pct: p.pct, ts: e.ts });
        break;

      case "BudgetConsumed": {
        // 0 + "5" is "05": one hash-valid append with a string usd used to
        // turn spendUsd into a string and crash every later fmt()/brief on
        // .toFixed — the display dying on the very ledger it exists to show.
        // Malformed money adds nothing; the report itself is still counted,
        // and the raw payload stays on the ledger for forensics.
        // Strict, like tokens: the funnel writes numbers, so a string here is
        // always broken tooling — coercing it would launder the evidence.
        //
        // The arrival counter and the measurement counters are separate on
        // purpose. `costReports` says a report reached the ledger; the money
        // surfaces read `costMeasured`, which says a provider actually named a
        // figure. Before that split, `usd: null` — the value the supervisor
        // writes for a launch that measured tokens and not money — incremented
        // the only counter `costIsReported()` looked at, and every money
        // surface printed a confident `$0` for a mission whose cost nobody had
        // measured. `spendUsd += 0` is the arithmetic; the lie was the counter.
        const m = usdMeasurement(p);
        s.spendUsd += m.state === "measured" ? m.usd : 0;
        s.spendUsdEstimated += m.state === "estimated" ? m.usd : 0;
        s.costReports++;
        if (m.state === "measured") s.costMeasured++;
        else if (m.state === "estimated") s.costEstimated++;
        else s.costUnavailable++;
        // Tokens are measured or absent — never coerced. A malformed count
        // (NaN, a string, a negative) is an unmeasured report, not a zero:
        // `p.tokens || 0` here would be the `launches >= NaN` shape, a check
        // that silently ceases to exist.
        if (isMeasuredTokens(p.tokens)) {
          s.spendTokens.input += p.tokens.input;
          s.spendTokens.output += p.tokens.output;
          if (p.tokens.cachedInput != null) s.spendTokens.cachedInput += p.tokens.cachedInput;
          s.tokenReports++;
        } else {
          s.tokensUnmeasured++;
        }
        break;
      }

      case "HumanInput":
        s.lastAttendedAt = e.ts;
        break;

      case "GraphIndexed":
        // The code graph that was current when this mission ran — digest ties
        // the brief's CODE CONTEXT to an exact, reproducible AST build.
        s.graph = { digest: p.digest, nodeCount: p.nodeCount ?? null, buildMs: p.buildMs ?? null, at: e.ts };
        break;

      case "UntrustedContentObserved":
        s.untrustedContent.push({
          ts: e.ts,
          actor: e.actor || null,
          source: typeof p?.source === "string" ? p.source : null,
          tool: typeof p?.tool === "string" ? p.tool : null,
        });
        break;

      case "SupervisorDecision":
        // Abandon / skip reasons live here. Fold used to drop them, so the
        // cloud summary could only say ABANDONED — not why the worker stopped.
        s.supervisorDecisions.push({
          ts: e.ts,
          action: p.action || null,
          reason: p.reason || null,
        });
        break;
    }
  }

  // Unattended time = wall clock since the last time a human typed anything.
  const since = s.lastAttendedAt || s.startedAt;
  if (since) s.unattendedMs = Date.now() - new Date(since).getTime();

  s.work = work(s);
  return s;
}

/**
 * Did any work happen?
 *
 * A first-class fact, and deliberately *not* a redefinition of `clean`. A turn
 * that exits 0 having done nothing did exit cleanly, and `clean` is what the
 * kill -9 recovery path reads to tell a handover from a crash — overloading it
 * would break the behaviour the headline demo depends on. Whether the process
 * ended tidily and whether it produced anything are two different questions, and
 * the runtime could previously only answer the first.
 *
 * That gap is the whole of `1-b`/`1-c`/`1-d`: none of the seven guards on
 * VERIFYING → COMPLETED asked whether a single turn had produced anything, so a
 * participant that ran nothing and exited 0 was folded as a clean handover and
 * completed a mission, verified, in four seconds.
 *
 * Two strengths, because the two guards that read this need different ones:
 *
 *   proposed  — the participant asked to touch the world. The weakest evidence
 *               that a turn did something, and enough to distinguish "a mission
 *               happened" from "nothing happened". An effect that was proposed
 *               and then denied still means a participant ran and tried.
 *   committed — work actually landed. This is what answers a crash: a turn that
 *               produced nothing does not answer a turn that died.
 *
 * Counted from effect events only. `record ruled-out` and friends are
 * deliberately excluded: a participant appending junk events in a loop already
 * defeats stall detection (finding 9-a), and if bare `record` counted as work
 * that same loop would launder a vacuous completion too.
 *
 * @param {object} s MissionState
 * @returns {{proposed: number, committed: number, any: boolean}}
 */
export function work(s) {
  const proposed = s.effectsProposed ?? 0;
  const committed = [...(s.effects?.values() ?? [])].filter((e) => e.status === "COMMITTED").length;
  return { proposed, committed, any: proposed > 0 };
}

// The frontier is the whole termination condition. A mission is complete iff
// this is empty AND the terminal verdict passed. Nothing else counts as "done".
/**
 * The open obligations of a mission: unresolved effects, failing or unchecked
 * predicates, and expired assumptions.
 *
 * This is the whole termination condition. A mission is complete iff the
 * frontier is empty *and* an independent verdict passed.
 * @param {object} s MissionState
 * @returns {Array<{kind: string, id: string, detail: string}>}
 */
export function frontier(s) {
  const open = [];

  for (const [id, ef] of s.effects) {
    if (ef.status === "STARTED") open.push({ kind: "unresolved-effect", id, detail: `${ef.kind} ${JSON.stringify(ef.target)}` });
    if (ef.status === "UNKNOWN") open.push({ kind: "unknown-effect", id, detail: ef.kind });
  }

  for (const v of s.verdicts) {
    if (v.status !== "PASS") open.push({ kind: "failing-predicate", id: v.id, detail: v.detail || v.status });
  }

  if (!s.verdicts.length && s.contract) {
    for (const o of s.contract.outcomes) open.push({ kind: "unverified-predicate", id: o.id, detail: "never checked" });
  }

  const now = Date.now();
  for (const a of s.assumptions) {
    // An expiry nobody can read cannot be proven fresh. `NaN < now` is false,
    // so `"expiresAt": "in 2 hours"` used to make an assumption immortal —
    // and the frontier is the whole termination condition.
    const t = a.expiresAt ? new Date(a.expiresAt).getTime() : null;
    if (a.valid && a.expiresAt && (!Number.isFinite(t) || t < now))
      open.push({ kind: "expired-assumption", id: a.claim, detail: "must be re-verified" });
  }

  return open;
}

/** Human-readable duration, for terminal output only. @param {number} ms */
export function fmtDuration(ms) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const sec = Math.floor((ms % 60000) / 1000);
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : m > 0 ? `${m}m ${String(sec).padStart(2, "0")}s` : `${sec}s`;
}
