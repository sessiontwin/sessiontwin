/**
 * One ledger, one mission.
 *
 * OBSERVED IN PRODUCTION, 2026-08-11, first live founder→cloud→machine run.
 * `.stwin/events.jsonl` after `morning watch` claimed a real mission:
 *
 *   1 MissionCreated       {"id":"mi_MSNQD83L","goal":"a real goal"}
 *   2 MissionPhaseChanged  DRAFT → PLANNED
 *   3 LeaseAcquired        {"participant":"script","fencingToken":1}
 *   4 ComprehensionGateResult
 *   5 MissionPhaseChanged  PLANNED → EXECUTING
 *   6 MissionCreated       {"id":"mi_MSNQC7DC","goal":"src/command.js still …"}
 *   7 MissionPhaseChanged  DRAFT → PLANNED
 *   ✗ this process holds lease generation 1; the mission is on 1
 *
 * Two missions in one ledger. The seq-8 refusal is correct and useless: by then
 * every event in the file is about to be pushed to Mission Control as ONE
 * mission's evidence, so one mission would be graded on the other's work — the
 * §19 failure ("an agent's claim of success must never become proof of success")
 * that `ensureStarted` already exists to prevent.
 *
 * WHY THE EXISTING GUARD DID NOT SEE IT. It compares this mission against what
 * the ledger already holds. That is a check a writer runs on itself, and two
 * writers that both read an empty ledger both pass it. `stwin start`'s own
 * check (bin/stwin.js:568) has the same shape and is separated from its
 * `MissionCreated` append by two config reads and two validations.
 *
 * HOW THE WINDOW IS OPENED HERE, deterministically and with no sleep-and-hope.
 * `stwin.policy.json` is replaced by a FIFO before lane B starts. B passes the
 * empty-ledger check and then blocks in `open(2)` on that FIFO — proven, not
 * assumed: `O_WRONLY|O_NONBLOCK` on a FIFO fails with ENXIO until a reader is
 * attached, so the writer's success IS the signal that B is inside the window.
 * The FIFO is then moved aside, a real policy file put back, lane A run to
 * completion, and only then is B fed. Rule 4: the ordering is a fact.
 *
 * THE DISTINGUISHING OBSERVABLE is the number of `MissionCreated` events in
 * `.stwin/events.jsonl` — 2 broken, 1 healthy — together with the loser being
 * refused *before* it writes rather than by a stale-fencing-token error after.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, renameSync,
  openSync, closeSync, writeSync, existsSync, constants as C,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const RUN_JS = join(ROOT, "lib", "run.js");

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

/** A git repo with a contract and a policy — the state `morning run` starts from. */
function seedRepo(prefix = "morning-one-mission-") {
  const repo = tempDir(prefix);
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "test@morning.dev");
  git("config", "user.name", "morning test");
  writeFileSync(join(repo, "f.txt"), "x\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  // `--done-when false` because stwin refuses to write a contract that is
  // already satisfied, and `true` is.
  execFileSync(process.execPath, [stwinBin(), "init", "--done-when", "false"], {
    cwd: repo,
    env: { ...process.env, STWIN_REPO: repo },
    stdio: "ignore",
  });
  return repo;
}

function stwinBin() {
  return join(ROOT, "node_modules", "stwin", "bin", "stwin.js");
}

/** A tiny program that calls the real `ensureStarted` and prints its verdict. */
function runnerScript(repo) {
  const p = join(repo, "ensure-started-runner.mjs");
  writeFileSync(p, [
    `import { ensureStarted } from ${JSON.stringify(RUN_JS)};`,
    "const r = ensureStarted(process.argv[2], process.argv[3]);",
    'process.stdout.write("RESULT " + JSON.stringify(r) + "\\n");',
    "",
  ].join("\n"));
  return p;
}

function missionsIn(repo) {
  const p = join(repo, ".stwin", "events.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((e) => e?.type === "MissionCreated");
}

function verdictOf(out) {
  const line = String(out).split("\n").find((l) => l.startsWith("RESULT "));
  assert.ok(line, `harness failure — the runner never printed a verdict. Got:\n${out}`);
  return JSON.parse(line.slice("RESULT ".length));
}

describe("a ledger that already holds a mission never gets a second", () => {
  let home;
  let prevHome;

  before(() => {
    // Isolate ~/.morning (the lock and claim store) from the operator's own.
    prevHome = process.env.HOME;
    home = tempDir("morning-one-mission-home-");
    process.env.HOME = home;
  });

  after(() => {
    process.env.HOME = prevHome;
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });

  it("REPRODUCTION: two ensureStarted processes racing one repo write ONE MissionCreated", async () => {
    const repo = seedRepo();
    const runner = runnerScript(repo);
    const policy = join(repo, "stwin.policy.json");
    const realPolicy = readFileSync(policy, "utf8");
    const aside = join(repo, "policy.fifo");

    rmSync(policy);
    execFileSync("mkfifo", [policy]);

    // Lane B: the real mission. Blocks inside `stwin start`, past the check.
    const b = spawn(process.execPath, [runner, repo, "src/command.js still defaults timeoutMs"], {
      cwd: repo,
      env: { ...process.env, HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let bOut = "";
    b.stdout.on("data", (d) => { bOut += d; });
    b.stderr.on("data", (d) => { bOut += d; });
    let bExit = null;
    b.once("exit", (code) => { bExit = code ?? -1; });

    let fd = null;
    try {
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && fd === null) {
        if (bExit !== null) break;
        try {
          fd = openSync(policy, C.O_WRONLY | C.O_NONBLOCK);
        } catch (e) {
          if (e.code !== "ENXIO") throw e;
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      assert.notEqual(fd, null, `harness failure — lane B never reached the policy read (exit ${bExit}):\n${bOut}`);

      // B is now committed: it has read the ledger and found it empty.
      assert.equal(missionsIn(repo).length, 0, "harness failure — the ledger was not empty when B passed the check");

      renameSync(policy, aside);
      writeFileSync(policy, realPolicy);

      // Lane A: the stale mission, the one that took the lease in production.
      const a = verdictOf(execFileSync(process.execPath, [runner, repo, "a real goal"], {
        cwd: repo,
        env: { ...process.env, HOME: home },
        encoding: "utf8",
      }));

      // Release B into the second half of its own `stwin start`.
      writeSync(fd, realPolicy);
      closeSync(fd);
      fd = null;
      const code = await new Promise((r) => (bExit !== null ? r(bExit) : b.once("exit", (c) => r(c ?? -1))));
      const bVerdict = verdictOf(bOut);

      // THE OBSERVABLE. Two, before the lock; one, after it.
      const created = missionsIn(repo);
      assert.equal(
        created.length,
        1,
        "two missions in one ledger — " + created.map((e) => JSON.stringify(e.payload?.goal)).join(" and "),
      );

      // Exactly one lane won and the other was refused BEFORE writing — not by
      // a stale fencing token discovered two events too late.
      const winners = [a, bVerdict].filter((v) => v.ok);
      const losers = [a, bVerdict].filter((v) => !v.ok);
      assert.equal(winners.length, 1, `exactly one lane may start, got ${JSON.stringify([a, bVerdict])}`);
      assert.equal(losers.length, 1);
      assert.match(
        String(losers[0].error || ""),
        /holds the lock|another morning/i,
        `the loser must be refused the repo, not discovered by the ledger: ${JSON.stringify(losers[0])}`,
      );
      assert.doesNotMatch(String(losers[0].error || ""), /lease generation/i);
      assert.ok(losers[0].blocked?.do, "a refusal must name the way out");
      assert.equal(typeof code, "number");
    } finally {
      if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
      if (bExit === null) {
        b.kill("SIGKILL"); // our own child, by pid (rule 8)
        await new Promise((r) => b.once("exit", r));
      }
    }
  });

  it("archiving the mission does not unlock the repo — the lock outlives rm -rf .stwin", async () => {
    // morning's own refusal text tells the operator to "remove .stwin/", and the
    // lock used to live in there. On 2026-08-11 a stale mission was archived by
    // hand seconds before the double write.
    const repo = seedRepo("morning-archive-lock-");
    const { acquireWatchLock, releaseWatchLock } = await import(`../lib/watch.js?t=${Date.now()}`);

    const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      // A live foreign holder, written the way a real `morning watch` writes it.
      const { repoLockPath, inRepoLockPath } = await import(`../lib/repo-lock.js?t=${Date.now()}`);
      mkdirSync(dirname(repoLockPath(repo)), { recursive: true });
      mkdirSync(join(repo, ".stwin"), { recursive: true });
      const payload = `${JSON.stringify({ pid: holder.pid, acquired_at: new Date().toISOString() })}\n`;
      writeFileSync(repoLockPath(repo), payload);
      writeFileSync(inRepoLockPath(repo), payload);

      assert.equal(acquireWatchLock(repo).ok, false, "a live holder blocks before the archive");

      // The archive. Everything the operator was told to remove.
      rmSync(join(repo, ".stwin"), { recursive: true, force: true });

      // THE OBSERVABLE: ok === true before the fix (the lock was archived with
      // the mission), false after (it lives in ~/.morning/locks).
      const after = acquireWatchLock(repo);
      assert.equal(after.ok, false, "archiving .stwin must not hand a running repo to a second process");
      assert.match(String(after.error || ""), /another morning watch holds the lock/);
    } finally {
      holder.kill("SIGKILL");
      await new Promise((r) => holder.once("exit", r));
      releaseWatchLock(repo);
    }
  });

  it("ensureStarted refuses while another process holds the repo, and writes nothing", async () => {
    // `morning run` never took the watch lock at all — only watchLoop/watchOnce
    // did. A local run and an always-on watch were two supervisors on one repo.
    const repo = seedRepo("morning-run-lock-");
    const { repoLockPath } = await import(`../lib/repo-lock.js?t=${Date.now() + 1}`);
    const { ensureStarted } = await import(`../lib/run.js?t=${Date.now() + 1}`);

    const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      mkdirSync(dirname(repoLockPath(repo)), { recursive: true });
      writeFileSync(repoLockPath(repo), `${JSON.stringify({ pid: holder.pid, acquired_at: new Date().toISOString() })}\n`);

      const r = ensureStarted(repo, "a goal nobody may start here");
      assert.equal(r.ok, false);
      assert.match(String(r.error || ""), /holds the lock/);
      assert.equal(missionsIn(repo).length, 0, "a refused start leaves nothing behind");
    } finally {
      holder.kill("SIGKILL");
      await new Promise((r) => holder.once("exit", r));
      rmSync(repoLockPath(repo), { force: true });
    }
  });

  it("a mission still on the ledger refuses the next one — EXECUTING, and with a cancellation pending", async () => {
    // The two ledger states a queued mission actually arrives to find. An
    // ABANDONED-but-not-archived mission (the state the founder saw refused
    // correctly on 2026-08-11) takes this same branch: the goal reads, it is
    // not this mission's, so the repo is occupied whatever the phase says.
    const repo = seedRepo("morning-occupied-");
    const { ensureStarted } = await import(`../lib/run.js?t=${Date.now() + 2}`);

    const first = ensureStarted(repo, "the mission that is already here");
    assert.equal(first.ok, true, JSON.stringify(first));

    const executing = ensureStarted(repo, "the next mission off the queue");
    assert.equal(executing.ok, false, `an EXECUTING repo may not host a second mission: ${JSON.stringify(executing)}`);
    assert.match(String(executing.error || ""), /repo already holds/);
    assert.ok(executing.blocked?.do, "a refusal must name the way out");

    execFileSync(process.execPath, [stwinBin(), "cancel", "--reason", "operator stopped it"], {
      cwd: repo,
      env: { ...process.env, STWIN_REPO: repo },
      stdio: "ignore",
    });
    const cancelled = ensureStarted(repo, "the next mission off the queue");
    assert.equal(cancelled.ok, false, `a cancelled-but-unarchived repo may not host a second: ${JSON.stringify(cancelled)}`);
    assert.equal(missionsIn(repo).length, 1, "and the ledger still holds exactly one mission");
  });

  it("a ledger that somehow holds two missions is refused, not reported", async () => {
    // The invariant checked rather than assumed: whatever wrote the second
    // MissionCreated — a hand-run `stwin start`, a lane the lock cannot see —
    // `ensureStarted` must never hand that ledger on as one mission's evidence.
    const repo = seedRepo("morning-two-missions-");
    const { ensureStarted } = await import(`../lib/run.js?t=${Date.now() + 3}`);
    const events = join(repo, ".stwin", "events.jsonl");
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    writeFileSync(events, `${[
      JSON.stringify({ seq: 1, type: "MissionCreated", payload: { id: "mi_A", goal: "a real goal" } }),
      JSON.stringify({ seq: 6, type: "MissionCreated", payload: { id: "mi_B", goal: "the real mission" } }),
    ].join("\n")}\n`);

    const r = ensureStarted(repo, "the real mission");
    assert.equal(r.ok, false, `a two-mission ledger may never be started against: ${JSON.stringify(r)}`);
    assert.match(String(r.error || ""), /holds 2 missions/);
    assert.match(String(r.error || ""), /a real goal/);
    assert.equal(missionsIn(repo).length, 2, "and nothing further is written to it");
  });
});
