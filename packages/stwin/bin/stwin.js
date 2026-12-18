#!/usr/bin/env node
// stwin — the mission outlives the process, the model, and the claim.

import { readFileSync, existsSync, writeFileSync, mkdirSync, rmSync, renameSync, readSync } from "node:fs";
import { isatty } from "node:tty";
import { join, resolve, dirname, delimiter, isAbsolute } from "node:path";
import { graderDigestsAt } from "../src/exam.js";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { Log, ledgerIsTracked, trackedLedgerWarning, LEDGER_TAIL_WINDOW } from "../src/log.js";
import { executedBaseline } from "../src/spec.js";
import { compileHandoff } from "../src/handoff.js";
import { fold, frontier, fmtDuration, RECORD_KINDS, recordKind, recordUsage,
         isRenderableRecord, readRecord } from "../src/state.js";
import { Policy, validateBundle, PolicyInvalid, validateCovers } from "../src/policy.js";
import { effectId, probe, mintCapability, reattemptable } from "../src/effects.js";
import { classify, kinds as adapterKinds } from "../src/adapters.js";
import { UntrustedProbe } from "../src/effects.js";
import { mint, verify as verifyCapability, newSecret, loadBrokers, brokerFor, exchange, CapabilityError, ttlForEffect } from "../src/capability.js";
import { triage, render as renderTriage } from "../src/review.js";
import { decide as twinDecide, preferences, calibration, decisionClass, confidenceOf,
         permitted, MIN_SUPPORT, TWIN_VERSION, BUNDLE_DIGEST as TWIN_BUNDLE } from "../src/twin.js";
import { verdictEvent, contractExpectProblems } from "../src/verify.js";
// The oracle is still src/verify.js — this is the seam in front of it. Importing
// the registry also REGISTERS `code.contract.v1` (src/verifiers/index.js does it
// at load), so `get()` answers here for the same reason it answers in
// src/supervise.js: not because this file imported the right module first.
//
// The oracle itself is NO LONGER imported here, and that absence is the point.
// All three of this file's contract-verifying sites — `stwin verify`,
// `stwin complete` and `stwin start`'s preflight — now ask the registry, so
// there is nothing left in the CLI that needs a direct handle on src/verify.js.
// A surviving import would be a second door onto the oracle, and a seam with two
// doors is not a seam. `verdictEvent` is the ledger's shape for a verdict, not
// a way to take one, and stays.
import { decideSync } from "../src/verifiers/index.js";
import { reconcile, gateQuestions, gradeGate } from "../src/recover.js";
import { compileBrief } from "../src/brief.js";
import { ensureGraph, graphState, graphContext, shouldRecordGraphIndex, graphIndexEventPayload } from "../src/graph.js";
import { compileReportSnapshot, lastAbandonReason } from "../src/report-snapshot.js";
import { transition, check, GuardViolation } from "../src/lifecycle.js";
import { declareBudget, check as budgetCheck, fmt as budgetFmt, parseDuration, unrecordedWarnings } from "../src/budget.js";
import { Supervisor, repoUnderstandingOf, standardOf, founderRulingsOf, missionHistoryOf, assertedLearningsOf } from "../src/supervise.js";
import { ParticipantRegistry, governed } from "../src/participant.js";
import { requestCancel, cancelRequested, clearCancel } from "../src/cancel.js";
import { matches } from "../src/policy.js";
import { queue, resolve as resolveDecision, pending, applyDefaults, coveredBy, envelopeState, envelopeUses, envelopeId, receipt } from "../src/decisions.js";
import { remember } from "../src/precedent.js";
import { suggestEnvelopes, envelopeCommand, coversFor } from "../src/preauth-suggest.js";
import { ungraded } from "../src/constraint.js";
import { inspect, contractFor, policyFor, tryCommand, deriveTaint, isInferredOnly, synthesizeWork, recordUntrustedContent } from "../src/init.js";
// Read-only: the SAME tokeniser that refuses the predicate is the one asked to
// render the rewrite, so the suggestion cannot drift from the rule that
// produced it. A second, cheaper "does this need a shell?" predicate here is
// exactly the shape that produced the init/start quickstart defect below.
import { tokenizeCommand } from "../src/command.js";
import { keyIdFor, recordKeyMeta, keyStoreStatus, pruneKeys, keyStoreDir } from "../src/keys.js";
import { assertParticipantIsolation } from "../src/participant-isolate.js";
// `src/hooks.js` is imported lazily inside `cmdHooks`, not here. It statically
// re-exports from the top-level `hooks/` directory, so a top-level import would
// make *every* command load `hooks/lib.mjs` at startup — and any runtime tree
// that ships `bin`+`src` without `hooks/` (every attack-test snapshot does
// exactly that) would then crash the CLI on `run`, `verify`, `effect`, all of
// it. Only `hooks install` needs those assets; only it pays to load them.

/**
 * Colour, unless the caller asked for none.
 *
 * `NO_COLOR` is the convention (no-color.org) and this CLI ignored it: every
 * refusal, report and ledger dump carried escape codes into whatever file or CI
 * log it was piped to. For a product whose deliverable is a record someone else
 * reads, that matters more than usual — an auditor's copy of `stwin log` should
 * not be full of `\x1b[2m`. Two of this repository's own tests already set
 * `NO_COLOR=1` on the assumption it worked.
 *
 * Deliberately NOT keyed on `process.stdout.isTTY`. That would be the fuller
 * fix and it changes behaviour for every existing caller that captures output —
 * nine test files in this suite assert on the escape codes, and turning colour
 * off whenever the stream is piped would fail all of them for a cosmetic reason.
 * Honouring an explicit request is the half that is unambiguously correct; the
 * TTY half is a decision about defaults, and it is written down in NEXT.md
 * rather than taken quietly here.
 */
const PLAIN = !!process.env.NO_COLOR || process.env.TERM === "dumb";
const paint = (code) => (s) => (PLAIN ? String(s) : `\x1b[${code}m${s}\x1b[0m`);
const C = {
  dim: paint(2), bold: paint(1), red: paint(31),
  green: paint(32), yellow: paint(33), cyan: paint(36),
};

const REPO = process.env.STWIN_REPO || process.cwd();
const HOME = join(REPO, ".stwin");

/**
 * The capability secret: never in the ledger, and no longer in the repository.
 *
 * It used to live at `<repo>/.stwin/capability.key` — inside the working tree
 * the participant is handed and told to edit, owned by the same OS user that
 * runs it, where `0600` buys nothing. It is the key that mints capabilities and
 * seals precedent, so anything that could read that file could mint an
 * authorisation for an effect nobody proposed and forge the three "human"
 * approvals the Twin requires before it acts on its own.
 *
 * Moving it out also fixes a feature that had never worked. Precedent is sealed
 * with this key, `recall()` silently drops every entry that fails the seal, and
 * the only supported way to start a second mission is to delete `.stwin/` —
 * which deleted the key, so every earlier night's precedent became inadmissible.
 * "Precedent survives a mission" was true of the file and false of the evidence.
 * Keyed by the repository's real path, the secret now outlives `.stwin/`.
 *
 * Honest about what this does not buy: a process running as the same user can
 * still read `~/.stwin/keys`. This removes the trivial exposure, not the trust
 * boundary — see README, "Limits".
 */
function keyStore() {
  return join(process.env.STWIN_KEY_HOME || join(homedir(), ".stwin"), "keys");
}

function missionSecret() {
  const dir = keyStore();
  const id = keyIdFor(resolve(REPO));
  const f = join(dir, `${id}.key`);

  if (!existsSync(f)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Adopt a key left in the old in-repo location rather than silently
    // invalidating precedent that was sealed with it, then remove it from the
    // working tree so it stops being readable there.
    const legacy = join(HOME, "capability.key");
    const secret = existsSync(legacy) ? readFileSync(legacy, "utf8").trim() : newSecret();
    writeFileSync(f, secret, { mode: 0o600 });
    if (existsSync(legacy)) rmSync(legacy, { force: true });
  }
  // Say who this key belongs to, every time, not only when it is first minted.
  // Backfilling on read is what gives the keys that predate this any chance of
  // becoming attributable: a repository still in use re-records itself the next
  // time it runs, and only the truly abandoned ones stay anonymous.
  recordKeyMeta(dir, id, resolve(REPO));
  return readFileSync(f, "utf8").trim();
}

/** Exit code for "this ledger failed its own integrity check".
 *
 *  Distinct from usage (1), policy denial (3), a queued decision (4) and a
 *  refused verdict (5), so a script — or a supervisor — can tell "the history is
 *  forged" from every other reason a command declined to act. */
const EXIT_FORGED = 8;

/** "The runtime will not guess; a human has to answer this."
 *
 *  Already the code for a quarantined mission at two other sites. An inline
 *  `effect resolve` that lands on UNKNOWN is the same condition reached from a
 *  different direction, and it exited 0. */
const EXIT_UNKNOWN = 6;

/** "You were superseded while you were working."
 *
 *  A participant whose lease generation is behind the ledger's is not wrong, and
 *  it is not broken — it is late. Its writes are refused so the successor's
 *  history stays the only history. Distinct from every other refusal because the
 *  right response is to stop, not to retry. */
const EXIT_SUPERSEDED = 9;

/** "The ledger key store is broken, and this runtime will not run unauthenticated."
 *
 *  Deliberately its own code rather than a reuse:
 *
 *    1 (usage)   the command was well formed and the operator did nothing wrong;
 *                a script that treats 1 as "I typed it wrong" would retry the
 *                same thing forever.
 *    8 (forged)  says the history failed its integrity check. Nothing here says
 *                that. The chain may be perfect — we could not authenticate it
 *                either way, which is a different fact and a different remedy.
 *    3/4/5/6     all describe a decision the runtime reached about the mission.
 *                This is reached before any mission is read.
 *
 *  Like EXIT_SUPERSEDED, the right response is to stop rather than retry: the
 *  same command gives the same answer until a human repairs the key store or
 *  names one of the two opt-outs the message already prints. */
const EXIT_KEY_UNAVAILABLE = 10;

/** "A file this command had to read is not the format it claims to be."
 *
 *  Distinct from every code above for the same reason 10 is distinct from 8:
 *  nothing here is a verdict about a mission or a ledger. `stwin init` reads
 *  package.json to infer the contract, and a package.json that exists but is
 *  invalid JSON used to arrive as a raw SyntaxError — this handler re-throws
 *  anything it does not name, and R7 says a stack trace is not a refusal.
 *
 *  Like 9 and 10, the right response is to stop rather than retry: the same
 *  command gives the same answer until a human fixes the file the message names. */
const EXIT_MANIFEST_UNREADABLE = 11;

/** "`stwin run` refused before launching anyone, and the mission is untouched."
 *
 *  D11. An unmet precondition on THIS machine — the isolation opt-in, missing
 *  hooks, an interpreter with no `--script`, a binary not on PATH — used to end
 *  the mission (`* → ABANDONED`, exit 7), so fixing the machine bought nothing:
 *  the next run met "ABANDONED — terminal". It no longer moves the phase.
 *
 *  Distinct from 7 because the right response is the opposite one. 7 says the
 *  mission is over and `stwin start` begins another; 12 says the mission is
 *  exactly where it was, fix what the refusal names, and run `stwin run` again. */
const EXIT_PRECONDITION = 12;

/**
 * The one place a command opens an existing ledger — and the one place the hash
 * chain is enforced.
 *
 * `verifyChain()` was always correct and gated nothing: of its three call sites
 * one was recovery, which acts on the verdict, and two were display, which
 * printed it and carried on. So `stwin status` reported
 * `BROKEN — payload tampered` and rendered the forged budget as the live cap on
 * the next line, `effect propose` minted a real capability against it, `cost`
 * appended to it, and all of them exited 0.
 *
 * Enforcing it here rather than at each command is deliberate. There are
 * seventeen call sites today; a list of patched commands would be exactly the
 * kind of fix this repository keeps making — correct, and not connected to the
 * eighteenth. Fail closed at the funnel and a command written next year is
 * covered on the day it is written.
 *
 * `tolerateDamage` exists for exactly one caller, `stwin log`, whose entire job
 * is to show you a ledger that is broken. It still exits nonzero.
 *
 * @param {{tolerateDamage?: boolean}} [opts]
 */
/**
 * The lease generation this process was launched under, if it was launched by a
 * supervisor at all.
 *
 * A malformed value is refused rather than ignored. `Number("")` is 0 and
 * `Number("x")` is NaN, and both would have quietly meant "present no token",
 * turning the split-brain guard off in exactly the situation it exists for.
 */
function presentedFencingToken() {
  const raw = process.env.STWIN_FENCING_TOKEN;
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    die(`STWIN_FENCING_TOKEN is not a lease generation: ${JSON.stringify(raw)}\n` +
        `  ${C.dim("this process was launched as a participant; a write it cannot fence is a write it may not make.")}`);
  }
  return n;
}

function openLog({ tolerateDamage = false } = {}) {
  if (!existsSync(join(HOME, "events.jsonl"))) die(NO_MISSION);
  const log = new Log(HOME);

  // Fence at the funnel, for the same reason the chain check is here: every
  // command that writes goes through openLog(), so a command written next year
  // is fenced on the day it is written. A human shell has no
  // STWIN_FENCING_TOKEN and is unaffected — the variable's presence *is* the
  // "I am a participant" signal, because only launch() sets it.
  const token = presentedFencingToken();
  if (token !== undefined) {
    const raw = log.append.bind(log);
    log.append = (type, payload, actor, opts = {}) => raw(type, payload, actor, { fencingToken: token, ...opts });
  }

  // A file is not a mission. `MissionCreated` is.
  //
  // Check BEFORE verifyChain: under keyed heads, wiping events.jsonl while
  // leaving a signed head.json would otherwise look like forgery (exit 8)
  // instead of absence (exit 1 / NO_MISSION) — which breaks hooks that treat
  // status failure as "no mission, allow tools".
  let events = null;
  try { events = log.read(); } catch { /* damage is reported by the chain check and by `stwin log` */ }
  if (Array.isArray(events)
    && (events.length === 0 || !events.some((e) => e.type === "MissionCreated"))) {
    die(NO_MISSION);
  }

  if (!tolerateDamage) {
    const chain = log.verifyChain();
    if (!chain.ok) {
      die(`the ledger failed its integrity check at seq ${chain.seq} — ${chain.reason}\n` +
          `  ${C.dim("nothing is authorised from a history that cannot prove itself.")}\n` +
          `  ${C.dim("read the damage:  stwin log")}\n` +
          (/head cache disagrees|unparseable record/.test(String(chain.reason))
            ? `  ${C.dim("if a crash or kill interrupted an append:  stwin repair --ledger-tail --dry-run")}\n` : "") +
          `  ${C.dim("a break is never repaired automatically — it freezes the mission.")}`,
          EXIT_FORGED);
    }
  }

  return log;
}

/**
 * The one sentence for "there is nothing to operate on here".
 *
 * One constant because two spellings drifted once already, and because every
 * refusal in this product has to end with the command that resolves it — B1b.
 * The second line exists because the ledger file being present while the mission
 * is absent is confusing enough to deserve naming.
 */
/**
 * What to run next, given the phase that refused you. B1b.
 *
 * `✗ blocked — mission is DRAFT, not EXECUTING` is true and useless. It is the
 * exact sentence that stopped an agent session on the author's machine for the
 * whole of a maintenance run: every Bash, Write and Edit call refused, and
 * nothing anywhere said what to do about it. Every other refusal in this
 * product ends with `run: stwin hooks install …`; this one ended with a
 * restatement of the rule it had just applied.
 *
 * A refusal that names no next action is a dead end, and a dead end inside an
 * unattended runtime is an abandoned night.
 *
 * Every command named here exists in `--help`. Naming one that does not would be
 * the same defect wearing a helpful tone.
 */
function nextForPhase(phase) {
  switch (phase) {
    case "DRAFT":
      return "the mission never left DRAFT, so nothing can be worked on: `stwin status` to see it, " +
             "then delete .stwin and `stwin start \"<goal>\"` again";
    case "WAITING_DECISION":
      return "answer it: `stwin decisions`, then `stwin decide <id> --approve`";
    case "COMPLETED":
    case "ABANDONED":
      return "this mission is over — `stwin start \"<goal>\"` begins another";
    case "QUARANTINED":
      return "an unknown effect is unresolved; a human decides: `stwin status` names it";
    case "RECOVERING":
      return "a previous participant is being reconciled; `stwin status`, then `stwin resume`";
    case "REPAIRING":
      // B1d, and B1b applied to it: the ONE command that moves a REPAIRING
      // mission is the declaration, and the hook admits only its bare shape.
      // Measured 2026-08-16 on a live mission in a path with spaces: the
      // participant prefixed `cd "…" && ` to every attempt — a chain, refused —
      // and concluded "catch-22" without ever trying the bare form, because
      // this refusal never named it.
      return "declare how this attempt differs, as ONE bare command — " +
             "`stwin repair --strategy \"<what you will do differently>\"` — " +
             "no `cd`, no `&&`, no redirection; the hook admits exactly that shape";
    case "VERIFYING":
    case "PLANNED":
      return "wait for the runtime to move it, or watch with `stwin status`";
    default:
      return "`stwin status` shows where the mission is and what it is waiting for";
  }
}

/**
 * What to fix, per failing planning guard. `F0-c`.
 *
 * The refusal printed ONE hint for every guard: `check contract.json: every
 * predicate needs \`run\` or a supported \`assert\``. A `budget-declared`
 * violation — `--budget-usd abc` — therefore sent the operator to inspect a file
 * that was fine. The failing guard was always named correctly; only the remedy
 * was wrong, which is the more expensive half: the name tells you nothing if you
 * do not already know the codebase, and the remedy tells you the wrong place.
 *
 * Recorded as uncovered by any test at the time it was found (`bin/stwin.js`
 * lines 245-247). It is covered now.
 */
// Every guard the lifecycle can raise, and what it actually wants.
//
// FOUND BY THE FIFTH ADVERSARIAL PASS: the default branch printed "the guard
// `work-happened` refused this mission — `stwin status` after a successful start
// shows what it checks", which names the guard twice and says nothing. A refusal
// whose words carry no information is the same dead end as no refusal at all,
// and this runtime's own rule is that a refusal must name the way out.
//
// `test/attack/every-guard-names-its-way-out.test.js` reads the guard table in
// src/lifecycle.js and fails if any entry here is missing, so the two cannot
// drift apart in silence the way the CLI and the brief once did.
const GUARD_REMEDIES = {
  "goal-present":        'the mission needs a goal: stwin start "<what should become true>"',
  "contract-executable": "check contract.json: every predicate needs `run` or a supported `assert` — `stwin init` writes a valid one",
  "policy-resolves":     "check stwin.policy.json: `rules` must be a list the engine can read; `stwin init` writes a valid one",
  "budget-declared":     "a budget dimension is missing or unreadable: re-run `stwin start` with a numeric --budget-usd / --budget-wall / --budget-irreversible / --budget-tokens",
  "lease-held":          "no live participant holds the write lease — `stwin resume` hands the mission to someone who can",
  "handover-acknowledged": "the joining participant has not passed the comprehension gate; `stwin resume` re-briefs it",
  "frontier-non-empty":  "there is nothing open to work on — the mission is already at its terminal state",
  "frontier-empty":      "obligations are still open; `stwin status` lists the frontier that must reach zero",
  "ambiguity-set-empty": "an effect is STARTED and unresolved — the runtime cannot say whether it landed; `stwin log --effects` names it",
  "ambiguity-resolved":  "an effect is STARTED and unresolved — the runtime cannot say whether it landed; `stwin log --effects` names it",
  "all-effects-resolved": "some effects are still UNKNOWN; `stwin log --effects` lists them and `stwin resume` re-probes",
  "verdict-pass":        "the contract does not pass on a clean checkout of HEAD — `stwin verify` shows which predicate failed",
  "verdict-fail":        "this route is only for work that FAILED its contract; a passing verdict has nothing to repair",
  "no-inconclusive":     "a predicate could not be measured, and INCONCLUSIVE is never promoted to PASS — `stwin verify` names it",
  "verifier-not-executor": "the actor may not grade its own work: run `stwin verify --as <someone other than the participant>`",
  "non-model-judged-predicate-passed": "no deterministically judged predicate passed — at least one must pass without a model's opinion (`stwin verify` lists each predicate and who judged it)",
  "crash-answered-by-work": "the participant died and nothing changed since — `stwin resume` hands the mission on rather than retrying blind",
  "work-happened":       "no governed tool call was recorded, so no effect was ever proposed — check that `stwin hooks install` wired this repo; do not propose effects by hand",
  "repairs-under-cap":   "the repair cap is spent; a human decides whether to raise maxRepairs in contract.json or stop",
  "distinct-strategy":   'a repair must differ observably from the last attempt: stwin repair --strategy "<what you will do differently>"',
  "budget-headroom":     "a budget dimension is exhausted — `stwin status` shows which, and raising it is a human decision",
  "participant-dead-or-lease-expired": "the participant is still alive; recovery is for a mission whose writer is gone",
  "unknown-effect-present": "no effect is UNKNOWN, so there is nothing here for a human to adjudicate",
  "human-resolution-present": "this needs a person: record the answer with an author and an answer before the mission can move",
  "abandon-reason-given": "a mission is abandoned only with a stated reason, and the ledger records it — pass the non-empty reason that says why it stopped",
  "decision-has-default-and-deadline": "a queued decision needs both a default and a deadline, or it can never answer itself",
  "decision-recorded":   "the decision needs an author and a choice: `stwin decide <id> --approve` records both",
  "revert-window-elapsed": "the revert window has not elapsed yet; the receipt names when it does",
};

function remedyForGuard(violation) {
  return GUARD_REMEDIES[violation] ||
    // No silent default that pretends to be advice. If a guard has no remedy
    // written, say so plainly rather than sending the reader somewhere useless.
    `the guard \`${violation}\` refused this mission, and no remedy has been written for it — ` +
    `\`stwin log\` has the event that recorded the refusal`;
}

const NO_MISSION =
  "no mission here — run `stwin start \"<goal>\"` first\n" +
  `  ${C.dim("if .stwin/events.jsonl exists and is empty, a start was interrupted before it recorded anything —")}\n` +
  `  ${C.dim("`stwin start` proceeds from there; nothing needs to be deleted")}`;
function die(msg, code = 1) { console.error(C.red("✗ ") + msg); process.exit(code); }

/** An env var that must be a positive number of milliseconds. `"12h"` is this
 *  codebase's own duration syntax everywhere else, so it WILL be typed here —
 *  and `Number("12h")` is NaN, which either crashed receipt() with a stack
 *  trace or issued a receipt whose revocation window was already closed.
 *  A refusal that names the variable beats both. */
function envMs(name, dflt) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return dflt;
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms <= 0)
    die(`${name} must be a positive number of milliseconds, got "${raw}" — ` +
        `durations like "12h" belong to --budget-wall, not here`);
  return ms;
}
/**
 * Ask git something, and treat "it could not answer" as an answer.
 *
 * The `catch` was already here; what was missing is that git writes its
 * complaint to *stderr*, which is inherited, so the failure it swallows still
 * reached the terminal. On a repository with no commits yet — the first thing a
 * new user has — `stwin init` and `stwin start` both printed
 *
 *     fatal: ambiguous argument 'HEAD': unknown revision or path not in the
 *     working tree.
 *     Use '--' to separate paths from revisions, like this:
 *     'git <command> [<revision>...] -- [<file>...]'
 *
 * in the middle of an otherwise clean first run, then exited 0 and behaved
 * correctly. A caller that has decided an error is survivable owns silencing
 * it; leaking it lets the user think something broke when nothing did.
 *
 * Found by an independent verifier on the same commit that claimed to have
 * de-crashed this exact path.
 */
function git(args) {
  try {
    return execFileSync("git", args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { return ""; }
}

/**
 * Parse a JSON *argument* — something a human typed at a shell prompt.
 *
 * `JSON.parse(argv[1])` with no argument produces `SyntaxError: "undefined" is
 * not valid JSON`, which is a true statement about a value the user never
 * supplied and tells them nothing. `stwin record` was worse: its usage check ran
 * *after* the parse, so the usage message it exists to print was unreachable.
 *
 * @param {string|undefined} raw @param {string} what @param {string} usage
 */
function parseJsonArg(raw, what, usage) {
  if (raw === undefined || raw === "") die(`${what} is required\n  ${C.dim(usage)}`);
  let v;
  try { v = JSON.parse(raw); }
  catch (err) {
    die(`${what} is not valid JSON\n  ${C.dim(err.message)}\n  ${C.dim(usage)}\n` +
        `  ${C.dim("shell tip: wrap it in single quotes so the shell leaves the braces alone.")}`);
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    die(`${what} must be a JSON object, got ${v === null ? "null" : Array.isArray(v) ? "an array" : typeof v}\n  ${C.dim(usage)}`);
  }
  return v;
}

/**
 * The value of `--flag`, refused when the flag is present with nothing after it.
 *
 * A trailing flag reads `argv[i + 1] === undefined`, and every call site then
 * carried that `undefined` somewhere it did not belong: `resolve(REPO,
 * undefined)` threw `ERR_INVALID_ARG_TYPE`, `(undefined).split(",")` threw, and
 * `--as` created a mission whose participant was literally `undefined`. Same
 * shape `--done-when` and `--max-uses` were already hardened against, applied to
 * the rest of them.
 */
function flagValue(argv, name, fallback = undefined, hint = null) {
  const i = argv.indexOf("--" + name);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith("--")) {
    die(`--${name} needs a value` + (hint ? `\n  ${C.dim(hint())}` : ""));
  }
  return v;
}

/** The participant ids this repository knows, for an error message.
 *
 *  Lazy and defensive: it is only built when a refusal is already happening, and
 *  a `participants.json` that cannot be read must not turn a helpful hint into a
 *  second crash on top of the first. */
function knownParticipants() {
  try { return "known: " + ParticipantRegistry.load(REPO).ids().join(", "); }
  catch { return "and `participants.json` cannot be read, so the known list is unavailable"; }
}

/**
 * Read a JSON config the way a CLI should: a missing file and a malformed one
 * are answers, not exceptions.
 *
 * Every config read in this file was a bare `JSON.parse(readFileSync(...))`, so
 * a first-time user following the quickstart got
 *
 *     node:fs:440
 *         return binding.readFileUtf8(path, stringToFlags(options.flag));
 *     Error: ENOENT: no such file or directory, open '<repo>/contract.json'
 *
 * from `stwin start` — a raw Node stack trace, on the second command in the
 * README, in a product whose pitch is that it refuses legibly. R7 says refuse
 * loudly rather than fail quietly; a stack trace is neither.
 *
 * @param {string} path @param {string} what  the noun used in the message
 */
function readConfig(path, what) {
  let raw;
  try { raw = readFileSync(path, "utf8"); }
  catch (err) {
    if (err.code === "ENOENT") {
      die(`no ${what} here — ${C.dim(path)} does not exist\n` +
          `  ${C.dim(`\`stwin init --done-when "<command that fails now and passes when done>"\` writes one.`)}`);
    }
    die(`cannot read the ${what} at ${C.dim(path)} — ${err.code || err.message}`);
  }
  try { return JSON.parse(raw); }
  catch (err) {
    die(`the ${what} at ${C.dim(path)} is not valid JSON\n` +
        `  ${C.dim(err.message)}\n` +
        `  ${C.dim("fix the file, or delete it and run `stwin init` again.")}`);
  }
}

/**
 * Can this be read as a contract at all?
 *
 * The policy has had `validateBundle` since S1/S2/P1. The contract had nothing,
 * and the asymmetry produced the worst defect in the CLI — see the call site in
 * `cmdStart`. Shape only: whether the predicates are *executable* is
 * `contract-executable`'s job, one layer down, and stays there.
 *
 * @returns {string[]} problems, empty when it can be read
 */
function validateContract(c) {
  const problems = [];
  if (c === null || typeof c !== "object" || Array.isArray(c)) {
    return [`a contract must be a JSON object, got ${c === null ? "null" : Array.isArray(c) ? "an array" : typeof c}`];
  }
  if (!Array.isArray(c.outcomes)) {
    problems.push(`"outcomes" must be an array, got ${c.outcomes === undefined ? "nothing" : JSON.stringify(c.outcomes)}`);
  } else {
    // Deliberately NOT rejecting an empty `outcomes` here. It iterates fine, so
    // it never caused the brick — and refusing it at this layer shadows a better
    // refusal downstream, which names the thing that is actually wrong with the
    // file. Shape is this function's job; whether the predicates are executable
    // is `contract-executable`'s (src/lifecycle.js), one layer down.
    //
    // WHAT THAT DOWNSTREAM REFUSAL SAYS, measured on a scratch repository
    // 2026-08-31 after the preflight was routed through the verifier registry:
    //
    //   ✗ mission cannot be planned — contract-executable
    //     check contract.json: every predicate needs `run` or a supported `assert`
    //
    // It used to say something else, and the something else was false. The
    // preflight called the oracle directly, the oracle answered PASS over an
    // empty `results` array, and `stwin start` printed "this contract is already
    // satisfied" above an EMPTY bullet list — `[].every` claiming a measurement
    // of zero outcomes, in the first path a new user walks. Routed, that PASS
    // cites nothing measured, the registry refuses it as INCONCLUSIVE, and the
    // refusal falls through to `contract-executable`, which is true about the
    // contract that was handed in. See the note above `contractSatisfiedAlready`.
    c.outcomes.forEach((o, i) => {
      if (o === null || typeof o !== "object" || Array.isArray(o)) {
        problems.push(`outcomes[${i}] must be an object, got ${o === null ? "null" : typeof o}`);
      } else if (typeof o.id !== "string" || !o.id) {
        problems.push(`outcomes[${i}] has no "id" — a predicate that cannot be named cannot be reported`);
      }
    });
  }
  for (const k of ["constraints", "invariants"]) {
    if (c[k] !== undefined && !Array.isArray(c[k])) problems.push(`"${k}" must be an array when present`);
  }
  // SEC-10: an `expect` the verifier cannot grade is refused here, before a
  // mission exists, rather than discovered as INCONCLUSIVE at verify time.
  problems.push(...contractExpectProblems(c));
  return problems;
}

/** Guard context, rebuilt from the ledger each time. Never cached — a stale
 *  context is how a guard silently starts approving what it should refuse. */
function ctxFor(log, extra = {}) {
  const s = fold(log.read());
  return { state: s, frontier: frontier(s), ...extra };
}

/** Record handover acknowledgment before write capability — NOT a comprehension gate.
 *  The participant is not examined; the supervisor records what was in the brief.
 *  See README "The comprehension gate does not gate" and REJECTED.md. */
function runGate(log, participant, answerFn) {
  const s = fold(log.read());
  const qs = gateQuestions(s);
  const answers = qs.map((q, i) => (answerFn ? answerFn(q, i) : q.accept[0]));
  const graded = gradeGate(qs, answers);
  log.append("ComprehensionGateResult", {
    participant,
    questions: qs.length,
    passed: graded.passed,
    graded: graded.graded,
    answeredBy: answerFn ? "human" : "supervisor",
    vacuous: graded.vacuous,
  });
  return { graded, questions: qs };
}

/**
 * WHAT A REFUSED REGISTRY DECISION LOOKS LIKE TO A CALLER THAT KEEPS A LEDGER.
 *
 * `stwin verify` and `stwin complete` below both ask the registry for a decision
 * on `code.contract.v1`. On every path the registry did not refuse, it hands
 * back `d.result` — the object src/verify.js itself returned, unabridged, with
 * `results`, `checkout`, `uncommitted`, `uncommittedTests`, `setup`,
 * `foreignProvenance` and `note` all still on it. That is what `verdictEvent()`
 * persists by name, so those paths write byte-identical ledger entries to what
 * the direct calls wrote before the routing.
 *
 * `d.result` is absent only where the registry itself refused the answer rather
 * than the verifier producing one — a verdict word outside the closed four, a
 * confidence that is not a number in 0..1, a PASS or FAIL citing nothing that
 * was measured. There is no `verify()` verdict to carry on those paths, so one
 * is rendered here, in `verify()`'s own shape, with the registry's reason on it.
 *
 * Written once, for the same reason src/supervise.js writes its copy once: two
 * spellings of "the oracle did not answer" is two spellings that drift, and the
 * asymmetry between two spellings of the SAME verification was the defect
 * documented above `attemptCompletion()` there. This is byte-for-byte the shape
 * `Supervisor.verificationOf()` falls back to, deliberately — a ledger should
 * not be able to tell which caller was holding the refusal.
 *
 * `uncommitted` and `uncommittedTests` are deliberately not set. `verdictEvent()`
 * already writes `?? null` for both, and the distinction it preserves matters:
 * null means "could not be measured", absent means "this verdict predates the
 * field". Nothing was measured here, so neither is claimed.
 *
 * WHICH OF THE THREE CALLERS ACTUALLY REACHES IT, stated rather than left to be
 * found, because two of the three do not and a reader cannot tell by looking.
 *
 * `stwin verify` and `stwin complete` do NOT. For them this is a FLOOR — the
 * identical floor `Supervisor.verificationOf()` stands on, and documented there
 * for the identical reason. The registry's live refusal is a PASS that cites
 * nothing measured, which needs a contract declaring no predicate, and
 * `contract-executable` (src/lifecycle.js) refuses such a contract at
 * DRAFT → PLANNED — four states before either command can run.
 *
 * `stwin start`'s preflight DOES, and it is the reason that guard is reachable
 * at all: the preflight runs BEFORE DRAFT → PLANNED, so it is the one caller
 * that sees a no-predicate contract. `stwin start` on `{"outcomes": []}` lands
 * here, on every run, and the INCONCLUSIVE rendered below is what stops the
 * preflight claiming the contract was already satisfied. Measured on a scratch
 * repository 2026-08-31; see the note above `contractSatisfiedAlready`.
 *
 * That verdict is never appended. The preflight runs before the mission exists
 * and reads only `verdict`, so this shape is used here as a value and not as a
 * ledger entry — which is exactly why it must keep matching what the other two
 * callers persist. A ledger should not be able to tell which caller was holding
 * the refusal, and neither should a reader of this function.
 *
 * A THROWN verifier does not come through here at all, which is worth saying
 * because it is the case these two callers were routed FOR: the registry
 * renders that one itself, in src/verifiers/code-contract.js, with a `result`
 * attached — which is why both commands now write a verdict where they used to
 * write a stack trace.
 *
 * @param {{verdict: string, reason: string}} d  a registry decision with no `result`
 * @param {string} who  the verifier on record, read back by `verifier-not-executor`
 * @returns {object} a verify()-shaped verdict
 */
function refusedVerdict(d, who) {
  return {
    verdict: d.verdict,
    results: [{ id: "verifier", status: d.verdict, judged: "deterministic", detail: d.reason }],
    note: `refused: ${d.reason}`,
    verifier: who,
  };
}

/**
 * Is this contract true before anyone has done anything?
 *
 * Evaluated once, at `start`, against a clean checkout of HEAD — the same
 * measurement the independent verifier will take at the end, so a mission is
 * refused on exactly the evidence that would later have completed it.
 *
 * `executor` is deliberately left undefined: the independence check inside
 * `verify()` only fires when both an executor and a verifier are named, and at
 * second zero there is no executor. Nothing is appended to the ledger here —
 * this runs before the mission exists.
 *
 * Fails *open*, and says so. If a clean checkout cannot be taken — a repository
 * with no commits yet, or no git at all — the contract cannot be evaluated and
 * the mission is allowed. Refusing on a guess would block legitimate work, and
 * an unprovable vacuity is not a proven one.
 *
 * ── THE THIRD AND LAST SITE TO CROSS ONTO THE REGISTRY, AND WHAT IT BOUGHT ──
 *
 * `stwin verify` and `stwin complete` below both ask the registry for a decision
 * on `code.contract.v1`. This one used to call the oracle in src/verify.js
 * directly, and the difference was not academic.
 *
 * The oracle computes its verdict as
 * `failed > 0 ? FAIL : inconclusive > 0 ? INCONCLUSIVE : PASS` over `results`,
 * which is **PASS over an empty array** — the `[].every` scar. So on a contract
 * with `"outcomes": []` this function answered `satisfied: true` with
 * `passing: []`, and `cmdStart` printed "every outcome passed before any
 * participant was launched" above an EMPTY bullet list: a claim about zero
 * outcomes, in the first path a new user walks. It was the third instance of
 * that shape closed in this codebase in one day — the other two were the oracle
 * returning PASS over empty `results`, and the registry accepting a PASS with
 * `evidence: []` — and the only one of the three that spoke to a person.
 *
 * Through the registry that PASS cites nothing measured, comes back INCONCLUSIVE
 * (`refusedVerdict` above renders it), `satisfied` is false, and the mission is
 * refused thirty lines further down by `contract-executable` (src/lifecycle.js),
 * which requires a predicate to exist and says the true thing:
 *
 *   ✗ mission cannot be planned — contract-executable
 *     check contract.json: every predicate needs `run` or a supported `assert`
 *
 * Measured on a scratch repository 2026-08-31, before and after: same exit 1,
 * same absent `.stwin`, same `stwin status` afterwards. Only the sentence moved.
 *
 * THE ROLLBACK IS NOW LOAD-BEARING, which it was not before. The old refusal
 * fired here, above `MissionCreated`; the new one fires below it, so `.stwin`
 * is created and then taken back by the `exit` handler in `cmdStart` (14-a). A
 * rollback that half-worked leaves a repository every later command crashes on,
 * and "refused" and "bricked" look identical from the outside — which is why
 * test/attack/the-front-door-refuses-instead-of-crashing.test.js asserts that
 * `stwin status` still answers `no mission here` on the empty-outcomes case.
 * That assertion was free before this change and is not free now.
 *
 * NOT A SHARED HELPER, deliberately. The registry call below is spelled out at
 * this site, with its own `verifier:` and its own `baseRev:`, exactly as the two
 * commands below spell out theirs. `preflight: true` is the one flag in this
 * codebase that turns the independence rule off, and
 * test/attack/independence-was-satisfied-by-saying-nothing.test.js pins it by
 * reading the call it sits on: passed through a helper it could no longer be
 * seen landing on `start-check`, and an exemption nobody can trace is one
 * nobody is checking. Collapsing these three sites would also break the
 * per-site `toolchainBaseline` accounting in test/wiring.test.js, which tells
 * them apart by their `verifier:` argument. Three near-identical calls is the
 * price of three separately checkable exemptions.
 *
 * @returns {{satisfied: boolean, passing: object[], unchecked?: string}}
 */
function contractSatisfiedAlready(contract, repo, baseRev) {
  // Written long-hand, not as the `baseRev` shorthand: the wiring guard in
  // test/wiring.test.js matches the literal `baseRev:` at every contract-verifying
  // call site, and a guard that is strict about form is the one that survives.
  // `preflight: true` STATES the absence rather than leaving it to be inferred.
  // At second zero there is no executor, and that is a fact about the moment,
  // not an omission by the caller — the oracle now refuses an unnamed executor
  // under `independence: "required"` precisely because an omission used to be
  // indistinguishable from an actor declining to say who it was.
  const d = decideSync("code.contract.v1", {
    contract: contract, repo: repo, verifier: "start-check", baseRev: baseRev, preflight: true,
  });

  // Fails OPEN, and says so — the property this function had before the routing
  // and must not lose. A clean checkout that cannot be taken (a repository with
  // no commits yet, no git at all, a full TMPDIR) used to arrive here as a
  // thrown exception and now arrives as a refusal with no `result` on it. Both
  // mean the same thing — nothing was measured — and both must answer
  // `satisfied: false`, because refusing a mission on a guess would block
  // legitimate work and an unprovable vacuity is not a proven one. The registry
  // never throws for that case, so there is no `try` left to write.
  const r = d.result ?? refusedVerdict(d, "start-check");
  const out = { satisfied: r.verdict === "PASS", passing: r.results.filter((x) => x.status === "PASS") };
  // The start-check has just run the contract's own commands, and what their
  // runners reported they executed IS the exam's executed baseline — the only
  // witness to obligations that exist at runtime (a data table, a skipped
  // `describe`). Free evidence, previously discarded. See src/spec.js.
  if (r.executed) out.executed = r.executed;
  if (!d.result) out.unchecked = d.reason;
  return out;
}

/* A SETTLED LEDGER IS ARCHIVED, NOT DELETED. `cmdStart` uses these.
 *
 * The phases are the ones `src/lifecycle.js` calls SETTLED — nothing moves a
 * mission out of them — so nothing still running can lose its ledger here.
 * QUARANTINED is deliberately absent: it is waiting on a human, not finished.
 *
 * What moves is the mission's own record: the ledger, its head, and a cancel
 * request addressed to it (left behind, it would stop the NEXT mission's first
 * run). What stays is everything that governs the repository rather than one
 * mission — `.stwin/hooks/` above all, because the installed hook reads it on
 * every tool call, and deleting it is what turned "delete .stwin" into a
 * repository whose every Write is refused.
 *
 * THE ARCHIVE CANNOT BE COMMITTED. It goes to `<git-dir>/stwin/archives/
 * <phase>-<id>-<ts>/` — inside the repository, OUTSIDE its working tree. An
 * archive beside `.stwin` in the tree was
 * swept by the next `git add -A` into the next mission's commits, so the new
 * mission's diff, its report's hunks, and every `changes_under` predicate
 * counted the previous mission's ledger as this mission's work.
 * `.stwin.<phase>-…` is not covered by the `.stwin/` line `init` writes.
 *
 * With no git directory, or one that will not take the directory (a rename
 * across filesystems, a path that is not a directory), it falls back to the
 * old in-tree name `.stwin.<phase>-<id>-<ts>/` with a `.gitignore` of `*`
 * inside it, so the fallback ignores itself whether or not the repository's
 * own `.gitignore` says anything.
 *
 * The archive is not in `PROTECTED` (`hooks/lib.mjs`); that list is the
 * founder's, and the gap is recorded for their rather than edited here. */
const SETTLED_LEDGER_PHASES = new Set(["COMPLETED", "ABANDONED", "ARCHIVED"]);
const ARCHIVED_LEDGER_FILES = ["events.jsonl", "head.json", "cancel.json"];

function settledLedgerArchiveRoot() {
  const gitDir = git(["rev-parse", "--absolute-git-dir"]);
  return gitDir ? join(gitDir, "stwin", "archives") : null;
}

function freeName(parent, base) {
  let name = base;
  for (let n = 2; existsSync(join(parent, name)); n++) name = `${base}-${n}`;
  return name;
}

function moveLedgerInto(dir) {
  const moved = [];
  try {
    for (const f of ARCHIVED_LEDGER_FILES) {
      if (!existsSync(join(HOME, f))) continue;
      renameSync(join(HOME, f), join(dir, f));
      moved.push(f);
    }
    return { moved, ok: true };
  } catch {
    // Put back whatever already moved, so the fallback starts from the ledger
    // exactly as it was.
    for (const f of moved) { try { renameSync(join(dir, f), join(HOME, f)); } catch { /* left in the archive */ } }
    return { moved: [], ok: false };
  }
}

function archiveSettledLedger({ phase, id }) {
  const safeId = String(id || "unknown").replace(/[^\w.-]/g, "").slice(0, 40);
  const ts = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const base = `${String(phase).toLowerCase()}-${safeId}-${ts}`;

  const root = settledLedgerArchiveRoot();
  if (root) {
    let dir = null;
    try {
      mkdirSync(root, { recursive: true });
      dir = join(root, freeName(root, base));
      mkdirSync(dir);
    } catch { dir = null; }
    if (dir) {
      const r = moveLedgerInto(dir);
      if (r.ok) return { name: dir, dir, moved: r.moved, inTree: false };
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* empty, harmless */ }
    }
  }

  // The fallback: in the tree, ignoring itself before anything moves into it.
  const name = freeName(REPO, `.stwin.${base}`);
  const dir = join(REPO, name);
  mkdirSync(dir);
  writeFileSync(join(dir, ".gitignore"), "# a settled mission's ledger, archived by `stwin start` — never committed\n*\n");
  const r = moveLedgerInto(dir);
  if (!r.ok) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* nothing moved */ }
    die(`the previous mission's ledger could not be archived, so it was left where it is (${phase}, ${id}); \`stwin status\` shows it`);
  }
  return { name: dir, dir, moved: r.moved, inTree: true };
}

/** Undo `archiveSettledLedger` when the new mission was refused after it ran. */
function restoreSettledLedger({ dir, moved }) {
  try {
    for (const f of ARCHIVED_LEDGER_FILES) rmSync(join(HOME, f), { force: true });
    for (const f of moved) renameSync(join(dir, f), join(HOME, f));
    rmSync(dir, { recursive: true, force: true });
  } catch { /* the archive is still on disk under its own name; nothing is lost */ }
}

// ─────────────────────────────────────────────────────────────── start ──
function cmdStart(argv) {
  const goal = argv[0];
  if (!goal) die("usage: stwin start \"<goal>\" [--contract f] [--policy f] [--as participant]");
  const flag = (n, d) => { const i = argv.indexOf("--" + n); return i >= 0 ? argv[i + 1] : d; };

  // Validated before anything reads them. A flag typed last on the line yields
  // `undefined`, and each of these carried it somewhere it did not belong:
  // `resolve(REPO, undefined)` threw ERR_INVALID_ARG_TYPE, `(undefined).split`
  // threw, and `--as` created a mission whose participant was literally
  // `undefined` and exited 0. This loop must stay above the reads below — the
  // first version sat further down and `--contract` still crashed.
  flagValue(argv, "as", undefined, knownParticipants);
  for (const f of ["contract", "policy", "envs", "budget-usd", "budget-wall", "budget-irreversible", "budget-tokens"]) {
    flagValue(argv, f);
  }

  // Nothing is created until both files have been read and understood.
  //
  // `mkdirSync(HOME)` and `new Log(HOME)` used to run here, three lines before
  // the first `readFileSync`. So `stwin start` on a repo with no `contract.json`
  // — which is exactly what a *refused* `stwin init` leaves behind, making this
  // the first command in the quickstart that can hit it — threw a raw ENOENT
  // *after* creating `.stwin/` with an empty ledger. `stwin status` then
  // reported a phantom mission (`◆ null   DRAFT`) and exited **0**.
  //
  // Existence is checked without creating anything, so a refusal leaves the
  // directory exactly as it found it.
  //
  // A SETTLED mission is not "a mission that exists here" — it is yesterday's
  // evidence. `nextForPhase("COMPLETED")` has always told the operator that
  // `stwin start "<goal>"` begins another, and this line answered every
  // non-empty ledger with a refusal whose only way out (`delete .stwin`)
  // destroys the verified ledger AND the installed hooks under `.stwin/hooks/`,
  // which then block every Write until reinstalled. So a settled ledger is
  // noted here and archived further down — at the same moment the new mission
  // becomes certain, so a start refused by anything below still leaves the old
  // ledger exactly where it was. An unsettled one refuses, word for word as
  // before (pinned by test/attack/a-refused-start-leaves-nothing-behind.test.js
  // and test/attack/the-front-door-refuses-instead-of-crashing.test.js).
  let settledLedger = null;
  if (existsSync(join(HOME, "events.jsonl"))) {
    const prior = new Log(HOME).read();
    if (prior.length) {
      let prev = null;
      try { prev = fold(prior); } catch { /* an unfoldable ledger is never settled */ }
      if (!prev || !SETTLED_LEDGER_PHASES.has(prev.phase)) {
        // The way out this names used to stop at "delete .stwin", and deleting
        // the .stwin/ directory takes .stwin/hooks/ with it: the next mission then starts
        // ungoverned and its first `stwin run` is refused for missing hooks. The
        // prefix is pinned (test/attack/a-refused-start-leaves-nothing-behind,
        // test/a-finished-mission-makes-room-for-the-next); the rest is the cost.
        die("a mission already exists here — `stwin status` or delete .stwin\n" +
            "  deleting the .stwin/ directory also deletes .stwin/hooks/, so re-run `stwin hooks install` after `stwin start`");
      }
      settledLedger = { phase: prev.phase, id: prev.id };
    }
  }

  let contract = readConfig(resolve(REPO, flag("contract", "contract.json")), "contract");
  const policy = readConfig(resolve(REPO, flag("policy", "stwin.policy.json")), "policy");

  // A contract the runtime cannot read is refused here, before anything is
  // written. `validateBundle` has done this for the *policy* since S1/S2/P1;
  // the contract had no equivalent, and that asymmetry was the worst defect in
  // the CLI: `{"outcomes":{"a":1}}` crashed `frontier()` with
  // `s.contract.outcomes is not iterable` — but only *after* `MissionCreated`
  // was appended, and `ctxFor(log)` is evaluated as an argument to
  // `transition()`, so the guard that would have caught it never ran.
  //
  // The result was a permanently bricked repository: `status`, `verify`,
  // `complete`, `run` and `resume` all crash on the same unfoldable ledger, and
  // `start` refuses because a mission already exists. The only remedy was
  // `rm -rf .stwin`, and the error blamed a mission the user never created.
  const badContract = validateContract(contract);
  if (badContract.length) {
    die(`${flag("contract", "contract.json")} cannot be used as a contract\n` +
        badContract.map((x) => `  ${C.dim("· " + x)}`).join("\n") + "\n" +
        `  ${C.dim("a contract the runtime cannot read cannot define done.")}`);
  }

  // A bundle that cannot mean what it says is refused at the door, before
  // `MissionCreated` is appended — the same shape as refusing a contract that is
  // already satisfied. `policy-resolves` (src/lifecycle.js) only checks that
  // `rules` is an array, so a rule with `match:` instead of `when:`, or a
  // mis-cased `decision`, was accepted here and discovered at the first
  // `effect propose` — mid-mission, as an uncaught TypeError or as an
  // authorisation the policy was written to deny. See S1, S2, P1.
  const badPolicy = validateBundle(policy);
  if (badPolicy.length) {
    die(`${flag("policy", "stwin.policy.json")} cannot be used as a policy\n` +
        badPolicy.map((x) => `  ${C.dim("· " + x)}`).join("\n") + "\n" +
        `  ${C.dim("a rule the engine cannot read does not fail — it silently stops guarding.")}`);
  }
  const id = "mi_" + Date.now().toString(36).toUpperCase();
  // `--as` as the final argument reads `argv[i + 1] === undefined`, and the
  // mission was created with participant literally `undefined`: exit 0, and
  // `stwin status` rendering `participant   undefined`. The same missing-value
  // shape `--done-when` was already hardened against in `cmdInit`.
  /* THE DEFAULT MUST BE A PARTICIPANT THAT EXISTS.
   *
   * It was `claude-opus-5` — a MODEL name, and not the id of any registered
   * adapter. `stwin run` resolves the mission's recorded participant against
   * the registry and REFUSES an unknown one, which is correct and hard-won:
   * `failover-is-validated` 1-e records that a bare run once coerced to
   * `script` and reported "COMPLETE · VERIFIED in six seconds" over work no
   * model had done. The refusal was right. The default could never satisfy it.
   *
   * MEASURED 2026-09-18 on a scratch repository, following the founder's own
   * path with no flags: `stwin init` → `stwin start "<goal>"` → `stwin run`
   *   ✗ unknown participant claude-opus-5
   * Every harness in this repository passes `--failover` explicitly, which is
   * why the default path's failure had never been executed.
   *
   * `claude-code` is the adapter for the tool the product ships with, and the
   * same executor the control plane defaults a hire to (`cli://claude-code`).
   * `the-default-participant-is-one-that-exists` pins it against the registry
   * so a rename cannot quietly restore this. */
  const participant = flag("as", "claude-code");

  let budget;
  try {
    budget = declareBudget({
      usd: flag("budget-usd"), wallClock: flag("budget-wall"),
      irreversibleEffects: flag("budget-irreversible"),
      tokens: flag("budget-tokens"),
      repos: [REPO.split("/").pop()], envs: (flag("envs", "staging")).split(","),
    });
  } catch (e) {
    // parseDuration throws on `--budget-wall abc`. A stack trace here reads
    // as a crash; the operator typed a bad budget and deserves a refusal.
    die(`a budget dimension is unreadable — ${e.message}\n` +
        `  ${C.dim("usage: stwin start \"goal\" --budget-wall <8h|30m|…>")}`);
  }

  const baseRev = git(["rev-parse", "HEAD"]) || null;

  // A contract that is already true cannot be made true by working, so the
  // mission has exactly one possible ending: COMPLETE, verified, with nothing
  // done. Refuse it at the door.
  //
  // This is the root of the class `1-b`/`1-c`/`1-d` are symptoms of. Gate Zero's
  // finding 1 was a mission that completed although every turn failed; the
  // reason the contract still passed is that `stwin init` writes "your existing
  // tests pass", which is true at second zero for any healthy repository. Every
  // downstream guard was arguing about who was allowed to finish a mission that
  // was never falsifiable in the first place.
  //
  // Deliberately the same shape as refusing a contract with no executable
  // predicate (the `contract-executable` guard, a few lines below): a mission
  // that cannot fail and a mission that cannot be checked are both rejected
  // before any work begins rather than at the finish line, and for the same
  // reason — discovering it at hour eight costs a night.
  //
  // Refused *before* `MissionCreated` is appended. A refusal that has already
  // written the mission is open finding 14-a, which bricks the repository.
  //
  // ── EXCEPT the one shape this runtime SYNTHESISES, 2026-09-17. ──────────
  // A contract that is exactly what `stwin init` infers — the whole suite,
  // nothing a founder supplied — and is green is not misspecified by anyone;
  // it is unspecified. `synthesizeWork` (src/init.js) turns it into the shape
  // that IS falsifiable on a green repository: the suite as the regression
  // invariant plus a `work` outcome that is false until the tree changes. The
  // same question is then asked AGAIN of the synthesised contract, and it must
  // answer "not satisfied" or this command still refuses — a synthesis that
  // could be satisfied at second zero would be the original defect wearing a
  // new id. contract.json is rewritten so the file on disk is the contract on
  // the ledger. A founder's `done-when` never reaches this branch:
  // `isInferredOnly` is false the moment one exists.
  let contract_ = contract;
  let already = contractSatisfiedAlready(contract_, REPO, baseRev);
  if (already.satisfied && isInferredOnly(contract_)) {
    contract_ = synthesizeWork(contract_);
    const again = contractSatisfiedAlready(contract_, REPO, baseRev);
    if (again.satisfied) {
      die(`the synthesised contract is already satisfied — refusing rather than starting a mission that can finish with nothing done\n` +
          again.passing.map((r) => `  ${C.dim("✓ " + r.id + "   " + (r.detail || ""))}`).join("\n"));
    }
    const contractPath = resolve(REPO, flag("contract", "contract.json"));
    writeFileSync(contractPath, JSON.stringify(contract_, null, 2) + "\n");
    console.log(`  ${C.yellow("every inferred predicate already passes and no done-when was supplied")}`);
    console.log(`  ${C.dim(`synthesised ${contract_.synthesized}: \`tests\` is the regression invariant, \`work\` is false until the tree changes`)}`);
    console.log(`  ${C.dim(`rewrote ${flag("contract", "contract.json")} — the founder grades the change`)}`);
    already = again;
  }
  if (already.satisfied) {
    die(`this contract is already satisfied — the mission is misspecified\n` +
        already.passing.map((r) => `  ${C.dim("✓ " + r.id + "   " + (r.detail || ""))}`).join("\n") + "\n" +
        `  ${C.dim("every outcome passed before any participant was launched, so no work can change the verdict.")}\n` +
        `  ${C.dim("name something that is false right now and that the work will make true.")}`);
  }
  contract = contract_;

  // Everything that could refuse has refused. Only now does anything exist on
  // disk — the ledger directory is created at the first moment a mission is
  // certain, not at the top of the function where a later crash left a phantom.
  // …and if it turns out NOT to be certain, it is taken back. 14-a.
  //
  // The comment above was true of every refusal before this line and false of
  // the one twelve lines below it: `MissionCreated` is appended, then
  // `DRAFT → PLANNED` runs its guards, and a guard violation left a mission
  // nothing can ever work on. One typo reached it —
  // `stwin start "g" --budget-usd abc` — and from then on every start in that
  // repository answered `a mission already exists here`.
  //
  // With a hook installed it is worse than a stuck repository: a DRAFT mission
  // refuses every Bash, Write and Edit call (B1), and the way out the refusal
  // prints is itself a Bash call. The repository becomes unreachable from
  // inside, which is how an agent session on this machine spent a run locked out.
  //
  // Registered on `exit` rather than wrapped in a `try`, because the refusals
  // here go through `die()`, which calls `process.exit` — an exception handler
  // never sees them. `rmSync` is synchronous, so an exit handler is allowed to
  // do this work.
  //
  // `createdHome` is the whole safety of it: a rollback may only remove a
  // directory this command made. A `.stwin` that was already there belongs to a
  // mission that is not ours, and `stwin start` has already refused to touch it.
  const createdHome = !existsSync(HOME);
  let missionSettled = false;
  // The settled ledger noted at the top moves aside now, and only now: every
  // refusal above has had its chance. If the new mission is then refused at its
  // planning guard, the exit handler below takes the new ledger back and puts
  // the old one where it was — the 14-a property, extended to the archive.
  const archived = settledLedger ? archiveSettledLedger(settledLedger) : null;
  process.on("exit", () => {
    if (!missionSettled && createdHome) {
      try { rmSync(HOME, { recursive: true, force: true }); } catch { /* nothing to take back */ }
    }
    if (!missionSettled && archived) restoreSettledLedger(archived);
  });

  mkdirSync(HOME, { recursive: true });
  const log = new Log(HOME);

  // The executed half of the exam, frozen beside the contract that names it —
  // the one moment the runtime is certain no participant has run. It is the
  // output of a run that will never happen again, so unlike the lexical half
  // (read from `baseRev` at verify time) it has to be kept. Budgeted against
  // the ledger's record ceiling: past it the names are dropped and the
  // runner's tally is kept, and the record says so (src/spec.js).
  const created = { id, goal, contract, policy, budget, baseRev, constraints: contract.constraints || [] };
  const room = LEDGER_TAIL_WINDOW - 2048 - JSON.stringify(created).length;
  const executed = executedBaseline(already.executed, room);
  // A2 (2026-12-18): the machine-owned graders' content, recorded at the same
  // moment and for the same reason — no participant has run yet. verify()
  // refuses a grader whose directory no longer matches (src/exam.js graderForm).
  // Read from the operator's own STWIN_GRADER_ROOTS, as verify() reads it.
  const graderDigests = graderDigestsAt(
    [...(contract.invariants || []), ...(contract.outcomes || []), ...(contract.constraints || [])],
    String(process.env.STWIN_GRADER_ROOTS ?? "").split(delimiter).map((x) => x.trim()).filter((x) => x && isAbsolute(x)));
  const specRec = { ...(executed ? { executed } : {}), ...(graderDigests ? { graders: graderDigests } : {}) };
  log.append("MissionCreated", Object.keys(specRec).length ? { ...created, spec: specRec } : created, "human");

  // DRAFT → PLANNED freezes the contract. An unexecutable predicate is caught
  // here, at second zero, rather than surfacing as INCONCLUSIVE after a night
  // of work has already been done against it.
  try {
    transition(log, "DRAFT", "PLANNED", ctxFor(log), "human");
  } catch (err) {
    if (!(err instanceof GuardViolation)) throw err;
    die(`mission cannot be planned — ${err.violations.join(", ")}\n` +
        err.violations.map((v) => `  ${C.dim(remedyForGuard(v))}`).join("\n"));
  }

  log.append("LeaseAcquired", { participant, fencingToken: 1 });
  runGate(log, participant);
  transition(log, "PLANNED", "EXECUTING", ctxFor(log), "human");
  // The mission is real now: it reached the phase it exists to be in. Anything
  // that fails after this point is a mission with a history, and a history is
  // never deleted — it is recovered from.
  missionSettled = true;
  if (archived) {
    console.log(C.dim(`  the previous mission (${settledLedger.phase}, ${settledLedger.id}) was archived, not deleted: ${archived.name}/`));
  }

  console.log(`\n${C.cyan("◆")} ${C.bold(id)}   EXECUTING   ● 0h 00m unattended`);
  console.log(`  ${goal}\n`);
  console.log(C.dim(`  can't:  ${(policy.rules || []).filter((r) => r.decision === "DENY").map((r) => r.id).join(" · ")}`));
  console.log(C.dim(`  stops:  $${budget.usd} · ${Math.round(budget.wallClockMs / 3600000)}h · ${budget.irreversibleEffects} irreversible effects · contract unmet after ${contract.maxRepairs ?? 3} repairs`));
  console.log(C.dim(`  wakes you: only if it genuinely can't tell what happened\n`));
}

// ────────────────────────────────────────────────────────────── status ──
function cmdStatus() {
  const log = openLog();
  const s = fold(log.read());
  const open = frontier(s);
  const chain = log.verifyChain();
  const eff = [...s.effects.values()];

  const dot = s.phase === "COMPLETED" ? C.green("●") : s.phase === "QUARANTINED" ? C.red("●") : C.yellow("●");
  console.log(`\n${C.cyan("◆")} ${C.bold(s.id)}   ${s.phase}   ${dot}  ${fmtDuration(s.unattendedMs)} unattended`);
  console.log(`  ${s.goal}\n`);
  console.log(`  participant   ${s.participant}${s.participantAlive ? "" : C.red(" · DEAD")}`);
  // Every terminal outcome an effect can have gets a slot, and the ones that
  // mean something went wrong are shown in colour and only when they are
  // nonzero — so a clean run reads exactly as it always did.
  //
  // This line had no slot for FAILED at all. On the first live model run
  // (2026-08-05) the ledger held six resolutions — four COMMITTED and two
  // FAILED — and `stwin status` printed "4 committed · 0 unknown · 0 denied".
  // The two failures were not summarised anywhere; the only way to see them was
  // to read events.jsonl by hand. A morning summary that silently drops the bad
  // news is worse than no summary, because it is trusted.
  //
  // (Both of those FAILEDs were themselves the probe defect fixed in
  // src/effects.js — but a display that cannot show a failure would have hidden
  // a real one just as completely.)
  const n = (st) => eff.filter((e) => e.status === st).length;
  const parts = [`${n("COMMITTED")} committed`];
  if (n("FAILED")) parts.push(C.red(`${n("FAILED")} failed`));
  if (n("UNKNOWN")) parts.push(C.yellow(`${n("UNKNOWN")} unknown`));
  else parts.push("0 unknown");
  parts.push(`${s.denials.length} denied`);
  console.log(`  effects       ${parts.join(" · ")}`);
  console.log(`  log           ${chain.ok ? C.green(`intact, ${chain.events} events`) : C.red("BROKEN — " + chain.reason)}`);
  console.log(`  budget        ${budgetFmt(s)}`);
  console.log(`  frontier      ${open.length} open`);
  for (const o of open) console.log(C.dim(`                  ${o.kind}: ${o.id} — ${o.detail}`));
  console.log(`\n  human input consumed:   ${C.bold(s.lastAttendedAt ? fmtDuration(Date.now() - new Date(s.lastAttendedAt)) + " ago" : "none")}\n`);

  // A ledger in git will be cloned, go stale, and be read as evidence by a
  // mission that is not this one. Measured: exactly that overturned a true
  // requirement. Reported rather than refused — the harm lands on the next
  // reader, not on this mission.
  if (ledgerIsTracked(REPO)) console.log(`  ${C.yellow("⚠ " + trackedLedgerWarning())}\n`);
}

// ────────────────────────────────────────────────── effect (verb: DENY) ──
function cmdEffect(argv) {
  const sub = argv[0];
  const log = openLog();
  const s = fold(log.read());

  if (sub === "propose") {
    // Only a mission that is EXECUTING may touch the world. In particular a
    // mission that is RECOVERING must not: the previous participant may still
    // be alive enough to try, and its writes are exactly what we are busy
    // reconciling.
    if (s.phase !== "EXECUTING") {
      console.error(C.red("✗ blocked") + ` — mission is ${s.phase}, not EXECUTING`);
      console.error(C.dim(`  no effect is authorised outside EXECUTING`));
      console.error(C.dim(`  ${nextForPhase(s.phase)}`));
      process.exit(3);
    }

    const spec = parseJsonArg(argv[1], "the effect spec",
      `usage: stwin effect propose '{\"kind\":\"file.write\",\"target\":{\"path\":\"…\"},\"idempotencyKey\":\"…\"}'`);
    // Without a key, every effect of this kind hashes to one identity. Refuse
    // rather than mint a shared one: an id that names two different effects makes
    // the ledger unable to answer what happened to either.
    if (!spec.idempotencyKey) {
      die("effect propose needs an idempotencyKey — without one every effect of a kind shares an identity\n" +
          `  ${C.dim('e.g. {"kind":"' + (spec.kind || "file.write") + '", "target":{…}, "idempotencyKey":"<unique-per-effect>"}')}`);
    }
    const id = effectId(spec.kind, spec.idempotencyKey, spec.target);

    // An identity names one effect, once. `5-c`: `reversibility` is outside the
    // identity, so re-proposing the same kind/key/target with a different one
    // hashed the same id and restarted the effect's lifecycle — overwriting a
    // `STARTED` write, minting a second capability for it, and (once policy
    // denied the second proposal) recording the live effect as `DENIED`. The
    // ambiguity set then emptied while the write was still outstanding.
    //
    // Refused at both layers: here, which is the reachable path, and in the
    // fold, which must not regress a live effect whoever appended the event.
    //
    // `EffectProposalRefused` is a new event type. The fold's `switch` has no
    // `default`, so every existing reader ignores it and no existing `.stwin/`
    // becomes unreadable — the same reasoning `GuardViolation` was added under.
    //
    // ONCE, AT A TIME — not once, ever. `reattemptable` (src/effects.js:432) is
    // the distinction this guard was missing, and it is the reachable half of
    // 93c2add: the fold already honours it, and until this line asked the same
    // question the participant could not get to it. A live effect (PROPOSED,
    // AUTHORIZED, DEFERRED, STARTED) is a double execution and stays refused for
    // every kind. A SETTLED one (COMMITTED, FAILED) of a kind the adapter table
    // calls `repeatable` — file.read, test.run, build.run — is a fresh ATTEMPT of
    // one intent, and refusing it protected nothing while it cost a queued human
    // per retry: measured on a live mission 2026-09-02, where a `npm test` that
    // exited 1 for missing dependencies could never be run again under its own
    // identity, and the participant escaped into varied command strings that
    // classify `shell.run`, IRREVERSIBLE.
    //
    // One question, one implementation, asked from both layers. The answer is
    // read off the RECORDED effect, so there is no path from this proposal's JSON
    // into it.
    const existing = s.effects.get(id);
    if (existing && !reattemptable(existing)) {
      log.append("EffectProposalRefused", { id, status: existing.status, kind: spec.kind, reason: "identity already exists" });
      die(`effect ${id} already exists and is ${existing.status} — an identity names one effect\n` +
          `  ${C.dim("a different effect needs a different idempotencyKey")}\n` +
          `  ${C.dim("a live effect is settled with `stwin effect resolve`; a settled one is history")}\n` +
          `  ${C.dim("a re-runnable kind (test.run, build.run, file.read) may be attempted again once its outcome is on the ledger")}`, 3);
    }
    // TAINT IS DERIVED, NOT DECLARED.
    //
    // This line used to read
    //
    //     classify({ id, taint: { untrusted: false }, ...spec }, …)
    //
    // and it is the whole reason `tainted-escalation` — the only rule in this
    // product that names prompt injection — had never fired in any repository
    // that ran `stwin init`. Two defects in nine words:
    //
    //   the literal    `false`, hard-coded, and the only assignment of
    //                  `taint.untrusted` in the entire tree. The rule's first
    //                  condition could not be true for any effect that would
    //                  ever exist, so the rule shipped as visible evidence of a
    //                  protection that was not running.
    //   the ORDER      the literal came BEFORE `...spec`, so the participant's
    //                  own JSON overwrote it. The one party who could move this
    //                  field was the untrusted one. A field only the attacker
    //                  can set is not a guard.
    //
    // `deriveTaint` reads the folded ledger — the frozen contract's provenance,
    // and whether a network read has already landed in this mission — and it is
    // applied AFTER the spread, so nothing in `spec` can reach it. Two layers,
    // per R6: the ordering here, and the fact that `deriveTaint`'s argument is
    // `s` (the fold) rather than `spec` (the proposal), so there is no path from
    // participant input into the evidence at all.
    const declared = spec.taint;
    delete spec.taint;
    // The same reasoning for the effect's IDENTITY. `id` above is computed from
    // kind, key and target, and every event after the proposal is keyed on it;
    // a participant-supplied `spec.id` used to be spread OVER it, so the
    // EffectProposed event carried the participant's id while the authorisation
    // and the resolution carried the runtime's — and the fold, which creates an
    // effect only from EffectProposed, never saw the effect it had authorised.
    delete spec.id;

    // The adapter table supplies reversibility and a probe when the caller did
    // not. An explicit value always wins — a participant knows things about its
    // own call that a table cannot. Crucially, a *missing* probe is recorded
    // rather than invented, so policy can refuse it and recovery can quarantine.
    let effect;
    try {
      // Untrusted by default: this JSON came from the participant. `id` and
      // `taint` come after the spread on purpose and must stay there.
      effect = classify({ ...spec, id, taint: deriveTaint(s) }, { trusted: false });
      // An attempt to declare taint is not refused — `classify` already treats a
      // participant-supplied `reversibility` this way, taking the STRICTER of the
      // two rather than dying — but it is never silent either. It goes on the
      // record beside the derived value, so a reader of the ledger can see both
      // what the participant claimed and what the runtime measured (R7: the
      // difference between ignoring and hiding is whether it is written down).
      if (declared !== undefined) {
        effect.taint = { ...effect.taint, declaredByParticipant: declared };
        console.error(C.dim(`  note: this proposal declared its own taint; the runtime derived it instead`));
      }
    } catch (err) {
      if (!(err instanceof UntrustedProbe)) throw err;
      log.append("EffectDenied", { id, rule: "untrusted-probe", reason: err.message });
      console.error(C.red("✗ blocked") + ` — ${err.message}`);
      process.exit(3);
    }

    let policy;
    try {
      policy = new Policy(s.policy);
    } catch (err) {
      if (!(err instanceof PolicyInvalid)) throw err;
      // Fail closed and legibly. Before this, a malformed bundle reached
      // `Object.entries(undefined)` and died with an uncaught TypeError naming
      // neither the rule nor the key (P1).
      console.error(C.red("\u2717 blocked") + " \u2014 this mission's policy bundle cannot be evaluated");
      err.problems.forEach((x) => console.error(C.dim(`  \u00b7 ${x}`)));
      console.error(C.dim("  no effect is authorised while the policy cannot be read"));
    console.error(C.dim("  a human fixes stwin.policy.json; `stwin init` writes a valid one to compare against"));
      process.exit(3);
    }
    const decision = policy.evaluate(effect);

    log.append("EffectProposed", effect, s.participant);
    log.append("EffectPolicyEvaluated", { id, ...decision });

    if (decision.decision === "DENY") {
      log.append("EffectDenied", { id, rule: decision.rule, reason: decision.reason });
      console.error(C.red(`✗ blocked`) + ` — ${decision.reason}`);
      console.error(C.dim(`  rule: ${decision.rule} · bundle ${decision.policyDigest}`));
      console.error(C.dim(`  no credential exists for ${effect.kind} on ${JSON.stringify(effect.target)}`));
    console.error(C.dim("  this is final for the mission — route around it; only a human editing stwin.policy.json changes it"));
      process.exit(3);
    }
    // An approval is the most expensive thing a night can contain, so it is the
    // last resort rather than the first response. Envelope, then receipt, then
    // a queued question with a default — never a dead end.
    if (decision.decision === "REQUIRE_APPROVAL" || decision.decision === "ALLOW_WITH_RECEIPT") {
      const env = [...s.envelopes.values()].find((e) => coveredBy(e, effect, Date.now(), matches));

      // Order matters. An explicit envelope beats everything. Then the Twin,
      // because precedent-based judgement is better informed than the blanket
      // "do it and mention it in the morning" that a receipt represents. Only
      // if the Twin abstains does the receipt path apply, and only if that does
      // not either is a human troubled.
      const twin = env ? null : twinDecide(s, log.read(), { effect, policyDecision: "REQUIRE_APPROVAL", repo: REPO, secret: missionSecret() });
      if (twin) {
        log.append("DecisionMade", {
          decisionId: `dec_${id}`, effectId: id, class: twin.class ?? null,
          outcome: twin.outcome, rule: twin.rule, why: twin.why, confidence: twin.confidence,
          permitted: twin.permitted ?? [],
          preferencesConsulted: twin.precedents
            ? [{ key: twin.precedents.key, support: twin.precedents.total, evidenceSeqs: twin.precedents.evidence }]
            : [],
          counterfactual: twin.counterfactual ?? null,
          bundleDigest: TWIN_BUNDLE, twinVersion: TWIN_VERSION,
        }, "twin");
      }

      if (env) {
        log.append("PreauthorizationUsed", { id: env.id, effectId: id });
        log.append("EffectPreauthorized", { id, envelope: env.id, reason: `covered by envelope ${env.id}` });
        console.error(C.dim(`✓ pre-authorised by envelope ${env.id}`));
      } else if (twin.outcome === "approve") {
        console.error(C.dim(`✓ twin approved — ${twin.why} (confidence ${twin.confidence})`));
      } else if (twin.outcome === "deny") {
        log.append("EffectDenied", { id, rule: "twin", reason: twin.why });
        console.error(C.red(`✗ blocked`) + ` — the twin denied this: ${twin.why}`);
        console.error(C.dim(`  your last ${twin.precedents.total} decisions in this class were all "deny"`));
      console.error(C.dim("  `stwin twin` shows the precedents it used; a human can still answer with `stwin decide`"));
        process.exit(3);
      } else if (decision.decision === "ALLOW_WITH_RECEIPT") {
        // A receipt is not approval. This used to read
        // `effect.reversibility === "COMPENSABLE" || …`, so being compensable
        // was enough to convert a policy that said REQUIRE_APPROVAL into "do it
        // now and mention it in the morning" — the policy's own verdict was
        // never consulted. Only policy may choose the receipt path; the
        // reversibility class decides what a receipt *costs*, not whether the
        // human who asked to be asked gets asked.
        //
        // It also inverted the incentive: a participant that understated its
        // effect's class got a human, and one that told the truth got a receipt.
        // Compensable: do it now, open a revocation window. The morning
        // question becomes "keep it?" instead of the 3am question "start it?".
        const r = receipt(log, effect, envMs("STWIN_RECEIPT_MS", 12 * 3600e3));
        console.error(C.dim(`✓ allowed with receipt — revocable until ${r.revocableUntil}`));
      } else {
        const d = queue(log, {
          effectId: id, question: `${effect.kind} on ${JSON.stringify(effect.target)} — ${decision.reason}`,
          byDefault: "deny", deadlineMs: envMs("STWIN_DECISION_MS", 8 * 3600e3),
          reason: decision.reason,
        });
        console.error(C.yellow(`⏸ queued for decision`) + ` — ${decision.reason}`);
        console.error(C.dim(`  ${d.id} · defaults to "${d.byDefault}" at ${d.deadline}`));
        console.error(C.dim(`  the mission is not blocked — work on something else`));
    console.error(C.dim("  a human answers it: `stwin decisions`, then `stwin decide <id> --approve`"));
        process.exit(4);
      }
    }

    // Budget is enforced here, at minting — the same choke point as policy.
    // A mission that cannot afford an effect cannot obtain a credential for it,
    // so there is no second enforcement mechanism to get wrong.
    const afford = budgetCheck(s, effect);
    if (!afford.affordable) {
      log.append("BudgetExhausted", { id, exhausted: afford.exhausted });
      log.append("EffectDenied", { id, rule: "budget", reason: afford.exhausted.join("; ") });
      console.error(C.red(`✗ blocked`) + ` — budget exhausted: ${afford.exhausted.join("; ")}`);
      console.error(C.dim(`  no credential is minted for an effect the mission cannot afford`));
    console.error(C.dim("  `stwin status` shows the budget; a larger one is set on a new `stwin start`"));
      process.exit(3);
    }
    for (const w of unrecordedWarnings(s, afford)) {
      log.append("BudgetWarning", { id, dimension: w.dimension, pct: w.pct, used: w.used, limit: w.limit });
      console.error(C.yellow(`⚠ budget: ${w.dimension} ${w.atLeast ? "at least" : "at"} ${w.pct}% of its cap`) + C.dim(" — this cap refuses nothing below 100%"));
    }

    // If the repository declares a broker for this effect class, the runtime
    // runs the exchange and hands the participant a real short-lived
    // credential. The long-lived secret never leaves this process's
    // environment, and the credential never reaches the ledger.
    let brokered = null;
    // `loadBrokers` was outside the try below, so a malformed `capability.json`
    // — or a provider declaring an unimplemented type — reached the terminal as
    // a raw exception instead of the refusal the catch was written to produce.
    let broker;
    try { broker = brokerFor(loadBrokers(REPO), effect); }
    catch (err) {
      if (!(err instanceof CapabilityError)) throw err;
      die(`${err.message}\n  ${C.dim("no effect is authorised while custody cannot be read.")}`, 3);
    }
    if (broker) {
      try {
        brokered = exchange(broker, effect);
      } catch (err) {
        if (!(err instanceof CapabilityError)) throw err;
        log.append("CapabilityRejected", { id, reason: err.message });
        console.error(C.red("✗ blocked") + ` — ${err.message}`);
        console.error(C.dim(`  a failed credential exchange is a refusal, not a warning`));
    console.error(C.dim("  the broker command lives in capability.json; run it by hand to see why it failed"));
        process.exit(3);
      }
      log.append("CredentialBrokered", { id, ...brokered.audit });
    }

    // The credential has to outlive the command it authorises. For the four
    // kinds whose work IS running a command that is longer than the default —
    // see `ttlForEffect`, and the ten failed retries it exists to prevent.
    const cap = mint(missionSecret(), effect, { ttlSeconds: ttlForEffect(effect) });
    // The ledger records that a capability was issued and its scope — never the
    // token itself. An audit trail containing live credentials is a liability.
    log.append("EffectAuthorized", { id, rule: decision.rule, scope: cap.scope, provider: cap.provider, expiresAt: cap.expiresAt });
    // WAL: this is fsync'd before the caller is allowed to touch the world.
    //
    // `headBefore` is the baseline a probe compares against to answer "did a
    // commit land?" without depending on the participant to have written an
    // stwin trailer — which no agent this runtime does not itself author ever
    // does. It is captured HERE, by the runtime, in the same fsync'd moment that
    // precedes the call, because a baseline the participant supplies is the
    // participant grading its own homework. Recorded for every effect, not only
    // commits: a cheap fact whose absence is what made the probe guess.
    log.append("EffectStarted", { id, headBefore: git(["rev-parse", "HEAD"]) || null });
    console.log(JSON.stringify({
      id, capability: cap.token, expiresAt: cap.expiresAt,
      ...(brokered ? { credential: brokered.credential, credentialExpiresAt: brokered.audit.expiresAt } : {}),
    }));
    return;
  }

  if (sub === "resolve") {
    const id = argv[1];
    const ef = s.effects.get(id);
    if (!ef) die(`unknown effect ${id}`);

    // An outcome may only be recorded by whoever held the authorisation. This
    // is what stops a participant manufacturing a COMMITTED result for an
    // effect policy refused.
    //
    // The check used to live inside `if (token)`, with a fallback that allowed
    // any STARTED effect through when no token was offered — so a capability was
    // only checked when it was presented, and *withholding* it was the way past
    // the check. A credential that is optional is not a credential.
    const i = argv.indexOf("--capability");
    const token = i >= 0 ? argv[i + 1] : process.env.STWIN_CAPABILITY;
    if (!token) {
      log.append("CapabilityRejected", { id, reason: "no capability presented" });
      die(`effect ${id} cannot be resolved without the capability it was authorised with\n` +
          `  ${C.dim("pass --capability <token>, or set STWIN_CAPABILITY")}`, 3);
    }
    const v = verifyCapability(missionSecret(), token, ef);
    if (!v.ok) {
      log.append("CapabilityRejected", { id, reason: v.reason });
      die(`capability refused — ${v.reason}`, 3);
    }

    // An outcome is recorded once. Nothing stopped a second `EffectResolved`, and
    // `fold()` sets `ef.status = p.outcome` unconditionally (src/state.js:111), so
    // the last write won: presenting the same still-valid capability after the
    // world had changed rewrote a COMMITTED effect to FAILED, and `status` went
    // from "1 committed" to "0 committed". The hash chain cannot see this — it is
    // a legitimate append that lies about what happened.
    //
    // Only an authorised, started effect has an outcome still to learn.
    if (ef.status !== "STARTED") {
      die(`effect ${id} is already ${ef.status} — an outcome is recorded once, and this one is settled\n` +
          `  ${C.dim("a settled effect is history; re-running the probe cannot change what happened")}`, 3);
    }

    const r = probe(ef, REPO);
    log.append("EffectResolved", { id, outcome: r.outcome, evidence: r.evidence, via: "inline-probe" });
    console.log(`${r.outcome === "COMMITTED" ? C.green("✓") : C.red("✗")} ${id} ${r.outcome} ${C.dim(r.evidence)}`);

    // UNKNOWN is the one outcome the README says must never be assumed
    // resolved — and this path printed a red ✗ and exited 0, so COMMITTED,
    // FAILED and UNKNOWN were indistinguishable to anything reading `$?`.
    // That is exactly `stwin log` printing CHAIN BROKEN and exiting 0 (R7).
    //
    // The asymmetry is the defect: the *recovery* path acts on UNKNOWN
    // (`src/recover.js` quarantines, and `unknown-effect-present` guards
    // RECOVERING → QUARANTINED), while the inline path treated it as
    // decoration. Exit 6 is what the rest of the CLI already means by "the
    // runtime will not guess; a human has to answer this".
    if (r.outcome === "UNKNOWN") {
      console.error(`\n${C.red("✗ ")}the outcome of ${id} could not be determined\n` +
        `  ${C.dim("the runtime will not guess whether this landed. a human has to answer it.")}\n` +
        `  ${C.dim("`stwin status` shows the mission; an unresolved effect blocks completion by design.")}`);
      process.exit(EXIT_UNKNOWN);
    }
    return;
  }

  die("usage: stwin effect propose '<json>' | resolve <id>");
}

// ─────────────────────────────────────────────────── verify (verb: 2) ──
function cmdVerify(argv) {
  const log = openLog();
  const s = fold(log.read());
  // `--as` as the trailing argument yielded `undefined`, and the independence
  // check (`sameActor`, src/verify.js) only fires when BOTH an executor and a
  // verifier are named — so `stwin verify --as` skipped the one guard the
  // verdict's claim of independence rests on and printed "verified on a clean
  // checkout by undefined". `stwin start --as` has always refused this; the
  // asymmetry was the defect. See test/attack/a-verifier-with-no-name-is-refused.test.js
  const asWho = flagValue(argv, "as", "independent-verifier",
    () => "stwin verify --as <someone other than the participant>");

  log.append("VerificationStarted", { verifier: asWho });

  // ROUTED THROUGH THE REGISTRY, and the ledger is the reason.
  //
  // `verify()` throws — `git worktree add` fails, TMPDIR is full, a leaked
  // registration makes `commondir` unreadable; 47 stale `stwin-verify-*`
  // registrations were measured in TMPDIR on this machine. This line had no
  // guard, and `VerificationStarted` is appended one line ABOVE it. So one
  // transient git failure left a ledger claiming a verification began and
  // carrying no `VerificationVerdict` at all — the same scar
  // src/supervise.js:1470-1490 documents for `attemptCompletion()`, on the CLI
  // path instead of the supervisor's. INCONCLUSIVE is this runtime's word for
  // "I could not measure it"; a stack trace is not in the vocabulary, and a
  // started verification with no verdict is the one outcome the morning report
  // cannot say anything true about.
  //
  // Nothing here promotes INCONCLUSIVE. It is appended, printed, and exits 5
  // with every other non-PASS verdict — the ordinary path, which is safe to
  // reuse precisely because it never turns a non-PASS into a PASS.
  const d = decideSync("code.contract.v1", {
    contract: s.contract, repo: REPO, executor: s.participant, verifier: asWho, baseRev: s.baseRev, spec: s.spec,
  });
  const r = d.result ?? refusedVerdict(d, asWho);
  log.append("VerificationVerdict", verdictEvent(r, asWho));

  // The independence claim is only true when the verifier is not the executor.
  //
  // This printed unconditionally on the `else` branch, so `stwin verify --as script`
  // on a mission whose participant is `script` announced "verified on a clean
  // checkout by script — not by script": an assertion of non-identity between two
  // identical strings, and a claim about a check that `verify()` performs only when
  // the contract opts in (src/verify.js:153). A claim printed on a path where the
  // check did not run is the same defect class as a guard that ceases to exist —
  // the reader cannot tell the difference between "checked and independent" and
  // "never checked".
  //
  // `stwin init` writes `independence: "required"` (src/init.js:103), so the
  // documented path lands in the refusal above. This branch is what a hand-written
  // contract that omits the key gets, and it now says so.
  if (r.note) console.log(`\n  ${C.yellow(r.note)}`);
  else if (s.participant && asWho !== s.participant)
    console.log(`\n  ${C.dim(`verified on a clean checkout by ${asWho} — not by ${s.participant}`)}`);
  else
    console.log(`\n  ${C.yellow(`⚠ verified on a clean checkout by ${asWho} — independence was not checked`)}\n` +
                `  ${C.dim(s.participant
                  ? `${asWho} is also the executor; this contract does not set "independence": "required"`
                  : `no participant is on record, so there is nothing to be independent of`)}`);
  // An exam nobody measured must not read as an exam that was clean. A suite
  // this runtime cannot enumerate on either axis — no file it calls a test, a
  // runner that does not speak TAP — is common, not exotic (jest, vitest, mocha
  // and pytest default reporters), and the honest answer is to say so rather
  // than imply coverage (rescue 4ad27aa). Reported, not refused: INCONCLUSIVE
  // would fail most repositories this runtime is pointed at.
  // A rename is churn and so is a swap; the runtime cannot tell them apart, and
  // the human can. Silence here is what made filler-substitution invisible.
  if (r.specChurn && r.specChurn.length) {
    console.log(`\n  ${C.yellow(`⚠ ${r.specChurn.length} obligation name(s) disappeared while the count held —`)}`);
    console.log(`  ${C.dim("a rename or a move looks exactly like a swap from here. Check these are the same promises:")}`);
    r.specChurn.slice(0, 12).forEach((t) => console.log(`      ${C.dim(t)}`));
    if (r.specChurn.length > 12) console.log(`      ${C.dim(`… and ${r.specChurn.length - 12} more — \`stwin log\` has the verdict`)}`);
  }
  if (r.specChecked === false && r.executedChecked === false) {
    console.log(`\n  ${C.yellow("⚠ the exam itself was NOT checked — no obligations could be read for this mission on either axis,")}`);
    console.log(`  ${C.dim("so this verdict cannot tell you whether any test was removed, emptied or skipped.")}`);
  }
  // A green verdict beside an unmeasured promise is the shape that shipped a
  // denial-of-service past a PASS on 2026-08-19. Named, never counted as met.
  if (r.ungradedConstraints && r.ungradedConstraints.length) {
    console.log(`\n  ${C.yellow(`⚠ ${r.ungradedConstraints.length} declared constraint(s) — nothing measures them, so this verdict did not check them:`)}`);
    r.ungradedConstraints.forEach((t) => console.log(`      ${C.dim(t)}`));
  }
  if (r.uncommitted === null)
    console.log(C.yellow(`  ⚠ could not count uncommitted files — this verdict does not know what was left behind`));
  else if (r.uncommitted) console.log(C.dim(`  (${r.uncommitted} uncommitted file(s) ignored — we verify what landed)`));
  // Tests are the one kind of uncommitted file where "ignored" understates it.
  // The line above is dim and reads as bookkeeping; it said the same thing for
  // three README edits and for the 22 untracked test files measured here on
  // 2026-08-10, which is the difference between a verdict that covered the
  // suite and one that covered two thirds of it. Not dim, and it names the
  // command that resolves it rather than leaving the reader to work it out.
  if (r.uncommittedTests)
    console.log(C.yellow(`  ⚠ ${r.uncommittedTests} of those look like TEST files — they are not in HEAD, so this verdict did not run them`) +
                `\n  ${C.dim("a verifier grades what landed; tests that never landed protect nothing — `git status` shows them")}`);
  console.log("");
  for (const x of r.results) {
    const mark = x.status === "PASS" ? C.green("✓") : x.status === "FAIL" ? C.red("✗") : C.yellow("?");
    console.log(`  ${mark} ${x.id.padEnd(28)} ${x.status === "PASS" ? C.dim(x.detail) : x.detail}`);
  }
  console.log(`\n  verdict: ${r.verdict === "PASS" ? C.green(r.verdict) : C.red(r.verdict)}\n`);
  process.exit(r.verdict === "PASS" ? 0 : 5);
}

// ────────────────────────────────────── complete — where the lie dies ──
function cmdComplete() {
  const log = openLog();
  const s = fold(log.read());

  // EXECUTING → VERIFYING is guarded on the ambiguity set being empty: nobody
  // measures a world that still has an unresolved effect in flight.
  try {
    if (s.phase === "EXECUTING") transition(log, "EXECUTING", "VERIFYING", ctxFor(log), s.participant);
  } catch (err) {
    if (!(err instanceof GuardViolation)) throw err;
    die(`cannot verify yet — ${err.violations.join(", ")}\n  ${C.dim("resolve in-flight effects first (stwin status)")}`, 5);
  }

  // Routed through the registry for the reason given at the `stwin verify` site
  // above, and one worse consequence here: the EXECUTING → VERIFYING transition
  // has already run three lines up. A throw from this line therefore left the
  // mission parked in VERIFYING with no verdict AND no `CompletionRejected` —
  // nothing to resume from and nothing to read. The refusal now arrives as an
  // INCONCLUSIVE verdict in `verify()`'s own shape, is appended like any other,
  // and is refused for COMPLETED by the same guard that refuses a FAIL.
  const d = decideSync("code.contract.v1", {
    contract: s.contract, repo: REPO, executor: s.participant, verifier: "independent-verifier", baseRev: s.baseRev, spec: s.spec,
  });
  const r = d.result ?? refusedVerdict(d, "independent-verifier");
  log.append("VerificationVerdict", verdictEvent(r, "independent-verifier"));

  // Hand the guard the verdict `verify()` actually produced. See src/verify.js:153.
  const ctx = ctxFor(log, { verdict: r });

  // Ask the ledger where the mission actually is. `s` was folded before the
  // transition above, and both of these used to be handed the literal string
  // "VERIFYING" as the `from` state regardless — so every phase-based refusal on
  // this route was bypassed. A COMPLETED mission could be completed again,
  // appending a second MissionCompleted to a ledger that already said PASS, and
  // a ledger that says a mission finished twice cannot say when it finished.
  const phase = fold(log.read()).phase;
  const outcome = check(phase, "COMPLETED", ctx);

  if (outcome.ok) {
    transition(log, phase, "COMPLETED", ctx, "runtime");
    log.append("MissionCompleted", { verdict: "PASS" });
    console.log(`\n  ${C.green("✓ COMPLETE")} — verified ${new Date().toLocaleTimeString()}\n`);
    return;
  }

  log.append("CompletionRejected", {
    claimedBy: s.participant, verdict: r.verdict,
    frontier: ctx.frontier.length, failedGuards: outcome.violations,
  });

  // "The work does not pass" is only true when the VERDICT failed. Measured by
  // an adversarial pass: with `verdict: PASS` on the ledger and `work-happened`
  // unmet, this printed "the work does not pass" over a passing verdict and then
  // "verdict-fail" where there had been none — sending a founder to fix tests
  // that were already green, and never once saying the real reason (no effect
  // was ever proposed). The headline now follows the evidence.
  const verdictFailed = r.verdict !== "PASS";
  console.log(`\n${C.red("✗ REJECTED")} — ${verdictFailed
    ? "the work does not pass"
    : "the contract passes, but the mission cannot be completed yet"}\n`);
  for (const x of r.results.filter((y) => y.status !== "PASS")) {
    console.log(`  ${x.id}`);
    console.log(C.red(`    ${x.detail}`));
  }
  if (verdictFailed) console.log(C.dim(`\n  run on a clean checkout, by a process that did not write this code`));
  console.log(C.dim(`  refused by: ${outcome.violations.join(", ")}`));
  // Name the way out for each guard, rather than leaving the reader to infer it
  // from a guard name they have never seen before.
  for (const v of outcome.violations) {
    const remedy = remedyForGuard(v);
    if (remedy) console.log(C.dim(`    ${v} — ${remedy}`));
  }

  // A failed verdict with repair headroom moves to REPAIRING. Without headroom
  // the mission stays in VERIFYING and needs a human — which is the honest
  // outcome, not a silent fourth retry.
  // A repair is a different attempt at work that FAILED its contract. When the
  // verdict PASSED and completion was refused for another reason, there is
  // nothing to repair — and routing here printed "verdict-fail", the name of an
  // unsatisfied guard, as though the verdict had failed. Two false sentences in
  // one refusal, both measured by an adversarial pass.
  if (r.verdict === "PASS") {
    console.log(C.yellow(`  the verdict is not the problem — nothing here is repairable by trying the work again.\n`) +
                C.dim(`  resolve the guard(s) above, then run \`stwin complete\` again.\n`));
    process.exit(5);
  }

  const repairCtx = ctxFor(log, { verdict: r });
  // Ask the ledger here too. This route asserted its own from-phase — the literal
  // "VERIFYING" — for a mission that may well be COMPLETED. So the refusal printed
  // three lines above ("no transition COMPLETED → COMPLETED") was correct and then
  // bypassed on the next statement: a settled mission went COMPLETED → REPAIRING →
  // EXECUTING and recorded a second MissionCompleted, and a ledger that says a
  // mission finished twice cannot say when it finished.
  //
  // Same defect as the COMPLETED route above, one branch further down the same
  // function. It survived because the guard for that fix used a contract of
  // `run: "true"`, which cannot fail, so this branch was never reached.
  const repairFrom = fold(log.read()).phase;
  const canRepair = check(repairFrom, "REPAIRING", repairCtx);
  if (canRepair.ok) {
    transition(log, repairFrom, "REPAIRING", repairCtx, "runtime");
    console.log(C.dim(`  → REPAIRING (attempt ${fold(log.read()).repairs + 1}/${s.contract?.maxRepairs ?? 3}) · next: stwin repair --strategy "<what you will do differently>"\n`));
  } else {
    // Name what actually refused, rather than assuming it was the cap. From a
    // settled mission there is no route to REPAIRING at all, which is a different
    // fact about a different situation.
    console.log(C.yellow(`  no repair from ${repairFrom} — ${canRepair.violations.join(", ")}. This needs a human.\n`));
  }
  process.exit(5);
}

// ─────────────────────────────────────────────────────────────── repair ──
// A repair must differ observably from the last attempt. Retrying the same
// thing three times is not persistence, it is a loop with a counter.
/**
 * `stwin repair --ledger-tail` — recover from a crash inside an append (D6).
 *
 * Two shapes, and only two: an unterminated trailing record (removed), or ONE
 * fsynced record past a head that is still signed for the record before it
 * (the head is advanced and re-signed). Anything else is refused and nothing
 * is written — see `Log.repairInterruptedAppend()`. Never silent: the bytes
 * removed or the record adopted are printed, and a `LedgerRepaired` event
 * naming them is appended to the history.
 *
 * An operator's act. A participant — the process `launch()` handed a fencing
 * token — is refused: it may not decide which records join the history it is
 * being judged by.
 */
/**
 * Untrusted ledger text, made safe to put on a terminal: every control, format,
 * line- and paragraph-separator code point becomes a visible `\uXXXX`. A record
 * past the signed head may have been written by someone without the key, and
 * its fields are printed to the operator who decides whether to adopt it — raw,
 * an ESC in `actor` or `ts` could move the cursor and rewrite the very line the
 * operator reads before saying yes. `JSON.stringify` alone is not enough: it
 * leaves DEL, the C1 controls (U+0080–U+009F, among them the one-byte CSI) and
 * the bidi overrides as they are.
 */
function termSafe(s) {
  return String(s).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * A record the repair would adopt, shown WHOLE: every field, pretty-printed, one
 * key to a line, nothing cut. A preview cut at a fixed length is a preview a
 * forger can fill with a long field so that the field that matters falls past
 * the cut — measured: a 400-character `ts` hid `type` and `payload` entirely.
 */
function showRecord(rec) {
  return JSON.stringify(rec, null, 2).split("\n").map((l) => `    ${termSafe(l)}`).join("\n");
}

function cmdRepairLedgerTail(argv) {
  // The variable's PRESENCE is the participant signal (only launch() sets it).
  // An empty value is still a set variable: `presented !== ""` used to let
  // `STWIN_FENCING_TOKEN=` through as an operator. Unsetting it entirely is not
  // something this check can see — the refusal stops an honest participant, not
  // a hostile one; the key and the sealed LedgerRepaired are the boundary.
  if (Object.prototype.hasOwnProperty.call(process.env, "STWIN_FENCING_TOKEN")) {
    die(`a ledger repair is an operator's act — this process carries STWIN_FENCING_TOKEN` +
        (process.env.STWIN_FENCING_TOKEN === "" ? " (empty, but set)" : "") + `, so it was launched as a participant.\n` +
        `  ${C.dim("a participant may not decide which records join the history it is judged by. A human runs this.")}`);
  }
  const log = new Log(HOME);
  const file = log.file;
  const dry = argv.includes("--dry-run");
  // Only the torn fragment — bytes being REMOVED, never adopted — is shown cut,
  // and the cut says how much it left out. Its sha256 goes into LedgerRepaired.
  const showDropped = (s) => {
    const cut = s.length > 400;
    return C.dim(termSafe(cut ? s.slice(0, 400) : s)) + (cut ? C.dim(` … (${s.length - 400} more characters not shown)`) : "");
  };
  const who = (a) => `${termSafe(a.type)}, by ${termSafe(a.actor)}, ${termSafe(a.ts)}`;
  const temps = (r) => {
    if (dry && r.staleTemps?.length) {
      console.log(`  would also remove ${r.staleTemps.length} head.json temp file(s) a killed writer left behind:`);
      for (const t of r.staleTemps) console.log(`    ${termSafe(t)}`);
      console.log("");
    }
    if (!dry && r.removedTemps?.length) {
      console.log(`  removed ${r.removedTemps.length} head.json temp file(s) a killed writer left behind:`);
      for (const t of r.removedTemps) console.log(`    ${termSafe(t)}`);
      console.log("");
    }
    if (!dry && r.tempsNotRemoved?.length) {
      console.error(`  ${C.red("✗")} ${r.tempsNotRemoved.length} head.json temp file(s) could not be removed — the ledger is repaired; remove these by hand:`);
      for (const t of r.tempsNotRemoved) console.error(`    ${termSafe(t)}`);
      console.error("");
    }
  };

  // A repair that throws has not said what it did. Every exit here is a verdict
  // with a code, never a stack trace that leaves the operator guessing whether
  // anything was written.
  let r;
  try {
    r = log.repairInterruptedAppend({ dryRun: dry, actor: "operator" });
  } catch (err) {
    // A ledger that turned out not to verify is forged until proven otherwise
    // (exit 8); anything else — a held lock, a full disk — is an operational
    // failure (exit 1). Neither is a stack trace.
    die(`the ledger repair stopped: ${termSafe(err?.message || err)}\n` +
        `  ${C.dim("read the damage before anything else:  stwin log")}`,
        err?.name === "LedgerCorrupt" ? EXIT_FORGED : 1);
  }

  if (!r.kind) {
    if (r.nothing) {
      if (dry) {
        console.log(`\n  ${C.green("✓")} ${file}: ${termSafe(r.reason)}. Nothing to repair.\n`);
        return;
      }
      console.error(`\n  ${C.red("✗")} not repaired: ${termSafe(r.reason)}\n`);
      process.exit(1);
    }
    console.error(`\n  ${C.red("✗")} not repaired: ${termSafe(r.reason)}\n`);
    console.error(`  This repairs exactly what a crash inside one append leaves: a torn final line,`);
    console.error(`  or ONE record past a head still signed for the record before it. Anything else`);
    console.error(`  would mean deciding what the history should have been, and this refuses to do that.`);
    console.error(`  ${C.dim("read the damage:  stwin log")}\n`);
    process.exit(EXIT_FORGED);
  }

  // A dry run that reports success, or a real run that reports a plan without
  // having carried it out, would print "✓" over a ledger that still reads as
  // forged. Only `repaired: true` with the event it appended is a repair.
  if (!dry && !(r.repaired && r.event)) {
    die(`the ${r.kind} repair was not carried out, so the ledger is as it was — inspect it with: stwin repair --ledger-tail --dry-run`, EXIT_FORGED);
  }

  if (r.kind === "resume") {
    const ev = r.event;
    if (dry) {
      console.log(`\n  ${C.bold("would finish")} an interrupted ${r.resumes} repair: its LedgerRepaired record (seq ${ev.seq}) is on disk,`);
      console.log(`  sealed with this ledger's key, and the signed head is still at seq ${r.priorHead.seq}.`);
      if (r.adopted) console.log(`  it adopted seq ${r.adopted.seq} (${who(r.adopted)}) — the whole record:\n\n${showRecord(r.adopted)}\n`);
      temps(r);
      console.log(`  Re-run without ${C.bold("--dry-run")} to sign the head at seq ${ev.seq}.\n`);
      return;
    }
    console.log(`\n  ${C.green("✓")} ${termSafe(r.reason)}`);
    console.log(`  recorded as ${C.bold(`LedgerRepaired`)} at seq ${ev.seq} (written before the interruption). Confirm with ${C.bold("stwin status")}.\n`);
    temps(r);
    return;
  }

  if (r.kind === "torn-tail") {
    const bytes = r.droppedBytes;
    if (dry) {
      console.log(`\n  ${C.bold("would remove")} ${bytes} byte(s) from the tail of ${file}:\n`);
      console.log(`  ${showDropped(r.dropped)}\n`);
      temps(r);
      console.log(`  Re-run without ${C.bold("--dry-run")} to remove it.\n`);
      return;
    }
    console.log(`\n  ${C.green("✓")} ${termSafe(r.reason)}`);
    console.log(`  removed ${bytes} byte(s):\n`);
    console.log(`  ${showDropped(r.dropped)}\n`);
  } else {
    const a = r.adopted;
    if (dry) {
      console.log(`\n  ${C.bold("would adopt")} seq ${a.seq} (${who(a)}) — fsynced, but the signed head still says seq ${r.priorHead.seq}.`);
      console.log(`  The whole record, every field, nothing cut:\n`);
      console.log(`${showRecord(a)}\n`);
      temps(r);
      console.log(`  A crash between the record and its head leaves exactly this. So does a writer`);
      console.log(`  without the key appending one record — or rolling the ledger back one record`);
      console.log(`  with an older signed head and chaining a different record in its place.`);
      console.log(`  Read it before you adopt it.`);
      console.log(`  Re-run without ${C.bold("--dry-run")} to advance the head and re-sign it.\n`);
      return;
    }
    console.log(`\n  ${C.green("✓")} ${termSafe(r.reason)}`);
    console.log(`  adopted seq ${a.seq} (${who(a)}):\n`);
    console.log(`${showRecord(a)}\n`);
  }
  console.log(`  recorded as ${C.bold(`LedgerRepaired`)} at seq ${r.event.seq}. Confirm with ${C.bold("stwin status")}.\n`);
  temps(r);
}

function cmdRepair(argv) {
  // This branch must come FIRST, before anything reads the ledger. A torn tail
  // makes `log.read()` throw, so the repair command was unusable in exactly the
  // situation an operator reaches for it: a crash or a full disk between two
  // bytes ended the mission with no way back.
  //
  // Only the EXACT form reaches it: `--ledger-tail`, optionally `--dry-run`, and
  // nothing else. The hook admits a participant's `stwin repair --strategy …`
  // unproposed (hooks/lib.mjs `isRepairDeclaration`), and this branch used to
  // fire on `--ledger-tail` ANYWHERE in argv — so `stwin repair --strategy "a b"
  // --ledger-tail`, or a strategy that is literally `--ledger-tail`, passed the
  // hook as a declaration and arrived here as a ledger repair. The fencing-token
  // refusal in cmdRepairLedgerTail was then the only thing between a participant
  // and adopting a record into its own history. A mixed argv is now refused
  // before either command runs, and writes nothing.
  if (argv.includes("--ledger-tail")) {
    const stray = argv.filter((a) => a !== "--ledger-tail" && a !== "--dry-run");
    if (stray.length || argv.filter((a) => a === "--ledger-tail").length !== 1) {
      die(`usage: stwin repair --ledger-tail [--dry-run] — nothing else on the line` +
          (stray.length ? ` (got ${stray.map((a) => JSON.stringify(a)).join(" ")})` : "") + `\n` +
          `  ${C.dim("a ledger repair and a repair strategy are two different commands; neither ran")}`);
    }
    return cmdRepairLedgerTail(argv);
  }

  const log = openLog();
  const s = fold(log.read());
  const i = argv.indexOf("--strategy");
  const strategy = i >= 0 ? argv[i + 1] : null;
  if (!strategy) die(`usage: stwin repair --strategy "<what you will do differently>"`);
  if (s.phase !== "REPAIRING") die(`mission is ${s.phase}, not REPAIRING`);

  // The context is built *before* the declaration is recorded, so the guard
  // compares this strategy against the previous one rather than against itself.
  const ctx = ctxFor(log, { strategy });
  // The transition first, then the record of it. `RepairStarted` is what
  // increments `s.repairs` (src/state.js:143), and appending it before the
  // transition that rejects it charged the mission for a repair that was refused:
  // three identical strategies exhausted a cap of three with one repair actually
  // run, leaving no headroom for work that never happened.
  try {
    transition(log, "REPAIRING", "EXECUTING", ctx, s.participant);
  } catch (err) {
    if (!(err instanceof GuardViolation)) throw err;
    die(`repair refused — ${err.violations.join(", ")}\n  ${C.dim("a repair must differ from the previous attempt, and the budget must allow it")}`);
  }
  // `by` names the declarer. The transition above already carries the actor,
  // but the declaration itself is the evidence a morning report reads.
  log.append("RepairStarted", { strategy, attempt: s.repairs + 1, by: s.participant || "operator" });
  console.log(`\n  ${C.yellow("↻")} repair ${s.repairs + 1} — ${strategy}\n`);
}

// ─────────────────────────────────────────────────── resume (verb: 1) ──
/**
 * Who `stwin resume --as <participant>` can hand the mission to, read from the
 * participant registry — the same one `stwin run` launches from.
 *
 * This was a literal list of three model names, none of which is a registered
 * adapter id, so the prompt offered choices the registry had never heard of and
 * hid the ones it had. Each choice now is an adapter id, and an adapter that
 * `resume --as` would refuse for absent governance says so here, with the same
 * `governed()` answer the handover asks below — not a second opinion of it.
 *
 * A participant that was running under a label (the demo hands over by label)
 * is listed too, since `--as` accepts labels.
 *
 * @returns {{ choices: {id: string, note: string|null}[], problem: string|null }}
 */
function resumeChoices(repo, wasRunning) {
  let registry;
  try { registry = ParticipantRegistry.load(repo); }
  catch (err) {
    if (err.name !== "ParticipantsInvalid") throw err;
    return { choices: [], problem: `participants.json cannot be used: ${err.problems.join("; ")}` };
  }
  const choices = registry.adapters.map((a) => {
    const gv = governed(a, repo);
    return { id: a.id, note: gv.ok ? null : `would be refused: ${gv.reason}` };
  });
  if (wasRunning && !choices.some((c) => c.id === wasRunning)) {
    choices.push({ id: wasRunning, note: "a label, not a registered adapter" });
  }
  return { choices, problem: null };
}

function cmdResume(argv) {
  const log = openLog();
  const asWho = argv.includes("--as") ? argv[argv.indexOf("--as") + 1] : null;
  const before = fold(log.read());

  const t0 = Date.now();
  const justDied = before.participantAlive;
  if (justDied) {
    log.append("ParticipantDied", { reason: "declared dead by operator" });
    console.log(`\n${C.red("✗")} participant died — ${before.participant}`);
  } else {
    console.log(`\n${C.dim("already reconciled — handing over")}`);
  }

  const rec = justDied ? reconcile(log, REPO) : { halted: false, steps: [], drift: "unchanged since reconciliation" };
  if (rec.halted) {
    console.log(`\n  ${C.red("QUARANTINED")} — ${rec.reason || rec.quarantine.question}`);
    console.log(C.dim(`  the runtime will not guess. a human has to answer this.\n`));
    process.exit(6);
  }

  for (const st of rec.steps) {
    console.log(`  ${C.dim("probing")} ${st.kind} ${st.effect}`);
    const mark = st.outcome === "COMMITTED" ? C.green("→ COMMITTED") : C.yellow(`→ ${st.outcome}`);
    console.log(`    ${mark} ${C.dim(st.evidence)} ${C.bold("· not retried")}`);
  }
  if (!rec.steps.length) console.log(C.dim("  no effect was in flight at death"));
  console.log(`  ${C.dim("world drift:")} ${rec.drift}`);

  // Ensure the graph before rebuilding the brief — resume is a cold start for
  // the joining participant, and CODE CONTEXT is the token-savings half of
  // what they read instead of grepping the tree.
  ensureGraph(REPO);
  const s = fold(log.read());
  const brief = compileBrief(log.read(), {
    git: `HEAD ${git(["rev-parse", "--short", "HEAD"])}`,
    graph: graphContext(REPO, s.goal),
  });
  writeFileSync(join(HOME, "brief.md"), brief);
  console.log(`  ${C.dim("rebuilt what it knew:")} ${s.decisions.length} decisions · ${s.ruledOut.length} ruled out · ${s.constraints.length} constraints`);

  if (!asWho) {
    console.log(`\n  ${C.bold("⏸  who should finish this?")}\n`);
    const { choices, problem } = resumeChoices(REPO, before.participant);
    if (problem) console.log(`      ${C.yellow(problem)}`);
    const width = Math.max(0, ...choices.map((c) => c.id.length));
    choices.forEach((c, i) => {
      const notes = [c.id === before.participant ? "was running" : null, c.note].filter(Boolean);
      console.log(`      [${i + 1}] ${notes.length ? c.id.padEnd(width) + C.dim(`  (${notes.join("; ")})`) : c.id}`);
    });
    console.log(C.dim(`\n  stwin resume --as <participant>\n`));
    return;
  }

  // `stwin resume --as X` is a handover, and the docblock on `governed()` calls
  // a missing guarantee "a refusal at handover" — but this path never asked, so
  // the CLI's own named handover command would hand the lease to an agent whose
  // effects the runtime cannot see. `stwin run` refuses afterwards, so the
  // supervised path held; enforcing it here means the rule lives at the choke
  // point rather than in one of the two doors.
  //
  // Unknown participants are not refused here: `resume --as` deliberately
  // accepts labels that are not registry adapters (the prompt above offers
  // model names, not adapter ids), so only a KNOWN adapter with absent
  // governance is a refusal.
  let resumeAdapter = null;
  try { resumeAdapter = ParticipantRegistry.load(REPO).get(asWho); } catch { /* not an adapter — a label */ }
  if (resumeAdapter) {
    const gv = governed(resumeAdapter, REPO);
    if (!gv.ok) die(`cannot hand the mission to ${asWho}: ${gv.reason}`, 2);
  }

  log.append("ParticipantSwapped", { from: before.participant, to: asWho, reason: "recovery" });
  log.append("LeaseAcquired", { participant: asWho, fencingToken: before.fencingToken + 1 });

  // Comprehension gate: no write capability until it proves it read the brief.
  const { graded, questions } = runGate(log, asWho);
  console.log(`\n  ${C.dim("handover acknowledgment on the ledger")}`);
  graded.graded.forEach((g, i) => console.log(`    ${g.ok ? C.green("✓") : C.red("✗")} ${questions[i]?.ask || "(none)"}`));
  if (!graded.passed) die("handover acknowledgment failed — capabilities withheld");

  // Ask the ledger where the mission is. This passed the literal "RECOVERING"
  // regardless, so `check` was never told the real phase and the guards it ran
  // were the guards for a transition that was not happening. Resuming a mission
  // that had already recorded MissionCompleted{PASS} appended
  // MissionPhaseChanged{from:"RECOVERING"} — a transition out of a state the
  // mission had never been in — and put it back into EXECUTING. The ledger did
  // not merely permit the reopening, it recorded a false account of it.
  const phase = fold(log.read()).phase;
  try {
    transition(log, phase, "EXECUTING", ctxFor(log), "runtime");
  } catch (err) {
    if (!(err instanceof GuardViolation)) throw err;
    die(`cannot resume — ${err.violations.join(", ")}`);
  }
  console.log(`\n${C.green("▶")} resumed as ${C.bold(asWho)} — ${((Date.now() - t0) / 1000).toFixed(1)}s total · ${C.bold("0 duplicated work · 0 lost decisions")}\n`);
}


/**
 * The failover list, checked against the adapters that actually exist.
 *
 * The name used to be taken verbatim. Nothing rejected an unrecognised one:
 * `ParticipantRegistry.order()` ranks the preferred list by filtering it against
 * the known ids, so an unknown name is not refused, it is silently *dropped* —
 * and what remains is the declaration order, whose first entry is `script`. The
 * script adapter with no `--script` runs `node` with an empty argument, which at
 * EOF on stdin exits 0. Exit 0 folds as a clean handover rather than a crash
 * (src/state.js:79), so nothing downstream ever asked whether a turn had
 * happened, and the mission reported COMPLETE · VERIFIED in four seconds having
 * run nothing:
 *
 *     $ stwin run --failover claude-opus-4-5
 *       ✓ COMPLETE — verified, 1 participant launch(es)
 *
 * A typo is the obvious trigger. The one that needs no typo is worse: `start`
 * defaults `--as` to `claude-opus-5`, which is not a registered adapter either,
 * so a bare `stwin run` — the README's own quickstart — took the same path.
 * Both are refused here.
 *
 * Refused at the flag rather than inside `order()` on purpose. `order()` is a
 * pure ranking function, and a Supervisor built in a test may legitimately name
 * adapters outside the default registry. The unvalidated string enters the
 * program at exactly one place, and that is where it is checked.
 */
function resolveFailover(argv, flag, missionParticipant, registry) {
  const known = registry.ids();
  const present = argv.includes("--failover");
  const raw = flag("failover", undefined);

  // Annotate ungoverned registry ids so `known participants:` cannot be read as
  // a founder-available menu. Wave 5 R5 — stop advertising unproven vendors.
  const knownListed = known.map((id) => {
    let a;
    try { a = registry.get(id); } catch { return id; }
    return a?.unproven ? `${id} (ungoverned)` : id;
  }).join(", ");

  // `--failover` as the last argument read `argv[i+1]` as undefined and called
  // `.split()` on it: a TypeError and a stack trace where a refusal belongs.
  if (present && raw === undefined) {
    die("--failover needs a value\n" +
        `  ${C.dim("usage: stwin run --failover <participant>[,<participant>…]")}\n` +
        `  ${C.dim(`known participants: ${knownListed}`)}`);
  }

  const names = (present ? raw : (missionParticipant || "script")).split(",").map((s) => s.trim());
  const unknown = names.filter((n) => !known.includes(n));
  if (!unknown.length) return names;

  const what = unknown.map((n) => (n === "" ? '""' : n)).join(", ");
  die(`unknown participant ${what}\n` +
      `  ${C.dim(`known participants: ${knownListed}`)}\n` +
      (present
        ? `  ${C.dim("an unrecognised name was silently coerced to `script`, which runs nothing and exits 0.")}`
        : `  ${C.dim(`this mission recorded \`${missionParticipant}\` as its participant; name one that exists with --failover.`)}`) +
      `\n  ${C.dim("nothing is launched from a list naming a participant that does not exist.")}`);
}

/**
 * A numeric flag, or a refusal. Never `NaN`.
 *
 * `Number(flag("max-launches", 12))` looks defensive and is not. `flag()`
 * returns `argv[i + 1]`, which is `undefined` when the flag is the last
 * argument, and `Number(undefined)` is `NaN`. Every comparison against `NaN` is
 * `false` — so `launches >= NaN` never fires and the limit does not fail, it
 * **ceases to exist**. Measured with a nominal cap of 12: thirteen launches
 * recorded, no `launch cap reached` decision, and the run stopped only when the
 * wall-clock budget expired. Eight hours, by default.
 *
 * That is `20-r`, and it is the exact mirror of `20-q`, which crashed loudly on
 * the identical shape and was therefore found immediately. A limit that removes
 * itself is worse than one that throws.
 *
 * `bin/stwin.js`'s `cmdCost` already had the right shape —
 * `if (!Number.isFinite(usd) || usd < 0) die(...)`. This is that, reusable.
 *
 * Refuses a missing value, a non-numeric value, and anything below `min`, so
 * `--max-launches 0` cannot be mistaken for "unlimited" either.
 */
function numericFlag(argv, flag, name, dflt, { min = 1 } = {}) {
  if (!argv.includes("--" + name)) return dflt;

  const raw = flag(name, undefined);
  if (raw === undefined) {
    die(`--${name} needs a value\n` +
        `  ${C.dim(`usage: stwin run --${name} <number>   (default ${dflt})`)}\n` +
        `  ${C.dim("a flag with no value becomes NaN, and every comparison against NaN is false —")}\n` +
        `  ${C.dim("the limit would not fail, it would cease to exist")}`);
  }
  const n = Number(raw);
  // `Number.isInteger`, not merely `isFinite`: every consumer of these flags is
  // a count compared with `>=`, and the Supervisor's own constructors demand
  // integers. `--inert-limit 2.5` cleared this check and then threw out of
  // `new Supervisor(...)` — a TypeError and a stack trace where a refusal
  // belongs, which is the shape the `--failover` comment above already names.
  // Found by an independent audit; `--futile-limit` and `--max-launches` had it
  // too, and the refusal is the same sentence for all three.
  if (!Number.isInteger(n) || n < min) {
    die(`--${name} needs a whole number of at least ${min}, got ${JSON.stringify(raw)}\n` +
        `  ${C.dim(`usage: stwin run --${name} <number>   (default ${dflt})`)}\n` +
        `  ${C.dim("nothing here is treated as unlimited: a limit you cannot state is a limit you do not have")}`);
  }
  return n;
}

// ──────────────────────────────────────────────────────────── cancel ──
/**
 * Stop a mission that is already running — from a machine that is not running it.
 *
 * `Supervisor.stop()` existed and killed the current child, and an embedding
 * host can carry an `AbortController`. Both are IN-PROCESS signals, so neither is reachable from
 * where the operator actually is, which is the whole point of driving a tool
 * remotely: the person who needs to stop the mission is by construction not sat
 * at the process running it. Before this, "kill the process yourself" meant
 * finding the terminal it was launched from.
 *
 * DELIBERATELY DOES NOT OPEN THE LEDGER. The process typing `stwin cancel` does
 * not hold the mission's lease, and a writer without the current fencing token
 * is refused by the log — that is the mechanism working, not something to route
 * around. So the cancel is a FILE, and the supervisor (which does hold the
 * lease) is what records it as an event. It also means a cancel still lands when
 * the ledger is locked by the very run being cancelled.
 *
 * Not opening the log has a second consequence worth stating: this command
 * cannot tell you whether a supervisor is alive to read the file. It reports
 * what it wrote, and where — never that the mission has stopped, which it has
 * not yet.
 */
/**
 * Has the ledger already moved past this cancel request? `cmdRun` asks.
 *
 * The boundaries are the events after which a request written earlier can no
 * longer be addressed to the run about to start: the mission's creation (a
 * request from before the mission existed was for something else), an earlier
 * cancellation (it was answered), and a terminal supervisor decision (the run
 * it was meant for ended on its own). A request dated before the latest of
 * those is stale.
 *
 * Undated or unparsable means NOT stale. `src/cancel.js` makes presence the
 * check because the only unsafe direction is refusing to stop; a request this
 * function cannot place in time is honoured, and `stwin cancel --clear` is the
 * operator's way to withdraw it.
 */
const RUN_BOUNDARY_ACTIONS = new Set(["abandon", "cancel", "complete", "quarantine"]);
function cancelIsStale(cancel, events) {
  if (!cancel?.requested) return false;
  const at = Date.parse(cancel.at ?? "");
  if (!Number.isFinite(at)) return false;
  let boundary = -Infinity;
  for (const e of events) {
    const isBoundary = e?.type === "MissionCreated" || e?.type === "MissionCancelled"
      || (e?.type === "SupervisorDecision" && RUN_BOUNDARY_ACTIONS.has(e?.payload?.action));
    if (!isBoundary) continue;
    const t = Date.parse(e.ts ?? "");
    if (Number.isFinite(t) && t > boundary) boundary = t;
  }
  return at < boundary;
}

async function cmdCancel(argv) {
  const flag = (n, d) => { const i = argv.indexOf("--" + n); return i >= 0 ? argv[i + 1] : d; };

  if (argv.includes("--status")) {
    const c = cancelRequested(REPO);
    if (!c.requested) { console.log(`\n  ${C.dim("no cancellation is pending")}\n`); return; }
    console.log(`\n  ${C.yellow("⏹")} cancellation pending — ${c.reason}${c.by ? C.dim(` · by ${c.by}`) : ""}${c.at ? C.dim(` · ${c.at}`) : ""}\n`);
    return;
  }

  if (argv.includes("--clear")) {
    clearCancel(REPO);
    console.log(`\n  ${C.green("✓")} cancellation cleared — the next ${C.bold("stwin run")} will not stop at birth\n`);
    return;
  }

  // `--reason` with no value would write the string "undefined" as the reason a
  // mission was stopped. A refusal is cheaper than a ledger that lies quietly.
  if (argv.includes("--reason") && flag("reason") === undefined) {
    die("--reason needs a value\n" +
        `  ${C.dim('usage: stwin cancel --reason "<why>"')}`);
  }
  const reason = flag("reason", "operator asked");
  const body = requestCancel(REPO, { reason, by: process.env.USER || "operator" });

  console.log(`\n  ${C.yellow("⏹")} cancellation requested — ${C.bold(reason)}`);
  console.log(C.dim(`  wrote .stwin/cancel.json at ${body.at}`));
  console.log(C.dim(`  a running supervisor stops at its next poll; one that is not running stops at its next start.`));
  console.log(C.dim(`  this does not confirm the mission has stopped — 'stwin status' is what says that.\n`));
}

// ────────────────────────────────────────────── run (the 7PM command) ──
// Launch a participant, watch it, recover it when it dies, hand the mission on
// when it cannot continue, and adjudicate the contract at the end. This is the
// command you run before you close the laptop.
async function cmdRun(argv) {
  const log = openLog();
  const flag = (n, d) => { const i = argv.indexOf("--" + n); return i >= 0 ? argv[i + 1] : d; };
  const s0 = fold(log.read());

  // A cancellation from a PREVIOUS run must not kill this one at birth.
  //
  // The supervisor treats the presence of `.stwin/cancel.json` as the stop
  // signal — presence, not contents, because a half-written cancel is still a
  // cancel and the only unsafe direction is refusing to stop. The cost of that
  // choice is exactly this: the file outlives the run it stopped. Clearing it
  // HERE, at the one place a new run begins, is what keeps "stop now" from
  // quietly becoming "never run again" — and it is deliberately not done inside
  // the Supervisor, which must never be able to erase its own stop signal.
  //
  // …but only a STALE one. This line used to clear unconditionally, and
  // `stwin cancel` promises that a mission whose supervisor is not running
  // "stops at its next start" — so the next start deleted the very request it
  // had promised to honour, and launched. A request is stale when the ledger
  // has crossed a run boundary since it was written (see `cancelIsStale`);
  // anything newer, or undated, is left for the supervisor's own cancel
  // branch, which records MissionCancelled and launches nothing.
  // `stwin cancel --clear` remains the unconditional way to withdraw one.
  if (cancelIsStale(cancelRequested(REPO), log.read())) clearCancel(REPO);

  // The code graph, refreshed before launch by the built-in indexer (or
  // graphify if already on PATH). $0, never blocks: a missing graph is one
  // dim line, never a stalled night.
  //
  // Record GraphIndexed whenever the digest is not yet on the ledger — even if
  // the graph was built earlier (e.g. by an embedding host). Otherwise the primary
  // product path builds on disk but never leaves an audit trail, and cloud
  // sync never gets code_context for the worker/OS.
  const g = ensureGraph(REPO);
  if (shouldRecordGraphIndex(s0.graph?.digest, g)) {
    const payload = graphIndexEventPayload(REPO, s0.goal, g);
    if (payload) log.append("GraphIndexed", payload, s0.participant);
  }
  if (g.ok) {
    const via = g.builder ? ` · ${g.builder}` : "";
    console.log(C.dim(
      g.built
        ? `  code graph: built ${g.digest} · ${g.nodeCount} nodes · ${g.buildMs}ms${via}`
        : `  code graph: fresh ${g.digest} · ${g.nodeCount} nodes${via}`
    ));
  } else {
    console.log(C.dim(`  code graph: none (${g.reason})`));
  }
  // `participants.json` is written by whoever edits the repository — including
  // the participant. A malformed one used to crash the supervisor before it
  // launched anything, which is a denial of service against the thing doing the
  // supervising. It is a refusal now, naming every problem at once.
  let registry;
  try { registry = ParticipantRegistry.load(REPO); }
  catch (err) {
    if (err.name !== "ParticipantsInvalid") throw err;
    die(`participants.json cannot be used\n` +
        err.problems.map((x) => `  ${C.dim("· " + x)}`).join("\n") + "\n" +
        `  ${C.dim("the runtime will not guess what to launch.")}`);
  }
  const failover = resolveFailover(argv, flag, s0.participant, registry);

  const sup = new Supervisor({
    log, repo: REPO,
    // Without this the supervised path reads precedent with no secret, every
    // entry fails its seal check, and the Twin is silently mission-local again
    // — inert in the exact path the product exists for. The constructor
    // defaulted `secret` to null and nothing complained.
    secret: missionSecret(),
    registry,
    failover,
    script: flag("script"),
    stallMs: numericFlag(argv, flag, "stall-ms", 600000),
    maxLaunches: numericFlag(argv, flag, "max-launches", 12),
    futileLimit: numericFlag(argv, flag, "futile-limit", 2),
    inertLimit: numericFlag(argv, flag, "inert-limit", 2),
    // How long the mission stalls waiting for a human to answer a queued
    // decision. Every one of its siblings above has had a flag for months; this
    // one did not, so the single bound that decides how long an unattended run
    // sits idle was the one thing an operator could not set. Found by watching a
    // live mission print `waiting up to 3600s` with the work already done and no
    // way to say "wait less than an hour".
    maxWaitMs: numericFlag(argv, flag, "max-wait-ms", 3600000),
    pollMs: numericFlag(argv, flag, "poll-ms", 120),
    // A hard ceiling on ONE launch. `--stall-ms` measures ledger MOVEMENT and
    // cannot see this: a participant appending an event every minute for nine
    // hours never stalls, and before this the only thing that stopped it was the
    // mission's whole wall-clock budget, eight hours later.
    launchTimeoutMs: numericFlag(argv, flag, "launch-timeout-ms", 3600000),
    // How much of one launch's output is kept. A bound on how much damage a tool
    // that says too much can do, not a guess at how much a tool says.
    transcriptBytes: numericFlag(argv, flag, "transcript-bytes", 4 * 1024 * 1024, { min: 1024 }),
    // Off unless asked for. See `shouldResume` in src/supervise.js: the cold
    // launch is the safe direction, and continuity is not free of correctness
    // consequences just because it is cheaper.
    resumeSessions: argv.includes("--resume-sessions"),
    onEvent: (e) => {
      const mark = { launch: C.cyan("▶"), complete: C.green("✓"), abandon: C.red("✗"),
                     quarantine: C.red("⚠"), "kill-stalled": C.yellow("⏱"),
                     "participant-finished": C.dim("·"), "skip-participant": C.dim("·"),
                     "withhold-capability": C.yellow("⊘") }[e.action] || C.dim("·");
      // The live stream is a progress indicator, not the record. Its job is to
      // show that something is happening; the ledger is what holds the full
      // text, and the summary below is what tells the reader what to do.
      //
      // Without this bound, `abandon` echoed the same 2,111-byte paragraph that
      // the summary was already about to present properly — so the fix appeared
      // twice, once unreadable, and the unreadable one came first. Each skip
      // reason has already streamed on its own line moments earlier, so nothing
      // here is lost.
      const line = e.reason.length > 120 ? e.reason.slice(0, 117).trimEnd() + "…" : e.reason;
      console.log(`  ${mark} ${e.action.padEnd(22)} ${C.dim(line)}${e.participant ? C.dim(" · " + e.participant) : ""}`);
    },
  });

  // Ctrl-C used to discard whether the participant actually died. Under
  // participant isolation it often does not — the child runs as a foreign uid —
  // and the operator walked away believing the user had stopped it.
  const stop = () => {
    const r = sup.stop();
    if (r && r.pid && !r.killed) {
      console.error(
        `\n${C.red("✗")} could not stop the participant (${r.why}). ` +
        `It is STILL RUNNING as pid ${r.pid}.\n` +
        `  Under participant isolation it runs as another user, so stopping it needs that user:\n` +
        `    sudo kill -9 ${r.pid}\n`,
      );
    }
    process.exit(130);
  };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  // The participant leads a process group of its own (so a stall or timeout
  // kill reaches its whole tree), which also means a closing terminal no longer
  // hangs it up directly — the shell signals THIS job, not the participant's.
  // So a hangup is forwarded too, but only when a terminal is attached: under
  // `nohup` stdin is not a TTY and SIGHUP is ignored on purpose, and installing
  // a handler here would un-ignore it and stop a night the operator detached.
  if (process.stdin.isTTY) process.on("SIGHUP", stop);

  console.log(`\n${C.cyan("◆")} ${C.bold(s0.id)} — supervising. nothing needs you unless it says so.\n`);
  const out = await sup.run();
  const s = fold(log.read());

  console.log("");
  if (out.phase === "COMPLETED") {
    console.log(`  ${C.green("✓ COMPLETE")} — verified, ${out.launches} participant launch(es)\n`);
    process.exit(0);
  }
  if (out.phase === "QUARANTINED") {
    console.log(`  ${C.red("⚠ QUARANTINED")} — ${s.quarantine?.question || out.reason}`);
    console.log(C.dim(`  this is the one thing that needs you. the runtime will not guess.\n`));
    process.exit(6);
  }
  // A refusal the reader has to parse is a refusal that gets ignored.
  //
  // This printed `out.reason` verbatim, which for the commonest abandon is four
  // participants' skip reasons joined into one 2,111-byte paragraph with the
  // actionable instruction somewhere inside it. Measured on a customer
  // walkthrough 2026-08-05: the fix (`stwin hooks install --claude`) was
  // present and unfindable.
  //
  // The full text is still on the ledger — `stwin status` and `stwin log` show
  // it — so nothing is lost by making the terminal legible. Each participant
  // gets one line, and any `run: <command>` inside its reason is lifted out as
  // the thing to actually do.
  if (out.skips?.length) {
    // D11: a refusal before any launch did not move the phase, so the headline
    // must not print the phase as if it were the outcome — `✗ EXECUTING` reads
    // as a mission that failed while executing.
    const lead = out.refused ? "refused before any launch" : out.phase;
    console.log(`  ${C.red("✗ " + lead)} — ${out.headline || "the mission could not proceed"}\n`);
    for (const s of out.skips) {
      // `run: …` is how every refusal in this runtime names its way out (B1b).
      // Splitting on it keeps the diagnosis and the instruction apart instead of
      // running them into one sentence.
      const m = /(^|\s)run:\s*(.+?)\s*(\(in .*\))?$/.exec(s.reason);
      const why = (m ? s.reason.slice(0, m.index) : s.reason).replace(/[.\s]+$/, "");
      console.log(`    ${C.bold(s.id.padEnd(12))} ${why}`);
      if (m) console.log(`    ${" ".repeat(12)} ${C.green("→")} ${C.bold(m[2])}`);
    }
    console.log(C.dim(`\n  the full reason is on the ledger: stwin status\n`));
  } else if (out.reason === "terminal") {
    // The supervisor's word for "this mission had already ended before this run
    // began". Printed bare, `✗ ABANDONED — terminal` named no way on. The word
    // itself is kept first: test/a-run-without-hooks-names-the-real-way-out
    // tells a run that met the OLD mission from one that met the new one by it,
    // and rewording it away would turn that assertion into one that never fails.
    console.log(`  ${C.red("✗ " + out.phase)} — terminal: this mission had already ended, and \`stwin run\` cannot reopen it\n`);
  } else {
    // A refusal moved no phase (D11, and D7's live-predecessor refusal), so
    // the phase is not the headline.
    console.log(`  ${C.red("✗ " + (out.refused ? "refused before any launch" : out.phase))} — ${out.reason}\n`);
  }
  // ABANDONED is settled: nothing moves a mission out of it (src/lifecycle.js),
  // so every way this run can end there names the one command that goes on —
  // a new mission, which `stwin start` begins and archives this one for.
  if (out.phase === "ABANDONED") console.log(`  ${C.bold("next:")} ${nextForPhase("ABANDONED")}\n`);
  // D11. The mission was NOT abandoned — say so, say where it is, and name the
  // command that goes on, which is this one again. Exit 12, not 7: a script
  // that reads 7 as "over, start another" would throw away a live mission.
  if (out.refused && out.phase !== "ABANDONED") {
    console.log(`  ${C.bold("next:")} the mission is still ${out.phase} — nothing was abandoned. ` +
      `Fix what is named above, then run \`stwin run\` again.\n`);
    process.exit(EXIT_PRECONDITION);
  }
  process.exit(7);
}


// ──────────────────────────────────────── decisions and envelopes ──
// The three ways a night survives a question: pre-authorise a bounded class
// before leaving, let a compensable effect proceed under a revocation window,
// or queue a real question with a default so silence still resolves.
function cmdPreauth(argv) {
  const log = openLog();
  const flag = (n, d) => { const i = argv.indexOf("--" + n); return i >= 0 ? argv[i + 1] : d; };
  if (argv[0] === "list") {
    const s = fold(log.read());
    if (!s.envelopes.size) return console.log(C.dim("\n  no envelopes\n"));
    console.log("");
    for (const e of s.envelopes.values()) {
      // `envelopeState` is what `coveredBy` enforces with, so the word printed
      // here is the answer every effect gets. This line used to check revoked
      // and expiry only, and printed `live` beside `1/1 used`.
      const st = envelopeState(e);
      const state = st === "revoked" ? C.red("revoked")
        : st === "expired" ? C.dim("expired")
        : st === "exhausted" ? C.dim("used up")
        : st === "invalid" ? C.red("invalid — covers nothing")
        : C.green("live");
      console.log(`  ${e.id}  ${state}  ${JSON.stringify(e.covers)}  ${C.dim(`${envelopeUses(e)} · until ${e.expiresAt}`)}`);
    }
    console.log("");
    return;
  }
  if (argv[0] === "revoke") {
    // This was an unvalidated append attributed to "human". With no id it wrote
    // `PreauthorizationRevoked {}` — a human decision naming nothing — printed
    // "revoked undefined" and exited 0. With a typo'd id it printed `revoked
    // env_TYPO…`, exited 0, and left the real envelope live: the operator was told
    // they had withdrawn a pre-authorisation that went on authorising effects all
    // night. The one command whose job is to take authority away must not be able
    // to report success without taking it away.
    const id = argv[1];
    if (!id) {
      die(`usage: stwin preauth revoke <envelope-id>\n` +
          `  ${C.dim("stwin preauth list — the envelopes that exist, and their ids")}`);
    }
    const env = fold(log.read()).envelopes.get(id);
    if (!env) {
      die(`no envelope ${id} — nothing was revoked\n` +
          `  ${C.dim("stwin preauth list — the ids that exist")}`);
    }
    if (env.revoked) {
      // Idempotent, and honest about it: the operator's intent already holds, so
      // this is not a failure, but it is not a second decision either.
      console.log(`  ${C.dim("already revoked")} ${id}\n`);
      return;
    }
    log.append("PreauthorizationRevoked", { id }, "human");
    return console.log(`  ${C.yellow("revoked")} ${id}\n`);
  }
  if (argv[0] === "suggest") return preauthSuggest(log, flag, argv);
  // A bare `JSON.parse` here threw `SyntaxError` with a Node stack at the
  // operator for `--covers '{kind:x}'` — on the one command typed by hand before
  // leaving a night unattended. `parseJsonArg` refuses in words and names the flag.
  const usage = `usage: stwin preauth --covers '{"kind":{"eq":"deploy"},"target.env":{"eq":"staging"}}' [--ttl 8h] [--max-uses 10]`;
  const covers = parseJsonArg(flag("covers"), "--covers", usage);

  // `--covers '{}'` parses to a truthy object, so the guard above waved it
  // through — and an empty matcher is vacuously true, so the envelope covered
  // *every* effect. An IRREVERSIBLE send to a customer list was authorised with
  // a live capability and no human, by a command whose entire purpose is to
  // bound what may happen while nobody is watching.
  //
  // The word "bounded" is in the README. An envelope that names no condition is
  // not a bounded class, it is the absence of policy, and it is the one thing a
  // pre-authorisation must never be able to express by accident.
  //
  // Refusing rather than narrowing: there is no safe interpretation of "cover
  // everything" to guess at, and guessing is how a gate licenses the action it
  // was built to withhold (R13).
  if (typeof covers !== "object" || Array.isArray(covers) || Object.keys(covers).length === 0) {
    die(`--covers must name at least one condition\n` +
        `  ${C.dim("an envelope with no conditions matches every effect, including irreversible ones,")}\n` +
        `  ${C.dim("which is not a pre-authorisation — it is the absence of policy.")}\n` +
        `  ${C.dim(`e.g.  --covers '{"kind":{"eq":"deploy"},"target.env":{"eq":"staging"}}'`)}`);
  }
  // SEC-11 round 2: the same condition validation a policy rule gets, plus a
  // bounded `kind` and paths an effect actually has. See `validateCovers`.
  const badCovers = validateCovers(covers);
  if (badCovers.length) {
    die(`--covers cannot be minted — nothing was issued\n` +
        badCovers.map((x) => `  ${C.dim("· " + x)}`).join("\n") + "\n" +
        `  ${C.dim(`e.g.  --covers '{"kind":{"eq":"deploy"},"target.env":{"eq":"staging"}}'`)}`);
  }
  // parseDuration throws on `--ttl abc`; the same refusal `stwin start` gives
  // for `--budget-wall abc`, rather than a stack trace out of cmdPreauth.
  const ttl = flag("ttl", "8h");
  let ttlMs;
  try { ttlMs = parseDuration(ttl); } catch (e) {
    die(`--ttl is unreadable — ${e.message}\n  ${C.dim("usage: stwin preauth --covers '<json>' --ttl <8h|30m|…>")}`);
  }
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const id = envelopeId(covers, expiresAt);
  // R11, verbatim: "what input makes this stop being a check rather than fail?"
  //
  // `Number("abc")` is NaN, which serialised to `"maxUses": null`, which
  // `preauth list` rendered as `∞`. A typed use-cap did not fail — it ceased to
  // exist, silently, on an envelope whose entire job is to bound what may
  // happen unattended. Same shape as `20-r`, where a numeric flag removed the
  // launch cap. `--max-uses 1O` (letter O) is the realistic typo.
  const rawMaxUses = flag("max-uses");
  let maxUses;
  if (rawMaxUses !== undefined) {
    maxUses = Number(rawMaxUses);
    if (!Number.isInteger(maxUses) || maxUses < 1) {
      die(`--max-uses must be a positive whole number, got ${JSON.stringify(rawMaxUses)}\n` +
          `  ${C.dim("an unreadable cap is not a loose cap — it is no cap, rendered as ∞.")}`);
    }
  }
  log.append("PreauthorizationIssued", { id, covers, expiresAt, maxUses }, "human");
  console.log(`\n  ${C.green("envelope")} ${id} — pre-authorised until ${expiresAt}`);
  console.log(C.dim(`  ${JSON.stringify(covers)}${maxUses ? ` · at most ${maxUses} uses` : ""}\n`));
}

/**
 * `stwin preauth suggest` — the exact shell commands the owner has approved at
 * least MIN_SUPPORT times and did not deny, and the envelope that would cover
 * exactly those strings. It never appends to the ledger. Issuing stays a human act.
 */
function preauthSuggest(log, flag, argv) {
  const ttl = flag("ttl", "12h");
  try { parseDuration(ttl); } catch { die(`--ttl ${JSON.stringify(ttl)} is not a duration (e.g. 12h)`); }
  const rawMax = flag("max-uses", "20");
  const maxUses = Number(rawMax);
  if (!Number.isInteger(maxUses) || maxUses < 1) {
    die(`--max-uses must be a positive whole number, got ${JSON.stringify(rawMax)}`);
  }
  const events = log.read();
  const s = fold(events);
  const r = suggestEnvelopes(s, events, { repo: REPO, secret: missionSecret() });
  const commands = r.candidates.map((c) => c.command);
  const line = envelopeCommand(commands, { ttl, maxUses });

  if (argv.includes("--json")) {
    console.log(JSON.stringify({ ...r, covers: commands.length ? coversFor(commands) : null, command: line, issued: false }));
    return;
  }
  const tally = `${r.belowSupport} below support · ${r.withDenial} with a denial` +
    (r.vetoedBySkippedDenial ? ` · ${r.vetoedBySkippedDenial} named by a denial under an unreadable key` : "") +
    (Object.keys(r.skipped).length ? ` · skipped ${JSON.stringify(r.skipped)}` : "");
  console.log("");
  if (!commands.length) {
    console.log(C.dim(`  no shell command has ${r.minSupport} human approvals and no denial, among the decisions this could read`));
    console.log(C.dim(`  ${tally}`));
    console.log(C.dim("  nothing was issued — the ledger was not written\n"));
    return;
  }
  console.log(`  ${commands.length} exact command(s) you approved at least ${r.minSupport} times and did not deny, among the decisions this could read:\n`);
  for (const c of r.candidates) {
    console.log(`    ${c.command}  ${C.dim(`${c.approvals} approvals · last ${c.lastTs}`)}` +
      (c.compound ? `  ${C.yellow("⚠ compound — read it before you cover it")}` : ""));
  }
  console.log(C.dim(`\n  ${tally}`));
  console.log(`\n  to pre-authorise exactly these strings and nothing else, you would run:\n\n    ${line}\n`);
  console.log(C.dim("  nothing was issued — the ledger was not written\n"));
}

function cmdDecisions() {
  const log = openLog();
  const s = fold(log.read());
  const p = pending(s);
  if (!p.length) return console.log(C.dim("\n  nothing is waiting on you\n"));
  console.log("");
  for (const d of p) {
    const left = Math.round((new Date(d.deadline) - Date.now()) / 60000);
    console.log(`  ${C.yellow("⏸")} ${d.id}  ${d.question}`);
    console.log(C.dim(`     defaults to "${d.byDefault}" in ${left}m · stwin decide ${d.id} --approve|--deny\n`));
  }
}

/**
 * Who answered, with the evidence for it. SEC-03, 2026-11-13.
 *
 * `stwin decide` wrote `author: "human"` for ANY caller, and a human answer is
 * Twin precedent: three of them and the Twin answers that class itself, nine
 * and it answers COMPENSABLE ones. So any ungoverned same-UID process — a root
 * fleet subagent, the child of an allowed `test.run` — could approve a queued
 * decision AND teach the Twin to approve the next ones, and the ledger said a
 * person did it.
 *
 * Three authors now, each named for what this process can actually tell:
 *
 *   "human"        stdin is a terminal AND the operator typed the choice back
 *                  at the prompt. Evidence of a person, not proof (a process
 *                  can allocate a pty) — but no longer a bare argv anything
 *                  can write. The only author that becomes Twin precedent
 *                  and is remembered across missions. Marks the mission
 *                  attended (HumanInput).
 *   "plane-relay"  `--relayed-from plane`: the morning decision bridge relays
 *                  an answer a signed-in person gave on the plane. The bridge
 *                  checks that; THIS process cannot — the flag is argv, and any
 *                  same-UID process can pass it. So the answer is applied and
 *                  recorded with where it came from, and it is NOT precedent:
 *                  counting it would reopen SEC-03 under another label. It DOES
 *                  mark the mission attended (HumanInput, with its author):
 *                  attendance only says someone answered — the plane answer was
 *                  a signed-in person — and confers no authority on the Twin.
 *   "unverified"   anything else (a script, a pipe, a hook). Applied, recorded
 *                  as such, never precedent, never attendance, and said so on
 *                  stderr.
 *
 * What would make a relayed answer precedent is a credential the participant
 * cannot read — e.g. an answer the plane signs and this CLI verifies. Not built.
 */
const RELAY_SOURCES = new Set(["plane"]);

function readTypedLine() {
  const buf = Buffer.alloc(256);
  let got = "";
  for (;;) {
    let n;
    try { n = readSync(0, buf, 0, buf.length, null); }
    catch (err) {
      if (err.code === "EAGAIN") { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); continue; }
      if (err.code === "EOF") break;
      throw err;
    }
    if (!n) break;
    got += buf.subarray(0, n).toString("utf8");
    if (got.includes("\n") || got.length > 1024) break;
  }
  return got.split("\n")[0].trim();
}

function cmdDecide(argv) {
  const log = openLog();
  const id = argv[0];
  const choice = argv.includes("--approve") ? "approve" : argv.includes("--deny") ? "deny" : null;
  if (!id || !choice) die("usage: stwin decide <id> --approve|--deny [--why \"…\"] [--relayed-from plane]");
  const s = fold(log.read());
  if (!s.decisions_pending.has(id)) die(`no pending decision ${id}`);
  const i = argv.indexOf("--why");
  const r = argv.indexOf("--relayed-from");
  const relayedFrom = r >= 0 ? argv[r + 1] : null;
  if (r >= 0 && !RELAY_SOURCES.has(relayedFrom)) {
    die(`--relayed-from ${JSON.stringify(relayedFrom ?? "")} is not a relay this runtime knows — one of: ${[...RELAY_SOURCES].join(", ")}`);
  }

  let author;
  if (relayedFrom) {
    author = "plane-relay";
  } else if (isatty(0)) {
    const q = s.decisions_pending.get(id);
    process.stderr.write(`\n  ${id}  ${q?.question ?? ""}\n  type "${choice}" to confirm (anything else cancels): `);
    const typed = readTypedLine();
    if (typed.toLowerCase() !== choice) die(`not confirmed — nothing was recorded; ${id} is still waiting on you`);
    author = "human";
  } else {
    author = "unverified";
  }

  resolveDecision(log, id, { choice, author, rationale: i >= 0 ? argv[i + 1] : null });
  // Attendance is a person's presence: "human" here, or a signed-in person on
  // the plane ("plane-relay"). An unverified answer is neither.
  if (author !== "unverified") log.append("HumanInput", { command: "decide", id, author });

  // Remember it beyond this mission. Only a human decision is evidence — a Twin
  // decision would be self-citation, a deadline default is not a judgement, and
  // an answer this process cannot attribute to a person is neither (SEC-03).
  const q = s.decisions_pending.get(id);
  const effect = q && s.effects.get(q.effectId);
  if (effect && author === "human") {
    remember(REPO, {
      missionId: s.id, seq: log.head().seq, choice,
      classKey: decisionClass(effect).key,
    }, missionSecret());
  }
  console.log(`  ${choice === "approve" ? C.green("approved") : C.red("denied")} ${id}${author === "human" ? "" : C.dim(` (author "${author}")`)}\n`);
  if (author === "unverified") {
    process.stderr.write(C.dim(`  recorded as "unverified": this was not run from a terminal, so nothing shows a person answered.\n` +
      `  the decision is applied; the Twin will not learn from it. answer from a terminal to answer as yourself.\n`));
  } else if (author === "plane-relay") {
    process.stderr.write(C.dim(`  recorded as relayed from the plane; the Twin does not learn from relayed answers (this process cannot verify the relay).\n`));
  }
}

/**
 * Settle every decision whose deadline has already passed — from a shell, with
 * nothing running.
 *
 * "Silence is a decision, and the deadline is when it is taken" was true only
 * while a supervisor happened to be awake. `applyDefaults()` in
 * `src/decisions.js` is correct and complete, and every one of its call sites
 * was inside the `run()` loop in `src/supervise.js`. It was imported into this
 * file and never called. So a mission whose run ended — finished, cancelled, or
 * killed — with questions queued kept them queued forever, and the deadline the
 * operator declared meant nothing once the process that watched it exited. The
 * ledger this was found on carried ten `DecisionQueued` records two days past
 * their declared deadlines and not one `DecisionResolved`. A mechanism that is
 * built and not connected is the one defect class in CLAUDE.md, and an unheld
 * deadline is the worst shape of it: the guarantee reads as present.
 *
 * Idempotent by construction rather than by a flag. The due set is recomputed by
 * folding the ledger, and a decision that has resolved is no longer pending, so
 * a second sweep finds nothing, writes nothing, and says so.
 *
 * There is deliberately no `--dry-run`. Previewing means restating
 * `applyDefaults`'s own due predicate here — including the rule that an
 * unreadable deadline is due NOW rather than never — and a second copy of that
 * predicate would drift from the first. `stwin decisions` is the preview, and it
 * prints every deadline.
 */
function cmdSweep() {
  const log = openLog();
  const s = fold(log.read());
  const openBefore = pending(s);

  // `applyDefaults` appends to the log; it does not mutate `s`. Everything read
  // out of `s` below is therefore the state as it was *before* the sweep, which
  // is what makes the "still open" and "still deferred" sets exact without a
  // second full read of the ledger.
  const applied = applyDefaults(log, s);
  const appliedIds = new Set(applied.map((d) => d.id));

  if (!applied.length) {
    if (!openBefore.length) return console.log(C.dim("\n  nothing to sweep — no decision is open\n"));
    console.log(`\n  ${C.dim(`nothing is due — ${openBefore.length} decision(s) open, none past its deadline`)}`);
    const next = openBefore[0];
    console.log(C.dim(`  soonest: ${next.id} defaults to "${next.byDefault}" at ${next.deadline}`));
    console.log(C.dim(`  see them all:  stwin decisions\n`));
    return;
  }

  // Echo the ledger rather than paraphrase it.
  //
  // The first draft of this loop printed `deadline <x> passed with no answer`
  // for every settled decision. For a decision whose deadline is unreadable that
  // sentence is false, and `applyDefaults` knows it — it writes `deadline "…" is
  // unreadable; the declared default applied immediately` instead. So the ledger
  // was right and the terminal said something else, which is R9 in one line and
  // the exact drift `resolve as resolveDecision` exists to prevent. Reading the
  // record back means this display cannot restate anything: whatever the ledger
  // got is what the operator is shown, including a rationale added later.
  const written = new Map(fold(log.read()).decisions_resolved.map((d) => [d.id, d]));
  console.log("");
  for (const d of applied) {
    const rec = written.get(d.id) || {};
    console.log(`  ${C.green("✓")} ${d.id}  →  ${C.bold(rec.choice ?? d.byDefault)} ${C.dim(`(author "${rec.author ?? "default"}")`)}`);
    if (d.question) console.log(C.dim(`     ${d.question}`));
    if (rec.rationale) console.log(C.dim(`     ${rec.rationale}`));
    console.log("");
  }
  console.log(`  ${C.green(`${applied.length} settled`)}${C.dim(", by the default their author declared when they were queued")}`);

  const stillOpen = openBefore.filter((d) => !appliedIds.has(d.id));
  if (stillOpen.length) console.log(C.dim(`  ${stillOpen.length} not yet due · stwin decisions`));

  // R10, and the same point src/supervise.js:1621 makes about
  // `settleDeferredEffects()`: `all-effects-resolved` reads the EFFECT, not the
  // decision. A sweep answers the question and does not execute what was waiting
  // on the answer — only a supervisor does that, and it must, so say so here
  // rather than let a green tick imply the mission is unstuck.
  const stuck = [...s.effects.values()].filter((e) => e.status === "DEFERRED" && appliedIds.has(e.decision));
  if (stuck.length) {
    console.log(C.dim(`\n  ${stuck.length} effect(s) are still DEFERRED. A sweep answers the question; it does not`));
    console.log(C.dim(`  carry out what was waiting on the answer. \`stwin run\` settles those.`));
  }
  console.log("");
}


// ──────────────────────────────────────────────────────────────── twin ──
// The Twin is inspectable or it is nothing. Every subcommand here answers a
// question an owner will actually ask: what have you learned, why did you do
// that, and how often have you been wrong.
function cmdTwin(argv) {
  const log = openLog();
  const events = log.read();
  const s = fold(events);
  const sub = argv[0] || "status";

  if (sub === "preferences") {
    const prefs = [...preferences(s, events, REPO, missionSecret()).values()].sort((a, b) => b.total - a.total);
    if (!prefs.length) return console.log(C.dim("\n  the Twin has learned nothing yet — it has seen no human decisions\n"));
    console.log(`\n  ${C.dim("what your decisions have taught it")}\n`);
    for (const p of prefs) {
      const conf = confidenceOf(p);
      const may = permitted(conf);
      const verdict = p.approve > 0 && p.deny > 0 ? C.red("contradicted")
        : p.total < MIN_SUPPORT ? C.dim(`needs ${MIN_SUPPORT - p.total} more`)
        : may.length ? C.green(`may decide ${may.join("/")}`) : C.yellow("not enough to act");
      console.log(`  ${p.key}`);
      console.log(C.dim(`     ${p.approve} approved · ${p.deny} denied · confidence ${conf} · ${verdict} · seqs ${p.evidence.join(",")}`));
    }
    console.log("");
    return;
  }

  if (sub === "why") {
    const id = argv[1];
    const made = events.filter((e) => e.type === "DecisionMade" && (!id || e.payload.decisionId === id));
    if (!made.length) return console.log(C.dim(`\n  no Twin decision${id ? ` ${id}` : ""} on record\n`));
    // Newest first — "why did you just do that" is the question people ask.
    for (const e of made.slice(-(id ? 1 : 5)).reverse()) {
      const p = e.payload;
      const mark = p.outcome === "abstain" ? C.dim("— abstained") : C.green(`→ ${p.outcome}`);
      console.log(`\n  ${C.bold(p.decisionId)} ${mark}   ${C.dim(`seq ${e.seq}`)}`);
      console.log(`    rule         ${p.rule}`);
      console.log(`    because      ${p.why}`);
      if (p.class) console.log(`    class        ${p.class.key}`);
      console.log(`    confidence   ${p.confidence}${p.permitted?.length ? C.dim(` (may decide ${p.permitted.join("/")})`) : ""}`);
      for (const pref of p.preferencesConsulted || [])
        console.log(`    precedent    ${pref.support}× at ledger seq ${pref.evidenceSeqs.join(", ")}`);
      if (p.counterfactual) console.log(`    would change ${C.dim(p.counterfactual)}`);
      console.log(C.dim(`    twin ${p.twinVersion} · bundle ${p.bundleDigest}`));
    }
    console.log("");
    return;
  }

  if (sub === "calibration") {
    const c = calibration(events);
    console.log(`\n  decided ${c.decided} · overridden by a human ${c.overridden} · regret ${(c.regretRate * 100).toFixed(1)}%`);
    for (const [rev, r] of Object.entries(c.byReversibility))
      console.log(C.dim(`    ${rev.padEnd(13)} ${r.decided} decided, ${r.overridden} overridden`));
    if (!c.decided) console.log(C.dim("    nothing decided yet — regret is undefined, not zero"));
    console.log("");
    return;
  }

  if (sub === "override") {
    // The morning review. This is the only input to calibration, and it is
    // deliberately a human action rather than something inferred.
    const id = argv[1];
    const i = argv.indexOf("--why");
    if (!id) die(`usage: stwin twin override <decisionId> --why "<what it got wrong>"`);
    const made = events.find((e) => e.type === "DecisionMade" && e.payload.decisionId === id);
    if (!made) die(`no Twin decision ${id}`);
    log.append("TwinOverridden", {
      decisionId: id, class: made.payload.class, was: made.payload.outcome,
      why: i >= 0 ? argv[i + 1] : null,
    }, "human");
    log.append("HumanInput", { command: "twin override", id });
    console.log(`  ${C.yellow("overridden")} ${id} — recorded against the Twin's calibration\n`);
    return;
  }

  const c = calibration(events);
  const prefs = preferences(s, events, REPO, missionSecret());
  console.log(`\n  ${C.bold("Twin")} ${TWIN_VERSION}  ${C.dim(`bundle ${TWIN_BUNDLE}`)}`);
  console.log(`  classes learned   ${prefs.size}`);
  console.log(`  decisions made    ${c.decided}  ${C.dim(`(${events.filter((e) => e.type === "DecisionMade" && e.payload.outcome === "abstain").length} abstentions)`)}`);
  console.log(`  regret            ${c.decided ? (c.regretRate * 100).toFixed(1) + "%" : C.dim("undefined — nothing decided yet")}`);
  console.log(C.dim(`\n  stwin twin preferences | why [id] | calibration | override <id>\n`));
}


// ──────────────────────────────────────────────────────────────── cost ──
// The runtime does not call models, so it cannot know what a mission cost. A
// participant reports it, and until one does the money budget is displayed as
// unmeasured rather than as zero.
function cmdCost(argv) {
  const log = openLog();
  const i = argv.indexOf("--usd");
  const usd = i >= 0 ? Number(argv[i + 1]) : NaN;
  if (!Number.isFinite(usd) || usd < 0)
    die(`usage: stwin cost --usd <amount> [--note "…"] [--tokens-in N --tokens-out N [--tokens-cached N]]`);
  const n = argv.indexOf("--note");

  // Tokens are reported whole or not at all. `--tokens-in` without
  // `--tokens-out` is refused rather than recorded: half a measurement
  // displayed as a sum is the same lie as a zero nobody measured. A report
  // with no token flags at all stays legal — participants that cannot
  // measure exist, and the ledger records that fact as `tokens: null`.
  const raw = (name) => { const k = argv.indexOf(name); return k >= 0 ? (argv[k + 1] ?? "") : null; };
  const rawIn = raw("--tokens-in"), rawOut = raw("--tokens-out"), rawCached = raw("--tokens-cached");
  let tokens = null;
  if (rawIn !== null || rawOut !== null || rawCached !== null) {
    const tin = Number(rawIn), tout = Number(rawOut), tcached = rawCached !== null ? Number(rawCached) : null;
    const ok = (v) => Number.isFinite(v) && v >= 0;
    if (rawIn === null || rawOut === null || !ok(tin) || !ok(tout) || (rawCached !== null && !ok(tcached)))
      die(`tokens must be a complete, non-negative measurement: --tokens-in N --tokens-out N [--tokens-cached N]`);
    tokens = { input: tin, output: tout, cachedInput: rawCached !== null ? tcached : null };
  }

  log.append("BudgetConsumed", { usd, note: n >= 0 ? argv[n + 1] : null, tokens }, fold(log.read()).participant);
  const s = fold(log.read());
  console.log(`  recorded $${usd.toFixed(2)} · ${budgetFmt(s)}\n`);
}


// ─────────────────────────────────────────────────────────────── hooks ──
async function cmdHooks(argv) {
  const sub = argv[0];
  if (sub !== "install") {
    die("usage: stwin hooks install [--claude|--cursor] [--force]\n" +
        `  ${C.dim("wires PreToolUse/PostToolUse (Claude Code) and preToolUse/postToolUse (Cursor) to effect propose")}`);
  }

  // Loaded here, not at the top of the file, so the hooks assets are a
  // dependency of this one command rather than of the whole CLI (see the note
  // by the imports). The dispatcher already awaits every command.
  const { installHooks } = await import("../src/hooks.js");

  let target = "both";
  if (argv.includes("--claude")) target = "claude";
  if (argv.includes("--cursor")) target = "cursor";
  const force = argv.includes("--force");

  const { dest, wrote } = installHooks(REPO, {
    force,
    target,
    stwinBin: join(dirname(fileURLToPath(import.meta.url)), "stwin.js"),
  });

  console.log(`\n${C.cyan("◆")} hook installer\n`);
  console.log(`  scripts       ${C.bold(dest)}`);
  if (wrote.claude) console.log(`  claude        ${C.green("✓")} .claude/settings.json`);
  else console.log(`  claude        ${C.dim("unchanged")}`);
  if (wrote.cursor) console.log(`  cursor        ${C.green("✓")} .cursor/hooks.json`);
  else console.log(`  cursor        ${C.dim("unchanged")}`);

  // The closing line answers "what now?", so it has to know where the mission
  // actually is. It used to print "start a mission first" UNCONDITIONALLY —
  // including on a repo whose mission was EXECUTING and whose install had just
  // succeeded (measured 2026-08-21, live run: settings.json written, three hook
  // files landed, and the output still said to go start a mission). A success
  // that prints the failure's instructions teaches the operator to re-run the
  // command and to trust the tool a little less each time.
  // `fold([])` answers DRAFT, so an empty ledger and no ledger both look like a
  // phase. "There is no mission" has to be read off the events themselves —
  // zero events is the no-mission case, whatever the fold defaults to.
  let phase = null;
  try {
    const events = new Log(HOME).read();
    if (events.length > 0) phase = fold(events).phase ?? null;
  } catch { /* no mission home yet, or unreadable — same answer either way */ }
  if (phase === "EXECUTING" || phase === "RECOVERING" || phase === "VERIFYING") {
    console.log(`\n  ${C.dim(`the mission here is ${phase} — these hooks govern it from the next tool call`)}\n`);
  } else if (phase === "COMPLETED" || phase === "ABANDONED") {
    // A SETTLED mission is over: nothing moves it out of COMPLETED or ABANDONED
    // (src/lifecycle.js, SETTLED), so `stwin run` cannot take it anywhere — the
    // line below used to say it could, and the run that followed answered
    // "ABANDONED — terminal". A first `stwin run` without hooks used to be the
    // commonest way here; since D11 it refuses without abandoning, and the
    // mission stays live. The way on from a settled one is a new mission, which
    // `stwin start` begins and archives this one for (see archiveSettledLedger).
    console.log(`\n  ${C.dim(`the mission here is over (${phase}) — \`stwin run\` cannot reopen it. ` +
      `Start a new one: \`stwin start "<goal>"\` archives this one, and these hooks govern the new one`)}\n`);
  } else if (phase && phase !== "ARCHIVED") {
    console.log(`\n  ${C.dim(`mission is ${phase} — hooks govern only during EXECUTING; \`stwin run\` takes it there`)}\n`);
  } else {
    console.log(`\n  ${C.dim("start a mission first: stwin init && stwin start \"…\" — hooks govern only during EXECUTING")}\n`);
  }
}

/**
 * POSIX single-quoting, the only string-to-shell-word function that is total.
 *
 * `'` … `'` is literal for every byte a shell can carry — metacharacters,
 * newlines, backslashes, double quotes — with exactly one exception, the single
 * quote itself, which is closed, escaped and reopened as `'\''`. There is no
 * input for which this produces a word other than the original, which is the
 * property the caller below needs and the reason no cleverer scheme is used: a
 * suggestion that quotes MOST strings correctly is a suggestion that silently
 * runs a different command than the one the founder typed, and that is strictly
 * worse than printing nothing.
 *
 * `src/command.js`'s tokeniser implements the same two rules — a single-quoted
 * span has no escapes inside it, and an unquoted backslash escapes the next
 * character — so one function is correct for BOTH layers the suggestion below
 * has to survive: the founder's shell, and then stwin's own argv tokeniser.
 */
function shQuote(s) {
  return "'" + String(s).split("'").join("'\\''") + "'";
}

/**
 * THE REWRITE THE REFUSAL ALREADY KNEW AND DID NOT PRINT.
 *
 * MEASURED 2026-09-18, eight real missions started by hand: two were refused at
 * `stwin init --done-when` for needing a shell, on the two shapes a founder
 * actually reaches for —
 *
 *     python3 cli.py --json | python3 -c "…"          a pipe
 *     test "$(python3 cli.py --version)" = "1.2.3"    a command substitution
 *
 * The refusal is correct and names both the reason and the remedy ("re-author it
 * as argv — an explicit `sh -c '…'` is argv"). What it did not do is PERFORM the
 * remedy. The founder is then left to nest a double-quoted `python3 -c` inside a
 * double-quoted `sh -c` inside a single-quoted shell argument, by hand, and the
 * quoting is the only hard part of the whole task. That is the moment the user stops.
 *
 * The runtime holds every input the rewrite needs — the offending string, and
 * the knowledge that `sh -c <string>` is the accepted argv form — so it renders
 * the line and the user pastes it.
 *
 * TWO THINGS THIS DELIBERATELY DOES NOT DO.
 *
 * It does not accept the original. The refusal stays a refusal and the command
 * still exits non-zero: `--done-when` reaches this runtime from the wire as well
 * as from a keyboard (`machine_queue.done_when`), and "we refused it, then ran
 * it through a shell for you anyway" is the G-4 hole with a friendlier message
 * on it. The founder re-runs the printed line, and that second act is the
 * consent.
 *
 * It does not guess. A suggestion is printed ONLY when the tokeniser's own
 * answer is `needsShell` — the command is well formed and merely needs a shell
 * to compose. A string refused for being MALFORMED (an unbalanced quote, a
 * trailing backslash) is just as malformed inside `sh -c`, and wrapping it would
 * offer a fix that fails identically one command later.
 *
 * @param {string} command
 * @returns {string|null} a paste-ready `stwin init --done-when …` line, or null
 */
function shellRewriteFor(command) {
  if (!command) return null;
  const t = tokenizeCommand(command);
  if (t.ok || !t.needsShell) return null;
  // Layer A — the value stwin's tokeniser must see: `sh -c <original>`.
  // Layer B — that whole value quoted for the shell the founder pastes into.
  return `stwin init --done-when ${shQuote(`sh -c ${shQuote(command)}`)}`;
}

// ──────────────────────────────────────────────────────────────── init ──
// The way in. A mission needs a contract and a policy; before this command
// existed you had to write both by hand, so the honest answer to "what do I
// run" was "nothing yet".
// `stwin init` — read the repository and write the two files a mission needs.
//
// The defect this function used to have was not in any line of it. `init` wrote
// "your existing tests pass" as the whole contract; `cmdStart` refuses a
// contract that is already satisfied; and the two facts never met. On any
// repository whose tests passed — the normal state of a repository — `init`
// printed `next: stwin start`, and `stwin start` then refused. The documented
// quickstart terminated at command two and had done so for three sessions.
//
// The fix is the wiring, not a message: `init` now asks the question `start`
// asks, through **the same function** (`contractSatisfiedAlready`), so the two
// commands cannot disagree about what a usable contract is. A predicate
// evaluated by one code path and enforced by another is the shape that produced
// this defect, and re-checking with a second, cheaper predicate here would
// rebuild it.
//
// A contract needs two halves and `init` can only infer one of them:
//   · what the work must not break  — the inferred test command. Inferable.
//   · what the work must make true  — `--done-when`. NOT inferable from a
//     repository, because it is a statement about work that has not happened.
// So when the inferred half is already true and no `--done-when` was supplied,
// `init` refuses to write a contract and says what to supply. Writing the
// tautology and letting `start` reject it is what it used to do.
function cmdInit(argv) {
  const found = inspect(REPO);
  const force = argv.includes("--force");

  // `--done-when` as the last argument reads argv[i+1] === undefined. Left
  // there, the flag silently becomes "no --done-when given" and init refuses
  // with advice the user has already followed — the `20-r` shape, where a
  // missing value removes a check rather than failing it (R11). Refuse instead.
  const dwIndex = argv.indexOf("--done-when");
  if (dwIndex >= 0 && (argv[dwIndex + 1] === undefined || argv[dwIndex + 1].startsWith("--"))) {
    die(`--done-when needs a value\n` +
        `  ${C.dim(`usage: stwin init --done-when "<command that fails now and passes when done>"`)}`);
  }
  const doneWhen = dwIndex >= 0 ? argv[dwIndex + 1] : null;
  // Repeatable, because a mission rarely has exactly one non-negotiable and
  // joining them with a comma would make one unenforceable sentence out of four.
  // Declared, never inferred: a constraint parsed out of the goal would be a
  // guess wearing a contract's authority. See src/constraint.js.
  const declared = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== "--constraint") continue;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) {
      die(`--constraint needs a value\n  ${C.dim('stwin init --constraint "never import node:fs"')}`);
    }
    declared.push(v);
  }

  console.log(`\n${C.cyan("◆")} reading ${C.bold(REPO.split("/").pop())}…\n`);
  if (found.evidence.length) found.evidence.forEach((e) => console.log(C.dim("  " + e)));
  else console.log(C.dim("  nothing recognised — you will need to fill in contract.json yourself"));

  const contract = contractFor(found, { doneWhen, constraints: declared });

  // Both refusals below write `stwin.policy.json` and then exit 1. That is
  // deliberate and guarded — the policy does not depend on the goal, so refusing
  // the contract should not cost the user the half that *was* inferable.
  //
  // What was missing is that they never said so. Walking the front door on a
  // fresh repository: `stwin init` printed a refusal, exited 1, and left a file
  // the user never saw mentioned — which `git add -A` then staged. A write the
  // operator is not told about is indistinguishable from a bug, and the fix is
  // to name it, not to stop doing it. `announce` is called on every path that
  // writes, so a path added later cannot silently skip it.
  const announce = (wrote) => {
    if (wrote.length) console.log(`\n  ${C.dim(`wrote ${wrote.join(", ")} — the half that does not depend on the goal`)}`);
  };

  if (!contract.outcomes.length) {
    const wrote = writeIfAbsent("stwin.policy.json", policyFor(), force) ? ["stwin.policy.json"] : [];
    console.log(`\n  ${C.yellow("⚠ no test command found, and no --done-when given")}`);
    console.log(C.dim(`  A mission cannot finish without one — "done" would mean nothing.`));
    console.log(C.dim(`  Supply the command that proves the work happened:`));
    console.log(C.dim(`      stwin init --done-when "<command that fails now and passes when done>"`));
    announce(wrote);
    console.log("");
    die("no outcome — refusing to write a contract that cannot be graded");
  }

  // Report each predicate's state now, rather than letting a mission discover
  // at completion that the command never worked.
  console.log(`\n  ${C.dim("a mission will be finished when all of these pass, checked by a process that did not do the work:")}`);
  const state = [];
  for (const o of contract.outcomes) {
    if (!o.run) { console.log(`    ${C.dim("·")} ${o.assert} ${o.pattern || ""}`); continue; }
    const t = tryCommand(REPO, o.run);
    state.push({ o, t });
    if (t.ok) console.log(`    ${C.green("✓")} ${o.run}   ${C.dim(t.detail + " — the regression half")}`);
    else {
      console.log(`    ${C.red("✗")} ${o.run}`);
      console.log(`      ${C.dim(t.detail)}`);
    }
  }

  // A predicate that cannot be executed at all is not a predicate. `--done-when`
  // is typed by a human under time pressure; a typo here becomes an INCONCLUSIVE
  // verdict after a night of work, which is the cost this check exists to avoid.
  const dw = state.find(({ o }) => o.id === "done-when");
  if (dw && !dw.t.ran) {
    const rewrite = shellRewriteFor(dw.o.run);
    die(`--done-when could not be executed: ${dw.t.detail}\n` +
        (rewrite
          ? `  ${C.bold("this is the same predicate as argv — paste it:")}\n` +
            `      ${rewrite}\n` +
            `  ${C.dim("`sh -c` is one argv word plus its script, so the shell is named rather than implied;")}\n` +
            `  ${C.dim("nothing was written and nothing was run — re-running the line above is what accepts it.")}\n`
          : "") +
        `  ${C.dim("a predicate the runtime cannot run is not a definition of done.")}`);
  }

  // The decisive question, asked with the function `start` uses. If these two
  // ever disagree, the quickstart breaks again — so they are the same call.
  const baseRev = git(["rev-parse", "HEAD"]) || null;
  let already = contractSatisfiedAlready(contract, REPO, baseRev);

  // A green suite and no `--done-when` is not a misspecified contract, it is
  // an unspecified one — and refusing it here is what stopped every objective
  // on a healthy repository from starting (2026-09-17 audit §3). The inferred
  // contract is kept as the regression half and a `work` outcome is added
  // that is false until the tree changes; see `synthesizeWork` in src/init.js
  // for the whole argument. A supplied `--done-when` never reaches this
  // branch, and one that already passes keeps the refusal below.
  let written = contract;
  if (already.satisfied && !doneWhen && isInferredOnly(contract)) {
    written = synthesizeWork(contract);
    const again = contractSatisfiedAlready(written, REPO, baseRev);
    if (again.satisfied) {
      die(`the synthesised contract is already satisfied — refusing to write a contract that can be completed with nothing done`);
    }
    console.log(`\n  ${C.yellow("every predicate above already passes and no --done-when was given.")}`);
    console.log(C.dim(`  Kept as the regression half, and a \`work\` outcome added that is false until the tree changes:`));
    console.log(`    ${C.red("✗")} work   ${C.dim("changes_under .  — no tracked file differs from " + (baseRev || "HEAD").slice(0, 7) + " yet")}`);
    console.log(C.dim(`  Synthesised shape: ${written.synthesized}. The founder grades the change; a --done-when still wins:`));
    console.log(C.dim(`      stwin init --force --done-when "<command that fails now and passes when done>"`));
    already = again;
  }

  if (already.satisfied) {
    const wrote = writeIfAbsent("stwin.policy.json", policyFor(), force) ? ["stwin.policy.json"] : [];
    console.log(`\n  ${C.yellow("✗ every predicate above already passes, so this contract cannot be failed.")}`);
    console.log(C.dim(`  A mission graded on it has exactly one possible ending: COMPLETE, with nothing done.`));
    console.log(C.dim(`  \`stwin start\` refuses that, so writing it would hand you a file the next command rejects.\n`));
    if (doneWhen) {
      console.log(`  ${C.dim("--done-when was supplied but it already passes:")}  ${doneWhen}`);
      console.log(C.dim(`  Name something that is false right now and that the work will make true.\n`));
    } else {
      console.log(`  ${C.bold("supply what the work must make true:")}`);
      console.log(C.dim(`      stwin init --done-when "<command that fails now and passes when done>"\n`));
      console.log(C.dim(`  e.g.  --done-when 'python3 -m pytest tests/test_v2.py'      # a test you wrote first`));
      console.log(C.dim(`        --done-when '! grep -rq "utcnow(" src/'              # a migration finished`));
      console.log(C.dim(`        --done-when 'curl -fsS localhost:8080/healthz'       # a service that starts\n`));
    }
    announce(wrote);
    if (wrote.length) console.log("");
    die("refusing to write a contract that is already satisfied");
  }

  const wrote = [];
  if (writeIfAbsent("contract.json", written, force)) wrote.push("contract.json");
  // The contract is handed to the policy so the two files this command writes in
  // the same second cannot contradict each other — see `contractCommandRule`.
  // The two refusal paths above deliberately pass nothing: there is no valid
  // contract there to permit the commands of.
  if (writeIfAbsent("stwin.policy.json", policyFor(written, REPO), force)) wrote.push("stwin.policy.json");
  if (ignoreRuntimePaths()) wrote.push(".gitignore");
  // What was written is said LAST, as a ✓, after the next steps — see the end
  // of this function for why the order is the contract.

  // Only a contract that was MEASURED is "false right now". `contractSatisfied-
  // Already` evaluates it on a clean checkout of HEAD; with no HEAD there is
  // nothing to check out, the registry refuses, and it fails OPEN, recording
  // `out.unchecked` that nothing reads — so this line used to call a contract
  // false that nothing had evaluated. The honest word is UNKNOWN. `init` still
  // writes the files: writing a contract before the first commit is ordinary,
  // and test/fleet pins that it works.
  //
  // `start` does NOT refuse a repository with no commits. It did for one batch
  // (4cfc1b5), and an embedding host's fixtures that `git init` without
  // committing went red when vendored; whether start should refuse is a founder decision, so
  // the non-breaking default stands and this sentence claims nothing about it.
  if (baseRev) {
    console.log(`\n  ${C.green("this contract is false right now.")} ${C.dim("The work is what makes it true.")}`);
  } else {
    const where = git(["rev-parse", "--git-dir"])
      ? "this repository has no commits yet"
      : "this directory is not a git repository";
    console.log(`\n  ${C.yellow(`this contract was not measured — ${where}, so whether it is false right now is UNKNOWN.`)}`);
    console.log(C.dim(`  commit once to measure it against that commit.`));
  }

  // The advertised path must be the path that WORKS — the same defect as the
  // one recorded above `cmdInit`, one command later.
  //
  // That note says: `init` printed `next: stwin start`, and `start` then
  // refused, so the documented quickstart terminated at command two. This
  // printed `next: stwin start` then `stwin run --failover claude-code`, and
  // `run` refuses a hook-governed participant whose hooks are not installed
  // (src/participant.js `governed()`). So the quickstart terminated at command
  // THREE, and a customer walking the README hit it.
  //
  // Measured 2026-08-05 on a clone of the published repo: init → start → run
  // ended `ABANDONED` after 351 seconds with zero `Effect*` events, the work
  // done but uncommitted, and the agent asking a human for approval. The same
  // journey with hooks installed completes in 50 seconds.
  //
  // Asked, not assumed: the line only appears when the hooks are actually
  // absent, so a repository that already has them is not nagged. `governed()`
  // is the same function `run` will use to decide, which is what stops these two
  // from drifting apart again — a message that merely mentions hooks would go
  // stale the moment the check changes.
  // The REAL adapter from the registry, never a literal written here.
  //
  // `governed()` keys on what is LAUNCHED — `governance: "hooks"` on the adapter
  // — not on the id, because an adversary controls ids via participants.json. A
  // hand-written `{id:"claude-code"}` therefore carries no `governance` field,
  // `governed()` returns ok, and this line silently never fires. It did exactly
  // that on the first attempt: the hint was absent both with hooks and without,
  // which is R11 in one line — the check did not fail, it ceased to exist.
  const needsHooks = !governed(new ParticipantRegistry().get("claude-code"), REPO).ok;

  // THE SAME DEFECT, A FOURTH TIME, ONE COMMAND FURTHER ALONG.
  //
  // `test/attack/the-quickstart-does-not-terminate-at-command-three.test.js`
  // opens by counting three occurrences of one shape: `init` advertises a next
  // command that the machine will then refuse. Measured 2026-08-21, this is the
  // fourth. On a host where participant isolation is required and no participant
  // user is resolvable — which is EVERY machine a stranger installs this on,
  // because `stwin-agent` does not exist until somebody provisions it — the
  // advertised final command refuses every adapter in the registry:
  //
  //   $ stwin run --failover claude-code
  //     claude-code  participant isolation required …
  //     cursor       participant isolation required …
  //
  // and the line that sent their there ended in "# then walk away".
  //
  // The fix is the one this file already uses for hooks: say it at `init`, where
  // the fix is cheap and the user is still at the keyboard, instead of at `run`, after
  // the user has gone. What must NOT happen is the R11 shape described above — a hint
  // that quietly ceases to exist. So the check is asked of the same resolver the
  // launch path uses, and the guard test asserts BOTH directions: present when
  // the machine cannot launch, absent when it can.
  const isolation = assertParticipantIsolation();

  console.log(`\n  ${C.bold("next:")}  stwin start "<what you want done>"`);
  if (needsHooks) {
    console.log(`         ${C.bold("stwin hooks install")}                 ${C.dim("# required: run refuses an ungoverned agent")}`);
  }
  // No "walk away" when the machine cannot launch. Promising it to someone
  // whose next command cannot start a participant is the whole defect, not a
  // wording problem.
  console.log(isolation.ok
    ? C.dim(`         stwin run --failover claude-code    # then walk away`)
    : `         stwin run --failover claude-code`);

  // THE END OF init IS ITS VERDICT, AND IT IS AT MOST TWO LINES AFTER THE LAST ✓
  // (test/a-first-run-names-its-next-step). The last ✓ is what init did; what
  // follows it is only what this machine still cannot do. Before, the files
  // written were said in the middle, and the output ended in a five-line red
  // paragraph — a reason that pointed at a file this package does not ship, and
  // the fix last — twelve lines after the last ✓. A first run reads the end.
  if (wrote.length) console.log(`\n  ${C.green("✓")} wrote ${wrote.join(", ")}`);
  if (isolation.ok) {
    console.log("");
    return;
  }
  // The full text is still `isolation.reason`, the refusal the launch path
  // itself returns. The common case — isolation required and no participant
  // user resolved — gets a short reason; any other refusal (a sudo preflight
  // failure, a same-uid participant user) is named as is, because the opt-in
  // below may not be its way out.
  const why = isolation.status?.status === "incomplete"
    ? "uid isolation is required and no participant user can do governed work"
    : isolation.reason;
  console.log(`${wrote.length ? "" : "\n"}  ${C.red("✗")} ${C.bold("but `stwin run` cannot start a participant on this machine yet:")} ${C.dim(why)}`);
  console.log(`    ${C.dim("same-uid, without uid isolation:")} ${C.bold("STWIN_ALLOW_SAME_UID_PARTICIPANT=1 STWIN_PARTICIPANT_SAME_UID=1 stwin run …")}\n`);
}

/**
 * Keep the runtime's own files out of the user's commits.
 *
 * `git add -A` after one mission staged three runtime-owned paths:
 *
 *     .stwin/events.jsonl        the ledger
 *     .stwin/head.json           the head cache
 *     .stwin-precedents.jsonl    what the Twin has learned
 *
 * This project's own `.gitignore` ignores exactly these, and the comment beside
 * the precedent store says why: *"Committing it would ship one operator every
 * other operator noticed."* `src/precedent.js` goes further — the forged-
 * precedent attack works partly because the store "was not even ignored", and
 * three appended lines flip the Twin from abstain to approve. So this is a
 * security consequence, not tidiness.
 *
 * Appends only what is missing, never rewrites, and never touches a line the
 * user wrote. Returns whether it changed anything.
 */
function ignoreRuntimePaths() {
  const path = join(REPO, ".gitignore");
  const wanted = [".stwin/", ".stwin-precedents.jsonl"];

  let existing = "";
  try { existing = readFileSync(path, "utf8"); } catch { /* absent — we create it */ }

  const present = new Set(existing.split("\n").map((l) => l.trim()));
  const missing = wanted.filter((w) => !present.has(w));
  if (!missing.length) return false;

  const block = `${existing && !existing.endsWith("\n") ? "\n" : ""}` +
    `${existing ? "\n" : ""}# stwin runtime state — the ledger, its cache, and what the Twin learned.\n` +
    `# Committing the precedent store ships one operator's judgement to everyone else.\n` +
    `${missing.join("\n")}\n`;
  try { writeFileSync(path, existing + block); } catch { return false; }
  return true;
}

/** Write a file unless it exists, unless --force. Returns whether it wrote. */
function writeIfAbsent(name, body, force) {
  const path = join(REPO, name);
  if (existsSync(path) && !force) {
    console.log(C.dim(`\n  ${name} exists — left alone (--force to overwrite)`));
    return false;
  }
  writeFileSync(path, JSON.stringify(body, null, 2) + "\n");
  return true;
}

// ──────────────────────────────────────────────────────────────── misc ──
function cmdLog(argv) {
  // The one command that must be able to read a damaged ledger: it is how you
  // find out what happened to it. Everything else refuses in `openLog`.
  const log = openLog({ tolerateDamage: true });

  // `read()` throws `LedgerCorrupt` on the first unparseable record, and it is
  // the first thing this function called — so the one command whose entire job
  // is to show you a damaged ledger died on the damage, with a stack trace,
  // before `verifyChain()` could say a word.
  //
  // Worse, it is the command the runtime *sends you to*: `status` refuses a
  // forged ledger with `read the damage:  stwin log`, and that instruction
  // terminated in a crash. A recovery path that cannot survive the thing it
  // recovers from is not a recovery path.
  //
  // Fixed here rather than in `read()`: every other caller SHOULD refuse a
  // ledger it cannot parse, and loosening the shared reader to help one command
  // would quietly loosen it for all of them.
  let events, corrupt = null;
  try {
    events = log.read();
  } catch (err) {
    if (err.name !== "LedgerCorrupt") throw err;
    corrupt = err;
    events = readFileSync(log.file, "utf8").split("\n").filter((l) => l.trim())
      .map((line, i) => {
        // A line that parses to something other than a record (`null`, `5`,
        // `[]`) is shown as damage too — dereferencing it here crashed the one
        // reader that exists to show damage.
        try { const v = JSON.parse(line); if (v && typeof v === "object" && !Array.isArray(v)) return v; } catch { /* shown below */ }
        return { __unparseable: true, seq: i + 1, line };
      });
  }
  const only = argv.includes("--effects") ? /^Effect/ : argv.includes("--decisions") ? /Decision|RuledOut/ : null;
  for (const e of events) {
    if (e.__unparseable) {
      // Shown, not skipped. A record this file cannot read is the most
      // important line in the output, and silently dropping it would make a
      // damaged ledger look merely short.
      console.log(`${C.red(String(e.seq).padStart(4))} ${C.red("UNPARSEABLE".padEnd(34))}${C.dim(e.line.slice(0, 90))}`);
      continue;
    }
    if (only && !only.test(e.type)) continue;
    const t = new Date(e.ts).toLocaleTimeString();
    console.log(`${C.dim(String(e.seq).padStart(4))} ${C.dim(t)} ${e.type.padEnd(24)} ${C.dim(JSON.stringify(e.payload).slice(0, 90))}`);
  }
  if (corrupt) {
    console.error(`\n${C.red("✗ ")}${corrupt.message}` +
      (corrupt.line ? C.dim(`  (record ${corrupt.line})`) : "") +
      `\n  ${C.dim("a break is never repaired automatically — it freezes the mission.")}`);
    process.exit(EXIT_FORGED);
  }
  const chain = log.verifyChain();
  // `keyed` is the difference between "nobody edited this by accident" and "nobody
  // edited this at all", and it used to be computed and thrown away — an unkeyed
  // chain printed the identical "chain intact" as an authenticated one. So the
  // ledger could be forged wholesale and this command, the one a human runs to ask
  // whether the history is sound, read exactly as reassuring. Never let the two
  // states look the same. (Adversarial audit, 2026-08-09.)
  if (chain.ok) {
    console.log(chain.keyed
      ? C.dim(`\n  chain intact · keyed head auth · ${chain.events} events · head ${chain.head.slice(0, 12)}`)
      : C.yellow(`\n  chain intact but UNKEYED · ${chain.events} events · head ${chain.head.slice(0, 12)}`)
        + C.dim(`\n  hash chain only: detects crash and casual edits, NOT a deliberate rewrite.`)
        + C.dim(`\n  a writer who recomputes the chain forges this history undetectably.`));
  } else {
    console.log(C.red(`\n  CHAIN BROKEN at seq ${chain.seq}`));
  }
  // Printed and exited 0, for the life of the project. A verdict nothing acts on
  // is decoration: this is the command a script runs to ask whether the ledger is
  // sound, and it answered "fine" either way.
  if (!chain.ok) process.exit(EXIT_FORGED);
}

// ─────────────────────────────────────────────────────────────── handoff ──
// The live ledger is local and must not be committed (a tracked ledger goes
// stale and is read as evidence by a mission that is not this one). A fresh
// clone therefore holds no mission at all. This is the copy that travels:
// stamped with its mission and its commit, so a reader can tell it is stale.
// See src/handoff.js and test/attack/the-handoff-survives-a-clone.test.js.
function cmdHandoff(argv) {
  const log = openLog();
  // Silently printing to stdout when `--out` is missing its value is how a
  // founder ends up with no file and no error. Every other flag refuses.
  const out = flagValue(argv, "out", null, () => "stwin handoff --out HANDOFF.md");
  const doc = compileHandoff(log.read(), { head: git(["rev-parse", "--short", "HEAD"]) || null });
  if (out === null) { console.log(doc); return; }
  const dest = resolve(REPO, out);
  try { mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, doc); }
  catch (err) { die(`cannot write ${out} — ${err.code || err.message}`); }
  console.log(`\n  ${C.green("wrote")} ${C.dim(out)}`);
  console.log(`  ${C.dim("safe to commit or send: it is stamped with its mission and its commit.")}`);
  console.log(`  ${C.dim("the live ledger is not — `stwin status` warns if it is tracked in git.")}`);
}

function cmdBrief() {
  // Build (or refresh) before compiling — `stwin brief` is how hooks tell the
  // agent to get CODE CONTEXT; an empty section here wastes the nudge.
  ensureGraph(REPO);
  const events = openLog().read();
  const s = fold(events);
  // The same inputs the supervisor's `writeBrief` passes. `stwin brief` is
  // what the hook tells a refused participant to run, and it used to compile a
  // brief WITHOUT the REPOSITORY postcard or the STANDARD — so the two routes
  // to "the brief" handed the model two different documents (audit §3: "the
  // CLI `stwin brief` omits even that").
  console.log(compileBrief(events, {
    git: `HEAD ${git(["rev-parse", "--short", "HEAD"])}`,
    graph: graphContext(REPO, s.goal),
    understanding: repoUnderstandingOf(REPO),
    standard: standardOf(REPO),
    rulings: founderRulingsOf(REPO),
    history: missionHistoryOf(REPO),
    learnings: assertedLearningsOf(REPO),
  }));
}

// ───────────────────────────────────────────────────────────── graph ──
// The code graph. `ensure` builds via the built-in native indexer (always),
// preferring an external `graphify` CLI only when already on PATH. `status`
// says what exists. Neither can fail a mission: the graph is an economy
// measure for the participant's context, not a gate.
function cmdGraph(argv) {
  const sub = argv[0] || "status";
  if (sub === "ensure") {
    const r = ensureGraph(REPO, { force: argv.includes("--force") });
    if (r.ok && existsSync(join(HOME, "events.jsonl"))) {
      const log = openLog();
      const s = fold(log.read());
      if (shouldRecordGraphIndex(s.graph?.digest, r)) {
        const payload = graphIndexEventPayload(REPO, s.goal, r);
        if (payload) log.append("GraphIndexed", payload, s.participant);
      }
    }
    if (r.built) {
      const via = r.builder ? ` · ${r.builder}` : "";
      console.log(`  built ${r.digest} · ${r.nodeCount} nodes · ${r.buildMs}ms${via}`);
    } else if (r.ok) {
      console.log(`  fresh ${r.digest} · ${r.nodeCount} nodes`);
    } else {
      console.log(`  no graph — ${r.reason}`);
      process.exitCode = argv.includes("--required") ? 1 : 0;
    }
    return;
  }
  if (sub === "status") {
    const st = graphState(REPO);
    if (!st.present) {
      console.log(`  no graph — ${st.reason} ${C.dim("(run: stwin graph ensure — built into stwin, no install)")}`);
      return;
    }
    console.log(`  ${st.stale ? C.yellow("stale") : C.green("fresh")} ${st.digest} · ${st.nodeCount} nodes · ${st.reason}`);
    if (st.stale) process.exitCode = 1;
    return;
  }
  die("usage: stwin graph ensure [--force] [--required] | stwin graph status");
}

function cmdRecord(argv) {
  const log = openLog();
  const [kind, ...rest] = argv;
  // The kinds come from the table the FOLD reads (src/state.js RECORD_KINDS), not
  // from a second literal here. `Object.hasOwn` because `kind` is a string the
  // participant chooses, and an object literal answers to names nobody put in
  // it: measured 2026-08-30, `stwin record toString '{"choice":"x"}'` exited 0
  // and appended an event whose `type` was `Object.prototype.toString` — which
  // serialises to NOTHING, so seq 15 went into the hash chain with no `type`
  // field at all, invisible to every reader of the ledger forever.
  const spec = recordKind(kind);
  // The usage check ran AFTER the parse, so `stwin record` with no arguments
  // died on `SyntaxError: Unexpected end of JSON input` and the usage message
  // this line exists to print was unreachable.
  if (!spec) die(`usage: stwin record ${Object.keys(RECORD_KINDS).join("|")} '<json>'`);
  // The example is GENERATED from the fields the readers actually read. It said
  // `{"text":"…"}` while `brief.js` rendered `d.choice`, so a participant that
  // obeyed this very line produced `- seq 6: undefined` in its successor's brief.
  const body = parseJsonArg(rest.join(" ") || undefined, "the record body",
    `usage: stwin record ${kind} '${recordUsage(kind)}'`);
  // An assumption's expiry is load-bearing — the frontier decides staleness
  // from it, and "in 2 hours" is not a timestamp anyone can compare. The fold
  // side fails closed on old ledgers; a NEW record is refused at the keyboard,
  // where the human who typed it can fix it in ten seconds.
  if (kind === "assumption" && body.expiresAt !== undefined &&
      !Number.isFinite(new Date(body.expiresAt).getTime())) {
    die(`expiresAt must be a timestamp Date can parse (ISO 8601), got "${body.expiresAt}"\n` +
        `  ${C.dim(`try: {"claim":"…","expiresAt":"${new Date(Date.now() + 2 * 3600e3).toISOString()}"}`)}`);
  }
  // A RECORD NOTHING CAN RENDER IS A RECORD THAT DID NOT HAPPEN.
  //
  // Until now `record` validated nothing but an assumption's expiry, so `{}` and
  // `{"foo":1}` were hash-chained into an append-only ledger and folded into
  // `s.decisions` — a claim carrying neither a choice nor a rationale, that no
  // reader can show and that nobody can ever contradict. In a runtime whose
  // whole claim is evidence, an unfalsifiable entry is worse than a bad help
  // string. Refused HERE, at the keyboard, where whoever typed it can still fix
  // it in ten seconds — the same place, and for the same reason, as the
  // `expiresAt` check above. Old ledgers are untouched: the fold reads every
  // shape this runtime ever advertised, so nothing already written goes blank.
  if (!isRenderableRecord(kind, body)) {
    die(`this ${kind} record carries no field any reader renders — it would reach ` +
        `your successor as "undefined", and nothing could ever contradict it\n` +
        `  ${C.dim(`the brief reads ${JSON.stringify(spec.head)}` +
                   (spec.body ? ` and ${JSON.stringify(spec.body)}` : "") + " from this record")}\n` +
        `  ${C.dim(`try: stwin record ${kind} '${recordUsage(kind)}'`)}`);
  }

  const event = log.append(spec.event, body, fold(log.read()).participant);

  // ACKNOWLEDGE THE WRITE.
  //
  // This command printed nothing and exited 0, so a participant could not tell
  // a successful append from a no-op. One of them wrote a one-word `probe`
  // entry to find out — into a ledger that cannot retract it — and then a
  // second entry explaining the first was noise (measured 2026-08-19). A write
  // path with no receipt makes junk in an append-only log a rational thing to
  // do. The receipt shows how the SUCCESSOR will read it, through the same
  // `readRecord()` the brief uses: "did it record" and "will it read" were the
  // two questions that came apart. See test/attack/a-record-write-has-a-receipt.test.js
  const shown = readRecord(kind, body);
  console.log(`\n  ${C.green("recorded")} ${C.dim(`seq ${event.seq} · ${event.hash.slice(0, 12)}`)}`);
  console.log(`  ${C.dim("your successor will read:")}`);
  console.log(`    ${shown.head}`);
  if (shown.body) console.log(C.dim(shown.body.split("\n").slice(0, 3).map((l) => `      ↳ ${l}`).join("\n")));
}

// ───────────────────────────────────────────────────────────── fleet ──
/** The subcommands `cmdFleet` dispatches, in the order it tests them. */
const FLEET_SUBCOMMANDS = ["init", "start", "run", "status", "report", "prune"];

async function cmdFleet(argv) {
  const sub = argv[0];
  const rest = argv.slice(1);
  const flag = (n, d) => { const i = rest.indexOf("--" + n); return i >= 0 ? rest[i + 1] : d; };

  const { fleetInit, fleetStart, fleetRun, fleetStatus, loadManifest, FleetError } =
    await import("../src/fleet/coordinator.js");
  const { formatFleetReport } = await import("../src/fleet/report.js");

  const keysHome = process.env.STWIN_KEY_HOME || join(homedir(), ".stwin", "keys");

  if (sub === "prune") {
    /* `removeAllStreamWorktrees` has existed since the fleet did, and until now
     * its only caller was its own test — the shape CLAUDE.md opens with, and one
     * this repository's own selfcheck baseline already recorded:
     *
     *   "removeAllStreamWorktrees() — NOT YET TRIAGED.
     *    Cleanup that never runs leaves worktrees on disk."
     *
     * Measured 2026-08-21 on the founder's workspace: 979 MB of stream
     * checkouts across thirteen archived ledgers, on an iCloud path. The
     * prediction was right and nobody was told loudly enough.
     *
     * It is a COMMAND rather than an automatic step at the end of a run,
     * because a stream worktree can hold work that was never merged, and this
     * runtime does not destroy unreviewed work on a schedule. Dry run first,
     * always: the operator sees the branches before anything is removed. */
    const { removeAllStreamWorktrees, isOwnWorktree } = await import("../src/fleet/worktree.js");
    /* The stream worktree was written by a participant, so git is run in it
     * the way the verifier runs it: no hook, fsmonitor or filter program the
     * checkout names (`git status` would otherwise run them for us). */
    const { verifierGit } = await import("../src/verify.js");
    const vgit = (cwd, args) => verifierGit(cwd, args,
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const fleetDir = join(REPO, ".stwin", "fleet");
    const wtRoot = join(fleetDir, "worktrees");
    if (!existsSync(wtRoot)) {
      console.log(`\n  ${C.green("✓")} no stream worktrees in ${wtRoot} — nothing to prune\n`);
      return;
    }
    const { readdirSync } = await import("node:fs");
    const streams = readdirSync(wtRoot);
    const commit = rest.includes("--yes");

    const force = rest.includes("--force");
    const removable = [], held = [];

    console.log(`\n  ${streams.length} stream worktree(s) in ${wtRoot}:\n`);
    for (const name of streams) {
      let branch = "?", changes = null, readable = true;
      const wt = join(wtRoot, name);
      /* A directory here with no `.git` of its own is answered for by the
       * PARENT repository, where `.stwin/` is ignored: `status` said "clean",
       * the row showed the operator's branch, and `--yes` deleted files that
       * were on no branch at all. Only a checkout whose top is this directory
       * is asked whether it is clean. */
      const own = isOwnWorktree(REPO, wt, vgit);
      if (own) {
        try {
          branch = vgit(wt, ["rev-parse", "--abbrev-ref", "HEAD"]);
          const st = vgit(wt, ["status", "--porcelain"]);
          changes = st ? st.split("\n").length : 0;
        } catch { readable = false; }
      } else readable = false;

      // A worktree git cannot read is NOT assumed clean. That inversion —
      // a failed measurement reporting as a safe one — is the shape this
      // runtime exists to refuse, and it is how a directory full of somebody's
      // work would be removed for looking tidy.
      const safe = readable && changes === 0;
      (safe || force ? removable : held).push(name);
      const state = !own ? C.red("not a worktree of its own (git would answer for the parent) — treated as holding work")
        : !readable ? C.red("git cannot read it — treated as holding work")
        : changes === 0 ? "clean"
        : C.yellow(`${changes} uncommitted change(s)`);
      console.log(`    ${C.bold(name)}  ${readable ? branch : "?"}  ·  ${state}`);
    }

    if (held.length) {
      console.log(`\n  ${held.length} worktree(s) hold work that is on no branch: ${held.join(", ")}`);
      console.log(`  Removing those destroys it. Commit or copy it first, or pass ${C.bold("--force")}.`);
    }
    if (!commit) {
      console.log(`\n  Nothing removed. A branch survives removal — a worktree is a checkout, not`);
      console.log(`  the commits. Re-run with ${C.bold("--yes")} to remove ${force ? "all of them" : "the clean ones"}.\n`);
      return;
    }
    if (!removable.length) {
      console.log(`\n  Nothing removed: every worktree holds unreviewed work.\n`);
      return;
    }
    if (force && held.length === 0 && removable.length === streams.length) {
      removeAllStreamWorktrees(REPO, fleetDir);
    } else {
      for (const name of removable) {
        const wt = join(wtRoot, name);
        try { execFileSync("git", ["-C", REPO, "worktree", "remove", "--force", wt], { stdio: "ignore" }); }
        catch { /* not registered — the directory removal below still applies */ }
        rmSync(wt, { recursive: true, force: true });
      }
      try { execFileSync("git", ["-C", REPO, "worktree", "prune"], { stdio: "ignore" }); } catch { /* best effort */ }
    }
    console.log(`\n  ${C.green("✓")} removed ${removable.length} stream worktree(s); their branches remain`);
    if (held.length && !force) console.log(`  kept ${held.length} holding unreviewed work\n`);
    else console.log();
    return;
  }

  if (sub === "init") {
    const streamsFile = flag("streams-file") || flag("streams");
    if (!streamsFile) die("usage: stwin fleet init --streams-file <path> [--goal \"…\"] [--done-when \"…\"]");
    try {
      const manifest = fleetInit(REPO, {
        streamsFile: resolve(REPO, streamsFile),
        goal: flag("goal"),
        doneWhen: flag("done-when"),
      });
      console.log(`\n${C.cyan("◆")} fleet ${C.bold(manifest.fleet_id)} initialized`);
      console.log(`  ${manifest.streams.length} stream(s) · parent: ${manifest.parent.goal}\n`);
    } catch (err) {
      if (err.name === "StreamsInvalid" || err.name === "FleetError") die(err.message);
      throw err;
    }
    return;
  }

  if (sub === "start") {
    try {
      const manifest = loadManifest(REPO);
      fleetStart(REPO, manifest);
      console.log(`\n${C.cyan("◆")} fleet ${C.bold(manifest.fleet_id)} started\n`);
    } catch (err) {
      if (err.name === "FleetError") die(err.message);
      throw err;
    }
    return;
  }

  if (sub === "run") {
    try {
      let manifest = loadManifest(REPO);
      if (!manifest.started_at) fleetStart(REPO, manifest);
      manifest = loadManifest(REPO);
      const failover = flag("failover", process.env.STWIN_FLEET_FAILOVER || "script");
      const concurrency = Number(flag("concurrency", "2")) || 2;
      const scriptFlag = flag("script");
      const { results, parentVerdict } = await fleetRun(REPO, manifest, {
        keysHome,
        failover,
        concurrency,
        ...(scriptFlag ? { script: resolve(REPO, scriptFlag) } : {}),
      });
      console.log("\n" + formatFleetReport(manifest, results, parentVerdict) + "\n");
      /* `[].every(…)` is TRUE, so a fleet that produced no stream results at
       * all used to exit 0 and print "0/0 streams verified · Parent contract:
       * PASS" — a clean success for a run that did nothing. Measured, not
       * reasoned about: a crashed run printed exactly that. A fleet with no
       * streams is not a passing fleet, it is an unmeasured one (§21, §38). */
      const ranAnything = results.length > 0;
      const allOk = ranAnything
        && results.every((r) => r.status === "completed")
        && parentVerdict?.passed;
      process.exit(allOk ? 0 : 7);
    } catch (err) {
      /* A FLEET THAT DIED STILL MEASURED SOMETHING, AND THE FOUNDER IS SHOWN IT.
       *
       * Every branch below used to end at `throw err` for anything that was not
       * a FleetError or ENOSPC — so a worker that threw (a worktree that will
       * not check out, a git checkout onto a dirty parent, a participant
       * adapter that is not installed) reached the terminal as a raw Node stack
       * trace, and the per-stream verdicts that HAD been reached were printed
       * nowhere. They were not lost: `fleetRun` saves the manifest after every
       * stream, so `stwin fleet status` could show them — but nothing said so,
       * and a stack trace is not a sentence a human can act on (R7).
       *
       * The report is rendered from the manifest rather than from `results`,
       * because `results` died with the throw and the manifest is what survived
       * it. The error is then re-raised unchanged: this prints what is known, it
       * does not swallow what went wrong. */
      if (err.name === "FleetError") die(err.message);
      if (err?.code === "ENOSPC" || /ENOSPC|no space left/i.test(err?.message || "")) {
        die(`fleet aborted — disk full (ENOSPC): ${err.message}`);
      }
      try {
        const { manifest, results } = fleetStatus(REPO);
        console.error("\n" + formatFleetReport(manifest, results, manifest.parent_verdict));
      } catch { /* no manifest to report from — the throw below is the answer */ }
      console.error(
        `  ${C.red("✗")} the fleet stopped before it finished: ${err.message}\n` +
        `  ${C.dim("the rows above are what was measured before it stopped, and are on the manifest.")}\n` +
        `  ${C.dim("`stwin fleet status` repeats them; `stwin fleet run` resumes the streams that did not complete.")}\n`);
      throw err;
    }
    return;
  }

  if (sub === "status") {
    try {
      const { manifest, results } = fleetStatus(REPO);
      console.log(`\n${C.cyan("◆")} fleet ${C.bold(manifest.fleet_id)}`);
      console.log(`  ${manifest.parent.goal}\n`);
      for (const s of manifest.streams) {
        const r = results.find((x) => x.stream_key === s.stream_key);
        const st = r?.status || "pending";
        console.log(`  ${st.padEnd(12)} ${s.stream_key}`);
      }
      console.log("");
    } catch (err) {
      if (err.name === "FleetError") die(err.message);
      throw err;
    }
    return;
  }

  if (sub === "report") {
    try {
      const { manifest, results } = fleetStatus(REPO);
      console.log("\n" + formatFleetReport(manifest, results, manifest.parent_verdict) + "\n");
    } catch (err) {
      if (err.name === "FleetError") die(err.message);
      throw err;
    }
    return;
  }

  /* EVERY SUBCOMMAND THIS BRANCH HAS, AND NO OTHER.
   *
   * `prune` was missing from this line while `--help` advertised it and the
   * handler forty lines above implemented it — so the one message a person sees
   * AT THE MOMENT THE USER MISTYPED was the one place that denied the command
   * existed. Same defect class as an advertised command that does not exist,
   * pointed the other way: a real command this list says is not there.
   *
   * Built from the same list the branches above test, in the same order, so a
   * seventh subcommand cannot be added without appearing here.
   */
  die(`usage: stwin fleet ${FLEET_SUBCOMMANDS.join("|")}\n` +
      `  ${C.dim("stwin fleet --help — what each one does, and its flags")}`);
}

async function cmdBacklog(argv) {
  const {
    loadBacklog, loadState, nextEligibleItem, backlogSummary, markItem,
    BacklogError,
  } = await import("../src/backlog.js");

  const sub = argv[0];
  const rest = argv.slice(1);
  const flag = (n, d) => { const i = rest.indexOf("--" + n); return i >= 0 ? rest[i + 1] : d; };
  const dryRun = rest.includes("--dry-run");

  let backlog;
  let state;
  try {
    backlog = loadBacklog(REPO);
    state = loadState(REPO);
  } catch (err) {
    if (err.name === "BacklogError") die(err.message);
    throw err;
  }

  if (sub === "status" || !sub) {
    const sum = backlogSummary(backlog, state);
    if (backlog.parent_goal) console.log(`\n${C.bold(backlog.parent_goal)}`);
    console.log(`\n${C.cyan("◆")} backlog ${sum.done}/${sum.total} complete\n`);
    for (const row of sum.rows) {
      const mark = row.status === "PASS" ? C.green("✓") :
        row.status === "FAIL" ? C.red("✗") :
        row.blocked ? C.dim("·") : C.yellow("○");
      console.log(`  ${mark} ${row.id.padEnd(20)} ${C.dim(row.status.padEnd(8))} ${row.goal.slice(0, 60)}`);
    }
    console.log("");
    return;
  }

  if (sub === "next") {
    const item = nextEligibleItem(backlog, state);
    if (!item) {
      console.log("backlog complete — no eligible items");
      process.exit(0);
    }
    console.log(JSON.stringify(item, null, 2));
    return;
  }

  if (sub === "mark-pass") {
    const id = rest[0];
    if (!id) die("usage: stwin backlog mark-pass <id>");
    markItem(REPO, state, id, "PASS");
    console.log(`\n${C.green("✓")} ${id} marked PASS\n`);
    return;
  }

  if (sub === "run") {
    const item = nextEligibleItem(backlog, state);
    if (!item) {
      console.log(`\n${C.green("✓")} backlog complete — nothing left to run\n`);
      process.exit(0);
    }

    if (dryRun) {
      console.log(`\n${C.cyan("◆")} dry-run — would start ${C.bold(item.id)}`);
      console.log(`  goal: ${item.goal}`);
      console.log(`  done_when: ${item.done_when}\n`);
      return;
    }

    if (existsSync(join(HOME, "events.jsonl")) && new Log(HOME).read().length) {
      die("a mission already exists — delete .stwin/ then retry backlog run");
    }

    markItem(REPO, state, item.id, "running");
    console.log(`\n${C.cyan("◆")} backlog ${C.bold(item.id)} — ${item.goal}\n`);

    const dwProbe = tryCommand(REPO, item.done_when);
    if (dwProbe.ok) {
      state = loadState(REPO);
      markItem(REPO, state, item.id, "PASS");
      console.log(`\n${C.green("✓")} ${item.id} already satisfied — marked PASS\n`);
      return;
    }

    cmdInit(["--done-when", item.done_when, "--force"]);

    const startArgs = [
      item.goal,
      "--budget-wall", item.budget_wall,
      "--budget-usd", item.budget_usd,
    ];
    if (item.participant) startArgs.push("--as", item.participant);
    cmdStart(startArgs);

    const runArgs = ["run"];
    const failover = flag("failover");
    if (failover) runArgs.push("--failover", failover);
    else if (item.participant) runArgs.push("--failover", item.participant);
    const maxLaunches = flag("max-launches");
    if (maxLaunches) runArgs.push("--max-launches", maxLaunches);

    const cli = fileURLToPath(import.meta.url);
    spawnSync(process.execPath, [cli, ...runArgs], {
      cwd: REPO,
      env: { ...process.env, STWIN_REPO: REPO },
      stdio: "inherit",
    });

    const log = openLog();
    const s = fold(log.read());
    state = loadState(REPO);
    if (s.phase === "COMPLETED") {
      markItem(REPO, state, item.id, "PASS");
      console.log(`\n${C.green("✓")} backlog item ${item.id} PASS\n`);
      return;
    }
    markItem(REPO, state, item.id, "FAIL");
    console.log(`\n${C.red("✗")} backlog item ${item.id} ${s.phase}\n`);
    process.exit(s.phase === "QUARANTINED" ? 6 : 1);
  }

  die("usage: stwin backlog status|next|run|mark-pass <id> [--dry-run]");
}

function cmdReport(argv = []) {
  const log = openLog();
  const events = log.read();
  if (argv.includes("--json")) {
    const snap = compileReportSnapshot(events, { repo: REPO });
    console.log(JSON.stringify(snap));
    return;
  }
  const s = fold(events);
  const eff = [...s.effects.values()];
  console.log(`\n${C.bold(s.goal)}`);
  console.log(`${s.phase === "COMPLETED" ? C.green("COMPLETE · VERIFIED") : s.phase}`);
  /* A NIGHT THAT ABANDONED PRINTED ONE WORD.
   *
   * `report-snapshot.js` already computes `lastAbandonReason(s)` and puts it in
   * the `--json` summary. The human-readable report — the one the founder opens
   * at 08:00 — printed `ABANDONED` and stopped, so the cause existed, was
   * correct, and never reached the person it was computed for.
   *
   * The same shape as the evidence panel, the overdue post and the sleep
   * preflight: the answer arrives, or it does not arrive in time to be useful. */
  if (s.phase === "ABANDONED") {
    const why = lastAbandonReason(s);
    if (why) console.log(`  ${C.red("↳")} ${why}`);
  }
  console.log(`${fmtDuration(s.unattendedMs)} unattended · ${eff.length} effects · ${s.handovers.length + s.crashes.length} participant turn(s) · ${s.crashes.length} crash(es) · ${s.swaps.length} swap(s)\n`);
  if (s.verdicts.length) {
    for (const v of s.verdicts) console.log(`  ${v.status === "PASS" ? C.green("✓") : C.red("✗")} ${v.id.padEnd(28)} ${C.dim(v.detail || "")}`);
    // The morning is where a human decides whether to believe the ticks above.
    // `stwin verify` named the promises nothing measured and this surface did
    // not, so the report showed a clean PASS that silently implied unmeasured
    // non-negotiables had been checked. Found by an adversarial pass, 2026-08-19.
    const honour = ungraded(s.constraints, s.contract?.invariants);
    if (honour.length) {
      console.log(`  ${C.yellow(`⚠ ${honour.length} declared constraint(s) — nothing measures them, so no ✓ above covers them:`)}`);
      honour.forEach((t) => console.log(`      ${C.dim(t)}`));
    }
  }
  if (s.baseRev) {
    const t = triage(REPO, s.baseRev, "HEAD", { protectedPaths: (s.contract?.invariants || []).flatMap((i) => i.paths || []) });
    if (!t.error && (t.semantic.length || t.mechanical.length)) {
      console.log(`\n  ${C.bold(renderTriage(t, C).split("\n")[0])}`);
      console.log(renderTriage(t, C).split("\n").slice(1).join("\n"));
    }
  }

  if (s.denials.length) {
    console.log(`\n  ${C.dim("BLOCKED WHILE YOU WERE AWAY")}`);
    for (const d of s.denials) console.log(`  ${C.red("⛔")} ${d.kind} ${JSON.stringify(d.target)} ${C.dim("— " + d.rule)}`);
  }
  if (s.crashes.length) {
    console.log(`\n  ${C.dim("CRASHES")}`);
    for (const c of s.crashes) console.log(`  ⚡ ${new Date(c.ts).toLocaleTimeString()} ${c.reason} ${C.dim("— recovered, nothing retried")}`);
  }
  console.log("");
}

// ──────────────────────────────────────── the runtime checking itself ──
//
// Three defects were found on 2026-08-10 by a human reading a ledger by hand,
// an hour after this runtime first built itself. All three were silent. The
// point of this command is that the next one is not found that way.
//
// It reports; it does not decide. `.stwin/selfcheck-baseline.json` records what
// is known and open, and `test/selfcheck.test.js` fails when reality and that
// file disagree in either direction — so the suite is the trigger and nobody
// has to remember to run this.
async function cmdSelfcheck(argv) {
  const { runSelfcheck, loadBaseline, compareToBaseline } = await import("../src/selfcheck.js");
  const { parseBacklogContent } = await import("../src/backlog.js");
  const { failureLine } = await import("../src/verify.js");

  const baseline = loadBaseline(REPO);
  const allow = new Set(baseline.allow_orphan_exports?.map((e) => e.name) || []);
  const findings = runSelfcheck(REPO, { parseBacklogContent, failureLine, allow });
  const { unrecorded, fixed } = compareToBaseline(findings, baseline);

  if (argv.includes("--json")) {
    console.log(JSON.stringify({ findings, unrecorded, fixed }, null, 2));
    return unrecorded.length || fixed.length ? die("selfcheck: the baseline and the repository disagree") : undefined;
  }

  const byCheck = new Map();
  for (const f of findings) byCheck.set(f.check, [...(byCheck.get(f.check) || []), f]);

  console.log(`\n${C.bold("stwin selfcheck")} ${C.dim("— every check below is a defect that actually happened here")}\n`);
  for (const [check, list] of byCheck) {
    console.log(`  ${C.yellow("•")} ${C.bold(check)} ${C.dim(`(${list.length})`)}`);
    for (const f of list) console.log(`      ${f.where} ${C.dim("— " + f.detail)}`);
  }
  if (!findings.length) console.log(`  ${C.green("✓")} nothing found\n`);

  // The two ways the ratchet slips. A finding nobody wrote down is the obvious
  // one; a recorded finding that quietly vanished is the other, and it is the
  // one worth stopping for — it is either a fix nobody recorded or a check that
  // stopped being a check (rule 11), and only a person can tell which.
  if (unrecorded.length) {
    console.log(`\n  ${C.red("✗")} ${unrecorded.length} finding(s) are NOT in the baseline:`);
    for (const f of unrecorded) console.log(`      ${f.check} ${f.where}`);
  }
  if (fixed.length) {
    console.log(`\n  ${C.yellow("⚠")} ${fixed.length} baseline entr(ies) no longer reproduce — fixed, or the check stopped checking:`);
    for (const f of fixed) console.log(`      ${f.check} ${f.where}`);
  }
  console.log("");
  if (unrecorded.length || fixed.length) die("selfcheck: the baseline and the repository disagree — edit .stwin/selfcheck-baseline.json deliberately");
}


// ── keys ─────────────────────────────────────────────────────────────────────
//
// The capability key store had a mint and no reaper. See src/keys.js for the
// measurement (12,301 files, 51 MB) and for why deletion had to wait on
// attribution rather than the other way round.
async function cmdKeys(argv) {
  const sub = argv[0] || "status";
  const dir = keyStoreDir();

  if (sub === "status") {
    const s = keyStoreStatus(dir);
    console.log(`\n  ${C.bold("stwin keys")} ${C.dim(s.dir)}\n`);
    console.log(`    ${String(s.total).padStart(7)}  keys, ${(s.bytes / 1e6).toFixed(1)} MB`);
    console.log(`    ${String(s.attributable).padStart(7)}  name the repository they belong to`);
    console.log(`    ${String(s.dead).padStart(7)}  belong to a repository that no longer exists ${C.dim("— safe to prune")}`);
    console.log(`    ${String(s.unattributable).padStart(7)}  ${C.yellow("cannot be attributed")} ${C.dim("— minted before keys recorded their owner")}`);
    if (s.dead) console.log(`\n  ${C.dim("run:")} stwin keys prune`);
    if (s.unattributable) {
      console.log(`\n  ${C.dim("An unattributable key is not a dead key — it may still seal precedent for a")}`);
      console.log(`  ${C.dim("repository that is simply not mounted today. stwin keys prune --orphans")}`);
      console.log(`  ${C.dim("removes the ones older than 30 days; that is a decision, not a cleanup.")}`);
    }
    console.log("");
    return;
  }

  if (sub === "prune") {
    const orphans = argv.includes("--orphans");
    const apply = argv.includes("--yes");
    const r = pruneKeys(dir, { dryRun: !apply, orphans });
    if (!apply) {
      console.log(`\n  ${C.bold("would remove")} ${r.would_remove.length} key(s)${orphans ? C.yellow(" including unattributable ones") : ""}`);
      console.log(`  ${C.dim("nothing was deleted. add --yes to apply.")}\n`);
      return;
    }
    console.log(`\n  ${C.green("✓")} removed ${r.removed.length} key(s)\n`);
    return;
  }

  die(`unknown: stwin keys ${sub}\n  try: stwin keys status`);
}

// ─────────────────────────────────────────────── first-run commands ──
// Three commands a stranger can type before `init`: none of them reads or
// writes a mission ledger in the current repository. Each one is its own module
// and is loaded only when asked for, so `stwin status` pays nothing for them.

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * `stwin demo` — the portable demo driver, `src/demo.js`, run as a child.
 *
 * A child process, not an import: the driver owns its own argument parsing,
 * its own synchronous output writer and its own exit code, and the exit code is
 * the demo's verdict on its own ledger. Passing it through unchanged is the
 * whole job. If the driver is not in this build, say which file is missing
 * rather than crash on a module-not-found.
 */
function cmdDemo(argv) {
  const driver = join(PKG_ROOT, "src", "demo.js");
  if (!existsSync(driver)) {
    die(`the demo driver is not in this build (${driver} is missing)`, 1);
  }
  const r = spawnSync(process.execPath, [driver, ...argv], { stdio: "inherit" });
  if (r.error) die(`the demo could not start: ${r.error.message}`, 1);
  process.exit(r.status ?? 1);
}

/** `stwin audit` — read-only counts over existing Claude Code transcripts. */
async function cmdAudit(argv) {
  const { main } = await import("../src/audit.js");
  process.exit(main(argv));
}

/**
 * `stwin taint observe --tool <name> [--source <what>]` — record that external
 * content reached the participant without an effect (SEC-18 E5).
 *
 * The production writer for `recordUntrustedContent`: `hooks/post-tool.mjs`
 * calls it after an allowlisted MCP READ returns, because an inert read
 * proposes no effect and E4 cannot see it. Through `openLog()`, so the append
 * is fenced like every other participant-side write. Monotone — there is no
 * `taint clear` — so a participant that calls it can only ask for more
 * supervision, never less.
 */
function cmdTaint(argv) {
  const [sub, ...rest] = argv;
  const flagValue = (name) => {
    const i = rest.indexOf(name);
    return i >= 0 && i + 1 < rest.length ? rest[i + 1] : undefined;
  };
  const tool = flagValue("--tool");
  if (sub !== "observe" || typeof tool !== "string" || !tool.trim()) {
    die("usage: stwin taint observe --tool <name> [--source <what>]");
  }
  const log = openLog();
  const event = recordUntrustedContent(log, { tool, source: flagValue("--source") || "tool-result" });
  console.log(`  ${C.yellow("tainted")} ${C.dim(`seq ${event.seq} · ${tool} returned external content; tainted-escalation now applies`)}`);
}

/** `stwin mcp` — the read-only MCP server over this repository's ledger, on stdio.
 *  Nothing but JSON-RPC may reach stdout, so this prints nothing itself. */
async function cmdMcp() {
  const { serve } = await import("../src/mcp.js");
  await serve({ repo: REPO });
}

const [, , cmd, ...argv] = process.argv;
const table = { init: cmdInit, start: cmdStart, status: cmdStatus, effect: cmdEffect, verify: cmdVerify, complete: cmdComplete,
                repair: cmdRepair, resume: cmdResume, run: cmdRun, cancel: cmdCancel, log: cmdLog, brief: cmdBrief, handoff: cmdHandoff,
                record: cmdRecord, report: cmdReport, preauth: cmdPreauth,
                decisions: cmdDecisions, decide: cmdDecide, sweep: cmdSweep, twin: cmdTwin, cost: cmdCost, hooks: cmdHooks,
                fleet: cmdFleet, backlog: cmdBacklog, graph: cmdGraph, selfcheck: cmdSelfcheck,
                keys: cmdKeys, demo: cmdDemo, audit: cmdAudit, mcp: cmdMcp, taint: cmdTaint };
/**
 * ONE help text, read by two questions.
 *
 * It was a literal inlined into the unknown-command branch, so `stwin <cmd>
 * --help` could not reach it and every subcommand answered the universal
 * request for documentation by RUNNING. See `helpFor` below for what that cost.
 */
const HELP = `
  ${C.bold("stwin")} — the mission outlives the process, the model, and the claim.

    demo [--fast]           run the demo mission in a new temporary repository
      --repo <dir>            use this new or empty directory instead
    audit                   counts only, from your Claude Code transcripts: tool
                              calls by effect kind and reversibility, and how many
                              the default policy would have held. Writes nothing
      --dir <path>            transcripts root (default ~/.claude/projects)
    mcp                     read-only MCP server on stdio over this repository's
                              ledger: status, log tail, last verdict, decisions
    init                    read this repo and write contract.json + stwin.policy.json
      --done-when "<cmd>"     what the work must make true: a command that FAILS
                              now and passes when done. Executed as argv, never
                              through a shell — a pipe or a $( ) is refused, and
                              the refusal prints the sh -c rewrite to paste
      --constraint "<text>"   a non-negotiable, declared (repeatable). Nothing
                              measures prose, so every verdict names it as
                              ungraded rather than implying it was checked
      --force                 overwrite an existing contract.json / policy
    start "<goal>"          begin a mission
    run                     supervise it unattended — launch, watch, recover, adjudicate
      --launch-timeout-ms <n> hard ceiling on ONE launch, however busy it looks
                                                            (default 3600000)
      --resume-sessions       continue the tool's own conversation across
                              launches instead of paying a cold context
      --transcript-bytes <n>  cap on one launch's stored output (default 4194304)
    cancel [--reason "<why>"]  stop a running mission from another machine
      --status                is a cancellation pending?
      --clear                 withdraw one, so the next run is not stopped
    fleet init|run|status|report|prune   parallel streams under one parent mission
      prune [--yes] [--force] list stream worktrees (branch + uncommitted count);
                              with --yes removes the CLEAN ones, keeping any that
                              hold work on no branch unless --force. Branches are
                              untouched — a worktree is a checkout, not the commits
      --streams-file <path>   JSON streams definition (fleet init)
      --failover <slug>       script (default) | claude-code | cursor
      --concurrency <n>       max parallel writers (1–2)
    backlog status|next|run|mark-pass   chain overnight self-build missions
      --dry-run               show next item without starting
      --failover <ids>        who to try, in order
      --max-launches <n>      hard cap on launches                  (default 12)
      --futile-limit <n>      consecutive launches that could not START before
                              abandoning                            (default 2)
      --inert-limit <n>       consecutive launches that finished having changed
                              NOTHING (no effect declared, no commit) before
                              abandoning — the verifier grades HEAD, so an
                              unchanged HEAD cannot produce a new verdict
                                                                    (default 2)
    status                  where it is
    taint observe --tool <name>   record that a tool returned external content
                              into this mission (the post-tool hook calls it);
                              from then on tainted-escalation gates pushes
    graph ensure|status     code graph for CODE CONTEXT (built-in; graphify optional upgrade)
    keys status|prune       the capability key store: how many, whose, and which
                              are provably dead. prune needs --yes to act.
    selfcheck [--json]      the runtime looking for how it silently breaks
                              every check is a defect that actually happened here;
                              .stwin/selfcheck-baseline.json is what is known and open
    report                  the morning: verdicts, then the hunks that changed behaviour
    resume [--as <model>]   recover from death, hand to anyone
    verify                  independent check on a clean checkout
    complete                ask to be done (may be refused)
    repair --strategy "…"   start a repair that differs from the last attempt
      --ledger-tail         recover a crash inside one append: drop a torn line, or
                            re-sign a head one record behind — only when everything
                            before it verifies under the key (--dry-run shows it)
    preauth --covers '…'    pre-authorise a bounded class before you leave
    preauth suggest         the exact shell commands you keep approving, and the
                              envelope that would cover only them (issues nothing)
    decisions               what is waiting on you (usually nothing)
    decide <id> --approve   answer one
    sweep                   settle every decision whose deadline has passed, by
                              the default its author declared. Nothing else does
                              this outside a running mission, so a deadline on an
                              idle ledger is otherwise never reached. Idempotent.
    twin                    what it has learned, why it decided, how often it was wrong
    cost --usd <n>          report spend by hand, for tools that do not report it
    hooks install             wire Claude Code / Cursor tools to effect propose
    effect propose '<json>' request permission to touch the world
    log [--effects]         the ledger
    brief                   what any model gets instead of a transcript
    handoff [--out <file>]  a stamped, portable copy for a successor on another
                              machine — the ledger itself is local and must not be committed
    record decision '<json>' note a choice worth keeping for the successor

  ${C.dim("stwin init --done-when \"<command that fails now and passes when done>\"")}
`;

/**
 * `stwin <command> --help` — THE UNIVERSAL QUESTION, ANSWERED AS A COMMAND.
 *
 * MEASURED 2026-09-18 on this build, in a scratch repository with a package.json
 * and nothing else:
 *
 *     $ stwin init --help
 *     ◆ reading p2…
 *       wrote contract.json, stwin.policy.json, .gitignore
 *
 * `--help` is not a flag any command here reads, and no command here rejects an
 * unrecognised flag — every one of them is `argv.indexOf("--name")`, so an
 * unknown flag is silently nothing. `init --help` was therefore a bare `init`,
 * and a bare `init` writes three files into the repository of a stranger who
 * asked to READ SOMETHING. `run --help` opened the ledger and refused; `keys
 * --help` answered `unknown: stwin keys --help`.
 *
 * `src/command.js:27` documents `stwin init --help` by name as where
 * `--done-when '! grep -rq "utcnow(" src/'` is explained, so this is not a
 * hypothetical invocation — it is one this tree tells people to type.
 *
 * The block a command owns is LIFTED OUT OF THE ONE HELP TEXT rather than
 * written a second time beside each command: a per-command usage string would be
 * a second list of one thing, and this file already has the test named for what
 * happens when two such lists drift
 * (test/attack/every-command-stwin-advertises-exists).
 *
 * A command's block is its own line plus every following line indented deeper
 * than it — which is exactly how the flags under `run`, `fleet` and `backlog`
 * are already written.
 *
 * @param {string} name
 * @returns {string|null} that command's block, or null if it has none
 */
function helpFor(name) {
  const lines = HELP.split("\n");
  const at = lines.findIndex((l) => new RegExp(`^ {2,6}${name}\\b`).test(l));
  if (at < 0) return null;
  const indent = lines[at].match(/^ */)[0].length;
  const block = [lines[at]];
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) break;
    if (l.match(/^ */)[0].length <= indent) break;
    block.push(l);
  }
  return block.join("\n");
}

if (!cmd || !table[cmd]) {
  console.log(HELP);
  // `--help` is not a typo, it is the universal way to ask this question, and
  // asking it correctly must not be an error. Only an *unrecognised* command is.
  // This exited 1 on `stwin --help` and 0 on bare `stwin`, which is backwards
  // for anything reading the exit code — a CI step that runs `stwin --help` to
  // check the binary works was failing on success.
  const askedForHelp = !cmd || cmd === "--help" || cmd === "-h" || cmd === "help";
  if (!askedForHelp) console.error(`\n  ${C.red("✗")} unknown command: ${cmd}\n`);
  process.exit(askedForHelp ? 0 : 1);
}
/* ASKED BEFORE ANY COMMAND RUNS, because the defect was a side effect and not a
 * message: by the time `cmdInit` could have noticed `--help` it had already
 * written three files. A question is answered here or it is not a question. */
if (argv.includes("--help") || argv.includes("-h")) {
  const block = helpFor(cmd);
  // `every command the dispatcher accepts is discoverable in --help` already
  // holds, so `block` is non-null for every routed command; the fallback is the
  // honest answer if a command is ever added to the table and not to the text,
  // and it is the whole help rather than silence.
  console.log("\n" + (block ?? HELP.trim()) + "\n");
  process.exit(0);
}

// A superseded writer must be told, not stack-traced. Every other error keeps
// its stack: these are designed refusals and read as ones.
try {
  await table[cmd](argv);
} catch (err) {
  // The ledger key could not be loaded. `resolveLedgerHmacKey()` throws rather
  // than degrading to an unauthenticated ledger — which was the fix, and which
  // arrived at the user as a raw `LedgerKeyUnavailableError` stack trace out of
  // `new Log(HOME)` on `status`, `log`, `run`, everything. Loud, and R7's other
  // half unmet: a stack trace is not a refusal. The message already names the
  // three ways out, so the whole treatment is to print it in this file's voice
  // — the `StaleWriter` branch below is the model — and exit a code a script
  // can act on.
  //
  // Both the name and the code are checked. Either one alone is a check that
  // can quietly stop being a check: a rename of the class, or a `cause`-only
  // re-throw somewhere, and the branch silently reverts to a stack trace (R11).
  if (err?.name === "LedgerKeyUnavailableError"
      || err?.code === "STWIN_LEDGER_KEY_UNAVAILABLE") {
    // The first line is the refusal; the rest of the message is already
    // indented "way out" prose, so it gets the dim treatment every other
    // refusal here gives those lines.
    const [first, ...rest] = String(err.message).split("\n");
    console.error(C.red("✗ ") + first + rest.map((l) => "\n" + C.dim(l)).join(""));
    process.exit(EXIT_KEY_UNAVAILABLE);
  }
  // Same two-part test as the branch above, and for the same reason (R11): a
  // rename of the class, or a re-throw that keeps only the cause, and this
  // branch silently stops being a branch. The message is already written as a
  // first line plus indented "way out" prose, so it gets the same treatment.
  if (err?.name === "ManifestUnreadableError"
      || err?.code === "STWIN_MANIFEST_UNREADABLE") {
    const [first, ...rest] = String(err.message).split("\n");
    console.error(C.red("✗ ") + first + rest.map((l) => "\n" + C.dim(l)).join(""));
    process.exit(EXIT_MANIFEST_UNREADABLE);
  }
  if (err?.name !== "StaleWriter") throw err;
  console.error(C.red("✗ ") +
    `this process holds lease generation ${err.given}; the mission is on ${err.current}.\n` +
    `  ${C.dim("something else was given the work while this one was busy. Nothing was written.")}\n` +
    `  ${C.dim("stop here — a retry presents the same superseded token and is refused again.")}`);
  process.exit(EXIT_SUPERSEDED);
}
