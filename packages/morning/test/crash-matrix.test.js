/**
 * §14 RECOVERY — the crash/orphan attack matrix.
 *
 * THE INVARIANT (asserted after every crash point below):
 *   1. SAFETY  — no second worker may conclude work is safe to take when it is not.
 *   2. LIVENESS— no work is permanently stranded: every crash has a path back to
 *                an owner, and the crashed machine is never wedged out of the queue.
 *
 * These are real crashes. `test/helpers/crash-worker.mjs` is a live worker process
 * running the production watchOnce / runMission / flushPendingCloud paths against a
 * real HTTP cloud (test/helpers/fake-cloud.mjs, faithful to the machine_queue lease
 * rules in sessiontwin report/entry.js), and it SIGKILLs itself from inside the fetch
 * boundary at an exact wire point. Nothing about the outcome is mocked: the assertions
 * read the durable state the dead process left on disk and the state the cloud
 * committed, then run further real workers to prove recovery.
 *
 * Base44 gives LWW only — no CAS. Interleavings that only a compare-and-swap could
 * close are named OPEN in the test title with the exact ordering, never papered over.
 */
import { it, before, after, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startFakeCloud, TTL_MS } from "./helpers/fake-cloud.mjs";
import { importSibling, siblingSkip } from "./helpers/sibling.mjs";
import { loadCloudState, saveCloudState, cloudStatePath } from "../lib/run.js";

// Keep every credential this suite creates inside its temp $HOME — never the
// operator's Keychain.
process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER = join(HERE, "helpers", "crash-worker.mjs");

const tmpDirs = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

/** A worker machine: its own $HOME (claims + credentials) and its own repo. */
function newMachine(name) {
  const home = tempDir(`crash-${name}-home-`);
  const repo = tempDir(`crash-${name}-repo-`);
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  try {
    execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
  } catch { /* git optional — resolveRepoIdentity falls back to basename */ }
  return { name, home, repo };
}

/**
 * Run a real worker process to completion / to its crash.
 * @returns {{code:number|null, signal:string|null, trace:object[], result:object|null, killed:boolean}}
 */
function runWorker(machine, cloud, {
  crashAt = "",
  exitAt = "",
  mode = "watch-once",
  timeoutMs = 60_000,
} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER], {
      env: {
        ...process.env,
        CRASH_HOME: machine.home,
        CRASH_REPO: machine.repo,
        CRASH_API: cloud.apiBase,
        CRASH_TOKEN: cloud.token,
        CRASH_AT: crashAt,
        EXIT_AT: exitAt,
        CRASH_MODE: mode,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`worker ${machine.name} timed out\n${out}\n${err}`));
    }, timeoutMs);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const trace = out
        .split("\n")
        .filter((l) => l.startsWith("##"))
        .map((l) => { try { return JSON.parse(l.slice(2)); } catch { return null; } })
        .filter(Boolean);
      resolve({
        code,
        signal,
        trace,
        stderr: err,
        result: trace.find((t) => t.result)?.result ?? null,
        crashedAt: trace.find((t) => t.crash)?.crash ?? null,
        killed: signal === "SIGKILL",
      });
    });
  });
}

/** Read the durable claim state a (possibly dead) worker left behind. */
function claimState(machine) {
  const prev = process.env.HOME;
  process.env.HOME = machine.home;
  try {
    return loadCloudState(machine.repo);
  } finally {
    process.env.HOME = prev;
  }
}

function statePath(machine) {
  const prev = process.env.HOME;
  process.env.HOME = machine.home;
  try {
    return cloudStatePath(machine.repo);
  } finally {
    process.env.HOME = prev;
  }
}

function writeClaimState(machine, state) {
  const prev = process.env.HOME;
  process.env.HOME = machine.home;
  try {
    saveCloudState(machine.repo, state);
  } finally {
    process.env.HOME = prev;
  }
}

function seedLedger(repo, count, { completed = false } = {}) {
  const events = [];
  for (let i = 0; i < count; i++) {
    events.push({ type: "SupervisorDecision", data: { decision: `step-${i}`, reason: `r${i}` } });
  }
  if (completed) events.push({ type: "MissionCompleted", data: { summary: "done" } });
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  writeFileSync(
    join(repo, ".stwin", "events.jsonl"),
    `${events.map((e) => JSON.stringify(e)).join("\n")}\n`,
  );
  return events.length;
}

describe("§14 crash matrix — no ambiguous 'is this work safe to take?' state", () => {
  let cloud;

  beforeEach(async () => {
    cloud = await startFakeCloud();
  });

  afterEach(async () => {
    await cloud.close();
  });

  after(() => {
    for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  });

  // ───────────────────────── CRASH POINT 1 — during claim ─────────────────────

  it("CP1a kill BEFORE the claim write — nothing taken, mission stays claimable", async () => {
    const a = newMachine("cp1a");
    const m = cloud.addMission({ id: "m-cp1a" });

    const run = await runWorker(a, cloud, { crashAt: "before:claim#1" });
    assert.equal(run.killed, true, "worker must die by SIGKILL, not return");
    assert.equal(run.crashedAt, "before:claim#1");

    // SAFETY+LIVENESS: the claim never reached the cloud.
    assert.equal(cloud.calls("claim").length, 0);
    assert.equal(m.lease_holder, null, "no lease minted");
    assert.equal(claimState(a), null, "no local claim record");

    // Another worker sees the work as available — correctly, nobody holds it.
    const b = newMachine("cp1a-b");
    const second = await runWorker(b, cloud, { exitAt: "after:claim#1" });
    assert.equal(second.code, 0);
    assert.equal(cloud.mission("m-cp1a").lease_holder !== null, true, "second worker takes it");
  });

  it("CP1b kill AFTER the claim write, before the local record — OPEN: orphaned until TTL (server mints the token; the lost response is unrecoverable)", async () => {
    const a = newMachine("cp1b");
    cloud.addMission({ id: "m-cp1b" });

    const run = await runWorker(a, cloud, { crashAt: "after:claim#1" });
    assert.equal(run.killed, true);
    assert.equal(cloud.calls("claim").length, 1, "the cloud committed the lease");

    const m = cloud.mission("m-cp1b");
    assert.ok(m.lease_holder, "cloud believes a machine holds this mission");
    // The worker died before persistClaimLocally — it cannot know the token.
    assert.equal(claimState(a), null, "no local claim: the response never landed");

    // SAFETY HOLDS: no other worker may take leased work.
    const b = newMachine("cp1b-b");
    const blocked = await runWorker(b, cloud, { exitAt: "after:claim#1" });
    assert.equal(blocked.result?.empty, true, "leased work is not offered to a second worker");

    // The crashed machine cannot resume either — it has no token, and cloudClaim
    // without one on a live lease is refused. It is a true orphan.
    const resumeBlind = await runWorker(a, cloud, { exitAt: "after:claim#1" });
    assert.equal(resumeBlind.result?.empty, true, "even the original machine sees nothing to do");
    assert.equal(m.lease_holder, cloud.mission("m-cp1b").lease_holder, "lease untouched");

    // LIVENESS is bounded by the lease TTL, and only by it.
    //
    // OPEN — exact interleaving: cloud commits {lease_holder, leased_at} → HTTP
    // response is lost → client dies. The claim_token is minted SERVER-side and
    // returned once, so the client can never reconstruct it, and there is no
    // client-supplied idempotency key to reclaim by. No morning-side write-ahead
    // record can fix this: an intent log would tell the restarted worker WHICH
    // mission it lost, but it still could not produce a token the cloud accepts.
    // Closing it needs a server change (claim-by-machine_id reclaim, or a
    // client-minted token under CAS). Until then: orphaned for up to
    // MACHINE_CLAIM_TTL_MS (15 min), then reclaimable.
    cloud.ageLease("m-cp1b", TTL_MS + 5_000);
    const afterTtl = await runWorker(a, cloud, { exitAt: "after:claim#1" });
    assert.equal(afterTtl.result?.empty, undefined, "after TTL the mission is offered again");
    assert.equal(cloud.mission("m-cp1b").status, "running");
    assert.ok(cloud.leaseActive("m-cp1b"), "reclaimed by a live worker — not stranded");
  });

  it("CP1c kill AFTER the local record, before confirm — same worker resumes the same lease, no second lease", async () => {
    const a = newMachine("cp1c");
    cloud.addMission({ id: "m-cp1c" });

    const run = await runWorker(a, cloud, { crashAt: "before:claim#2" });
    assert.equal(run.killed, true);

    const s = claimState(a);
    assert.equal(s.mission_id, "m-cp1c");
    assert.equal(s.claimed, true);
    const token = s.claim_token;
    assert.ok(token, "claim token survived the crash");
    assert.equal(token, cloud.mission("m-cp1c").lease_holder, "local token == cloud lease");

    // SAFETY: nobody else may take it.
    const b = newMachine("cp1c-b");
    const blocked = await runWorker(b, cloud, { exitAt: "after:claim#1" });
    assert.equal(blocked.result?.empty, true);

    // LIVENESS: the original worker resumes with the SAME token — a renewal, not
    // a new lease, so the cloud never sees two owners.
    const resume = await runWorker(a, cloud, { exitAt: "after:claim#1" });
    assert.equal(resume.code, 0);
    const resumeCall = cloud.calls("claim").at(-1);
    assert.equal(resumeCall.claim_token, token, "resume presents the stored token");
    assert.equal(resumeCall.code, 200);
    assert.equal(cloud.mission("m-cp1c").lease_holder, token, "still one holder");
    assert.equal(cloud.calls("pending").filter((c) => c.code === 200).length >= 1, true);
  });

  // ───────────────────────── CRASH POINT 2 — during release ───────────────────

  it("CP2a kill BEFORE the release write — lease still ours, next cycle releases cleanly", async () => {
    const a = newMachine("cp2a");
    // A non-script executor makes --demo refuse and release: a real release path.
    cloud.addMission({ id: "m-cp2a", executor: "cli://claude-code" });

    const run = await runWorker(a, cloud, { crashAt: "before:release#1" });
    assert.equal(run.killed, true);
    assert.equal(cloud.calls("release").length, 0, "release never reached the cloud");
    const token = claimState(a).claim_token;
    assert.equal(cloud.mission("m-cp2a").lease_holder, token, "we still hold it — no orphan");

    // Recovery: resume → confirm → refuse again → release. Converges.
    const recover = await runWorker(a, cloud, {});
    assert.equal(recover.result?.phase, "demo");
    assert.equal(cloud.mission("m-cp2a").lease_holder, null, "lease returned to the queue");
    const after = claimState(a);
    assert.equal(after.claimed, false, "local claim cleared");
    assert.equal(after.claim_token, undefined);
  });

  it("CP2b kill AFTER the release write — BUG FIXED: stale local claim no longer wedges the worker forever", async () => {
    const a = newMachine("cp2b");
    cloud.addMission({ id: "m-cp2b", executor: "cli://claude-code" });

    const run = await runWorker(a, cloud, { crashAt: "after:release#1" });
    assert.equal(run.killed, true);
    assert.equal(cloud.mission("m-cp2b").lease_holder, null, "cloud released the lease");
    // applyReleaseResult never ran: local state still claims a token the cloud dropped.
    const stale = claimState(a);
    assert.equal(stale.claimed, true, "crash left a stale local claim (this is the hazard)");
    const deadToken = stale.claim_token;

    // A different machine legitimately picks the work up — correct, it is free.
    const b = newMachine("cp2b-b");
    cloud.mission("m-cp2b").executor = "cli://script";
    const took = await runWorker(b, cloud, { exitAt: "after:claim#2" });
    assert.equal(took.code, 0);
    const bToken = cloud.mission("m-cp2b").lease_holder;
    assert.ok(bToken && bToken !== deadToken, "machine B owns the lease now");

    // A returns. BEFORE THE FIX: resume-claim → 409 → early return with the local
    // claim intact → every later cycle repeated it → A never polled the queue
    // again. It was wedged out of the fleet by one dead claim.
    const recover = await runWorker(a, cloud, {});
    assert.equal(recover.result?.recovered, true);
    assert.equal(recover.result?.phase, "claim");
    assert.match(String(recover.result?.error || ""), /lost claim on resume|already claimed/i);

    // SAFETY: A must not steal B's lease, and must not release it either.
    assert.equal(cloud.mission("m-cp2b").lease_holder, bToken, "B still owns the mission");
    assert.equal(cloud.calls("release").filter((c) => c.claim_token === deadToken && c.code === 200).length, 1,
      "only the original (pre-crash) release succeeded");

    // LIVENESS: A is back in the fleet — it polls and correctly finds nothing.
    const after = claimState(a);
    assert.equal(after.claimed, false);
    assert.equal(after.claim_token, undefined);
    const nextCycle = await runWorker(a, cloud, { exitAt: "after:claim#1" });
    assert.equal(nextCycle.result?.empty, true, "unwedged: A polls the queue again");
  });

  // ───────────────────────── CRASH POINT 3 — during confirm ───────────────────

  it("CP3 kill AFTER the confirm write — lease renewed, worker resumes it, no duplicate owner", async () => {
    const a = newMachine("cp3");
    cloud.addMission({ id: "m-cp3" });

    const run = await runWorker(a, cloud, { crashAt: "after:claim#2" });
    assert.equal(run.killed, true);
    assert.equal(cloud.calls("claim").length, 2, "claim + confirm both committed");

    const token = claimState(a).claim_token;
    assert.equal(cloud.mission("m-cp3").lease_holder, token);

    // SAFETY: still exactly one owner; the queue offers nothing.
    const b = newMachine("cp3-b");
    assert.equal((await runWorker(b, cloud, { exitAt: "after:claim#1" })).result?.empty, true);

    // LIVENESS: resume renews the same lease.
    await runWorker(a, cloud, { exitAt: "after:claim#1" });
    assert.equal(cloud.mission("m-cp3").lease_holder, token, "one lease, one owner, across the crash");
  });

  // ───────────────── CRASH POINT 4 — mid-effect (applied/recorded skew) ───────

  it("CP4a effect APPLIED but not RECORDED (kill after the cloud ACKed a chunk) — OPEN: evidence duplicates, never lost", async () => {
    const a = newMachine("cp4a");
    const m = cloud.addMission({ id: "m-cp4a" });
    const total = seedLedger(a.repo, 25, { completed: true }); // 2 chunks of 20 + 6
    m.lease_holder = "morning:cp4a:held";
    m.leased_at = new Date().toISOString();
    writeClaimState(a, {
      mission_id: "m-cp4a",
      goal: "chunked sync",
      claimed: true,
      claim_token: "morning:cp4a:held",
      closed: false,
      executor: "cli://script",
      pending_error: "prior sync failed",
      before_count: 0,
      last_synced_index: 0,
    });

    // Die the instant the cloud has stored chunk 1, before pushCloudDelta can see
    // the response — so the durable cursor cannot advance.
    const run = await runWorker(a, cloud, { mode: "flush", crashAt: "after:steps#1" });
    assert.equal(run.killed, true);
    assert.equal(m.steps.length, 20, "chunk 1 is durable in the cloud");
    assert.equal(claimState(a).last_synced_index, 0, "cursor never advanced");

    const resume = await runWorker(a, cloud, { mode: "flush" });
    assert.equal(resume.result?.ok, true);

    // LIVENESS: nothing is lost — every event reached the cloud.
    assert.ok(m.steps.length >= total, "all evidence present after recovery");
    // OPEN — exact interleaving: cloud commits appendStep(chunk) → response lost →
    // client dies → resume re-sends the same chunk. appendStep is not idempotent
    // and morning cannot dedupe it: closing this needs a client-supplied
    // idempotency key honoured by the server (or CAS on the cursor). morning
    // deliberately prefers duplicated evidence over lost evidence.
    assert.equal(m.steps.length, 20 + total, "chunk 1 is duplicated (OPEN — no idempotency key)");
  });

  it("CP4b effect RECORDED but not APPLIED — checkpointed chunks are never re-sent (regression: cursor advanced only after the whole loop)", async () => {
    const a = newMachine("cp4b");
    const m = cloud.addMission({ id: "m-cp4b" });
    const total = seedLedger(a.repo, 25, { completed: true });
    m.lease_holder = "morning:cp4b:held";
    m.leased_at = new Date().toISOString();
    writeClaimState(a, {
      mission_id: "m-cp4b",
      goal: "chunked sync",
      claimed: true,
      claim_token: "morning:cp4b:held",
      closed: false,
      executor: "cli://script",
      pending_error: "prior sync failed",
      before_count: 0,
      last_synced_index: 0,
    });

    // Die after chunk 1 is ACKed AND checkpointed, before chunk 2 is sent.
    const run = await runWorker(a, cloud, { mode: "flush", crashAt: "before:steps#2" });
    assert.equal(run.killed, true);
    assert.equal(m.steps.length, 20);
    assert.equal(claimState(a).last_synced_index, 20, "ACKed chunk was checkpointed durably");

    const resume = await runWorker(a, cloud, { mode: "flush" });
    assert.equal(resume.result?.ok, true);
    assert.equal(m.steps.length, total, "exactly once: no loss, no duplication");
    assert.equal(m.status, "completed");
  });

  // ───────────────────────── CRASH POINT 5 — verdict write ────────────────────

  it("CP5 kill AFTER the verdict/close write — BUG FIXED: worker learns the mission is terminal instead of retrying a close that can only 403", async () => {
    const a = newMachine("cp5");
    const m = cloud.addMission({ id: "m-cp5" });
    seedLedger(a.repo, 2, { completed: true });
    const nextUp = cloud.addMission({ id: "m-cp5-next" }); // proof of full recovery
    m.lease_holder = "morning:cp5:held";
    m.leased_at = new Date().toISOString();
    writeClaimState(a, {
      mission_id: "m-cp5",
      goal: "close then die",
      claimed: true,
      claim_token: "morning:cp5:held",
      closed: false,
      executor: "cli://script",
      pending_error: "prior sync failed",
      before_count: 0,
      last_synced_index: 0,
    });

    const run = await runWorker(a, cloud, { mode: "flush", crashAt: "after:close#1" });
    assert.equal(run.killed, true);
    assert.equal(m.status, "completed", "cloud committed the verdict");
    assert.equal(m.verdicts.length, 1);
    assert.equal(m.lease_holder, null, "terminal close drops the lease (production behaviour)");
    assert.equal(claimState(a).closed, false, "local state never learned it closed");

    // The close retry can NEVER succeed: requireClaimTokenForQueue compares the
    // token against lease_holder, which the terminal close set to null → 403.
    //
    // OPEN (server-side, sessiontwin/base44/functions/report/entry.js): because of
    // that 403 the handler's own "terminal without a Verdict → repair once" branch
    // is unreachable for machine_queue missions. A crash between the status write
    // and Verdict.create therefore leaves a terminal mission with no verdict that
    // no worker can repair. Out of morning's scope to fix; asserted here as the
    // client-visible 403 so it cannot regress silently.
    const recover = await runWorker(a, cloud, {});
    const closeRetry = cloud.calls("close").at(-1);
    assert.equal(closeRetry.code, 403, "close retry is refused — the lease is gone");

    // BEFORE THE FIX: pending_error stayed forever and the resume-claim 409'd on
    // every cycle — the worker was wedged on an already-finished mission.
    assert.equal(recover.result?.recovered, true);
    assert.equal(recover.result?.cloud_status, "completed");
    const after = claimState(a);
    assert.equal(after.closed, true, "local state reconciled to the cloud's terminal truth");
    assert.equal(after.claimed, false);
    assert.equal(after.claim_token, undefined);
    assert.equal(after.pending_error, undefined, "stops retrying a close that cannot succeed");

    // SAFETY: the mission closed exactly once — no second verdict.
    assert.equal(m.verdicts.length, 1);

    // LIVENESS: the worker takes real work again.
    const next = await runWorker(a, cloud, { exitAt: "after:claim#2" });
    assert.equal(next.code, 0);
    assert.ok(cloud.mission(nextUp.id).lease_holder, "recovered worker claimed the next mission");
  });

  it("CP5b a claim-scoped 403 must not unlink the machine — BUG FIXED: one ordinary crash used to revoke the workspace credential and take the worker out of the fleet", async () => {
    const a = newMachine("cp5b");
    cloud.addMission({ id: "m-cp5b" });
    const prev = process.env.HOME;
    process.env.HOME = a.home;
    try {
      const { saveCloudConfig, report, isLinked } = await import("../lib/cloud.js?t=cp5b");
      saveCloudConfig({ workspace_id: "ws-crash", api_base: cloud.apiBase, token: cloud.token });
      assert.equal(isLinked(), true);

      // The two lease refusals the server actually sends after a crash-and-retry.
      // Both contain the word "token", which is why the revoke heuristic ate them.
      for (const msg of [
        "claim_token required — this mission is leased to another machine",
        "claim_token does not hold this lease",
        "claim lease expired — reclaim before writing",
      ]) {
        cloud.onAction("close", () => ({ code: 403, json: { error: msg } }));
        const r = await report("close", { mission_id: "m-cp5b" });
        assert.equal(r.ok, false);
        assert.notEqual(r.reason, "revoked_token", `mission-scoped refusal misread as revocation: ${msg}`);
        assert.equal(isLinked(), true, `machine must stay linked after: ${msg}`);
      }

      /* A genuine credential rejection must still fail closed — and now it takes
       * the CONFIRMING second refusal, because the platform was measured on
       * 2026-08-11 answering a rate limit with 401 "service-account token
       * rejected". One refusal can be the platform having a bad four seconds;
       * two of the same shape is the credential. See
       * test/a-rate-limit-does-not-unlink-the-machine.test.js. */
      cloud.onAction("close", () => ({
        code: 403,
        json: { error: "close requires a linked CLI token" },
      }));
      const firstRefusal = await report("close", { mission_id: "m-cp5b" });
      assert.equal(firstRefusal.reason, "auth_unconfirmed", "one refusal already revoked");
      assert.equal(isLinked(), true, "one refusal unlinked the machine");
      const revoked = await report("close", { mission_id: "m-cp5b" });
      assert.equal(revoked.reason, "revoked_token");
      assert.equal(isLinked(), false, "real token rejection still wipes the credential");
    } finally {
      cloud.clearChaos();
      process.env.HOME = prev;
    }
  });

  // ───────────────────────── CRASH POINT 6 — duplicate resume ─────────────────

  it("CP6 duplicate resume — the watch lock stops the second process; a dead holder never strands the repo", async () => {
    const a = newMachine("cp6");
    cloud.addMission({ id: "m-cp6" });
    await runWorker(a, cloud, { crashAt: "before:claim#2" }); // leave a resumable claim
    assert.ok(claimState(a).claim_token);

    const holder = await startLockHolder(a, cloud);
    try {
      // SAFETY: a second process on the same repo cannot start a parallel resume.
      const second = await runWorker(a, cloud, { mode: "lock-try" });
      assert.equal(second.result?.ok, false, "second watch process is refused the lock");
      assert.match(String(second.result?.error || ""), /another morning watch holds the lock/);
    } finally {
      holder.kill("SIGKILL");
      await new Promise((r) => holder.once("exit", r));
    }

    // LIVENESS: kill -9 on the holder must not strand the repo behind a dead lock.
    const third = await runWorker(a, cloud, { mode: "lock-try" });
    assert.equal(third.result?.ok, true, "dead holder's lock is reclaimed");

    // OPEN — exact interleaving: two processes that both call watchOnce() directly
    // (library use, not the `morning watch` CLI, which always goes through
    // watchLoop's lock) each renew the SAME claim_token; the cloud answers
    // already_claimed to both because renewal is LWW with no CAS and no fencing
    // token. The on-disk lock is the only thing preventing a double run on one
    // machine; two machines that somehow share a claim_token cannot be separated
    // by the platform at all.
  });

  // ───────────────────────── CRASH POINT 7 — duplicate sync ───────────────────

  it("CP7 two processes syncing the same cursor — OPEN: steps duplicate, but the mission closes exactly once and state never corrupts", async () => {
    const a = newMachine("cp7");
    const m = cloud.addMission({ id: "m-cp7" });
    const total = seedLedger(a.repo, 6, { completed: true });
    m.lease_holder = "morning:cp7:held";
    m.leased_at = new Date().toISOString();
    const seed = {
      mission_id: "m-cp7",
      goal: "racing flush",
      claimed: true,
      claim_token: "morning:cp7:held",
      closed: false,
      executor: "cli://script",
      pending_error: "prior sync failed",
      before_count: 0,
      last_synced_index: 0,
    };
    writeClaimState(a, seed);

    const [x, y] = await Promise.all([
      runWorker(a, cloud, { mode: "flush" }),
      runWorker(a, cloud, { mode: "flush" }),
    ]);
    assert.ok(x.result && y.result);

    // SAFETY: exactly one terminal transition and one verdict, whoever won.
    assert.equal(m.verdicts.length, 1, "mission closes exactly once");
    assert.equal(m.status, "completed");
    // LIVENESS: no evidence lost.
    assert.ok(m.steps.length >= total);
    // OPEN — exact interleaving: both processes read last_synced_index=0, both push
    // the same range, both write the cursor back (LWW). Duplicated steps are the
    // cost of never losing evidence; only a CAS on last_synced_index (or a
    // server-side idempotency key) removes them.
    assert.ok(m.steps.length >= total, "duplicate posts are possible under LWW");

    // The durable state file is always parseable even with two writers racing it.
    const s = claimState(a);
    assert.ok(s && s.mission_id === "m-cp7", "claim state survived concurrent writers");
  });

  it("CP7b kill -9 during claim-state persistence never destroys the claim token (was: 8/60 kills left a 0-byte file)", async () => {
    const a = newMachine("cp7b");
    // Real crashes, in the middle of a tight saveCloudState loop. Before the
    // atomic temp+rename fix this reproduced a truncated 0-byte claim file in
    // ~13% of kills: loadCloudState then returned null, the claim_token was gone,
    // and the mission was orphaned in the cloud for the full TTL with no worker
    // able to resume OR release it.
    const KILLS = 40;
    let observed = 0;
    for (let i = 0; i < KILLS; i++) {
      const child = spawn(process.execPath, [WORKER], {
        env: {
          ...process.env,
          CRASH_HOME: a.home,
          CRASH_REPO: a.repo,
          CRASH_API: cloud.apiBase,
          CRASH_TOKEN: cloud.token,
          CRASH_MODE: "state-loop",
        },
        stdio: ["ignore", "pipe", "ignore"],
      });
      await new Promise((resolve) => {
        let seen = "";
        child.stdout.on("data", (d) => {
          seen += d;
          if (seen.includes("\"ready\"")) resolve();
        });
        child.once("exit", resolve);
      });
      await new Promise((r) => setTimeout(r, 3 + Math.random() * 12));
      child.kill("SIGKILL");
      await new Promise((r) => child.once("exit", r));

      // Read the raw bytes: loadCloudState swallows a corrupt file as `null`,
      // which is exactly how this bug hid — the token silently ceased to exist.
      const path = statePath(a);
      if (!existsSync(path)) continue; // killed before the very first write landed
      observed += 1;
      const raw = readFileSync(path, "utf8");
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        assert.fail(
          `kill #${i}: torn claim file (${raw.length} bytes) — the claim_token is gone `
          + "and the mission is orphaned in the cloud for the full TTL",
        );
      }
      assert.equal(
        parsed.claim_token,
        "morning:host:atomic-loop",
        `kill #${i}: claim state must be the old or the new value, never a partial one`,
      );
      assert.equal(parsed.mission_id, "m-atomic");
      assert.ok(claimState(a), "state must still load after a kill mid-write");
    }
    assert.ok(observed > 0, "at least one kill landed after a write");
  });

  // ───────────────────── CRASH POINT 8 — stale lease, worker alive ────────────

  it("CP8 lease reassigned while this worker is alive and working — BUG FIXED: the run aborts instead of working on someone else's mission", async () => {
    const a = newMachine("cp8");
    cloud.addMission({ id: "m-cp8", executor: "cli://script" });

    // claim#1 = claim, claim#2 = confirm, claim#3 = the in-run renewal heartbeat.
    // Reassign the lease immediately before that heartbeat: exactly the state a
    // >TTL partition leaves behind when the cloud hands the work to another box.
    let claims = 0;
    cloud.onAction("claim", () => {
      claims += 1;
      if (claims === 3) cloud.reassign("m-cp8", "morning:other-machine:99");
      return null; // fall through to the real handler
    });

    const run = await runWorker(a, cloud, { timeoutMs: 120_000 });
    assert.equal(run.result?.phase, "lease-lost", "worker stops the run when it loses the lease");
    assert.equal(run.result?.recovered, true);

    // SAFETY: the new holder is untouched. Critically, we must NOT release — a
    // release with our dead token would 403, and a successful one would have
    // yanked the mission out from under the machine that legitimately owns it.
    assert.equal(cloud.mission("m-cp8").lease_holder, "morning:other-machine:99");
    assert.equal(cloud.calls("release").length, 0, "never release a lease we do not hold");
    // BEFORE THE FIX the renewal result was discarded: this worker kept burning
    // the customer's tool on the mission and then tried to close it.
    assert.equal(cloud.calls("close").length, 0, "no close attempted on a lost mission");

    // LIVENESS: local claim dropped, worker back in the queue.
    const after = claimState(a);
    assert.equal(after.claimed, false);
    assert.equal(after.claim_token, undefined);
    const pendingBefore = cloud.calls("pending").length;
    const next = await runWorker(a, cloud, { exitAt: "after:claim#1" });
    /* THE BRAKE (added this session, lib/run.js `localLedgerOccupant`, wired
     * in `watchOnceLocked`): dropping the CLOUD claim never touched this
     * repo's LOCAL `.stwin/events.jsonl`, which still holds `m-cp8`'s
     * MissionCreated — the abort stopped the participant, not the ledger,
     * and clearing a ledger from library code is exactly what this
     * repository forbids (an operator archives it, not a library). So this
     * repo genuinely cannot start ANY mission until that happens, and the
     * worker must refuse BEFORE asking the cloud for new work rather than
     * silently reporting `empty: true` over ground it cannot actually work —
     * the same shape as the live defect this brake exists to close, just
     * reached from lease-loss instead of a wedged harness mission. */
    assert.equal(next.result?.ok, false);
    assert.equal(next.result?.phase, "start", JSON.stringify(next.result));
    assert.match(String(next.result?.error || ""), /refusing to claim new work/);
    assert.match(String(next.result?.error || ""), /EXECUTING/);
    assert.ok(next.result?.blocked?.do, "never wedged in silence — the refusal names the way out");
    assert.equal(
      cloud.calls("pending").length, pendingBefore,
      "this SECOND run must not poll the queue at all — the ledger check runs before it",
    );
  });

  // ───────────────── CRASH POINT 9 — long partition, cloud reassigned ─────────

  it("CP9 machine returns after a >TTL partition to find the work reassigned — BUG FIXED: abandons its claim, does not steal or release", async () => {
    const a = newMachine("cp9");
    const b = newMachine("cp9-b");
    cloud.addMission({ id: "m-cp9" });

    // A claims, then vanishes (partition) still holding a valid local claim.
    await runWorker(a, cloud, { exitAt: "after:claim#2" });
    const aToken = claimState(a).claim_token;
    assert.equal(cloud.mission("m-cp9").lease_holder, aToken);

    // The partition outlasts the lease; the cloud offers the work again.
    cloud.ageLease("m-cp9", TTL_MS + 60_000);
    await runWorker(b, cloud, { exitAt: "after:claim#2" });
    const bToken = cloud.mission("m-cp9").lease_holder;
    assert.ok(bToken && bToken !== aToken, "B legitimately owns it now");

    // A comes back, still believing it owns the mission.
    const back = await runWorker(a, cloud, {});
    assert.equal(back.result?.recovered, true);
    assert.match(String(back.result?.error || ""), /lost claim on resume|already claimed/i);

    // SAFETY: B keeps the lease; A neither steals nor releases it.
    assert.equal(cloud.mission("m-cp9").lease_holder, bToken);
    assert.equal(cloud.calls("release").length, 0);
    // LIVENESS: A is usable again.
    assert.equal(claimState(a).claimed, false);
    assert.equal((await runWorker(a, cloud, { exitAt: "after:claim#1" })).result?.empty, true);
  });

  // ───────────────────────── CRASH POINT 10 — clock skew ──────────────────────

  it("CP10a client clock skew cannot cause a double-take — lease validity is decided only by the cloud", async () => {
    const a = newMachine("cp10a");
    cloud.addMission({ id: "m-cp10a" });
    await runWorker(a, cloud, { exitAt: "after:claim#2" });
    const token = claimState(a).claim_token;

    // Rewrite the local record with wildly skewed timestamps in both directions.
    // morning must never use them to decide whether it still holds the lease.
    for (const skew of [Date.now() + 10 * 365 * 24 * 3600_000, Date.now() - 10 * 365 * 24 * 3600_000]) {
      writeClaimState(a, {
        ...claimState(a),
        claimed_at: new Date(skew).toISOString(),
        released_at: new Date(skew).toISOString(),
        updated_at: new Date(skew).toISOString(),
      });
      const resume = await runWorker(a, cloud, { exitAt: "after:claim#1" });
      assert.equal(resume.code, 0);
      const call = cloud.calls("claim").at(-1);
      assert.equal(call.claim_token, token, "still resumes its own lease");
      assert.equal(call.code, 200, "the cloud, not the local clock, decides");
      assert.equal(cloud.mission("m-cp10a").lease_holder, token, "one owner throughout");
    }
  });

  it("CP10b CLOSED: a lease stamped in the future is HELD, not expired — a backwards server clock jump cannot double-issue live work", { skip: siblingSkip("base44", "shared", "machine-claim.js") }, async () => {
    const { leaseIsActive, isClaimableByMachine } = await importSibling("base44", "shared", "machine-claim.js");

    // Leases are server-stamped and server-evaluated, so a worker's own clock is
    // not load-bearing (CP10a). The residual hole was on the evaluating side:
    // `heldFor < 0` short-circuited to "not active", and "not active" means
    // "expired" — so worker A holding a lease stamped T+60s (server clock jumped
    // backwards, or two function instances disagree) was offered to worker B,
    // and both ran the same mission.
    //
    // FIXED in sessiontwin/base44/shared/machine-claim.js — a lease we cannot
    // yet reason about is treated as HELD. This assertion was inverted when that
    // landed; the interleaving it describes is what it still guards.
    const future = {
      source: "cli",
      kind: "machine_queue",
      status: "running",
      lease_holder: "claimdig:abc",
      leased_at: new Date(Date.now() + 60_000).toISOString(),
    };
    assert.equal(leaseIsActive(future), true,
      "a future stamp is skew, not expiry — an unreasonable lease must read as held");
    assert.equal(
      isClaimableByMachine(future), false,
      "a future-dated lease must NOT be offered to another machine while its holder works",
    );

    // The control. Without it the two assertions above would still hold if
    // `leaseIsActive` were mutated to `return true` and `isClaimableByMachine`
    // to `return false` — a guard that cannot go red for the healthy case is
    // pinning a constant, not a behaviour (rule 4).
    const sane = { ...future, leased_at: new Date().toISOString() };
    assert.equal(leaseIsActive(sane), true);
    assert.equal(isClaimableByMachine(sane), false);

    const stale = { ...future, leased_at: new Date(Date.now() - 6 * 60 * 60_000).toISOString() };
    assert.equal(leaseIsActive(stale), false, "a genuinely old lease must still expire");
    assert.equal(isClaimableByMachine(stale), true, "…and become claimable again");
  });
});

/** Start a real process that holds the repo watch lock until killed. */
async function startLockHolder(machine, cloud) {
  const child = spawn(process.execPath, [WORKER], {
    env: {
      ...process.env,
      CRASH_HOME: machine.home,
      CRASH_REPO: machine.repo,
      CRASH_API: cloud.apiBase,
      CRASH_TOKEN: cloud.token,
      CRASH_MODE: "lock-hold",
    },
    stdio: ["ignore", "pipe", "ignore"],
  });
  await new Promise((resolve, reject) => {
    let seen = "";
    const t = setTimeout(() => reject(new Error("lock holder never started")), 15_000);
    child.stdout.on("data", (d) => {
      seen += d;
      if (seen.includes("\"held\"")) {
        clearTimeout(t);
        resolve();
      }
    });
  });
  return child;
}
