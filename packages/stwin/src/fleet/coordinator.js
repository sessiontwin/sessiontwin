// Fleet coordinator — parallel stream supervision with write leases.

import { spawn } from "node:child_process";
import { writeFileSync, readFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join, dirname, delimiter, isAbsolute } from "node:path";
import { graderDigestsAt } from "../exam.js";
import { fileURLToPath } from "node:url";
import { Log } from "../log.js";
import { decideSync, VERDICTS } from "../verifiers/index.js";
import {
  loadStreamsFile, validateStreams, streamContract, parentContract,
} from "./parse-streams.js";
import {
  acquireWriteLease, releaseWriteLease, acquireMergeLane, releaseMergeLane, resetActiveLeases,
} from "./leases.js";
import { declareBudget } from "../budget.js";
import { findTransition } from "../lifecycle.js";
import { ensureStreamWorktree, promoteStreamArtifact, promoteStreamPathPrefix, git } from "./worktree.js";

function isDiskFull(err) {
  return err?.code === "ENOSPC" || /ENOSPC|no space left/i.test(err?.message || "");
}
import { streamStatusFromRun } from "./report.js";
// One durable whole-file write for the entire runtime — see src/atomic.js
// for what a bare temp-then-rename does not survive.
import { writeFileAtomicSync, writeJsonArtifactSync, readJsonArtifactSync } from "../atomic.js";



const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");
const WORKER = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "helpers", "worker.js");

export const FLEET_DIR_NAME = "fleet";

export function fleetDir(repo) {
  return join(repo, ".stwin", FLEET_DIR_NAME);
}

export function manifestPath(repo) {
  return join(fleetDir(repo), "manifest.json");
}

/**
 * The fleet manifest is the first artifact to carry its own version.
 *
 * It is the right one to convert first: it is the file a fleet reads to know
 * what it is resuming, so an old reader misreading a new one resumes the wrong
 * work — and misreading, not failing, is what a bare `JSON.parse` does.
 *
 * A manifest written before this change has no `schema_version` and is read as
 * version 1, which it is. Nothing on any disk anywhere breaks.
 */
export const MANIFEST_SCHEMA = "stwin.fleet.manifest";
export const MANIFEST_VERSION = 1;

export function loadManifest(repo) {
  const p = manifestPath(repo);
  const r = readJsonArtifactSync(p, { schema: MANIFEST_SCHEMA, version: MANIFEST_VERSION });
  if (!r.ok) {
    if (r.reason === "absent") throw new FleetError("no fleet manifest — run `stwin fleet init` first");
    // Every other reason is said in full. "no fleet manifest" for a manifest
    // that exists and is from the future would send the operator to `fleet init`,
    // which would overwrite the thing the user needed to keep.
    throw new FleetError(r.error);
  }
  return r.body;
}

export function saveManifest(repo, manifest) {
  mkdirSync(fleetDir(repo), { recursive: true });
  writeJsonArtifactSync(manifestPath(repo), manifest, {
    schema: MANIFEST_SCHEMA,
    version: MANIFEST_VERSION,
  });
}

export class FleetError extends Error {
  constructor(msg) { super(msg); this.name = "FleetError"; }
}

/**
 * Initialize fleet from streams file.
 */
export function fleetInit(repo, { streamsFile, goal, doneWhen }) {
  const doc = loadStreamsFile(streamsFile);
  const validated = validateStreams(doc);

  if (goal) validated.parent.goal = goal;
  if (doneWhen) validated.parent.done_when = doneWhen;
  if (!validated.parent.goal) throw new FleetError("parent goal required — pass goal arg or parent.goal in streams file");
  if (!validated.parent.done_when) throw new FleetError("parent done_when required — pass --done-when or parent.done_when in streams file");

  const fleet_id = "fi_" + Date.now().toString(36).toUpperCase();
  const manifest = {
    fleet_id,
    created_at: new Date().toISOString(),
    parent: validated.parent,
    streams: validated.streams,
    policy: validated.policy,
    stream_results: {},
  };

  saveManifest(repo, manifest);
  return manifest;
}

/**
 * Record fleet start on parent ledger.
 */
/**
 * A FINISHED FLEET SAYS IT IS FINISHED.
 *
 * `state.js` derives `phase` from `MissionPhaseChanged` and from nothing else —
 * `MissionCompleted` only stamps `completedAt`. A fleet used to end at
 * `FleetRollup` and never record a terminal phase at all, so its parent ledger
 * read as a mission still in flight forever.
 *
 * That is not cosmetic. `archiveTerminalLedger` (morning) clears a COMPLETED or
 * ABANDONED ledger before the next claim; a fleet that never reached either was
 * never cleared, so the NEXT fleet died on "a mission already exists — fleet
 * requires a clean .stwin", and watch re-claimed and re-refused it every cycle.
 * Measured on this machine 2026-08-17: a fleet whose ledger ended
 * `FleetRollup {streams_pass: 0, parent_verdict: "SKIPPED"}` blocked every fleet
 * after it. One fleet, run once, and the lane is closed permanently.
 *
 * Both branches record it, including the successful one — a COMPLETED fleet
 * that never says so blocks the next one exactly as a failed one does.
 */
const TERMINAL_FLEET_PHASES = new Set(["COMPLETED", "ABANDONED"]);

/** The last `MissionPhaseChanged` — the rule `fold()` in src/state.js uses for a ledger's phase. */
function lastPhaseEvent(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === "MissionPhaseChanged") return events[i];
  }
  return null;
}

/**
 * Where THIS run of `fleetRun` starts reading its own ledger from.
 *
 * A RESUME IS A SECOND RUN OVER THE SAME LEDGER, AND IT ANSWERS FOR ITSELF.
 *
 * `endFleetPhase` used to ask whether ANY terminal phase existed anywhere in
 * the ledger. On a resume that question is answered by the PREVIOUS run: a
 * fleet that ended ABANDONED (streams verified, parent done-when false), then
 * re-run with `stwin fleet run` after the founder fixed the parent, reached
 * PASS, appended `FleetRollup PASS` and `MissionCompleted`, printed
 * "Parent contract: PASS", exited 0 — and recorded no phase, because the old
 * ABANDONED counted as "already recorded". `stwin status` read ABANDONED
 * beside a passing verdict. test/fleet/a-resumed-fleet-that-passes-is-completed.test.js.
 *
 * So the head seq and the phase are read once, before this run appends
 * anything: idempotency is scoped to events after `sinceSeq`, and the move
 * this run may record is decided by `src/lifecycle.js`, not assumed here.
 */
function runStartOf(log) {
  const events = log.read();
  const last = lastPhaseEvent(events);
  return {
    sinceSeq: events.at(-1)?.seq ?? 0,
    priorPhase: last?.payload?.to ?? null,
    priorPhaseSeq: last?.seq ?? null,
  };
}

/**
 * Whether this run can record `to` as its terminal phase. A ledger that has
 * not settled can always end; one that already settled can end only on the
 * phase it already reads, or by a move `src/lifecycle.js` allows. Today
 * ABANDONED and COMPLETED are SETTLED and `from: "*"` excludes them, so
 * neither has a move to the other.
 */
function phaseRecordable(run, to) {
  const from = run.priorPhase;
  return !TERMINAL_FLEET_PHASES.has(from) || from === to || Boolean(findTransition(from, to));
}

/**
 * THE REFUSAL IS RAISED ONLY WHEN THE RESUME HAS AN ANSWER IT CANNOT RECORD.
 *
 * Not before the run. A fleet that crashed is recorded ABANDONED by
 * `fleetRun`'s `finally`, and `bin/stwin.js` tells the founder that
 * `stwin fleet run` resumes the streams that did not complete — that resume
 * runs, and if it ends ABANDONED again there is nothing to refuse. The refusal
 * fires at the one point where the run has reached a different terminal phase
 * than the ledger already holds and the lifecycle has no move to it, and it
 * fires BEFORE the rollup is appended, so no PASS is written or printed over a
 * ledger that stays ABANDONED.
 *
 * Every clause is checked, not assumed: the integration branch is named only
 * when it exists in this repo.
 */
function settledRefusal(repo, manifest, run, to, parentWord) {
  const id = manifest?.fleet_id || "?";
  const integration = `fleet/${id}/integration`;
  let integrationExists = false;
  try { git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${integration}`]); integrationExists = true; } catch { /* absent */ }
  const measured = parentWord
    ? `this run measured the parent contract ${parentWord}`
    : "this run did not verify every stream, so the parent contract was not run";
  const at = run.priorPhaseSeq != null ? ` at seq ${run.priorPhaseSeq}` : "";
  return `fleet ${id}: resume refused — ${measured}, but this fleet's ledger already ended ${run.priorPhase}${at}, ` +
    `and src/lifecycle.js has no ${run.priorPhase} → ${to} transition, so this run cannot record ${to}. ` +
    `It is not reported as the fleet's verdict: no FleetRollup, MissionCompleted or phase change was appended, ` +
    `and the ledger still reads ${run.priorPhase}. ` +
    `\`stwin fleet status\` shows the per-stream verdicts` +
    (integrationExists ? `; the verified streams' work is on branch ${integration}` : "") +
    `. A recorded verdict needs a new fleet on a clean .stwin.`;
}

function endFleetPhase(log, to, run) {
  /* Idempotent WITHIN THIS RUN, because `fleetRun`'s `finally` calls this on
   * every exit — crash or not — and a normal run has already recorded its real
   * verdict by then. Appending a second phase would overwrite COMPLETED with
   * ABANDONED and turn a successful fleet into a failed-looking one in its own
   * ledger. Read the ledger, do not track a flag: the ledger is the truth and a
   * flag is a second copy of it. But only the part of it THIS run wrote — an
   * earlier run's terminal phase is not this run's answer (see `runStartOf`). */
  const mine = log.read().filter((e) => (e.seq ?? 0) > run.sinceSeq);
  if (mine.some((e) => e.type === "MissionPhaseChanged" && TERMINAL_FLEET_PHASES.has(e.payload?.to))) return;

  const from = run.priorPhase;
  if (TERMINAL_FLEET_PHASES.has(from)) {
    // The ledger already says it; a second identical phase adds nothing.
    if (from === to) return;
    // The rollup paths in `fleetRun` refuse this before appending anything.
    // Kept here as well, so that dropping that check can never write a move
    // the lifecycle forbids.
    if (!findTransition(from, to)) throw new FleetError(`illegal fleet phase ${from} → ${to} (src/lifecycle.js has no such transition)`);
    log.append("MissionPhaseChanged", { from, to, by: "fleet-coordinator" }, "human");
    return;
  }
  log.append("MissionPhaseChanged", { from: "VERIFYING", to, by: "fleet-coordinator" }, "human");
}

export function fleetStart(repo, manifest) {
  const home = join(repo, ".stwin");
  if (existsSync(join(home, "events.jsonl")) && new Log(home).read().length) {
    throw new FleetError("a mission already exists — fleet requires a clean .stwin or use a fresh repo");
  }

  mkdirSync(home, { recursive: true });
  const log = new Log(home);
  const contract = parentContract(manifest.parent.done_when);

  /* THE CLEAN-REPO CHECK ABOVE GUARDS THE LEDGER AND USED TO DESTROY WHAT SAT
   * NEXT TO IT.
   *
   * These two writes were unconditional. A fleet started in a repo that already
   * had its own `contract.json` and `stwin.policy.json` overwrote both without
   * a word — and the fleet's policy is narrower than a repo's, so the repo was
   * left LESS protected than before it was touched.
   *
   * Measured on this machine 2026-08-17: a cloud fleet claimed into a
   * product repository rewrote its `contract.json` and deleted 73 lines of its
   * `stwin.policy.json`. Uncommitted, so recoverable — by luck, not by design.
   *
   * Keep a copy of anything we are about to replace, and only when it actually
   * differs, so a re-run does not litter. This never blocks the fleet; it just
   * refuses to be the reason someone's policy is gone. */
  for (const [name, next] of [
    ["contract.json", contract],
    ["stwin.policy.json", manifest.policy],
  ]) {
    const path = join(repo, name);
    const body = JSON.stringify(next, null, 2) + "\n";
    if (existsSync(path)) {
      const current = readFileSync(path, "utf8");
      if (current !== body) {
        const kept = join(repo, `${name}.before-fleet-${manifest.fleet_id}`);
        // The pre-fleet backup is the only copy of what was here; a torn
        // backup is worse than none, because it reads as one.
        if (!existsSync(kept)) writeFileAtomicSync(kept, current);
      }
    }
    writeFileAtomicSync(path, body);
  }

  log.append("FleetStarted", {
    fleet_id: manifest.fleet_id,
    stream_count: manifest.streams.length,
    goal: manifest.parent.goal,
  }, "human");

  log.append("MissionCreated", {
    id: manifest.fleet_id,
    goal: manifest.parent.goal,
    contract,
    policy: manifest.policy,
    // Through declareBudget, not a hand-made literal: the literal was missing
    // blastRadius (any env-carrying effect crashed budget.check with a
    // TypeError) and tokens (the ceiling was never evaluated on fleet
    // missions). Every budget in the system goes through the one declarer.
    budget: declareBudget({ usd: 100, wallClock: "8h", irreversibleEffects: 5 }),
    baseRev: git(repo, ["rev-parse", "HEAD"]) || null,
    constraints: [],
    fleet: true,
    // A2 (2026-12-18): the machine-owned graders' content before any stream
    // runs, as `stwin start` records it (src/exam.js graderDigestsAt).
    ...(() => {
      const graders = graderDigestsAt([...(contract.invariants || []), ...(contract.outcomes || []), ...(contract.constraints || [])],
        String(process.env.STWIN_GRADER_ROOTS ?? "").split(delimiter).map((x) => x.trim()).filter((x) => x && isAbsolute(x)));
      return graders ? { spec: { graders } } : {};
    })(),
  }, "human");

  manifest.started_at = new Date().toISOString();
  saveManifest(repo, manifest);
  return log;
}

function stwinAsync(args, { repo, env = {} }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: repo,
      env: { ...process.env, STWIN_REPO: repo, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => { stdout += d; });
    child.stderr?.on("data", (d) => { stderr += d; });
    child.on("close", (code) => {
      resolve({ ok: code === 0, status: code ?? 1, stdout, stderr });
    });
    child.on("error", (err) => {
      resolve({ ok: false, status: 1, stdout, stderr: err.message });
    });
  });
}

async function acquireWriteLeaseWithWait(fd, stream_key, path_prefix, { maxWaitMs = 120000, pollMs = 250 } = {}) {
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const lease = acquireWriteLease(fd, stream_key, path_prefix);
    if (lease.ok) return lease;
    if (lease.code !== "cap") return lease; // only the writer cap is worth waiting out
    if (Date.now() >= deadline) return { ok: false, reason: `write lease timeout — ${lease.reason}` };
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * THE MERGE LANE IS A QUEUE, NOT A VERDICT.
 *
 * The write lease has waited out its own cap since the day it existed
 * (`acquireWriteLeaseWithWait`, above). The merge lane — depth 1, taken for the
 * few hundred milliseconds of a `git checkout` and a `git commit` — did not: a
 * single `acquireMergeLane`, and on refusal the stream was marked
 * **quarantined**.
 *
 * Concurrency is 2 and the lane is 1, so two streams finishing inside the same
 * moment is not an edge case, it is the ordinary shape of a two-writer fleet.
 * The loser had passed its own contract, its work was committed on its own
 * branch, and the founder's morning report said `⚠ beta — merge lane held by
 * alpha`: a verified stream reported as quarantined for losing a race measured
 * in milliseconds, against a holder that was already finishing.
 *
 * Quarantine is a real state and it must stay reachable — a merge lane held for
 * two minutes is a stuck or dead holder, and silently waiting forever would turn
 * a fleet into a hang. So this waits, bounded, and the state after the wait is
 * the honest one. Same shape and same default as the write lease above, because
 * they are the same problem.
 */
export async function acquireMergeLaneWithWait(fd, stream_key, { maxWaitMs = 120000, pollMs = 250 } = {}) {
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const lane = acquireMergeLane(fd, stream_key);
    if (lane.ok) return lane;
    if (Date.now() >= deadline) {
      return { ok: false, waitedMs: maxWaitMs, reason: lane.reason };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * Run one stream in its worktree (async — enables parallel workers).
 * @param {object} opts
 * @param {string} [opts.failover="script"] — stwin --failover slug (script|claude-code|cursor|…)
 * @param {string} [opts.script] — script worker path when failover=script
 */
/**
 * The quarantine row for a stream that verified and then could not be promoted.
 *
 * TWO KINDS OF "NOT PROMOTED", AND ONLY ONE OF THEM IS FIXED BY A RERUN. A
 * `git checkout` that failed on a dirty parent tree is: clean it and the same
 * promotion goes through. A REFUSAL is not — `PromotionRefusedError` (a path
 * outside the stream's territory, or one the runtime runs) and
 * `WorktreeEscapeError` (a `worker.file` such as `../../x` that resolves
 * outside the stream's worktree or the repository) are both thrown before any
 * git operation, from a string in the streams file, and a rerun rebuilds the
 * same path and meets the same refusal. The first version of this branch knew
 * only the first class, so a `worker.file` of `../../x` was told "Clean the
 * parent working tree, then `stwin fleet run` retries the promotion" — about a
 * tree that was already clean, into a loop that cannot end.
 *
 * @param {Error & {code?: string}} err
 * @param {string} branch the stream's branch, which holds the verified work
 */
export function promotionFailureDetail(err, branch) {
  // The wrapped messages end in their own full stop; a second one reads as a typo.
  const said = String(err?.message ?? err).trim().replace(/[.\s]+$/, "");
  const head = `verified, but not promoted — ${said}. The work is committed on ${branch}; nothing was lost. `;
  if (err?.code === "STWIN_WORKTREE_ESCAPE") {
    return head + "This is a refusal, not a dirty tree: fix worker.file in the streams file so it "
      + "names a file inside the stream's own worktree and path_prefix. A rerun gives the same "
      + "refusal until then.";
  }
  if (err?.code === "STWIN_PROMOTION_REFUSED") {
    return head + "This is a refusal, not a dirty tree: fix worker.file or path_prefix in the "
      + "streams file. A rerun gives the same refusal until then.";
  }
  return head + "Clean the parent working tree, then `stwin fleet run` retries the promotion.";
}

async function runStream(repo, manifest, stream, { script, keysHome, failover = "script" }) {
  const fd = fleetDir(repo);
  const lease = await acquireWriteLeaseWithWait(fd, stream.stream_key, stream.path_prefix);
  if (!lease.ok) {
    /* A STREAM THAT NEVER RAN SAYS THAT, AND SAYS WHAT COMES NEXT.
     *
     * `lease.reason` alone is accurate and incomplete: `write lease timeout —
     * write lease cap (2) reached` tells a founder what the runtime refused, not
     * what happened to their stream or what the user does about it. This stream did no
     * work at all — it is not failing work, it is unstarted work — and a rerun
     * picks it up, because `fleetRun` only queues streams whose recorded status
     * is not `completed`. */
    return {
      stream_key: stream.stream_key,
      status: "quarantined",
      detail: `never started — ${lease.reason}. No work was attempted and nothing was `
        + `changed. \`stwin fleet run\` again picks up every stream that is not yet completed.`,
      branch: `fleet/${manifest.fleet_id}/${stream.stream_key}`,
      decisions_pending: 0,
    };
  }

  const live = failover && failover !== "script";

  try {
    const worktree = ensureStreamWorktree(repo, fd, manifest.fleet_id, stream.stream_key);

    /* The prefix travels with the done_when, and it has to: `streamContract`
     * grades a stream on TWO outcomes now — that it changed something under its
     * own `path_prefix`, and that the verifier the wire named passes. Passing
     * only the done_when here would have left every stream graded by a
     * repo-wide suite it did not move, which is how a stream that did nothing
     * verified clean. */
    const contract = streamContract(stream.done_when, stream.path_prefix);
    writeFileAtomicSync(join(worktree, "contract.json"), JSON.stringify(contract, null, 2) + "\n");
    writeFileAtomicSync(join(worktree, "stwin.policy.json"), JSON.stringify(manifest.policy, null, 2) + "\n");

    const env = { STWIN_KEY_HOME: keysHome };
    if (!live && stream.worker) {
      env.STWIN_WORKER_EDIT = JSON.stringify(stream.worker);
      env.STWIN_FORCE_SCRIPT = "1";
      if (stream.worker.delay_ms) env.STWIN_WORKER_DELAY_MS = String(stream.worker.delay_ms);
    }

    await stwinAsync(["hooks", "install", "--claude"], { repo: worktree, env });

    const hasMission = existsSync(join(worktree, ".stwin", "events.jsonl"))
      && readFileSync(join(worktree, ".stwin", "events.jsonl"), "utf8").trim().length > 0;

    if (!hasMission) {
      const start = await stwinAsync(["start", stream.goal], { repo: worktree, env });
      if (!start.ok) {
        /* `stwin start`'s refusals are several lines with the way out on the
         * second or third — the shape `formatFleetReport` puts in ONE row. The
         * whole text goes nowhere useful there and the first line alone is often
         * `✗ this contract is already satisfied` with the remedy dropped. Flatten
         * the refusal onto the row rather than truncating it, and say which
         * command refused, because `stwin start` for a stream runs in a worktree
         * the founder has never looked at. */
        const said = `${start.stderr || ""}\n${start.stdout || ""}`
          .split("\n").map((l) => l.trim()).filter(Boolean).join(" · ");
        return {
          stream_key: stream.stream_key,
          status: "failed",
          detail: `\`stwin start\` refused this stream in its worktree: ${said || `exit ${start.status}`}`,
          branch: `fleet/${manifest.fleet_id}/${stream.stream_key}`,
          decisions_pending: 0,
        };
      }
    }

    const runArgs = live
      ? ["run", "--failover", failover, "--max-launches", "5", "--max-wait-ms", "3600000"]
      : ["run", "--failover", "script", "--script", script, "--max-launches", "3", "--max-wait-ms", "60000"];
    const run = await stwinAsync(runArgs, { repo: worktree, env });
    const status = streamStatusFromRun(run.status, run.stderr || run.stdout);

    const branch = `fleet/${manifest.fleet_id}/${stream.stream_key}`;

    if (status.status === "completed") {
      const mergeLane = await acquireMergeLaneWithWait(fd, stream.stream_key);
      if (mergeLane.ok) {
        try {
          if (live) {
            promoteStreamPathPrefix(repo, manifest.fleet_id, stream.stream_key, stream.path_prefix);
          } else {
            const artifact = stream.worker?.file;
            if (!artifact) {
              status.status = "quarantined";
              status.detail = "stream missing worker.file — the streams file must name the "
                + "file this scripted stream produces, or nothing can be promoted from it";
              return {
                stream_key: stream.stream_key, status: status.status, detail: status.detail,
                branch, decisions_pending: 0,
              };
            }
            promoteStreamArtifact(repo, manifest.fleet_id, stream.stream_key, worktree, artifact, stream.path_prefix);
          }
        } catch (err) {
          /* THE WORK EXISTS; IT IS THE PROMOTION THAT DID NOT.
           *
           * A promote failure used to read `promote failed: Command failed: git
           * checkout fleet/…/integration` and stop there — true, and no use to
           * anybody at 7am. The stream PASSED its contract and committed to its
           * own branch; what failed is one `git checkout` into the parent
           * repository, which is very often a dirty parent working tree. Name
           * the branch that holds the work, because it is the only thing the
           * reader needs in order to not lose it. */
          status.status = "quarantined";
          status.detail = promotionFailureDetail(err, branch);
        } finally {
          releaseMergeLane(fd);
        }
      } else {
        /* Reached only after the bounded wait above gave up, so this is a lane
         * held for two minutes by a stuck or dead holder — not the millisecond
         * overlap it used to report. Say which, and say where the work is. */
        status.status = "quarantined";
        status.detail = `verified, but not promoted — ${mergeLane.reason} for `
          + `${Math.round((mergeLane.waitedMs ?? 0) / 1000)}s, which is long enough that the holder `
          + `is stuck or gone rather than merging. The work is committed on ${branch}; `
          + `nothing was lost. \`stwin fleet run\` retries the promotion once the lane is free.`;
      }
    }

    // Surface pending decisions for Needs-you rollup.
    let decisions_pending = 0;
    try {
      const eventsPath = join(worktree, ".stwin", "events.jsonl");
      if (existsSync(eventsPath)) {
        const text = readFileSync(eventsPath, "utf8");
        for (const line of text.split("\n")) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line);
            if (ev.type === "DecisionQueued") decisions_pending += 1;
            if (ev.type === "DecisionResolved" || ev.type === "DecisionAnswered") {
              decisions_pending = Math.max(0, decisions_pending - 1);
            }
          } catch { /* skip bad line */ }
        }
      }
    } catch { /* ignore */ }

    return {
      stream_key: stream.stream_key,
      status: status.status,
      detail: status.detail,
      branch,
      decisions_pending,
    };
  } finally {
    releaseWriteLease(fd, lease.token);
  }
}

/**
 * GRADE THE PARENT CONTRACT — the one place in the fleet that does.
 *
 * The same routing `Supervisor.verificationOf()` (src/supervise.js) applies to
 * the mission path, applied to the fleet path, and for the same three reasons:
 * the verdict is held to the closed four, a thrown oracle has ONE answer rather
 * than one per call site, and the id `code.contract.v1` is on the answer so a
 * reader months later knows WHICH oracle said it.
 *
 * The oracle is unchanged — src/verifiers/code-contract.js wraps `verify()` and
 * adds no verification logic — so `d.result` is `verify()`'s own object,
 * unabridged, on every path the registry did not refuse. `verdict` and `results`
 * are therefore byte-identical to what this site recorded before, for every case
 * that reached this line and returned.
 *
 * WHAT CHANGES, AND IT IS THE POINT: `verify()` THROWS. A `git worktree add`
 * that fails, a TMPDIR that is full, a `commondir` left unreadable by 47 stale
 * `stwin-verify-*` registrations — all measured on this machine. That throw used
 * to escape `fleetRun` through the rollup's `finally`, so the fleet ended with
 * the phase recorded and **no FleetRollup at all**: no parent row in the morning
 * report, `manifest.parent_verdict` left null, `completed_at` never written. One
 * transient git failure and the fleet's own record could not say what happened
 * to the parent contract. Through this seam it is INCONCLUSIVE with the obstacle
 * named, and takes the ordinary path — appended, reported, and never promoted.
 *
 * The `??` branch is the shape `verificationOf()` uses, for the shape's reason:
 * a refusal the registry rendered has no `verify()` result to carry, and a
 * missing verdict is the one outcome a morning report cannot say anything true
 * about. It is not reachable from here today — the registry's PASS-citing-
 * nothing refusal needs an empty `results`, and `parentContract()`
 * (src/fleet/parse-streams.js:257) always declares the `fleet-ok` outcome, so
 * there is always one predicate to rule on. A floor, stated rather than assumed.
 *
 * `baseRev` is deliberately not passed, exactly as before: `parentContract`
 * declares no `changes_under` or `no_changes_under` predicate, so there is
 * nothing for a base revision to be measured against.
 *
 * @param {object} contract  the parent contract
 * @param {string} repo
 * @returns {object} a verify()-shaped verdict: `{verdict, results, …}`
 */
function parentVerification(contract, repo, spec = null) {
  const d = decideSync("code.contract.v1", {
    contract, repo, executor: "fleet-coordinator", verifier: "fleet-verifier", spec,
  });
  return d.result ?? {
    verdict: d.verdict,
    results: [{ id: "verifier", status: d.verdict, judged: "deterministic", detail: d.reason }],
    note: `refused: ${d.reason}`,
    verifier: "fleet-verifier",
  };
}

/**
 * THE PARENT VERDICT, CARRYING THE WORD IT WAS GIVEN.
 *
 * This used to be written inline as `{passed: v.verdict === "PASS", summary}`
 * and the ledger append two lines later read `parentVerdict.passed ? "PASS" :
 * "FAIL"`. The real word existed on `v.verdict` and was destroyed on the same
 * line that read it, so a parent contract that came back INCONCLUSIVE — the
 * verifier could not take its checkout, a predicate timed out, a command could
 * not spawn — was written into the append-only, hash-chained ledger as **FAIL**,
 * and printed to a founder's terminal as `Parent contract: FAIL`.
 *
 * INCONCLUSIVE and FAIL are not two shades of the same answer. FAIL is "I
 * measured it and the work is wrong" and wants the work fixed; INCONCLUSIVE is
 * "I could not measure it" and wants the obstacle cleared. The whole reason
 * `src/verifiers/index.js:25-29` closes the vocabulary at four words is that
 * collapsing these two is how a runtime tells a founder their correct work is
 * broken. And the ledger is the one store where the mistake is permanent: it is
 * append-only and hash-chained, so no later migration can repair it. That is why
 * this is fixed at the moment of persistence rather than at the moment of
 * display.
 *
 * `passed` stays, and stays exactly `verdict === "PASS"`. It is read by
 * `bin/stwin.js`'s fleet-run exit code and by `formatFleetReport`, and
 * INCONCLUSIVE is never promoted: not-PASS is not-PASS on the exit code, which
 * is correct and unchanged. `verdict` is ADDED beside it, never in place of it,
 * so a manifest written before this change still reads back.
 *
 * A word outside the four is normalised to INCONCLUSIVE and never to FAIL,
 * matching `judge()` in src/verifiers/index.js: an unrecognised verdict means
 * nothing was measured that this runtime understands, and refusing to interpret
 * it is not the same as ruling against the work.
 *
 * @param {{verdict?: string, results?: {id: string, status: string}[]}} v  a verify()-shaped verdict
 * @returns {{verdict: string, passed: boolean, summary: string}}
 */
export function parentVerdictOf(v) {
  const word = VERDICTS.includes(v?.verdict) ? v.verdict : "INCONCLUSIVE";
  return {
    verdict: word,
    passed: word === "PASS",
    summary: v?.results?.map((r) => `${r.id}: ${r.status}`).join(", ") || word,
  };
}

/**
 * Run all streams with concurrency limit.
 * @param {object} [opts]
 * @param {string} [opts.failover="script"]
 * @param {number} [opts.concurrency=2] — capped at 2 (write lease MAX_WRITERS)
 */
export async function fleetRun(repo, manifest, {
  script = WORKER,
  keysHome,
  concurrency = 2,
  failover = "script",
} = {}) {
  const fd = fleetDir(repo);
  const home = join(repo, ".stwin");
  const log = new Log(home);

  /* Read before this run appends anything, so `endFleetPhase` answers for
   * THIS run and not for an earlier one over the same ledger. */
  const run = runStartOf(log);

  resetActiveLeases(fd);
  const liveFailover = failover || "script";
  const conc = Math.min(Math.max(1, Number(concurrency) || 2), 2);

  /* Where the operator was, so the `finally` below can put them back.
   * `rev-parse --abbrev-ref HEAD` does not throw on a detached HEAD: it prints
   * the literal `HEAD`, and the restore `git checkout HEAD` was a successful
   * no-op that left the operator on fleet/<id>/integration, where their next
   * commit landed. A branch name, else the commit itself — the same as
   * promoteStreamArtifact. Unborn: nothing to restore to. */
  let originalBranch = null;
  try { originalBranch = git(repo, ["symbolic-ref", "-q", "--short", "HEAD"]); } catch {
    try { originalBranch = git(repo, ["rev-parse", "--verify", "HEAD"]); } catch { /* unborn */ }
  }

  log.append("StreamSpawned", {
    streams: manifest.streams.map((s) => s.stream_key),
    failover: liveFailover,
    concurrency: conc,
  }, "human");

  /* READ AND WRITE MUST AGREE ABOUT THE FIELD EXISTING.
   *
   * This line already tolerated a manifest with no `stream_results` — an older
   * one, a hand-edited one, one written by a version before the field was
   * added — and then `worker()` below wrote `manifest.stream_results[key] = …`
   * unguarded. That throws a TypeError, which is not ENOSPC, so the fleet is
   * recorded ABANDONED for a reason that has nothing to do with the run. One
   * tolerant reader and one intolerant writer over the same field is the
   * disagreement, not either half. Found by review 2026-09-18.
   *
   * Assigned back onto the manifest rather than defaulted into a local, so the
   * writers below have the object the reader just decided exists. */
  manifest.stream_results ||= {};
  const priorResults = manifest.stream_results;
  const completed = manifest.streams
    .filter((s) => priorResults[s.stream_key]?.status === "completed")
    .map((s) => priorResults[s.stream_key]);
  const pending = manifest.streams.filter((s) => priorResults[s.stream_key]?.status !== "completed");

  const results = [...completed];
  const queue = [...pending];
  let next = 0;

  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= queue.length) break;
      const stream = queue[i];
      log.append("StreamSpawned", { stream_key: stream.stream_key, path_prefix: stream.path_prefix }, "human");
      let result;
      try {
        result = await runStream(repo, manifest, stream, {
          script,
          keysHome,
          failover: liveFailover,
        });
      } catch (err) {
        if (!isDiskFull(err)) throw err;
        result = {
          stream_key: stream.stream_key,
          status: "quarantined",
          detail: `disk full (ENOSPC): ${err.message}`,
        };
      }
      results.push(result);
      manifest.stream_results[stream.stream_key] = result;
      try {
        log.append("StreamVerdict", {
          stream_key: stream.stream_key,
          status: result.status,
          detail: result.detail,
          decisions_pending: result.decisions_pending || 0,
        }, "human");
      } catch (err) {
        if (!isDiskFull(err)) throw err;
        result.status = "quarantined";
        result.detail = `disk full (ENOSPC) appending StreamVerdict: ${err.message}`;
        manifest.stream_results[stream.stream_key] = result;
      }
      try { saveManifest(repo, manifest); } catch (err) {
        if (!isDiskFull(err)) throw err;
      }
    }
  }

  const workers = Array.from({ length: Math.min(conc, manifest.streams.length) }, () => worker());
  /* The rollup's own try/finally starts BELOW this line, so a worker that threw
   * — a worktree that will not check out, a full disk — used to escape every
   * terminal-phase record and leave the ledger mid-flight forever. Measured:
   * `FleetStarted · MissionCreated · StreamSpawned ×3`, `terminal phase: NONE`,
   * and every later fleet refused with "a mission already exists". The crash
   * closed the lane permanently. `endFleetPhase` is idempotent, so this cannot
   * overwrite a verdict a completed run already wrote. */
  try {
    await Promise.all(workers);
  } catch (err) {
    // A resume of a COMPLETED ledger has no move to ABANDONED; that refusal
    // must not replace the crash that actually stopped this run.
    try { endFleetPhase(log, "ABANDONED", run); } catch { /* never mask the original error */ }
    throw err;
  }

  const verified = results.filter((r) => r.status === "completed").length;
  let parentVerdict = null;

  try {
    if (verified === manifest.streams.length) {
      const integration = `fleet/${manifest.fleet_id}/integration`;
      try {
        git(repo, ["checkout", integration]);
      } catch (err) {
        throw new FleetError(`integration branch ${integration} missing after all streams passed: ${err.message}`);
      }
      const contract = parentContract(manifest.parent.done_when);
      // A2: what fleetStart recorded of the machine-owned graders before any
      // stream ran (MissionCreated.spec.graders) is what the parent is graded
      // against — recorded and never read would be no check at all.
      const created = log.read().filter((e) => e.type === "MissionCreated").pop();
      parentVerdict = parentVerdictOf(parentVerification(contract, repo, created?.payload?.spec ?? null));
      const ending = parentVerdict.passed ? "COMPLETED" : "ABANDONED";
      // Before the rollup: a verdict this ledger cannot carry is never written
      // or returned as the fleet's. See `settledRefusal`.
      if (!phaseRecordable(run, ending)) {
        throw new FleetError(settledRefusal(repo, manifest, run, ending, parentVerdict.verdict));
      }
      log.append("FleetRollup", {
        streams_pass: verified,
        streams_total: manifest.streams.length,
        // THE WORD, NOT THE BOOLEAN. See `parentVerdictOf`.
        parent_verdict: parentVerdict.verdict,
      }, "human");
      if (parentVerdict.passed) {
        log.append("MissionCompleted", { summary: `fleet ${manifest.fleet_id} verified` }, "human");
      }
      /* ABANDONED HERE IS A PHASE, NOT A VERDICT — AND THE LEDGER SAYS WHICH.
       *
       * `MissionPhaseChanged.to` and `VerificationVerdict.verdict` share the
       * spelling ABANDONED and mean different things. Here it is the phase: this
       * fleet is over and is not coming back. It is NOT the claim that the work
       * went ungraded — a parent contract that was measured and came back FAIL
       * reaches this line too.
       *
       * That collision is a real hazard and it is answered by evidence rather
       * than by a new word. The `FleetRollup` appended THREE LINES ABOVE, in the
       * same append-only chain and always in the same breath as this phase,
       * carries `parent_verdict` — PASS, FAIL, INCONCLUSIVE, or the SKIPPED of
       * the branch below, which is the fleet's word for "no parent contract was
       * run at all". So "measured and wrong" and "not measured" are already
       * distinguishable, mechanically, one event apart.
       *
       * WHY NOT RENAME IT. `stwin/src/lifecycle.js:17` closes STATES at eleven
       * words and FAILED is not among them, so `findTransition("VERIFYING",
       * "FAILED")` returns undefined and `transition()` throws by design. Worse,
       * `morning/lib/run.js:579` pins `TERMINAL_LEDGER_PHASES` to exactly
       * {COMPLETED, ABANDONED}; a fleet ending on any other word is never
       * archived, so the NEXT fleet dies on "a mission already exists" — the
       * lane-closing defect measured on this machine 2026-08-17 and documented
       * above `TERMINAL_FLEET_PHASES`. `endFleetPhase`'s idempotency check reads
       * that same set. A twelfth phase word would reintroduce the exact failure
       * this function was written to close, in exchange for a distinction the
       * ledger already carries. */
      endFleetPhase(log, ending, run);
    } else {
      if (!phaseRecordable(run, "ABANDONED")) {
        throw new FleetError(settledRefusal(repo, manifest, run, "ABANDONED", null));
      }
      log.append("FleetRollup", {
        streams_pass: verified,
        streams_total: manifest.streams.length,
        parent_verdict: "SKIPPED",
      }, "human");
      endFleetPhase(log, "ABANDONED", run);
    }
  } finally {
    /* A FLEET THAT CRASHED IS STILL A FLEET THAT ENDED.
     *
     * The two paths above record a terminal phase, but only if control reaches
     * them. A fleet that THROWS mid-run — a worktree that will not check out, a
     * disk that fills — left `FleetStarted · MissionCreated · StreamSpawned`
     * and no phase at all, so morning's `archiveTerminalLedger` would not clear
     * it and every later fleet died on "a mission already exists". The crash
     * closed the lane permanently, exactly as the missing terminal phase did.
     *
     * Measured here 2026-08-17: a fleet that failed at worktree checkout left a
     * five-event ledger with `terminal phase: NONE`, and the next claim refused.
     *
     * `endFleetPhase` is idempotent by inspection — it only appends when THIS
     * run has not already recorded a terminal phase, and appends nothing when
     * the ledger already reads ABANDONED from an earlier run — so a normal run
     * that already recorded COMPLETED is untouched, and only the crash path adds
     * one. Recording ABANDONED here is not a verdict on the work; it is the
     * honest statement that this mission is over and is not coming back. */
    try { endFleetPhase(log, "ABANDONED", run); } catch { /* never mask the original error */ }

    if (originalBranch) {
      try { git(repo, ["checkout", originalBranch]); } catch { /* best effort */ }
    }
  }

  manifest.completed_at = new Date().toISOString();
  manifest.parent_verdict = parentVerdict;
  try { saveManifest(repo, manifest); } catch (err) {
    if (!isDiskFull(err)) throw err;
  }

  return { results, parentVerdict };
}

export function fleetStatus(repo) {
  const manifest = loadManifest(repo);
  const results = Object.values(manifest.stream_results || {});
  return { manifest, results };
}
