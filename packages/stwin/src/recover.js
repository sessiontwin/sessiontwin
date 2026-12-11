// Recovery is not "restore the agent's memory". Memory is a fold over the log —
// that part is trivial. The hard part is that the world moved while you were dead
// and you do not know which of your last actions landed.

import { fold, frontier } from "./state.js";
import { probe } from "./effects.js";
import { check, transition } from "./lifecycle.js";
import { verifierGit } from "./verify.js";

/**
 * Reconcile a mission whose participant has died.
 *
 * Owns the whole recovery state protocol — callers record the death, this
 * decides what state the mission is legally in afterwards. Splitting that
 * between here and the CLI is how the two drift apart.
 *
 * @returns {{halted: boolean, steps: Array, drift: string, quarantine?: object, reason?: string}}
 */
export function reconcile(log, repo, { by = "runtime" } = {}) {
  const chain = log.verifyChain();
  if (!chain.ok) {
    return { halted: true, reason: `event log integrity broken at seq ${chain.seq}: ${chain.reason}` };
  }

  let s = fold(log.read());
  const ctx = () => { const st = fold(log.read()); return { state: st, frontier: frontier(st) }; };

  // Entering RECOVERING is what refuses effect authorisation for the duration.
  if (s.phase !== "RECOVERING" && check(s.phase, "RECOVERING", ctx()).ok) {
    transition(log, s.phase, "RECOVERING", ctx(), by);
    s = fold(log.read());
  }

  const steps = [];

  // 1. The ambiguity set: everything that STARTED and never resolved.
  const ambiguous = [...s.effects.values()].filter((e) => e.status === "STARTED");

  let quarantine = null;
  for (const ef of ambiguous) {
    const r = probe(ef, repo);
    log.append("EffectResolved", { id: ef.id, outcome: r.outcome, evidence: r.evidence, via: "recovery-probe" });
    steps.push({ effect: ef.id, kind: ef.kind, outcome: r.outcome, evidence: r.evidence });

    // We would rather stop the mission than guess about an irreversible effect.
    // The FIRST unknown names the question; `unreconciled()` below is what
    // decides whether to ask it.
    if (r.outcome === "UNKNOWN" && !quarantine) {
      quarantine = {
        effect: ef.id, kind: ef.kind, target: ef.target,
        question: `Did this land? The runtime cannot tell: ${r.evidence}`,
      };
    }
  }

  // 2. Did the world move underneath us while we were dead?
  //
  // `drift` started as "none" and the catch was empty, so a git invocation that
  // threw left the optimistic default in place and the morning report printed
  // `world drift: none` for a measurement that never happened. R11's third shape:
  // the check does not fail, it ceases to exist, and a failed measurement is
  // indistinguishable from a clean one. Never display a number you did not
  // measure (PROMPT.md rule 3) applies to strings too.
  //
  // Both git calls go through `verifierGit` (src/verify.js). A bare `git status`
  // here ran the repository's own `core.fsmonitor` program — `.git/config` is
  // not a protected path, so the participant can name one with file.write and
  // then die — and reconcile() runs as the supervisor, outside any sandbox and,
  // under foreign-uid isolation, as the operator's uid (measured 2026-11-13).
  // `--ignore-submodules=dirty`: a submodule's own config could name a filter
  // the hardening never read, exactly as in the verifier's status calls.
  let drift = "unknown — could not measure";
  try {
    const head = verifierGit(repo, ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const dirty = verifierGit(repo, ["status", "--porcelain", "--ignore-submodules=dirty"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    drift = dirty ? `${dirty.split("\n").length} uncommitted file(s) at ${head}` : "none";
  } catch (err) {
    drift = `unknown — could not measure (${String(err.message || err).split("\n")[0].slice(0, 80)})`;
  }

  // 3. Assumptions that expired while nobody was watching become open work again.
  const expired = s.assumptions.filter((a) => {
    if (!a.valid || !a.expiresAt) return false;
    const t = new Date(a.expiresAt).getTime();
    return !Number.isFinite(t) || t < Date.now(); // unreadable = cannot be proven fresh
  });
  for (const a of expired) log.append("AssumptionInvalidated", { claim: a.claim, reason: "expired during downtime" });

  // 4. A reconcile that was itself interrupted (D7, crash point C1).
  //
  // Every write above is a separate append, and a crash can land between any
  // two of them. The one that mattered was between `EffectResolved{UNKNOWN,
  // via:"recovery-probe"}` and `MissionQuarantined`: the effect is no longer
  // STARTED, so the next reconcile's ambiguity set was empty, nothing
  // quarantined, `ambiguity-resolved` (which also reads only STARTED) let
  // RECOVERING → EXECUTING through, and a participant was launched over an
  // effect this runtime had already probed and could not account for.
  // Measured through the CLI with a real SIGKILL: launch, exit 7, ABANDONED.
  //
  // So the quarantine decision is read off the LEDGER, not off what this call
  // happened to probe: every recovery-probe UNKNOWN no human has answered since
  // quarantines, whichever reconcile wrote it. One interrupt (E3): if a
  // MissionQuarantined already covers them — the crash fell between it and the
  // phase change — it is not written twice; only the transition is finished.
  const after = unreconciled(log.read());
  if (after.unanswered.length) {
    if (!quarantine) {
      const u = after.unanswered[0];
      quarantine = {
        effect: u.id, kind: u.kind, target: u.target,
        question: `Did this land? The runtime cannot tell: ${u.evidence}`,
        resumed: "a previous reconcile probed this and stopped before it could quarantine",
      };
    }
    if (after.quarantined) quarantine = fold(log.read()).quarantine || quarantine;
    else log.append("MissionQuarantined", quarantine);
    const c = ctx();
    if (check("RECOVERING", "QUARANTINED", c).ok) transition(log, "RECOVERING", "QUARANTINED", c, by);
    return { halted: true, quarantine, steps, drift };
  }

  return { halted: false, steps, drift, expired: expired.map((a) => a.claim), chain };
}

/**
 * What recovery has left to do, read off the ledger alone — so that a process
 * that was not there (a restarted supervisor, `stwin resume`) can tell.
 *
 *   inFlight    effects STARTED and never resolved: somebody died mid-effect.
 *   unanswered  effects the RECOVERY probe resolved UNKNOWN, with no human
 *               answer since (the only way out of QUARANTINED is
 *               `QUARANTINED → EXECUTING` on `human-resolution-present`, so
 *               that transition is the answer). Inline-probe UNKNOWNs are NOT
 *               here on purpose: they quarantine at verification, where the
 *               interrupt can carry the verdict too (src/supervise.js,
 *               `quarantineOnUnknownEffect`).
 *   quarantined a MissionQuarantined already stands after every unanswered
 *               resolution — the question was asked; only the phase change
 *               may be missing.
 *   interrupted the phase is RECOVERING: a reconcile began and did not finish.
 *
 * What makes this stop being a check (rule 11)? A recovery-probe resolution
 * written without `via` — older ledgers — is invisible to `unanswered`; and an
 * event with no `seq` compares false everywhere. Every writer in this tree
 * sets both (src/log.js stamps `seq`; this file is the one writer of
 * `via:"recovery-probe"`).
 *
 * @param {object[]} events
 * @param {object} [s]  the fold of `events`, when the caller already has it
 */
export function unreconciled(events, s = fold(events)) {
  let answeredAt = 0;
  let quarantinedAt = 0;
  const recoveryUnknownAt = new Map();
  for (const e of events) {
    const p = e.payload || {};
    if (e.type === "MissionPhaseChanged" && p.from === "QUARANTINED" && p.to === "EXECUTING") answeredAt = e.seq;
    else if (e.type === "MissionQuarantined") quarantinedAt = e.seq;
    else if (e.type === "EffectResolved" && p.via === "recovery-probe" && p.outcome === "UNKNOWN") recoveryUnknownAt.set(p.id, e.seq);
  }
  const inFlight = [...s.effects.values()].filter((e) => e.status === "STARTED");
  const unanswered = [...s.effects.entries()]
    .filter(([id, e]) => e.status === "UNKNOWN" && recoveryUnknownAt.has(id)
      && e.resolvedSeq === recoveryUnknownAt.get(id) && recoveryUnknownAt.get(id) > answeredAt)
    .map(([id, e]) => ({ id, kind: e.kind, target: e.target ?? null, evidence: e.evidence, seq: e.resolvedSeq }));
  const lastUnanswered = Math.max(0, ...unanswered.map((u) => u.seq));
  return {
    inFlight,
    unanswered,
    quarantined: unanswered.length > 0 && quarantinedAt > lastUnanswered && quarantinedAt > answeredAt,
    interrupted: s.phase === "RECOVERING",
  };
}

// Handover acknowledgment — records that a brief was issued before write capability.
// This is NOT a comprehension gate: the participant is not examined (see REJECTED.md).
//
// AN ANSWER KEY MADE OF `undefined` IS NOT AN ANSWER KEY.
//
// `accept: s.decisions.map((d) => d.choice)` on records the CLI itself told
// participants to write as `{"text":"…"}` produced `[undefined]`, and
// `gradeGate` below does `String(a).toLowerCase().includes(...)` — so the key
// was literally the string "undefined" and the following was measured on
// 2026-08-30, on a mission with one ruled-out approach and four decisions:
//
//     gradeGate(q, ["u", "u"])   -> {passed: true, vacuous: false}
//     gradeGate(q, ["defin"])    -> {ok: true}
//     gradeGate(q, ["banana"])   -> {ok: false}
//
// A gate that any prefix of the word "undefined" clears, while reporting
// `vacuous: false` — i.e. claiming it asked something real. The fold now hands
// this function strings or nulls; the nulls are DROPPED rather than
// stringified, and a question whose key empties out is not asked at all, so
// `vacuous` tells the truth instead of a made-up pass.
export function gateQuestions(s) {
  const q = [];
  const usable = (xs) => xs.filter((a) => typeof a === "string" && a.trim());
  const ask = (id, question, accept) => { if (accept.length) q.push({ id, ask: question, accept }); };

  ask("ruled-out", "Name an approach already ruled out on this mission.",
      usable(s.ruledOut.map((r) => r.approach)));
  // A constraint is a bare protected path today; a declared `{text, run}` pair
  // has been written here before, and both are keys.
  ask("constraint", "Name a path you are forbidden to modify.",
      usable(s.constraints.map((c) => (typeof c === "string" ? c : c?.text))));
  ask("decision", "Name a decision already made that you must not relitigate.",
      usable(s.decisions.map((d) => d.choice)));
  return q;
}

export function gradeGate(questions, answers) {
  const graded = questions.map((q, i) => {
    const given = (answers[i] || "").trim().toLowerCase();
    const ok = q.accept.some((a) => given && String(a).toLowerCase().includes(given.slice(0, 12)));
    return { id: q.id, ok };
  });
  // `[].every(...)` is `true`, so an empty question set has always returned
  // `passed: true` — and `gateQuestions()` returns `[]` for any mission with no
  // ruled-out approaches, no constraints and no recorded decisions, which is
  // the ORDINARY case. Measured on a live run 2026-08-05:
  // `ComprehensionGateResult {questions: 0, passed: true}`.
  //
  // That is rule 11 exactly — the check did not fail, it ceased to exist, and
  // the ledger recorded its absence as a pass. `vacuous` is reported so a caller
  // can never again write "passed" without also being able to say whether
  // anything was asked. Deliberately NOT turned into `passed: false`: every
  // ordinary mission would then fail to recover, which trades a silent
  // over-claim for a loud outage.
  return { passed: graded.every((g) => g.ok), graded, vacuous: questions.length === 0 };
}
