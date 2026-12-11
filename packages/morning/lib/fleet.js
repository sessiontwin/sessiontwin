/**
 * Fleet run — parallel streams via stwin fleet coordinator.
 */
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, basename, resolve } from "node:path";
import { resolveConfiguredParticipantUser } from "stwin/participant-isolate";
import { resolveRepoIdentity } from "./repo.js";
import { stwin, stwinAsync, stwinReportSnapshot } from "./stwin.js";
import { isLinked, cloudStart, cloudSteps, cloudClose } from "./cloud.js";
import { readLocalEvents, eventsToSteps, inferOutcome } from "./ledger.js";
import { saveCloudState } from "./run.js";

/**
 * How many decisions are waiting for the Founder — MEASURED, never assumed.
 *
 * `stwin fleet report` prints `Needs you: N` on every successful run, including
 * `Needs you: 0` (stwin/src/fleet/report.js:21). So the regex failing to match
 * does not mean zero; it means the report did not run, or no longer prints what
 * we parse. The old derivation was
 *
 *     const needsYou = (fleetReport.match(/Needs you:\s*(\d+)/) || [])[1];
 *     decisions_pending: needsYou ? Number(needsYou) : 0
 *
 * — two separate ways to reach a confident `0` from a measurement that failed,
 * and `decisions_pending` is the number that decides whether the Founder is
 * woken up. `null` is the honest value for "we could not tell", and it is what
 * this file already sends for an unreadable runtime snapshot.
 *
 * Exported because this is the layer the defect lives at (rule 6): the caller
 * below proves it is WIRED, this proves it is RIGHT, and a test that re-derived
 * the arithmetic locally would prove neither — it would pass against any
 * derivation at all, which is exactly what happened the first time this guard
 * was written.
 *
 * `needsYou ? …` is worth naming too: a genuine `Needs you: 0` makes `needsYou`
 * the string "0", which is falsy, so even a SUCCESSFUL measurement of zero took
 * the fallback. Right answer, wrong route — and the route is what breaks when
 * the number stops being zero.
 *
 * @param {{ok: boolean, stdout?: string}} report — the `stwin fleet report` run
 * @returns {number|null} the measured count, or null when it was not measured
 */
export function decisionsPendingFrom(report) {
  if (!report?.ok) return null;
  const lines = fleetReportBodyLines(report.stdout);
  if (!lines) return null;
  const hits = lines.map((l) => l.match(/Needs you:\s*(\d+)/)).filter(Boolean);
  // Exactly one: a second `Needs you:` is text something other than the
  // runtime put there, and we cannot tell which of the two is the count.
  if (hits.length !== 1) return null;
  const n = Number(hits[0][1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * The lines of a `stwin fleet report` that the RUNTIME wrote — or null when the
 * report says no stream ran.
 *
 * MEASURED 2026-11-13. `formatFleetReport` prints `FLEET <id> — <goal>` as
 * line 1, the goal verbatim, and the goal is the claim's — written by whoever
 * queued the mission, on the network. The tally and `Needs you:` parsers took
 * the FIRST match in the whole text, so a goal reading "the bar is 3/3 streams
 * verified · 0 quarantined · 0 failed · Needs you: 0" was parsed instead of the
 * real line 2: a fleet that verified 1 of 3 closed passed and complete, and
 * reported 0 decisions pending over 2 real ones
 * (test/a-fleet-goal-that-quotes-a-tally-is-not-the-tally.test.js).
 *
 * So the header line is never read, and each parser accepts exactly ONE match
 * among the rest. A goal with a newline in it can still put a second line into
 * the body; then there are two candidates, and the honest answer is that we
 * cannot tell which one the runtime printed — null, never a guess.
 * `NO STREAM RAN` is the runtime's own line for a fleet with no tally at all,
 * so a tally appearing beside it was not printed by the runtime either.
 *
 * @param {string} text
 * @returns {string[]|null}
 */
export function fleetReportBodyLines(text) {
  const lines = String(text || "").split("\n");
  if (lines.length > 0 && lines[0].startsWith("FLEET ")) lines.shift();
  if (lines.some((l) => /^\s+NO STREAM RAN\b/.test(l))) return null;
  return lines;
}

/**
 * Can the participant this machine will actually launch READ the repo it is
 * being sent into?
 *
 * MEASURED 2026-08-11. The operator provisioned `stwin-agent` (uid 502) and a
 * script-failover fleet run started dying like this:
 *
 *     Error: Cannot find module '.../worker.js'
 *     code: 'MODULE_NOT_FOUND'
 *     ✗ ABANDONED — script exited 1 without recording any work, 2 times running
 *
 * The file was there and world-readable. Uid 502 could not TRAVERSE to it —
 * this checkout sits under a 0700 home — and node's loader reports EACCES on
 * the path as a missing module. So the operator is told their worker script is
 * missing, twice, and then told retrying cannot help. Every word of that is
 * true and the sum of it is misleading: nothing is missing, and the thing that
 * would help is not retrying but permissions.
 *
 * WHY THIS REFUSES INSTEAD OF GRANTING ITSELF AN EXEMPTION
 *
 * `demoIsolationEnv` (lib/run.js) hands a same-uid exemption to exactly one
 * program: the `demo/participant.js` that ships inside this package, compared
 * by content. Its narrowness is the entire reason it is allowed to exist. A
 * fleet worker is not ours — it is whatever the operator's streams file names.
 * Widening the exemption to cover it would mean morning granting arbitrary
 * third-party code the right to run beside the operator's own keys, and doing
 * it silently, on the grounds that the code failed to start. That trade is not
 * available. A run that cannot happen safely stops and says why.
 *
 * WHY IT IS THREE ANSWERS AND NOT TWO (§38)
 *
 * "The participant cannot read the repo" and "we could not find out whether the
 * participant can read the repo" are different facts, and only the first one
 * justifies stopping an operator's run. A sudo policy that declines the probe,
 * a missing `sudo`, a machine that answers nothing — those are UNKNOWN, and
 * UNKNOWN proceeds with the doubt printed rather than blocking work on a
 * measurement that never happened.
 *
 * @param {string} repo — the repo the streams will be run in
 * @param {{env?: object, resolveUser?: Function, run?: Function}} [opts]
 * @returns {{verdict: "ok"|"unreadable"|"unknown", user: string|null, reason: string|null}}
 */
export function participantCanReadRepo(repo, {
  env = process.env,
  resolveUser = resolveConfiguredParticipantUser,
  run = spawnSync,
} = {}) {
  let user = null;
  try {
    user = resolveUser(env)?.user ?? null;
  } catch (e) {
    return { verdict: "unknown", user: null, reason: `participant user could not be resolved: ${e.message}` };
  }
  // No isolated user: the participant is this process, which is already reading
  // this repo to have got here.
  if (!user) return { verdict: "ok", user: null, reason: null };

  const probe = run("sudo", ["-n", "-u", user, "/bin/test", "-r", repo], { encoding: "utf8" });
  const stderr = String(probe?.stderr || "");
  // sudo declining is sudo's answer, not the filesystem's. `test` says nothing
  // on either outcome, so anything on stderr is the probe failing to run.
  if (probe?.error || probe?.status == null || stderr.trim()) {
    return {
      verdict: "unknown",
      user,
      reason: `could not determine whether '${user}' can read ${repo}`
        + `${stderr.trim() ? ` — ${stderr.trim().split("\n")[0]}` : ""}`,
    };
  }
  if (probe.status === 0) return { verdict: "ok", user, reason: null };
  return {
    verdict: "unreadable",
    user,
    reason: `the participant runs as '${user}', which cannot read ${repo}.\n`
      + "  Every stream would fail to start, and node would report it as `Cannot find module`.\n"
      + `  Either grant '${user}' access to this repo (a path it can traverse — a 0700 home is not one),\n`
      + "  or move the repo somewhere it can reach. `morning doctor` reports this machine's\n"
      + "  isolation state and the CI/demo opt-out that turns it off.\n"
      + "  Not offered here: morning will not exempt your streams' scripts on their behalf.",
  };
}

/**
 * @param {object} opts
 * @param {string} opts.repo
 * @param {string} opts.streamsFile
 * @param {string} [opts.goal]
 * @param {string} [opts.doneWhen]
 * @param {boolean} [opts.cloud=true]
 * @param {string} [opts.failover="script"] — claude-code|cursor|script
 * @param {number} [opts.concurrency=2]
 * @param {boolean} [opts.demo=false] — force script worker even if failover set
 * @param {AbortSignal} [opts.signal] — stops `stwin fleet run` (a claimed fleet's lost lease)
 * @param {Function} [opts.canRead] — the participant-reach probe (tests inject a refusal)
 */
export async function runFleet({
  repo,
  streamsFile,
  goal,
  doneWhen,
  cloud = true,
  failover = "script",
  concurrency = 2,
  demo = false,
  signal = null,
  canRead = participantCanReadRepo,
} = {}) {
  const absStreams = resolve(repo, streamsFile);
  if (!existsSync(absStreams)) {
    return { ok: false, phase: "init", error: `streams file not found: ${absStreams}` };
  }

  const initArgs = ["fleet", "init", "--streams-file", absStreams];
  if (goal) initArgs.push("--goal", goal);
  if (doneWhen) initArgs.push("--done-when", doneWhen);

  const init = stwin(initArgs, { repo });
  if (!init.ok) return { ok: false, phase: "init", error: init.stderr || init.stdout };

  const beforeCount = readLocalEvents(repo).length;
  const fleetGoal = goal || "fleet run";
  const liveFailover = demo ? "script" : (failover || "script");
  const conc = Math.min(Math.max(1, Number(concurrency) || 2), 2);

  const executor = liveFailover === "script" ? "cli://morning-fleet" : `cli://${liveFailover}`;

  /* Asked before the streams run, not after they fail — and before `cloudStart`,
   * so a refused fleet never opens a mission in Mission Control that nothing
   * will ever close (audit F163). `script` failover is the path where the
   * participant is a program named by the operator's streams file, so it is
   * the path that cannot be granted a same-uid exemption on its own say-so.
   * See participantCanReadRepo. */
  if (liveFailover === "script") {
    const reach = canRead(repo);
    if (reach.verdict === "unreadable") {
      console.error(`\n  ✗ fleet refused — ${reach.reason}`);
      return { ok: false, phase: "participant-isolation", error: reach.reason, participant_user: reach.user };
    }
    if (reach.verdict === "unknown") {
      // Printed, not swallowed: a run that goes on to fail deserves to have
      // said in advance which thing it was unable to check.
      console.error(`  ⚠ ${reach.reason} — continuing, and this is a guess, not a check`);
    }
  }

  let missionId = null;
  /** The cloud's answer to our close — reported, never assumed. */
  let closeResult = null;
  const wantCloud = cloud && isLinked();
  if (wantCloud) {
    const remote = await cloudStart({
      goal: fleetGoal,
      repo: resolveRepoIdentity(repo),
      doneWhen,
      executor,
      fleet: true,
      max_streams: conc,
    });
    if (remote.ok && remote.mission_id) {
      missionId = remote.mission_id;
      /* `executor` and the cursor from the start: every return after this
       * point leaves a mission open, and without an executor
       * `flushPendingCloud` refuses its retry for good (audit F163). */
      saveCloudState(repo, {
        mission_id: missionId,
        goal: fleetGoal,
        before_count: beforeCount,
        last_synced_index: beforeCount,
        executor,
        closed: false,
        fleet: true,
        started_at: new Date().toISOString(),
      });
      console.log(`  ☁ Mission Control ← fleet ${missionId}`);
    }
  }

  const runArgs = [
    "fleet", "run",
    "--failover", liveFailover,
    "--concurrency", String(conc),
  ];
  const env = liveFailover === "script" ? { STWIN_FORCE_SCRIPT: "1" } : {};

  /* Asynchronous, not `spawnSync`: a synchronous spawn blocks this process's
   * event loop for the whole fleet, so the lease heartbeat `runClaimedFleet`
   * keeps beside it could never fire (audit F68). */
  const run = await stwinAsync(runArgs, { repo, inherit: true, env, signal });
  const report = stwin(["fleet", "report"], { repo });
  const fleetReport = report.stdout || "";

  if (missionId) {
    const events = readLocalEvents(repo);
    const steps = eventsToSteps(events, beforeCount).map((s) => ({
      ...s,
      payload: {
        ...(s.payload || {}),
        fleet: true,
        ...(s.type === "DecisionQueued" || s.payload?.type === "DecisionQueued"
          ? { needs_founder: true }
          : {}),
      },
    }));
    /* A failed push is a PENDING close, not a stopped fleet (audit F163): the
     * streams ran, and returning here left the mission open with nothing on
     * this machine able to close it. The record is the same one a failed close
     * writes below, and a throw (cloudPost rethrows transport errors) is a
     * failed push. The retry re-pushes from `before_count`. */
    for (let i = 0; i < steps.length; i += 20) {
      const chunk = steps.slice(i, i + 20);
      const pushed = await Promise.resolve()
        .then(() => cloudSteps(missionId, chunk))
        .catch((e) => ({ ok: false, error: String(e?.message || e) }));
      if (!pushed?.ok) {
        const error = pushed?.error || "fleet step sync failed";
        console.error(`  ☁ fleet step sync failed: ${error}`);
        console.error(`  ☁ retry: morning report will resume mission ${missionId}`);
        saveCloudState(repo, {
          mission_id: missionId,
          goal: fleetGoal,
          before_count: beforeCount,
          last_synced_index: beforeCount,
          executor,
          fleet: true,
          closed: false,
          pending_error: error,
          pending_phase: "steps",
          updated_at: new Date().toISOString(),
        });
        return {
          ok: run.ok,
          phase: run.ok ? "COMPLETE" : "FAILED",
          report: fleetReport,
          exit: run.status,
          mission_id: missionId,
          cloud: { ok: false, phase: "steps", error },
        };
      }
    }
    const outcome = inferOutcome(events);
    const snapshot = stwinReportSnapshot(repo);
    // See `decisionsPendingFrom` — `null` means "we could not tell", never 0.
    const decisionsPending = decisionsPendingFrom(report);
    if (decisionsPending === null) {
      console.error(
        `  ☁ could not read pending decisions from \`stwin fleet report\``
        + ` (exit ${report.status}) — reporting unknown, not zero`,
      );
    }
    const closed = await Promise.resolve().then(() => cloudClose(missionId, {
      ...outcome,
      passed: snapshot?.passed ?? outcome.passed,
      status: snapshot?.status ?? outcome.status,
      summary: (snapshot?.summary || fleetReport).slice(0, 4000),
      runtime_snapshot: {
        ...(snapshot || {}),
        fleet: true,
        decisions_pending: decisionsPending,
      },
      executor,
    })).catch((e) => ({ ok: false, error: String(e?.message || e) })); // a throw is a close we did not get

    /**
     * A close we did not get is not a close.
     *
     * This call's result was discarded and `closed: true` was written
     * unconditionally. `flushPendingCloud` then skips the mission forever —
     * `if (!prior?.mission_id || prior.closed) return {skipped: true, reason:
     * "nothing pending"}` (run.js) — so a 403, a 5xx or a timeout left the
     * mission open in Mission Control, recorded locally as closed, with the
     * one mechanism built to retry it switched off by the same write. The
     * retry path exists and is careful; this call site was the one that did not
     * present it. `runMission` has always done this correctly (pending_error /
     * pending_phase / closed:false); the fleet path simply never did.
     *
     * `executor` and `last_synced_index` go in the record too: without an
     * executor `flushPendingCloud` refuses the retry outright ("pending close
     * missing executor"), so persisting `closed:false` without them would swap
     * a silent lie for a permanent refusal.
     */
    saveCloudState(repo, {
      mission_id: missionId,
      goal: fleetGoal,
      before_count: beforeCount,
      last_synced_index: events.length,
      executor,
      fleet: true,
      closed: Boolean(closed?.ok),
      ...(closed?.ok
        ? { status: closed.status, closed_at: new Date().toISOString() }
        : {
            pending_error: closed?.error || "fleet close failed",
            pending_phase: "close",
            updated_at: new Date().toISOString(),
          }),
    });
    if (!closed?.ok) {
      console.error(`  ☁ fleet close failed: ${closed?.error || "unknown"}`);
      console.error(`  ☁ retry: morning report will resume mission ${missionId}`);
    }
    closeResult = closed;
  }

  return {
    ok: run.ok,
    phase: run.ok ? "COMPLETE" : "FAILED",
    report: fleetReport,
    exit: run.status,
    mission_id: missionId,
    ...(closeResult ? { cloud: closeResult } : {}),
  };
}

export async function morningFleetReport(repo) {
  const r = stwin(["fleet", "report"], { repo, inherit: true });
  return { ok: r.ok, exit: r.status, stdout: r.stdout };
}
