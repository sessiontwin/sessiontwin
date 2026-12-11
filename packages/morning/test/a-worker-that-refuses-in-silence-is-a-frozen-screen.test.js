/**
 * A REFUSAL NOBODY CAN READ IS THE SAME OUTAGE AS NO REFUSAL AT ALL.
 *
 * Three measured silences, each of which made a broken machine look like a
 * working one — or like a screen that had simply stopped:
 *
 *  1. `startWatch` spawned the worker with `stdio: "ignore"`. Everything the
 *     watch ever said about itself went to /dev/null. When it then failed
 *     `doctor()`, nothing anywhere named the check.
 *
 *  2. A failed `doctor()` returned before `cloudPending`, so no `environments`
 *     row was written and `worker_online` stayed false forever. Correct — a
 *     machine that fails doctor must not claim work — but the founder saw a
 *     bounce back to /onboarding/setup and not one sentence. On a fresh Mac
 *     the dominant cause is Participant isolation, whose remedy needs admin
 *     rights, which is exactly the thing the user has to be told.
 *
 *  3. The server has always answered `repo_mismatched_count` /
 *     `repo_mismatched` beside `count`. The caller dropped both, so a watch
 *     pointed at the wrong tree returned `{ok: true, empty: true}` every
 *     fifteen seconds, forever: a success with zero work, indefinitely. The
 *     fix that followed swung the other way (`ok: false`, phase
 *     "repo_mismatch") and, MEASURED LIVE 2026-09-03, turned a worker with
 *     nothing of its own queued — but sitting behind another repository's
 *     backlog — into 601 consecutive "failed cycles" in `morning doctor`.
 *     Another repository's queue is not this worker's failure; see
 *     "another repository's queue is not this worker's failure" below.
 *
 * THE DISTINGUISHING OBSERVABLES (not "did it fail"):
 *
 *   1 — the fake spawner WRITES THROUGH the descriptor it was handed, and the
 *       bytes are found in the log file afterwards. Under `stdio: "ignore"`
 *       there is no descriptor to write through and no file to read.
 *   2 — a recorded failure that NAMES the check and carries its remedy, served
 *       on the /health the browser already polls — paired with proof that the
 *       gate did not move: the queue was never asked anything.
 *   3 — `ok: false` with both repository names, versus the control (same
 *       server, no mismatch) which is still `{ok: true, empty: true}` and
 *       which WITHDRAWS the record. A guard that never clears would replace
 *       one fiction with its mirror image.
 *
 * Nothing here spawns a real watch: `spawnFn` is injected, and the only long
 * lived thing in the file is a loopback http server the test closes.
 */
import { it, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  writeSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  startCompanionServer,
  startWatch,
  companionWatchLogPath,
  watchStatusPath,
  watchNotePath,
  recordWatchFailure,
  readWatchFailure,
  clearWatchFailure,
  readWatchNote,
  tildePath,
  COMPANION_PORT,
} from "../lib/companion.js";
import { watchOnce } from "../lib/watch.js";

/**
 * One port per companion instance. undici pools loopback sockets, so reusing a
 * port across a closed server makes the NEXT fetch fail on a dead pooled
 * connection — a harness artefact that would read as a broken /health.
 */
let portSeq = 0;
const nextPort = () => COMPANION_PORT + 61 + (portSeq += 1);

let home;
let repo;
let savedHome;
let savedPath;
let savedAllowSameUid;
let savedStore;
let cloud;
let apiBase;
/** Every action the fake cloud was asked for. The harness assertion (rule 5). */
let asked = [];
/** What the fake cloud answers `pending` with, per test. */
let pendingBody = { ok: true, count: 0, missions: [] };

function link() {
  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, ".morning", "cloud.json"),
    `${JSON.stringify({
      workspace_id: "ws-silent",
      api_base: apiBase,
      credential_store: "file",
    })}\n`,
    { mode: 0o600 },
  );
  writeFileSync(join(home, ".morning", "cli.token.ws-silent"), "stwin_silent\n", { mode: 0o600 });
}

async function withCompanion(fn) {
  const port = nextPort();
  const server = await startCompanionServer({ port, repo, onLog: () => {} });
  try {
    return await fn(port);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r()));
  }
}

/** @param {number} port @param {string} [origin] */
async function health(port, origin) {
  const res = await fetch(`http://127.0.0.1:${port}/health`, {
    headers: origin ? { Origin: origin } : {},
  });
  assert.equal(res.status, 200, "harness failure — /health did not answer");
  return res.json();
}

before(async () => {
  savedHome = process.env.HOME;
  savedPath = process.env.PATH;
  savedAllowSameUid = process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT;
  savedStore = process.env.MORNING_CREDENTIAL_STORE;
  home = mkdtempSync(join(tmpdir(), "morning-silent-watch-home-"));
  repo = mkdtempSync(join(tmpdir(), "morning-silent-watch-repo-"));
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  // Doctor gates every cycle on an agent CLI being on PATH. This file used to
  // borrow the author's own `claude`; on a machine without one (a CI runner)
  // eleven tests below failed at doctor for a reason none of them is about.
  // Its own stub makes "PATH intact — doctor passes" true wherever it runs.
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "claude"), "#!/bin/sh\necho 1.0.0\n");
  chmodSync(join(bin, "claude"), 0o755);
  process.env.PATH = `${bin}:${savedPath}`;
  // Doctor must be able to PASS for the repo-mismatch half of this file; the
  // doctor-failure half strips PATH deliberately and restores it.
  process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT = "1";

  cloud = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* recorded as unknown */ }
      asked.push(String(body.action || req.url || "unknown"));
      const out = body.action === "pending" ? pendingBody : { ok: true };
      const payload = JSON.stringify(out);
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  await new Promise((r) => cloud.listen(0, "127.0.0.1", r));
  apiBase = `http://127.0.0.1:${cloud.address().port}/api/functions`;
  link();
});

after(async () => {
  cloud?.closeAllConnections?.();
  await new Promise((r) => (cloud ? cloud.close(r) : r()));
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  process.env.PATH = savedPath;
  if (savedAllowSameUid === undefined) delete process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT;
  else process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT = savedAllowSameUid;
  if (savedStore === undefined) delete process.env.MORNING_CREDENTIAL_STORE;
  else process.env.MORNING_CREDENTIAL_STORE = savedStore;
  rmSync(home, { recursive: true, force: true });
  rmSync(repo, { recursive: true, force: true });
});

beforeEach(() => {
  asked = [];
  pendingBody = { ok: true, count: 0, missions: [] };
  rmSync(watchStatusPath(repo), { force: true });
  rmSync(watchNotePath(repo), { force: true });
  rmSync(companionWatchLogPath(repo), { force: true });
});

/* ───────────────────────── 1. the child's own voice ───────────────────────── */

describe("the watch's own diagnosis survives being spawned", () => {
  it("its output lands in a file a human can open — not /dev/null", () => {
    const seen = [];
    const spawnFn = (bin, args, opts) => {
      /* Write THROUGH the descriptor the companion handed us, while it is still
       * open. This is the whole observable: under `stdio: "ignore"` there is no
       * descriptor here and no file to read afterwards. */
      if (Array.isArray(opts.stdio) && typeof opts.stdio[1] === "number") {
        writeSync(opts.stdio[1], "☁ watch cycle failed (doctor): Participant isolation\n");
      }
      seen.push({ bin, args, opts });
      return { pid: 4242, unref() {} };
    };

    const started = startWatch(repo, { spawnFn });

    assert.equal(seen.length, 1, "harness failure — the companion spawned nothing");
    const { stdio } = seen[0].opts;
    assert.notEqual(stdio, "ignore", "stdio:\"ignore\" throws away the only diagnosis the watch has");
    assert.ok(Array.isArray(stdio), "the child needs real descriptors to write to");
    assert.equal(typeof stdio[1], "number");
    assert.equal(stdio[1], stdio[2], "one file, both streams, in order — as launchd does it");

    assert.equal(started.pid, 4242);
    assert.equal(started.log_error, null);
    assert.equal(started.log, companionWatchLogPath(repo), "the log path is stable and per-repo");
    assert.ok(started.log.startsWith(join(home, ".morning")), "the log lives under the morning state dir");
    assert.ok(existsSync(started.log), "no log file — the child's output went nowhere");
    assert.match(
      readFileSync(started.log, "utf8"),
      /Participant isolation/,
      "the bytes the child wrote are not in the log",
    );
  });

  it("CONTROL — the same harness sees nothing when the child writes nothing", () => {
    const spawnFn = () => ({ pid: 7, unref() {} });
    const started = startWatch(repo, { spawnFn });
    assert.ok(existsSync(started.log), "the log is opened whether or not the child speaks");
    assert.equal(readFileSync(started.log, "utf8"), "", "a silent child must not produce content");
  });

  it("/health names the log path so a human can find it", async () => {
    startWatch(repo, { spawnFn: () => ({ pid: 9, unref() {} }) });
    await withCompanion(async (port) => {
      const local = await health(port);
      assert.equal(local.watch.log, companionWatchLogPath(repo), "curl gets the absolute path");
      assert.equal(local.watch.log_present, true);
      assert.equal(local.watch.status_file, watchStatusPath(repo));

      const browser = await health(port, "https://sessiontwin.ai");
      assert.equal(browser.watch.log, tildePath(companionWatchLogPath(repo), home));
      assert.match(browser.watch.log, /^~\/\.morning\/watch\//, "findable, without the account name");
      assert.equal(browser.watch.log.includes(home), false, "the home path must not travel to a page");
    });
  });

  it("no failure recorded is reported as absent, never as health", async () => {
    await withCompanion(async (port) => {
      const h = await health(port);
      assert.equal(h.watch.last_failure, null);
      assert.equal(h.watch.log_present, false, "a companion that spawned nothing has no log, and says so");
    });
  });
});

/* ──────────────────── 2. a doctor refusal that can be read ──────────────────── */

describe("a machine that fails doctor says why, and still claims nothing", () => {
  it("records the failing check and its remedy, and serves both on /health", async () => {
    const noTools = join(home, "no-tools");
    mkdirSync(noTools, { recursive: true });
    let r;
    const restore = process.env.PATH;
    process.env.PATH = noTools; // git is not here — a deterministic doctor failure
    try {
      r = await watchOnce({ repo });
    } finally {
      process.env.PATH = restore;
    }

    assert.equal(r.ok, false);
    assert.equal(r.phase, "doctor");
    assert.match(r.error, /^git:/, "the cycle still names the first required check");

    const rec = readWatchFailure(repo);
    assert.ok(rec, "the refusal was recorded nowhere — this is the bounce with no sentence");
    assert.equal(rec.ok, false);
    assert.equal(rec.phase, "doctor");
    assert.match(rec.error, /^git:/);
    assert.equal(rec.blocked.missing, "git");
    assert.match(rec.blocked.do, /PATH/, "a refusal without a way out is a dead end");
    assert.ok(Date.parse(rec.at) > 0, "an undated verdict cannot be aged");

    /* THE GATE DID NOT MOVE. A machine that fails doctor must not claim work,
     * and must not even ask: the queue was never contacted on this cycle. */
    assert.deepEqual(asked, [], "a machine that fails doctor must not poll or claim");

    await withCompanion(async (port) => {
      const h = await health(port, "https://sessiontwin.ai");
      assert.equal(h.watch.last_failure.phase, "doctor");
      assert.match(h.watch.last_failure.error, /^git:/);
      assert.match(h.watch.last_failure.blocked.do, /PATH/);
    });
  });

  it("a doctor that passes withdraws its own refusal and no other", async () => {
    recordWatchFailure(repo, {
      phase: "doctor",
      error: "git: install git",
      blocked: { missing: "git", why: "install git", do: "…" },
    });
    await watchOnce({ repo }); // PATH intact — doctor passes, queue answers empty
    assert.equal(readWatchFailure(repo), null, "a fixed machine must stop showing a stale refusal");
    assert.ok(asked.includes("pending"), "harness failure — the cycle never reached the queue");
  });

  it("a passing doctor must not erase a repo mismatch that is still true", () => {
    recordWatchFailure(repo, { phase: "repo_mismatch", error: "repo mismatch: …" });
    assert.equal(clearWatchFailure(repo, "doctor"), false);
    assert.equal(readWatchFailure(repo).phase, "repo_mismatch", "the other fiction, mirrored");
    assert.equal(clearWatchFailure(repo, "repo_mismatch"), true);
    assert.equal(readWatchFailure(repo), null);
  });
});

/*
 * ───────────────── 3. finding nothing because the repo is wrong ─────────────────
 *
 * MEASURED LIVE 2026-09-03, and reversed here on purpose.
 *
 * A worker started with `morning watch --repo <sindresorhus/slugify clone>`
 * claimed the one mission it had and then, on every cycle after, printed:
 *
 *   ✗ repo_mismatch: repo mismatch: this watch is on sindresorhus/slugify, but
 *     4 queued mission(s) are registered to sessiontwin/sessiontwin —
 *     nothing here will ever …
 *   ☁ watch cycle failed (repo_mismatch): …
 *
 * The message was true. The verdict — `ok: false`, a "failed cycle" — was
 * not: another repository's queue is not THIS worker's failure, and reading
 * it as one turned a healthy worker into `morning doctor`'s "601 consecutive
 * cycle(s) failed". These tests assert the corrected contract: a repo
 * mismatch with nothing of this worker's own to do is `ok: true`, phase
 * `idle_other_repos` — still named, still carrying both repositories, but no
 * longer a failure a founder has to chase.
 */

describe("another repository's queue is not this worker's failure", () => {
  it("names what this machine has and what the queue is registered to — and it is a SUCCESS", async () => {
    pendingBody = {
      ok: true,
      count: 0,
      missions: [],
      repo_mismatched_count: 3,
      repo_mismatched: [
        { mission_id: "m-1", mission_repo: "acme/ledger", machine_repo: basename(repo) },
        { mission_id: "m-2", mission_repo: "acme/ledger", machine_repo: basename(repo) },
      ],
    };

    const r = await watchOnce({ repo });

    assert.ok(asked.includes("pending"), "harness failure — the queue was never polled");
    assert.equal(r.ok, true, "another repository's backlog is not this worker's failure");
    assert.equal(r.empty, true, "nothing was claimed — this cycle is idle, like any other idle cycle");
    assert.equal(r.phase, "idle_other_repos", "named, so a founder can still tell WHY it is idle");
    assert.match(r.error, /acme\/ledger/, "the registered repository is unnamed");
    assert.match(r.error, new RegExp(basename(repo)), "the machine's own repository is unnamed");
    assert.equal(r.repo_mismatch.count, 3);
    assert.equal(r.repo_mismatch.machine_repo, basename(repo));
    assert.deepEqual(r.repo_mismatch.registered_repos, ["acme/ledger"]);
    assert.match(r.note.do, /acme\/ledger/, "the diagnostic text survives — it just stops being a failure");

    // NOT recorded as a failure — recordWatchFailure/readWatchFailure's whole
    // contract is `ok === false`, and this cycle is not one.
    assert.equal(readWatchFailure(repo), null, "an idle cycle must never masquerade as a recorded refusal");

    const note = readWatchNote(repo);
    assert.ok(note, "the diagnosis still has to reach somewhere a founder can read it");
    assert.equal(note.ok, true);
    assert.equal(note.phase, "idle_other_repos");
    assert.match(note.error, /acme\/ledger/);

    await withCompanion(async (port) => {
      const h = await health(port, "https://sessiontwin.ai");
      assert.equal(h.watch.last_failure, null, "must not read as a health problem");
      assert.equal(h.watch.last_note.phase, "idle_other_repos");
      assert.match(h.watch.last_note.error, /acme\/ledger/);
      assert.equal(h.watch.last_note.repo_mismatch.count, 3);
    });
  });

  it("§38 — a count with no named repository does not invent one", async () => {
    pendingBody = { ok: true, count: 0, missions: [], repo_mismatched_count: 2 };
    const r = await watchOnce({ repo });
    assert.equal(r.ok, true);
    assert.equal(r.phase, "idle_other_repos");
    assert.deepEqual(r.repo_mismatch.registered_repos, []);
    assert.match(r.error, /did not name/, "an unnamed repository must stay unnamed");
  });

  it("CONTROL — the same poll with no mismatch is still an honest empty, and clears both records", async () => {
    recordWatchFailure(repo, { phase: "repo_mismatch", error: "repo mismatch: stale" });
    const { recordWatchNote } = await import("../lib/companion.js");
    recordWatchNote(repo, { phase: "idle_other_repos", error: "stale note" });
    pendingBody = { ok: true, count: 0, missions: [], repo_mismatched_count: 0 };

    const r = await watchOnce({ repo });

    assert.deepEqual(r, { ok: true, empty: true }, "a genuinely quiet queue must not be dressed as a failure");
    assert.equal(readWatchFailure(repo), null, "a mismatch that is no longer true must be withdrawn");
    assert.equal(readWatchNote(repo), null, "a note that is no longer true must be withdrawn too");
  });

  it("CONTROL — a server that sends the fields at all is what makes this reachable", async () => {
    pendingBody = { ok: true, count: 0, missions: [] }; // pre-fix server shape
    const r = await watchOnce({ repo });
    assert.deepEqual(r, { ok: true, empty: true });
  });

  it("a passing doctor must not erase a repo mismatch NOTE that is still true", () => {
    // Same rule as clearWatchFailure's sibling test above, mirrored onto the
    // note store — a doctor pass must withdraw only ITS OWN prior record.
    recordWatchFailure(repo, { phase: "doctor", error: "git: install git" });
    return import("../lib/companion.js").then(({ recordWatchNote, clearWatchNote }) => {
      recordWatchNote(repo, { phase: "idle_other_repos", error: "…" });
      assert.equal(clearWatchNote(repo, "doctor"), false);
      assert.equal(readWatchNote(repo).phase, "idle_other_repos");
      assert.equal(clearWatchNote(repo, "idle_other_repos"), true);
      assert.equal(readWatchNote(repo), null);
    });
  });
});

/* ───── 4. the wiring: a real cycle count, a real heartbeat, a real log ───── */

describe("state (b) reaches the heartbeat and the consecutive-failure count honestly", () => {
  it("REQUIREMENT 1 — idle-because-other-repos is a SUCCESS and resets consecutive_errors", async () => {
    const { watchLoop, readWatchHeartbeat } = await import("../lib/watch.js?t=repo-mismatch-wire-1");
    // Cycle 1: a GENUINE failure (the claim/pending call itself errors).
    pendingBody = { ok: false, error: "cloud exploded", status: 500 };
    const results = [];
    const ac = new AbortController();
    let clock = Date.now();
    const prevErr = console.error;
    console.error = () => {};
    try {
      await watchLoop({
        repo,
        intervalMs: 1_000,
        signal: ac.signal,
        now: () => clock,
        sleepFn: async () => { clock += 1_000; },
        rotateLog: () => ({ rotated: false }),
        managementTick: async () => ({ state: "not_stale" }),
        onResult: (r) => {
          results.push(r);
          if (results.length === 1) {
            // Cycle 2: nothing of THIS worker's own, but another repo is queued.
            pendingBody = {
              ok: true,
              count: 0,
              missions: [],
              repo_mismatched_count: 4,
              repo_mismatched: [{ mission_id: "m-1", mission_repo: "acme/ledger" }],
            };
          } else {
            ac.abort();
          }
        },
      });
    } finally {
      console.error = prevErr;
    }

    assert.equal(results.length, 2, "harness failure — the loop did not run both cycles");
    assert.equal(results[0].ok, false, "precondition: cycle 1 really is a genuine failure");
    assert.equal(results[1].ok, true, "cycle 2 must read as a success");
    assert.equal(results[1].phase, "idle_other_repos");

    const beat = readWatchHeartbeat(repo);
    assert.equal(beat.ok, true, "the heartbeat's ok must follow the successful cycle");
    assert.equal(beat.phase, "idle_other_repos");
    assert.equal(
      beat.consecutive_errors,
      0,
      "one success — even an idle one — must reset the count a failing cycle raised",
    );
  });

  it("REQUIREMENT 3 — a genuine failure (the claim call errors) DOES increment", async () => {
    const { watchLoop, readWatchHeartbeat } = await import("../lib/watch.js?t=repo-mismatch-wire-2");
    pendingBody = { ok: false, error: "cloud exploded", status: 500 };
    const results = [];
    const ac = new AbortController();
    let clock = Date.now();
    const prevErr = console.error;
    console.error = () => {};
    try {
      await watchLoop({
        repo,
        intervalMs: 1_000,
        signal: ac.signal,
        now: () => clock,
        sleepFn: async () => { clock += 1_000; },
        rotateLog: () => ({ rotated: false }),
        managementTick: async () => ({ state: "not_stale" }),
        onResult: (r) => {
          results.push(r);
          if (results.length >= 2) ac.abort();
          // pendingBody stays a genuine failure for both cycles.
        },
      });
    } finally {
      console.error = prevErr;
    }

    assert.equal(results.length, 2);
    assert.equal(results[0].ok, false);
    assert.equal(results[1].ok, false);
    const beat = readWatchHeartbeat(repo);
    assert.equal(beat.ok, false);
    assert.equal(beat.consecutive_errors, 2, "two real failures in a row must read as two");
  });

  it("REQUIREMENT 2 — the informational line names the set of other repos ONCE, not every cycle", async () => {
    /* THE RULE CHOSEN: announce again when the SET of registered repos
     * changes, not on a wobbling mission count. A founder who is told "acme
     * has work" does not need to be told again fifteen seconds later that
     * acme still has work — the fact has not changed. A DIFFERENT repo
     * entering or leaving that set is news, and gets its own line. This is
     * `repoMismatchNoticeSeen` in watch.js, keyed by repo and compared by the
     * sorted registered-repo set. */
    const { watchLoop } = await import("../lib/watch.js?t=repo-mismatch-wire-3");
    const mismatchBody = (repos) => ({
      ok: true,
      count: 0,
      missions: [],
      repo_mismatched_count: repos.length,
      repo_mismatched: repos.map((mission_repo, i) => ({ mission_id: `m-${i}`, mission_repo })),
    });
    pendingBody = mismatchBody(["acme/ledger"]);
    const results = [];
    const lines = [];
    const ac = new AbortController();
    let clock = Date.now();
    const prevErr = console.error;
    console.error = (...a) => lines.push(a.join(" "));
    try {
      await watchLoop({
        repo,
        intervalMs: 1_000,
        signal: ac.signal,
        now: () => clock,
        sleepFn: async () => { clock += 1_000; },
        rotateLog: () => ({ rotated: false }),
        managementTick: async () => ({ state: "not_stale" }),
        onResult: (r) => {
          results.push(r);
          if (results.length === 1) {
            // Cycle 2: SAME set — must not be re-announced.
            pendingBody = mismatchBody(["acme/ledger"]);
          } else if (results.length === 2) {
            // Cycle 3: a DIFFERENT set — must be announced again.
            pendingBody = mismatchBody(["acme/ledger", "beta/app"]);
          } else {
            ac.abort();
          }
        },
      });
    } finally {
      console.error = prevErr;
    }

    assert.equal(results.length, 3, "harness failure — three cycles did not run");
    assert.deepEqual(
      results.map((r) => r.informational),
      [true, false, true],
      "first sighting of a set: announced; the same set again: not; a changed set: announced again",
    );
    const idleLines = lines.filter((l) => l.includes("informational, not a failure"));
    assert.equal(idleLines.length, 2, `expected exactly 2 printed notices, got ${idleLines.length}:\n${lines.join("\n")}`);
    assert.match(idleLines[0], /acme\/ledger/);
    assert.match(idleLines[1], /acme\/ledger, beta\/app|beta\/app, acme\/ledger/);
  });
});

/* ─────────── 4. THIS repo's mission that THIS worker cannot claim ─────────── */

/**
 * FOUND 2026-10-01 (sessiontwin supabase/test/a-mission-this-worker-cannot-
 * claim-is-named-to-it.test.mjs). The server's `pending` reply used to have no
 * slot for a mission registered to THIS repository that this worker still
 * cannot claim — pinned to another worker's environment, or needing a `cli://`
 * tool this machine did not declare. It answered `count: 0,
 * repo_mismatched_count: 0`, the reply for an empty queue, and this loop
 * printed nothing, every fifteen seconds, while the mission waited on it.
 *
 * The server now sends `unclaimable_here_count` / `unclaimable_here` with the
 * claim seam's own refusal. This half asserts the worker SAYS it: a phase of
 * its own, the reason verbatim, the note a founder's screen reads — and, like
 * `idle_other_repos`, ok: true. A mission waiting on a tool this machine lacks
 * is information about the fleet, not a failure of this cycle; doctor must not
 * turn amber for it, but nobody may be left to guess either.
 */
describe("a mission for this repo that this worker cannot claim is named, not silent", () => {
  const unclaimableBody = (rows) => ({
    ok: true,
    count: 0,
    missions: [],
    repo_mismatched_count: 0,
    unclaimable_here_count: rows.length,
    unclaimable_here: rows,
  });

  it("phase idle_unclaimable_here, the reason verbatim, ok: true, and the note reaches /health", async () => {
    pendingBody = unclaimableBody([
      { mission_id: "m-codex", executor: "cli://codex",
        reason: "executor mismatch — mission needs cli://codex; worker tools: cli://claude-code" },
    ]);
    const r = await watchOnce({ repo });
    assert.ok(asked.includes("pending"), "harness failure — the queue was never polled");
    assert.equal(r.ok, true, "a mission another tool must run is not this cycle's failure");
    assert.equal(r.empty, true);
    assert.equal(r.phase, "idle_unclaimable_here", "the silent case — this is the defect if it reads `undefined`");
    assert.match(r.error, /cli:\/\/codex/, "the refusal the claim seam would give is not named");
    assert.equal(r.unclaimable_here.count, 1);
    assert.deepEqual(r.unclaimable_here.mission_ids, ["m-codex"]);
    assert.equal(readWatchFailure(repo), null, "must not be recorded as a refusal");
    const note = readWatchNote(repo);
    assert.ok(note, "the diagnosis has to reach somewhere a founder can read it");
    assert.equal(note.phase, "idle_unclaimable_here");
    assert.match(note.note.why, /cli:\/\/codex/);
    await withCompanion(async (port) => {
      const h = await health(port, "https://sessiontwin.ai");
      assert.equal(h.watch.last_failure, null);
      assert.equal(h.watch.last_note.phase, "idle_unclaimable_here");
    });
  });

  it("§38 — a count with no rows says the server named no reason, and invents none", async () => {
    pendingBody = unclaimableBody([]);
    pendingBody.unclaimable_here_count = 2;
    const r = await watchOnce({ repo });
    assert.equal(r.phase, "idle_unclaimable_here");
    assert.match(r.error, /2 mission/);
    assert.match(r.error, /the server did not name/);
  });

  it("an empty queue afterwards withdraws the note — it is no longer true", async () => {
    pendingBody = unclaimableBody([{ mission_id: "m-pin", reason: "executor environment mismatch — this mission is assigned to another worker" }]);
    await watchOnce({ repo });
    assert.equal(readWatchNote(repo)?.phase, "idle_unclaimable_here");
    pendingBody = { ok: true, count: 0, missions: [], repo_mismatched_count: 0, unclaimable_here_count: 0 };
    const r = await watchOnce({ repo });
    assert.equal(r.ok, true);
    assert.equal(readWatchNote(repo), null, "a withdrawn fact left on the screen is a second silence");
  });

  it("an older server that sends no unclaimable fields reads exactly as before", async () => {
    pendingBody = { ok: true, count: 0, missions: [] };
    const r = await watchOnce({ repo });
    assert.equal(r.ok, true);
    assert.notEqual(r.phase, "idle_unclaimable_here");
  });
});
