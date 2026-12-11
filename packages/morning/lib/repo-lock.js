/**
 * The one-writer-per-repository lock.
 *
 * WHY THIS FILE EXISTS — the first live production run, 2026-08-11.
 *
 * A stale mission and a real one shared one ledger:
 *
 *   1 MissionCreated       "a real goal"        ← lane A
 *   …  PLANNED, LeaseAcquired(1), gate, EXECUTING
 *   6 MissionCreated       "src/command.js …"   ← lane B, on top of A
 *   7 MissionPhaseChanged  DRAFT → PLANNED
 *   ✗ this process holds lease generation 1; the mission is on 1
 *
 * `stwin start` is supposed to make that impossible: it refuses whenever
 * `.stwin/events.jsonl` holds any event (bin/stwin.js:568). But that check is a
 * *read* in one process, and the `MissionCreated` append happens several file
 * reads later (contract, policy, both validated) — so two `stwin start`
 * processes that both read the empty ledger both write. The refusal at seq 8 is
 * correct and far too late: the ledger is already two missions deep, and every
 * event in it is about to be pushed to Mission Control as ONE mission's
 * evidence.
 *
 * That window can only be closed by something OUTSIDE the two processes.
 * morning had exactly such a thing — the watch lock — and it did not close it,
 * for two independent reasons:
 *
 *   1. THE LOCK LIVED INSIDE THE THING IT PROTECTED. `<repo>/.stwin/watch.lock`
 *      sits in the directory an operator archives to clear a mission — and
 *      morning's own refusal text tells them to: "Finish or archive the
 *      existing mission (`stwin report`, then remove .stwin/)". `rm -rf .stwin`
 *      deletes the live holder's lock, and the next process walks straight in
 *      while the first is still running. On 2026-08-11 a stale mission was
 *      archived by hand seconds before the double write.
 *   2. `morning run` NEVER TOOK IT. Only `watchLoop`/`watchOnce` did. A local
 *      `morning run` and an always-on `morning watch` on one repo were two
 *      supervisors with nothing between them.
 *
 * So the lock moves to operator storage — `~/.morning/locks/<key>.lock`, beside
 * the claim state that already lives there for the same reason (`run.js`:
 * "claim state must NOT live under the participant cwd") — and the start gate
 * takes it. Nothing a mission archive removes can unlock a live repository.
 *
 * The in-repo file is still written and still honoured. It is the operator's
 * visible signal ("something is working here") and the compatibility path for a
 * holder started before this change; a live foreign pid in EITHER file refuses.
 * It is a mirror, never the authority — deleting it changes nothing.
 *
 * WHAT MAKES THIS STOP BEING A CHECK (rule 11). A key that differs between two
 * spellings of one repo would silently give both lanes their own lock, so the
 * key is the resolved *real* path: on macOS `/var/folders/…` and
 * `/private/var/folders/…` are the same repository and must hash the same.
 */
import {
  openSync,
  writeSync,
  closeSync,
  fsyncSync,
  linkSync,
  statSync,
  readFileSync,
  // No `writeFileSync`: this file writes a lock name ONLY through
  // `claimLockExclusive` (link) or `writeLockAtomic` (rename). A truncating
  // write is what handed a live holder's repository away 5406 times — see
  // `writeLockAtomic` below — so the import is gone rather than left to hand.
  unlinkSync,
  mkdirSync,
  realpathSync,
  renameSync,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { mkdirWithin } from "./fs-trust.js";
import { morningHome } from "./paths.js";
import { provablyAnotherProcess, selfIdentity } from "./process-identity.js";

/** Operator storage for locks — beside ~/.morning/claims, never in the repo. */
export function repoLockDir() {
  return join(morningHome(), "locks");
}

/**
 * Stable identity for a repository, immune to how its path was spelled.
 * `realpathSync` because a temp dir, a symlinked worktree and a `/tmp` vs
 * `/private/tmp` spelling are all the same repository to the ledger inside it.
 */
export function repoLockKey(repo) {
  const abs = resolve(String(repo || ""));
  let real = abs;
  try {
    real = realpathSync(abs);
  } catch {
    /* not created yet — the literal path is the best identity we have */
  }
  return createHash("sha256").update(real).digest("hex").slice(0, 16);
}

/** The authority. Survives `rm -rf .stwin`. */
export function repoLockPath(repo) {
  return join(repoLockDir(), `${repoLockKey(repo)}.lock`);
}

/** The mirror. Visible to the operator; deleted by a mission archive. */
export function inRepoLockPath(repo) {
  return join(repo, ".stwin", "watch.lock");
}

function alive(pid) {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Is the process that wrote this lock RECORD still running?
 *
 * AUDIT F75 — a pid alone is not an identity. A watch killed with the machine
 * leaves its lock naming a pid; after the reboot any unrelated process of this
 * user that is handed that pid kept the repository refused for as long as it
 * lived, and launchd restarted the watch into the same refusal. So a lock
 * carries its writer's boot session and process start (lib/process-identity.js)
 * and a live pid whose kernel identity provably differs is not the holder.
 *
 * What this never does: read the clock. A live holder is refused however old
 * its lock is, exactly as before — the age of a lock is not an input here or
 * anywhere in this file. A record without the identity fields (written before
 * this change) is judged by liveness alone.
 */
export function holderAlive(record) {
  if (!record?.pid || !alive(record.pid)) return false;
  return !provablyAnotherProcess(record);
}

/**
 * A live process other than this one holding `repo`'s lock, or null.
 * `flushPendingCloud` (lib/run.js) reads it as a run in flight: the holder's
 * own run or cycle sends that close. Read-only — it never takes or clears.
 */
export function foreignRepoLockHolder(repo) {
  return foreignHolder(repo);
}

/** Is this record THIS process's own — its pid, and (when it says) its boot and start? */
function recordIsMine(record) {
  if (record?.pid !== process.pid) return false;
  const me = selfIdentity();
  for (const k of ["boot", "pid_start"]) {
    if (typeof record[k] === "string" && me[k] && record[k] !== me[k]) return false;
  }
  return true;
}

/** The bytes on disk, or null. Identity, for deciding whether a lock changed. */
function readLockRaw(p) {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

function parseLock(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readLock(p) {
  const raw = readLockRaw(p);
  return raw === null ? null : parseLock(raw);
}

/**
 * A live foreign holder in EITHER file, or null.
 * Corrupt/absent/dead is not a holder — those are reclaimable (a SIGKILLed
 * `morning watch` must never strand the repository).
 */
function foreignHolder(repo) {
  for (const p of [repoLockPath(repo), inRepoLockPath(repo)]) {
    const prior = readLock(p);
    if (prior?.pid && prior.pid !== process.pid && holderAlive(prior)) {
      return { pid: prior.pid, path: p };
    }
  }
  return null;
}

/**
 * Create `staging`, write the record, fsync it — and if any of that fails,
 * take the staging file back out before the error leaves.
 *
 * The staging name is this process's alone, so nothing else will ever remove
 * it. Both callers removed it when the rename/link failed and not when the
 * write or the fsync did — a full disk, which this machine has reached — so the
 * per-cycle refresh left one stray file per failed attempt, in ~/.morning/locks
 * AND in the mirror under `<repo>/.stwin/`. Measured 2026-09-24 under
 * `ulimit -f 0`: a 0-byte `watch.lock.<pid>.<hex>.tmp` and no `watch.lock`.
 */
function writeStaging(staging, payload) {
  const fd = openSync(staging, "wx");
  try {
    try {
      writeSync(fd, `${JSON.stringify(payload)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    try { unlinkSync(staging); } catch { /* already gone */ }
    throw e;
  }
}

/**
 * Publish a lock file ALREADY POPULATED, and fail if the name is taken.
 * Shared, not copied: `acquireManagementLease` in watch.js is the same lock one
 * layer up, and its docblock already says it is "deliberately the same
 * discipline as acquireRepoLock" — which is exactly how the defect below
 * travelled from here to there. One implementation, one place to get it right.
 *
 * WHY THIS IS NOT `open(O_CREAT|O_EXCL)`. It was, and the create was never the
 * problem — the line above it was. `acquireRepoLock` used to `unlinkSync` the
 * lockfile unconditionally before creating it, reasoning that the holder must be
 * "ours or dead or corrupt" because `foreignHolder()` had just said so. That
 * reasoning is check-then-act: `foreignHolder` is a READ, and between it and the
 * unlink another process can take the lock. The unlink then deletes a LIVE
 * holder's lockfile, and the exclusive create walks straight into a repository
 * somebody else is working in. The one-writer-per-repository guarantee this file
 * exists to provide — see the 2026-08-11 double-mission at the top — was
 * therefore not provided at all.
 *
 * `link()` fails EEXIST when the name is taken, so it is exactly as exclusive as
 * O_EXCL. What it adds is that the staging file is written and fsynced BEFORE it
 * becomes reachable under the lock name, so the lock is never visible empty.
 * That half matters for the same reason it mattered in stwin's ledger lock
 * (`stwin/src/log.js`, the pattern this follows): a waiter that reads a
 * half-created lock finds no pid, cannot ask whether the holder is alive, and
 * falls back to age — the one path on which a live holder's lock can be taken
 * away from it.
 *
 * @returns {boolean} true if this process now owns `path`.
 */
export function claimLockExclusive(path, payload) {
  const staging = `${path}.${process.pid}.${randomBytes(6).toString("hex")}`;
  writeStaging(staging, payload);
  try {
    linkSync(staging, path);
    return true;
  } catch (e) {
    if (e?.code !== "EEXIST") throw e;
    return false;
  } finally {
    // The staging name is ours alone; if the link took, it keeps the inode
    // alive under the lock name.
    try { unlinkSync(staging); } catch { /* already gone */ }
  }
}

/**
 * Replace the contents of an EXISTING lock this process holds — atomically.
 *
 * WHY NOT `writeFileSync` — measured 2026-09-17, two processes, one repository:
 *
 *     {"attempts":12876,"granted_while_holder_alive":5406,"refused":7470}
 *
 * A contender was granted the repository 5406 times while the holder was alive
 * and refreshing. `writeFileSync` is open(O_TRUNC) then write: between those two
 * syscalls the lock file EXISTS AND IS ZERO BYTES. Every guard downstream then
 * reads it correctly and concludes the wrong thing — `readLock` returns null,
 * `foreignHolder` sees no holder, `acquireRepoLock` finds no prior pid, and
 * `reclaimDeadLock` re-reads the same empty bytes, matches them against what it
 * assessed, finds no pid to ask `alive()` about, and UNLINKS A LIVE HOLDER'S
 * LOCK. The holder's next refresh is told "another morning watch holds the lock"
 * and `watchLoop` (lib/watch.js) returns — the one-writer-per-repository
 * guarantee this file exists to provide changed hands in silence.
 *
 * `claimLockExclusive` above already says why a lock must never be visible
 * empty, and `stwin/src/log.js` is the pattern: write a staging file in the SAME
 * directory (so the rename is within one filesystem and therefore atomic), fsync
 * it, then `rename` it over the name. A reader gets the old record or the new
 * one and never a window between them. The refresh path simply did not follow
 * the rule its own neighbours state, which is the whole defect.
 *
 * This closes the WINDOW. `reclaimDeadLock` below closes the CLASS: unreadable
 * bytes are not evidence that a holder died, whatever produced them.
 */
export function writeLockAtomic(path, payload) {
  const staging = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  writeStaging(staging, payload);
  try {
    renameSync(staging, path);
  } catch (e) {
    try { unlinkSync(staging); } catch { /* already gone */ }
    throw e;
  }
}

/**
 * Does this record name a pid — i.e. can `alive()` even be asked about it?
 *
 * Absent bytes (`null`) are a different thing from unreadable bytes: a lock file
 * that is not there has nothing to reclaim, while a lock file that is there and
 * says nothing is a fact we cannot interpret. Only the second is refused.
 */
function assessable(raw) {
  if (raw === null || raw === undefined) return true; // nothing there at all
  if (typeof raw !== "string" || raw.trim() === "") return false;
  const parsed = parseLock(raw);
  return Boolean(parsed && typeof parsed === "object" && parsed.pid);
}

/** How long a reclaim may be in flight before another process may take it over. */
const RECLAIM_GATE_MS = 10_000;

/**
 * How long a lock file may say nothing before its silence is itself the answer.
 *
 * THE REFUSAL BELOW HAD NO END — 2026-09-24. Refusing unreadable bytes is right
 * while they could be a write in progress, and it was right for exactly as long
 * as that. But a machine that ran the pre-merge `morning` — whose refresh was
 * `writeFileSync`, truncate then write — can be left with a ZERO-BYTE lock by
 * ENOSPC or a SIGKILL between the two syscalls, and nothing after the merge ever
 * rewrites or ages that file out. `acquireRepoLock` then refused it on every
 * attempt, whatever its age: `watchLoop` returned phase "lock", launchd's
 * KeepAlive restarted it every ThrottleInterval, `morning run` refused the same
 * way, and the only place "remove it by hand" appeared was a launchd log on a
 * stranger-installed worker nobody reads. Measured: an empty lock with mtime
 * 1970-01-01 was refused on the first call and on the second.
 *
 * What bounds it. Every writer in this file publishes a lock name only through
 * `claimLockExclusive` (link) or `writeLockAtomic` (rename), so a live holder of
 * THIS code never leaves the name empty at all. A pre-merge holder that is still
 * alive truncates on every refresh, and a truncate updates the file's mtime — so
 * its torn write is always FRESH. An unreadable lock whose mtime is older than
 * this is therefore nobody's write in progress, and it is cleared through the
 * same `.reclaim` gate and the same byte-for-byte re-read as a dead pid. Inside
 * the window it is still refused, by name.
 *
 * 5 minutes is twenty of `morning watch`'s default 15 s polls. The residual it
 * does not cover, named rather than hidden: a pre-merge holder, still alive,
 * polling slower than this, whose last truncate failed — and even that holder
 * is refused first if its in-repo mirror still names it (`foreignHolder`).
 */
export const UNREADABLE_LOCK_STALE_MS = 5 * 60_000;

/** Is the lock at `path` older than any write in progress could be? Absent/unstat-able: no.
 *  Exported for `acquireManagementLease` (lib/watch.js), which refuses the same
 *  unreadable bytes and must end that refusal at the same age, not a second one. */
export function staleEnoughToReclaim(path) {
  try {
    return Date.now() - statSync(path).mtimeMs > UNREADABLE_LOCK_STALE_MS;
  } catch {
    return false;
  }
}

/**
 * Remove a lock whose holder is provably gone — and only that lock.
 *
 * Clearing a dead holder is itself a race: two processes can read the same dead
 * record, both decide to clear it, and the second one deletes whatever the first
 * has since put there. So the removal is serialised behind its own exclusive
 * gate, and — the part that actually makes it safe — the lock is re-read under
 * that gate and removed only if it is byte-for-byte the record that was
 * assessed. Different bytes mean the world moved while we were deciding, and
 * this process then has no business deleting anything.
 *
 * The gate expires by mtime, so a process killed between taking it and releasing
 * it cannot strand the repository for ever.
 *
 * @returns {boolean} true if the caller should try to claim again.
 */
export function reclaimDeadLock(path, assessedRaw) {
  /* "NO PID IN THE FILE" IS NOT "THE HOLDER IS DEAD" — and treating it as such
   * is what let a live holder be evicted 5406 times in the 2026-09-17
   * measurement above. The only reason this function may unlink a lock is that
   * it ASKED whether the holder is alive and was told no; bytes with no pid in
   * them cannot be asked, so there is no such answer and nothing is deleted.
   * `writeLockAtomic` removes the known producer of those bytes; this removes
   * the conclusion, so a torn write from anywhere — a full disk, an older
   * holder, a half-copied home directory — cannot hand the repository away
   * either. A refusal here is recoverable by an operator; a false grant is the
   * 2026-08-11 double mission.
   *
   * Bounded by age, not forever: see `UNREADABLE_LOCK_STALE_MS`. Unreadable
   * bytes that have sat unchanged past it are nobody's write in progress. */
  if (!assessable(assessedRaw) && !staleEnoughToReclaim(path)) return false;
  const gate = `${path}.reclaim`;
  let mine = false;
  try {
    mine = claimLockExclusive(gate, { pid: process.pid, at: new Date().toISOString() });
    if (!mine) {
      let age = 0;
      try {
        age = Date.now() - statSync(gate).mtimeMs;
      } catch {
        return true; // the reclaimer finished and released; go round again
      }
      if (age <= RECLAIM_GATE_MS) return false; // someone else is on it, live
      try { unlinkSync(gate); } catch { /* another process beat us to it */ }
      return true;
    }

    const nowRaw = readLockRaw(path);
    if (nowRaw === null) return true;        // already cleared
    if (nowRaw !== assessedRaw) return true; // changed under us — reassess, do not delete
    // Still uninterpretable: refused unless it is ALSO still stale, re-measured
    // here under the gate rather than trusted from the caller's look.
    if (!assessable(nowRaw)) {
      if (!staleEnoughToReclaim(path)) return false;
      try { unlinkSync(path); } catch { /* already gone */ }
      return true;
    }
    const now = parseLock(nowRaw);
    if (now?.pid && holderAlive(now)) return true; // it is live after all; the caller will refuse
    try { unlinkSync(path); } catch { /* already gone */ }
    return true;
  } finally {
    if (mine) { try { unlinkSync(gate); } catch { /* already gone */ } }
  }
}

/**
 * Take the repository. Same pid re-acquires (refresh); a live foreign holder is
 * refused at any age — an always-on watch runs for hours and expiring it by
 * clock would hand a running mission's repo to a second supervisor. "Live" is
 * `holderAlive`: the pid answers AND its boot session and process start do not
 * provably differ from the ones the lock recorded (audit F75), so a pid handed
 * out again after a reboot is not the holder. The lock's age is never an input.
 *
 * @returns {{ok: true, path: string} | {ok: false, error: string, pid?: number}}
 */
export function acquireRepoLock(repo) {
  const durable = repoLockPath(repo);
  mkdirSync(repoLockDir(), { recursive: true, mode: 0o700 });

  // Bounded. Each pass either takes the lock, refuses, or clears exactly one
  // dead holder; an unbounded loop here would spin against a process that keeps
  // taking and dropping the lock, and a supervisor that never returns is worse
  // than one that says "another morning watch holds the lock".
  for (let attempt = 0; attempt < 4; attempt += 1) {
    // A pre-check that can only ever REFUSE. It is what still honours the
    // mirror (a holder started before the durable lock existed writes only
    // there), and because it never grants, it cannot re-introduce the
    // check-then-act it used to sit on top of. The grant is the atomic claim
    // below and nothing else.
    const held = foreignHolder(repo);
    if (held) {
      return { ok: false, pid: held.pid, error: `another morning watch holds the lock (pid ${held.pid})` };
    }

    const payload = {
      pid: process.pid,
      ...selfIdentity(),
      repo: resolve(String(repo || "")),
      acquired_at: new Date().toISOString(),
      refreshed_at: new Date().toISOString(),
    };

    if (claimLockExclusive(durable, payload)) {
      writeMirror(repo, payload);
      return { ok: true, path: durable };
    }

    const raw = readLockRaw(durable);
    const prior = parseLock(raw ?? "");
    if (prior?.pid === process.pid) {
      // Already ours. This is a refresh, not a second acquisition — and it is
      // written the same atomic way as every other refresh, because a contender
      // reading this name mid-write is exactly the 5406-eviction defect.
      writeLockAtomic(durable, payload);
      writeMirror(repo, payload);
      return { ok: true, path: durable };
    }
    if (prior?.pid && holderAlive(prior)) {
      return { ok: false, pid: prior.pid, error: `another morning watch holds the lock (pid ${prior.pid})` };
    }

    /* Bytes we cannot interpret are refused BY NAME rather than reclaimed, and
     * rather than reported as a race that did not happen (§38). A lock file that
     * exists and names no pid is not evidence about any holder — see
     * `reclaimDeadLock`. The operator is told which file to look at. */
    if (!assessable(raw) && !staleEnoughToReclaim(durable)) {
      return {
        ok: false,
        error: `watch lock ${durable} is unreadable (no pid in it) — refusing to assume its holder died;`
          + ` it is cleared automatically once it has sat unchanged for ${UNREADABLE_LOCK_STALE_MS / 60_000} minutes,`
          + " or remove it by hand once you have checked no `morning watch` is running on this repository",
      };
    }

    // Dead, or unreadable past any write in progress. This is the only branch
    // that may go round again, and it deletes nothing it has not proved is still
    // the record it assessed.
    if (!reclaimDeadLock(durable, raw)) {
      return { ok: false, error: "watch lock race — another process acquired" };
    }
  }

  return { ok: false, error: "watch lock race — another process acquired" };
}

/**
 * The mirror is best-effort: an unwritable repo must not deny a lock the
 * authority already granted.
 */
function writeMirror(repo, payload) {
  try {
    // Never through a symlink: a committed `.stwin -> <elsewhere>` put
    // watch.lock outside the repository (SEC-09 class, 2026-11-15).
    mkdirWithin(repo, join(repo, ".stwin"), { mode: 0o755 });
    // Atomic like the authority: `foreignHolder` reads the mirror too, so a
    // mirror caught mid-truncate is another way to make a live holder look
    // absent. Same defect, same fix, no second discipline.
    writeLockAtomic(inRepoLockPath(repo), payload);
  } catch {
    /* mirror only */
  }
}

/** Refresh the timestamp so operators and diagnostics can see liveness. */
export function refreshRepoLock(repo) {
  const durable = repoLockPath(repo);
  const prior = readLock(durable);
  if (prior && prior.pid !== process.pid && holderAlive(prior)) {
    return { ok: false, pid: prior.pid, error: `another morning watch holds the lock (pid ${prior.pid})` };
  }
  if (!prior) return acquireRepoLock(repo);
  // Not ours, and not live: that is a dead holder, and taking it over is an
  // ACQUISITION. Route it through the atomic claim rather than overwriting the
  // file here — a plain write is how two refreshers both end up believing they
  // hold a repository whose real owner has died.
  if (prior.pid !== process.pid) return acquireRepoLock(repo);
  const payload = {
    pid: process.pid,
    ...selfIdentity(),
    repo: resolve(String(repo || "")),
    acquired_at: prior.acquired_at || new Date().toISOString(),
    refreshed_at: new Date().toISOString(),
  };
  /* THE REFRESH IS THE DEFECT — 2026-09-17, 5406 evictions of a live holder.
   * This line used to be `writeFileSync(durable, …)`, which truncates first, and
   * every contender that read the name during that window was handed the
   * repository. `writeLockAtomic` never lets the name hold zero bytes. */
  try {
    writeLockAtomic(durable, payload);
    try { writeLockAtomic(inRepoLockPath(repo), payload); } catch { /* mirror only */ }
    return { ok: true, path: durable };
  } catch {
    return acquireRepoLock(repo);
  }
}

/** Give it back. Both files, so neither can outlive the process that took it. */
export function releaseRepoLock(repo) {
  for (const p of [repoLockPath(repo), inRepoLockPath(repo)]) {
    try {
      const prior = readLock(p);
      if (prior && prior.pid !== process.pid) continue; // never release another's
      unlinkSync(p);
    } catch {
      /* already gone */
    }
  }
}

/**
 * Does THIS process already hold it?
 *
 * `watchLoop` takes the lock and then calls into `watchOnce` → `runMission` →
 * `ensureStarted` in the same process; each of those must tell "my own loop
 * holds this" from "another process holds this", and must not release a lock it
 * did not take. The durable file answers even after `.stwin` was archived out
 * from under the run — which is exactly the case that produced the double
 * mission.
 */
export function holdsRepoLock(repo) {
  // By identity, not pid alone (audit F75): a lock from a previous boot that
  // happens to name this process's pid is not a lock this process took.
  if (recordIsMine(readLock(repoLockPath(repo)))) return true;
  return recordIsMine(readLock(inRepoLockPath(repo)));
}
