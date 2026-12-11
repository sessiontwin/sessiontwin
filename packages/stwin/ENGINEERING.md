# Engineering Roadmap: from `stwin 0.1` to 2040

> A human leaves at 7pm. Their AI keeps working. Their Twin represents their judgment.
> They wake up to completed, verified work instead of notifications.

This document is written for the engineer who joins in 2031 and has to change
something without breaking the world. It contains no marketing and no demos.

**Three rules that generate every decision below:**

1. **One context owns durable state.** The Ledger. Every other subsystem is a pure
   function of the Ledger plus the observable world. Delete any of them and they
   rebuild.
2. **Deterministic by default; probabilistic only where declared, bounded, and
   measured.** Anything probabilistic must publish a calibration curve and may only
   take actions whose cost of being wrong is bounded.
3. **Learning proposes. Humans promote. The runtime enforces.** No learned component
   may ever mutate live behaviour without a signed, versioned promotion event.

---

## Build status — what of this document exists

**All ten phases below are designed.** This table tracks which of them have been
*implemented*; "not built" never means "not designed". V0 is complete; V1 is
complete except two items blocked on external credentials.

| Context (Phase 1) | Module | State |
|---|---|---|
| Ledger | `src/log.js` | shipped |
| Effect Broker | `src/effects.js`, `src/adapters.js` | shipped — 14 kinds classified |
| Policy | `src/policy.js` | shipped — deterministic, content-addressed |
| Capability Broker | `src/capability.js` | **partial** — effect-bound and verified; no real credential custody |
| Verification | `src/verify.js` | shipped — clean checkout, independence enforced |
| Reconciler | `src/recover.js` | shipped — probe, drift, quarantine |
| Scheduler (Loop) | `src/supervise.js` | shipped — unattended, deterministic failover |
| Knowledge | `src/brief.js`, `src/state.js`, `src/graph.js` | shipped — mission-local brief + optional Graphify code graph (`CODE CONTEXT`) |
| Twin | `src/twin.js`, `spec/decisions/*.json` | shipped — class A1, deterministic and precedent-bound. ~~decider not built, deliberately~~ *(this cell claimed the opposite until 2026-08-01, long after `src/twin.js` landed — the exact rot CLAUDE.md rule 9 names)*. The other 20 classes stay specified-only, deliberately (see V2) |
| Judgment Model | — | designed (Phase 3); not built |
| Participant Registry | `src/participant.js` | shipped — leases and gates; single machine |
| Learning | — | designed (Phase 7); not built |
| Attestation | — | designed (Phase 6); not built |
| Human Interface | `src/decisions.js`, `stwin report` | shipped — envelopes, receipts, queued decisions, review triage |

Also shipped, and not anticipated by Phase 1 as separate contexts: the mission
**lifecycle** (`src/lifecycle.js`, 11 states / 15 guarded transitions), **budget**
(`src/budget.js`, five dimensions — usd, wall-clock, irreversible effects, blast
radius, tokens — enforced at capability minting), **code graph**
(`src/graph.js`, optional Graphify shell-out; never load-bearing) and **review triage**
(`src/review.js`).

**V0 is done.** The live participant loop — the gap this document named as the only
thing standing between the runtime and a real product — exists: `stwin run` drives a
mission unattended from start to an independently verified completion.

**V1 remains open on two counts**, both stated honestly rather than worked around:
capability *brokering* (real credential custody, needs real providers) and an
end-to-end run against a live model (needs binaries and keys). Everything else V1
listed has shipped.

A test suite, a chaos harness, and a CI job that asserts a whole night runs with
nobody watching. The suite's size is not restated here: a count copied into this
document rots unchecked, as the `175` written into this sentence on 2026-07-26 did
until it was removed on 2026-10-20.

---

# PHASE 1 — Bounded contexts

A bounded context here is **the unit that alone is permitted to enforce a specific
invariant**. Not a microservice. Several of these run in one process today and
should; the boundary is about who may violate what, not about deployment.

```
                              ┌──────────────┐
   participants ─────────────►│ EFFECT       │◄──── POLICY (pure)
   (models, humans, CI)       │ BROKER       │◄──── CAPABILITY (custody)
                              └──────┬───────┘
                                     │ append-only
                              ┌──────▼───────┐
                              │   LEDGER     │  ← the only durable state
                              └──────┬───────┘
        ┌──────────────┬─────────────┼─────────────┬──────────────┐
        ▼              ▼             ▼             ▼              ▼
   RECONCILER    VERIFICATION   SCHEDULER     KNOWLEDGE      PARTICIPANT
   (recovery)    (independent)  (frontier)    (claims)       REGISTRY
                                     │
                              ┌──────▼───────┐        ┌──────────────┐
                              │ TWIN         │◄───────│ JUDGMENT     │
                              │ (decisions)  │        │ MODEL        │
                              └──────┬───────┘        └──────▲───────┘
                                     │                       │ signed promotion
                              ┌──────▼───────┐        ┌──────┴───────┐
                              │ HUMAN        │        │ LEARNING     │
                              │ INTERFACE    │        │ (offline)    │
                              └──────────────┘        └──────────────┘
                              ┌──────────────┐
                              │ ATTESTATION  │
                              └──────────────┘
```

### 1. Ledger

- **Purpose** — the total order of everything that happened, per mission.
- **Inputs** — event append requests carrying a fencing token.
- **Outputs** — sequenced, hash-chained events; integrity verdicts.
- **Owns** — ordering, durability, integrity, single-writer.
- **Interface** — `append(missionId, token, type, payload) → Event`, `read(missionId, fromSeq)`, `verifyChain(missionId)`, `subscribe(missionId, fromSeq)`.
- **Invariants** — insert-only (no UPDATE/DELETE grant exists); `seq` gapless per mission; `hash = H(prev ‖ canonical(core))`; an append whose token is below the current lease token is rejected; `fsync` before acknowledgement.
- **Failure modes** — disk full (reject writes, never partial-append); chain break (halt every consumer, page a human, never self-repair); slow fsync (backpressure, never buffer-and-lie).
- **Scale limits** — one writer per mission is by design, so throughput scales with mission count, not with coordination. First bottleneck at ~50k concurrent missions is Postgres connection churn, solved by per-shard connection pools; second at ~500k is index write amplification, solved by hash-partitioning and tiering cold segments to object storage. **Never** shard within a mission.

### 2. Effect Broker

- **Purpose** — the only path from software to the world.
- **Inputs** — effect intents from participants; policy decisions; capabilities.
- **Outputs** — authorizations, denials, WAL markers, resolutions.
- **Owns** — *no unauthorized effect reaches the world*; *intent is durable before the call leaves the process*; *every effect reaches a definite outcome*.
- **Interface** — `propose(intent) → Decision`, `start(effectId)`, `resolve(effectId, observation)`, `probe(effectId)`, `compensate(effectId)`.
- **Invariants** — `EffectStarted` is durable before the adapter is invoked; no two effects share an idempotency key within a mission; an effect in `STARTED` blocks the mission from entering `Verifying`; **while a mission is `Recovering`, authorization is refused** (otherwise reconciliation races execution).
- **Failure modes** — adapter hangs (TTL → `UNKNOWN` → quarantine); probe unavailable (`UNKNOWN`, never assumed success); control-plane partition (fail closed above `REVERSIBLE`).
- **Scale limits** — p99 authorization must stay under 50 ms because it is in the path of every tool call. Beyond ~5k authorizations/sec/region, batch capability minting and cache policy bundles by digest.

### 3. Policy

- **Purpose** — decide, deterministically, whether an intent may proceed.
- **Inputs** — effect intent, mission facts, budget state, taint provenance, bundle.
- **Outputs** — `ALLOW | ALLOW_WITH_RECEIPT | REQUIRE_DECISION | DENY | QUARANTINE`, plus the rule id and bundle digest.
- **Owns** — determinism and totality.
- **Interface** — `evaluate(intent, context) → Decision`, `test(bundle, fixtures)`, `diff(bundleA, bundleB) → AuthorityChange`.
- **Invariants** — pure (no I/O, no clock, no model); total (fuel-metered, always terminates); an intent no rule matched is **not** thereby allowed; a bundle change that widens authority is flagged by `diff`; `policy.mutate` is never in any mission's capability set.
- **Failure modes** — bundle fails to load → last-known-good in fail-closed mode; fuel exhaustion → `QUARANTINE`, never `ALLOW`.
- **Scale limits** — CPU-bound and embarrassingly parallel. Bundle compile time is the only real limit; cache by digest.

### 4. Capability Broker

- **Purpose** — hold the real credentials so participants never do.
- **Inputs** — authorized effects; org secret backends (STS, Vault, GitHub App).
- **Outputs** — short-lived, target-scoped, single-purpose credentials.
- **Owns** — *no long-lived secret is ever visible to a participant*; monotonic scope narrowing.
- **Interface** — `mint(effect) → Capability`, `revoke(capabilityId)`, `describe(capabilityId)`.
- **Invariants** — TTL ≤ 300 s; scope is a subset of the mission's grant, never a superset; revoked at `EffectResolved`; minting is itself a ledger event.
- **Failure modes** — secret backend down → deny (never fall back to a broader credential); clock skew → short TTLs plus server-side validation.
- **Scale limits** — bounded by the upstream provider's STS rate limits. Mitigate with session reuse per (mission, target), not per effect.

### 5. Verification

- **Purpose** — decide whether the work is actually done.
- **Inputs** — frozen contract, sealed artifacts, a clean reconstruction of the world.
- **Outputs** — `PASS | FAIL | INCONCLUSIVE` per predicate, plus evidence digests.
- **Owns** — *the actor never grades its own work*; *`INCONCLUSIVE` is never promoted*.
- **Interface** — `verify(contract, worldRef, {executor, verifier}) → Verdict`, `explain(verdictId)`.
- **Invariants** — predicates are frozen before execution begins (amendments are new versioned contracts recorded as decisions); runs in a reconstruction, never in the actor's workspace; `verifier ≠ executor`; a model-judged predicate is labelled and cannot alone qualify a mission as verified.
- **Failure modes** — flaky predicate (detected across runs, surfaced as a contract-quality defect, not silently retried); environment cannot be reconstructed (`INCONCLUSIVE`).
- **Scale limits** — this is the expensive context: it runs real test suites. Scales horizontally on ephemeral runners; cache by (contract digest, world digest) so re-verification of unchanged work is free.

### 6. Reconciler

- **Purpose** — turn "we don't know what happened" into a fact or an honest stop.
- **Inputs** — the ledger, the observable world, probe specs.
- **Outputs** — resolutions, drift reports, invalidated claims, quarantines.
- **Owns** — *nothing is executed twice*; *ambiguity is never resolved optimistically*.
- **Interface** — `reconcile(missionId) → Reconciliation`, `driftCheck(missionId)`.
- **Invariants** — the ambiguity set must be empty before the mission may execute again; a chain break halts reconciliation instead of repairing it; unprobeable ambiguity ⇒ `QUARANTINED`, exitable only by a human decision event.
- **Failure modes** — probe itself is unreliable (probe results are recorded with their own evidence; a contradicting probe is a quarantine, not a majority vote).
- **Scale limits** — O(ambiguity set), which is bounded by concurrency-in-flight, typically < 10. Effectively free.

### 7. Scheduler (Loop)

- **Purpose** — decide what happens next, and detect when nothing is.
- **Inputs** — frontier, participant availability, budget, Twin decisions.
- **Outputs** — work assignments, stall signals, phase transitions.
- **Owns** — liveness, and the termination condition.
- **Interface** — `frontier(missionId)`, `next(missionId) → Assignment`, `progress(missionId) → Signal`.
- **Invariants** — a mission is complete **iff** frontier is empty and the terminal verdict is `PASS`; progress is measured as frontier movement or a new resolved effect, never as tokens or tool calls; a decision-blocked branch never blocks its siblings; repair attempts on one predicate are capped and must differ observably.
- **Failure modes** — livelock (identical effect signature detected and refused at the scheduler); starvation (aged frontier items get priority).
- **Scale limits** — per-mission and cheap. Cross-mission fairness becomes real above ~10k concurrent missions per org; solved with weighted fair queueing on runner pools.

### 8. Knowledge

- **Purpose** — what is known, why it is believed, and when it stops being true.
- **Inputs** — verified observations, human assertions, decisions, artifacts.
- **Outputs** — typed claims, compiled briefs, invalidations.
- **Owns** — *no claim exists without a source event*; *assumptions expire*.
- **Interface** — `assert(claim)`, `query(typedFilter) → Claim[]`, `invalidate(claimId, cause)`, `brief(missionId, audience) → Document`.
- **Invariants** — every claim cites `source_seq`; **semantic memory may only be written by a verified observation or an explicit human assertion — never by a model summary**; a model summary is episodic, not semantic; expiry of an assumption re-opens the frontier; `brief()` is deterministic (same ledger ⇒ same bytes).
- **Failure modes** — belief drift (bounded by expiry plus contradiction-triggered invalidation); index corruption (rebuild from ledger).
- **Scale limits** — retrieval is the limit, not storage. Hybrid structured-filter-then-rerank; per-mission indexes stay small because compaction adds summaries rather than growing the working set.

### 9. Twin (decision engine)

- **Purpose** — make, or decline to make, the decisions a supervising human would.
- **Inputs** — decision requests, observable mission state, deterministic rules, preference set, confidence.
- **Outputs** — a decision, its justification, its confidence, and its reversibility class.
- **Owns** — *every decision is attributable to a named rule or preference version*; *confidence bounds the action class*.
- **Interface** — `decide(request) → Decision`, `why(decisionId) → Explanation`, `capabilities(confidence) → ActionClass[]`.
- **Invariants** — a deterministic rule always beats a learned preference; the learned part may only choose within the action set that its confidence permits; a decision the Twin declines becomes a queued human decision, never a silent `ALLOW`; every decision records the preference-bundle digest.
- **Failure modes** — miscalibration (detected by the calibration monitor, which demotes the Twin's action class automatically); preference conflict (unresolvable conflict ⇒ defer to human).
- **Scale limits** — one decision per gate, so throughput follows effect volume. Deterministic path is microseconds; the learned path is a bounded lookup, not a model call.

### 10. Judgment Model

- **Purpose** — acquire, version and explain an owner's preferences.
- **Inputs** — human decisions, corrections, reverts, explicit rules, elicited answers.
- **Outputs** — versioned preference bundles with evidence and calibration.
- **Owns** — *no preference changes silently*; *every preference cites its evidence*.
- **Interface** — `observe(humanDecision)`, `preferences(at?) → Bundle`, `explain(preferenceId) → Evidence`, `promote(candidateBundle, signature)`.
- **Invariants** — a preference requires minimum support before becoming active; every mutation is an event; bundles are content-addressed and checkoutable at any past date; forgetting is an event, never a deletion.
- **Failure modes** — overfitting to a noisy week (support thresholds plus decay); preference poisoning by a compromised participant (only *human* decisions are evidence; participant behaviour is not).
- **Scale limits** — bundle size grows with scope count, not with history length. Thousands of preferences per human is the practical ceiling and is far past useful.

### 11. Participant Registry

- **Purpose** — identity, leases, and grants for everything that acts.
- **Inputs** — join requests, heartbeats, comprehension-gate results.
- **Outputs** — leases with fencing tokens, capability grants, revocations.
- **Owns** — *exactly one writer per mission at any instant*.
- **Interface** — `join(missionId, identity) → Lease`, `heartbeat(leaseId)`, `revoke(leaseId)`, `grants(participantId)`.
- **Invariants** — fencing tokens are monotonic and never reused; lease expiry immediately invalidates writes even if the participant is alive; write capability is granted only after the comprehension gate passes.
- **Failure modes** — clock skew (tokens are monotonic counters, not timestamps); zombie participant (fencing makes it harmless).
- **Scale limits** — one CAS per lease renewal. At 15-second heartbeats, 1M concurrent missions is ~67k CAS/sec — shardable, and the first thing to move off Postgres if it ever matters.

### 12. Learning (offline)

- **Purpose** — produce better policy without touching live behaviour.
- **Inputs** — the decision ledger, realized outcomes, regret labels.
- **Outputs** — **candidate** policy and preference bundles, with backtest evidence.
- **Owns** — *it may never write to a live bundle*.
- **Interface** — `evaluate(policyVersion, window) → Metrics`, `synthesize(window) → Candidate[]`, `backtest(candidate, heldOut) → Report`, `shadow(candidate) → Agreement`.
- **Invariants** — outputs are proposals; promotion requires a human signature; every candidate ships with its backtest window and held-out result; a candidate that has not completed shadow mode cannot be promoted.
- **Failure modes** — leakage between backtest and held-out sets (enforced by time-based splits only); Goodharting the agreement metric (paired with a regret metric that cannot be gamed by agreeing more).
- **Scale limits** — batch, offline, elastic. Never on the request path.

### 13. Attestation

- **Purpose** — make history provable to someone who does not trust us.
- **Inputs** — ledger heads, artifact digests.
- **Outputs** — signed exports, transparency anchors.
- **Owns** — tamper evidence detectable by the customer, not only by us.
- **Interface** — `export(range) → SignedBundle`, `anchor(missionId) → Receipt`, `audit(bundle) → Verdict`.
- **Invariants** — daily anchoring of each mission's head hash to an append-only external log; exports are independently verifiable with no access to our systems.
- **Failure modes** — anchor service unavailable (queue and backfill; the gap is itself recorded).
- **Scale limits** — one hash per mission per day. Trivial.

### 14. Human Interface

- **Purpose** — spend human attention as the scarcest resource in the system.
- **Inputs** — queued decisions, quarantines, completion reports.
- **Outputs** — human decisions, and *silence* the rest of the time.
- **Owns** — *at most one interruption per genuine reason*; *nothing that can wait until morning interrupts*.
- **Interface** — `queue(decision)`, `interrupt(quarantine)`, `digest(window) → Report`, `resolve(decisionId, choice, note)`.
- **Invariants** — only `QUARANTINED` may interrupt outside working hours; every other decision is queued with a deadline and a default; a decision that times out takes its declared default, and the default is always the safe branch.
- **Failure modes** — notification fatigue (structurally prevented: one reason, not a severity slider); human unavailable (declared defaults plus pre-authorization envelopes).
- **Scale limits** — human attention. This is the real limit of the entire company, and the metric in Phase 7 exists to drive it down.

---

# PHASE 2 — The Twin as a decision engine

The Twin is not a model. It is a function from observable state to a bounded action,
with a justification. It may call a model as one *input* — labelled probabilistic —
but a model's output is never a decision.

## The decision taxonomy

Twenty-one classes, in five families. This list is closed: a decision request that does
not map to one of these is rejected as unmodelled, and reaching an unmodelled
decision is a design bug that shows up in telemetry.

### Family A — Gate decisions (an effect wants to happen)

| # | Decision | Reversibility |
|---|---|---|
| A1 | Approve effect | depends on effect |
| A2 | Deny effect | trivially reversible (retryable) |
| A3 | Defer to morning | reversible |
| A4 | Approve with revocation window | compensable |
| A5 | Waive a known risk | irreversible (recorded as an accepted risk) |

### Family B — Continuation decisions (the mission itself)

| # | Decision | Reversibility |
|---|---|---|
| B1 | Continue | reversible |
| B2 | Pause | reversible |
| B3 | Stop permanently / abandon | irreversible (work is sealed, not deleted) |
| B4 | Re-plan / change strategy | reversible, costly |
| B5 | Reassign to a different participant | reversible |

### Family C — Resource decisions

| # | Decision | Reversibility |
|---|---|---|
| C1 | Increase budget | reversible (money is not) |
| C2 | Extend wall-clock | reversible |
| C3 | Reduce scope / accept partial | reversible via a follow-on mission |

### Family D — Quality decisions

| # | Decision | Reversibility |
|---|---|---|
| D1 | Accept completion | compensable (revert window) |
| D2 | Reject completion, return to repair | reversible |
| D3 | Request additional verification | reversible |
| D4 | Revert completed work | compensable |
| D5 | Re-verify an expired assumption | reversible |

### Family E — Routing decisions

| # | Decision | Reversibility |
|---|---|---|
| E1 | Escalate to another human | reversible |
| E2 | Ask the requester for clarification | reversible |
| E3 | Quarantine and interrupt | reversible |

## The specification pattern

Every decision class is specified identically. All twenty-one live in
`spec/decisions/*.json` as machine-readable records, validated by
`test/decision-spec.test.js` — which also asserts that the table above and those
records cannot drift apart. Two are reproduced here to show the shape.

The Twin itself is deliberately not built (see V2). The *specification* is
buildable and checkable today: it is the contract the Twin will be written
against, and it makes the taxonomy's closure a test rather than an intention.

### A1 — Approve effect

- **Observable inputs** — effect kind, target, reversibility class, blast radius, idempotency key, probe availability, provenance taint, current budget headroom, time of day, active pre-authorization envelopes, this owner's decision history for this (kind, target-class) pair, the count of similar effects already approved this mission.
- **Deterministic policy** — if a policy rule yields `ALLOW` or `DENY`, that is the decision and the Twin is not consulted. The Twin only sees `REQUIRE_DECISION`.
- **Learned policy** — within `REQUIRE_DECISION`, a preference lookup on `(kind, target-class, reversibility, hour-of-day)`. Returns approve / deny / defer with support count.
- **Confidence** — `min(calibrated_confidence(preference), 1 − staleness_penalty)`, where support < N ⇒ confidence 0.
- **Confidence → permitted action** (the central mechanism):

  | Confidence | May decide |
  |---|---|
  | < 0.7 | nothing — queue for the human |
  | 0.7 – 0.9 | effects classed `PURE` or `REVERSIBLE` only |
  | ≥ 0.9 | up to `COMPENSABLE`, with a revocation window and a morning receipt |
  | any | **never** `IRREVERSIBLE` — that always reaches a human |

- **Audit trail** — `DecisionMade{ decisionId, class: "A1", effectId, outcome, confidence, deterministic_rules_fired[], preferences_consulted[{id, support, evidence_seqs}], bundle_digest, twin_version, counterfactual }`.
- **Reversibility** — inherits the effect's class. An approval of a `COMPENSABLE` effect carries the compensation handle so the morning receipt is a real "undo", not a notification.

### D1 — Accept completion

- **Observable inputs** — full verdict set, verifier identity, whether any predicate was model-judged, `INCONCLUSIVE` count, diff size and shape (mechanical vs semantic hunks), files touched vs. this owner's historically sensitive paths, deviation from the plan, budget consumed vs. estimate.
- **Deterministic policy** — refuse to accept unless: frontier empty, verdict `PASS`, `verifier ≠ executor`, zero `INCONCLUSIVE`, and every effect resolved. These are non-negotiable and precede the Twin.
- **Learned policy** — whether *this owner* would accept without reading it, given the diff shape and the sensitivity of the touched paths.
- **Confidence** — calibrated against the owner's historical accept-then-revert rate on comparable diffs. This is the single most measurable preference in the system, because reverts are unambiguous labels.
- **Audit trail** — as above, plus the diff classification and the specific historical diffs used as evidence.
- **Reversibility** — compensable within the revert window; after that, irreversible, so the window length is itself a preference.

## What the Twin may never do

Encoded as runtime assertions, not conventions:

1. Never turn `DENY` into `ALLOW`. Deterministic policy is a ceiling.
2. Never authorize an `IRREVERSIBLE` effect. No confidence value unlocks this.
3. Never decide without an audit record, even under load.
4. Never modify its own preference bundle or its own policy.
5. Never let a model output be the decision — only an input, labelled, weighted, and overridable.
6. Never interrupt a human for anything but `QUARANTINED`. Everything else queues.

---

# PHASE 3 — The human judgment model

No thought-reading, no hidden prompts, no personality. Preferences are learned from
**costly, observable human actions** and nothing else.

## Preference acquisition — five legitimate sources

Ranked by signal quality. Only human actions count; a participant's behaviour is
never evidence about the human.

| Source | Signal | Weight | Why trustworthy |
|---|---|---|---|
| **Written rules** | policy/contract commits in the repo | highest, and a hard ceiling | The human wrote it, reviewed it, versioned it. |
| **Corrections** | reverts, rollbacks, reopened work, overridden Twin decisions | very high | Costly. Nobody reverts for fun. |
| **Explicit decisions** | approve / deny / defer at a gate | high | Direct label on a real case. |
| **Elicited answers** | one question, asked at the right moment | high, but rationed | See the elicitation budget below. |
| **Delegation** | who they escalate to, for what | medium | Reveals scope boundaries. |

**Explicitly rejected as evidence:** approval latency, mouse movement, typing
patterns, sentiment in comments, anything inferred from a chat transcript. All are
weakly correlated and unfalsifiable — and using them is exactly what "reading
thoughts" means. If we cannot show the human the specific action a preference came
from, the preference does not exist.

**The elicitation budget.** The Twin may ask at most *k* preference questions per
week (default 3), and only when: the decision recurs, the current answer is uncertain
above a threshold, and the answer would have changed at least *m* past decisions. The
question always states what it would have changed. Unused budget does not accumulate.

## The preference record

```
PreferenceAsserted {
  id, statement,                      // "staging deploys after 22:00 need no approval"
  scope: {kind, target_class, env, hours, repo},
  polarity: allow | deny | defer,
  support: {n, confirming_seqs[], contradicting_seqs[]},
  confidence,                         // calibrated, not asserted
  half_life,                          // per class; see forgetting
  source: written | correction | decision | elicited | delegation,
  bundle_version, asserted_at
}
```

Two hard rules: **a preference cannot be asserted from a single observation** (minimum
support, default n=3 for `decision`, n=1 for `written` and `correction`), and **every
preference must be printable as "you did X, on these dates, in these situations."**

## Feedback loops

Three loops at three timescales, deliberately separated so a fast loop can never
corrupt a slow one.

- **Immediate (per decision).** The Twin decides or declines; if it declines, the human's answer becomes an observation. If it decided and the human silently accepts, that is weak confirmation. If the human overrides, that is a strong correction and demotes the relevant preference's confidence immediately.
- **Daily (per mission outcome).** Did accepted work survive? A revert within the window retroactively relabels the `D1` decision as regret and adjusts calibration.
- **Weekly (per bundle).** Learning proposes a candidate bundle with backtest evidence. The human reviews a diff — *"three new preferences, one removed, here are the 14 past decisions each would have changed"* — and signs or rejects it.

## Correction

An override is not a data point; it is an event with priority.

1. The overridden decision is marked `Regret{ source: human_override }`.
2. Every preference cited in that decision has its confidence recomputed with the contradiction weighted by the *cost* of being wrong, not by count. One expensive contradiction outweighs many cheap confirmations.
3. If confidence drops below the class threshold, the preference is **suspended** (not deleted) and the Twin returns to deferring on that scope.
4. Three suspensions of the same preference retire it permanently and record why.

## Forgetting

Two mechanisms, both explicit and both events.

- **Decay** — every preference class has a half-life: infrastructure conventions ~18 months, team-process preferences ~6 months, project-specific ~1 month, time-of-day ~3 months. Decay reduces confidence, never deletes the record.
- **Contradiction-triggered invalidation** — a contrary high-cost action invalidates immediately, without waiting for decay.

Nothing is ever removed from history. "Forgetting" means the preference stops being
consulted, and the fact that it stopped is itself queryable.

## Confidence must be earned

The Twin's confidence is not a number it asserts. It is measured:

- Every decision records its predicted confidence. Realized outcomes arrive later.
- A calibration curve is computed per decision class per owner. If the Twin says 0.9, it must be right ~90% of the time in that class.
- **Miscalibration automatically demotes the Twin's permitted action class.** No human intervention required. A Twin whose 0.9 bucket is only 70% accurate loses the right to act on compensable effects until calibration recovers.
- The curve is a first-class product surface. An uninspectable confidence number is the thing this whole system is positioned against.

## Versioning and inspection

Preference bundles are content-addressed. Every decision records the digest. Therefore:

```bash
stwin twin why dec_9f2a1e        # rules fired, preferences consulted with evidence,
                                 # confidence, and what would have flipped it
stwin twin calibration           # regret rate from human overrides
stwin twin preferences           # what your decisions have taught it
```

`stwin twin checkout` and `stwin twin replay` are **not implemented** — see `REJECTED.md`.
Historical inspection = re-fold the ledger; `twin why` covers decision audit.

`why` printing the **counterfactual** — the single input whose change would have
flipped the decision — is what makes this inspectable rather than merely explainable.

---

# PHASE 4 — Mission lifecycle

The lifecycle stages a supervising human recognises map onto states as follows;
the states are what the runtime enforces, the stages are what a person means.

| Stage | State(s) | Note |
|---|---|---|
| Mission creation | `DRAFT` → `PLANNED` | the contract is frozen here, and an unexecutable one is refused |
| Planning | `PLANNED` | budget declared in all four dimensions, lease acquired |
| Execution | `EXECUTING` | the only state in which an effect may be authorised |
| Verification | `VERIFYING` | reachable only with an empty ambiguity set |
| Repair | `REPAIRING` | a distinct strategy is required to leave it |
| Escalation | `WAITING_DECISION`, `QUARANTINED` | the first queues and blocks one branch; the second is the only state that interrupts a human |
| Recovery | `RECOVERING` | effect authorisation is refused throughout |
| Completion | `COMPLETED` | requires an independent, non-model-judged, unanimous verdict |
| Abandonment | `ABANDONED` | work is sealed, never deleted; compensable effects are offered for compensation |
| Long-term memory & archival | `ARCHIVED` | distillation into organizational memory happens on this transition |

Eleven states, fifteen transitions — the lists are `STATES` at
`src/lifecycle.js:17` and `TRANSITIONS` at `src/lifecycle.js:225`, and the table
below has one row per entry of the latter. Every transition has a guard that is
checked by the runtime, not by convention, and a violated guard is a crash rather
than a warning.

```
  DRAFT ──► PLANNED ──► EXECUTING ──► VERIFYING ──► COMPLETED ──► ARCHIVED
                          ▲               │    │
                          │        (FAIL) │    │ (an effect resolved UNKNOWN)
                          ├── REPAIRING ◄─┘    ▼
                          ├──────────────── QUARANTINED ◄── RECOVERING
                          │   (human only)     (UNKNOWN)       │
                          ├────────────────────────────────────┘
                          └── WAITING_DECISION

  Every line joining the left trunk is a transition INTO EXECUTING.
  There is no VERIFYING → EXECUTING: a failed verdict goes through REPAIRING.

  From any live state — every state except COMPLETED, ABANDONED and ARCHIVED
  (`SETTLED`, `src/lifecycle.js:304`):
      * ──► WAITING_DECISION   blocks one branch, never the mission
      * ──► RECOVERING         lease expired or participant declared dead
      * ──► ABANDONED          no transition leaves ABANDONED
```

| Transition | Guard (all must hold) | Post-state invariant |
|---|---|---|
| `DRAFT → PLANNED` | goal present; contract parses and every predicate is executable; policy bundle resolves; budget declared in all four dimensions (money, wall-clock, irreversible-effect count, blast radius) | contract digest frozen and recorded |
| `PLANNED → EXECUTING` | lease held with a valid fencing token; frontier non-empty; capabilities granted; comprehension gate passed | exactly one writer; every subsequent effect cites the frozen contract digest |
| `EXECUTING → VERIFYING` | **ambiguity set empty** (no effect in `STARTED`); all artifacts sealed and content-addressed | the world is in a known state |
| `VERIFYING → COMPLETED` | verdict `PASS`; zero `INCONCLUSIVE`; `verifier ≠ executor`; frontier empty; every effect resolved; at least one non-model-judged predicate passed | mission is immutable except for archival; a `RecoveryPoint` exists |
| `VERIFYING → REPAIRING` | verdict `FAIL`; repair count < cap; the new attempt differs observably from the last | repair attempt recorded with its hypothesis |
| `REPAIRING → EXECUTING` | a distinct strategy recorded; budget headroom remains | prior failure is in Knowledge as a `failure` claim |
| `* → WAITING_DECISION` | a gate returned `REQUIRE_DECISION`; a default and a deadline are declared | only the dependent branch is blocked; siblings continue |
| `WAITING_DECISION → EXECUTING` | decision recorded with its author (human or Twin) and justification | decision is immutable and cited by the resulting effect |
| `* → RECOVERING` | lease expired or participant declared dead | **effect authorization is refused while in this state** |
| `RECOVERING → EXECUTING` | ambiguity set resolved; drift reconciled; expired assumptions re-opened; new lease with an incremented token; comprehension gate passed | the dead participant can never write again |
| `RECOVERING → QUARANTINED` | any effect resolved `UNKNOWN` | no further effects; exactly one human interrupt raised, with the precise question |
| `VERIFYING → QUARANTINED` | any effect resolved `UNKNOWN`, including one resolved on the ordinary path by an inline probe (E3, 2026-09-18) | the mission carries its verdict instead of being discarded as `ABANDONED`; exactly one human interrupt raised, with the precise question |
| `QUARANTINED → EXECUTING` | a human resolution event answering the specific question | the answer is recorded as a `fact` claim with the human as its source |
| `* → ABANDONED` | explicit human decision, or budget exhausted with `on_exhausted: abandon` — **never** an unmet precondition refused before any launch (D11, below) | all compensable effects offered for compensation; nothing deleted |
| `COMPLETED → ARCHIVED` | revert window elapsed; ledger head anchored; artifacts sealed to cold storage | ledger becomes read-only; a signed export is producible forever |

**A precondition refusal is not a transition (D11, 2026-10-20).** When `stwin run`
cannot hand the mission to anyone because every participant was skipped for a named,
fixable reason on this machine — the isolation opt-in, missing hooks, an interpreter
with no `--script`, a binary not on `PATH` — and nothing has launched in this run, the
supervisor records a `refuse-precondition` decision, exits 12, and moves no phase. The
mission stays where it was, and a re-run with the precondition met proceeds. It used
to take `* → ABANDONED`, so fixing the machine bought nothing. A run that has already
launched, or a participant refused by the comprehension gate, still abandons. Recorded
in `spec/decisions/B3.json`; guarded by `test/a-precondition-refusal-is-not-terminal.test.js`.
The state and transition counts are unchanged.

**Two invariants that hold in every state:**

1. The ledger is append-only and its chain verifies. A break freezes the mission.
2. `MissionState` equals `fold(ledger)`. This is asserted continuously in staging and sampled in production; a divergence is a P0, because it means someone introduced a second source of truth.

**Long-term memory** is not a lifecycle state. At `ARCHIVED`, a distillation job
promotes the mission's `failure`, `decision` and `procedural` claims into
organizational memory, each with its mission of origin. Nothing is copied by value;
everything is referenced by digest.

---

# PHASE 5 — Memory, designed like Git

The insight worth stealing from Git is not "history." It is: **immutable
content-addressed objects, mutable refs pointing at them, and every change being a
commit.** Applied to memory:

- **Objects** — claims, artifacts, decisions, verdicts. Immutable, addressed by hash, deduplicated globally.
- **Refs** — "what is currently believed" is a pointer, not a place. Belief changes by moving a ref, which is an event.
- **Commits** — the ledger. The only writable thing.
- **Branches** — speculative work: a hypothesis explored without contaminating the mission's belief set.
- **Tags** — verified milestones and recovery points.
- **Merge** — promotion of mission knowledge into organizational knowledge, with conflict rules.
- **gc** — compaction that *adds* summaries citing the ranges they compress and deletes nothing.

| Memory | Git analogue | Written by | Lifetime | How it evolves | Never |
|---|---|---|---|---|---|
| **Working** | the index | current participant | one step | freely overwritten | authoritative; never survives a participant swap |
| **Episodic** | commit history | the runtime | forever | append-only; compacted into summaries that cite `[from,to]` | rewritten |
| **Semantic** | tracked files at HEAD | verified observation or human assertion **only** | until contradicted | invalidation is a commit; contradiction is a merge conflict | written by a model summary |
| **Procedural** | scripts in the tree | promotion from repeated success | until superseded | each runbook carries n, success rate, last-verified | trusted without its success statistics |
| **Organizational** | shared upstream | merge from ≥ N missions | forever | requires cross-mission support; single-mission facts stay local | populated from one mission |
| **Mission** | one branch | the mission | mission life → sealed | sealed at archival, then read-only | mutated post-archival |
| **Decision** | signed tags | human or Twin | forever, immutable | superseded only by a new decision that references the old one | edited or deleted |

## The rule that prevents belief rot

> **A model may write episodic memory. It may never write semantic memory.**

What a model said is a fact about the conversation. What is true is a fact about the
world, and it requires a verified observation or a human putting their name on it.
Every system that conflates these accumulates confident nonsense, and no amount of
retrieval quality fixes it.

Promotion from episodic to semantic requires one of: a verification verdict, a probe
result, or a signed human assertion. That transition is an event, and it is auditable.

## Compaction

Never lossy. `SummaryCompacted{ range: [from,to], summary_claim_id }` adds a claim
and leaves the range intact — cold segments move to object storage, and the API reads
across tiers transparently. "What actually happened" is answerable at full fidelity
forever, which is a hard requirement for audit and an impossible one for any
context-window-management scheme.

---

# PHASE 6 — Runtime

## The consistency model, stated plainly

**A mission is the unit of consistency.** Within one mission: strict serializability,
achieved with a lease plus a monotonic fencing token validated on every append —
a compare-and-set, not consensus. Across missions: eventual consistency, because
missions never transact with each other.

This is the decision that lets the system scale without distributed consensus on the
hot path, and it holds because the domain genuinely has no cross-mission
transactions. If a future feature needs one, that feature is wrong.

## Multi-tenancy

| Axis | Mechanism |
|---|---|
| **Multiple models** | A participant is `{identity, harness, version, capabilities}`. The runtime never branches on vendor. Context is compiled per participant, never transferred. |
| **Multiple humans** | Decisions carry an author. Escalation chains are policy data. Any human may hold a Twin; a mission may consult several. |
| **Multiple twins** | Twins are scoped (`owner`, `team`, `org`) and consulted most-specific-first. Conflict between twins is not resolved by voting — it escalates, because a conflict between two humans' judgment is exactly what a human should see. |
| **Multiple missions** | Independent by construction. Shared runner pools with weighted fair queueing. |
| **Multiple orgs** | Hard isolation: separate encryption keys, separate policy roots, separate ledgers. Cross-org sharing happens only through signed exports. |

## Distribution primitives

**Leases and heartbeats.** Participant heartbeats every 15 s; lease TTL 60 s;
fencing token increments on every grant. Lease expiry does not mean the participant
is dead — it means it may no longer write. That distinction is what makes the system
correct without accurate failure detection, which is unobtainable anyway.

**Network partition — the honest CAP answer.** The local daemon holds a durable WAL
and the last-known-good policy bundle. Under partition it:

- continues effects classed `PURE` and `REVERSIBLE`,
- refuses `COMPENSABLE` and `IRREVERSIBLE`,
- buffers events locally and reconciles on reconnect,
- records `DegradedModeEntered` so the window is visible in the audit trail.

Availability for safe work, consistency for dangerous work. We do not pretend to have
both.

**Idempotency.** Every effect carries a key; every API write is idempotent on
`(actor, client_seq)`. Retries are always safe, at every layer, by construction.

**Replay.** Given a ledger, state is reconstructible exactly. Model calls are
recorded as facts — inputs and outputs, hashed — so replay never needs the model, and
therefore never depends on a model version that no longer exists. This is why the
system is still debuggable in 2040.

**Recovery.** Snapshot every 500 events bounds replay to milliseconds. Reconciliation
as specified in Phase 1. Target: crash to a new participant executing in < 30 s for a
6-hour, 4,000-event mission.

## Scale targets and first bottlenecks

| Scale | Concurrent missions | First thing that breaks | Fix |
|---|---|---|---|
| V1 | 10² | nothing | — |
| V2 | 10⁴ | Postgres connection churn | per-shard pooling |
| V3 | 10⁵ | index write amplification | hash partitioning + cold tiering |
| 2040 | 10⁷ | lease CAS throughput | move leases to a purpose-built store; ledger stays Postgres+S3 |

The ledger is the last thing we would ever rewrite, and it is designed so we never
have to: append-only, hash-chained, partitioned by mission, plain JSON. A format
readable by `cat` in 2040 is a format that survives every framework between now and
then.

---

# PHASE 7 — Learning, forever, without retraining

The Twin improves by **synthesising policy**, not by tuning weights. This is the only
design in which improvement is auditable, reversible, and independent of which
foundation model is current.

## The dataset generates itself

Every decision writes `{ inputs, policy_version, decision, confidence }`. Every
outcome writes back `{ realized, cost, human_override?, reverted? }`. That is a
supervised dataset with unambiguous labels, produced as a side effect of operating.
No labelling effort, no annotation vendor.

## Decision evaluation

- **Regret** = cost(what happened) − cost(best available in hindsight). Computable for gate decisions, where the hindsight-optimal choice is usually knowable.
- **Calibration** — predicted confidence vs. realized accuracy, per class per owner.
- **Interventions per Verified Unattended Hour** — the north star. If it is not falling, the Twin is not working, and we say so.
- **Attribution window** — 7 days, because a revert is the ground truth and reverts are not instant.

## Counterfactual replay — and its honest limits

Decisions are pure functions of recorded inputs, so a candidate policy can be re-run
against history. But **only some decisions are replay-safe**, and pretending
otherwise is the most common lie in this space:

| Class | Replay-safe? | Why |
|---|---|---|
| Gate decisions (A1–A5) | **Yes** | The alternative outcome is known or tightly bounded. Denying an approved effect means it doesn't happen; that cost is computable. |
| Quality decisions (D1–D5) | **Yes** | Verdicts and revert history are recorded. |
| Resource decisions (C1–C3) | **Partially** | Requires a cost model; results are bounded, not exact. |
| Continuation decisions (B1–B5) | **No** | Changing strategy at step 40 invalidates every observation after it. |
| Routing decisions (E1–E3) | **No** | Depends on a human who did not receive the message. |

So: gate and quality decisions get true counterfactual evaluation. The rest get
**simulation with declared assumptions**, and every simulated result is labelled as
such and weighted lower in promotion. A candidate that can only be justified by
simulation cannot be promoted at all.

## Policy synthesis

1. **Mine** — find scopes where policy defers to a human and the human answers consistently (≥ 90% one way, n ≥ 5).
2. **Propose** — synthesise a candidate rule or preference covering that scope.
3. **Backtest** — evaluate on a strictly *earlier* window; validate on a strictly *later* held-out window. Time-based splits only, never random, because random splits leak the future.
4. **Shadow** — run live, decide, *do not act*, compare with the human. Requires ≥ 50 decisions with ≥ 95% agreement and no regret increase.
5. **Promote** — a human signs a bundle diff that shows every past decision the change would have flipped.
6. **Monitor** — post-promotion regret is tracked; a regression auto-suspends the promoted rule and restores the prior bundle.

Step 5 is deliberately a human. It bounds the Twin's improvement rate by human review
throughput — and that is correct, because it is exactly what makes the Twin's
authority legitimate. We reduce the friction (weekly batches, evidence-rich diffs),
never the requirement.

## Offline simulation

A mission simulator replays recorded worlds with injected faults: crashes at every
step of the effect lifecycle, partitions, probe failures, clock skew, lease races.
Its purpose is **testing the runtime**, not validating judgment. Today's
`test/chaos.sh` is version 0.1 of this and the bar rises with every release: 10 runs
in CI now, 200 before any live stage, 10⁵ nightly by V2.

---

# PHASE 8 — Product: what a customer actually sees

Every subsystem, stated in a sentence a customer would say back to you. If a
subsystem has no line here, it should not be built yet.

| What they get | Which context earns it |
|---|---|
| **"It can't do the thing I'm afraid of."** | Effect Broker + Policy + Capability |
| **"Crashes don't cost me work, and nothing ever happens twice."** | Reconciler + Ledger |
| **"A different model can pick up where the last one stopped."** | Knowledge + Participant Registry |
| **"'Done' means something checked it — not that the AI said so."** | Verification |
| **"It doesn't stop until the work is actually finished."** | Scheduler |
| **"It makes the small calls the way I would, and asks about the big ones."** | Twin |
| **"I can ask why it did that, and get an answer with dates and evidence."** | Judgment Model |
| **"It needs me less every month, and I can see exactly what changed."** | Learning |
| **"One interruption, or none. Everything else waits for morning."** | Human Interface |
| **"I review the three risky hunks, not the twelve hundred mechanical lines."** | Verification + Knowledge |
| **"I can hand my auditor a file and stop being the auditor."** | Attestation |
| **"Everything my team learned the hard way, applied by default."** | Organizational memory |

And the one sentence the whole company is for:

> **"I left at seven. It was finished and checked when I woke up. Nothing woke me."**

---

# PHASE 9 — V0 → V3

Starting point, honestly stated: `stwin 0.1` — ledger, deterministic policy, effect
lifecycle with WAL, probe-based reconciliation, independent verification, brief
compilation, comprehension gate, 30 tests, a chaos harness. **834 lines. No live
model. Coding domain only. Capabilities minted but not brokered.**

### V0 — "The runtime is real" *(exists, plus one gap)*

**Ships:** everything above, plus the only thing that makes it non-hypothetical —
**a live participant loop**. A real `claude -p` / `codex` process driving missions
through the same CLI a script drives today, with `PreToolUse` / `PostToolUse` /
`Stop` hooks wired to the broker.

**Waits:** the Twin, learning, memory tiers beyond mission-local, multi-tenancy, any
UI.

**Why:** the architecture's central claim is that the runtime is indifferent to what
is on the other end. Until a real model has run through it, that claim is untested.
Nothing else can be trusted before this.

### V1 — "One human sleeps" *(the first version that delivers the vision, for one person)*

**Ships:**
- Supervisor: detect death → reconcile → recompile brief → relaunch or fail over across vendors.
- Budget as a hard stop enforced at capability minting, in all four dimensions.
- Human Interface: queued decisions with declared defaults and deadlines; **interrupt only on `QUARANTINED`**; morning report with the risky-hunks classification.
- Pre-authorization envelopes and `ALLOW_WITH_RECEIPT` revocation windows — the two mechanisms that convert overnight blocking into morning review.
- Capability *brokering* for two providers (GitHub App, AWS STS): real credential custody, not simulated.
- Effect adapters with probes for the coding domain, hardened: filesystem, git, shell, package managers, containers, HTTP.
- Chaos bar: 200 consecutive fault-injected runs, zero duplicated effects.

**Waits:** the Twin. Learning. Organizational memory. Teams. Anything multi-org.

**Why:** V1 must prove the *product* claim — a human genuinely sleeps and wakes to
verified work — using **only deterministic policy**. If deterministic rules plus
envelopes plus deferred decisions cannot get a real developer through a night, adding
a learned Twin will not save it; it will only obscure why it failed. **Building the
Twin before V1 is proven is the single most likely way this company dies.**

### V2 — "The Twin holds the line"

**Ships:**
- The Twin as a decision engine: all 20 decision classes specified with fixtures; deterministic-first; confidence → permitted-action-class enforcement; `IRREVERSIBLE` always to a human.
- The decision ledger and the calibration monitor, including automatic demotion on miscalibration.
- Judgment Model: preference records with evidence, minimum support, decay, contradiction-triggered invalidation, content-addressed bundles, the elicitation budget.
- `twin why` / `diff` / `checkout` / `calibration` / `replay`.
- Memory tiers: semantic with the model-may-not-write rule; procedural runbooks with success statistics.
- Multi-mission, multi-human within one org. Leases across machines.
- Attestation: signed exports and daily transparency anchoring.

**Waits:** automatic policy synthesis (the Twin only *applies* preferences in V2; it does not yet propose them). Cross-org anything.

**Why:** a Twin that cannot explain itself is unshippable in a system whose entire
value is trust. Inspection (`why`, `checkout`, calibration) must land *with* the Twin,
not after it. And a Twin that applies human-authored preferences is genuinely useful
while carrying a fraction of the risk of one that writes its own.

### V3 — "It improves, and the organisation remembers"

**Ships:**
- Learning: mining, synthesis, time-split backtesting, shadow mode, signed promotion, post-promotion regression auto-suspend.
- Counterfactual replay for gate and quality decisions; declared-assumption simulation elsewhere.
- Organizational memory with the ≥ N-mission promotion rule.
- Full multi-tenancy: org isolation, BYOK, self-hosted control plane.
- Effect adapters beyond code: Postgres, Stripe, Kubernetes, cloud storage — the surface where the vendors will not follow.
- The public adapter registry: reversibility class, probe, compensation, per API.
- 10⁵ nightly simulated missions.

**Waits:** anything that is not measured by *interventions per Verified Unattended Hour*.

**Why:** learning is only safe once the decision ledger has enough labelled history to
backtest against — which V2 produces as a byproduct. Shipping synthesis earlier means
synthesising from noise. And non-code adapters are the escape from the wedge: if by
V3 the majority of value still comes from one harness on one domain, this is a
feature, not a company.

---

# PHASE 10 — Deletion, until only the primitive remains

Engineering time is the constraint. Cut hard, repeatedly.

### Cut 1 — remove 50%

Gone: Learning entirely. Organizational memory. Multi-org and BYOK. Attestation and
anchoring. Offline simulation beyond the chaos harness. Non-code adapters. The
adapter registry. Cross-machine leases.

**Left:** V0 + V1 + a Twin that applies human-written preferences.

*Rationale: every item removed is valuable only after something else is proven, and
none of them changes whether a human can sleep tonight.*

### Cut 2 — remove 50% again

Gone: the Twin, in all forms. The Judgment Model. The decision ledger and calibration.
Procedural and semantic memory tiers. Multi-human. Budget dimensions beyond money and
wall-clock. Failover across vendors — one participant class is enough to prove it.

**Left:** ledger, policy, effect broker with WAL and probes, reconciler, independent
verification, brief compilation, supervisor, and one interrupt reason.

*Rationale: deterministic policy plus deferred decisions plus revocation windows is
enough to get a human through a night. The Twin makes that pleasant; it does not make
it possible.*

### Cut 3 — remove 50% again

Gone: the supervisor (a human can type `stwin resume`). Brief compilation (a human can
read `stwin log`). The human interface (a queued decision file is enough). The
scheduler's stall detection. Independent verification as a *separate* context — keep
the rule, drop the infrastructure.

**Left:** the ledger, the effect lifecycle, the probe, the reconciler.

### Cut 4 — the floor

What cannot be removed without every other claim in this document becoming
unprovable:

> **An append-only ledger of effects, where every effect is declared and made durable
> before it happens, and resolved to a definite outcome — `COMMITTED`, `FAILED`, or
> `UNKNOWN` — afterwards, by asking the world rather than the actor.**

Two files: `src/log.js` and `src/effects.js`. Roughly 200 lines.

Everything else in this document is derivable from that. Recovery is the reconciler
reading it. Verification is measuring the outcomes in it. The Twin is deciding at the
gates of it. Memory is indexing it. Learning is mining it. Audit *is* it.

And without it, none of them mean anything: you cannot recover from a crash whose last
action you can only guess at, you cannot govern an action you merely observe, and you
cannot verify work whose side effects you never recorded.

**That primitive is already built and already tested.** Which is the useful and
slightly uncomfortable conclusion of this whole exercise: the remaining risk in this
company is not the primitive. It is V0's live participant loop, and distribution.

---

## Appendix — what would make us wrong

Falsifiable, dated, and worth re-reading in 2031.

1. **If missions genuinely need cross-mission transactions**, the single-writer consistency model is wrong and the runtime needs consensus on the hot path. We have found no such case; if one appears, it is a redesign, not a patch.
2. **If reverts turn out to be a poor label for human judgment** — people revert for reasons unrelated to quality — the entire calibration story rests on sand and the Judgment Model needs a different ground truth.
3. **If effects in most domains cannot be probed**, `UNKNOWN` becomes the common case rather than the rare one, quarantine becomes the normal state, and unattended autonomy has a much lower ceiling than we believe.
4. **If deterministic policy plus envelopes is enough forever**, the Twin is a luxury and we should not have built it. V1 is designed to find this out before V2 is funded.
5. **If autonomous work never becomes accountable work** — if it stays informal developer productivity — then verification, attestation and independence are all over-engineering, and the winning product is much smaller than this document.

Any one of these being true changes the roadmap. None of them changes the primitive.
