/**
 * A real morning worker process that dies by SIGKILL at an exact wire point.
 *
 * §14 crash tests must reproduce the crash, not describe it. This process runs
 * the production code paths (watchOnce / runMission / flushPendingCloud /
 * saveCloudState) against a real HTTP fake cloud, and `kill -9`s itself from
 * inside the fetch boundary — so there is no unwinding, no finally, no flush,
 * exactly like a laptop lid closing mid-claim.
 *
 * Crash points are addressed as `<before|after>:<action>[#occurrence]`:
 *   before:claim#1  → the claim request is never sent
 *   after:claim#1   → the cloud committed the lease; we die before recording it
 *   before:claim#2  → local record written; the confirm is never sent
 *   after:release#1 → the cloud dropped the lease; we die before clearing local
 *   after:close#1   → the cloud closed the mission; we die before marking closed
 *
 * env:
 *   CRASH_HOME    isolated $HOME (claims + cloud.json live here)
 *   CRASH_REPO    repo dir
 *   CRASH_API     fake cloud api_base
 *   CRASH_AT      SIGKILL point (see above)
 *   EXIT_AT       clean exit(0) point — truncates a leg we do not want to run
 *   CRASH_MODE    watch-once | flush | state-loop
 */
import { writeSync } from "node:fs";

const {
  CRASH_HOME,
  CRASH_REPO: repo,
  CRASH_API,
  CRASH_WS = "ws-crash",
  CRASH_TOKEN = "stwin_crash_test",
  CRASH_AT = "",
  EXIT_AT = "",
  CRASH_MODE = "watch-once",
} = process.env;

process.env.HOME = CRASH_HOME;
process.env.MORNING_CREDENTIAL_STORE = "file"; // never touch the operator keychain
process.env.MORNING_ALLOW_OS_CLAIMS = "1";
process.env.NO_COLOR = "1";

function emit(obj) {
  // writeSync: unbuffered, so the trace survives a SIGKILL on the next line.
  writeSync(1, `##${JSON.stringify(obj)}\n`);
}

function matches(spec, actual) {
  if (!spec) return false;
  if (spec === actual) return true;
  return !spec.includes("#") && actual.startsWith(`${spec}#`);
}

function trip(point) {
  if (matches(CRASH_AT, point)) {
    emit({ crash: point });
    // Real kill -9: no cleanup handlers, no buffered writes, no unwinding.
    process.kill(process.pid, "SIGKILL");
  }
  if (matches(EXIT_AT, point)) {
    emit({ stop: point });
    process.exit(0);
  }
}

const counts = new Map();
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  let action = "unknown";
  try { action = JSON.parse(init?.body || "{}").action || "unknown"; } catch { /* keep */ }
  const n = (counts.get(action) || 0) + 1;
  counts.set(action, n);
  const point = `${action}#${n}`;
  trip(`before:${point}`);
  const res = await realFetch(url, init);
  emit({ wire: point, status: res.status });
  // The cloud has committed by now; the caller has not seen the answer yet.
  trip(`after:${point}`);
  return res;
};

const { saveCloudConfig } = await import("../../lib/cloud.js");
saveCloudConfig({ workspace_id: CRASH_WS, api_base: CRASH_API, token: CRASH_TOKEN });

try {
  if (CRASH_MODE === "watch-once") {
    const { watchOnce } = await import("../../lib/watch.js");
    const r = await watchOnce({ repo, demo: true, cloud: true });
    emit({ result: r });
  } else if (CRASH_MODE === "flush") {
    const { flushPendingCloud } = await import("../../lib/run.js");
    const r = await flushPendingCloud(repo);
    emit({ result: r });
  } else if (CRASH_MODE === "state-loop") {
    const { saveCloudState } = await import("../../lib/run.js");
    emit({ ready: true });
    for (;;) {
      saveCloudState(repo, {
        mission_id: "m-atomic",
        claimed: true,
        claim_token: "morning:host:atomic-loop",
        closed: false,
        goal: "atomic write under kill -9",
        last_synced_index: 3,
      });
    }
  } else if (CRASH_MODE === "lock-hold") {
    const { acquireWatchLock } = await import("../../lib/watch.js");
    const got = acquireWatchLock(repo);
    if (!got.ok) throw new Error(`lock holder could not acquire: ${got.error}`);
    emit({ held: true, pid: process.pid });
    setInterval(() => {}, 1000); // stay alive until the test kills us
    await new Promise(() => {});
  } else if (CRASH_MODE === "abort-mid-run") {
    // A cancel that arrives while the mission is running — the operator closing
    // the lid, or `morning watch` taking SIGINT. Real AbortSignal, real timer,
    // through the same path bin/morning.js wires to the signal handler.
    const { watchOnce } = await import("../../lib/watch.js");
    const ac = new AbortController();
    const after = Number(process.env.ABORT_AFTER_MS || 1500);
    setTimeout(() => {
      emit({ aborting: after });
      ac.abort();
    }, after).unref?.();
    const r = await watchOnce({ repo, demo: true, cloud: true, signal: ac.signal });
    emit({ result: r });
  } else if (CRASH_MODE === "lock-try") {
    const { acquireWatchLock, releaseWatchLock } = await import("../../lib/watch.js");
    const got = acquireWatchLock(repo);
    emit({ result: got });
    if (got.ok) releaseWatchLock(repo);
  } else {
    throw new Error(`unknown CRASH_MODE ${CRASH_MODE}`);
  }
} catch (e) {
  emit({ error: e?.message || String(e) });
  process.exit(3);
}
process.exit(0);
