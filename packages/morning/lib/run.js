import { writeFileNoFollowWithin } from "./fs-trust.js";
import {
  existsSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  unlinkSync,
  chmodSync,
  openSync,
  closeSync,
  fsyncSync,
  renameSync,
  readdirSync,
  rmSync,
  statSync,
  realpathSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { git } from "./git.js";
import { join, resolve } from "node:path";
import { resolveRepoIdentity } from "./repo.js";
import { stwin, stwinAsync, stwinReportSnapshot, withheldGitConfig } from "./stwin.js";
import { participantScript, bundledParticipantScript, morningHome, morningPathForDisplay } from "./paths.js";
import { isLinked, cloudStart, cloudSteps, cloudClose, cloudClaim, cloudVerify, cloudLearnings, cloudSkillCarriage, verifyEvidence } from "./cloud.js";
import { writeSelfCritique } from "./self-critique.js";
import { extractLearnings, learningsEnabled, digestForRepo, transcriptProseSteps, skillReadsForRepo, skillReadStep, SKILL_READ_SCOPE_SESSION_FALLBACK } from "./session-learnings.js";
import { readLocalEvents, inferOutcome, mapEventToStep } from "./ledger.js";
import { acquireRepoLock, releaseRepoLock, holdsRepoLock, holderAlive, foreignRepoLockHolder } from "./repo-lock.js";
import { selfIdentity } from "./process-identity.js";
import { resolveClaimedDoneWhen, isVocabularyDoneWhen } from "./done-when.js";
import { repoTestCommands, uncarriedContractCommands, measureRepoTests, repoTestsContract, repoTestsLine } from "./repo-tests.js";
import { participantIdFor, governanceFlavourFor, PRODUCTION_TOOL_SLUGS } from "./executor-ready.js";
import { GOVERNANCE_FLAVOURS } from "stwin/participant";
// The resolver `stwin` itself uses to decide which OS user a participant is
// launched as (`resolveParticipantSpawn` → `resolveConfiguredParticipantUser`).
// The demo banner is derived from it rather than written by hand, so the
// sentence printed above a run cannot describe a launch that did not happen.
import { participantIsolationStatus } from "stwin/participant-isolate";
import {
  readPack,
  materializePack,
  knowledgePackLine,
  materializeEmployee,
  materializeContextPack,
  materializeBriefSeams,
  briefSeamsLine,
  employeeLine,
  unboundRunLine,
  applyEmployeeSkills,
  writeRepoObservation,
} from "./knowledge-pack.js";
import { grantRepoTestCommands } from "./test-command-grant.js";
import { buildSkillCarriageReport } from "./skill-carriage.js";
import { rankLearnings } from "./hindsight.js";
import { afterVerdict, draftPrOutcomeForPlane } from "./draft-pr.js";
import { materializeRosterAgent, rosterAgentLine } from "./roster-agent.js";
import { departmentBarBriefLines } from "./department-brief.js";

/**
 * The done_when handed to `stwin init`: the one the mission named, or none.
 *
 * There is no default here any more, for any caller. A CLAIMED mission lost
 * it on 2026-09-23: it got `python3 -m unittest discover -s tests -t . -q`, so
 * a cloud mission on a JavaScript repo with no bar was graded by Python and
 * failed whatever the work was. A LOCAL run kept it until 2026-10-01, and the
 * same thing happened at the terminal: `morning run` on a green JS repo with
 * no --done-when wrote that command into contract.json, spent a free run, and
 * the agent repaired against it twice and was ABANDONED (exit 7) — while
 * `--help` said --done-when was required there. With nothing passed, `stwin
 * init` infers the bar from the repository as it is (package.json → `npm
 * test`, tests/ → unittest; a suite that already passes is kept as the
 * regression half beside a `work` outcome that is false until the tree
 * changes) and refuses — "no outcome" — where there is nothing to grade.
 */
export function initDoneWhen(effectiveDoneWhen) {
  return effectiveDoneWhen || undefined;
}

/**
 * Claim / cloud sync state must NOT live under the participant cwd.
 * Participants share the OS user with morning today; keeping claim_token in
 * <repo>/.stwin/sessiontwin.json made lease hijack a trivial in-tree read.
 * Durable path: ~/.morning/claims/<repo-hash>.json (0600).
 */
function morningDir() {
  return morningHome();
}

function repoClaimKey(repo) {
  return createHash("sha256").update(resolve(String(repo || ""))).digest("hex").slice(0, 16);
}

/** @deprecated in-repo path — migrated on load; never write claim secrets here again */
export function legacyCloudStatePath(repo) {
  return join(repo, ".stwin", "sessiontwin.json");
}

export function cloudStatePath(repo) {
  return join(morningDir(), "claims", `${repoClaimKey(repo)}.json`);
}

/**
 * Crash-atomic file write: temp + fsync + rename.
 *
 * P1 §14: a SIGKILL between open(O_TRUNC) and write left a 0-byte claim file
 * (measured: 8/60 kills). loadCloudState then returns null → the claim_token is
 * gone, the cloud lease is held by nobody for the full TTL, and the worker has
 * no idea it ever claimed the mission. rename(2) is atomic on one filesystem,
 * so a reader always sees either the old state or the complete new state.
 *
 * The temp name is pid-scoped so a crashed run leaves at most one stray file
 * per pid instead of unbounded litter.
 */
function writeFileAtomic(dest, contents, mode = 0o600) {
  const tmp = `${dest}.${process.pid}.tmp`;
  const fd = openSync(tmp, "w", mode);
  try {
    writeFileSync(fd, contents);
    try {
      fsyncSync(fd);
    } catch {
      /* fsync unsupported on some filesystems — rename still orders the swap */
    }
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, dest);
}

function readJsonFile(p) {
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function redactLegacyCloudState(repo) {
  const legacy = legacyCloudStatePath(repo);
  if (!existsSync(legacy)) return;
  try {
    unlinkSync(legacy);
  } catch {
    try {
      writeFileNoFollowWithin(repo, legacy, `${JSON.stringify({
        relocated: true,
        note: `claim state moved to ${morningPathForDisplay("claims")}/ — raw claim_token removed`,
      }, null, 2)}\n`, { mode: 0o644, dirMode: 0o755 });
    } catch {
      /* ignore */
    }
  }
}

function loadCloudState(repo) {
  const primary = readJsonFile(cloudStatePath(repo));
  const legacy = readJsonFile(legacyCloudStatePath(repo));

  // Always scrub leftover in-tree secrets once we have (or create) operator storage.
  if (legacy && !legacy.relocated && legacy.claim_token) {
    const merged = primary && !primary.relocated
      ? { ...legacy, ...primary, claim_token: primary.claim_token || legacy.claim_token }
      : legacy;
    saveCloudState(repo, merged);
    return readJsonFile(cloudStatePath(repo));
  }

  if (primary && !primary.relocated) {
    if (legacy) redactLegacyCloudState(repo);
    return primary;
  }

  if (legacy && !legacy.relocated) {
    saveCloudState(repo, legacy);
    return readJsonFile(cloudStatePath(repo));
  }
  return primary && !primary.relocated ? primary : null;
}

function saveCloudState(repo, state) {
  const dir = join(morningDir(), "claims");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* ignore */
  }
  mkdirSync(morningDir(), { recursive: true, mode: 0o700 });
  try {
    chmodSync(morningDir(), 0o700);
  } catch {
    /* ignore */
  }
  const dest = cloudStatePath(repo);
  writeFileAtomic(dest, `${JSON.stringify(state, null, 2)}\n`, 0o600);
  try {
    chmodSync(dest, 0o600);
  } catch {
    /* ignore */
  }
  redactLegacyCloudState(repo);
}
function syncStartIndex(state) {
  if (typeof state?.last_synced_index === "number") return state.last_synced_index;
  if (typeof state?.before_count === "number") return state.before_count;
  return 0;
}

/**
 * THIS MISSION'S OWN WINDOW, never the push-progress cursor.
 *
 * `syncStartIndex` prefers `last_synced_index` because that is correct for
 * `pushCloudDelta` — resume pushing from where the last push ACKed, not from
 * the beginning again. Evidence needs the opposite preference: the mission's
 * ORIGINAL start (`before_count`, fixed once at mission creation and carried
 * unchanged by every `persistCloudProgress` merge — see `beforeCount` in
 * `runMission`), so a cost or duration is never truncated to whatever tail of
 * the mission happened to still be unpushed at close time.
 */
function missionOriginIndex(state) {
  return typeof state?.before_count === "number" ? state.before_count : 0;
}

function persistCloudProgress(repo, { missionId, goal, beforeCount, lastSynced, closed = false, extra = {} }) {
  const prior = loadCloudState(repo) || {};
  saveCloudState(repo, {
    ...prior,
    mission_id: missionId,
    goal,
    before_count: beforeCount,
    last_synced_index: lastSynced,
    closed,
    // Working a mission again clears any earlier "give up" marker so its flush
    // is not skipped by the abandoned-claim guard.
    abandoned: false,
    ...extra,
  });
}

/**
 * How long the supervisor may wait, stall and run — in one place, and readable.
 *
 * These three numbers decide whether an overnight mission survives. They were
 * three digits inline in the argv array with no name and no rationale:
 *
 *   --max-wait-ms 300000   how long to wait for a human to answer a queued
 *                          decision before applying its default. A ceiling on
 *                          WAITING, not on the mission.
 *   --stall-ms 120000      SIGKILL a launch that has not moved the ledger for
 *                          this long. stwin's own default is 600000; morning
 *                          tightened it 5× with nothing written down. It is the
 *                          knob most likely to kill a legitimate long launch:
 *                          a worker reading a large tree, or waiting on a slow
 *                          test suite, appends no ledger event while it does so.
 *   --launch-timeout-ms    hard ceiling on ONE launch however busy it looks.
 *
 * The defaults are UNCHANGED — this function does not decide that 2 minutes is
 * wrong, it makes the number visible, overridable and testable, which is the
 * precondition for deciding it with evidence. A value that is not a positive
 * finite number is refused and reported: a ceiling that silently becomes NaN is
 * not a loose ceiling, it is no ceiling at all (rule 11), and every `now - t >
 * NaN` comparison is false.
 */
export function supervisionCeilings(env = process.env) {
  const ms = (name, fallback) => {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
      console.error(`  ⚠ ${name}=${JSON.stringify(raw)} is not a positive number of milliseconds — using ${fallback}`);
      return fallback;
    }
    return Math.floor(n);
  };
  return {
    maxWaitMs: ms("MORNING_MAX_WAIT_MS", 300_000),
    stallMs: ms("MORNING_STALL_MS", 120_000),
    launchTimeoutMs: ms("MORNING_LAUNCH_TIMEOUT_MS", 3_600_000),
  };
}

/**
 * Install the governance the participant that will run this mission actually
 * needs — and prove it is there, in ITS OWN file.
 *
 * This function used to run `stwin hooks install --claude`, unconditionally,
 * and to consider itself satisfied by the presence of EITHER agent's settings:
 *
 *     if (existsSync(.claude/settings.json) || existsSync(.cursor/hooks.json))
 *
 * Two failures in four lines. A Cursor mission got Claude's hooks written and
 * Cursor's never, so `governed()` refused the launch as ungoverned — the exact
 * refusal stwin's `GOVERNANCE_FLAVOURS` exists to make ("a governance
 * requirement that can be satisfied by somebody else's machinery is not a
 * requirement"). And in a repo a previous Claude mission had already prepared,
 * the `||` skipped the install entirely, so the Cursor half could never appear.
 *
 * Which file to write, and which file proves it is written, both come from
 * stwin's own `GOVERNANCE_FLAVOURS` via `governanceFlavourFor` — morning holds
 * no second copy of the answer.
 *
 * A participant that declares NO governance (`script`, `codex`, `gemini-cli`)
 * needs nothing installed for its own sake. It still gets Claude's hooks, which
 * is the behaviour this function has always had and is not a guess: stwin's
 * supervisor picks its next participant with
 * `registry.order(this.failover, this.registry.ids())` (src/supervise.js:278),
 * so a mission launched with any preferred participant can fail over to
 * `claude-code`, and a `claude-code` launch into a repo with no hooks is
 * refused. Installing the flavour of the participant failover can reach is the
 * only thing that keeps that path governed rather than dead.
 *
 * @param {string} repo
 * @param {string} [participantId] stwin registry id, from `participantIdFor`
 */
const HOOK_SCRIPTS = ["lib.mjs", "pre-tool.mjs", "post-tool.mjs"];

function hookScriptsPresent(repo) {
  return HOOK_SCRIPTS.every((name) => existsSync(join(repo, ".stwin", "hooks", name)));
}

/** The same tree however it is spelled (macOS `/var` is `/private/var`); the given path when it cannot be resolved. */
function realTree(p) {
  try {
    return realpathSync(resolve(p));
  } catch {
    return resolve(p);
  }
}

/**
 * What `.stwin/hooks/config.json` — the record `stwin hooks install` writes —
 * says about the installed hooks:
 *   `{ governs: "<path>" }`  the tree they were installed for;
 *   `{ governs: null }`      no record, or one without `repo` (an install from
 *                            before stwin wrote it): the hook makes no tree
 *                            check and governs;
 *   `{ unreadable: "…" }`    a file that exists and is not a JSON object. The
 *                            hook finds stwin through this same file, so it
 *                            refuses every tool call — a mission locked out by
 *                            a file an install rewrites (the M8 verifier).
 */
function hookRecord(repo) {
  const path = join(repo, ".stwin", "hooks", "config.json");
  if (!existsSync(path)) return { governs: null };
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { unreadable: `${path} cannot be read as JSON (${e?.code || e?.message || e})` };
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
    return { unreadable: `${path} is not a JSON object` };
  }
  return { governs: typeof cfg.repo === "string" && cfg.repo ? cfg.repo : null };
}

/**
 * Why the installed hooks would NOT govern a mission in `repo`, or null.
 * A hook whose record names a different tree passes every tool call through
 * with `{}` — by design, in the hook (audit v2, roadmap item 8: "fail closed
 * when the hook config path does not match"); a repository that was moved,
 * copied or mounted at another path carries such hooks. A record nothing can
 * read locks every call out instead. Either way the presence checks alone
 * called the repository governed.
 */
function hooksProblem(repo) {
  const record = hookRecord(repo);
  if (record.unreadable) {
    return `${record.unreadable}, and the hooks find stwin through it, so every call the agent made here would be refused`;
  }
  if (record.governs !== null && realTree(record.governs) !== realTree(repo)) {
    return `the hooks in ${repo} were installed for ${record.governs}, so they would not govern this tree and nothing the agent did here would be checked`;
  }
  return null;
}

export function ensureHooks(repo, participantId = "claude-code", { runCli = stwin } = {}) {
  const flavour = governanceFlavourFor(participantId) || {
    ...GOVERNANCE_FLAVOURS.hooks,
    id: "hooks",
  };
  const settingsPresent = (flavour.settings || []).some((rel) => existsSync(join(repo, ...rel.split("/"))));
  // Settings without the scripts they name is the archive leftover: `.stwin`
  // moved, `.claude/settings.json` stayed, next claim abandoned fail-open.
  // Scripts installed for another tree are the moved-repository leftover: the
  // hook would announce it is not governing this tree and allow everything. A
  // record that cannot be read is reinstalled too, never trusted.
  if (settingsPresent && hookScriptsPresent(repo) && !hooksProblem(repo)) {
    return { ok: true, skipped: true, flavour: flavour.id };
  }
  const h = runCli(["hooks", "install", flavour.installTarget], { repo });
  if (!h.ok) {
    return { ok: false, error: h.stderr || h.stdout || `hooks install ${flavour.installTarget} failed` };
  }
  // Fail closed: an install that still leaves the hooks governing another tree
  // (or a record nothing can read) is a session nothing would check, or one
  // locked out. Refuse here, before launch, where a person can act on it.
  const problem = hooksProblem(repo);
  if (problem) {
    return {
      ok: false,
      error: `${problem} — run: stwin hooks install ${flavour.installTarget} --force   (in ${repo})`,
    };
  }
  return { ok: true, flavour: flavour.id };
}

/**
 * The `--failover …` words `runMission` puts on stwin's command line.
 *
 * A one-line expression, exported and named for one reason: a value no test can
 * read is a value no mutation can be caught in (rule 11). This used to be built
 * INLINE from the executor URI's own text —
 *
 *     const failover = uri.split("://").pop();
 *     runArgs.push("--failover", failover === "claude" ? "claude-code" : failover);
 *
 * — a hand-written translation for exactly one of the four production slugs. The
 * one it did not translate was `gemini`, whose registry id is `gemini-cli`, so
 * `stwin run` died with `unknown participant gemini` and no test in this package
 * could see the argv that killed it.
 *
 * `participantId` comes from `participantIdFor`, resolved at the top gate before
 * the first write. Nothing here re-derives it from the URI: the string after
 * `cli://` is the WIRE vocabulary and is not always a registry id.
 *
 * @param {{demo?: boolean, participantId?: string|null, script?: string|null}} [opts]
 * @returns {string[]}
 */
export function failoverArgs({ demo = false, participantId = null, script = null } = {}) {
  if (demo) return ["--failover", "script", "--script", String(script ?? "")];
  return ["--failover", String(participantId ?? "")];
}

/**
 * Does `repo`'s existing `contract.json` already run this exact command as one
 * of its outcomes?
 *
 * Read-only and best-effort: an unreadable or malformed contract can never be
 * shown to already agree (rule 11 — "we could not tell" is never spent as "it
 * is fine"), so a parse failure answers false and the caller refuses exactly
 * as it would on a genuine mismatch.
 */
function contractRunsCommand(repo, command) {
  let contract;
  try {
    contract = JSON.parse(readFileSync(join(repo, "contract.json"), "utf8"));
  } catch {
    return false;
  }
  const outcomes = Array.isArray(contract?.outcomes) ? contract.outcomes : [];
  return outcomes.some((o) => typeof o?.run === "string" && o.run.trim() === String(command).trim());
}

/**
 * The provenances stwin treats as this machine's own — a mirror of
 * `LOCAL_PROVENANCE` in stwin/src/command.js, which the package does not
 * export. Any other value on an outcome means the definition of done arrived
 * over the network.
 */
const LOCAL_CONTRACT_PROVENANCE = new Set(["", "local", "operator", "inferred", "cli"]);

/**
 * The ids of the outcomes in `repo`'s existing `contract.json` that a CLAIMED
 * mission wrote: a `typed` predicate (only `runMission`'s slim writes one) or a
 * remote `provenance` (only a claimed done-when reaches `stwin init` with one,
 * via `STWIN_CONTRACT_PROVENANCE`). Neither mark is ever written for a contract
 * an operator makes at their own terminal, or for one `stwin init` infers, so a
 * contract carrying one was written for a different mission than whichever is
 * being prepared now.
 *
 * An unreadable contract answers [] — it is left exactly as it was, and
 * `stwin start` refuses it on its own terms.
 */
export function claimWrittenOutcomes(repo) {
  let contract;
  try {
    contract = JSON.parse(readFileSync(join(repo, "contract.json"), "utf8"));
  } catch {
    return [];
  }
  const items = [
    ...(Array.isArray(contract?.outcomes) ? contract.outcomes : []),
    ...(Array.isArray(contract?.invariants) ? contract.invariants : []),
  ];
  return items
    .filter((o) => o && typeof o === "object" && (
      Boolean(o.typed)
      || (o.provenance != null && !LOCAL_CONTRACT_PROVENANCE.has(String(o.provenance).trim().toLowerCase()))
    ))
    .map((o) => String(o.id ?? "(unnamed)").slice(0, 60));
}

/**
 * Record on `contract.json` who authored this mission's GOAL (SEC-18).
 *
 * `intent_provenance` is read by stwin's `deriveTaint` (E3) once `stwin start`
 * freezes the contract into `MissionCreated`. Any provenance but "local" is
 * stamped "remote"; a local run REMOVES a stamp an earlier claimed mission
 * left in the same file, because the person at this machine wrote this goal.
 * Missing contract: nothing to stamp (`stwin start` refuses it anyway).
 * An unreadable/unwritable contract is an `error` — the caller refuses, since
 * a claimed mission that cannot be marked would start clean (R11).
 *
 * @returns {{changed: boolean, error?: string}}
 */
export function stampIntentProvenance(repo, provenance) {
  const path = join(repo, "contract.json");
  if (!existsSync(path)) return { changed: false };
  let c;
  try { c = JSON.parse(readFileSync(path, "utf8")); } catch (e) { return { changed: false, error: String(e?.message || e).slice(0, 160) }; }
  if (!c || typeof c !== "object" || Array.isArray(c)) return { changed: false, error: "not a JSON object" };
  const remote = String(provenance ?? "local") !== "local";
  if (remote ? c.intent_provenance === "remote" : !("intent_provenance" in c)) return { changed: false };
  if (remote) c.intent_provenance = "remote";
  else delete c.intent_provenance;
  try { writeFileSync(path, JSON.stringify(c, null, 2) + "\n"); } catch (e) { return { changed: false, error: String(e?.code || e?.message || e) }; }
  return { changed: true };
}

/**
 * A claimed mission refused because its bar is ALREADY MET — by `stwin init`
 * (a done-when that already passes) or by `stwin start` (a contract whose every
 * outcome already passes). The refusal is right: no work could change that
 * verdict. What was wrong is what happened next (2026-09-30, mission
 * b9d57f2b): the watch released the lease as if the failure were this
 * machine's, the mission went back to the queue unchanged, and it was claimed
 * again every cycle without ever reaching a participant. The same repository
 * at the same HEAD answers the same way on every claim, so the mission is
 * closed as FAILED, once, with the refusal as its reason.
 *
 * @returns {object|null} a `close_as_failed` result, or null when this is not that refusal
 */
function claimedAlreadySatisfied(error, provenance, phase = "done-when", { ownLedger = false } = {}) {
  if (provenance === "local") return null;
  // A ledger that already holds THIS mission is a resume, and its bar being
  // met is the participant's finished work — the verifier's to grade, never a
  // reason to close the mission FAILED.
  if (ownLedger) return null;
  const text = String(error || "");
  if (!/already satisfied/i.test(text)) return null;
  const first = text.split("\n").map((l) => l.trim()).find(Boolean) || "already satisfied";
  return {
    ok: false,
    phase,
    error: text,
    close_as_failed: true,
    blocked: {
      missing: "a bar that is false before the work",
      why: `${first.replace(/^✗\s*/, "").slice(0, 300)} — every outcome passed before any participant was launched, `
        + "so no work could change the verdict, and claiming it again would get the same answer",
      do: "re-queue the mission with a done_when that fails now and passes when the work is done, "
        + "or remove the repository's contract.json if it is not this mission's",
    },
  };
}

/**
 * Init the contract this mission is about to be graded on — or say, loudly,
 * that it is about to be graded on a DIFFERENT one than the caller asked for.
 *
 * MEASURED 2026-08-27, running morning against its own repository — the first
 * governed mission SessionTwin attempted against its own code. `sessiontwin/`
 * already carries a `contract.json` (`fleet-ok → npm run build`). A
 * `--done-when` naming three specific test files was passed on the CLI,
 * accepted without a word, and thrown away right here: `existsSync(contract)
 * && !force` returned before `doneWhen` was ever read, and the mission ran —
 * and would have been GRADED — against `npm run build`, a command with nothing
 * to do with what was asked. Nothing printed; nothing in the exit code.
 *
 * What actually saved that run was `contractAlreadyMet()`, downstream in
 * stwin, refusing because the STALE contract's own outcome had already
 * passed. That refusal is correct and stays untouched — but it is a guard
 * against one shape of the consequence, not against this cause: an old
 * contract whose outcome is currently FAILING would have taken the swapped
 * `doneWhen` all the way through a real participant launch and reported a
 * verdict about a command the operator never named. `contractAlreadyMet` does
 * not run at every unlucky moment; this refuses every time the swap would
 * happen, independent of what the stale contract currently does.
 *
 * `knowledge-pack.js`'s `unboundRunLine` names this shape exactly: "a correct
 * pipe whose invocation point is a silent no-op." This is the eighth.
 *
 * THE SHAPE CHOSEN: a refusal, not a loud line that proceeds anyway.
 * `skipped: true` already exists for the case nobody needs to be told to
 * worry about — no caller named a `doneWhen` at all, or the caller named the
 * SAME command the contract already runs; either way nothing the caller asked
 * for was lost, and this stays a silent skip. But a caller who named a
 * DIFFERENT command than the one that will actually run is not being told
 * about a shortcut taken on their behalf — they are about to have a mission
 * GRADED by a predicate they did not choose, and a mission graded by the
 * wrong predicate is worse than no mission (the same reasoning
 * `ensureStartedLocked` above already applies to reporting one mission's
 * outcome from another mission's ledger). Continuing with a loud line would
 * still spend a real participant launch grading the wrong thing; refusing
 * here spends nothing, before the first write — the same discipline the
 * `executorUri` gate and the knowledge-pack gate already use above.
 *
 * THE REMEDY IS REAL, both halves of it, on purpose: `--force` now reaches
 * `runMission` from `bin/morning.js`'s `run` command (it did not before this
 * change — `run` took `--force` on its argv and silently discarded IT too,
 * the second silent drop measured on this same incident; see the `run`
 * command in `bin/morning.js`), and hand-editing `contract.json` has always
 * worked. A refusal naming a remedy that does not exist is a dead end (rule
 * 7); this one does not ship until both halves are true.
 *
 * @param {{doneWhen?: string|null, requested?: boolean, force?: boolean, provenance?: string}} [opts]
 *   `doneWhen`   the command that will be written into `contract.json` if init
 *                runs, or nothing — `stwin init` then infers the bar from the
 *                repository (see `initDoneWhen`). This function never invents
 *                one of its own.
 *   `requested`  true only when a CALLER actually named a `doneWhen` — an
 *                operator's `--done-when`, or a cloud claim's own predicate —
 *                false for any silent fallback (the Python default, removed
 *                2026-10-01, was one). This has
 *                to be a second, separate flag: once the fallback is folded
 *                into `doneWhen` above, "the operator asked for this" and
 *                "nobody had an opinion" are the same truthy string, and that
 *                collapse is exactly what let the discard travel silently in
 *                the first place. Defaults to `Boolean(doneWhen)` only because
 *                most direct callers (tests, and any future caller with no
 *                fallback to fold in) mean exactly what they pass.
 *   `provenance` says who authored `doneWhen`. It travels to `stwin init` in the
 *                environment (the CLI has no flag for it, and a flag would be one
 *                more thing a caller could forget) and `contractFor` writes it
 *                onto the `done-when` outcome, where the verifier reads it again.
 *                Without it the runtime cannot tell the operator's own words from
 *                the cloud's, and it was writing an ALLOW policy rule for both.
 */
export function ensureInit(repo, { doneWhen, requested = Boolean(doneWhen), force = false, provenance = "local" } = {}) {
  const contractPath = join(repo, "contract.json");
  if (existsSync(contractPath) && !force) {
    if (requested && !contractRunsCommand(repo, doneWhen)) {
      return {
        ok: false,
        skipped: true,
        error: `${contractPath} already exists and does not run "${String(doneWhen).slice(0, 120)}" `
          + "— your --done-when was never applied",
        blocked: {
          missing: "a contract whose outcome runs the done-when you named",
          why: `${contractPath} already exists, so \`stwin init\` was never called — this mission `
            + "would be graded by whatever outcome that file already names instead of the command "
            + "you gave it, and nothing about the run would have told you.",
          do: `--force to overwrite ${contractPath} with your --done-when, or edit ${contractPath} `
            + "by hand to add the outcome you want.",
        },
      };
    }
    return { ok: true, skipped: true };
  }
  // WHICH FILES THIS INIT WROTE, measured rather than assumed. `stwin init`
  // keeps an existing `stwin.policy.json` unless --force (`writeIfAbsent`), so
  // "init ran" is not "init wrote the policy": an operator's own policy beside
  // no contract is left exactly as the user wrote it, and nothing downstream may
  // edit it as if it were generated (lib/test-command-grant.js).
  const policyPath = join(repo, "stwin.policy.json");
  const policyExisted = existsSync(policyPath);
  const args = ["init"];
  if (doneWhen) args.push("--done-when", doneWhen);
  if (force) args.push("--force");
  const r = stwin(args, { repo, env: { STWIN_CONTRACT_PROVENANCE: provenance || "local" } });
  // BOTH streams. stwin prints the way out of its refusals (what was read,
  // what to pass) on stdout and only the one-line die message on stderr, so
  // `stderr || stdout` handed a local `morning run` the bare line and dropped
  // the guidance. stderr first: callers read the die line as the first line.
  if (!r.ok) return { ok: false, error: [r.stderr, r.stdout].map((s) => String(s || "").trim()).filter(Boolean).join("\n") };
  return { ok: true, wrotePolicy: (force || !policyExisted) && existsSync(policyPath) };
}

/**
 * A LOCAL run refused by `stwin init`, said in morning's words.
 *
 * stwin's own guidance names `stwin init --done-when …`, and `stwin` is not on
 * a stranger's PATH — `morning` is. The two refusals a first local run meets
 * are "no outcome" (nothing to grade, no --done-when) and "already satisfied"
 * (the bar passes before any work); both are fixed by one flag on the command
 * the person already typed.
 *
 * @returns {object|null} a `blocked`, or null when the refusal is neither
 */
export function localInitBlocked(error, goal, doneWhen) {
  const text = String(error || "");
  const again = `morning run ${JSON.stringify(String(goal || "<goal>"))} --done-when "<command that fails now and passes when done>"`;
  if (/no outcome/i.test(text)) {
    return {
      missing: "a --done-when for this run",
      why: "this repository has no test command morning can recognise and no --done-when was given, so nothing could grade the work",
      do: again,
    };
  }
  if (/already satisfied/i.test(text)) {
    return {
      missing: "a bar that is false before the work",
      why: doneWhen
        ? `your --done-when already passes (${String(doneWhen).slice(0, 120)}), so no work could change the verdict`
        : "every check stwin found in this repository already passes, so no work could change the verdict",
      do: `${again} — name something that is false now and that the work will make true`,
    };
  }
  return null;
}

/**
 * Begin the local runtime mission for `goal` — or refuse, loudly, when this repo
 * is already occupied by a DIFFERENT one.
 *
 * §19: *an agent's claim of success must never become proof of success.* This
 * function was the hole that made a stale ledger's claim into proof.
 *
 * `stwin start` refuses whenever `.stwin/events.jsonl` holds any event at all
 * (bin/stwin.js:568) — including a mission that finished successfully. morning
 * swallowed that refusal as `{ok:true}` and ran on. Measured on this machine,
 * 2026-08-10, with two real Company OS missions queued against one repo:
 *
 *   mission 1  "FIRST GOAL alpha"   → COMPLETE · VERIFIED   (it really ran)
 *   repo regresses — divide() stops raising, the suite goes red again
 *   mission 2  "SECOND GOAL beta — fix the regression"
 *              → claimed · **0 participant launches** · nothing executed
 *              → closed in the cloud as completed / passed:true, with
 *                 mission 1's summary: "FIRST GOAL alpha · COMPLETE · VERIFIED"
 *              → the regression untouched
 *
 * Every later mission in that repo drains the same way, so the Founder's whole
 * overnight queue reports green having done nothing. That is the exact failure
 * the Founder Test exists to catch, and no green suite could see it: every
 * crash-matrix machine gets a fresh repo, so no test had ever asked this repo to
 * run a second mission.
 *
 * The refusal is the fix. A machine that cannot run this mission must hand the
 * lease back so another can — never report it done. Liveness is preserved:
 * `runMission` returns phase `start`, `watchOnce` releases the claim, and the
 * mission goes back to the queue as Ready with a `blocked` the operator can act
 * on. Throughput is NOT the property being defended here; honesty is.
 *
 * Three outcomes, deliberately distinct (rule 11 — ask what makes this stop
 * being a check):
 *   started      `stwin start` created it. It is ours by construction.
 *   resumed      the repo's runtime mission was recorded as belonging to THIS
 *                cloud mission (`boundTo === missionId`) and its goal still
 *                agrees. That is a crash resume, including the important one:
 *                the local mission reached COMPLETED and the machine died
 *                before the cloud close. Refusing that would strand real work.
 *   refused      anything else, including *a goal we could not read*. An
 *                unreadable snapshot is "we could not tell", and "we could not
 *                tell" may never be spent as "it is fine" (rule 11 / AU10).
 *
 * A fourth outcome was added on 2026-08-11, after the first live production run
 * put TWO missions in one ledger: **refused because another morning process
 * holds this repo.** Everything above compares this mission against the ledger's
 * *existing* content, which is a check the writer performs on itself — and two
 * writers that both find an empty ledger both pass it. `stwin start`'s identical
 * check (bin/stwin.js:568) is separated from its `MissionCreated` append by two
 * config reads and two validations, so the window is wide and real: measured
 * here, lane A wrote seq 1–5 and lane B's `MissionCreated` landed at seq 6.
 * The gate is therefore taken under `lib/repo-lock.js` and the emptiness check
 * is made here, inside it, before `stwin start` is invoked at all.
 *
 * Identity is the cloud `mission_id`, never the goal text and never
 * `runMission`'s `isResume`. Both are already poisoned by the time this runs:
 *
 *   the goal      a queue may hold the same sentence twice — "run the nightly
 *                 suite" is a goal a Founder enqueues every night — and
 *                 goal-equality alone hands the second one the first one's
 *                 finished ledger.
 *   `isResume`    `persistClaimLocally` (watch.js) writes the NEW mission_id,
 *                 the NEW goal and `closed:false` into the claim state at claim
 *                 time, *before* `runMission` reads it. So a brand-new claim
 *                 satisfies every clause of `isResume`, and gating on it is a
 *                 check that is true in precisely the case it must refuse
 *                 (rule 11: what makes this stop being a check?).
 *
 * `boundTo` survives that rewrite because nothing but a real `stwin start`
 * writes it, and it is written with the mission id that start belonged to.
 *
 * @param {{boundTo?: string|null, missionId?: string|null}} [opts]
 *   `boundTo`   the cloud mission this repo's existing runtime mission was
 *               started for (`local_mission_for` in the claim state)
 *   `missionId` the cloud mission being run now
 */
export function ensureStarted(repo, goal, opts = {}) {
  // Held across the whole gate, not merely consulted before it. `stwin start`
  // reads the ledger and appends `MissionCreated` several file reads later, in
  // a process morning does not own — so morning must be what serialises them.
  // A `watchLoop`/`watchOnce` above us already holds it and keeps it on the way
  // out; anything else (`morning run`, a second `morning watch`) must take it.
  const mine = holdsRepoLock(repo);
  const lock = mine ? { ok: true } : acquireRepoLock(repo);
  if (!lock.ok) {
    return {
      ok: false,
      error: `${lock.error} — refusing to start a second mission in a repo another `
        + "morning process is running",
      blocked: {
        missing: "exclusive use of this repo",
        why: `${repo} is held by another morning process${lock.pid ? ` (pid ${lock.pid})` : ""}; `
          + "two `stwin start` runs against one ledger write two missions into it.",
        do: "Wait for that run to finish, stop it (`morning watch` → Ctrl-C), or queue "
          + "this mission against a different repo.",
      },
    };
  }
  try {
    return ensureStartedLocked(repo, goal, opts);
  } finally {
    if (!mine) releaseRepoLock(repo);
  }
}

/**
 * Is this run a resume of THIS mission's own, still-open ledger? The same
 * question `ensureStartedLocked` answers with `resumed`, asked before anything
 * is written: bound to this mission, exactly one `MissionCreated`, the same
 * goal, and not a terminal phase (`archiveTerminalLedger` moves those aside).
 * "Could not read the snapshot" answers false — it is never spent as a resume.
 */
function resumesOwnLedger(repo, goal, { boundTo = null, missionId = null } = {}) {
  if (!boundTo || !missionId || boundTo !== missionId) return false;
  const created = missionsOnLedger(repo);
  if (created.length !== 1) return false;
  const snap = stwinReportSnapshot(repo);
  if (typeof snap?.goal !== "string" || snap.goal !== goal) return false;
  return !TERMINAL_LEDGER_PHASES.has(String(snap?.phase || "").toUpperCase());
}

/** Every `MissionCreated` on this repo's ledger. One is healthy; two is the defect. */
function missionsOnLedger(repo) {
  return readLocalEvents(repo).filter((e) => e?.type === "MissionCreated");
}

/**
 * One ledger, one mission — or a refusal naming both of them.
 * @returns {null | {ok: false, error: string, blocked: object}} null when healthy
 */
function refuseDoubledLedger(repo) {
  const created = missionsOnLedger(repo);
  if (created.length <= 1) return null;
  const goals = created.map((e) => JSON.stringify(String(e?.payload?.goal ?? "").slice(0, 60)));
  return {
    ok: false,
    error: `${join(repo, ".stwin", "events.jsonl")} holds ${created.length} missions `
      + `(${goals.join(", ")}) — a second MissionCreated was written into a ledger `
      + "that already had one",
    blocked: {
      missing: "a ledger holding exactly one mission",
      why: "Every event in this file would be pushed as one mission's evidence, so the "
        + "other mission's work would be graded as this one's.",
      do: "Archive the ledger (`stwin report` for the record, then remove .stwin/) and "
        + "re-queue this mission; check nothing else is running against this repo.",
    },
  };
}

const TERMINAL_LEDGER_PHASES = new Set(["COMPLETED", "ABANDONED"]);

/* Anything on a ledger that means a participant was handed the mission or the
 * world was touched. `SupervisorDecision{action:"launch"}` is written BEFORE
 * the participant starts (stwin supervise.js runOnce) and the launch result
 * after it, so a launch that died mid-flight still counts. `LeaseAcquired` and
 * `ComprehensionGateResult` are NOT here on purpose: measured 2026-10-24, a
 * real D11 refusal writes both before skipping every participant. */
const SOMETHING_RAN = new Set(["ParticipantLaunchResult", "ParticipantDied", "VerificationVerdict", "BudgetConsumed"]);

/**
 * Was this repo's ledger's ONE mission refused by stwin before anything ran?
 *
 * stwin 83046da (D11, spec/decisions/B3.json): when every participant is
 * skipped for a named, fixable reason and nothing launched, `stwin run`
 * records `SupervisorDecision{action:"refuse-precondition"}`, leaves the
 * mission EXECUTING and exits 12. Before D11 the same run ended ABANDONED and
 * `archiveTerminalLedger` cleared it for the next mission; after D11 it stayed,
 * and the next `morning run` / `morning watch` claim in that repo was refused
 * ("repo already holds a different mission …") until a human deleted .stwin/.
 *
 * True only when ALL of: every line of the ledger parses; exactly one
 * `MissionCreated`; the ledger's own last phase is EXECUTING; its LAST
 * `SupervisorDecision` is `refuse-precondition`; and nothing in
 * `SOMETHING_RAN`, no `Effect*` event and no `launch` decision appears
 * anywhere. Every "could not tell" — no file, an unparseable line, no
 * decision, a decision with no action — answers false, so the refusal stays
 * (rule 11: no input turns this into "archive it").
 *
 * @param {string|null} text the raw `.stwin/events.jsonl`
 */
export function refusedBeforeAnyLaunch(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  let missions = 0;
  let phase = null;
  let lastDecision = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { return false; }
    const type = String(ev?.type || "");
    const body = ev?.payload || {};
    if (type === "MissionCreated") missions += 1;
    else if (SOMETHING_RAN.has(type) || type.startsWith("Effect")) return false;
    else if (type === "MissionPhaseChanged") phase = typeof body.to === "string" ? body.to : null;
    else if (type === "SupervisorDecision") {
      lastDecision = typeof body.action === "string" ? body.action : null;
      if (lastDecision === "launch") return false;
    }
  }
  return missions === 1 && phase === "EXECUTING" && lastDecision === "refuse-precondition";
}

function readLedgerText(repo) {
  try { return readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8"); } catch { return null; }
}

/**
 * The archive root: `<git-dir>/morning/archives`, which is inside the
 * repository and OUTSIDE its working tree.
 *
 * @returns {string|null} null when there is no git directory to put it in
 */
export function ledgerArchiveRoot(repo, { stat = statSync, readFile = readFileSync } = {}) {
  const dot = join(repo, ".git");
  let st;
  try { st = stat(dot); } catch { return null; }
  // A repo that is itself a linked worktree keeps `.git` as a FILE holding
  // `gitdir: <path>`. Resolving it keeps each worktree's archives its own.
  if (!st.isDirectory()) {
    try {
      const m = String(readFile(dot, "utf8")).match(/^gitdir:\s*(.+)$/m);
      if (!m) return null;
      return join(resolve(repo, m[1].trim()), "morning", "archives");
    } catch { return null; }
  }
  return join(dot, "morning", "archives");
}

/**
 * Archives an OLDER morning left in the WORKING TREE — `.stwin.<phase>-…` —
 * moved to where this one puts them. Without this the fix below only helps
 * repos that have never run a mission, and every repo that has one carries its
 * bleed forever.
 *
 * Best-effort by the same reasoning as the prune below: a directory that
 * refuses to move (in use, raced, unreadable root) is left exactly where it is
 * rather than turned into a failed archive.
 * @returns {number} how many were moved
 */
function sweepInTreeArchives(repo, root, { listDir, rename, mkdir }) {
  if (!root) return 0;
  let moved = 0;
  try {
    const stale = listDir(repo).filter((n) => n.startsWith(".stwin.") && n.length > ".stwin.".length);
    if (!stale.length) return 0;
    mkdir(root, { recursive: true });
    for (const name of stale) {
      try {
        rename(join(repo, name), join(root, name.slice(".stwin.".length)));
        moved += 1;
      } catch { /* in use, name taken, or raced — leave it where it is */ }
    }
  } catch { /* unreadable repo root, or no archive root — nothing to sweep */ }
  return moved;
}

/**
 * A finished ledger in `.stwin` is not a second mission — it is yesterday's
 * evidence. Watch used to claim the next cloud row and then refuse to start
 * it, cycling Ready↔Working until a human moved the directory. Archive the
 * terminal ledger first; never touch EXECUTING/VERIFYING.
 *
 * THE ARCHIVE LEAVES THE WORKING TREE. MEASURED 2026-08-22.
 *
 * It used to be renamed to `.stwin.<phase>-<id>-<ts>` beside `.stwin`, in the
 * tree, and everything that reads the tree read it. Mission two's evidence on
 * the cloud carried a step of mission ONE's words:
 *
 *   kind=note  GraphIndexed  "- MISSION mi_… — FIRST GOAL alpha —
 *                             .stwin.completed-…/brief.md:L1  [6 links]"
 *
 * because the code-graph indexer walked the archive and mission one's brief
 * ranked as code context for mission two. The same directory showed up in
 * `stwin report`'s "REVIEW THESE N HUNKS" — 31 hunks where 13 were the
 * mission's — and a participant grepping the tree can read it just as easily.
 *
 * `.gitignore` was the cheaper fix and is the wrong one twice over: it only
 * hides the archive from tools that consult git (the indexer here happened to,
 * a participant's own file search does not), and it makes `git clean -fdx`
 * delete the one thing this function exists to preserve. So the archive moves
 * OUT of the tree instead — nothing that walks the working tree can reach it,
 * whether or not it reads `.gitignore`.
 *
 * `<git-dir>/morning/archives` and not `~/.morning`: `.git` sits beside
 * `.stwin`, so the rename stays a same-filesystem rename — atomic, instant, and
 * incapable of EXDEV on a repo that lives on another volume. A repo with no git
 * directory at all falls back to the old in-tree name (`in_tree: true` in the
 * result, so it is reported rather than silent): there is no diff, no report and
 * no participant there to bleed into.
 */
export function archiveTerminalLedger(repo, snap, {
  now = new Date(),
  rename = renameSync,
  exists = existsSync,
  prune = (repo) => git(repo, ["worktree", "prune"], { stdio: "ignore" }),
  listDir = readdirSync,
  remove = rmSync,
  mkdir = mkdirSync,
  archiveRoot = ledgerArchiveRoot,
  /* OPT-IN, and only for a caller about to put a DIFFERENT mission here
   * (`ensureStartedLocked` when it is not a resume, `localLedgerOccupant`):
   * also archive a ledger stwin refused before any launch (D11) — see
   * `refusedBeforeAnyLaunch`. Off by default, because a resume of that same
   * mission is exactly D11's "a re-run with the precondition met proceeds". */
  refusedBeforeLaunch = false,
  readLedger = readLedgerText,
} = {}) {
  // Before anything else, and whatever this ledger's phase is: an archive an
  // older morning left in the tree bleeds on every mission, not only on the
  // ones that archive.
  const root = archiveRoot(repo);
  const swept = sweepInTreeArchives(repo, root, { listDir, rename, mkdir });

  const phase = String(snap?.phase || "").toUpperCase();
  // The snapshot and the ledger must agree: both EXECUTING. A snapshot that
  // could not be read is "could not tell", and keeps the refusal.
  const refused = refusedBeforeLaunch && phase === "EXECUTING" && refusedBeforeAnyLaunch(readLedger(repo));
  if (!TERMINAL_LEDGER_PHASES.has(phase) && !refused) {
    return { archived: false, phase: snap?.phase ?? null, swept };
  }
  const src = join(repo, ".stwin");
  if (!exists(src)) return { archived: false, phase, swept };
  const id = String(snap?.id || "unknown").replace(/[^\w.-]/g, "").slice(0, 40);
  const ts = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  // `refused-`, not `executing-`: the archive's name says why it was moved.
  const name = `${refused ? "refused" : phase.toLowerCase()}-${id}-${ts}`;

  let dest = null;
  let inTree = false;
  if (root) {
    try {
      mkdir(root, { recursive: true });
      rename(src, join(root, name));
      dest = join(root, name);
    } catch { dest = null; /* fall through to the in-tree name */ }
  }
  if (!dest) {
    // No git directory, or it would not take the move. The archive still has to
    // happen — a leftover ledger blocking every later mission is the failure
    // this function exists to prevent, and it outranks where the archive lands.
    dest = join(repo, `.stwin.${name}`);
    inTree = true;
    rename(src, dest);
  }

  /* A FLEET'S WORKTREES LIVE INSIDE THE DIRECTORY WE JUST MOVED.
   *
   * `.stwin/fleet/worktrees/<stream>` is a registered git worktree, and git
   * keeps that registration in `.git/worktrees/`, not in the directory itself.
   * Renaming `.stwin` therefore leaves the registry pointing at a path that no
   * longer exists, and the NEXT fleet dies on
   *
   *   fatal: '…/.stwin/fleet/worktrees/alpha' is a missing but already
   *   registered worktree
   *
   * which is the same permanent lane-closure this function exists to prevent,
   * one layer down. Measured here 2026-08-17 by archiving a ledger by hand and
   * watching the next fleet fail to check out either stream.
   *
   * `prune` only drops registrations whose directory is genuinely gone, so it
   * cannot touch a live worktree. Best-effort: a repo with no worktrees at all
   * is not an error, and failing to prune must not turn a successful archive
   * into a failure. */
  try { prune(repo); } catch { /* nothing registered, or no git — not fatal */ }

  /* THE ARCHIVE KEEPS THE EVIDENCE. IT DOES NOT NEED TO KEEP `node_modules`.
   *
   * Each archived stream carries a full `node_modules` along with it, because
   * the rename above moves `.stwin/` whole. Measured on this workspace
   * 2026-08-21: 13 archives holding 982 MB, of which 473 MB was `node_modules`,
   * 506 MB working-tree source, and 3 MB the ledgers this function exists to
   * preserve. A workspace can be on iCloud Drive, so that is half a gigabyte of
   * reinstallable packages syncing up and down, per accumulation.
   *
   * Only `node_modules` is dropped, and nothing else. The working tree is left
   * exactly as it was: after the prune above, an archived worktree can no longer
   * answer `git status` — it reports "not a git repository" — so there is no way
   * from here to tell uncommitted work from an older base commit, and this
   * function's whole premise is that an abandoned ledger is somebody's
   * unreviewed work. `node_modules` is the one part that is never anybody's
   * work and always reinstallable.
   *
   * Best-effort by the same reasoning as the prune: failing to reclaim space
   * must never turn a successful archive into a failure. */
  let reclaimed = 0;
  try {
    const worktrees = join(dest, "fleet", "worktrees");
    if (exists(worktrees)) {
      for (const stream of listDir(worktrees)) {
        const modules = join(worktrees, stream, "node_modules");
        if (!exists(modules)) continue;
        remove(modules, { recursive: true, force: true });
        reclaimed += 1;
      }
    }
  } catch { /* nothing to reclaim, or unreadable — the archive still stands */ }

  return {
    archived: true, phase, dest, in_tree: inTree, swept, modulesReclaimed: reclaimed,
    ...(refused ? { refused_before_launch: true } : {}),
  };
}

/** The gate itself. Never call this without holding the repo lock. */
function ensureStartedLocked(repo, goal, { boundTo = null, missionId = null } = {}) {
  // A ledger stwin refused before any launch (D11) is archived like an
  // ABANDONED one — unless this is that same mission resuming it (the
  // `resumed` branch below), which is the re-run D11 exists for.
  const prior = stwinReportSnapshot(repo);
  const resumingIt = Boolean(boundTo && missionId && boundTo === missionId
    && typeof prior?.goal === "string" && prior.goal === goal);
  archiveTerminalLedger(repo, prior, { refusedBeforeLaunch: !resumingIt });
  // morning's own emptiness check, inside morning's own lock. `stwin start`
  // has one too, but its check and its write straddle two contract/policy
  // reads in a process we do not hold — this one does not, so no ledger that
  // already names a mission is ever offered to `stwin start` at all.
  const occupied = missionsOnLedger(repo).length > 0;
  const doubled = refuseDoubledLedger(repo);
  if (doubled) return doubled;

  const r = occupied
    ? { ok: false, stderr: "a mission already exists here", stdout: "" }
    : stwin(["start", goal], { repo });

  if (r.ok) {
    // THE INVARIANT, checked on both sides of the write rather than assumed.
    // A writer morning's lock cannot see — a human running `stwin start` by
    // hand, a second machine on a shared filesystem — still lands here, and a
    // ledger holding two missions may never be reported as one mission's
    // evidence, so this refuses instead of running on (rule 7).
    return refuseDoubledLedger(repo) || { ok: true, started: true };
  }
  if (!/mission already exists/i.test(r.stderr + r.stdout)) {
    return { ok: false, error: r.stderr || r.stdout };
  }

  const snap = stwinReportSnapshot(repo);
  const priorGoal = typeof snap?.goal === "string" ? snap.goal : null;
  const sameMission = Boolean(boundTo && missionId && boundTo === missionId);
  if (sameMission && priorGoal !== null && priorGoal === goal) {
    return { ok: true, resumed: true, phase: snap?.phase ?? null };
  }

  const held = priorGoal === null
    ? "a mission whose goal this machine could not read"
    : sameMission
      ? `this mission's own ledger under a different goal (${JSON.stringify(priorGoal.slice(0, 80))})`
      : `a different mission (${JSON.stringify(priorGoal.slice(0, 80))}, ${snap?.phase ?? "phase unknown"})`;
  return {
    ok: false,
    error: `repo already holds ${held} — refusing to report this mission's `
      + "outcome from another mission's ledger",
    blocked: {
      missing: "a repo this mission can own",
      why: `${repo} still holds ${held}; \`stwin start\` refuses a second mission `
        + "and its ledger would be graded as this mission's work.",
      do: "Finish or archive the existing mission (`stwin report`, then remove .stwin/), "
        + "or queue this mission against a different repo.",
    },
  };
}

/**
 * Is this repo's local ledger already occupied — checked BEFORE any cloud
 * claim is made, not after one fails.
 *
 * THE BRAKE. Measured live, 2026-08-31/09-01: a harness `LIVE smoke` mission
 * was left EXECUTING in `.stwin/events.jsonl` (never archived — EXECUTING is
 * not a `TERMINAL_LEDGER_PHASES` phase). `ensureStartedLocked`'s refusal —
 * "repo already holds a different mission … refusing to report this
 * mission's outcome from another mission's ledger" — is correct and stays
 * exactly as it is: reporting one mission's outcome from another mission's
 * ledger would be worse than refusing. But that refusal only fires AFTER a
 * real objective has already been claimed from the queue, which means the
 * claim itself — not just the report — is the thing that must not happen.
 * Measured on this machine: 24 cycles, 24 claims, 24 releases, three
 * distinct real objectives burned this way in one night, because nothing
 * upstream of the claim asked the one question that already had an answer
 * sitting on disk.
 *
 * THE PROPERTY THIS BUYS: a worker that cannot start any mission must not
 * claim one. Call this before `cloudPending`/`cloudClaim` on the "new work"
 * path only — never on a resume of a claim this machine already holds, where
 * the ledger holding that same mission is not occupation, it is the resume
 * working as designed, and `ensureStartedLocked`'s existing `sameMission`
 * branch is what resumes it.
 *
 * Archives terminal ledgers first, via the same `archiveTerminalLedger` call
 * `ensureStartedLocked` makes, so a mission that finished a moment ago does
 * not read as "occupied" and does not falsely brake a worker that is
 * actually free to work.
 *
 * Never touches the ledger beyond that existing archive step. An EXECUTING
 * ledger that is not this worker's own mission is left exactly where it is —
 * clearing it is an operator action, not something a library silently does
 * to unstick itself. See the recovery-command note this session reports
 * alongside this fix.
 *
 * @returns {null | {mission_id: string|null, goal: string|null, phase: string|null, description: string}}
 *   null when the repo is free to claim; a description of the occupant otherwise.
 */
export function localLedgerOccupant(repo) {
  // The "new work" path only (see above), so a ledger stwin refused before any
  // launch is never this claim's own resume: archived, like an ABANDONED one.
  archiveTerminalLedger(repo, stwinReportSnapshot(repo), { refusedBeforeLaunch: true });
  if (missionsOnLedger(repo).length === 0) return null;
  const snap = stwinReportSnapshot(repo);
  const goal = typeof snap?.goal === "string" ? snap.goal : null;
  const phase = snap?.phase ?? null;
  return {
    mission_id: typeof snap?.id === "string" ? snap.id : null,
    goal,
    phase,
    description: goal === null
      ? "a mission whose goal this machine could not read"
      : `a different mission (${JSON.stringify(goal.slice(0, 80))}, ${phase ?? "phase unknown"})`,
  };
}

function claimTokenFromState(repo, explicit = null) {
  if (explicit) return explicit;
  const prior = loadCloudState(repo);
  return prior?.claim_token || null;
}

/**
 * Is this claim/steps/close failure a DEFINITIVE loss of the lease, as opposed
 * to a transient network/5xx blip we should retry while still holding it?
 *
 * Definitive means: the cloud will never accept this claim_token again for this
 * mission (someone else holds it, the mission is terminal, or it is gone).
 * Callers must clear local claim state on definitive loss — keeping it wedges
 * the worker into resuming a dead lease forever instead of taking new work.
 *
 * @param {{ok?: boolean, skipped?: boolean, status?: number, error?: string}} res
 */
export function isDefinitiveClaimLoss(res) {
  if (!res || res.ok) return false;
  if (res.skipped) return false; // not linked / nothing attempted
  if (res.status === 403 || res.status === 409 || res.status === 404) return true;
  return /already claimed|lost claim|not claimable|does not hold|lease (expired|lost)|mission not found/i
    .test(String(res.error || ""));
}

/**
 * Does a refused step push SAY it is about the lease?
 *
 * `isDefinitiveClaimLoss` reads every 403/404/409 as a lost lease, which is
 * right for the claim renew (whose only subject is the lease) and wrong for a
 * step push by a process that does hold one: a step refusal for any other
 * reason — a credential, a payload, a plane rule — is not evidence about the
 * lease, and the renew that runs before every push already asks the question
 * directly. So, for a lease holder, a step refusal counts as a lost lease only
 * when its words name the lease (the plane's "claim_token required — this
 * mission is leased to another machine", "claim_token does not hold this
 * lease", "claim lease expired", "already claimed", "not claimable"). Missing
 * words name nothing, so an unreadable body is NOT a lease loss here — the next
 * renew is.
 */
export function stepRefusalNamesTheLease(res) {
  if (!res || res.ok || res.skipped) return false;
  const why = String(res.error || "");
  return /claim_token|claim lease|lease (expired|lost)|already claimed|lost claim|not claimable|does not hold/i.test(why);
}

/**
 * Terminal mission status reported back by the cloud on a refused claim.
 *
 * 2026-08-31: widened from `["completed", "failed", "refused"]` to add
 * `inconclusive`, matching the control plane's own accepted status list
 * (`public.close_mission`, `verify/index.ts`) exactly — four words, not five.
 * `abandoned` is deliberately NOT in this list: it is not a status the cloud
 * can ever send back. `edge-hand` considered it and refused it (an
 * `ABANDONED` verdict maps to `status: "inconclusive"` in `ledger.js`'s
 * `inferOutcome` — see that comment for the bounded-claims collision this
 * avoids), and `close_mission`/`report/index.ts` both raise on anything
 * outside the four accepted words. A list here carrying a value its own
 * source cannot produce is a small lie that outlives whoever wrote it, so it
 * stays out on purpose, not by omission.
 *
 * This list is read-only classification of a status the cloud already sent
 * back, not something this file emits ahead of the cloud, so it carries none
 * of the deploy-order constraint `inferOutcome` does.
 *
 * The cloud's status column is lowercase by contract (`public.close_mission`),
 * distinct from the verdict word's UPPERCASE (`stwin/src/verifiers/index.js`
 * `VERDICTS`) — `res.data.status` is lower-cased defensively here as it always
 * was, but never re-cased on the way OUT; see `inferOutcome` in `ledger.js`
 * for where that direction matters.
 */
export function terminalCloudStatus(res) {
  const s = String(res?.data?.status || "").toLowerCase();
  return ["completed", "failed", "refused", "inconclusive"].includes(s) ? s : null;
}

/**
 * Push new ledger events to cloud. Returns count of events synced through.
 * Advances the cursor after each successful chunk so a mid-flight failure
 * does not resend already-accepted steps (appendStep is not idempotent).
 *
 * `onChunk(cursor)` is invoked after every chunk the cloud has ACKed, so the
 * caller can checkpoint the cursor durably. Without it, a crash during chunk N
 * re-posts chunks 1..N-1 on resume (duplicate evidence). Never checkpoint a
 * chunk the cloud did not accept — losing evidence is worse than duplicating it.
 */
async function pushCloudDelta(repo, missionId, lastSyncedIndex, claimToken = null, { onChunk = null } = {}) {
  const token = claimTokenFromState(repo, claimToken);
  const events = readLocalEvents(repo);
  if (events.length <= lastSyncedIndex) {
    return { ok: true, synced: lastSyncedIndex, newEvents: 0 };
  }

  let cursor = lastSyncedIndex;
  while (cursor < events.length) {
    const chunk = [];
    let end = cursor;
    while (end < events.length && chunk.length < 20) {
      const step = mapEventToStep(events[end]);
      end += 1;
      if (step) chunk.push(step);
    }
    if (chunk.length) {
      const pushed = await cloudSteps(missionId, chunk, { claimToken: token });
      if (!pushed.ok) {
        return {
          ok: false,
          error: pushed.error || "step sync failed",
          synced: cursor,
          status: pushed.status,
          lost: isDefinitiveClaimLoss(pushed),
        };
      }
    }
    cursor = end;
    if (typeof onChunk === "function") {
      try {
        onChunk(cursor);
      } catch {
        /* checkpoint is best effort — never fail a synced chunk on a disk hiccup */
      }
    }
  }
  return { ok: true, synced: cursor, newEvents: cursor - lastSyncedIndex };
}

/**
 * THE MODEL'S OWN SENTENCES, POSTED THROUGH THE SAME WIRE EFFECT STEPS USE —
 * and, unlike `observeSession` and `reportSkillCarriage` below, BEFORE the
 * close, not after.
 *
 * `report/index.ts`'s `step`/`steps` action refuses once a mission's status is
 * one of the four terminal words — "mission already closed", 409
 * (`supabase/functions/report/index.ts` around the `steps` handler). Neither
 * `observeSession` nor `reportSkillCarriage` posts a STEP, so both are free to
 * run after `cloudClose`; this does post steps, so it has to run while the
 * cloud still holds the mission open — alongside `pushCloudDelta` above, in
 * `syncToCloud`, not alongside them.
 *
 * IDEMPOTENT ACROSS RETRIES, THE SAME WAY `pushCloudDelta` IS. These rows are
 * not part of the ledger event stream `lastSyncedIndex` already covers (the
 * transcript is not a `.stwin/events.jsonl` event), and `appendStep` is not
 * idempotent — so a `flushPendingCloud` retry of the whole `syncToCloud` call
 * after a LATER failure (e.g. `cloudClose` itself, or the network between here
 * and there) must not re-post rows the cloud already stored. `transcriptProseSteps`
 * is a pure read of a transcript that cannot change once the mission's
 * participant has exited, so it returns the same ordered list on every call;
 * `transcript_steps_synced_count` on the cloud-state file (the same file
 * `last_synced_index` already lives on) is the cursor into THAT list, advanced
 * one chunk at a time exactly like `pushCloudDelta`'s own cursor — one idiom,
 * not a second one.
 *
 * WHAT NEVER LEAVES THE MACHINE ON THIS PATH, EXACTLY. `transcriptProseSteps`
 * (session-learnings.js) reads nothing at all — neither store — unless the
 * founder has `MORNING_LEARNINGS=1` set (the same consent gate
 * `session-learnings.js` already requires before it reads a session for
 * belief extraction; this reuses it rather than opening a second, ungated
 * path). When it is set, the function reads only `type:"text"` blocks off
 * `type:"assistant"` messages — never `tool_use` input and never a tool
 * result. On top of that block-type filter, any individual paragraph quoting
 * a fenced code span, a diff hunk, a credential-shaped line, or a known
 * secret-key format is dropped whole (`containsPastedContent`) — a model
 * narrating its own work in prose can still paste the thing it is narrating,
 * and that is repository contents wearing prose, not a lesson. That denylist
 * is defense in depth, not the reason posting is safe by default — see
 * `containsPastedContent`'s own header for why it cannot be made complete;
 * the consent gate is what makes an evaded denylist an opted-in risk rather
 * than an unconsented leak.
 *
 * BEST-EFFORT. A transcript that cannot be read, or a post that fails, must
 * never stop the mission's own close — nothing below this function's call site
 * in `syncToCloud` (`outcome`, `snapshot`, `cloudClose`) depends on it.
 */
async function postTranscriptProseSteps({ repo, missionId, token }) {
  if (!missionId) return { posted: 0, reason: "no mission id" };

  let rows;
  try {
    rows = transcriptProseSteps(repo);
  } catch (e) {
    return { posted: 0, reason: `transcript read failed: ${e?.message || e}` };
  }
  if (!Array.isArray(rows)) rows = [];

  const state = loadCloudState(repo) || {};
  const already = state.transcript_steps_mission_id === missionId
    ? (Number.isInteger(state.transcript_steps_synced_count) ? state.transcript_steps_synced_count : 0)
    : 0;
  if (already >= rows.length) {
    return { posted: 0, reason: rows.length ? "already posted for this mission" : "no transcript prose found" };
  }

  let cursor = already;
  while (cursor < rows.length) {
    const chunk = rows.slice(cursor, cursor + 20);
    const pushed = await cloudSteps(missionId, chunk, { claimToken: token })
      .catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (!pushed?.ok) {
      saveCloudState(repo, {
        ...(loadCloudState(repo) || {}),
        transcript_steps_mission_id: missionId,
        transcript_steps_synced_count: cursor,
      });
      return { posted: cursor - already, reason: pushed?.error || "transcript step post failed" };
    }
    cursor += chunk.length;
    saveCloudState(repo, {
      ...(loadCloudState(repo) || {}),
      transcript_steps_mission_id: missionId,
      transcript_steps_synced_count: cursor,
    });
  }
  return {
    posted: cursor - already,
    reason: `${cursor} transcript step${cursor === 1 ? "" : "s"} posted`,
  };
}

/**
 * Push local ledger events + close to SessionTwin. Safe to call again after a
 * partial failure (close is idempotent server-side).
 */
/**
 * Read what just happened and, if the founder turned this on, ask their own
 * Claude whether any of it is worth remembering.
 *
 * WHAT IT READS: the local `stwin report` output and the run summary — text
 * that is already on this machine and was already written to the ledger. It
 * does not open the repository, does not read the transcript file, and does
 * not touch anything the mission did not produce.
 *
 * WHAT IT SENDS: at most three `{kind, statement}` rows. Never the text it read.
 *
 * WHAT IT COSTS WHEN OFF: one boolean check. `learningsEnabled` is false unless
 * MORNING_LEARNINGS=1, and the whole path short-circuits — a machine that never
 * opts in behaves exactly as it did before this existed.
 */
async function observeSession({ repo, missionId, snapshot, report, outcome, executor, token }) {
  if (!learningsEnabled()) return { enabled: false, stored: 0, reason: "off" };

  /* THE TRANSCRIPT FIRST, THE SCOREBOARD ONLY IF THERE IS NONE.
   *
   * Measured across 13 real sessions: the scoreboard (`stwin report` plus the
   * summary, a median of 729 characters of goal-restatement, status word and
   * effect counts) yields zero learnings, and correctly so — it contains no
   * durable knowledge to find. The transcript stwin already wrote beside the
   * mission yields real ones. Reading it changes nothing about what leaves this
   * machine; see `sessionDigest`. */
  const transcript = digestForRepo(repo);
  const sessionText = transcript || [snapshot?.summary, report?.stdout, outcome?.summary]
    .filter(Boolean).join("\n\n");

  const extracted = extractLearnings({
    goal: snapshot?.goal || outcome?.goal || "",
    doneWhen: snapshot?.done_when || "",
    outcome: `${snapshot?.status ?? outcome?.status ?? "unknown"} (passed=${snapshot?.passed ?? outcome?.passed ?? "unknown"})`,
    session: sessionText,
  });
  if (!extracted.ok || !extracted.learnings.length) {
    return { enabled: true, source: transcript ? "transcript" : "report", stored: 0, reason: extracted.reason, rejected: extracted.rejected };
  }

  /* The digest is over the exact text the extractor read, so a belief's
   * citation can name WHICH session produced it without the session being
   * stored anywhere. Same device as `knowledge-pack.js` uses to prove which
   * instructions were in effect for a run. */
  const digest = createHash("sha256").update(sessionText).digest("hex");

  const posted = await cloudLearnings(missionId, {
    learnings: extracted.learnings,
    tool: executor,
    sessionId: missionId,
    digest,
    claimToken: token,
  }).catch((e) => ({ ok: false, error: String(e?.message || e) }));

  return {
    enabled: true,
    source: transcript ? "transcript" : "report",
    stored: posted?.stored ?? 0,
    reason: posted?.ok ? (posted.reason || "stored") : (posted?.error || "post failed"),
    rejected: [...(extracted.rejected || []), ...(posted?.rejected || [])],
  };
}

/**
 * THE MACHINE'S OWN ANSWER, SENT — not thrown away.
 *
 * `materializeSkills` already computed which of `employee.skills` landed on
 * disk and which of the five reasons refused each of the rest
 * (`knowledge-pack.js:448`); `run.js` read only a console line out of it. This
 * is the second reader: it turns the same return value into the worker's half
 * of `public.skill_carries` (`lib/skill-carriage.js` shapes it, this only
 * posts it) — a small write, best-effort, after the evidence that actually
 * grades the mission.
 *
 * NEVER awaited for its own failure to matter: `buildSkillCarriageReport`
 * cannot throw (see its header), `cloudSkillCarriage` degrades any network or
 * auth failure to `{ok:false, ...}` the same way every other cloud call here
 * does, and this function's own try/catch is the third layer in case a caller
 * ever changes either of those guarantees without re-reading this comment.
 * The mission's `ok` never reads this return value.
 */
async function reportSkillCarriage({ employeeSkills, applied, missionId, claimToken }) {
  try {
    const built = buildSkillCarriageReport({ employeeSkills, applied, missionId, claimToken });
    if (!built.ok) return { sent: 0, reason: built.reason, unreportable: built.unreportable || [] };
    const posted = await cloudSkillCarriage(built.body);
    return {
      sent: posted?.ok ? built.body.skills.length : 0,
      reason: posted?.ok ? "stored" : (posted?.error || "post failed"),
      unreportable: built.unreportable || [],
    };
  } catch (err) {
    // Bookkeeping about a side effect that already happened must never be
    // the reason a mission's own result is in doubt.
    return { sent: 0, reason: err?.message || String(err), unreportable: [] };
  }
}

/**
 * EVIDENCE THE MODEL OPENED WHAT LANDED ON DISK — separate from and
 * strictly weaker than `skillsCarried` above. `skillsCarried` proves a
 * skill's bytes were WRITTEN (`materializeSkills`/`skill-carriage.js`); it
 * cannot see whether the model ever read the file. Audit 2026-09-17 §3: "the
 * 24 KB of discipline skills the hire writes to disk are never confirmed
 * read." A `tool_use` block named `Skill` in the mission's own transcript
 * (`session-learnings.js` already locates that transcript for
 * `observeSession` above) is the model's own record that it invoked the
 * skill tool — still not proof the instructions changed anything the model
 * did, only that the file was opened, which is exactly what this posts and
 * nothing more.
 *
 * Same three guarantees `reportSkillCarriage` states for itself just above:
 * cannot throw (`skillReadsForRepo`/`skillReadStep` are pure and guarded on
 * every field), degrades any network or auth failure to `{ok:false}` the
 * same way every other cloud call in this file does (`cloudSteps` ->
 * `report()`), and this function's own try/catch is the backstop. UNLIKE
 * `skillsCarried`, this is called from `syncToCloud` BEFORE `cloudClose` —
 * see the call site's own comment for why: it posts through the `steps`
 * action, which the cloud refuses once the mission is closed, and
 * `reportSkillCarriage` only gets away with the later placement because it
 * posts through a different action.
 *
 * Bounded to `MAX_SKILL_READS_PER_SESSION` (20) distinct skills, each
 * posted exactly once — `skillReadsForRepo` already dedupes, this does not
 * re-derive that. Absent transcripts post nothing: never a row claiming "no
 * skills were read", which this function has no way to stand behind.
 *
 * RETRY-SAFE, THE SAME WAY THE REST OF `syncToCloud` CLAIMS TO BE. This
 * function's docstring above it (`syncToCloud`'s own: "safe to call again
 * after a partial failure") did not used to cover this call — the `steps`
 * wire shape carries no dedup key, so a retried `syncToCloud` (the close
 * failed, or the process was interrupted between this call and
 * `cloudClose`) would re-derive the same slugs from the same transcript and
 * post the same `skill_read` rows a second time. The steps table has no
 * uniqueness on content, so that would land as duplicate "Skill read" rows
 * forever, not just once. Fixed the same way `pushCloudDelta`'s own resume
 * cursor is kept — a marker in the per-repo cloud state file
 * (`loadCloudState`/`saveCloudState`, already used by `persistCloudProgress`
 * a few lines above this function), keyed to `missionId` so a NEW mission on
 * the same repo is unaffected. Set only after `cloudSteps` itself reports
 * `ok:true` — a failed post leaves no marker, so the next retry tries again,
 * which is the correct behaviour for an actual failure.
 *
 * NOT DONE HERE: `payload.kind: "skill"` is not yet in the closed
 * vocabulary the cloud accepts (`sessiontwin/supabase/functions/_shared/
 * step-kind.ts` `STEP_KINDS`) — an unrecognised kind is coerced to `"note"`
 * server-side (`coerceStepKind`), never rejected, so this degrades safely
 * (title/detail/payload, including `payload.slug`, still land) but does not
 * yet read as a distinct evidence class in Mission Control until that
 * vocabulary is extended on the cloud side. That file is `edge-hand`'s
 * territory, not this one's.
 */
async function reportSkillReads({ repo, missionId, claimToken }) {
  try {
    const priorState = loadCloudState(repo);
    if (priorState?.skills_read_posted_for && priorState.skills_read_posted_for === missionId) {
      return { sent: 0, reason: "already posted for this mission (retry-safe)", slugs: [], scope: null };
    }
    const { slugs, scope } = skillReadsForRepo(repo);
    if (!slugs.length) {
      return { sent: 0, reason: "no skill invocations found in the mission's own transcript", slugs: [], scope: null };
    }
    const steps = slugs.map((slug) => skillReadStep(slug, scope));
    const posted = await cloudSteps(missionId, steps, { claimToken });
    if (posted?.ok) {
      // Best-effort marker only — never let bookkeeping about a side effect
      // that already happened put the mission's own result in doubt. A
      // failure here just means the next retry re-derives and re-posts,
      // which is the same behaviour this whole fix exists to remove but is
      // not a correctness regression on its own.
      try {
        saveCloudState(repo, { ...(loadCloudState(repo) || {}), skills_read_posted_for: missionId });
      } catch {
        /* ignore */
      }
    }
    return {
      sent: posted?.ok ? steps.length : 0,
      reason: posted?.ok ? "stored" : (posted?.error || "post failed"),
      slugs,
      scope,
    };
  } catch (err) {
    return { sent: 0, reason: err?.message || String(err), slugs: [], scope: null };
  }
}

/**
 * THE DRAFT PULL REQUEST'S OUTCOME, CARRIED BACK TO THEIR MISSION.
 *
 * `afterVerdict` (lib/draft-pr.js) opens the draft PR the user asked for, or
 * refuses by name, and until this the result stayed on this machine: a line
 * on stderr and a field on `runMission`'s return. The plane stores it on the
 * mission (`missions.draft_pr_outcome`, report/index.ts `steps`) and them
 * mission page shows one line from it.
 *
 * ONE STEP, through the `steps` path this worker already calls, marked
 * `stwin_type: "DraftPrOutcome"` and carrying exactly the shape
 * `draftPrOutcomeForPlane` builds — no sentence, no remote, no branch. It is
 * posted BEFORE the close for the same reason `reportSkillReads` is: the
 * plane refuses every step once a mission is closed.
 *
 * The outcome is recorded in this repo's cloud state KEYED BY THE MISSION ID
 * (`draft_pr_outcome_for`) by `runMission` before `syncToCloud` runs, so a
 * close that fails and is retried by `flushPendingCloud` — which calls
 * `syncToCloud` again, from a later process — still carries it, and a later
 * mission on the same repo never inherits it. `draft_pr_outcome_posted_for`
 * makes the retry not post it twice.
 *
 * Best-effort, like every write beside the close: a refusal or a failure is
 * logged by the caller and never touches the mission's own result.
 */
export function draftPrOutcomeStep(outcome) {
  const opened = outcome?.opened === true;
  return {
    kind: "note",
    title: opened ? "Draft pull request opened" : `No draft pull request — ${outcome?.reason}`,
    detail: opened
      ? (outcome.url || "gh reported a draft pull request opened, and printed no github.com address")
      : `the worker did not open the draft pull request the user asked for: ${outcome?.reason}`,
    payload: { stwin_type: "DraftPrOutcome", draft_pr_outcome: outcome },
  };
}

/** Record this mission's outcome for `syncToCloud` (and any retry of it). */
function recordDraftPrOutcome(repo, missionId, draft) {
  const outcome = draftPrOutcomeForPlane(draft);
  if (!missionId || !outcome) return null;
  try {
    saveCloudState(repo, { ...(loadCloudState(repo) || {}), draft_pr_outcome_for: { mission_id: missionId, outcome } });
  } catch {
    /* the state file could not be written: the post below still reads none, and says so */
  }
  return outcome;
}

async function reportDraftPrOutcome({ repo, missionId, claimToken }) {
  try {
    const state = loadCloudState(repo) || {};
    const pending = state.draft_pr_outcome_for;
    if (!pending || pending.mission_id !== missionId || !pending.outcome) return null;
    if (state.draft_pr_outcome_posted_for === missionId) {
      return { sent: false, recorded: null, reason: "already posted for this mission (retry-safe)" };
    }
    const posted = await cloudSteps(missionId, [draftPrOutcomeStep(pending.outcome)], { claimToken });
    if (posted?.ok && posted.draft_pr_outcome_recorded === true) {
      try {
        saveCloudState(repo, { ...(loadCloudState(repo) || {}), draft_pr_outcome_posted_for: missionId });
      } catch {
        /* ignore — a retry re-posts the same outcome, which the plane stores again */
      }
      return { sent: true, recorded: true, outcome: pending.outcome };
    }
    return {
      sent: posted?.ok === true,
      recorded: false,
      outcome: pending.outcome,
      reason: posted?.ok
        ? "the plane wrote the step but did not record the outcome on the mission (a plane older than the column)"
        : `${posted?.status ? `${posted.status} ` : ""}${posted?.data?.reason ? `${posted.data.reason}: ` : ""}${posted?.error || "post failed"}`,
    };
  } catch (err) {
    return { sent: false, recorded: false, reason: err?.message || String(err) };
  }
}

/**
 * A VERDICT THE PLANE DID NOT WRITE IS SAID, KEPT, AND ASKED FOR AGAIN.
 *
 * `cloudVerify` runs after the close has landed, so its failure is never a
 * lost close — but it is a lost Verdict, and the Verdict is the product. Its
 * answer used to ride out on `syncToCloud`'s return value, which nothing read:
 * a 503 (the plane's own answer while `verdicts` or its columns are missing)
 * or a dropped socket printed nothing and persisted nothing, the state said
 * `closed: true`, and `flushPendingCloud` skipped the mission for ever.
 *
 * Now the answer is written beside the mission as `pending_verify` —
 * `{mission_id, error, status, reason}` plus the evidence the request carried,
 * so the retry sends the same body — and one line says what the plane
 * answered and what happens next. `flushPendingCloud` asks `/verify` again
 * (`retryPendingVerify`) and nothing else: no step, no close.
 *
 * FINAL, not retried: 404 (the plane has no such mission for this workspace),
 * a 403 that is not an unconfirmed credential failure, and a 409 that is not
 * `still_running` — `verify/index.ts` says its decision refusals are facts
 * about stored steps that no later call can decide differently. Those are
 * marked `abandoned` so a watch cycle does not ask the same question for ever.
 * The mission then has no Verdict, and the line says UNVERIFIED.
 */
function verifyAnswerIsFinal(verdict) {
  const status = Number(verdict?.status);
  const reason = verdict?.reason ?? verdict?.data?.reason ?? null;
  if (status === 404) return true;
  if (status === 403) return reason !== "auth_unconfirmed";
  if (status === 409) return reason !== "still_running";
  return false;
}

function pendingVerifyLine(pending) {
  const answer = pending.status
    ? `the plane answered ${pending.status}${pending.reason ? ` (${pending.reason})` : ""}: ${pending.error}`
    : `no answer from the plane${pending.reason ? ` (${pending.reason})` : ""}: ${pending.error}`;
  const next = pending.abandoned
    ? "morning will not ask again — this mission stays UNVERIFIED"
    : "morning asks for it again on the next `morning watch` cycle or `morning report`";
  return `  ☁ Verdict not written for ${pending.mission_id} — ${answer}. The close landed; ${next}.`;
}

/**
 * Record what `/verify` answered for `missionId`. A written Verdict clears a
 * pending one for the same mission; anything else is persisted and said. The
 * record is written only when this repo's state already belongs to that
 * mission (or already holds its pending verify) — a caller syncing a mission
 * this state file does not describe gets the line, never a foreign record.
 */
function recordVerifyAnswer(repo, missionId, verdict, evidence) {
  const state = loadCloudState(repo);
  const ours = Boolean(state) && (state.mission_id === missionId || state.pending_verify?.mission_id === missionId);
  if (verdict?.ok === true) {
    if (ours && state.pending_verify?.mission_id === missionId) {
      saveCloudState(repo, { ...state, pending_verify: undefined });
    }
    return null;
  }
  const prev = ours && state.pending_verify?.mission_id === missionId ? state.pending_verify : null;
  const status = Number.isFinite(Number(verdict?.status)) && verdict?.status != null ? Number(verdict.status) : null;
  const pending = {
    mission_id: missionId,
    error: String(verdict?.error || "verify failed with no error text"),
    status,
    reason: verdict?.reason ?? verdict?.data?.reason ?? null,
    evidence: evidence || prev?.evidence || {},
    attempts: (Number(prev?.attempts) || 0) + 1,
    updated_at: new Date().toISOString(),
    ...(verifyAnswerIsFinal(verdict) ? { abandoned: true } : {}),
  };
  if (ours) saveCloudState(repo, { ...state, pending_verify: pending });
  console.error(pendingVerifyLine(pending));
  return pending;
}

/** `cloudVerify` rethrows a non-timeout transport error; here it is an answer. */
function verifyTransportFailure(e) {
  return { ok: false, error: String(e?.message || e), reason: "unreachable" };
}

/**
 * The verify-only retry `flushPendingCloud` runs for a closed mission whose
 * Verdict was not written. Sends the recorded evidence again — never steps,
 * never a close — and records the new answer the same way the first was.
 */
async function retryPendingVerify(repo, pending) {
  const answer = await cloudVerify(pending.mission_id, { ...(pending.evidence || {}) })
    .catch(verifyTransportFailure);
  const still = recordVerifyAnswer(repo, pending.mission_id, answer, pending.evidence);
  if (!still) {
    return { ok: true, phase: "verify", status: "verified", mission_id: pending.mission_id, verify: answer };
  }
  return {
    ok: false,
    phase: "verify",
    error: still.error,
    mission_id: pending.mission_id,
    ...(still.status ? { status: still.status } : {}),
    ...(still.abandoned ? { abandoned: true } : {}),
  };
}

async function syncToCloud(repo, missionId, fromEventIndex, executor = "cli://claude-code", claimToken = null, { onChunk = null, employeeSkills = null, skillsApplied = null, evidenceFromIndex = fromEventIndex } = {}) {
  const token = claimTokenFromState(repo, claimToken);
  const delta = await pushCloudDelta(repo, missionId, fromEventIndex, token, { onChunk });
  if (!delta.ok) {
    return { ok: false, error: delta.error, phase: "steps", lost: delta.lost, status: delta.status };
  }
  /* MUST run before `cloudClose` below, not after it. `reportSkillReads`
   * posts through the `steps` action (`cloudSteps` -> `report("steps", ...)`),
   * and the cloud's steps handler refuses every write once the mission is in
   * a closed status (`completed`/`failed`/`refused`/`inconclusive`) — see
   * `supabase/functions/report/index.ts`, the closed-mission check ahead of
   * the steps insert. `reportSkillCarriage` a few lines below survives being
   * placed after close only because it posts through a different action
   * (`cloudSkillCarriage`), not `steps`; that placement does not transfer to
   * this function, which is why this call sits here instead. Placed after
   * the delta push (so `pushCloudDelta`'s own failure path above is
   * untouched) and before `cloudClose` (so the mission is still open when
   * the steps write happens).
   */
  const skillsRead = await reportSkillReads({ repo, missionId, claimToken: token });
  // THE MODEL'S OWN SENTENCES — posted here, while the mission is still open,
  // not down near `learnings`/`skillsCarried` below. See
  // `postTranscriptProseSteps`'s header for why the ordering is load-bearing
  // and not cosmetic. Best-effort: never blocks or fails the close below.
  const transcriptSteps = await postTranscriptProseSteps({ repo, missionId, token })
    .catch((e) => ({ posted: 0, reason: String(e?.message || e) }));
  // THEIR DRAFT PULL REQUEST'S OUTCOME — a step, so it too goes while the
  // mission is still open. See `reportDraftPrOutcome`. Null: nothing to say.
  const draftPrOutcome = await reportDraftPrOutcome({ repo, missionId, claimToken: token });
  const events = readLocalEvents(repo);
  const outcome = inferOutcome(events);
  const snapshot = stwinReportSnapshot(repo);
  const report = stwin(["report"], { repo });
  const closed = await cloudClose(missionId, {
    ...outcome,
    passed: snapshot?.passed ?? outcome.passed,
    status: snapshot?.status ?? outcome.status,
    summary: (snapshot?.summary || report.stdout || outcome.summary || "").slice(0, 4000),
    runtime_snapshot: snapshot,
    executor,
    claimToken: token,
  });
  if (!closed.ok) {
    return {
      ok: false,
      error: closed.error || "close failed",
      phase: "close",
      outcome,
      lost: isDefinitiveClaimLoss(closed),
      status: closed.status,
      ...(closed.ledger_binding ? { ledger_binding: closed.ledger_binding } : {}),
      ...(closed.reason ? { reason: closed.reason } : {}),
    };
  }
  /* THE EVIDENCE THIS VERIFY CALL CAN CARRY, GATHERED FROM WHAT THIS RUN
   * ACTUALLY PRODUCED — never from the whole repo ledger, and never truncated
   * to `pushCloudDelta`'s progress cursor either. `events` above is the FULL
   * local ledger, which may hold an earlier mission on this same repo (see
   * the ledger-restart handling above `materializeEmployee`).
   *
   * TWO DIFFERENT INDICES, ON PURPOSE — they answer different questions and
   * collapsing them lost the cost column entirely (measured: 0 of 34 hosted
   * verdicts carried `attempt_cost`). `fromEventIndex` is "which events has
   * the cloud not seen yet" — correct for `pushCloudDelta` above, and it
   * advances every checkpoint, so by the time a run finishes it usually points
   * at only the last few events or none at all. `evidenceFromIndex` is
   * "where did THIS MISSION start" (`missionOriginIndex`/`beforeCount`) — it
   * never moves once the mission does, so the slice below always covers the
   * mission's whole life, not just whatever tail was still unpushed at close.
   * `verifyEvidence` is guarded on every field — see its header — so nothing
   * here can turn a missing digest or an absent critique file into a failed
   * or malformed verify call. */
  // THE FIRST WRITER, one line above the reader it feeds. `writeSelfCritique`
  // is deterministic — a fold over this SAME evidence window (evidenceFromIndex,
  // never fromEventIndex — see the comment block above), and never a model
  // looking at its own work (see that file's header for why the law puts it
  // here rather than on a participant). It runs after the participant is done
  // and before `verifyEvidence` below reads `.sessiontwin/self-critique.md`
  // back off disk, so a mission that just finished is the mission whose
  // critique document `selfCritiqueEvidence` finds. Never throws; a failed
  // write simply leaves `selfCritiqueEvidence` finding nothing, exactly as it
  // already handles a repo where no critique file exists at all. Sliced
  // separately from `evidence` below on purpose — the wiring guard in
  // `a-verdict-carries-its-own-evidence.test.js` matches the exact next line
  // verbatim, so this call keeps its own slice rather than sharing a variable.
  writeSelfCritique(repo, { events: events.slice(evidenceFromIndex), snapshot });
  const evidence = verifyEvidence({ repo, snapshot, events: events.slice(evidenceFromIndex) });
  // Second principal. Close already landed; a failed verify is UNVERIFIED, not a lost close.
  // A transport error `cloudPost` rethrows is an answer here, not a throw that
  // would reach runMission's catch and unrecord a close that already landed.
  const verdict = await cloudVerify(missionId, { claimToken: token, ...evidence }).catch(verifyTransportFailure);
  // Said and kept when it failed, cleared when it was written — see
  // `recordVerifyAnswer`. Never changes `ok` below: the close landed.
  const pendingVerify = recordVerifyAnswer(repo, missionId, verdict, evidence);

  /* THE OBSERVATION EDGE, and it is deliberately the last thing that happens.
   *
   * The mission is closed and the verdict is written before a single token is
   * spent on extraction. Everything below can fail — `claude` may not be on
   * PATH, the model may return prose, the network may be gone — and none of it
   * can touch the evidence above. `learnings` is reported so `morning run`
   * can say what it did, never so a caller can depend on it. */
  const learned = await observeSession({
    repo, missionId, snapshot, report, outcome, executor, token,
  });

  /* Same placement as `learnings` above and for the same reason: the mission
   * is already closed and verified, so nothing below this line may touch
   * that result, however it turns out. */
  const skillsCarried = await reportSkillCarriage({
    employeeSkills, applied: skillsApplied, missionId, claimToken: token,
  });

  return {
    ok: true,
    status: closed.status || outcome.status,
    already_closed: closed.already_closed,
    snapshot,
    verify: verdict,
    ...(pendingVerify ? { pending_verify: pendingVerify } : {}),
    learnings: learned,
    skills_carriage: skillsCarried,
    skills_read: skillsRead,
    transcript_steps: transcriptSteps,
    draft_pr_outcome: draftPrOutcome,
  };
}

/**
 * One product command: setup + supervise + optional cloud report.
 * @param {object} opts
 * @param {string} opts.repo
 * @param {string} opts.goal
 * @param {string|null} opts.doneWhen
 * @param {boolean} [opts.force=false] — overwrite an existing `contract.json`
 *   with `doneWhen` instead of refusing when the two disagree. Forwarded
 *   straight to `ensureInit`'s own `force`; see that function's header for why
 *   a disagreement refuses rather than silently keeping the old contract.
 * @param {boolean} opts.demo — use scripted participant (no Claude key)
 * @param {boolean} [opts.cloud=true] — mirror evidence to SessionTwin when linked
 * @param {string|null} [opts.claimedMissionId] — bind to a pre-enqueued cloud mission (skip cloudStart)
 * @param {string|null} [opts.claimToken]
 * @param {string|null} [opts.agentId] — an employee id, from either of two
 *   provenances. On a CLAIMED mission (`claimedMissionId` set) it is the
 *   binding the cloud already made at claim time (`watch.js` reads it off
 *   `claimed.agent_id`) and is only ever persisted locally. On a FRESH,
 *   operator-started mission (the `cloudStart` branch — `bin/morning.js
 *   run --employee <id>`) it is sent to the cloud on the `start` wire body
 *   and the cloud does the binding; a name the cloud refuses (not this
 *   workspace's, archived, or unknown) stops the run with `phase: "employee"`
 *   and the cloud's own `blocked` — it never falls back to an unbound run.
 * @param {"local"|"remote"} [opts.provenance="local"] — where `doneWhen` came
 *   from. `local` is a human at this machine's own CLI. `remote` is anything
 *   that arrived over the network, and it is resolved through
 *   `resolveClaimedDoneWhen` before one byte of it can reach a process.
 *   This is the single choke point on purpose: a caller that forgets to gate
 *   cannot create the hole, because the gate is here rather than at the caller.
 */
/**
 * MAY THE DEMO RUN WITHOUT OS ISOLATION — and it is the only thing that may.
 *
 * `stwin` requires a foreign-uid participant user by default, and refuses to
 * launch without one. That is right: a participant is a model with tools, and
 * it is treated as hostile.
 *
 * It also closed the front door. `morning demo` is the first line of the README
 * — "60-second proof, no API key, run this first" — and on any Mac that has not
 * run `sudo scripts/provision-participant-user.sh` it printed:
 *
 *     ✗ ABANDONED — no participant could be handed the mission
 *       script  participant isolation required: provision OS user 'stwin-agent'
 *
 * The refusal was correct and the situation was absurd: the thing being refused
 * is `demo/participant.js`, a file shipped inside this package that edits one
 * function in a scratch repository and exits. It is not an agent. There is no
 * model, no network, no tool call, and nothing for isolation to isolate.
 *
 * So the exemption is exactly this shape, and no wider:
 *
 *   · `--demo` only. Every real participant — claude-code, cursor, codex — is
 *     unaffected, including under `morning run` and `morning watch`.
 *   · the BUNDLED script only. `MORNING_DEMO_PARTICIPANT` exists so the
 *     recovery suites can point `--demo` at a participant that hangs or dies
 *     mid-write; that is precisely when "it is our own code" stops being true,
 *     so an override falls back to the isolated path and fails closed.
 *   · env vars on ONE child process. Nothing is written to disk, no default
 *     changes, and `morning doctor` still reports isolation as missing —
 *     because it is.
 *
 * TWO VARIABLES, BECAUSE PERMISSION IS NOT SELECTION. Measured 2026-08-11, on
 * the same machine where the demo had worked that morning, minutes after the
 * operator provisioned the isolated OS user `stwin-agent` (uid 502):
 *
 *     Error: Cannot find module '…/morning/demo/participant.js'
 *     exit 1 · participant-finished exit 1 · script
 *     Demo failed at FAILED
 *
 * The file exists and is tracked. `STWIN_ALLOW_SAME_UID_PARTICIPANT` only ever
 * PERMITTED same-uid; it never asked for it. With `stwin-agent` present,
 * `resolveConfiguredParticipantUser` auto-detected it anyway, the scripted
 * participant launched as uid 502, and uid 502 cannot traverse the operator's
 * iCloud home. Node reports that permission failure as `Cannot find module` —
 * so provisioning the security feature broke the product's first command, and
 * said nothing true about why.
 *
 * `STWIN_PARTICIPANT_SAME_UID` is the second half: it suppresses isolation
 * DETECTION and never the REQUIREMENT. With isolation required and no user
 * resolved, the launch is still refused exactly as it is today — so the worst
 * this variable can do to a production machine is stop it, and the only way it
 * yields a same-uid participant is alongside `STWIN_ALLOW_SAME_UID_PARTICIPANT`,
 * which is the flag that already carries that decision. It cannot turn a
 * refusal into a launch.
 *
 * @returns {Record<string,string>} env additions for the stwin child
 */
export function demoIsolationEnv({ demo = false, script = null } = {}) {
  if (!demo) return {};
  if (String(script || "") !== bundledParticipantScript()) return {};
  return {
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",  // may run at our uid
    STWIN_PARTICIPANT_SAME_UID: "1",        // and do not go looking for another
  };
}

/**
 * WHAT THE DEMO LAUNCH WILL ACTUALLY DO — asked, not asserted.
 *
 * The line `morning demo` prints above the run used to be a string literal:
 *
 *     · scripted participant (demo/participant.js) · runs as you, no OS isolation
 *
 * On a provisioned machine that sentence was false. The participant was being
 * launched as `stwin-agent`, which is why it could not read its own file. A
 * product whose whole discipline is §38 printed a claim its own launch
 * contradicted — and the claim was the more serious defect, because a broken
 * demo announces itself and a false banner does not.
 *
 * So the banner is computed from the env this run will really send, through the
 * same resolver `stwin` will really use. If `STWIN_PARTICIPANT_SAME_UID` is not
 * honoured by the installed `stwin`, or the exemption was withheld because the
 * participant is not ours, this returns the isolated-launch wording instead —
 * it cannot claim same-uid without having asked.
 *
 * @param {{demo?: boolean, script?: string|null, env?: Record<string,string|undefined>,
 *   resolveStatus?: typeof participantIsolationStatus}} [opts]
 * @returns {{env: Record<string,string>, same_uid: boolean, isolated_user: string|null,
 *   asked: boolean, line: string}} `env` is exactly what the child will receive;
 *   `asked` is false when the resolver could not be consulted at all, and an
 *   unconsulted resolver is never read as a yes.
 */
export function demoLaunchDisclosure({
  demo = false,
  script = null,
  env = process.env,
  resolveStatus = participantIsolationStatus,
} = {}) {
  const exemption = demoIsolationEnv({ demo, script });
  const who = script === bundledParticipantScript() ? "demo/participant.js" : String(script || "none");

  if (!Object.keys(exemption).length) {
    return {
      env: exemption,
      same_uid: false,
      isolated_user: null,
      asked: false,
      line: `· scripted participant (${who}) · not the bundled demo — the isolated OS user is required, exactly as a real mission requires it`,
    };
  }

  // The exemption was granted. Whether it is HONOURED is a question about the
  // installed stwin, and only stwin can answer it.
  let status = null;
  let asked = true;
  try {
    status = resolveStatus({ ...env, ...exemption });
  } catch {
    asked = false;   // an unaskable resolver is not a yes
  }
  const isolatedUser = status?.participant_user || null;
  if (isolatedUser) {
    return {
      env: exemption,
      same_uid: false,
      isolated_user: isolatedUser,
      asked,
      line: `· scripted participant (${who}) · launched as OS user ${isolatedUser} — this stwin does not honour STWIN_PARTICIPANT_SAME_UID, so it does NOT run as you`,
    };
  }
  if (!asked) {
    // Unknown is not proven. The exemption is still being sent — say that, and
    // say only that.
    return {
      env: exemption,
      same_uid: false,
      isolated_user: null,
      asked,
      line: `· scripted participant (${who}) · asked to run as you — this stwin could not say which OS user it will use`,
    };
  }
  return {
    env: exemption,
    same_uid: true,
    isolated_user: null,
    asked,
    line: `· scripted participant (${who}) · runs as you, no OS isolation`,
  };
}

/**
 * ONE WRITER FOR THE WHOLE RUN, NOT ONLY FOR ITS START.
 *
 * `ensureStarted` takes the repo lock (lib/repo-lock.js) across `stwin start`
 * and, when it took it, gives it back on the way out — so a standalone
 * `morning run` held the repository only for its first seconds, and for the
 * rest of the run nothing outside the process could see it was there. A
 * `morning watch` started on the same repo could take the lock and flush the
 * run's open record, and a record with no `runner` (written by a version
 * before e69be2b) could be closed mid-run by another terminal's
 * `morning report` (audit morning-run-3).
 *
 * So a runMission that does NOT already hold the lock now holds it from just
 * before `ensureStarted` to its return. `ensureStarted` sees the lock as its
 * own and keeps it, exactly as it does under a `watchLoop`/`watchOnce`, whose
 * behaviour is unchanged: a caller that already holds the lock keeps holding
 * it and this wrapper releases nothing it did not take. A refused acquisition
 * changes nothing either — `ensureStarted` asks again and refuses in its own
 * words. `flushPendingCloud` reads a live foreign holder as a run in flight.
 */
export async function runMission(opts = {}) {
  const repo = opts?.repo;
  const heldBefore = repo ? holdsRepoLock(repo) : true;
  try {
    return await runMissionUnderLock({ ...opts, holdRepoLock: !heldBefore });
  } finally {
    if (!heldBefore && holdsRepoLock(repo)) releaseRepoLock(repo);
  }
}

async function runMissionUnderLock({
  holdRepoLock = false,
  repo,
  goal,
  doneWhen,
  force = false,
  demo = false,
  cloud = true,
  claimedMissionId = null,
  claimToken = null,
  agentId = null,
  executorUri = null,
  machineId = null,
  tools = null,
  signal = null,
  provenance = "local",
  /* Open a DRAFT PR with the receipt as its body after a PASS. Opt-in: only
   * `true` asks, and nothing else pushes or calls gh. See lib/draft-pr.js. */
  draftPr = false,
  /* The founder's own method, handed to this employee for this mission.
   * null means no pack was asked for and nothing changes — the mechanism is
   * opt-in, so an existing caller cannot start carrying knowledge by accident.
   * See lib/knowledge-pack.js for why an absent or empty pack is a refusal. */
  knowledgePack = null,
  /* The employee this mission was given to, as the cloud claim now returns them.
   * Optional and additive: an unclaimed or unhired mission passes null and
   * nothing about the run changes. */
  employee = null,
  contextPack = null,
  contextPackDigest = null,
  contextPackStatus = null,
  assertedLearnings = null,
  assertedLearningsStatus = null,
}) {
  /**
   * WHO WILL EXECUTE THIS — asked first, because everything after it writes.
   *
   * This refusal already existed, 100 lines further down, next to the argv it
   * guards. That position is what made a missing argument expensive rather than
   * merely wrong: `bin/morning.js` never passed `executorUri`, so `morning run`
   * refused here on EVERY invocation — after `ensureInit` had written
   * `contract.json` and `stwin.policy.json`, `ensureHooks` had installed
   * `.claude/settings.json`, `ensureStarted` had created a local mission, and
   * the CLI had already spent one of the operator's free runs.
   *
   * A gate whose answer cannot change between here and there belongs at the top.
   * Refusing before the first write is what makes the refusal free, and the
   * caller's own gate (bin/morning.js) is the other half — two layers, two
   * guards, because a library caller can forget what a CLI parser cannot.
   */
  //
  // WHICH stwin PARTICIPANT that is, resolved once, here, for the same reason.
  // `--failover` used to be built 130 lines below out of the URI's own text, so
  // `cli://gemini` became `--failover gemini` while stwin's registry id is
  // `gemini-cli` — `stwin run` died with `unknown participant gemini` after the
  // contract, the policy, the hooks and the local mission had all been written.
  // A name the runtime does not have is knowable before the first write.
  let participantId = "script";
  if (!demo) {
    const declared = String(executorUri || "").trim();
    if (!declared) {
      return {
        ok: false,
        phase: "doctor",
        error: "executorUri required — refuse silent Claude fallback",
        blocked: {
          missing: "executorUri",
          why: "No caller named the tool that should execute this mission.",
          do: "Pass --executor cli://<tool> (morning run) or enqueue the mission with an explicit cli:// executor.",
        },
      };
    }
    if (!declared.startsWith("cli://")) {
      return {
        ok: false,
        phase: "doctor",
        error: `unsupported executorUri "${executorUri}" — must be cli://…`,
      };
    }
    participantId = participantIdFor(declared);
    if (!participantId) {
      return {
        ok: false,
        phase: "doctor",
        error: `no stwin participant runs "${declared}" — refuse before writing anything`,
        blocked: {
          missing: "stwin participant",
          why: `Nothing in stwin's participant registry answers to ${declared}, so --failover would name a participant that does not exist.`,
          // Listed from the table rather than typed out: a refusal that names a
          // stale set of tools is the same defect one layer down.
          do: `Enqueue the mission with an executor this build can run: ${PRODUCTION_TOOL_SLUGS.map((s) => `cli://${s}`).join(", ")}.`,
        },
      };
    }
  }

  // G-4. Everything below this block treats `doneWhen` as a command to execute.
  // Nothing above it may have come off the wire unexamined.
  let contractProvenance = "local";
  let effectiveDoneWhen = doneWhen;
  let doneWhenSource = "local";
  let typedDoneWhen = null;
  // The predicates a bar brings beside its outcome — today only `repo-tests`'
  // guard over the test files — and the label its PASS must carry.
  let doneWhenGuards = [];
  let doneWhenPassLabel = null;
  if (provenance !== "local") {
    // `repo` so a typed done_when whose verifier program lives inside this
    // very repository (a self-build mission) is refused before init.
    // `carriesGuard`: the slim contract below writes `resolved.invariants`.
    const resolved = resolveClaimedDoneWhen(doneWhen, { repo, carriesGuard: true });
    if (!resolved.ok) {
      return { ok: false, phase: "done-when", error: resolved.error, blocked: resolved.blocked };
    }
    effectiveDoneWhen = resolved.doneWhen;
    contractProvenance = resolved.provenance;
    doneWhenSource = resolved.source;
    typedDoneWhen = resolved.typed || null;
    doneWhenGuards = Array.isArray(resolved.invariants) ? resolved.invariants : [];
    doneWhenPassLabel = resolved.passLabel || null;
    if (resolved.source === "vocabulary") {
      console.log(`  ⛨ done_when "${String(doneWhen).slice(0, 60)}" → local verifier ${resolved.verifier}`);
    } else if (resolved.source === "typed") {
      console.log(`  ⛨ typed done_when ${JSON.stringify(resolved.typed).slice(0, 160)} → this machine's ${resolved.verifier}`);
      if (resolved.verifier === "repo-tests") {
        console.log(`  ⛨ repo-tests: \`${resolved.doneWhen}\`, and no change to ${resolved.guardedFiles} guarded file${resolved.guardedFiles === 1 ? "" : "s"} (the tests, and what selects, compiles and feeds them), and no new file where the guard looks`
          + ` — its PASS reads ${resolved.passLabel}`);
      }
    } else if (resolved.source === "allowlist") {
      console.log(`  ⛨ done_when authorised by ${morningPathForDisplay("allowed-commands")}`);
    }
  }

  const prior = (cloud && isLinked() && (!demo || Boolean(claimedMissionId)))
    ? loadCloudState(repo)
    : null;

  // A CRASH RESUME IS DECIDED BEFORE THE CONTRACT IS TOUCHED. `ensureInit` is
  // forced for a claimed mission with a done-when, so on a resume it ran
  // `stwin init --force --done-when` on a HEAD that already held the
  // participant's commit; stwin refused "already satisfied" (rightly — the work
  // is done) and `claimedAlreadySatisfied` closed the finished mission FAILED
  // before the verifier ever saw it. The test is the one `ensureStartedLocked`
  // applies further down: the claim state binds this repo's runtime mission to
  // THIS mission, the ledger holds exactly that one `MissionCreated` under this
  // goal, and it is not terminal (a terminal ledger is archived, not resumed).
  // Such a mission keeps the contract it started with: no re-init, no slim, no
  // baseline measured on a HEAD that already holds its work.
  // The claim state is read for this even with the cloud off — it is local, and
  // only a recorded binding to the claimed mission id can make this true.
  const claimState = prior || (claimedMissionId ? loadCloudState(repo) : null);
  const boundTo = typeof claimState?.local_mission_for === "string" ? claimState.local_mission_for : null;
  const bindingId = claimedMissionId || prior?.mission_id || null;
  // CLAIMED missions only: theirs is the forced init. A local `morning run`
  // keeps `ensureInit`'s own check, which refuses a --done-when that differs
  // from the contract instead of letting it be discarded in silence.
  const resumingOwnLedger = provenance !== "local" && resumesOwnLedger(repo, goal, { boundTo, missionId: bindingId });
  if (resumingOwnLedger) {
    console.log(`  ⛨ resuming mission ${bindingId}'s own ledger — the contract it started with stands; not re-initialised`);
  }

  // `repo-tests` ON A REPOSITORY WHOSE TESTS ALREADY PASS. The bar is "the
  // declared tests pass" AND "no test was added or edited", so on a green
  // repository it can never go from red to green. `stwin init` refused that as
  // "already satisfied", and `claimedAlreadySatisfied` closed the mission with
  // a remedy about removing a `contract.json` the repository never had. The
  // declared command is measured here, at base and the way the verifier will
  // run it, and a green result is refused with the real conflict. Red or
  // unmeasurable, nothing changes: init decides as before. Closed once, like
  // every bar the same HEAD will refuse on every claim.
  if (!resumingOwnLedger && typedDoneWhen?.verifier === "repo-tests" && effectiveDoneWhen) {
    const [base] = await measureRepoTests(repo, [{ command: effectiveDoneWhen, from: "typed done_when repo-tests" }]);
    if (base?.baseline === "PASS") {
      return {
        ok: false,
        phase: "done-when",
        error: `typed done_when refused: repo-tests: \`${effectiveDoneWhen}\` already passes at this repository's HEAD, `
          + "before any participant ran",
        close_as_failed: true,
        blocked: {
          missing: "a failing test for the work to make pass",
          why: `repo-tests grades a repository whose tests fail now; yours pass (\`${effectiveDoneWhen}\` exited 0 before any work), `
            + "and this bar forbids the mission from adding or editing a test, so no work could change the verdict",
          do: "commit the failing test that describes the work first, then re-queue with repo-tests; "
            + "or choose a different bar: a file exists, or a file contains",
        },
      };
    }
  }

  // THE REPO'S OWN TESTS, READ BEFORE `stwin init --force` BELOW OVERWRITES
  // THE CONTRACT THAT NAMED THEM. A claimed vocabulary or typed done-when is
  // slimmed to be the whole grade further down; on 2026-09-30 that slim threw
  // away a repository's green `npm test` and a mission that broke it was
  // recorded PASS (mission e8bdb7d7). See lib/repo-tests.js.
  const slimsToDoneWhen = !resumingOwnLedger
    && provenance !== "local"
    && (doneWhenSource === "vocabulary" || doneWhenSource === "typed")
    && Boolean(effectiveDoneWhen);
  const repoTestCandidates = slimsToDoneWhen ? repoTestCommands(repo, { exclude: [effectiveDoneWhen] }) : [];
  const repoTestsUncarried = slimsToDoneWhen ? uncarriedContractCommands(repo) : [];

  // A CLAIMED MISSION WITH NO BAR IS NOT GRADED BY THE LAST CLAIM'S BAR.
  // `ensureInit` keeps an existing contract when nobody named a done-when, and
  // that is right for a contract the operator wrote. It was wrong for the one
  // the PREVIOUS claimed mission left behind (2026-09-30, mission b9d57f2b):
  // its typed grep was already true, `stwin start` refused, and the mission was
  // claimed again and again without reaching a participant. Such a contract is
  // re-inferred from the repository, exactly as if it were absent.
  const inherited = !resumingOwnLedger && provenance !== "local" && !effectiveDoneWhen ? claimWrittenOutcomes(repo) : [];
  if (inherited.length) {
    console.log(`  ⛨ contract.json holds ${inherited.map((id) => JSON.stringify(id)).join(", ")} from an earlier claimed mission — `
      + "not this mission's bar; the repository's own is inferred instead");
  }

  const init = resumingOwnLedger ? { ok: true, skipped: true } : ensureInit(repo, {
    // A mission with no bar gets none from here, local or claimed: `stwin init`
    // infers it from the repository (see initDoneWhen).
    doneWhen: initDoneWhen(effectiveDoneWhen),
    // `requested` is `effectiveDoneWhen` ALONE. It was taken before the old
    // Python default was folded in above (gone since 2026-10-01; see
    // initDoneWhen) — the only way `ensureInit` could tell "somebody asked for
    // this" from "nobody had an opinion, so this file's own default is being
    // tried". Folding a default in first and THEN asking "was this requested"
    // is exactly what let a real `--done-when` travel silently discarded in
    // the first place, so the flag stays separate if a default ever returns.
    requested: Boolean(effectiveDoneWhen),
    // Remote done_when must rewrite contract.json or stale npm test/build
    // REPAIRs; `force` also carries the operator's own `--force`, now that
    // `bin/morning.js`'s `run` command actually reads it instead of accepting
    // it and doing nothing (the second silent drop measured on the incident
    // that added this parameter).
    //
    // `demo` forces only a LOCAL run (`morning demo` / `morning run --demo`).
    // It used to force every demo run, claimed ones included — so the proof
    // harness, which drives `watchOnce` with a scripted participant, always
    // overwrote the contract that production kept, and could not see the
    // inherited-contract defect above. A claimed mission's contract is now
    // prepared the same way whoever the participant is.
    force: (demo && provenance === "local") || force
      || (provenance !== "local" && Boolean(effectiveDoneWhen))
      || inherited.length > 0,
    provenance: effectiveDoneWhen ? contractProvenance : "local",
  });
  if (!init.ok) {
    const met = claimedAlreadySatisfied(init.error, provenance, "done-when", { ownLedger: resumingOwnLedger });
    if (met) return met;
    /* A CLAIMED mission that named no bar, on a repository stwin can find
     * nothing to grade in: `stwin init` refuses ("no outcome"), correctly. It
     * used to go back to the queue as a plain init failure, be claimed again
     * every cycle, and die at the claim cap with a message that never said what
     * was missing (review 2026-09-24). It is closed as failed instead, once,
     * with the reason and the fix. */
    if (!effectiveDoneWhen && provenance !== "local") {
      return {
        ok: false,
        phase: "done-when",
        error: init.error,
        close_as_failed: true,
        blocked: {
          missing: "a done_when for this mission",
          why: "the mission named no bar and this repository has no tests stwin can recognise, so nothing could grade the work",
          do: "add tests the repository runs (npm test, or tests/ for Python), or give the objective a plan step with a done_when",
        },
      };
    }
    // A local run's two init refusals carry the remedy in morning's words.
    const local = provenance === "local" && !init.blocked ? localInitBlocked(init.error, goal, effectiveDoneWhen) : null;
    if (local) return { ok: false, phase: "init", error: init.error, blocked: local };
    return { ok: false, phase: "init", error: init.error, ...(init.blocked ? { blocked: init.blocked } : {}) };
  }

  // The claimed done-when is the PRIMARY grade. `stwin init --force` also infers
  // npm test/build from package.json, and a suite that is already red keeps a
  // proof mission REPAIRING after the proof file is correct — so the inferred
  // outcomes are dropped here. But a repository test command that is GREEN on
  // the claimed HEAD, measured the way the verifier will grade it, is carried
  // beside the done-when: a mission may not be verified while it has broken
  // the repository's own green tests. Red or unmeasurable at base, it is not
  // carried and `repo_tests` says so (ledger: MissionCreated; plane: that
  // step's detail). No test command: nothing changes. See lib/repo-tests.js.
  if (slimsToDoneWhen) {
    const contractPath = join(repo, "contract.json");
    let base = {};
    try { base = JSON.parse(readFileSync(contractPath, "utf8")); } catch { /* fresh */ }
    const measured = repoTestCandidates.length ? await measureRepoTests(repo, repoTestCandidates) : [];
    const repoTests = repoTestsContract(measured, repoTestsUncarried);
    const slim = {
      version: base.version || 1,
      constraints: base.constraints || ["never modify node_modules/**"],
      // The bar's own guards (repo-tests: no change to the test files) sit
      // beside whatever the repository already protects. Never one half of
      // that bar without the other — see resolveRepoTestsBar in done-when.js.
      invariants: [
        ...(base.invariants || [{ id: "protected-paths", assert: "no_changes_under", paths: ["node_modules/"] }])
          .filter((inv) => !doneWhenGuards.some((g) => g.id === inv?.id)),
        ...doneWhenGuards,
      ],
      outcomes: [{
        id: "done-when",
        run: effectiveDoneWhen,
        provenance: contractProvenance,
        // A typed done-when is recorded as what the founder typed, beside the
        // argv this machine derived from it, and `synthesized: false` says the
        // machine did not invent this predicate from the objective.
        ...(typedDoneWhen ? { typed: typedDoneWhen, synthesized: false } : {}),
        // A bar whose PASS rests on the participant's own code says so.
        ...(doneWhenPassLabel ? { pass_label: doneWhenPassLabel } : {}),
      }, ...repoTests.outcomes],
      independence: base.independence || "required",
      maxRepairs: base.maxRepairs ?? 3,
      // Present only when there was something to say — a repository with no
      // test command and no previous contract gets byte-for-byte the old shape.
      ...(repoTests.record.length ? { repo_tests: repoTests.record } : {}),
    };
    // contract.json is a repository file: never written through a symlink (SEC-09 class).
    writeFileNoFollowWithin(repo, contractPath, JSON.stringify(slim, null, 2) + "\n", { mode: 0o644, dirMode: 0o755 });
    console.log(repoTests.outcomes.length
      ? `  ⛨ contract: ${typedDoneWhen ? "the typed" : "vocabulary"} done-when, and the repo's own green tests beside it`
      : `  ⛨ contract slimmed to ${typedDoneWhen ? "the typed" : "vocabulary"} done-when only`);
    for (const r of repoTests.record) console.log(repoTestsLine(r));
  }

  // SEC-18: A CLAIMED MISSION'S INTENT IS EXTERNAL TEXT. Its goal and brief
  // came from the plane, whatever its done-when says, so the contract that
  // `stwin start` freezes says so and stwin's `deriveTaint` (E3) starts the
  // mission tainted. Before the test-command grant below, so the brief's
  // policy prediction is made against the same contract. A resumed mission
  // keeps what it froze.
  if (!resumingOwnLedger) {
    const stamped = stampIntentProvenance(repo, provenance);
    if (stamped.error) {
      return { ok: false, phase: "init", error: `contract.json: could not record where this mission's goal came from — ${stamped.error}` };
    }
    if (stamped.changed && provenance !== "local") {
      console.log("  ⛨ goal arrived from the plane — the mission starts tainted: escalating effects (e.g. a push) wait for a human");
    }
  }

  // THE EMPLOYEE MAY RUN ITS OWN REPOSITORY'S TESTS. Registered here — after
  // the contract is otherwise final and before `stwin start` freezes contract
  // and policy into `MissionCreated` — as a contract outcome (measured green at
  // base) and through stwin's own `contract-commands` rule, and only when this
  // preparation's `stwin init` wrote the policy (`wrotePolicy`, measured: init
  // keeps an operator's policy). A resumed mission keeps what it froze. See
  // lib/test-command-grant.js.
  const testCommands = resumingOwnLedger ? null : await grantRepoTestCommands(repo, {
    grant: init.wrotePolicy === true,
  });
  for (const line of testCommands?.log || []) console.log(line);

  // Resume local sync baseline when re-binding the same claimed mission, or
  // when morning run continues an open cloudStart mission.
  const isResume = Boolean(
    prior?.mission_id
    && prior.goal === goal
    && !prior.closed
    && (
      (claimedMissionId && prior.mission_id === claimedMissionId)
      || (!claimedMissionId && !prior.claimed)
    ),
  );

  // New runs snapshot event count before start; resume keeps the original baseline.
  let beforeCount = readLocalEvents(repo).length;
  if (isResume && typeof prior.before_count === "number") {
    beforeCount = prior.before_count;
  }

  // Only the recorded binding may authorise reusing this repo's existing runtime
  // mission. `claimedMissionId` for an OS claim; `prior.mission_id` for a local
  // `morning run` continuing its own cloudStart mission. `boundTo` and
  // `bindingId` are read above, before init, where the resume is decided.
  // Taken here, not earlier, so every refusal above keeps its own words; held
  // to the end of the run by `runMission`. A refusal is left to ensureStarted.
  if (holdRepoLock && !holdsRepoLock(repo)) acquireRepoLock(repo);
  const start = ensureStarted(repo, goal, { boundTo, missionId: bindingId });

  /* THE CURSOR CANNOT OUTLIVE THE LEDGER IT POINTS INTO.
   *
   * `beforeCount` was snapshotted above, before `ensureStarted` — which calls
   * `archiveTerminalLedger` and begins a FRESH ledger at zero. So on every
   * second-and-later mission in a repo the cursor still held mission one's
   * event count while mission two's ledger restarted at 0, and the sync below
   * skipped the entire delta. Measured 2026-08-16: mission two closed with
   * `m-2 steps=0` and no `steps` request was ever made for it. Its PASS was
   * real and its own — this is not §21 verdict inheritance — but §21's
   * verifier "checks evidence", and there was none in the cloud to check.
   *
   * Detected by shrinkage rather than by threading an `archived` flag out of
   * `ensureStartedLocked` (which discards it): a cursor larger than the ledger
   * is only possible if the ledger restarted, and then every event now present
   * belongs to THIS mission — so the baseline is zero, not the new length,
   * which would skip `stwin start`'s own opening event. */
  /* …AND NEITHER CAN THE SYNC CURSOR. Measured 2026-08-22 by the plan-loop
   * proof (test/a-plan-step-does-not-advance-without-a-verdict.test.js):
   * the reset above fixed `beforeCount` and left `lastSynced` — which the
   * resume branch below takes from `syncStartIndex(prior)`, i.e. the PREVIOUS
   * mission's `last_synced_index` — untouched.
   *
   * A claimed second mission on a repo IS a resume by this function's test
   * (`watch` writes the new mission_id into the claim state before calling us,
   * so prior.mission_id === claimedMissionId and !prior.closed), while
   * `persistCloudProgress` merges `...prior` and carries mission one's
   * `before_count` / `last_synced_index` forward. Measured: before=27,
   * after=5, lastSynced=27 → `pushCloudDelta` saw `events.length (27) <=
   * lastSyncedIndex (27)` and made NO steps request AT ALL. Mission two closed
   * carrying only the ledger_head citation.
   *
   * That is not cosmetic on the live plane: `verdict-write.ts` reads the
   * independent VerificationVerdict out of STORED steps, so with no steps
   * there is no Verdict, and `observeObjectivePlanAdvance` waits on a Verdict
   * that can never arrive — a multi-step plan stalls forever at step 2.
   *
   * Same detection, applied to both cursors: a ledger that SHRANK across
   * `ensureStarted` restarted, and a cursor into the old chain means nothing
   * in the new one. */
  const afterStartCount = readLocalEvents(repo).length;
  const ledgerRestarted = afterStartCount < beforeCount;
  if (ledgerRestarted) beforeCount = 0;
  // After archive, `.stwin/hooks` is gone and settings.json still names it.
  // Install into the ledger that will actually run — not the one just moved.
  const hooks = ensureHooks(repo, participantId);
  if (!hooks.ok) return { ok: false, phase: "hooks", error: hooks.error };

  /* Knowledge lands after hooks (which creates `.claude/`) and before any
   * mission is started or any run is charged. A pack that was asked for and
   * cannot be applied REFUSES the mission: running anyway would produce work
   * that looks like it followed the founder's method and did not. */
  /* WHO IS DOING THIS WORK, placed where the agent already reads.
   *
   * Written before `start` for the same reason a knowledge pack is: the agent
   * must find it when it opens the repository, not after. Unlike a pack this
   * never refuses the mission — a missing role is a thinner brief, not a reason
   * to refuse work the founder asked for. */
  const employeeContext = materializeEmployee(employee, repo);
  /* THE ROSTER AGENT THE HIRE NAMED (`employee.roster_slug`), resolved against
   * this package's own employees/agents/ and placed beside the employee skill —
   * which it joins, never replaces. No slug: nothing written, nothing printed,
   * exactly the path before this. A slug that cannot be bound is REFUSED BY
   * NAME (stderr + receipt) and the mission runs with the department template,
   * as a missing role does above. See lib/roster-agent.js for why this is a
   * file + brief pointer and not `--agent` (the vendored stwin has no flag). */
  const roster = materializeRosterAgent(employee, repo);
  const rosterLine = rosterAgentLine(roster);
  if (rosterLine) console.error(rosterLine);
  // After the employee, which owns the claim's lines in the same section: the
  // brief names the test command, and says whether this mission's policy lets
  // it run without a decision — evaluated, not assumed. The roster pointer
  // rides in the same machine-owned lines, and only when there is, or was, a
  // binding — so an unbound repo that never had one is written exactly as
  // before.
  //
  // A RESUMED mission (`testCommands` null: nothing granted, the frozen policy
  // keeps what it froze) replaces ONLY the lines the cleared binding wrote,
  // named by morning's own delivery record — so the "Tests: …" line its first
  // launch wrote, for a command the frozen policy still grants, stays in the
  // brief (review of cecaf82: replacing every machine line dropped it). A
  // record that predates keeping its lines (`previous_brief_lines` null)
  // cannot name them, so every machine line is replaced, as before: a pointer
  // at an agent that was removed is worse than a missing test line.
  //
  // A DEPARTMENT BAR'S RULES ride in the same lines (lib/department-brief.js):
  // the employee is told what the grader reads before its first attempt, not
  // by its first FAIL. A resumed mission resolves the same bar and writes the
  // same lines, which replace themselves (`writeRepoObservation` drops a prior
  // machine line equal to one written now).
  const departmentLines = departmentBarBriefLines(typedDoneWhen);
  if (testCommands || roster.applied || roster.cleared || departmentLines.length) {
    const observed = testCommands
      ? writeRepoObservation(repo, [...testCommands.brief, ...roster.brief_lines, ...departmentLines])
      : writeRepoObservation(repo, [...roster.brief_lines, ...departmentLines],
        Array.isArray(roster.previous_brief_lines) ? { replace: roster.previous_brief_lines } : {});
    if (observed.error) console.error(`test command brief: not written — ${observed.error}`);
  }
  const empLine = employeeLine(employeeContext);
  if (empLine) console.error(empLine);
  /* …and when nobody arrived, say THAT. `employeeLine` is null for
   * `no_employee`, which is the correct answer to its own question and was the
   * whole reason `morning run` handed the agent no role and no skills in total
   * silence. See `unboundRunLine` for why this is a second renderer rather than
   * a change to the first, and why the remedy it names depends on provenance. */
  const unbound = unboundRunLine(employeeContext, { demo, provenance });
  if (unbound) console.error(unbound);

  /* WHAT THE COMPANY KNOWS, written beside the identity and before `start`.
   *
   * Same placement argument as the employee skill and the knowledge pack: the
   * agent must find it when it opens the repository, not after it has already
   * gone looking for the same facts itself.
   *
   * It NEVER refuses the mission. A pack is an optimisation — it saves the
   * worker from re-deriving what the Twin already knows — and a mission that
   * will not start because its briefing failed to serialise is strictly worse
   * than one that reads the repository the old way. `materializeContextPack`
   * cannot throw, and the line below names the reason when nothing was
   * written, so an unpushed migration is legible in the run log rather than
   * appearing as silence. */
  const packApplied = materializeContextPack(repo, {
    context_pack: contextPack,
    context_pack_digest: contextPackDigest,
    context_pack_status: contextPackStatus,
  });
  if (packApplied.written) {
    console.error(
      `context pack: ${packApplied.path} · ${packApplied.bytes} bytes`
      + `${packApplied.digest ? ` · ${packApplied.digest.slice(0, 12)}` : " · digest UNKNOWN"}`,
    );
  } else if (contextPackStatus && contextPackStatus !== "compiled") {
    console.error(`context pack: none — ${packApplied.reason}`);
  }

  /* The files stwin's brief reads: rulings and history from the pack, and the
   * asserted learnings that arrive beside it. Ranked by the local memory index
   * when one is configured and answers; otherwise newest first. */
  const ranking = await rankLearnings(assertedLearnings, { query: goal });
  if (ranking.line) console.error(ranking.line);
  const seams = materializeBriefSeams(repo, { contextPack, assertedLearnings, learnings: ranking.rows });
  if (seams.error) console.error(`brief seams: not written — ${seams.error}`);
  else if (seams.written.length || !Array.isArray(assertedLearnings)) {
    console.error(briefSeamsLine(seams.counts, { assertedLearnings, status: assertedLearningsStatus }));
  }

  /* The skills the employee carries ride in on the same claim. Written as
   * their own directories so Claude Code discovers them the way it discovers
   * any other skill. */
  const { applied: skillsApplied, line: skLine } = applyEmployeeSkills(employee, repo);
  if (skLine) console.error(skLine);

  let knowledge = null;
  if (knowledgePack) {
    const resolved = readPack(knowledgePack);
    knowledge = resolved.ok ? materializePack(resolved, repo) : resolved;
    const line = knowledgePackLine(knowledge);
    if (line) console.error(line);
    if (!knowledge.ok) {
      return {
        ok: false,
        phase: "knowledge",
        error: knowledge.error,
        ...(knowledge.fix ? { blocked: { missing: "knowledge_pack", why: knowledge.error, do: knowledge.fix } } : {}),
      };
    }
  }
  if (!start.ok) {
    const met = claimedAlreadySatisfied(start.error, provenance, "start", { ownLedger: resumingOwnLedger });
    if (met) return met;
    return { ok: false, phase: "start", error: start.error, ...(start.blocked ? { blocked: start.blocked } : {}) };
  }

  let missionId = null;
  let startedClaimToken = null;
  // True only on the path that actually holds a machine_queue lease this
  // process may renew: a mission it CLAIMED (claimedMissionId), fresh or
  // resumed. A mission it STARTED itself (cloudStart, kind null, source
  // cli) has no lease at all — the cloud's own report/index.ts claim-by-id
  // branch refuses that renewal by name: "mission is not a machine_queue
  // job — local worker owns non-queue CLI missions". `activeClaimToken`
  // still carries whatever token cloudStart returned, and still authorises
  // pushCloudDelta/cloudSteps/cloudVerify on that path — only the periodic
  // renew-by-claim in syncDelta below is gated on this.
  let leaseHeld = false;
  // Demo normally skips cloud; a claimed OS mission still syncs evidence.
  const wantCloud = cloud && isLinked() && (!demo || Boolean(claimedMissionId));
  if (wantCloud) {
    if (claimedMissionId) {
      missionId = claimedMissionId;
      persistCloudProgress(repo, {
        missionId,
        goal,
        beforeCount,
        lastSynced: beforeCount,
        closed: false,
        extra: {
          started_at: new Date().toISOString(),
          claim_token: claimToken || undefined,
          agent_id: agentId || undefined,
          claimed: true,
          executor: String(executorUri || "").trim() || undefined,
          // Written ONLY when `stwin start` really created the runtime mission.
          // This is the binding `ensureStarted` reads on every later cycle to
          // tell "resume my own mission" from "grade the previous mission's
          // ledger as this one's work". Carrying it forward on a resume is what
          // keeps a crash-after-COMPLETED recoverable.
          ...(start.started ? { local_mission_for: missionId } : {}),
        },
      });
      leaseHeld = true;
      console.log(`  ☁ Mission Control ← claimed ${missionId}`);
    } else if (isResume) {
      missionId = prior.mission_id;
      // A resume of a mission this process (or an earlier crash of it)
      // originally CLAIMED still holds that lease; a resume of one it
      // originally STARTED never had one — `isResume`'s own gate above
      // already tells the two apart via `prior.claimed`.
      leaseHeld = Boolean(prior.claimed);
      console.log(`  ☁ Mission Control ← resume ${missionId}`);
    } else {
      const remote = await cloudStart({
        goal,
        repo: resolveRepoIdentity(repo),
        // What this machine actually contracted on — but only when the cloud
        // can accept it back. `sessiontwin/supabase/functions/_shared/
        // done-when.ts`'s `resolveDoneWhen` (~line 108) 400s on anything
        // outside its closed vocabulary, and its own refusal text says the
        // honest move: "omit done_when and let the machine run its own local
        // (operator-authorised) predicate". A bespoke `--done-when` (local
        // provenance, never run through `resolveClaimedDoneWhen` above — that
        // gate is for network arrival only) would otherwise be relayed
        // straight into that 400, `cloudStart` would fail, `missionId` would
        // stay null, and this run would produce no mission row and no verdict
        // row — while still running the predicate locally and correctly. The
        // bespoke command is never withheld from the CONTRACT (`ensureInit`
        // above already used the unfiltered `effectiveDoneWhen`); it is only
        // withheld from THIS report, so the contract's own outcome is
        // unaffected and the cloud mirror simply omits what it cannot accept.
        doneWhen: isVocabularyDoneWhen(effectiveDoneWhen) ? effectiveDoneWhen : null,
        // The tool that will actually run it. This was the literal
        // "cli://claude-code" for every local `morning run`, so a Cursor machine
        // told Mission Control it was Claude — and, worse, the same literal was
        // persisted as the executor `flushPendingCloud` later closes with.
        executor: demo ? "cli://script" : String(executorUri || "").trim(),
        // The operator's own `--employee`. `null`/absent runs unbound, exactly
        // as before this parameter existed.
        agentId,
      });
      // A NAMED employee the cloud REFUSED must stop the run, not fall through
      // to the unbound path three lines below. `agentId` gates this on purpose:
      // the `blocked` shape is only ever sent by the `start` action for this
      // one reason (sessiontwin `3283acd`, report/index.ts), but requiring the
      // operator to have asked for an employee before treating a refusal as
      // fatal means every OTHER reason `cloudStart` can fail (no link, a
      // network error, `remote.skipped`) keeps its long-standing "continue
      // locally" behaviour unchanged. Silently downgrading a named-employee
      // run to an unbound one would be exactly the "reported success that was
      // not the thing asked for" defect class — so this is a named refusal in
      // the run's own output, before any participant is launched.
      if (!remote.ok && agentId && remote.data?.blocked) {
        return {
          ok: false,
          phase: "employee",
          error: remote.error || "cloud refused the named employee",
          blocked: remote.data.blocked,
        };
      }
      if (remote.ok && remote.mission_id) {
        missionId = remote.mission_id;
        if (remote.claim_token) startedClaimToken = remote.claim_token;
        persistCloudProgress(repo, {
          missionId,
          goal,
          beforeCount,
          lastSynced: beforeCount,
          closed: false,
          extra: {
            started_at: new Date().toISOString(),
            executor: demo ? "cli://script" : String(executorUri || "").trim(),
            /* THIS RECORD NOW BELONGS TO A MISSION THIS MACHINE STARTED.
             * `persistCloudProgress` spreads the previous record, and a
             * claimed mission that closed left `claimed: true` and its
             * `claim_token` there. Inherited, `claimed` failed the resume gate
             * above (`!prior.claimed`), so an interrupted local run opened a
             * second cloud mission on its next start and left this one open
             * for ever. Every marker of the previous mission goes, the way
             * `persistClaimLocally` (watch.js) clears them for a new claim. A
             * pending verify is kept: it names its own mission, and
             * `flushPendingCloud` still owes that mission its Verdict. */
            claimed: false,
            claim_token: remote.claim_token || undefined,
            local_mission_for: start.started ? missionId : undefined,
            released_at: undefined,
            release_pending: undefined,
            release_reason: undefined,
            release_error: undefined,
            pending_error: undefined,
            pending_phase: undefined,
            pending_close: undefined,
            status: undefined,
            closed_at: undefined,
            // Read back rather than echoed — `remote.agent_id` is what the
            // cloud actually bound (validated against THIS workspace's
            // `agents`), never the raw `agentId` this process asked for.
            agent_id: remote.agent_id || undefined,
          },
        });
        console.log(`  ☁ Mission Control ← ${missionId}`);
      } else if (!remote.skipped) {
        console.error(`  ☁ cloud start failed: ${remote.error || "unknown"} (continuing locally)`);
      }
    }
    /* WHO IS RUNNING IT. A mission this process started (or resumed) holds no
     * lease, so its record reads `claimed: false` for the whole run — the same
     * shape as one whose runner died before its close. `flushPendingCloud`
     * (another terminal's `morning report`, a `morning watch` cycle) closed it
     * mid-run with a partial ledger's `inconclusive` (audit morning-run-3).
     * The runner's identity tells the two apart: alive is in flight, dead is a
     * close still owed. */
    if (missionId && !leaseHeld) {
      saveCloudState(repo, { ...(loadCloudState(repo) || {}), runner: { pid: process.pid, ...selfIdentity() } });
    }
  }

  const c = supervisionCeilings();
  const runArgs = [
    "run",
    "--max-wait-ms", String(c.maxWaitMs),
    "--stall-ms", String(c.stallMs),
    // Stated rather than defaulted. This is the ceiling on ONE launch, and it is
    // the number that decides whether "close the laptop" survives a real
    // overnight mission — a value nobody can see is a value nobody can tune.
    "--launch-timeout-ms", String(c.launchTimeoutMs),
  ];
  // Validated at the top of this function, before the first write. Kept as a
  // resolution rather than a second check so there is exactly one place that can
  // answer "which tool", and it is the one the refusal already guarded.
  const executor = demo ? "cli://script" : String(executorUri).trim();
  runArgs.push(...failoverArgs({
    demo,
    participantId,
    script: demo ? participantScript() : null,
  }));

  // `ledgerRestarted` (above): a resume whose ledger restarted is a resume of
  // the CLAIM, not of the chain — the stored cursor points into a ledger that
  // is now archived under `.git/morning/archives`, so start from this mission's
  // own baseline.
  let lastSynced = isResume && !ledgerRestarted ? syncStartIndex(prior) : beforeCount;
  let syncTimer = null;
  const activeClaimToken = claimToken || startedClaimToken || (isResume ? prior?.claim_token : null) || null;

  // §14 crash point 8/9: the lease can expire (long partition) or be reassigned
  // while this worker is alive and working. The renewal heartbeat is the only
  // place we can learn that. Previously the result was discarded and we kept
  // burning the customer's tool on work another machine already owns, then tried
  // to close a mission we no longer held. Now a definitive loss aborts the run.
  let leaseLost = null;
  // A renew the cloud ANSWERED with ok. Before launch this is the only proof
  // that the lease a participant is about to be spent on is still ours: a
  // thrown renew (ECONNRESET, "fetch failed") or a timeout proves nothing
  // either way, so it may be retried but may never stand in for a yes.
  let leaseConfirmed = false;
  let leaseLostWhen = "mid-run";
  const runAbort = new AbortController();
  const forwardAbort = () => runAbort.abort();
  if (signal) {
    if (signal.aborted) runAbort.abort();
    else signal.addEventListener("abort", forwardAbort, { once: true });
  }

  const checkpointCursor = (cursor) => {
    lastSynced = cursor;
    persistCloudProgress(repo, {
      missionId,
      goal,
      beforeCount,
      lastSynced: cursor,
      closed: false,
      extra: {
        ...(activeClaimToken ? { claim_token: activeClaimToken } : {}),
        ...(executor ? { executor } : {}),
      },
    });
  };

  /* ONE SYNC AT A TIME. Every call reads the shared `lastSynced` cursor and
   * pushes from it, and the plane's `steps` action is not idempotent (seq =
   * max+1). An interval tick still in flight when the run ends — or a tick
   * slower than the interval — would push the same events twice, so each call
   * waits for the one before it; the post-run sync therefore also waits for a
   * tick `clearInterval` could not stop.
   *
   * COALESCED, NOT QUEUED. This was an unbounded promise chain: every tick
   * that fired while a renew still waited on a slow plane queued one more
   * `syncDeltaOnce`, so a plane slower than the interval built one queued
   * renew per tick, released them back to back when it recovered, and the
   * post-run sync (the one carrying the finished run's evidence) waited
   * behind the whole backlog. Now there is at most one sync in flight and at
   * most one follow-up requested behind it: any number of calls during a
   * running sync share that single follow-up, which starts only after the
   * in-flight one settles. The interval does not even request a follow-up
   * (`syncTick`): the next tick is the retry. Pinned by
   * test/a-slow-plane-does-not-queue-a-sync-per-tick.test.js. */
  let syncInFlight = null;
  let syncRerun = null;
  function startSync() {
    const p = syncDeltaOnce();
    syncInFlight = p;
    const settled = () => { if (syncInFlight === p) syncInFlight = null; };
    p.then(settled, settled);
    return p;
  }
  function syncDelta() {
    // A requested follow-up already covers this call — including in the
    // instant between the in-flight sync settling and the follow-up starting.
    if (syncRerun) return syncRerun;
    if (!syncInFlight) return startSync();
    const after = () => { syncRerun = null; return startSync(); };
    syncRerun = syncInFlight.then(after, after);
    return syncRerun;
  }
  function syncTick() {
    if (syncInFlight || syncRerun) return null;
    return syncDelta();
  }
  async function syncDeltaOnce() {
    // Quiet runs still renew the lease so TTL cannot steal mid-flight.
    // Pass machineId + tools so Environment last_seen stays fresh while working
    // (UI "worker online" window is 2 minutes).
    if (leaseHeld && activeClaimToken && missionId) {
      try {
        const renew = await cloudClaim({
          missionId,
          repo: resolveRepoIdentity(repo),
          claimToken: activeClaimToken,
          ...(machineId ? { machineId } : {}),
          ...(tools ? { tools } : {}),
        });
        if (isDefinitiveClaimLoss(renew)) {
          leaseLost = renew.error || "claim lease lost";
          runAbort.abort();
          return { ok: false, error: leaseLost, lost: true, synced: lastSynced };
        }
        if (renew?.ok) leaseConfirmed = true;
      } catch {
        /* transient — next interval retries, we still hold the lease */
      }
    }
    const r = await pushCloudDelta(repo, missionId, lastSynced, activeClaimToken, {
      onChunk: checkpointCursor,
    });
    if (r.ok) {
      lastSynced = r.synced;
      persistCloudProgress(repo, {
        missionId,
        goal,
        beforeCount,
        lastSynced,
        closed: false,
        extra: {
          ...(activeClaimToken ? { claim_token: activeClaimToken } : {}),
          ...(executor ? { executor } : {}),
        },
      });
    } else if (r.lost && (!leaseHeld || stepRefusalNamesTheLease(r))) {
      // Cloud refused our evidence outright. Without a lease (a mission this
      // process started) a refused step push is how a mission closed or
      // cancelled in Mission Control stops this run, so any definitive
      // refusal stops it. WITH a lease, the renew above is the authority on
      // it: a step refusal stops the run only when it names the lease, and
      // any other refusal is a failed push the next tick retries — and whose
      // renew decides — rather than a lost lease (audit morning-run-3).
      leaseLost = r.error || "step sync rejected — lease lost";
      runAbort.abort();
    }
    return r;
  }

  if (missionId) {
    // The FIRST renew gates the launch. Swallowing its transport failure as
    // "transient" launched a real participant on a lease nobody had confirmed
    // (the fake cloud's socket-reap race, 2026-09-28: 22 of 32 claimed runs
    // that should have ended lease-lost launched and ended FAILED). Retry a
    // bounded number of times; if the cloud never says yes, do not launch.
    const LEASE_CONFIRM_ATTEMPTS = 3;
    const LEASE_CONFIRM_BACKOFF_MS = 500;
    for (let attempt = 1; ; attempt += 1) {
      try {
        await syncDelta();
      } catch {
        /* judged below: only a confirmed renew releases the launch */
      }
      if (!leaseHeld || !activeClaimToken || leaseConfirmed || leaseLost || runAbort.signal.aborted) break;
      if (attempt >= LEASE_CONFIRM_ATTEMPTS) {
        leaseLost = `lease unconfirmed — none of ${attempt} renew attempts was answered ok by the cloud`;
        leaseLostWhen = "before launch";
        runAbort.abort();
        break;
      }
      await new Promise((r) => setTimeout(r, LEASE_CONFIRM_BACKOFF_MS * attempt));
    }
    // Any loss learned inside this loop was learned before a participant
    // launched — a definitive 409/403/404 on the very first renew included.
    // `leaseLostWhen` starts at "mid-run" only because the interval below is
    // where a loss is most often learned; left there, a first-renew 409 was
    // reported as "lost mid-run" for a run that never started.
    if (leaseLost) leaseLostWhen = "before launch";
    syncTimer = setInterval(async () => {
      try {
        await syncTick();
      } catch {
        /* next interval retries */
      }
    }, 12_000);
  }

  const runEnv = demoIsolationEnv({ demo, script: demo ? participantScript() : null });
  // What git configuration this launch withholds from the agent — names only —
  // read now, from the environment the launch below filters, for the receipt.
  const agentGitConfigWithheld = withheldGitConfig(process.env, runEnv, { repo });
  const run = missionId
    ? await stwinAsync(runArgs, { repo, inherit: true, signal: runAbort.signal, env: runEnv })
    : stwin(runArgs, { repo, inherit: true, env: runEnv });

  if (syncTimer) clearInterval(syncTimer);
  signal?.removeEventListener?.("abort", forwardAbort);

  // Lease loss outranks the abort it caused: the operator did not stop this run,
  // the cloud did. Do NOT push steps or close — we hold nothing to close with,
  // and a pending_error here would wedge the next flushPendingCloud.
  if (leaseLost && !signal?.aborted) {
    console.error(`  ☁ claim lease lost ${leaseLostWhen} — stopped: ${leaseLost}`);
    return {
      ok: false,
      phase: "lease-lost",
      error: `claim lease lost ${leaseLostWhen}: ${leaseLost}`,
      exit: run.status ?? 130,
      mission_id: missionId,
      lease_lost: true,
      // Read by watch.js, which records the release reason: without it the
      // caller could only guess, and it guessed "mid-run" for every loss.
      lease_lost_when: leaseLostWhen,
    };
  }

  if (run.aborted || signal?.aborted) {
    return {
      ok: false,
      phase: "abort",
      error: "run aborted (SIGINT/SIGTERM)",
      exit: run.status ?? 130,
      mission_id: missionId,
      aborted: true,
    };
  }
  if (missionId) {
    try {
      await syncDelta();
    } catch {
      /* final sync attempted in syncToCloud */
    }
  }

  // Same rule as the mid-run branch above, for a loss the post-run sync
  // learned: a definitive refusal (403/404/409) means the lease is someone
  // else's. Do NOT push steps or close with a token that holds nothing.
  if (leaseLost) {
    console.error(`  ☁ claim lease lost after the run — stopped: ${leaseLost}`);
    return {
      ok: false,
      phase: "lease-lost",
      error: `claim lease lost after the run: ${leaseLost}`,
      exit: run.status,
      mission_id: missionId,
      lease_lost: true,
      lease_lost_when: "after the run",
    };
  }

  const report = stwin(["report"], { repo });

  // A graded mission leaves a receipt beside its ledger; a draft PR only when
  // the user asked (lib/receipt.js, lib/draft-pr.js). Never changes the outcome.
  const after = afterVerdict(repo, { cloudMissionId: missionId, draftPr, agentGitConfigWithheld, agent: roster.receipt });
  // Only when the user asked (`after.draft_pr` is null otherwise) and only for a
  // mission the cloud knows: kept beside the cloud progress, keyed by id.
  recordDraftPrOutcome(repo, missionId, after.draft_pr);

  if (missionId) {
    try {
      const sync = await syncToCloud(repo, missionId, lastSynced, executor, activeClaimToken, {
        onChunk: checkpointCursor,
        employeeSkills: employee?.skills,
        skillsApplied,
        // This mission's own start, fixed at creation (fresh run) or restored
        // from `prior.before_count` (resume) — see `missionOriginIndex`'s
        // header. Never `lastSynced`: that cursor has already advanced past
        // most or all of this mission's events by the time we get here.
        evidenceFromIndex: beforeCount,
      });
      if (sync.ok) {
        persistCloudProgress(repo, {
          missionId,
          goal,
          beforeCount,
          lastSynced: readLocalEvents(repo).length,
          closed: true,
          extra: {
            status: sync.status,
            closed_at: new Date().toISOString(),
            pending_error: undefined,
            pending_phase: undefined,
            // A closed mission holds no claim. Left on disk, `claimed: true`
            // made the next local `morning run` fail the resume gate, and the
            // token outlived the lease it named (`retryRecordedClose` clears
            // it for the same reason).
            claimed: false,
            claim_token: undefined,
          },
        });
        console.log(`  ☁ Mission Control ← ${sync.status}${sync.already_closed ? " (already closed)" : ""}`);
        if (sync.draft_pr_outcome?.recorded === true) {
          console.log(`  ☁ draft PR outcome ← recorded on the mission (${sync.draft_pr_outcome.outcome?.opened ? "opened" : sync.draft_pr_outcome.outcome?.reason})`);
        } else if (sync.draft_pr_outcome?.recorded === false) {
          console.error(`  ☁ draft PR outcome not recorded on the mission: ${sync.draft_pr_outcome.reason}`);
        }
        // `skills_read` was computed and threaded through `syncToCloud`'s
        // return value but never surfaced anywhere a human running this
        // command would see it — the same gap the repair round named for
        // `skills_carriage`. Logged only on the two states worth a line:
        // something was actually sent, or the attempt to send it failed for
        // a reason other than "nothing to report" (no transcript found).
        //
        // The scope is named on this line too, not only inside the posted
        // `payload.scope` — review finding 2026-09-24: the console line
        // named only the count and slugs, so a fallback read (the newest
        // Claude Code session under this repo path, which can be a
        // different or concurrent session — see `SKILL_READ_SCOPE_SESSION_
        // FALLBACK`'s own header) read identically here to a mission-scoped
        // one. `skillReadStep`'s own title carries the same label for every
        // other reader of the row.
        if (sync.skills_read?.sent > 0) {
          const scopeNote = sync.skills_read.scope === SKILL_READ_SCOPE_SESSION_FALLBACK ? " [session-fallback: possibly a different/concurrent session]" : "";
          console.log(`  ☁ skill reads ← ${sync.skills_read.sent} (${sync.skills_read.slugs.join(", ")})${scopeNote}`);
        } else if (sync.skills_read?.reason && sync.skills_read.reason !== "no skill invocations found in the mission's own transcript") {
          console.error(`  ☁ skill-read evidence not sent: ${sync.skills_read.reason}`);
        }
      } else if (sync.lost && (!leaseHeld || sync.phase !== "steps" || stepRefusalNamesTheLease(sync))) {
        // The lease was reassigned between the post-run renew and the close
        // (audit F71). Same rule as the branches above: a pending_error for a
        // lease another machine holds would wedge flushPendingCloud, and the
        // caller must learn the loss to drop the claim. Same reading as
        // syncDeltaOnce, too: with a lease held, a STEP refusal that does not
        // name the lease is a failed push (pending_error, retried), not a loss.
        console.error(`  ☁ claim lease lost after the run — stopped at ${sync.phase}: ${sync.error}`);
        return {
          ok: false,
          phase: "lease-lost",
          error: `claim lease lost after the run: ${sync.error}`,
          exit: run.status,
          mission_id: missionId,
          lease_lost: true,
          lease_lost_when: "after the run",
        };
      } else {
        persistCloudProgress(repo, {
          missionId,
          goal,
          beforeCount,
          lastSynced,
          closed: false,
          extra: {
            pending_error: sync.error,
            pending_phase: sync.phase,
            updated_at: new Date().toISOString(),
          },
        });
        console.error(`  ☁ cloud ${sync.phase} failed: ${sync.error}`);
        console.error(`  ☁ retry: morning will resume mission ${missionId} on the next run`);
      }
    } catch (e) {
      persistCloudProgress(repo, {
        missionId,
        goal,
        beforeCount,
        lastSynced,
        closed: false,
        extra: {
          pending_error: e.message,
          updated_at: new Date().toISOString(),
        },
      });
      console.error(`  ☁ cloud sync error: ${e.message}`);
    }
  }

  return {
    ok: run.ok,
    phase: run.ok ? "COMPLETE" : "FAILED",
    report: report.stdout,
    exit: run.status,
    mission_id: missionId,
    receipt: after.receipt,
    draft_pr: after.draft_pr,
  };
}

/**
 * A SCAN OR A FLEET IS NOT A SINGLE LEDGER MISSION (audit F72, debt S1). A scan
 * has no participant and none of this repo's ledger is its evidence; a claimed
 * fleet is graded by its stream tally (`fleetCloseOutcome`), not by the
 * single-mission `stwin report` snapshot. So `syncToCloud` (push the ledger,
 * close with whatever `stwin report` grades) would post another mission's
 * evidence and verdict under either one. Their retry is the one close the
 * first attempt failed to land, recorded as `pending_close` and re-sent with
 * its own token. A refusal the plane will repeat forever (403/404/409), or a
 * pending close with no token on record, is marked abandoned so the next watch
 * cycle does not send it again.
 */
/**
 * Push the steps a fleet recorded as not landed (`pending_steps`), 20 at a
 * time, with the recorded claim token — the chunk size `runClaimedFleet` uses.
 * Each landed chunk is checkpointed onto the LATEST state, so a crash or a
 * failure mid-way resumes at the first unlanded step. A record with no
 * `pending_steps` has nothing to push.
 */
async function pushRecordedSteps(repo, prior) {
  let rest = Array.isArray(prior.pending_steps) ? prior.pending_steps : [];
  while (rest.length) {
    const chunk = rest.slice(0, 20);
    const pushed = await Promise.resolve()
      .then(() => cloudSteps(prior.mission_id, chunk, { claimToken: prior.claim_token }))
      .catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (!pushed?.ok) return { ...(pushed || {}), ok: false };
    rest = rest.slice(chunk.length);
    saveCloudState(repo, { ...(loadCloudState(repo) || prior), pending_steps: rest.length ? rest : undefined });
  }
  return { ok: true };
}

async function retryRecordedClose(repo, prior) {
  const kind = prior.scan ? "scan" : prior.fleet ? "fleet" : "recorded";
  const { mission_id: _recordedFor, ...body } = prior.pending_close;
  let closed;
  if (!prior.claim_token || !body.status) {
    closed = { ok: false, error: `${kind} close cannot be retried — no claim token or close status on record`, status: 403 };
  } else {
    /* A fleet whose STEP push failed recorded the steps that did not land
     * (debt S1 remainder). They go first, with the same token, because a close
     * seals the timeline: evidence pushed after it is refused. Each landed
     * chunk is checkpointed, so a retry never re-sends what the plane already
     * stored. A push that fails stops here — no close follows evidence the
     * plane did not take. */
    const pushed = await pushRecordedSteps(repo, prior);
    if (!pushed.ok) {
      const lost = isDefinitiveClaimLoss(pushed);
      const error = pushed.error || `${kind} step sync failed`;
      saveCloudState(repo, {
        ...(loadCloudState(repo) || prior),
        closed: false,
        pending_error: error,
        pending_phase: "steps",
        updated_at: new Date().toISOString(),
        ...(lost ? { abandoned: true, claim_token: undefined } : {}),
      });
      return { ok: false, error, phase: "steps", mission_id: prior.mission_id, lost };
    }
    closed = await cloudClose(prior.mission_id, {
      ...body,
      claimToken: prior.claim_token,
    }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
  }
  const now = loadCloudState(repo) || prior;
  if (closed?.ok) {
    saveCloudState(repo, {
      ...now,
      closed: true,
      status: closed.status || body.status,
      closed_at: new Date().toISOString(),
      claim_token: undefined,
      pending_close: undefined,
      pending_steps: undefined,
      pending_error: undefined,
      pending_phase: undefined,
    });
    return { ok: true, status: closed.status || body.status, mission_id: prior.mission_id, already_closed: closed.already_closed };
  }
  const lost = isDefinitiveClaimLoss(closed);
  const error = closed?.error || `${kind} close failed`;
  saveCloudState(repo, {
    ...now,
    closed: false,
    pending_error: error,
    pending_phase: "close",
    updated_at: new Date().toISOString(),
    ...(lost ? { abandoned: true, claim_token: undefined } : {}),
  });
  return { ok: false, error, phase: "close", mission_id: prior.mission_id, lost };
}

/**
 * Retry Mission Control sync if a prior run left an open cloud mission.
 * Safe when there is nothing pending (idempotent close server-side).
 *
 * Claimed machine_queue missions close only after runMission sets
 * pending_error (failed sync retry). Never close from a stale ledger alone.
 */
export async function flushPendingCloud(repo) {
  if (!isLinked()) return { ok: true, skipped: true, reason: "not linked" };
  let prior = loadCloudState(repo);
  /* A VERDICT STILL OWED. A close that landed is recorded `closed: true`, and
   * the guard below skips a closed mission as "nothing pending" — which is
   * how a `/verify` the plane failed to answer was never asked again. The
   * retry is verify-only and keyed on the mission the record names, so it
   * runs whichever mission this repo's state now describes; a final answer
   * (`verifyAnswerIsFinal`) marks it abandoned and ends the asking. */
  const owed = prior?.pending_verify;
  if (owed?.mission_id && !owed.abandoned) {
    const retried = await retryPendingVerify(repo, owed);
    if (prior.closed) return retried;
    prior = loadCloudState(repo) || prior;
  }
  if (!prior?.mission_id || prior.closed) {
    return { ok: true, skipped: true, reason: "nothing pending" };
  }
  // The cloud has already told us this token is dead (lease reassigned, mission
  // terminal). Re-posting steps or a close can only 403 forever — and the local
  // claim was cleared, so we would be writing without a token at all.
  if (prior.abandoned) {
    return { ok: true, skipped: true, reason: "claim abandoned — cloud no longer accepts this machine" };
  }
  /**
   * A lease we handed back is not ours to close.
   *
   * `releaseClaim` (watch.js) clears `claimed` and the token but leaves
   * `mission_id` with `closed:false` — which reads to the block below as "a
   * local mission awaiting its close". So every pre-flight refusal that
   * releases (doctor / license / demo / done-when / init / **start**) fell
   * through to `syncToCloud`, which grades the mission from
   * `stwin report` — i.e. from whatever mission this repo's ledger actually
   * holds. Measured 2026-08-10: a released `m-two` was closed with mission
   * one's verdict; the ONLY thing that stopped it landing was the 403 the
   * just-cleared token earned. That is luck, not a guard — and the same
   * interleaving with the release still in flight has no 403 to save it.
   *
   * `pending_error` is the exception on purpose: that marks a close we already
   * attempted for a mission we DID run, and CP5's recovery depends on retrying it.
   */
  if (prior.released_at && !prior.claimed && !prior.pending_error) {
    return { ok: true, skipped: true, reason: "claim released — this machine has nothing of its own to close" };
  }
  // Keyed on the mission id the close was recorded for: the state file is per
  // repo, and a later claim spreads it forward — another mission must never be
  // closed with a scan's or a fleet's body.
  if ((prior.scan || prior.fleet) && prior.pending_close?.mission_id === prior.mission_id) {
    return retryRecordedClose(repo, prior);
  }
  const events = readLocalEvents(repo);
  const start = syncStartIndex(prior);
  // Claimed OS missions close only via runMission sync, or a retry after that
  // sync left pending_error. Never infer completion from a stale local ledger.
  if (prior.claimed && !prior.pending_error) {
    return { ok: true, skipped: true, reason: "claimed incomplete — waiting for local run" };
  }
  // A mission another live process started and is still running: its own
  // runMission closes it. Closing it here would grade a partial ledger
  // `inconclusive` and turn the run's next step push into a refused one. A
  // runner that died, or this process itself, does not count — `holderAlive`
  // is false for both — so a crashed run's close is still owed and still sent.
  if (!prior.claimed && !prior.pending_error && prior.runner && holderAlive(prior.runner)) {
    return { ok: true, skipped: true, reason: `run in flight — pid ${prior.runner.pid} is still running this mission` };
  }
  // The same question for a record that names no runner — one written before
  // the runner field existed, or one whose runner write failed. `runMission`
  // holds the repo lock for its whole run, and a `morning watch` for its whole
  // loop, so a LIVE process other than this one holding it is running this
  // repository, and that process's own run (or cycle) sends this close.
  // Dead or absent holders are not holders, so a crashed run's close is still
  // owed and still sent.
  if (!prior.claimed && !prior.pending_error) {
    const holder = foreignRepoLockHolder(repo);
    if (holder) {
      return {
        ok: true,
        skipped: true,
        reason: `run in flight — pid ${holder.pid} holds this repository; its own run sends this close`,
      };
    }
  }
  const exec = String(prior.executor || "").trim();
  if (!exec) {
    return {
      ok: false,
      error: "pending close missing executor — refuse silent Claude fallback",
      phase: "flush",
      mission_id: prior.mission_id,
    };
  }
  const sync = await syncToCloud(repo, prior.mission_id, start, exec, prior.claim_token || null, {
    // Checkpoint every ACKed chunk: a crash mid-flush must not re-post evidence
    // the cloud already stored.
    onChunk: (cursor) => {
      const now = loadCloudState(repo) || prior;
      saveCloudState(repo, { ...now, last_synced_index: cursor });
    },
    // Same split as the primary close in `runMission`: `start` is where
    // *pushing* resumes, `evidenceFromIndex` is where the mission itself
    // began — `prior.before_count`, untouched by every push checkpoint.
    evidenceFromIndex: missionOriginIndex(prior),
  });
  if (sync.ok) {
    saveCloudState(repo, {
      ...(loadCloudState(repo) || prior),
      closed: true,
      last_synced_index: events.length,
      status: sync.status,
      closed_at: new Date().toISOString(),
      pending_error: undefined,
      pending_phase: undefined,
      // Same rule as runMission's own close: a closed mission holds no claim.
      claimed: false,
      claim_token: undefined,
    });
    return { ok: true, status: sync.status, mission_id: prior.mission_id, already_closed: sync.already_closed };
  }
  // Merge onto the LATEST state, not the pre-flush snapshot — otherwise a failed
  // close would roll last_synced_index back over chunks the cloud already ACKed
  // and the retry would duplicate every one of them.
  saveCloudState(repo, {
    ...(loadCloudState(repo) || prior),
    closed: false,
    pending_error: sync.error,
    pending_phase: sync.phase,
    updated_at: new Date().toISOString(),
  });
  return {
    ok: false,
    error: sync.error,
    phase: sync.phase,
    mission_id: prior.mission_id,
    lost: Boolean(sync.lost),
  };
}

export async function morningReport(repo) {
  const flush = await flushPendingCloud(repo);
  const r = stwin(["report"], { repo, inherit: true });
  return { ok: r.ok, exit: r.status, cloud: flush };
}

/** Export for tests / manual recovery. */
export {
  syncToCloud,
  loadCloudState,
  saveCloudState,
  pushCloudDelta,
  syncStartIndex,
  writeFileAtomic,
  reportSkillReads,
  postTranscriptProseSteps,
};
