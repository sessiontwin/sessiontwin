// The supervisor. This is the loop that turns a runtime into "leave at 7PM".
//
// It launches a participant, watches it, and when it dies — crash, rate limit,
// laptop asleep, or simply finishing a turn — reconciles the world, recompiles
// the brief, and hands the mission to the next participant in a deterministic
// failover order. It drives verification itself, because a participant asking to
// be marked done is a claim, and the thing that adjudicates a claim must not be
// the thing that made it.
//
// Two design decisions worth stating:
//
//   Progress is ledger movement. Not tokens, not output, not "the process is
//   still running". A participant that is thinking hard and a participant that
//   is wedged look identical from outside; a participant that has not appended
//   an event in ten minutes is stalled in both cases. This also means there is
//   no second heartbeat mechanism to keep in sync with the truth.
//
//   Every decision the supervisor makes is an event. "Why did gpt-5-codex pick
//   this up at 03:14" is answerable from the ledger, with the reason attached.

import { writeFileSync, renameSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { hostname } from "node:os";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fold, frontier } from "./state.js";
import { compileBrief } from "./brief.js";
import { graphContext, ensureGraph } from "./graph.js";
import { reconcile, unreconciled, gateQuestions, gradeGate } from "./recover.js";
import { check, transition, GuardViolation } from "./lifecycle.js";
import { verdictEvent, shadowingBinaries, serializeToolchainBaseline, reviveToolchainBaseline, verifierGit } from "./verify.js";
import { LEDGER_TAIL_WINDOW, HOST_ID } from "./log.js";
import { decideSync } from "./verifiers/index.js";
import { check as budgetCheck, unrecordedWarnings } from "./budget.js";
import { applyDefaults, pending, nextDeadlineMs } from "./decisions.js";
import { decide as twinDecide, BUNDLE_DIGEST, TWIN_VERSION } from "./twin.js";
import { ParticipantRegistry, launch, available, governed, launchable } from "./participant.js";
import { assertParticipantIsolation } from "./participant-isolate.js";
// The supervisor is the process that can read the ledger key. This is how it
// lends that ability to a participant that cannot, without lending the key.
import { serveParticipantChannel, CHANNEL_ENV } from "./participant-channel.js";
import {
  TranscriptSink, transcriptDir, parseAgentResult, toolUsesFrom, liveRenderer, renderLaunchResult,
  MAX_TRANSCRIPT_BYTES, isSessionId,
} from "./observe.js";
import { cancelRequested } from "./cancel.js";
import { dominantToolError, inertReason } from "./transcript-diagnosis.js";
// One durable whole-file write for the entire runtime — see src/atomic.js
// for what a bare temp-then-rename does not survive.
import { writeFileAtomicSync } from "./atomic.js";



/** Phases from which the supervisor will not continue. */
export const TERMINAL = ["COMPLETED", "QUARANTINED", "ABANDONED", "ARCHIVED"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * How long to wait for a SIGKILLed participant to actually be gone before the
 * runtime reports that it could not kill it.
 *
 * SIGKILL cannot be caught, so a process the supervisor is ALLOWED to kill dies
 * within one scheduler tick; this bound exists only to cover the reap, not to
 * give a reluctant process time to clean up. Two seconds is far beyond that and
 * far below anything that would delay a mission noticeably. Waiting longer would
 * not change the answer in the case this exists for — a cross-uid EPERM is
 * permanent, and no amount of waiting turns it into a death.
 */
const KILL_CONFIRM_MS = 2000;

/**
 * SIGKILL a launch — its whole process group when it leads one, else the one
 * pid. Throws what the kill threw, so the caller can record a refusal.
 *
 * `group` is the pid of a child the supervisor itself spawned with
 * `processGroup: true`, and nothing else: a bare `process.kill(-n)` on a pid
 * this process did not put in a group of its own would signal whatever group
 * happens to carry that number (CLAUDE.md rule 8). A group kill that is refused
 * (EPERM — the leader runs as another uid) or finds the group empty (ESRCH)
 * falls through to the direct child, which is exactly the old behaviour and
 * keeps its refusal semantics.
 */
export function killLaunch(child, group, sig = "SIGKILL") {
  if (Number.isInteger(group) && group > 0) {
    try { process.kill(-group, sig); return true; }
    catch (err) { if (err.code !== "EPERM" && err.code !== "ESRCH") throw err; }
  }
  return child.kill(sig);
}

/**
 * Is any LIVE process left in this process group?
 *
 * Signal 0 answers yes for a zombie too, and an orphan killed in a container
 * whose pid 1 does not reap stays a zombie; so on Linux the group's members are
 * read from /proc and zombies are skipped (the same reading
 * tools/release/stranger-walk.mjs makes). Elsewhere signal 0 is the answer.
 * EPERM is "alive": a member this uid may not signal still exists.
 */
export function groupAlive(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try { process.kill(-pgid, 0); } catch (err) { if (err.code === "ESRCH") return false; }
  if (process.platform !== "linux") return true;
  try {
    for (const name of readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      let stat;
      try { stat = readFileSync(`/proc/${name}/stat`, "utf8"); } catch { continue; }
      // pid (comm) state ppid pgrp ...; comm may hold spaces and parens.
      const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(f[2]) === pgid && f[0] !== "Z") return true;
    }
    return false;
  } catch { return true; }
}

/**
 * Company observation of this repo, written by morning on claim.
 * Missing or unreadable file ⇒ undefined, so compileBrief omits the section.
 */
export function repoUnderstandingOf(repo) {
  try {
    const raw = JSON.parse(readFileSync(join(repo, ".stwin", "repo-understanding.json"), "utf8"));
    if (!Array.isArray(raw?.lines) || !raw.lines.length) return undefined;
    return {
      lines: raw.lines.map((l) => String(l)),
      source: raw.source ? String(raw.source) : "claim",
    };
  } catch {
    return undefined;
  }
}

/**
 * The employee's STANDARD — the knowledge pack's ~8 KB SKILL.md body — written
 * by `morning` on claim to `.stwin/standard.md`, the same seam as
 * `.stwin/repo-understanding.json` above. Read as text; the byte cap is applied
 * where the brief is compiled (`standardBlock`, src/brief.js), so every caller
 * of `compileBrief` — this supervisor and `stwin brief` alike — is bounded by
 * one rule. Missing, unreadable or blank ⇒ undefined, so compileBrief omits
 * the section; a standard that could not be read is not silently an empty one
 * because the section is absent rather than present-and-empty.
 *
 * @param {string} repo
 * @returns {{text: string, source: string}|undefined}
 */
export function standardOf(repo) {
  try {
    const text = readFileSync(join(repo, ".stwin", "standard.md"), "utf8");
    if (!text.trim()) return undefined;
    return { text, source: ".stwin/standard.md" };
  } catch {
    return undefined;
  }
}

/**
 * Read one `.stwin/<file>` seam and hand back its rows, or nothing.
 *
 * The three JSON seams in this file (`repo-understanding.json`, this, and the
 * one below it) exist because the RUNTIME asks and the CLAIM answers: morning
 * writes what the company holds into the worktree at claim time, and the brief
 * reads it. Nothing here calls the cloud, and NOTHING BREAKS WHEN NOBODY
 * ANSWERS — a missing, unreadable, non-JSON or empty file is `undefined`, and
 * `compileBrief` then omits the section entirely rather than printing a
 * heading over nothing.
 *
 * `rows` is required to be a non-empty array on purpose. `{rows: []}` would be
 * a file asserting "the company has none of these", which is not the same
 * sentence as "nobody wrote this file", and this function cannot tell the two
 * apart — so it refuses to let either one print a heading.
 *
 * @param {string} repo
 * @param {string} file   basename under `<repo>/.stwin/`
 * @returns {{rows: object[], source: string}|undefined}
 */
function rowSeamOf(repo, file) {
  try {
    const raw = JSON.parse(readFileSync(join(repo, ".stwin", file), "utf8"));
    const rows = Array.isArray(raw) ? raw : raw?.rows;
    if (!Array.isArray(rows) || !rows.length) return undefined;
    return { rows: rows.filter((r) => r && typeof r === "object"), source: `.stwin/${file}` };
  } catch {
    return undefined;
  }
}

/**
 * THE FOUNDER'S RULINGS, as the claim delivered them.
 *
 * Written by the claim from the context pack's `standing.rulings`
 * (the cloud plane's context-pack loader, outside this repository), which is
 * itself a `select subject_kind, ruling, reason from founder_rulings … order
 * by created_at desc limit 10`. Each element is one row,
 * newest first; the byte cap is applied where the brief is compiled
 * (`rulingsBlock`, src/brief.js), so both routes to a brief — this supervisor
 * and `stwin brief` — are bounded by one rule.
 *
 * @param {string} repo
 * @returns {{rows: object[], source: string}|undefined}
 */
export function founderRulingsOf(repo) {
  return rowSeamOf(repo, "founder-rulings.json");
}

/**
 * HOW EARLIER MISSIONS ON THIS REPOSITORY ENDED, as the claim delivered them.
 *
 * Written by the claim from the context pack's `history.missions`, which is
 * `mission_outcomes` joined to `missions` on the SAME `missions.repo` as this
 * mission, with a count of that mission's `verdicts` rows
 * (`context-pack-load.ts`). Each element is one finished mission, newest
 * first. The byte cap is applied in `historyBlock`, src/brief.js.
 *
 * @param {string} repo
 * @returns {{rows: object[], source: string}|undefined}
 */
export function missionHistoryOf(repo) {
  return rowSeamOf(repo, "mission-history.json");
}

/**
 * WHAT A MODEL ASSERTED AFTER EARLIER MISSIONS, as the claim delivered it.
 *
 * Written by morning from the claim's `asserted_learnings` — `session_learnings`
 * rows, `standing` locked to 'asserted' in their migration — which travel
 * BESIDE the context pack and never inside it, because the pack carries nothing
 * a model wrote. Rendered by `learningsBlock`, src/brief.js, under its own
 * UNVERIFIED heading.
 *
 * @param {string} repo
 * @returns {{rows: object[], source: string}|undefined}
 */
export function assertedLearningsOf(repo) {
  return rowSeamOf(repo, "asserted-learnings.json");
}

/**
 * The unattended loop: launch a participant, watch it, reconcile what it leaves
 * behind, adjudicate its work against the contract, and hand the mission on
 * when it cannot continue.
 *
 * Stops only at a terminal phase or when it runs out of the resources it was
 * given. Every decision it takes is appended to the ledger with a reason.
 */
/**
 * Did this participant fail to start, as opposed to dying while working?
 *
 * Exported so its test exercises this function rather than a copy of it. A test
 * that restates the predicate agrees with itself no matter what production does
 * — the defect class this repository is about, committed in the guard against it.
 *
 * `typeof code === "number"`, not `code !== 0`: a process killed by a signal
 * reports `code: null`, and `null !== 0` is true, so the loose form calls every
 * signal death a startup failure.
 *
 * Scope of that hazard, stated exactly, because the first version of this
 * comment overstated it and an independent mutation run said so. It does NOT
 * reach the headline demo: `demo/run.sh` launches `demo/participant.js` directly
 * and kills that pid itself, so no Supervisor is constructed on that path, and
 * the demo blocks until an effect is in flight before killing — which means
 * `moved` is true and the call site short-circuits either way.
 *
 * What it does reach is a *supervised* signal death that lands before any ledger
 * movement: an OOM kill at startup, a container stop during the agent's first
 * seconds, an operator's `kill -9` on a participant that has not yet proposed
 * anything. Two of those in a row abandon a mission that was only unlucky. That
 * is narrower than "the demo breaks" and it is still worth the guard.
 *
 * A signal death is the crash path. A stall has its own path. Only a process
 * that chose its own nonzero exit status is a startup failure.
 *
 * @param {{reason: string, code: number|null, signal?: string|null}} result
 */
// NOVELTY, and why the category list that used to live here is gone.
//
// The first rule counted every participant-authored event as acting, and an
// adversarial reviewer defeated it with one `stwin record assumption` per
// launch: twelve launches, `launch cap reached`, the live night restored.
// The second rule excluded four annotation kinds by name — and the same
// reviewer showed the cost: a participant genuinely narrowing a hard problem,
// recording real decisions and not yet ready to commit, was ABANDONED after two
// launches. That one destroys work, which is worse than wasting launches.
//
// Both rules were asking the wrong question. "Which KIND of event is this?"
// cannot separate thinking from spinning, because they emit the same kinds.
// "Is this event NEW?" can: an agent making progress records something it has
// not recorded before, and an agent spinning repeats itself. So the category
// list is deleted and the comparison is against everything the participant has
// already said in this mission.
//
// `EffectProposed` stays unconditional — it went through policy and a
// capability mint, and a genuinely repeated proposal is refused upstream by the
// idempotency check, so it never reaches here twice.

export function failedToStart(result) {
  return result.reason === "exit" && !result.signal &&
         typeof result.code === "number" && result.code !== 0;
}

/**
 * Why the mission stops after a run of launches that started nothing — and the
 * one case where "it cannot start" is a lie.
 *
 * MEASURED 2026-08-11. The operator provisioned `stwin-agent` (uid 502) as this
 * package's own docs instruct. Participants launched as uid 502, which cannot
 * traverse the operator's iCloud home, and node reported that denial as
 * `Error: Cannot find module '.../demo/participant.js'` — exit 1, no signal, so
 * `failedToStart` said yes and this sentence said RETRY FUTILITY. The operator
 * spent most of a working day looking for a broken participant. There was none:
 * the participant was never allowed to read its own program.
 *
 * `failedToStart` is not wrong and is not being weakened — the launch really did
 * exit nonzero having recorded nothing, and retrying really is futile. What was
 * wrong is the CAUSE it asserted. So the predicate is untouched and only the
 * explanation gains a second, better-evidenced branch: when the launch measured
 * that the participant user is denied read on the program, say THAT, name the
 * account, and name the path.
 *
 * Exported, and shared with `run()`, so the test that pins this wording
 * exercises the sentence the operator actually sees rather than a copy of it.
 * `programAccess.readable === false` and nothing looser: `null` is the probe's
 * word for UNKNOWN (§38) and an unknown may not buy a confident diagnosis.
 *
 * @param {string} participantId
 * @param {{code: number|null, programAccess?: {readable: boolean|null, reason: string|null}|null}} result
 * @param {number} futile   consecutive launches that started nothing
 */
export function futileLaunchReason(participantId, result, futile) {
  const denial = result?.programAccess?.readable === false ? result.programAccess : null;
  if (denial) {
    return `${participantId} exited ${result.code} without recording any work — `
         + `it was NOT ALLOWED TO READ ITS OWN PROGRAM, so it never ran: ${denial.reason}`;
  }
  return `${participantId} exited ${result.code} without recording any work, `
       + `${futile} times running — it cannot start, so retrying cannot help`;
}

/**
 * How a launch ended, in one phrase, for the ledger and the operator.
 *
 * Exported and shared by `participant-finished` and `ParticipantDied` so the
 * two cannot disagree — and so a new ending has ONE place to be named. Both
 * call sites read `result.reason === "stall" ? "stalled" : exit ${code}`, which
 * silently absorbed every future reason into the exit branch: a launch the
 * runtime KILLED at its timeout was about to be recorded as `exit null`, i.e.
 * as a process that chose to stop, with no code and no signal. That is rule 7's
 * exact shape — a runtime that killed something must say it killed it, and a
 * timeout that reads as an ordinary exit is a timeout reported as a pass by
 * anything downstream that only looks at the phrase.
 *
 * @param {{reason: string, code: number|null, signal?: string|null, durationMs?: number}} r
 */
export function endingOf(r) {
  // A kill the runtime could not perform outranks every phrase below, because
  // all of them assert that the participant STOPPED. It did not: it is still
  // running, unparented, and the operator is the only one who can end it. Said
  // first and in full, including the pid, since by morning the ledger is the
  // only place that number still exists.
  if (r.kill_refused) {
    const secs = Math.round((r.durationMs ?? 0) / 1000);
    return `NOT KILLED after ${secs}s — the runtime tried to stop this participant `
         + `at its ${r.reason === "timeout" ? "per-launch ceiling" : r.reason} and was refused `
         + `(${r.kill_refused}). It is STILL RUNNING as pid ${r.orphan_pid ?? "unknown"} and must be `
         + `stopped by hand — under participant isolation that needs the owner of the `
         + `participant's uid, not the account this runtime runs as.`;
  }
  switch (r.reason) {
    case "stall":     return "stalled";
    case "timeout":   return `TIMEOUT after ${Math.round((r.durationMs ?? 0) / 1000)}s — killed at its per-launch ceiling`;
    case "cancelled": return "cancelled — an operator asked for the mission to stop";
    default:          return `exit ${r.code}${r.signal ? ` ${r.signal}` : ""}`;
  }
}

/**
 * How much of an elapsed interval was the machine suspended?
 *
 * The loop asked to sleep `expectedMs` and observed `actualMs`. Ordinary
 * scheduling jitter, GC and a loaded machine stretch that by tens or hundreds of
 * milliseconds — this must never fire on those, or it would forgive real stalls.
 *
 * So the bar is deliberately high and absolute rather than proportional: the
 * overshoot must exceed both `4 × expected` AND a flat 30 seconds. A poll that
 * asked for 2s and came back 45s later did not experience jitter. A poll that
 * asked for 2s and came back in 2.4s did, and gets nothing.
 *
 * Returns 0 when nothing unusual happened, so the caller's arithmetic is a
 * no-op in the ordinary case rather than a special case.
 */
export function suspensionGap(expectedMs, actualMs, floorMs = 30_000) {
  const expected = Number(expectedMs);
  const actual = Number(actualMs);
  if (!Number.isFinite(expected) || !Number.isFinite(actual)) return 0;
  const overshoot = actual - expected;
  if (overshoot <= floorMs) return 0;
  if (overshoot <= expected * 4) return 0;
  return Math.round(overshoot);
}
/**
 * Has a SUPERVISING PROCESS already launched a participant against this ledger?
 *
 * This is the question, and it took two tries to ask it properly. The first
 * attempt asked "has anything executed" and keyed on `EffectProposed` /
 * `EffectResolved`, which is a different and wrong question: a mission's ledger
 * carries seeded and inherited decision history that no participant of this
 * mission ever produced, and treating that as "a participant has run" refused
 * verdicts on missions where nothing had run at all. Measured — it turned three
 * green supervise tests ABANDONED before the signal was narrowed.
 *
 * The narrow signal is evidence of a PROCESS, not of work:
 *
 *   SupervisorDecision{action:"launch"}   src/supervise.js:749 — only a live
 *                                         Supervisor writes this, and it writes
 *                                         it immediately before spawning
 *   ParticipantDied                       src/supervise.js:1981 — a launch that
 *                                         reached its end, however it ended
 *
 * Both are appended by the supervising process itself, so their presence means
 * some earlier process got as far as running something here. That is exactly
 * the boundary a baseline has to be older than.
 *
 * NOT `LeaseAcquired` and NOT `ComprehensionGateResult`: both are handover
 * ceremony, and `bin/stwin.js:732` writes a lease at `stwin start`, before any
 * supervisor exists.
 */
const PRIOR_LAUNCH_EVENTS = new Set(["ParticipantDied"]);

export function missionHasLaunched(events) {
  return events.some((e) => PRIOR_LAUNCH_EVENTS.has(e?.type)
    || (e?.type === "SupervisorDecision" && e?.payload?.action === "launch"));
}

/** The ledger record that carries a mission's toolchain baseline. */
export const TOOLCHAIN_BASELINE_EVENT = "ToolchainBaselineSealed";

/**
 * Fix this mission's toolchain baseline once, on the ledger, and hand every
 * later process the same one.
 *
 * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
 *
 * `this.toolchainBaseline = shadowingBinaries()` in the constructor below used
 * to be the whole mechanism, under a comment calling this "the one long-lived
 * process that spans every launch". It is not one process. `bin/stwin.js`
 * builds a brand new `Supervisor` on every `stwin run` and every `stwin
 * resume`, against one on-disk ledger — that is what a crash-and-resume IS —
 * and the second process's scan is taken with whatever the first process's
 * participant already put on PATH. Measured at HEAD, no mutation, two real
 * `Supervisor`s and one real ledger:
 *
 *     #1 built before a `uname` shim lands    done-when → INCONCLUSIVE  correct
 *     #2 built after it, same ledger          done-when → PASS          the escape
 *
 * The product's own package description is "the mission outlives the process".
 * The baseline is the mission's fact and it was living in a process's memory.
 *
 * ── WHY THE LEDGER AND NOT A FILE ──────────────────────────────────────────
 *
 * A sidecar under `.stwin/` would survive a restart just as well and would be
 * worthless: the participant can write files in the repository, so it could
 * append its own shim to the "baseline" and be graded against a record of its
 * own making. The ledger is a hash chain — rewriting a sealed record breaks it,
 * and `verifyChain()` says so. Tamper-evidence is the whole reason this fact
 * goes here rather than anywhere cheaper.
 *
 * ── WHY THE CONSTRUCTOR, WHICH IS AN ODD PLACE TO WRITE ────────────────────
 *
 * Because construction is the process boundary. `bin/stwin.js:1637` is the one
 * `new Supervisor(...)` in the product, and it runs once per `stwin run` /
 * `stwin resume`. Sealing anywhere later — at first launch, at first
 * verification — misses the case that produced the defect: a process that
 * starts, launches nothing, and dies. Its successor must still inherit a
 * baseline from before it.
 *
 * ── R11: WHAT MAKES THIS STOP BEING A CHECK ────────────────────────────────
 *
 * Every failure here has exactly one safe direction, and it is never "no
 * baseline", because `verify()` opens its guards with `if (toolchainBaseline)`
 * — a null hands back the pre-2026-08-25 world in silence. So this function
 * never returns null and never returns an untagged Map:
 *
 *   sealed record present, revives      → origin `mission`   trusted
 *   sealed record present, will not     → origin `unrecoverable`
 *   absent, nothing has launched here   → seal it now, origin `mission`
 *   absent, but a process already        → origin `late`     (the legacy
 *     launched a participant here          mid-flight ledger: the earliest scan
 *                                          obtainable is already contaminated)
 *   too large for one ledger record     → origin `oversize`
 *   the append threw / no usable log    → origin `unsealed`
 *
 * and the four non-`mission` origins make `verify()` downgrade a `run`
 * predicate's PASS to INCONCLUSIVE rather than believing it. An absent baseline
 * must never read as "nothing was shadowing"; that is the fail-open shape the
 * 2026-08-25 finding is about.
 *
 * @param {import("./log.js").Log} log
 * @param {Map} live   this process's own scan, the fallback and the thing sealed
 * @returns {Map} always a usable baseline, always carrying an `origin`
 */
export function sealToolchainBaseline(log, live) {
  const untrusted = (origin) => { live.origin = origin; return live; };
  if (!log || typeof log.read !== "function" || typeof log.append !== "function") {
    return untrusted("unsealed");
  }

  let events;
  try { events = log.read(); } catch { return untrusted("unsealed"); }

  // Newest wins. There should only ever be one, and if a second exists the
  // later one is the one a reader of the ledger would believe, so it is the one
  // graded against — never a quiet disagreement between two.
  const sealed = [...events].reverse().find((e) => e?.type === TOOLCHAIN_BASELINE_EVENT);
  if (sealed) {
    if (sealed.payload?.late === true) return untrusted("late");
    if (sealed.payload?.oversize === true) return untrusted("oversize");
    const revived = reviveToolchainBaseline(sealed.payload?.baseline);
    return revived || untrusted("unrecoverable");
  }

  // No mission on this ledger yet means no earlier process to have crossed a
  // boundary from, and nothing to seal to. The live scan is the truth.
  if (!events.some((e) => e?.type === "MissionCreated")) return live;

  // Nothing sealed yet, so this process's scan becomes the mission's — UNLESS
  // an earlier process already launched something here, in which case the
  // earliest scan obtainable is already downstream of a participant and means
  // nothing. Record it either way, so a reader months from now can see when the
  // runtime first looked; `late` is what decides whether anyone may believe it.
  const late = missionHasLaunched(events);
  const payload = {
    baseline: serializeToolchainBaseline(live),
    late,
    why: late
      ? "sealed after this mission had already executed — the toolchain here is not the one it started with"
      : "sealed before any participant ran",
  };
  // R11 again, and the reason `LEDGER_TAIL_WINDOW` is exported rather than
  // copied: `Log.append()` re-reads a fixed tail window to confirm its own
  // write landed, so a record larger than that window throws `LedgerCorrupt`
  // blaming a concurrent writer. A baseline is 27 KB on this machine and is a
  // function of how many directories are on PATH, so "it fits" is a property of
  // an environment, not of this code. When it does not fit, say so on the
  // ledger in one small record and refuse to vouch — the failure a reader must
  // never get is a mission that looks baselined and is not.
  const headroom = LEDGER_TAIL_WINDOW - 2048;   // seq/ts/actor/type/prev/hash and the terminator
  const oversize = JSON.stringify(payload).length > headroom;
  try {
    log.append(TOOLCHAIN_BASELINE_EVENT, oversize
      ? { late, oversize: true, bytes: JSON.stringify(payload).length, limit: headroom,
          why: "the toolchain baseline for this machine does not fit in one ledger record; nothing was sealed" }
      : payload);
  } catch {
    // A locked, torn or superseded ledger. Refusing to build the Supervisor
    // over it is not this function's call to make — but grading a command with
    // a baseline nothing agreed to is, and the answer is no.
    return untrusted("unsealed");
  }
  if (oversize) return untrusted("oversize");
  return late ? untrusted("late") : live;
}

// ── THE SUPERVISOR MARKER (D7) ────────────────────────────────────────────
//
// `.stwin/supervisor.json`: which process is supervising this mission, on which
// boot of which machine, and which participant pid it launched. Written when a
// run begins, updated when a participant is launched or ends, removed when the
// run returns. A run that was SIGKILLed leaves it behind, and that is the point:
// the next run reads it to ask whether those processes are really gone before
// it declares them dead.
//
// NOT a lock. Two runs that both find nothing to reconcile still both proceed,
// exactly as before this file existed; the marker only adds a refusal on the
// one path that declares a predecessor dead (`reconcilePredecessor`).

const MARKER_FILE = "supervisor.json";

function markerPath(log) {
  return log?.dir ? join(log.dir, MARKER_FILE) : null;
}

/** The marker a previous run left, or null. Never throws. */
export function readSupervisorMarker(log) {
  const path = markerPath(log);
  if (!path) return null;
  try {
    const m = JSON.parse(readFileSync(path, "utf8"));
    return m && typeof m === "object" ? { ...m, path } : { unreadable: true, path };
  } catch (err) {
    // Absent is the ordinary case. Present and unparseable is NOT "nobody was
    // here" — it is a marker nobody can read, and `markerAlive` treats it as a
    // question it cannot answer.
    return err?.code === "ENOENT" ? null : { unreadable: true, path };
  }
}

/** Write (or update) this process's marker. Returns the token written, or null. */
export function writeSupervisorMarker(log, { participantPid = null, token = null } = {}) {
  const path = markerPath(log);
  if (!path) return null;
  const t = token || `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    writeFileAtomicSync(path, JSON.stringify({
      pid: process.pid, host: HOST_ID, token: t, participantPid, at: new Date().toISOString(),
    }) + "\n");
    return t;
  } catch {
    // Fails soft: before this marker existed every run proceeded without it.
    // See `reconcilePredecessor` on what that costs.
    return null;
  }
}

/** Remove the marker only if it is still the one this run wrote. */
export function clearSupervisorMarker(log, token) {
  const path = markerPath(log);
  if (!path || !token) return;
  try {
    const m = JSON.parse(readFileSync(path, "utf8"));
    if (m?.token === token) rmSync(path, { force: true });
  } catch { /* already gone, or not ours */ }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code === "EPERM"; }
}

/**
 * Is anything the marker names still running? Returns a sentence saying what,
 * or null when everything it names is gone.
 *
 * A pid only means something on the boot that issued it. Same host and boot:
 * ask the kernel. Same hostname, different boot: the machine restarted, so
 * everything on the old boot is gone. Another hostname (this repository can
 * live on a synced drive), or a marker nobody can read: cannot tell, and
 * "cannot tell" refuses — the refusal names the file to remove once a human
 * has checked.
 */
export function markerAlive(m) {
  if (!m) return null;
  if (m.unreadable) return `the supervisor marker ${m.path} cannot be read, so whether its run is still going cannot be told`;
  const host = String(m.host || "");
  if (host !== HOST_ID) {
    const sameName = host.includes("#") && host.slice(0, host.lastIndexOf("#")) === hostname();
    if (sameName) return null;
    return `the previous run was on ${host || "an unnamed host"} and this is ${HOST_ID}, so whether it is still going cannot be told from here — remove ${m.path} once it has stopped`;
  }
  const live = [];
  if (m.pid !== process.pid && pidAlive(m.pid)) live.push(`its supervisor (pid ${m.pid})`);
  if (pidAlive(m.participantPid)) live.push(`its participant (pid ${m.participantPid})`);
  return live.length ? `${live.join(" and ")} ${live.length > 1 ? "are" : "is"} still running` : null;
}

export class Supervisor {
  /**
   * @param {object} opts
   * @param {import("./log.js").Log} opts.log
   * @param {string}  opts.repo
   * @param {ParticipantRegistry} [opts.registry]
   * @param {string[]} [opts.failover]      preferred participant order
   * @param {number}  [opts.stallMs]        no ledger movement for this long ⇒ stalled
   * @param {number}  [opts.maxLaunches]    hard cap on participant launches
   * @param {number}  [opts.futileLimit]    consecutive launches that exit nonzero
   *                                        having appended nothing, before the
   *                                        mission stops trying. Two, not one:
   *                                        one failure may be a rate limit or a
   *                                        network blip and deserves a retry.
   *                                        Two identical no-work failures is a
   *                                        broken participant, not bad luck.
   * @param {number}  [opts.pollMs]
   * @param {(e:object)=>void} [opts.onEvent]  progress reporting, never control flow
   */
  /**
   * @param {number}  [opts.launchTimeoutMs]  hard ceiling on ONE launch. Distinct
   *                                          from `stallMs`, which measures
   *                                          ledger movement: a participant can
   *                                          append an event every minute for
   *                                          nine hours and never stall, and this
   *                                          is what stops that.
   * @param {boolean} [opts.resumeSessions]   continue a tool's own conversation
   *                                          across launches. Off by default —
   *                                          see `shouldResume` for why the safe
   *                                          direction is the cold one.
   * @param {AbortSignal} [opts.signal]       in-process cancellation
   * @param {"inherit"|"ignore"} [opts.stdio] whether a human is watching
   */
  constructor({ log, repo, registry, failover = [], script, stallMs = 600_000, maxLaunches = 12, futileLimit = 2, inertLimit = 2, pollMs = 200, maxWaitMs = 3600_000, secret = null, onEvent = () => {},
                launchTimeoutMs = 3600_000, resumeSessions = false, signal = null, stdio = "inherit",
                transcriptBytes = MAX_TRANSCRIPT_BYTES }) {
    this.log = log;
    this.repo = repo;
    // The set of system-command shadows present BEFORE any participant runs,
    // so verification can tell a tool the mission planted from one that was
    // always there. See shadowingBinaries / the finding it cites in
    // src/verify.js.
    //
    // The scan is this process's. The BASELINE is the mission's, and the two
    // are not the same thing — this comment used to call the constructor "the
    // one long-lived process that spans every launch", which was false:
    // bin/stwin.js:1637 builds a new Supervisor on every `stwin run` and every
    // `stwin resume`, so a mission that crashed once was graded against a scan
    // taken after its own participant had already planted a shim. That is the
    // 2026-08-25 escape, re-admitted by one resume. `sealToolchainBaseline`
    // fixes the fact on the ledger the first time any process looks, and hands
    // every later process the same one — or, when it cannot, hands back a
    // baseline tagged untrusted so `verify()` refuses the command verdict
    // instead of quietly believing a scan of the mission's own leavings.
    this.toolchainBaseline = shadowingBinaries();
    this.toolchainBaseline = sealToolchainBaseline(log, this.toolchainBaseline);
    this.registry = registry || new ParticipantRegistry();
    this.failover = failover;
    this.script = script;
    this.stallMs = stallMs;
    this.maxLaunches = maxLaunches;
    // A NaN or a negative here would remove the check rather than fail it —
    // `futile >= NaN` is false forever, which is R11's exact shape and how
    // `20-r` removed the launch cap. Refuse the argument instead of carrying it.
    if (!Number.isInteger(futileLimit) || futileLimit < 1) {
      throw new Error(`futileLimit must be a positive integer, got ${futileLimit}`);
    }
    this.futileLimit = futileLimit;
    // Same shape as futileLimit, same reason (R11): `inert >= NaN` is false
    // forever, which does not fail the cap — it deletes it, and nothing goes red.
    if (!Number.isInteger(inertLimit) || inertLimit < 1) {
      throw new Error(`inertLimit must be a positive integer, got ${inertLimit}`);
    }
    this.inertLimit = inertLimit;
    // A timeout that is not a positive finite number is not a timeout. Same
    // shape, same reason as futileLimit above (R11): `elapsed > NaN` is false
    // forever, so the ceiling would not fail — it would cease to exist, and a
    // wedged launch would run until the wall-clock budget died eight hours later.
    // `Infinity` is accepted and means "no per-launch ceiling", which is the old
    // behaviour, stated rather than reached by accident.
    // `typeof === "number"` and not merely `> 0`. The loose form accepts the
    // STRING "600", because `"600" > 0` coerces and is true — and while that one
    // happens to behave, a string arriving here at all means some flag path
    // stopped converting, and the next one through is `"abc"`, `""` (which is
    // `0`) or `"1e9"`. `Number.isInteger` is not usable because `Infinity` is a
    // legal answer here and means "no per-launch ceiling" — the old behaviour,
    // stated rather than reached by accident.
    if (typeof launchTimeoutMs !== "number" || Number.isNaN(launchTimeoutMs) || launchTimeoutMs <= 0) {
      throw new Error(`launchTimeoutMs must be a positive number or Infinity, got ${JSON.stringify(launchTimeoutMs)}`);
    }
    this.launchTimeoutMs = launchTimeoutMs;
    // Refused HERE rather than by `TranscriptSink`, which also refuses it. Both
    // matter and they are not the same guard: the sink is constructed inside
    // `runOnce`, so its throw lands mid-mission, after the lease is held and
    // possibly after work has been done. A supervisor that cannot bound what it
    // stores must not be built at all.
    if (typeof transcriptBytes !== "number" || !Number.isFinite(transcriptBytes) || transcriptBytes <= 0) {
      throw new Error(`transcriptBytes must be a positive finite number, got ${JSON.stringify(transcriptBytes)}`);
    }
    this.resumeSessions = resumeSessions === true;
    this.signal = signal || null;
    this.stdio = stdio;
    this.transcriptBytes = transcriptBytes;
    /** sessionId carried between launches, keyed by adapter id. Never read from
     *  a file the participant writes — see `shouldResume`. */
    this.sessions = new Map();
    this.cancelled = null;

    this.pollMs = pollMs;
    this.maxWaitMs = maxWaitMs;
    this.onEvent = onEvent;
    // Fence at the funnel, exactly as `openLog()` does for the CLI.
    //
    // F1 fenced the participant: `launch()` exports STWIN_FENCING_TOKEN and
    // `openLog()` wraps append, so every CLI write carries the generation. The
    // SUPERVISOR was never fenced. It builds its own `Log`, and while
    // `this.append()` passed the token explicitly, `transition(this.log, …)`
    // calls `log.append` directly with no token at all (src/lifecycle.js:212) —
    // so a superseded supervisor could still append `MissionPhaseChanged` and
    // drive the phase of a mission it no longer holds.
    //
    // Wrapping here rather than threading a token through `transition()` and its
    // 44 call sites is the same choice F1 made, for the same reason: enforcement
    // belongs where the write happens, not at each caller who might forget. An
    // explicit `opts.fencingToken` still wins, and the token is read at CALL
    // time so it picks up whatever generation `admit()` last minted.
    const rawAppend = this.log.append.bind(this.log);
    this.log.append = (type, payload, actor, opts = {}) =>
      rawAppend(type, payload, actor,
        this.fencingToken !== undefined ? { fencingToken: this.fencingToken, ...opts } : opts);

    this.launches = 0;
    this.futile = 0;
    this.inert = 0;
    this.lastSkips = [];
    this.child = null;
    this.childGroup = null;
    this.lastLaunchMadeNoProgress = false;
    this.secret = secret;
  }

  state() { return fold(this.log.read()); }

  /**
   * Every supervisor write goes through here so it carries the lease generation
   * this supervisor was admitted under. Before `admit()` there is no generation
   * and nothing is presented — an unfenced write is the old behaviour, not a
   * silent bypass, and it only happens before any participant exists.
   */
  append(type, payload, actor) {
    return this.log.append(type, payload, actor,
      this.fencingToken !== undefined ? { fencingToken: this.fencingToken } : undefined);
  }
  ctx(extra = {}) { const s = this.state(); return { state: s, frontier: frontier(s), ...extra }; }

  decide(action, reason, extra = {}) {
    this.append("SupervisorDecision", { action, reason, ...extra });
    this.onEvent({ action, reason, ...extra });
  }

  /** The next participant to try: deterministic, and skipping ones that cannot
   *  run on this machine. A missing binary is a refusal now, not a mission that
   *  silently makes no progress all night. */
  nextParticipant(exclude = []) {
    const order = this.registry.order(this.failover, this.registry.ids());
    // Remembered so the abandon summary can say WHY nobody could be handed the
    // mission, instead of asserting a machine problem that may not exist.
    this.lastSkips = [];
    for (const id of order) {
      if (exclude.includes(id)) continue;
      const a = this.registry.get(id);
      const av = available(a);
      if (!av.ok) { this.lastSkips.push({ id, reason: av.reason }); this.decide("skip-participant", av.reason, { participant: id }); continue; }
      // Can run ≠ can be seen. An adapter whose effects only reach the governed
      // path through hooks is skipped when those hooks are absent, exactly as a
      // missing binary is skipped — the alternative is what the first live
      // mission did: launch, and supervise an agent whose actions the runtime
      // could not evaluate, record, or refuse.
      const gv = governed(a, this.repo);
      if (!gv.ok) { this.lastSkips.push({ id, reason: gv.reason }); this.decide("skip-participant", gv.reason, { participant: id }); continue; }
      // Can run, can be seen — and can it do work at all? An interpreter with no
      // program is a REPL, which stalls for the full timeout and is killed, over
      // and over, on a mission that failed over to `script` with no --script.
      const lv = launchable(a, { script: this.script });
      if (!lv.ok) { this.lastSkips.push({ id, reason: lv.reason }); this.decide("skip-participant", lv.reason, { participant: id }); continue; }
      // Hostile participant assumption: refuse when isolation is required but
      // not configured, or when STWIN_PARTICIPANT_USER sudo preflight fails.
      const iso = assertParticipantIsolation(process.env, { preflightSudo: true });
      if (!iso.ok) {
        this.lastSkips.push({ id, reason: iso.reason });
        this.decide("skip-participant", iso.reason, { participant: id, isolation: iso.status.status });
        continue;
      }
      return a;
    }
    return null;
  }

  /**
   * Where HEAD is, and what is not in it.
   *
   * The CONTRACT tells the participant "uncommitted work does not exist to the
   * verifier — commit, or it did not happen", and then gave it no way to know
   * whether it had. `stwin brief` on the CLI has passed `opts.git` since it was
   * written; `writeBrief()` — the path that feeds every SUPERVISED launch, which
   * is every unattended one — did not, so the sentence that matters most was
   * unanswerable exactly where no human was watching to answer it.
   *
   * Never throws: a brief that fails for want of a git line is worse than a
   * brief without one, and a repo mid-rebase or freshly `init`ed has no HEAD.
   *
   * Through `verifierGit` (src/verify.js), like `reconcile()`: `writeBrief()`
   * runs before every relaunch, after a dead participant has had the
   * repository's `.git/config` to write, and a bare `git status` ran its
   * `core.fsmonitor` program as the supervisor (review of stwin-verify-4,
   * measured 2026-11-13).
   */
  gitLine() {
    const run = (args) => verifierGit(this.repo, args, {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000,
    }).trim();
    try {
      const head = run(["rev-parse", "--short", "HEAD"]);
      let dirty = [];
      try { dirty = run(["status", "--porcelain"]).split("\n").filter(Boolean); } catch { dirty = null; }
      if (dirty === null) return `HEAD ${head}`;
      return dirty.length
        ? `HEAD ${head} — ${dirty.length} uncommitted change(s); the verifier will not see them`
        : `HEAD ${head} — working tree clean`;
    } catch {
      return null;
    }
  }

  /**
   * Committed churn since the mission's base revision, ranked and bounded.
   *
   * `--numstat` rather than `--stat` so the ranking is ours and deterministic
   * rather than git's column formatting. Binary files report `-` for both
   * counts; they are kept (the successor should know a binary moved) with
   * zeroes, not dropped.
   *
   * Never throws — a rewritten base, a shallow clone or a missing rev must cost
   * the brief nothing.
   *
   * @param {string|null} baseRev
   * @param {number} [limit] files listed before truncation
   */
  changedSinceBase(baseRev, limit = 10) {
    if (!baseRev) return null;
    let raw;
    try {
      raw = execFileSync("git", ["diff", "--numstat", `${baseRev}..HEAD`], {
        cwd: this.repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000,
      });
    } catch {
      return null;
    }
    const rows = raw.split("\n").filter(Boolean).map((line) => {
      const [a, r, ...rest] = line.split("\t");
      return { path: rest.join("\t"), added: Number(a) || 0, removed: Number(r) || 0 };
    }).filter((f) => f.path);
    if (!rows.length) return null;

    const total = rows.reduce((acc, f) => ({
      files: acc.files + 1, added: acc.added + f.added, removed: acc.removed + f.removed,
    }), { files: 0, added: 0, removed: 0 });
    // Churn first, then path, so equal-churn files order identically every run.
    rows.sort((x, y) => (y.added + y.removed) - (x.added + x.removed) || x.path.localeCompare(y.path));
    return {
      baseRev: baseRev.slice(0, 7),
      files: rows.slice(0, limit),
      truncated: Math.max(0, rows.length - limit),
      total,
    };
  }

  writeBrief() {
    const events = this.log.read();
    // Ensure on every brief write so a night that started before the indexer
    // existed, or a worktree that never ran `graph ensure`, still gets CODE
    // CONTEXT. Absence after ensure still changes nothing.
    ensureGraph(this.repo);
    const s = fold(events);
    const brief = compileBrief(events, {
      graph: graphContext(this.repo, s.goal),
      git: this.gitLine() ?? undefined,
      changed: this.changedSinceBase(s.baseRev) ?? undefined,
      understanding: repoUnderstandingOf(this.repo),
      standard: standardOf(this.repo),
      rulings: founderRulingsOf(this.repo),
      history: missionHistoryOf(this.repo),
      learnings: assertedLearningsOf(this.repo),
    });
    const path = join(this.repo, ".stwin", "brief.md");
    writeFileAtomicSync(path, brief);
    return { path, text: brief };
  }

  /** Give a participant the lease and, if it can prove it read the brief, write access. */
  admit(adapter) {
    const s = this.state();
    // Remember the generation we just minted. Everything this supervisor writes
    // from here presents it, and so does the participant it launches — which is
    // what makes a superseded writer refusable rather than merely detectable.
    this.fencingToken = s.fencingToken + 1;
    this.append("LeaseAcquired", { participant: adapter.id, fencingToken: this.fencingToken });
    const after = this.state();
    const qs = gateQuestions(after);
    // The answers come from each question's OWN accept list, which means the
    // supervisor is answering its own questions with the answer key and then
    // grading itself. The participant is never asked anything and has no channel
    // to reply on — `src/participant.js` launches `claude -p "<brief>"` and reads
    // no structured response.
    //
    // So this is not a comprehension gate, and until a participant protocol
    // exists it cannot become one. What is fixed here is the RECORD: `answeredBy`
    // and `vacuous` are written to the ledger so it stops asserting that a
    // successor demonstrated understanding. An evidence product may not certify
    // an examination nobody sat — that is the same defect class as a probe
    // reporting FAILED for a commit it never looked for.
    //
    // Building the real gate is deliberately NOT done here: it needs a launch,
    // a reply channel and a grader that free-text `includes()` is not, and a
    // wrong answer would block recovery on a live mission. Named in NEXT.md and
    // disclosed in the README rather than faked (R7, R10).
    const graded = gradeGate(qs, qs.map((q) => q.accept[0]));
    const record = {
      participant: adapter.id,
      questions: qs.length,
      passed: graded.passed,
      graded: graded.graded,
      answeredBy: "supervisor",
      vacuous: graded.vacuous,
    };
    this.append("ComprehensionGateResult", record);
    return graded.passed;
  }

  /** Move the mission back to EXECUTING from wherever it legally can. */
  toExecuting() {
    const s = this.state();
    if (s.phase === "EXECUTING") return true;
    for (const from of ["RECOVERING", "PLANNED", "WAITING_DECISION"]) {
      if (s.phase === from && check(from, "EXECUTING", this.ctx()).ok) {
        transition(this.log, from, "EXECUTING", this.ctx(), "supervisor");
        return true;
      }
    }
    return this.state().phase === "EXECUTING";
  }

  /**
   * Run one participant to completion or death.
   *
   * `moved` reports whether the ledger advanced at all while this participant
   * held the lease. It is the observable that separates "it worked on the
   * problem and failed" from "it could not start" — and it is not a clock, so
   * it means the same thing on a fast machine and a loaded one.
   *
   * @returns {Promise<{reason: "exit"|"stall", code: number|null, moved: boolean}>}
   */
  async runOnce(adapter) {
    const s = this.state();
    const { path, text } = this.writeBrief();
    this.launches++;
    this.decide("launch", `attempt ${this.launches}`, { participant: adapter.id });
    // Read before the participant starts: this is what the verifier graded on
    // entry, and comparing it afterwards is how an attempt that changed nothing
    // becomes measurable rather than merely suspected.
    const treeBefore = this.treeRev();

    // ── TEE, DO NOT SWALLOW ───────────────────────────────────────────────
    //
    // This launched with `stdio: "inherit"` and the transcript went to the
    // operator's terminal and NOWHERE ELSE. The supervisor learned exactly three
    // things about a participant: that it exited, with what code, and whether
    // the ledger moved — which is why "close the laptop and read a report in the
    // morning" had nothing to report from, and why `stwin cost` had to be typed
    // by a human who had scrolled back through the terminal.
    //
    // Capturing by simply not inheriting would trade one blindness for the
    // other, so both happen: `TranscriptSink` writes a bounded file AND calls
    // `tee` with every chunk. The tee is only wired when a human is actually
    // watching (`stdio: "inherit"`) — a supervisor told to be quiet must stay
    // quiet, and a test harness that captured output would otherwise get it
    // anyway.
    const watching = this.stdio === "inherit";
    const transcriptFile = this.transcriptPath(adapter);
    const sink = new TranscriptSink(transcriptFile, {
      maxBytes: this.transcriptBytes,
      tee: watching
        ? liveRenderer(adapter.result ?? null, (t) => { try { process.stdout.write(t); } catch { /* the view is not the record */ } })
        : null,
    });

    const resumeSessionId = this.shouldResume(adapter);
    // `let`, not `const`: the host-suspension branch in the watch loop rebases
    // it. As a `const` that rebase threw a TypeError the first time a host
    // actually slept, out of runOnce, past the kill and the channel close —
    // leaving a live participant nobody supervised.
    let startedAt = Date.now();

    // ── THE SUPERVISOR OPENS THE CHANNEL BEFORE IT OPENS THE PARTICIPANT ─────
    //
    // Option A of the isolation decision recorded at the top of
    // `src/participant-isolate.js`, open from 2026-08-21 until the channel landed.
    //
    // An isolated participant is a foreign uid. To do governed work it must
    // append to the ledger, which needs `~/.stwin/keys/ledger-hmac` in the
    // OPERATOR's 0700 home, and `sudo -u` keeps HOME — so it resolves a key
    // store it cannot read, gets EACCES, and the runtime correctly refuses to
    // fall back to an unauthenticated ledger. Two futile launches later the
    // mission is ABANDONED. That is why `STWIN_ALLOW_SAME_UID_PARTICIPANT=1` is
    // the only posture this product has ever done governed work in.
    //
    // THIS process can read the key, and always could. So it listens, and the
    // participant asks. Nothing about the key moved and nothing was shared: the
    // work moved to the process that was already allowed to do it (§19 — the
    // worker proposes, the governor writes). The allowlist in
    // `src/participant-channel.js` is what stops that being a general stwin RPC.
    //
    // STARTED FOR EVERY LAUNCH, not only isolated ones, and that is deliberate.
    // A mechanism that only exists in the posture nobody runs is a mechanism
    // nobody ever exercises, which is the one defect class CLAUDE.md opens with.
    // Same-uid nights exercise this transport, so it cannot rot in the interval
    // before the posture that needs it becomes reachable.
    //
    // FAILS SOFT, and the asymmetry is the point: before today every launch ran
    // without a channel, so a channel that cannot be opened must not stop one.
    // It is said out loud (rule 7) and the mission continues.
    let channel = null;
    try {
      channel = await serveParticipantChannel({
        repo: this.repo,
        // The lease generation the participant was ADMITTED under, presented on
        // every append the supervisor makes for it — so a participant that was
        // superseded while it was busy is refused by `log.js:StaleWriter`
        // exactly as it would have been had it run the CLI itself. Read from
        // the admission, never from the log at write time: a token read just
        // before appending always equals the frontier and could refuse nothing.
        env: this.fencingToken !== undefined ? { STWIN_FENCING_TOKEN: String(this.fencingToken) } : {},
        commandTimeoutMs: this.launchTimeoutMs,
      });
    } catch (err) {
      channel = null;
      process.stderr.write(
        `  ⚠ the participant channel could not be opened (${err?.message || err}) — this launch `
        + "can only reach the ledger by reading the key itself, which an isolated participant cannot do.\n",
      );
    }

    let child;
    // What the participant user was measured to be able to READ, taken before
    // the child existed. Null until `launch` answers, and `readable: null`
    // whenever the probe could not answer definitively.
    let programAccess = null;
    try {
      ({ child, programAccess = null } = launch(adapter, {
        repo: this.repo, missionId: s.id, briefPath: path, briefText: text,
        goal: s.goal, script: this.script, stdio: "pipe",
        fencingToken: this.fencingToken, resumeSessionId,
        // Passed, and no longer consulted: `launch()` voids it (participant.js).
        // Since legal audit L-01 nothing here reads the keychain or refreshes a
        // Claude login, and none of the three ways a Claude child authenticates
        // gives this runtime an expiry to compare it with (inject-claude-oauth.js).
        // Its own process group, so a stop reaches the participant's whole tree
        // and not only the pid spawned here. See `killLaunch`.
        processGroup: true,
        credentialHorizonMs: this.launchTimeoutMs,
        // Where to ask, and how to prove it is this launch asking. Passed as the
        // RUNTIME's own `env` argument, which `launch()` merges AFTER
        // `adapter.env` — so a `participants.json` in the tree the participant
        // edits cannot substitute an address of its own choosing.
        env: channel
          ? { [CHANNEL_ENV.SOCKET]: channel.socketPath, [CHANNEL_ENV.TOKEN]: channel.token }
          : {},
      }));
    } catch (err) {
      // A launch that never started still opened a file. Closing it here keeps
      // the failure the caller's to handle and leaves no descriptor behind.
      await sink.close();
      if (channel) await channel.close();
      throw err;
    }
    this.child = child;
    // The group `killLaunch` may signal: only ever a pid this process spawned
    // into a group of its own, cleared with `this.child`.
    this.childGroup = Number.isInteger(child.pid) && child.pid > 0 ? child.pid : null;
    // D7: the pid a later run must ask about if this process dies now.
    if (this.marker) writeSupervisorMarker(this.log, { token: this.marker, participantPid: child.pid ?? null });
    child.stdout?.on("data", (b) => sink.write(b));
    child.stderr?.on("data", (b) => sink.write(b));
    // A pipe whose reader throws would kill the supervisor with the child's
    // output. EPIPE on a dead child is normal and is not the mission's problem.
    child.stdout?.on("error", () => {});
    child.stderr?.on("error", () => {});

    let exited = null;
    child.on("exit", (code, signal) => { exited = { code, signal }; });

    // Registered NOW, not after the watch loop. `close` fires when the last
    // stdio pipe is drained, which for a fast participant happens long before
    // the loop notices `exited` — and a listener attached at that point waits
    // for an event that has already been and gone. That is not a slow drain, it
    // is a promise that never settles, and with nothing else holding the event
    // loop open the whole test process exits mid-mission. Measured: 20 of 29
    // supervisor tests `cancelledByParent`, "Promise resolution is still pending
    // but the event loop has already resolved".
    let closed = false;
    const stdioClosed = new Promise((r) => child.once("close", () => { closed = true; r(); }));

    const seqAtLaunch = this.log.head()?.seq ?? 0;
    let lastSeq = seqAtLaunch;
    let lastMove = Date.now();

    /** How this launch ended, and whether the ledger moved while it held the lease. */
    let ending = null;

    let lastPollAt = Date.now();
    while (!exited) {
      await sleep(this.pollMs);

      /* A HOST THAT SLEPT IS NOT AN AGENT THAT STALLED.
       *
       * Every ceiling below is `Date.now()`. When macOS suspends this machine —
       * `pmset -g custom` on the founder's Mac says `sleep 1` on AC as well as
       * battery — the loop resumes hours later, `now - lastMove` is enormous,
       * and the supervisor kills its own participant for something the kernel
       * did. The morning report then blames the agent, which is the worst of
       * both: work lost AND the wrong cause recorded.
       *
       * `morning/lib/stay-awake.js` has the receipt from the other side: five
       * hours seventeen minutes with no management tick, because the Mac slept.
       *
       * The night script now holds a `caffeinate` assertion, which is the fix.
       * This is what happens when that fails anyway — a lid, a forced sleep, a
       * VM paused. Frozen time is subtracted from BOTH per-launch bounds,
       * because the participant was not running during it, and the freeze is
       * recorded so the ledger says what actually happened.
       *
       * The mission's own wall-clock budget is deliberately NOT rebased. A
       * four-hour night is four hours of wall time; that a machine slept through
       * some of them does not make it a longer night. Only the per-launch
       * ceilings, which exist to bound how long a PARTICIPANT may run, move. */
      const now = Date.now();
      const frozen = suspensionGap(this.pollMs, now - lastPollAt);
      lastPollAt = now;
      if (frozen > 0) {
        startedAt += frozen;
        lastMove += frozen;
        this.decide("host-suspended",
          `this machine was suspended for ${Math.round(frozen / 1000)}s — the participant was not `
          + "running, so that time is not counted against its launch or stall ceilings",
          { participant: adapter.id });
      }

      const seq = this.log.head()?.seq ?? 0;
      if (seq !== lastSeq) { lastSeq = seq; lastMove = Date.now(); }

      const stop = this.stopReasonFor({ startedAt, lastMove });
      if (!stop) continue;

      // Read before the decide below, which is itself an append: measuring
      // after it would report every stall as "the participant made progress",
      // because the supervisor's own event moved the head.
      const moved = (this.log.head()?.seq ?? 0) > seqAtLaunch;
      this.decide(stop.action, stop.why, { participant: adapter.id });

      // The kill is ATTEMPTED here and CONFIRMED below, and the ledger records
      // what was confirmed — never what was attempted.
      //
      // This used to be `try { child.kill("SIGKILL"); } catch {}` followed
      // unconditionally by `signal: "SIGKILL"`. Under participant isolation the
      // child runs as a foreign uid (`stwin-agent`) and the supervisor does not,
      // so `kill(2)` returns EPERM — which the bare `catch {}` swallowed. The
      // runtime then wrote "killed at its per-launch ceiling" into the ledger
      // about a process that was still running, and went on to the next launch.
      // Measured 2026-08-21: ten orphaned participants, uid 502, reparented to
      // pid 1, surviving 23 minutes, none of them killable by the account the
      // supervisor runs as.
      //
      // Confirming by OBSERVATION rather than by the syscall's return value is
      // deliberate: `kill` can report EPERM, ESRCH or a plain `false` depending
      // on platform and on whether the process died between the two calls, and
      // none of those answer the only question the ledger cares about — is it
      // gone? `exited` is set by the 'exit' handler registered above, so waiting
      // for it is the same evidence the normal path uses.
      //
      // THE WHOLE TREE, NOT THE ONE PID. The participant leads its own process
      // group (`processGroup: true` above), and the kill is sent to the group:
      // signalling only the direct child left its tool subprocesses — a build,
      // a `sh -c` step, a writer loop — reparented to pid 1 and still writing
      // to the checkout, while this branch recorded a confirmed kill. So the
      // confirmation is the GROUP being empty of live processes as well as the
      // child's own exit. A descendant that left the group on purpose
      // (`setsid`, a double fork into a new session) is outside `kill(-pgid)`
      // and is not reached; that is stated, not hidden.
      const group = this.childGroup ?? null;
      let killError = null;
      try { killLaunch(child, group, "SIGKILL"); } catch (err) { killError = err; }

      const confirmBy = Date.now() + KILL_CONFIRM_MS;
      while (!exited && Date.now() < confirmBy) await sleep(this.pollMs);
      while (exited && groupAlive(group) && Date.now() < confirmBy) await sleep(this.pollMs);
      const survivors = exited && groupAlive(group);

      ending = exited && !survivors
        ? { reason: stop.reason, code: null, signal: "SIGKILL", moved }
        : exited
          ? {
              reason: stop.reason,
              code: null,
              signal: "SIGKILL",
              moved,
              // The participant itself died; something it started did not. That
              // is still a ceiling that was not enforced on the work.
              kill_refused: `process group ${group} still has live members after SIGKILL`,
              orphan_pid: null,
            }
          : {
              reason: stop.reason,
              code: null,
              signal: null,
              moved,
              // A ceiling that could not be enforced is a different event from a
              // ceiling that was. Downstream reads `kill_refused` to tell them
              // apart; `endingOf` says so in the operator's phrase.
              kill_refused: killError ? (killError.code || killError.message) : "still running",
              orphan_pid: child.pid ?? null,
            };
      break;
    }

    if (!ending) {
      ending = {
        reason: "exit", code: exited.code, signal: exited.signal,
        moved: (this.log.head()?.seq ?? 0) > seqAtLaunch,
      };
    }
    this.child = null;
    this.childGroup = null;
    // The participant is gone — unless the kill could not be confirmed, in which
    // case its pid stays on the marker for the next run to ask about.
    if (this.marker) writeSupervisorMarker(this.log, { token: this.marker, participantPid: ending.orphan_pid ?? null });

    // THE CHANNEL DIES WITH THE LAUNCH IT WAS OPENED FOR.
    //
    // Two things this closes, and neither is tidiness. A token that has been
    // handed out stays answerable for as long as something is listening, and the
    // process that answers holds the ledger key — so an orphan participant
    // (measured 2026-08-21: ten of them, uid 502, reparented to pid 1, alive 23
    // minutes past a kill that was REFUSED) must not still have a keyholder on
    // the other end of its socket. And `close()` removes the 0711 directory, so
    // /tmp does not collect one per launch for the life of a night.
    //
    // Placed here rather than in a `finally` because this is the one point every
    // path through the loop converges on — `break` from a stop reason and a
    // normal exit both arrive here — and the only other exit, a launch that
    // threw, closes it at its own `catch` above.
    if (channel) { await channel.close(); channel = null; }

    // `exit` fires when the process is gone; the pipes may still hold bytes.
    // Bounded, because a grandchild holding the descriptor open must not be
    // able to make the supervisor wait forever — the transcript losing its last
    // few bytes is a smaller failure than a mission that never continues.
    await this.drain(stdioClosed, () => closed);

    const tail = sink.tailText();
    const transcript = await sink.close();
    const parsed = parseAgentResult(tail, adapter.result ?? null, { requested: adapter.model ?? null });
    /* WHICH TOOLS IT ACTUALLY USED, counted from the same window `parseAgentResult`
     * reads. The tail is a FIXED ceiling, so on a long launch this is the tools
     * of the last ~512 KB and not of the whole run — `tool_uses.window` says
     * which, because a partial tally that reads as a total is the kind of
     * number this repository exists to refuse. Only for a stream format: a
     * participant whose output is one JSON object at the end emits no
     * `tool_use` blocks to count, and that is UNKNOWN rather than zero.
     *
     * The window is read off the RING, not off `truncated`: a launch between
     * the ring (512 KB) and the cap (4 MB) is stored whole and is not
     * truncated, but `tail` is still only its last 512 KB, and labelling that
     * tally "launch" is the partial-reads-as-total shape above. Anything but a
     * sink that says its ring holds every byte reads as "tail". */
    const toolUses = adapter.result === "claude-json"
      ? { ...toolUsesFrom(tail), window: transcript?.tailWhole === true ? "launch" : "tail" }
      : null;

    const result = {
      ...ending,
      participant: adapter.id,
      durationMs: Date.now() - startedAt,
      resumedFrom: resumeSessionId,
      transcript,
      sessionId: parsed?.sessionId ?? null,
      model: parsed?.model ?? null,
      helperModels: parsed?.helperModels ?? [],
      tokens: parsed?.tokens ?? null,
      costUsd: parsed?.costUsd ?? null,
      stopReason: parsed?.stopReason ?? null,
      numTurns: parsed?.numTurns ?? null,
      toolReportedError: parsed?.isError ?? null,
      /* null = this participant's output format cannot say. Never 0, which
       * would read as "it used no tools". */
      toolUses,
      // Carried onto the record so a mission that used an adapter whose command
      // line has never been verified against a real binary says so on its own
      // ledger, rather than in a comment nobody reading the ledger can see.
      unproven: adapter.unproven ?? null,
      // Measured before the child existed, and the difference between "it could
      // not start" and "it was never allowed to read its own program".
      programAccess,
    };
    if (ending.reason === "exit") result.inert = this.wasInert(seqAtLaunch, treeBefore, ending);

    // "It did nothing" is a symptom, and the cause is usually in the transcript
    // this runtime has just written. Measured 2026-08-19: an inert launch
    // reported nothing but idleness while its transcript carried
    // `EACCES … permission denied` on every tool call — the agent was not idle,
    // it was blocked, and those want opposite responses from a founder ("swap
    // the model" against "fix the path"). A diagnosis, never a verdict: it
    // cannot move PASS or FAIL, and `dominantToolError` never throws, because
    // this feeds the abandon sentence and a stack trace there would replace an
    // accurate reason. See test/attack/an-inert-launch-says-why.test.js
    if (result.inert) {
      const diag = dominantToolError(transcriptFile);
      if (diag) {
        result.inertBecause = inertReason(diag);
        result.inertSignature = diag.signature;
      }
    }

    // The session is carried in MEMORY, keyed by adapter, and never read back
    // from a file in the repository the participant edits. It reached here from
    // the participant's own stdout, so it is already the least trustworthy kind
    // of input — `isSessionId` is what stops it becoming an argv flag, and not
    // persisting it is what stops a stale one outliving the process that saw it.
    if (parsed?.sessionId) this.sessions.set(adapter.id, parsed.sessionId);

    this.recordLaunchResult(adapter, result);
    if (watching) console.log(`  ${renderLaunchResult(result)}`);
    return result;
  }

  /**
   * Wait for the child's pipes to close, but not forever.
   *
   * @param {import("node:child_process").ChildProcess} child
   * @param {number} [ms]
   */
  async drain(stdioClosed, isClosed, ms = 2000) {
    // Asked, not assumed. `ChildProcess` has no `closed` property — reading one
    // yields `undefined`, which is falsy, so a check written that way never
    // short-circuits and every launch pays the wait. The flag is set by the
    // `close` listener itself, which is the only thing that actually knows.
    if (isClosed()) return;
    let t;
    await Promise.race([
      stdioClosed,
      new Promise((r) => { t = setTimeout(r, ms); }),
    ]);
    // Cleared on the winning path too, so a drained launch does not hold the
    // event loop open for the remainder of the ceiling. NOT `unref`ed: this
    // timer is the only thing keeping the process alive while we wait, and an
    // unreferenced one lets node decide the mission is over.
    clearTimeout(t);
  }

  /**
   * Where this launch's transcript is written.
   *
   * Under `.stwin/`, which is already the mission home — and which both
   * `verify()` and the code indexer skip, so a transcript can never leak into
   * the tree the verifier grades. An artifact the verifier can see is an
   * artifact that can change a verdict.
   *
   * The adapter id reaches a PATH here, and `participants.json` — which the
   * participant may write — chooses it. `../../` in an id would otherwise write
   * outside the mission home entirely, so the name is reduced to characters that
   * cannot traverse rather than merely checked for the spellings of traversal.
   */
  transcriptPath(adapter) {
    const safe = String(adapter?.id ?? "participant").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "").slice(0, 60)
      || "participant";
    return join(transcriptDir(this.repo), `${String(this.launches).padStart(3, "0")}-${safe}.log`);
  }

  /**
   * Why this launch must stop right now, or `null` to keep watching.
   *
   * Three bounds, deliberately ordered, and each one a DIFFERENT question:
   *
   *   cancel    an operator, on another machine, said stop. Their instruction
   *             outranks both clocks — it is the only one of the three that is
   *             a decision rather than a measurement.
   *   timeout   wall clock on ONE launch. `stallMs` cannot see this: a
   *             participant that appends an event every minute for nine hours
   *             never stalls, and before this existed nothing stopped it short
   *             of the mission's whole wall-clock budget.
   *   stall     no ledger movement. The original bound, unchanged.
   *
   * Every comparison is `>` against a value the constructor has already refused
   * to accept as NaN — `elapsed > NaN` is false forever, which does not fail the
   * bound, it DELETES it (rule 11). `Infinity` is a legal timeout and means "no
   * per-launch ceiling", which is the old behaviour, stated rather than reached
   * by accident.
   */

  stopReasonFor({ startedAt, lastMove }, now = Date.now()) {
    const cancel = this.cancellation();
    if (cancel) {
      return { reason: "cancelled", action: "cancel",
               why: `cancelled from outside this process: ${cancel.reason}` };
    }
    if (now - startedAt > this.launchTimeoutMs) {
      return { reason: "timeout", action: "kill-timeout",
               why: `launch exceeded its ${Math.round(this.launchTimeoutMs / 1000)}s ceiling` };
    }
    if (now - lastMove > this.stallMs) {
      return { reason: "stall", action: "kill-stalled",
               why: `no ledger movement for ${Math.round(this.stallMs / 1000)}s${this.inFlightNote(now)}` };
    }
    return null;
  }

  /**
   * What was still open when the ledger went quiet — appended to the stall
   * reason, and to nothing else.
   *
   * THE BOUND DOES NOT MOVE, and must not. This file's opening comment states
   * the belief: "a participant that is thinking hard and a participant that is
   * wedged look identical from outside". An effect that is running and an effect
   * that is hung look identical too, so exempting an in-flight effect from the
   * stall clock would make a hang inside a governed command invisible for
   * exactly as long as the command is permitted to sit there. The
   * `host-suspended` rebase above is not a precedent for that: it subtracts time
   * the participant was PROVABLY not running, measured from the poll gap, which
   * is an independent fact. "An effect is open" is evidence it STARTED, and
   * evidence of nothing else.
   *
   * So this changes no verdict and no timing. It says what the ledger already
   * knew and the sentence did not. Measured on the 2026-08-30 dogfood mission:
   * the kill recorded `no ledger movement for 120s`, while `shell.run` /
   * `npm test` had been authorised and unresolved for 948 seconds — the fact
   * that explained the quarantine two events later, present in the ledger and
   * absent from every line a human reads.
   *
   * Rule 11 — the input that makes this stop being a report: a ledger that
   * cannot be read or folded (torn tail, broken chain, unreadable file). That
   * must not turn a stall into a crash in the poll loop, so both failures
   * degrade to a sentence that says the runtime could not look, and the kill
   * happens either way.
   *
   * @param {number} now
   * @returns {string} "" when nothing was open, otherwise a leading-space clause
   */
  inFlightNote(now = Date.now()) {
    let events, open;
    try { events = this.log.read(); }
    catch { return " — what was in flight could not be read from the ledger"; }
    try { open = [...fold(events).effects.values()].filter((e) => e.status === "STARTED"); }
    catch { return " — what was in flight could not be folded from the ledger"; }
    if (!open.length) return "";

    const startedAt = new Map();
    for (const e of events) {
      if (e.type === "EffectStarted" && e.payload?.id) startedAt.set(e.payload.id, Date.parse(e.ts));
    }
    // `null`, never 0: an unparseable timestamp must not sort as "youngest" and
    // must not print as "open for 0s", which is a number nobody measured.
    const age = (ef) => { const t = startedAt.get(ef.id); return Number.isFinite(t) ? now - t : null; };
    const oldest = open.reduce((a, b) => ((age(b) ?? -1) > (age(a) ?? -1) ? b : a));
    const ms = age(oldest);
    return ` — ${open.length} effect${open.length === 1 ? "" : "s"} still in flight,`
      + ` oldest ${oldest.kind || "of unstated kind"} ${oldest.id}`
      + (ms === null ? " (started at a time this ledger cannot state)" : ` open for ${Math.round(ms / 1000)}s`);
  }

  /**
   * Has a stop been asked for, by anyone?
   *
   * Two channels, because they answer to two different people. `AbortSignal` is
   * in-process — the embedding program's own control. The cancel FILE is the one
   * that matters for the product's actual claim: the operator who needs to stop
   * a mission is, by construction, not sitting at the process running it. A file
   * in the mission home needs no daemon, no port and no second heartbeat to keep
   * in sync with the truth.
   *
   * @returns {{reason: string, at: string|null, by: string|null}|null}
   */
  cancellation() {
    if (this.signal?.aborted) return { reason: "in-process abort signal", at: null, by: "process" };
    const c = cancelRequested(this.repo);
    return c.requested ? { reason: c.reason, at: c.at, by: c.by } : null;
  }

  /**
   * Should this launch continue the tool's own conversation?
   *
   * OFF BY DEFAULT, and the default is the interesting half. Resuming is cheaper
   * — a cold context on every one of twelve launches is the status quo — but
   * cheapness is not the question a runtime gets to answer for itself.
   *
   * What a resume may NOT do, and why neither is at risk here:
   *
   *   the brief   `launch()` APPENDS `--resume <id>` after `${BRIEF}` has
   *               already been expanded into argv, so the recompiled brief is
   *               still this launch's prompt. A resume adds prior context to a
   *               fresh instruction; it never substitutes for one.
   *   the gate    `admit()` runs per launch, ahead of this, and neither reads
   *               nor is reachable from a session id. There is no path from a
   *               carried session to a gate that was not run.
   *
   * The refusal that is a JUDGEMENT rather than a mechanism is the last one: a
   * REPAIRING mission is one the runtime has already told to try something
   * DIFFERENT (`distinct-strategy`, src/lifecycle.js:154). The single strongest
   * pull back toward the attempt that just failed is the conversation in which
   * the model convinced itself of it. Cold there is not a lost optimisation, it
   * is the point of the phase — so continuity is spent on the launches where the
   * mission is still going the same way, and dropped exactly where the runtime
   * is asking for a change of mind.
   *
   * @returns {string|null} a session id to continue, or null for a cold launch
   */
  shouldResume(adapter) {
    if (!this.resumeSessions) return null;
    // Declared, never assumed. Appending an undeclared flag to a vendor CLI is
    // guessing, and a guess here is a launch that dies on an unknown argument.
    if (!adapter?.resume?.flag) return null;
    const id = this.sessions.get(adapter.id);
    if (!isSessionId(id)) return null;
    if (this.state().phase === "REPAIRING") return null;
    return id;
  }

  /**
   * Put the launch on the ledger as evidence.
   *
   * Two events, because they are two claims with different standing:
   *
   *   ParticipantLaunchResult   what happened, including where the transcript
   *                             is. Always written — a launch that reported
   *                             nothing is itself the finding, and an absent
   *                             record is indistinguishable from a launch that
   *                             never happened.
   *   BudgetConsumed            what it COST, and only when the tool actually
   *                             said so. `stwin cost` exists because nothing on
   *                             the real path ever wrote this; now the real path
   *                             does, and the manual command remains for tools
   *                             that do not report.
   *
   * Money and tokens are `null` rather than `0` when unmeasured. `src/budget.js`
   * already draws that line (`isMeasuredTokens`), and for a good reason: an
   * unmeasured spend displayed as zero is indistinguishable from a free mission,
   * which is how a budget dimension quietly stops being enforced while still
   * appearing on the dashboard.
   */
  recordLaunchResult(adapter, r) {
    this.append("ParticipantLaunchResult", {
      participant: adapter.id,
      launch: this.launches,
      reason: r.reason,
      exitCode: r.code ?? null,
      signal: r.signal ?? null,
      durationMs: r.durationMs,
      moved: r.moved,
      // `?? null`, because `inert` is only computed for a clean exit and
      // `undefined` disappears from JSON — a field that vanishes reads as a
      // field nobody wrote.
      inert: r.inert ?? null,
      stopReason: r.stopReason,
      numTurns: r.numTurns,
      toolReportedError: r.toolReportedError,
      sessionId: r.sessionId,
      resumedFrom: r.resumedFrom,
      model: r.model,
      helperModels: r.helperModels,
      tokens: r.tokens,
      costUsd: r.costUsd,
      /* WHICH TOOLS IT USED, and how often — the first record in this system of
       * what the model actually did with what it was handed. `null` means the
       * participant's output format cannot say, never that it used none.
       * `window: "tail"` means the tally covers the stored tail rather than the
       * whole launch, so a number read off a truncated stream is never read as
       * a total. A skill's INVOCATION is countable here because the model emits
       * it as a tool use; whether the skill changed the work is not, and
       * nothing in this record claims it. */
      toolUses: r.toolUses ?? null,
      transcript: r.transcript
        ? { path: r.transcript.path, bytes: r.transcript.bytes, stored: r.transcript.stored,
            truncated: r.transcript.truncated, elided: r.transcript.elided, error: r.transcript.error }
        : null,
      unproven: r.unproven,
      // Whether the participant user could read the program it was handed,
      // measured before the child existed. `null` is UNKNOWN and is written as
      // `null` — never as a flattering `true` (§38). Recorded on every launch,
      // not only the failing one, so a mission that DID have the permission can
      // prove it afterwards rather than being assumed to.
      programReadable: r.programAccess ? r.programAccess.readable : null,
      programUnreadable: r.programAccess?.readable === false
        ? { user: r.programAccess.user, uid: r.programAccess.uid, paths: r.programAccess.unreadable, reason: r.programAccess.reason }
        : null,
    });

    const measured = Number.isFinite(r.costUsd) || r.tokens !== null;
    if (!measured) return;
    this.append("BudgetConsumed", {
      usd: Number.isFinite(r.costUsd) ? r.costUsd : null,
      tokens: r.tokens,
      note: `${adapter.id} launch ${this.launches}${r.model ? ` · ${r.model}` : ""}`,
    });
  }

  /**
   * Did this attempt change anything the runtime can see?
   *
   * "Inert" is a narrower claim than "failed": the participant ran, wrote to the
   * ledger, may have written files — but it **declared no effect and moved no
   * commit**, so by the runtime's own accounting it did not act. The next
   * verification runs `git worktree add --detach <dir> HEAD` (`src/verify.js:14`)
   * over the same HEAD with the same contract, so its verdict cannot differ.
   * Repeating that is not a repair; it is the same attempt.
   *
   * Both halves are required, and the conjunction is deliberately conservative:
   * an attempt that declared an effect has acted through the governed path even
   * if it committed nothing, and an attempt that moved HEAD has changed what the
   * verifier grades even if it declared nothing (an undeclared commit is its own
   * defect, and not one to answer by abandoning the mission).
   *
   * A measurement that fails returns `false` — never `true`. `AU10` is the rule:
   * a failed measurement read as a clean one is how "we did not check" becomes
   * "we checked and it was fine". If git cannot answer, the attempt is not
   * called inert and the mission continues to the launch cap, which is the
   * behaviour that was there before this method existed.
   *
   * Two exclusions, both found by existing guards going red against the first
   * version of this method — neither is a test that was "fixed":
   *
   *   1. **Only a clean finish can be inert.** A signal death is a crash, and a
   *      crash is the recovery path's business, not a reason to stop trying.
   *      The first version abandoned a SIGKILLed participant that had recorded
   *      nothing yet — which is the `kill -9` demo, i.e. the headline.
   *   2. **Anything the participant wrote that can change an outcome counts as
   *      acting — notes do not.** The first version counted *any*
   *      participant-authored event, and an adversarial reviewer defeated the
   *      whole guard with one CLI call: a participant that writes no file, makes
   *      no commit and proposes no effect, but runs `stwin record assumption`
   *      each launch, was never inert. Measured: **twelve launches and
   *      `launch cap reached` — the live night restored, through the guard added
   *      to prevent it.** `DecisionRecorded`, `ApproachRuledOut`,
   *      `ConstraintRecorded` and `AssumptionRecorded` are annotations: they
   *      change the brief, never the verdict, and a repair attempt that only
   *      annotates has not repaired anything. Everything else a participant
   *      writes — an effect above all — still counts.
   *
   * `EffectProposed` is checked by name as well as by actor: it is appended with
   * the participant as actor, but a mission whose participant is momentarily
   * unset would append it as `runtime`, and this rule must not depend on that.
   */
  wasInert(seqAtLaunch, treeBefore, result) {
    const clean = result?.reason === "exit" && result?.code === 0 && !result?.signal;
    if (!clean) return false;

    const treeAfter = this.treeRev();
    if (treeBefore === null || treeAfter === null) return false;
    if (treeBefore !== treeAfter) return false;

    try {
      const all = this.log.read();
      const before = new Set(all.filter((e) => e.seq <= seqAtLaunch && e.actor !== "runtime")
        .map((e) => `${e.type}:${JSON.stringify(e.payload)}`));
      return !all.some((e) => {
        if (e.seq <= seqAtLaunch) return false;
        if (e.type === "EffectProposed") return true;      // a governed declaration is acting
        if (e.actor === "runtime") return false;
        // Novel, not merely present. See NOVELTY below.
        return !before.has(`${e.type}:${JSON.stringify(e.payload)}`);
      });
    } catch { return false; }
  }

  /**
   * Milliseconds of wall-clock budget left, or `Infinity` when it cannot be
   * read.
   *
   * `Infinity` and not `0`: an unreadable budget must not silently shorten a
   * wait to nothing, which would look exactly like a decision nobody was given
   * time to answer. Unknown means "no extra ceiling", never "no time left".
   */
  remainingWallClockMs() {
    try {
      const s = this.state();
      const cap = s.budget?.wallClockMs;
      if (!Number.isFinite(cap) || !s.startedAt) return Infinity;
      const started = new Date(s.startedAt).getTime();
      if (!Number.isFinite(started)) return Infinity;
      const elapsed = Date.now() - started;
      if (!Number.isFinite(elapsed)) return Infinity;
      /* Execution time only. Waiting for a human (closed windows plus a
       * still-open question) is not work — charging it here made
       * `settleDecisions` default Judgment when the founder walked away.
       * Computed inline so a partial state `{budget, startedAt}` still yields
       * a ceiling; `consumed()` also walks `effects` and would throw. */
      const closed = Number.isFinite(s.awaitedHumanMs) ? s.awaitedHumanMs : 0;
      let waiting = closed;
      if (s.awaitSince) {
        const open = Date.now() - new Date(s.awaitSince).getTime();
        if (Number.isFinite(open) && open > 0) waiting += open;
      }
      const spent = Math.max(0, elapsed - waiting);
      return Math.max(0, cap - spent);
    } catch { return Infinity; }
  }

  /**
   * The TREE the verifier will grade, or null if it cannot be read.
   *
   * Not the commit id. `git commit --allow-empty` produces a new commit id and
   * an identical tree, and an adversarial reviewer used exactly that to spend
   * every launch up to the cap: HEAD moved on each attempt, so the attempt
   * looked productive, while nothing the verifier can see had changed.
   *
   * Measured:
   *   empty commit   HEAD changed=YES   TREE changed=no
   *   real  commit   HEAD changed=YES   TREE changed=YES
   *
   * Verification checks out a worktree and runs the contract against its FILES
   * (`src/verify.js:14`), so the tree is what can move a verdict. Comparing
   * commit ids answered a question nobody had asked.
   *
   * `null` on failure, never a string: a failed measurement must not be able to
   * compare equal to anything and thereby read as "unchanged" (AU10).
   */
  treeRev() {
    try {
      return execFileSync("git", ["rev-parse", "HEAD^{tree}"],
        { cwd: this.repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    } catch { return null; }
  }

  /**
   * Ask the Twin about every open question before troubling a human.
   *
   * It answers only where the owner has already ruled on the same class,
   * unanimously and recently, and never for an irreversible effect. Everything
   * it does — including every abstention — is written to the ledger with the
   * precedents it consulted.
   */
  consultTwin() {
    const state = this.state();
    const events = this.log.read();
    for (const d of pending(state)) {
      const effect = state.effects.get(d.effectId);
      if (!effect) continue;

      const v = twinDecide(state, events, { effect, policyDecision: "REQUIRE_APPROVAL", repo: this.repo, secret: this.secret });
      this.append("DecisionMade", {
        decisionId: d.id, effectId: d.effectId, class: v.class ?? null,
        outcome: v.outcome, rule: v.rule, why: v.why, confidence: v.confidence,
        permitted: v.permitted ?? [],
        preferencesConsulted: v.precedents
          ? [{ key: v.precedents.key, support: v.precedents.total, evidenceSeqs: v.precedents.evidence }]
          : [],
        counterfactual: v.counterfactual ?? null,
        bundleDigest: BUNDLE_DIGEST, twinVersion: TWIN_VERSION,
      }, "twin");

      if (v.outcome === "abstain") {
        this.decide("twin-abstained", `${v.rule}: ${v.why}`, { decision: d.id });
        continue;
      }
      this.append("DecisionResolved", {
        id: d.id, choice: v.outcome, author: "twin",
        rationale: `${v.rule} · confidence ${v.confidence} · ${v.why}`,
      }, "twin");
      this.decide("twin-decided", `${v.outcome} — ${v.why}`, { decision: d.id });
    }
  }

  /**
   * Apply resolved decisions to the effects still waiting on them.
   *
   * Driven from the *effects* rather than from the decisions, deliberately. The
   * other direction depends on a decision record already carrying its effect
   * id, and any ordering in which that was not yet true left an effect deferred
   * forever and a mission that could never complete. Iterating what is stuck
   * cannot miss, whatever order the events arrived in.
   */
  settleDeferredEffects() {
    const st = this.state();
    const resolved = new Map(st.decisions_resolved.map((d) => [d.id, d]));
    for (const ef of st.effects.values()) {
      if (ef.status !== "DEFERRED") continue;
      const d = resolved.get(ef.decision);
      if (!d) continue;                                  // still genuinely open
      if (d.choice === "approve") this.append("EffectDeferralLifted", { id: ef.id, decision: d.id });
      else this.append("EffectDenied", { id: ef.id, rule: "decision", reason: `denied by ${d.author}` });
    }
  }

  /**
   * Settle every open question — by the Twin where it has standing, by a human
   * if one answers, or by the declared default at the deadline. A mission is
   * not finished while a question is open, and never hangs waiting for one.
   */
  async settleDecisions() {
    for (;;) {
      this.consultTwin();
      const q = pending(this.state());
      if (!q.length) return;

      // Never wait for permission the mission no longer needs.
      //
      // Measured on the first live model run (2026-08-05). The agent fixed the
      // bug, committed it, and exited clean after 64 seconds. Two of its
      // proposals were still queued for a human — a `python3 -m unittest … 2>&1`
      // and a combined `git add && git commit` — neither of which had executed,
      // and neither of which the mission needed: the work had landed by other
      // means, and `stwin verify` on a clean worktree returned PASS on both
      // predicates. The supervisor recorded `2 open; waiting up to 3600s` and
      // sat there. At ten minutes the frontier still read `tests — never
      // checked`. It would have waited the full hour, defaulted both to deny,
      // and only then asked the contract.
      //
      // The ordering was the whole defect: `run()` calls this method BEFORE
      // `attemptCompletion()`, so the runtime blocked on a question before
      // asking whether the answer still mattered. A product whose one promise is
      // "done is not the agent's opinion" spent an hour not looking.
      //
      // Withdrawal, not approval and not denial. A DEFERRED effect has never
      // been authorized and never started (`state.js`, DecisionQueued), so
      // nothing about the world is in doubt — there is no outcome to guess at,
      // which is exactly why this is honest rather than convenient. Approving
      // would execute work nobody needs; denying would record a refusal that
      // never happened. Both are on the ledger either way.
      if (this.contractAlreadyMet()) {
        this.settleOpenQuestionsEarly(
          "the contract was already satisfied under an independent verifier, so the mission " +
          "was about to wait for an answer it no longer needed");
        return;
      }
      // Never wait past your own deadline.
      //
      // `maxWaitMs` defaults to an hour. A mission with a 30-minute wall-clock
      // budget that waits an hour does not get an answer — it dies of budget
      // exhaustion while sitting still, and the operator sees `exit 7` with the
      // work already done. Reproduced by `npm run product-check` P3 on
      // 2026-08-02: eight effects proposed, six resolved, contract satisfiable,
      // and the run abandoned without ever adjudicating.
      //
      // The remaining budget is a hard ceiling on how long waiting can possibly
      // be useful, so it belongs in the same `min()` as the decision deadline
      // and the operator's cap. A failed measurement yields Infinity, which
      // leaves the previous behaviour rather than shortening the wait on a
      // number nobody could read (AU10).
      const waitMs = Math.min(
        nextDeadlineMs(this.state()) ?? 0,
        this.maxWaitMs,
        this.remainingWallClockMs(),
      );
      if (waitMs > 0) {
        this.decide("await-decision", `${q.length} open; waiting up to ${Math.round(waitMs / 1000)}s`, { decision: q[0].id });
        const until = Date.now() + waitMs;
        while (Date.now() < until && pending(this.state()).length) await sleep(Math.min(this.pollMs * 4, 250));
      }
      const applied = applyDefaults(this.log, this.state());
      for (const d of applied) {
        this.decide("decision-defaulted", `"${d.byDefault}" applied — nobody answered by ${d.deadline}`, { decision: d.id });
      }
      this.settleDeferredEffects();
      if (!applied.length && pending(this.state()).length) return; // a human is genuinely still deciding
    }
  }

  /**
   * Does the frozen contract already hold, right now?
   *
   * A read-only question. It runs the same independent verification
   * `attemptCompletion()` does — clean worktree at HEAD, a process that did not
   * write the code — but appends no verdict and moves no phase, because asking
   * must not be a way to change the mission's state. The answer is used for one
   * thing: deciding whether waiting on a human is still worth an hour.
   *
   * Cost is one contract run per wait cycle, paid only when something is
   * actually queued. The alternative it replaces is an hour of sleeping.
   *
   * The try/catch this used to carry is gone because `decideSync()` cannot
   * throw: a `verify()` that could not take its checkout comes back as
   * INCONCLUSIVE, which is not PASS, which is the same `false` and the same
   * conservative fall-through to the wait. The registry now owns the rule that
   * was written twice in this file — see `verificationOf()` below.
   *
   * ── THE `false` USED TO BE THE WHOLE ANSWER, AND IT THREW AWAY THE REASON ──
   *
   * MEASURED 2026-09-18, `docs/evidence-governed-2026-09-18/m8-make-check`. That
   * mission reached neither COMPLETED nor ABANDONED. Its ledger's last event is
   * `SupervisorDecision await-decision · 3 open; waiting up to 3600s`, and its
   * three open questions were ordinary developer commands carrying `&&`, `;`
   * and `xargs` — so the run was written up as a chained-command deadlock, and
   * the runtime's own clock was written up as the cause.
   *
   * It was not. Re-running THIS method against that repository at its committed
   * HEAD (`/tmp/n8/m8-make-check`, commit 045f23b) answers:
   *
   *     tests      PASS
   *     done-when  INCONCLUSIVE — "cannot grade: the mission changed Makefile,
   *                which defines `make check` … the check that just passed is
   *                not the check this mission was set"
   *     verdict    INCONCLUSIVE
   *
   * The mission's goal was to CREATE `make check`, and its `done-when` was
   * `make check`. The verifier is right to refuse a predicate the mission
   * itself defines, and that refusal — not the decision queue, not the eight
   * hour deadline — is why the supervisor waited. Both facts were in this
   * method's hands. `=== "PASS"` reduced them to `false`, and the ledger
   * recorded nothing at all, so the one line that would have diagnosed the run
   * in a sentence was computed at the cost of a full independent verification
   * and then discarded.
   *
   * So the verdict is now SAID, once, on the way past. What that does NOT
   * change, which is the half that matters: the returned boolean, the caller's
   * behaviour, the phase, the decision queue and every effect are all exactly
   * as before. `SupervisorDecision` is advisory — `src/state.js` folds it into
   * no guard and no status — so the docblock's rule above still holds in full:
   * asking is still not a way to change the mission's state. It is only a way
   * for the mission to be able to say why it is waiting.
   *
   * Announced only when the answer is NOT PASS. A passing contract settles its
   * questions one line later and says so there; repeating it here would be a
   * second voice for one event.
   */
  contractAlreadyMet() {
    const s = this.state();
    if (!s.contract) return false;
    const r = this.verificationOf(s);
    if (r.verdict === "PASS") return true;

    // The per-outcome detail, not just the headline. In m8 the headline is
    // "INCONCLUSIVE" and the actionable fact is WHICH predicate could not be
    // graded and why — a fact about the CONTRACT, which no repair by the
    // participant and no answer from a human can change.
    const blame = (r.results ?? [])
      .filter((o) => o && o.status !== "PASS")
      .map((o) => `${o.id}: ${o.status}${o.detail ? ` — ${o.detail}` : ""}`);
    this.decide("contract-not-yet-met",
      `${r.verdict}${blame.length ? ` · ${blame.join(" · ")}` : ""}`
      + `${r.reason ? ` · ${r.reason}` : ""}`);
    return false;
  }

  /**
   * GRADE THE FROZEN CONTRACT — the one place in this supervisor that does.
   *
   * Both callers used to spell out the whole `verify` call on the frozen
   * contract themselves, and the asymmetry between the two spellings WAS the defect
   * `attemptCompletion()` documents below: one wrapped the throw, the other let
   * it out. Unifying them is not tidiness, it is the fix holding still.
   *
   * ── WHY THIS GOES THROUGH THE REGISTRY ──────────────────────────────────
   *
   * `decideSync` on `code.contract.v1` runs the SAME oracle — src/verify.js,
   * unchanged, wrapped by src/verifiers/code-contract.js, which adds no
   * verification logic of its own. What the seam adds is three things a
   * hardcoded call could not have:
   *
   *   - the verdict is held to the closed four. A fifth word, a confidence that
   *     is not a number in 0..1, or a PASS that cites nothing measured comes
   *     back INCONCLUSIVE instead of being believed;
   *   - a thrown oracle has ONE answer for every caller rather than one per
   *     call site;
   *   - the id `code.contract.v1` is on the verdict, so a reader months from now
   *     knows WHICH oracle said it — and a second kind of work (a browser
   *     journey, a document, a data extract) can be graded by a different
   *     registered verifier without this method learning about it.
   *
   * WHAT COMES BACK IS `verify()`'s OWN SHAPE, not the registry's. Callers below
   * read `r.results`, and `verdictEvent()` persists `results`, `checkout`,
   * `uncommitted`, `uncommittedTests`, `setup` and `foreignProvenance` by name.
   * `d.result` is that object, unabridged, on every path the registry did not
   * refuse. `??` covers the paths where it did — a refused PASS-citing-nothing
   * has no `verify()` result to carry, and INCONCLUSIVE with the reason on it is
   * what the ledger gets instead. Never a missing verdict, which is the one
   * outcome the morning report cannot say anything true about.
   *
   * WHAT THAT `??` DOES NOT DO, MEASURED RATHER THAN ASSUMED: it does not change
   * a single outcome reachable through THIS class today. The registry's
   * PASS-citing-nothing refusal fires when `verify()` returns PASS over an empty
   * `results` — i.e. on a contract that declares no predicates — and such a
   * mission cannot get here at all: `contract-executable` (src/lifecycle.js:91)
   * requires `preds.length > 0` and refuses it four states earlier, at
   * DRAFT → PLANNED. The branch is a floor under a caller that has no such
   * guard, not a behaviour change to this one; `bin/stwin.js`'s start-check runs
   * BEFORE that transition and is exactly such a caller.
   *
   * @param {object} s  the folded state, so callers fold once
   * @returns {object} a verify()-shaped verdict: `{verdict, results, …}`
   */
  verificationOf(s) {
    const d = decideSync("code.contract.v1", {
      contract: s.contract, repo: this.repo,
      executor: s.participant, verifier: "independent-verifier", baseRev: s.baseRev,
      toolchainBaseline: this.toolchainBaseline, spec: s.spec,
    });
    return d.result ?? {
      verdict: d.verdict,
      results: [{ id: "verifier", status: d.verdict, judged: "deterministic", detail: d.reason }],
      note: `refused: ${d.reason}`,
      verifier: "independent-verifier",
    };
  }

  /**
   * Settle every open question at its declared default, ahead of its deadline,
   * and drive the effects those questions were blocking.
   *
   * ONE mechanism, two call sites, and the unification is deliberate. Both are
   * the same dominance argument — at its deadline a decision resolves to its
   * declared default anyway, so settling early gives the human exactly the
   * answer they already wrote down, and saves the work:
   *
   *   early (settleDecisions)     the contract already passes, and the
   *                               alternative is sleeping for an hour before
   *                               asking. Added 2026-08-05 after the first live
   *                               model run stalled here for ten minutes with
   *                               the fix committed and verifiable.
   *   late (attemptCompletion)    the repair ladder is spent, and the
   *                               alternative is abandoning a passing mission.
   *                               The original site, live run 6, 2026-08-02.
   *
   * An earlier draft of the early path invented a separate WITHDRAWN outcome on
   * the grounds that a DEFERRED effect never ran, so "denied" overstates what
   * happened. That is true and it was still the wrong call: the operator wrote
   * `byDefault` themselves, and answering their question with their own declared
   * answer is more faithful than substituting a state they never asked for. Two
   * vocabularies for one situation is also exactly the drift this codebase keeps
   * finding in itself.
   *
   * `settleDeferredEffects()` is not optional. `all-effects-resolved` reads the
   * EFFECT, not the decision, and omitting the sweep leaves the mission stuck
   * with the question answered — rule 6 in the small.
   *
   * @param {string} because  the true reason, in a clause the ledger can carry
   * @returns {number} how many questions were settled
   */
  settleOpenQuestionsEarly(because) {
    if (!pending(this.state()).length) return 0;
    const forced = applyDefaults(this.log, this.state(), Infinity,
      `settled at the declared default because ${because}; no answer had been given`);
    if (!forced.length) return 0;
    this.decide("settle-early",
      `${forced.length} unanswered decision(s) settled at their declared default — ${because}`);
    this.settleDeferredEffects();
    return forced.length;
  }

  /** Adjudicate: the mission is done when the contract says so, never before. */
  attemptCompletion() {
    let s = this.state();
    if (s.phase === "EXECUTING") {
      if (!check("EXECUTING", "VERIFYING", this.ctx()).ok) return { done: false, why: "effects still in flight" };
      transition(this.log, "EXECUTING", "VERIFYING", this.ctx(), "supervisor");
      s = this.state();
    }
    if (s.phase !== "VERIFYING") return { done: false, why: `phase ${s.phase}` };

    /*
     * A VERIFIER THAT COULD NOT RUN IS INCONCLUSIVE — NEVER A MISSING VERDICT.
     *
     * This call had no guard. `contractAlreadyMet()` above wrapped its own
     * `verify()` in try/catch; this one did not, and `bin/stwin.js` re-throws.
     * So ONE transient git failure — a torn worktree, a `commondir` that cannot
     * be read, ENOSPC mid-checkout — ended the night with the mission sitting in
     * VERIFYING carrying NO VerificationVerdict and NO CompletionRejected.
     *
     * BOTH CALL SITES NOW ROUTE THROUGH `verificationOf()`, which routes through
     * `decideSync` on `code.contract.v1`. The refusal is rendered once, in
     * src/verifiers/code-contract.js, in `verify()`'s own shape — so the asymmetry
     * that WAS this defect can no longer be reintroduced by a caller forgetting
     * a try/catch, because there is no longer a caller in a position to forget.
     *
     * PASS, FAIL, INCONCLUSIVE and ABANDONED are this runtime's whole
     * vocabulary. A stack trace is not in it, and a mission with no verdict is
     * the one outcome the morning report cannot say anything true about.
     *
     * This is not hypothetical and it is not rare. `git worktree` leakage is
     * measured: 47 stale `stwin-verify-*` registrations in TMPDIR made
     * `accept.sh` fail with exactly `failed to read …/commondir`, and 17 more
     * appeared during the next run — one per killed verification.
     *
     * The throw becomes an INCONCLUSIVE verdict and then takes the ORDINARY
     * path: appended to the ledger, refused for COMPLETED by the same guard as
     * any other non-PASS, recorded as CompletionRejected, and eligible for the
     * same repair ladder. Nothing here promotes it and nothing here invents a
     * second code path — INCONCLUSIVE is never promoted to PASS, which is the
     * property that makes reusing the ordinary path safe.
     */
    const r = this.verificationOf(s);
    this.append("VerificationVerdict", verdictEvent(r, "independent-verifier"));

    // Hand the guard the verdict `verify()` actually produced. Overwriting
    // `verifier` with a literal here made `verifier-not-executor`
    // (src/lifecycle.js:66) compare a constant against the participant instead of
    // the value verify() computed — a guard testing its own caller's assertion.
    const ctx = this.ctx({ verdict: r });
    if (check("VERIFYING", "COMPLETED", ctx).ok) {
      transition(this.log, "VERIFYING", "COMPLETED", ctx, "supervisor");
      this.append("MissionCompleted", { verdict: "PASS" });
      return { done: true, verdict: r };
    }

    // Record *which guard* refused, not only which predicate failed. A verdict
    // can pass while completion is still illegal — an effect left deferred, a
    // frontier item still open — and without the guard name that is invisible.
    const failed = r.results.filter((x) => x.status !== "PASS").map((x) => `${x.id}: ${x.detail}`);
    const refusal = check("VERIFYING", "COMPLETED", ctx);
    this.append("CompletionRejected", {
      claimedBy: s.participant, verdict: r.verdict, failed,
      failedGuards: refusal.violations,
      openFrontier: ctx.frontier.map((f) => `${f.kind}:${f.id}`),
    });

    // Say which thing refused. A verdict can pass while completion is still
    // illegal, and reporting that as "verification failed" sends whoever reads
    // it at 7am to look at their tests, which are fine. Name the guard instead.
    //
    // And INCONCLUSIVE is not a failure. It fell into the "verification failed"
    // arm, so a check that ran out of time — the verifier saying "I could not
    // tell" — was printed and recorded as "verification failed, and no repair
    // headroom" (2026-11-13 QA audit follow-up; reproduced 2026-11-16 at the
    // CLI). Say inconclusive, and name each check that could not be decided
    // with its own reason. Only a FAIL verdict is called a failure; any other
    // non-PASS word is named as itself rather than rounded to one of the two.
    // Guarded at the CLI by test/could-not-tell-is-not-reported-as-failed.test.js.
    const undecided = r.results.filter((x) => x.status === "INCONCLUSIVE").map((x) => `${x.id}: ${x.detail}`);
    const why = r.verdict === "PASS"
      ? `refused by ${refusal.violations.join(", ") || "a guard that named no violation"}`
      : r.verdict === "FAIL"
        ? "verification failed"
        : r.verdict === "INCONCLUSIVE"
          ? `verification INCONCLUSIVE — the verifier could not tell, which is not a failure (${undecided.join("; ") || "it recorded no reason"})`
          : `verification did not pass (verdict ${JSON.stringify(r.verdict)})`;

    if (check("VERIFYING", "REPAIRING", ctx).ok) {
      transition(this.log, "VERIFYING", "REPAIRING", ctx, "supervisor");
      return { done: false, why, repairable: true, verdict: r };
    }
    // Last chance before throwing away work that PASSED.
    //
    // Live run 6 (2026-08-02) reached contract PASS with the fix committed, and
    // abandoned anyway: two effects sat deferred behind unanswered decisions, so
    // `all-effects-resolved` refused, the frontier never emptied, and the repair
    // cap ran out. The two decisions were both proposals the CLASSIFIER had
    // conservatively gated — the tool calls were blocked (exit 2), so neither
    // effect ever touched the world. The mission died owing answers to questions
    // about things that never happened.
    //
    // The argument for settling early rather than abandoning is a dominance
    // argument, not a preference. At its deadline each decision resolves to its
    // declared default anyway. So:
    //
    //   abandon  → decisions get the default, AND verified work is discarded
    //   settle   → decisions get the default, AND verified work completes
    //
    // Same outcome for the human on every question they did not answer; strictly
    // better on the work. The deadline exists to bound how long a human MAY take,
    // not to guarantee the mission waits for a clock it is already dying on.
    //
    // Deliberately narrow: only when the contract actually PASSED, only when
    // decisions are the thing still open, and only at the point where the
    // alternative is abandonment. A failing contract still abandons, and a
    // mission with headroom still waits.
    // NO LONGER LATENT — guarded by test/settle-early-verdict-guard.test.js.
    //
    // Four of my attempts to reach this branch failed, and I recorded the
    // condition as a belt nobody had watched refuse. A live model under stwin
    // closed it on 2026-08-03 with the approach I had named but not tried:
    // call `attemptCompletion()` DIRECTLY against a state built to sit on the
    // branch — a contract that fails on a clean checkout, one decision open on a
    // long deadline, the repair cap already spent — instead of steering a whole
    // mission into that state and watching it abandon earlier every time.
    //
    // The distinguishing observable is the open decision: with the condition a
    // failing mission leaves it OPEN; without it the branch force-settles a
    // human's question about work that is being discarded.
    const stillPending = pending(this.state());
    if (r.verdict === "PASS" && stillPending.length) {
      // Shared with the early path in `settleDecisions()` — see
      // `settleOpenQuestionsEarly`. This remains the BACKSTOP: it catches a
      // mission whose contract did not yet pass when the questions were queued
      // and does by the time the repair ladder is spent.
      const forced = this.settleOpenQuestionsEarly(
        "the mission would otherwise have been abandoned with the contract already passing");
      if (forced) {
        const after = this.ctx({ verdict: r });
        if (check("VERIFYING", "COMPLETED", after).ok) {
          transition(this.log, "VERIFYING", "COMPLETED", after, "supervisor");
          this.append("MissionCompleted", { verdict: "PASS", note: `${forced.length} decision(s) applied their default` });
          return { done: true, verdict: r };
        }
      }
    }

    // ── THE LAST THING ASKED BEFORE WORK IS THROWN AWAY ───────────────────
    //
    // Deliberately here and nowhere earlier: after COMPLETED has been refused,
    // after the repair ladder, after the early settle. Quarantining sooner —
    // in `reconcile()`, the moment an UNKNOWN effect exists — is the literal
    // reading of E3 and it is the WORSE product. It would wake them before the
    // runtime knows whether the work is even any good, so the interrupt would
    // carry one fact ("I cannot tell what this command did") instead of two
    // ("...and the contract passes"). Two facts are one decision; one fact is
    // a conversation. See the note in src/recover.js on what is NOT changed
    // there and why.
    const quarantined = this.quarantineOnUnknownEffect(r);
    if (quarantined) return { done: false, why: quarantined.why, quarantined: quarantined.record, verdict: r };

    return { done: false, why: `${why}, and no repair headroom`, verdict: r };
  }

  /**
   * AN EFFECT NOBODY CAN ACCOUNT FOR IS A QUESTION, NOT A REASON TO GIVE UP.
   *
   * MEASURED 2026-09-18 across eight governed missions run with a real model
   * against this runtime pinned at HEAD (ledgers under /tmp/n8, kept):
   *
   *     mission               final       verdict   UNKNOWN effects
   *     m3-paginate-offbyone  COMPLETED   PASS      0
   *     m4-reject-empty-email COMPLETED   PASS      0
   *     m7-node-slug          COMPLETED   PASS      0
   *     m1-token-expiry       ABANDONED   PASS      1  shell.run
   *     m2-json-output        ABANDONED   PASS      1  shell.run
   *     m5-retry-cap          ABANDONED   PASS      1  shell.run
   *     m6-version-flag       ABANDONED   PASS      1  shell.run
   *
   * Seven verdicts, seven PASSes, four missions discarded. The split is 3/3 and
   * 4/4 on one variable: whether the participant ever ran one bare command the
   * classifier names `shell.run`. `shell.run` has no probe by construction (it
   * is opaque, and src/adapters.js is right to say so), so it resolves UNKNOWN,
   * so `all-effects-resolved` and `frontier-empty` refuse forever, so the
   * mission dies here. The ledger's own reason for discarding correct work was
   * never "the work was wrong" — it was "I could not probe one command".
   *
   * ── WHAT WAS NOT DONE, AND WHY — the three candidates, argued ─────────────
   *
   *   1. Make `all-effects-resolved` treat UNKNOWN as fine. REFUSED. That guard
   *      is the reason this runtime is worth running: an effect nobody can
   *      account for is precisely what it exists to refuse. Making missions go
   *      green by deleting the check that stops them is this repository's
   *      signature defect with the sign flipped.
   *
   *   2. Give `shell.run` a probe that answers COMMITTED. REFUSED. The runtime
   *      would be inventing evidence. `python3 -c "…"` is an arbitrary program;
   *      UNKNOWN is the honest outcome of probing it and the classifier is right
   *      to name it `shell.run`. The participant CAN make it resolvable today —
   *      `target.verifyFile` or `target.verifyWith` — and that, not a weaker
   *      probe, is the path to a mission that completes on its merits.
   *
   *   3. Complete the mission and carry the effect forward as a named residue.
   *      REFUSED. COMPLETED is the word a founder reads as "this is done and
   *      accounted for". A mission that completes while one irreversible effect
   *      is unaccounted for makes that word mean less on every other mission
   *      too, and no amount of small print next to it buys that back.
   *
   * So: QUARANTINED. Not a new state and not a widened one — E3 already names
   * it as the single state that may interrupt a human, `RECOVERING →
   * QUARANTINED` already existed, `QUARANTINED → EXECUTING` on
   * `human-resolution-present` is already the way back, `bin/stwin.js` already
   * renders it and exits 6, and `report-snapshot.js` already calls it "refused".
   * The only thing that was missing was a door into it from here.
   *
   * ── WHAT THIS CANNOT DO, which is the half that matters ──────────────────
   *
   * It cannot make a mission report COMPLETED. It runs only AFTER
   * `VERIFYING → COMPLETED` has already been refused, it appends no
   * `MissionCompleted`, and `check("VERIFYING", "QUARANTINED")` is guarded by
   * `unknown-effect-present` — so a mission with no UNKNOWN effect cannot reach
   * this state at all and a FAILING contract still cannot reach COMPLETED
   * through it. A mission that truly went wrong is refused exactly as hard as
   * before; what changes is that it is refused OUT LOUD.
   *
   * Exactly one interrupt, as E3 requires: one `MissionQuarantined`, naming
   * every unaccounted-for effect but asking one question.
   *
   * @param {object} r  the verdict `verificationOf()` produced, carried into the
   *                    record so the interrupt states both facts at once
   * @returns {null | {record: object, why: string}}
   */
  quarantineOnUnknownEffect(r) {
    const s = this.state();
    if (s.phase !== "VERIFYING") return null;
    // Read off the FOLD, never off a caller's belief: `status === "UNKNOWN"` is
    // the same predicate `unknown-effect-present` (src/lifecycle.js) and the
    // frontier (src/state.js) both use, so the three cannot disagree about
    // which effects are unaccounted for.
    const unknown = [...s.effects.entries()]
      .filter(([, e]) => e.status === "UNKNOWN")
      .map(([id, e]) => ({ id, kind: e.kind, target: e.target ?? null }));
    if (!unknown.length) return null;

    const ctx = this.ctx({ verdict: r });
    if (!check("VERIFYING", "QUARANTINED", ctx).ok) return null;

    const head = unknown[0];
    const more = unknown.length > 1 ? ` (and ${unknown.length - 1} more)` : "";
    const record = {
      effect: head.id, kind: head.kind, target: head.target,
      effects: unknown,
      // The verdict travels WITH the question. Without it the interrupt says
      // only "I cannot tell what this did", and the user cannot tell from that
      // whether there is any work worth keeping.
      verdict: r.verdict,
      question: `Did this land? The runtime cannot tell: ${head.kind}${more}.`
        + ` The contract verdict is ${r.verdict} under an independent verifier,`
        + ` so this is the only thing standing between this mission and a decision.`,
    };
    this.append("MissionQuarantined", record);
    transition(this.log, "VERIFYING", "QUARANTINED", this.ctx({ verdict: r }), "supervisor");
    const why = `quarantined: ${unknown.length} effect(s) the runtime cannot account for`
      + ` (${unknown.map((u) => `${u.kind}:${u.id}`).join(", ")}) — verdict ${r.verdict}`;
    return { record, why };
  }

  /**
   * D7 · RECONCILE WHAT A DEAD PREDECESSOR LEFT, BEFORE ANYTHING ELSE.
   *
   * The in-loop reconcile reads `this.launches > 0 && !s.participantAlive`: "a
   * participant THIS process launched has died". When the supervisor itself
   * dies — SIGKILL, power loss, a laptop lid — together with its participant,
   * nothing records the death, and the next `stwin run` is a new process with
   * `launches === 0`. It skipped that block, found the lease still marked alive,
   * did not even re-admit, and launched a new participant over an effect that
   * was STARTED and never resolved — "Resolve that before anyone else is allowed
   * to touch it", unkept on exactly the crash it was written for.
   *
   * Called once per run, before the cancel, the budget and the first launch.
   * What it acts on is read off the ledger by `unreconciled()` (src/recover.js),
   * the same reader `reconcile()` decides its quarantine with, so the two
   * cannot disagree about what is unfinished:
   *
   *   - an effect still STARTED (the predecessor died mid-effect);
   *   - a recovery-probe UNKNOWN nobody answered (the predecessor died INSIDE
   *     its reconcile, after the probe and before the quarantine — C1);
   *   - the phase RECOVERING (a reconcile began and never finished).
   *
   * In that order of refusal, and nothing is written before each one passes:
   *
   *   1. the hash chain verifies. A ledger nobody has verified is not one to
   *      record a death on. Refused with the chain's own reason, phase
   *      unchanged.
   *   2. the predecessor is dead. A supervisor or participant that is STILL
   *      RUNNING (its pids, from `.stwin/supervisor.json`, answer signal 0) is
   *      not declared dead: its world writes are not fenced by anything this
   *      runtime holds. Refused — phase unchanged, exit 12 at the CLI, the pids
   *      named — and the next run, after it has ended, reconciles.
   *   3. the death is recorded (`ParticipantDied{clean:false}`, only if the
   *      lease is still marked alive: an unrecorded end is a crash, not a
   *      handover), which is what makes RECOVERING legal; then the SAME
   *      `reconcile()` a participant crash gets. An UNKNOWN quarantines:
   *      QUARANTINED, exit 6, never ABANDONED.
   *
   * Deliberately NOT triggered by a live lease alone. `stwin start` acquires a
   * lease, so `participantAlive` with nothing unfinished is the ORDINARY first
   * run; reconciling there would record a crash that never happened.
   *
   * What makes this stop being a check (rule 11)? A ledger without `seq`/`via`
   * (see `unreconciled`). A marker that could not be written or read — then
   * step 2 has nothing to ask and falls back to the ledger alone, which is the
   * behaviour before the marker existed; the marker can only add a refusal,
   * never remove one.
   *
   * @param {object} s  the current fold
   * @returns {null | {phase: string, reason: string, launches: number, refused?: true, quarantine?: object}}
   */
  reconcilePredecessor(s) {
    const events = this.log.read();
    const u = unreconciled(events, s);
    if (!u.inFlight.length && !u.unanswered.length && !u.interrupted) return null;

    const what = [
      u.inFlight.length ? `${u.inFlight.length} effect(s) still in flight` : null,
      u.unanswered.length ? `${u.unanswered.length} effect(s) probed UNKNOWN and never quarantined` : null,
      u.interrupted && !u.inFlight.length && !u.unanswered.length ? "a reconcile that never finished" : null,
    ].filter(Boolean).join(" and ");

    // 1. Nothing is written onto a chain nobody has verified.
    const chain = this.log.verifyChain();
    if (!chain.ok) {
      const why = `the event log is broken at seq ${chain.seq}: ${chain.reason} — `
        + `a previous run left ${what}, and recovery will not write onto a ledger that does not verify`;
      return { phase: s.phase, refused: true, reason: why, launches: this.launches,
               headline: "the ledger does not verify" };
    }

    // 2. Nothing is declared dead that is still running.
    const prior = this.predecessor?.marker ?? null;
    const alive = this.predecessor?.alive ?? null;
    if (alive) {
      const why = `a previous run left ${what}, and ${alive} — `
        + `it is not declared dead while it can still touch the world. `
        + `Wait for it to end (or stop it), then run \`stwin run\` again`
        + (prior?.path ? ` (recorded in ${prior.path})` : "");
      return { phase: s.phase, refused: true, reason: why, launches: this.launches,
               headline: "a previous run is still running" };
    }

    // 3. Record the death nobody recorded, then the same reconcile a participant
    //    crash gets.
    this.decide("reconcile", `a previous run left ${what} — reconciling before any launch`);
    if (s.participantAlive) {
      this.append("ParticipantDied", {
        reason: "the previous run ended without recording this participant's end (supervisor crash)",
        clean: false,
      });
    }
    const rec = reconcile(this.log, this.repo, { by: "supervisor" });
    if (rec.halted) {
      this.decide("quarantine", rec.reason || rec.quarantine?.question);
      return { phase: this.state().phase, reason: rec.reason || "quarantined", launches: this.launches,
               quarantine: rec.quarantine };
    }
    return null;
  }

  /**
   * The loop. Returns when the mission reaches a terminal state or the
   * supervisor runs out of the resources it was given.
   *
   * @returns {Promise<{phase: string, reason: string, launches: number}>}
   */
  /**
   * Run until the mission reaches a terminal state.
   * @returns {Promise<{phase: string, reason: string, launches: number}>}
   */
  async run() {
    // Who ran this mission last, read BEFORE this run says it is the one
    // running it. See `reconcilePredecessor`.
    const prior = readSupervisorMarker(this.log);
    this.predecessor = { marker: prior, alive: markerAlive(prior) };
    // A live predecessor's marker is not overwritten: it is the only record of
    // the pids a later run needs to ask about.
    const mine = this.predecessor.alive ? null : writeSupervisorMarker(this.log, {});
    this.marker = mine;
    try {
      return await this.runLoop();
    } finally {
      clearSupervisorMarker(this.log, mine);
      this.marker = null;
    }
  }

  /** The loop itself; `run()` brackets it with the supervisor marker. */
  async runLoop() {
    const gateFailed = [];
    let predecessorChecked = false;

    for (;;) {
      let s = this.state();

      if (TERMINAL.includes(s.phase)) return { phase: s.phase, reason: "terminal", launches: this.launches };

      // ── D7 · A SUPERVISOR IS A PROCESS TOO ─────────────────────────────────
      //
      // Before the cancel, the budget, the launch cap and the first launch:
      // whatever a previous run left unreconciled is probed now, by this
      // process, once. Above the cancel and the budget because both of those
      // ABANDON, and abandoning over an effect nobody probed throws away the one
      // fact the ledger was kept for (verifier's C4).
      if (!predecessorChecked) {
        predecessorChecked = true;
        const out = this.reconcilePredecessor(s);
        // A quarantine is a question to a human; a pending cancel is that human
        // having already said "stop". The question is on the ledger either way,
        // so the cancel below is honoured over it — from QUARANTINED, which
        // `* → ABANDONED` permits. Every other halt returns as it is.
        if (out && !(out.quarantine && this.cancellation())) return out;
        s = this.state();
      }

      // Checked before the budget, before the launch cap, before anything: a
      // stop that an operator asked for outranks every bound the runtime set
      // itself. Checked HERE as well as inside `runOnce`'s watch loop, because
      // the two cover different moments — the loop catches a cancel during a
      // launch, this catches one that arrives between launches, while the
      // supervisor is verifying, settling decisions or waiting on a human. A
      // cancel that only worked while a child happened to be alive would be a
      // cancel that silently did nothing for most of a night.
      const cancel = this.cancellation();
      if (cancel) {
        const why = `cancelled from outside this process: ${cancel.reason}`;
        this.cancelled = cancel;
        this.append("MissionCancelled", { reason: cancel.reason, at: cancel.at, by: cancel.by });
        this.decide("cancel", why);
        // A cancel IS the human decision `*→ABANDONED` asks for, and it is
        // supplied as `reason` exactly as budget exhaustion is.
        transition(this.log, s.phase, "ABANDONED", this.ctx({ reason: why }), "supervisor");
        return { phase: "ABANDONED", reason: why, launches: this.launches, cancelled: cancel };
      }

      const afford = budgetCheck(s);
      if (!afford.affordable) {
        this.append("BudgetExhausted", { exhausted: afford.exhausted });
        // BUDGET FORBIDS ANOTHER LAUNCH — it says nothing about the work already
        // on disk. Same defect, same place, same fix as the launch cap below:
        // this check sits ABOVE the grading in the `this.launches > 0` block, so
        // a participant that satisfied the contract on the launch that spent the
        // last of the budget would be abandoned with its committed work never
        // graded. Grading here launches nobody and costs one verification.
        if (this.launches > 0) {
          await this.settleDecisions();
          this.settleDeferredEffects();
          const outcome = this.attemptCompletion();
          if (outcome.done) {
            this.decide("complete", "contract satisfied under an independent verifier");
            return { phase: "COMPLETED", reason: "verified", launches: this.launches };
          }
          // The same precedence as the verdict path below: a human has to be
          // told about an effect nobody can account for, and "we ran out of
          // money" is not a reason to stop telling them. See
          // `quarantineOnUnknownEffect`.
          if (outcome.quarantined) {
            const q = `${outcome.why}; the budget is also exhausted: ${afford.exhausted.join("; ")}`;
            this.decide("quarantine", q);
            return { phase: "QUARANTINED", reason: q, launches: this.launches, quarantine: outcome.quarantined };
          }
          const why = `budget exhausted: ${afford.exhausted.join("; ")} — ${outcome.why}`;
          this.decide("abandon", why);
          transition(this.log, this.state().phase, "ABANDONED", this.ctx({ reason: why }), "supervisor");
          return { phase: "ABANDONED", reason: why, launches: this.launches };
        }
        this.decide("abandon", `budget exhausted: ${afford.exhausted.join("; ")}`);
        transition(this.log, s.phase, "ABANDONED", this.ctx({ reason: `budget exhausted: ${afford.exhausted.join("; ")}` }), "supervisor");
        return { phase: "ABANDONED", reason: "budget exhausted", launches: this.launches };
      }
      for (const w of unrecordedWarnings(s, afford)) {
        this.append("BudgetWarning", { dimension: w.dimension, pct: w.pct, used: w.used, limit: w.limit });
      }

      if (this.launches >= this.maxLaunches) {
        // THE CAP FORBIDS ANOTHER LAUNCH. IT SAYS NOTHING ABOUT THE WORK
        // ALREADY ON DISK.
        //
        // Verification runs at the top of the NEXT iteration, in the
        // `this.launches > 0` block far below. This check returns out of the
        // loop above it — so the cap graded every launch EXCEPT the last one,
        // and the last one is the likeliest to succeed, because each attempt
        // builds on the one before.
        //
        // Measured 2026-08-25 against a live model (`bash test/live.sh js`):
        //
        //     launch 1  moved=true  -> VerificationVerdict FAIL
        //     launch 2  moved=true  -> VerificationVerdict FAIL
        //     launch 3  moved=true  -> MissionPhaseChanged ABANDONED
        //
        // The agent had made the fix, repaired a broken test script in the
        // scaffold, and committed both. `npm test` at that HEAD passed. The
        // runtime destroyed the outcome it was run to produce and reported the
        // opposite into the morning report.
        //
        // Grading here launches nobody and costs one verification. Refusing to
        // grade costs the night.
        if (this.launches > 0) {
          await this.settleDecisions();
          this.settleDeferredEffects();
          const outcome = this.attemptCompletion();
          if (outcome.done) {
            this.decide("complete", "contract satisfied under an independent verifier");
            return { phase: "COMPLETED", reason: "verified", launches: this.launches };
          }
          // The cap is still why the mission stops. The verdict is why no
          // further launch would have helped, and that is the half a reader
          // needs: "launch cap reached (3)" alone sends them to raise the cap.
          if (outcome.quarantined) {
            const q = `${outcome.why}; the launch cap (${this.maxLaunches}) was also reached`;
            this.decide("quarantine", q);
            return { phase: "QUARANTINED", reason: q, launches: this.launches, quarantine: outcome.quarantined };
          }
          const why = `launch cap reached (${this.maxLaunches}) — ${outcome.why}`;
          this.decide("abandon", why);
          transition(this.log, this.state().phase, "ABANDONED", this.ctx({ reason: why }), "supervisor");
          return { phase: "ABANDONED", reason: why, launches: this.launches };
        }
        this.decide("abandon", `launch cap reached (${this.maxLaunches})`);
        transition(this.log, s.phase, "ABANDONED", this.ctx({ reason: `launch cap reached (${this.maxLaunches})` }), "supervisor");
        return { phase: "ABANDONED", reason: "launch cap reached", launches: this.launches };
      }

      // Silence is a decision, and the deadline is when it is taken.
      for (const d of applyDefaults(this.log, s)) {
        this.decide("decision-defaulted", `"${d.byDefault}" applied — nobody answered by ${d.deadline}`, { decision: d.id });
      }
      s = this.state();

      // A dead participant left the world in an unknown state. Resolve that
      // before anyone else is allowed to touch it.
      //
      // This covers a participant THIS process launched. A participant whose
      // supervisor died with it is reconciled once, at the top of the loop,
      // before anything else — see `reconcilePredecessor` (D7).
      if (this.launches > 0 && !s.participantAlive) {
        const rec = reconcile(this.log, this.repo, { by: "supervisor" });
        if (rec.halted) {
          this.decide("quarantine", rec.reason || rec.quarantine?.question);
          return { phase: this.state().phase, reason: rec.reason || "quarantined", launches: this.launches };
        }
      }

      const adapter = this.nextParticipant(gateFailed);
      if (!adapter) {
        // "cannot run on this machine" is false when the cause is governance —
        // the binary is installed and would run fine; the runtime declined to
        // watch it unsupervised. The per-participant `skip-participant`
        // decisions carry the true reason, so the summary was the only liar,
        // and a summary that names the wrong cause sends the morning to the
        // wrong fix (rule 7: every refusal names the rule that refused).
        // The LEDGER gets everything; the HUMAN gets the fix.
        //
        // These were the same string, and the terminal printed it whole: 2,111
        // bytes, four participants' reasons concatenated into one paragraph,
        // the same sentence twice, and the one actionable line —
        // `run: stwin hooks install --claude` — buried in the middle of it.
        // Measured on a customer walkthrough 2026-08-05.
        //
        // Evidence and legibility want opposite things here, so they stop
        // sharing a field: `reason` stays complete because a ledger that
        // summarises is not evidence, and `skips` is returned structured so the
        // CLI can lead with what to do instead of re-printing the paragraph.
        const why = this.lastSkips.length
          ? `no participant could be handed the mission: ${this.lastSkips.map((s) => `${s.id}: ${s.reason}`).join("; ")}`
          : "no participant can run on this machine";

        // ── D11 · A PRECONDITION REFUSAL IS NOT TERMINAL ───────────────────
        //
        // This path used to end every mission it touched: `* → ABANDONED`,
        // exit 7. Measured on a stranger's first walk (open-source dossier,
        // 2026-10-19): `stwin run` without the isolation opt-in →
        // "ABANDONED — no participant could be handed the mission"; the same
        // command WITH the opt-in → "ABANDONED — terminal", and the only way
        // on was `stwin start` again. Nothing had been launched, nothing had
        // been spent, nothing had been touched — and the mission was thrown
        // away for a fact about the machine that one environment variable,
        // `stwin hooks install` or `--script` fixes.
        //
        // B3 (spec/decisions/B3.json) has always said abandonment is
        // "Automatic only on declared exhaustion (budget or launch cap)". This
        // was neither. So when the refusal is purely environmental — every
        // participant was skipped by `nextParticipant` for a named, fixable
        // reason, none was refused by the comprehension gate, and no launch
        // has happened in this run — the supervisor records the refusal and
        // RETURNS WITHOUT A PHASE CHANGE. The mission stays exactly where it
        // was; a re-run with the precondition met proceeds.
        //
        // Everything else below is unchanged on purpose: a failover that runs
        // out of participants AFTER a launch has a mission with history, and
        // a comprehension-gate failure is about the participant, not the
        // machine. Both still abandon.
        //
        // What makes this stop being a check (rule 11)? `lastSkips` empty —
        // which is why an empty skip list is NOT treated as a precondition:
        // with no named reason there is nothing the operator can fix, and it
        // falls through to the abandon exactly as before.
        if (this.launches === 0 && gateFailed.length === 0 && this.lastSkips.length > 0) {
          // Deliberately NOT a run boundary for `cancelIsStale` (bin/stwin.js):
          // a cancel written while this run was refusing must still stop the
          // next one — refusing to stop is the only unsafe direction.
          this.decide("refuse-precondition", why);
          return {
            phase: this.state().phase, refused: true, reason: why, launches: this.launches,
            headline: "no participant could be handed the mission",
            skips: this.lastSkips,
          };
        }

        this.decide("abandon", why);
        transition(this.log, this.state().phase, "ABANDONED", this.ctx({ reason: why }), "supervisor");
        return {
          phase: "ABANDONED", reason: why, launches: this.launches,
          headline: "no participant could be handed the mission",
          skips: this.lastSkips,
        };
      }

      // Admit the participant — a new lease, and write access only if it can
      // still answer questions about the mission it is joining.
      s = this.state();
      if (s.participant !== adapter.id || !s.handoverAcknowledged || !s.participantAlive) {
        if (s.participant && s.participant !== adapter.id) {
          this.append("ParticipantSwapped", { from: s.participant, to: adapter.id, reason: "failover" });
        }
        if (!this.admit(adapter)) {
          this.decide("withhold-capability", "comprehension gate failed", { participant: adapter.id });
          gateFailed.push(adapter.id);
          continue;
        }
      }
      if (!this.toExecuting()) {
        // Most often: the mission is REPAIRING and the participant never
        // declared how this attempt would differ. Stopping is correct; looping
        // is not.
        const why = `cannot reach EXECUTING from ${this.state().phase}`;
        this.decide("abandon", why);
        transition(this.log, this.state().phase, "ABANDONED", this.ctx({ reason: why }), "supervisor");
        return { phase: "ABANDONED", reason: why, launches: this.launches };
      }

      // Now that someone is legally executing, ask whether there is anything
      // left for them to do. A previous participant exiting was a claim that
      // its turn was done; this is where that claim meets the contract.
      //
      // Adjudicating here rather than before admission matters: verification is
      // only reachable from EXECUTING, and only a participant that has re-earned
      // the gate can put the mission there.
      if (this.launches > 0) {
        await this.settleDecisions();
        this.settleDeferredEffects();
        const outcome = this.attemptCompletion();
        if (outcome.done) {
          this.decide("complete", "contract satisfied under an independent verifier");
          return { phase: "COMPLETED", reason: "verified", launches: this.launches };
        }
        // A QUARANTINE OUTRANKS EVERY OTHER REASON THIS LOOP CAN STOP.
        //
        // `attemptCompletion()` has already appended `MissionQuarantined` and
        // moved the phase, so the abandon below would not merely be redundant:
        // `* → ABANDONED` is legal FROM `QUARANTINED` (it is not in `SETTLED`,
        // src/lifecycle.js), so without this return the runtime would raise the
        // interrupt and then bury it one event later — which is the defect being
        // fixed, wearing a hat. Returning here is also what stops the loop from
        // falling through to `runOnce` and launching a participant into a
        // mission that is waiting on a human.
        if (outcome.quarantined) {
          this.decide("quarantine", outcome.why, { participant: adapter.id });
          return { phase: "QUARANTINED", reason: outcome.why, launches: this.launches, quarantine: outcome.quarantined };
        }
        this.decide("verdict-refused", outcome.why, { participant: adapter.id });
        if (!outcome.repairable && this.state().phase === "VERIFYING") {
          transition(this.log, "VERIFYING", "ABANDONED", this.ctx({ reason: outcome.why }), "supervisor");
          return { phase: "ABANDONED", reason: outcome.why, launches: this.launches };
        }
        // Otherwise the mission is REPAIRING. The participant is launched in
        // that state deliberately: it must declare how this attempt differs
        // before the runtime will let it act again.
      }

      const result = await this.runOnce(adapter);
      this.decide("participant-finished", endingOf(result), { participant: adapter.id });

      // The process is gone either way. Record the death so recovery is legal.
      if (this.state().participantAlive) {
        // A clean exit is a handover, not a crash. Conflating the two makes a
        // morning report cry wolf, and a report that cries wolf is not read.
        //
        // `endingOf` is shared with the line above so the two can never drift.
        // They already had: the decision said "stalled" and the death said
        // "stalled", but a TIMEOUT would have reached both as
        // `exit null` — a launch the runtime killed at its ceiling, recorded as
        // if it had chosen to exit, with no signal and no code. Rule 7: a
        // timeout says TIMEOUT.
        const clean = result.reason === "exit" && result.code === 0 && !result.signal;
        this.append("ParticipantDied", { reason: endingOf(result), clean });
      }

      // A launch that exited nonzero having appended nothing did not attempt the
      // work — it could not start. Relaunching it is not a repair; it is the same
      // attempt, which is the thing `distinct-strategy` refuses one layer up.
      //
      // Found by running `stwin run --failover claude-code` against a revoked
      // credential: twelve launches, twelve `401`s, twelve clean-worktree
      // verifications of a repository nobody had touched, and a final verdict of
      // `launch cap reached` that never mentioned authentication. The condition
      // was fully diagnosable at attempt one, and against a metered API the other
      // eleven are billed.
      //
      // Deliberately not an auth probe. There is no vendor-neutral way to ask
      // "are you authenticated", and a per-vendor one would be a table to keep
      // correct forever. "Exited nonzero and wrote nothing" needs no such table
      // and covers a missing key, a revoked token, a bad flag and a binary that
      // dies on startup identically.
      if (failedToStart(result) && !result.moved) {
        this.futile++;
        if (this.futile >= this.futileLimit) {
          const why = futileLaunchReason(adapter.id, result, this.futile);
          const denied = result.programAccess?.readable === false ? result.programAccess : null;
          this.decide("abandon", why, {
            participant: adapter.id,
            // The boundary, structured, so a morning report can lead with the
            // fix instead of re-parsing the sentence. Absent unless measured.
            ...(denied
              ? { programUnreadableBy: denied.user, programUnreadableUid: denied.uid, programUnreadablePaths: denied.unreadable }
              : {}),
          });
          transition(this.log, this.state().phase, "ABANDONED", this.ctx({ reason: why }), "supervisor");
          return { phase: "ABANDONED", reason: why, launches: this.launches, futile: this.futile };
        }
      } else {
        this.futile = 0;
      }

      // The second futility class, and the one the first live mission needed.
      // That participant started cleanly every time, exited 0 every time, and
      // moved the ledger every time (lease, comprehension gate), so `futile`
      // reset on every pass and the run spent all twelve launches re-deriving
      // the same diagnosis against an unchanged HEAD. `futile` asks "did it
      // start?"; this asks "did anything change?" — and only the second one
      // could see that night.
      if (result.inert) {
        this.inert++;
        if (this.inert >= this.inertLimit) {
          // The diagnosis rides on the abandon, because this sentence is the one
          // a founder reads at 3am, and "it did nothing" sends them to the model
          // when the transcript said the agent was blocked on every attempt.
          const why = `${adapter.id} finished ${this.inert} times running without declaring an effect ` +
                      `or moving HEAD — the verifier grades HEAD, so the next verdict cannot differ` +
                      (result.inertBecause ? `; ${result.inertBecause}` : "");
          this.decide("abandon", why, { participant: adapter.id });
          transition(this.log, this.state().phase, "ABANDONED", this.ctx({ reason: why }), "supervisor");
          return { phase: "ABANDONED", reason: why, launches: this.launches, inert: this.inert };
        }
      } else {
        this.inert = 0;
      }
    }
  }

  /**
   * Kill the current participant, if any. Used on SIGINT.
   *
   * @returns {{ killed: boolean, pid: number|null, why?: string }} — whether the
   * signal was accepted. It cannot wait for the death to be confirmed (this runs
   * on the way out of the process), so it reports what the syscall said rather
   * than what was observed. The caller decides whether to tell the operator; what
   * it must never do is what this did before, which was to discard the refusal
   * and let Ctrl-C look like it had stopped something it had not.
   */
  stop() {
    const child = this.child;
    if (!child) return { killed: false, pid: null, why: "no participant running" };
    try {
      // The group when this supervisor launched one, so an operator's Ctrl-C
      // reaches the participant's tree: in a group of its own the participant
      // no longer receives the terminal's signals directly.
      const sent = killLaunch(child, this.childGroup ?? null, "SIGKILL");
      return sent
        ? { killed: true, pid: child.pid ?? null }
        : { killed: false, pid: child.pid ?? null, why: "signal not delivered" };
    } catch (err) {
      return { killed: false, pid: child.pid ?? null, why: err.code || err.message };
    }
  }
}
