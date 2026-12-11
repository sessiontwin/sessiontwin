// Write lease manager — max concurrent writers, merge lane depth 1.

import {
  readFileSync, writeFileSync, existsSync, mkdirSync,
  openSync, closeSync, writeSync, fsyncSync, linkSync,
  renameSync, rmSync, statSync, lstatSync, unlinkSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
// One durable whole-file write for the entire runtime — see src/atomic.js
// for what a bare temp-then-rename does not survive.
import { writeFileAtomicSync } from "../atomic.js";
// The same fold validateStreams uses, so the lease and the validator agree on
// what "the same directory" is.
import { prefixesOverlap } from "./parse-streams.js";

const MAX_WRITERS = 2;

/**
 * @param {string} fleetDir — .stwin/fleet
 */
export function loadLeases(fleetDir) {
  const path = join(fleetDir, "leases.json");
  if (!existsSync(path)) {
    return { writers: [], merge: { locked: false, holder: null } };
  }
  const raw = readFileSync(path, "utf8");
  try {
    return JSON.parse(raw);
  } catch (err) {
    // Unparseable means a write was torn (before temp-then-rename landed, a
    // kill -9 mid-write could do this). Say so by name instead of surfacing a
    // bare SyntaxError: the difference matters, because this same call is on
    // the recovery path and an operator needs to know that recovery is the fix,
    // not the failure. `resetActiveLeases` handles it rather than dying.
    /* THE WAY OUT IS THE ONE THAT EXISTS.
     *
     * This used to end `Run the fleet reset to rebuild it`. There is no fleet
     * reset — not a subcommand, not a flag, not a script. `stwin fleet reset`
     * answers `usage: stwin fleet …`, so an operator holding a torn leases file
     * at 3am was sent to a command that does not exist: the defect class that
     * ended a real mission on 2026-09-18, where the one instruction a repairing
     * participant was given returned exit 127 twenty-four times.
     *
     * What actually rebuilds this file is `resetActiveLeases`, whose only caller
     * is `fleetRun` — so the recovery an operator can perform is to run the
     * fleet again, and the file is rebuilt on the way in (the LEASES_CORRUPT
     * branch there). Deleting the file by hand is equivalent, and is named too,
     * because an operator who cannot start a fleet needs a step that does not
     * require starting one.
     */
    const e = new Error(
      `fleet leases file is unreadable — it was torn by an interrupted write: ${path} (${err.message}). ` +
        `No lease can be trusted until it is rebuilt. ` +
        `\`stwin fleet run\` rebuilds it on the way in; deleting ${path} does the same ` +
        `and needs no fleet. Either is safe only while no other supervisor is running — ` +
        `a lease file rebuilt under a live fleet hands its streams' paths to somebody else.`,
    );
    e.code = "LEASES_CORRUPT";
    throw e;
  }
}

export function saveLeases(fleetDir, state) {
  mkdirSync(fleetDir, { recursive: true });
  // Durable temp-then-rename, so neither kill -9 nor power loss can leave
  // truncated JSON. It used to be a plain writeFileSync, and a torn file threw
  // in `loadLeases` AND in `resetActiveLeases` — the recovery path — leaving no
  // way back in. The fsync now behind `writeFileAtomicSync` is what closes the
  // second half of that: a rename orders the name, not the data.
  writeFileAtomicSync(join(fleetDir, "leases.json"), `${JSON.stringify(state, null, 2)}\n`);
}

/** How long a lock may be held before another process may break it. */
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 10_000;

/**
 * Run `fn` with exclusive access to leases.json.
 *
 * Every operation here is read → mutate → write, and there was nothing making
 * that sequence atomic: no lock, no fencing token, none of the machinery
 * `src/log.js` builds for the ledger. Measured with six concurrent processes
 * over eight runs, the write cap (MAX_WRITERS) was violated in 6/8 runs — up to
 * five concurrent writers where two is the maximum — and the merge lane, which
 * is what serialises promotion into the real repository, was granted to two
 * streams in 1/8. That was survivable only while a single process ran every
 * stream synchronously; a second `stwin fleet` on the same repo breaks it.
 *
 * `openSync(..., "wx")` is atomic create-or-fail on a local filesystem, which is
 * the same primitive the ledger lock relies on.
 */
/**
 * Read the lock, and say WHY it could not be read.
 *
 * THE DEFECT THIS EXISTS FOR. The waiter loop did
 * `const raw = readRaw(lock); if (raw === null) continue;` on the strength of one
 * reading of `null`: "the holder released it between my failed claim and my
 * read". There is a second reading, and it is the opposite one — the NAME
 * exists and is not a readable regular file. A directory, a dangling symlink, a
 * symlink loop: `linkSync` fails EEXIST every iteration because the name is
 * taken, `readFileSync` fails every iteration because it is not a file, and the
 * `continue` jumped over the deadline check, so LOCK_WAIT_MS was never reached.
 * Measured: both the directory and the dangling-symlink shapes span at 100% CPU
 * until `timeout 20` killed them. Every `acquireWriteLease`,
 * `releaseWriteLease` and `resetActiveLeases` hangs the coordinator that way.
 *
 * THE ERRNO CANNOT TELL THEM APART, which is why this is not a two-line fix. A
 * dangling symlink reports ENOENT — `readFileSync` follows it — exactly as a
 * released lock does. The question that separates them is not "what did the read
 * say" but "is the name still there": `lstatSync` does not follow the link, so a
 * released lock is ENOENT here too and everything else is a name that exists and
 * cannot be locked.
 *
 * @returns {{raw: string|null, why: string|null}} `why === null` with a null raw
 *          means go round and claim it: the name is GONE, or it changed hands
 *          between the read and the lstat. A non-null `why` means the name is
 *          occupied by something that can never be a lock.
 */
function readLock(p) {
  try { return { raw: readFileSync(p, "utf8"), why: null }; }
  catch (err) {
    try {
      const st = lstatSync(p);
      if (st.isSymbolicLink()) return { raw: null, why: `a symlink that does not resolve to a readable file (${err.code})` };
      if (st.isDirectory()) return { raw: null, why: "a directory" };
      // A REGULAR FILE THAT READ AS "NO SUCH FILE" IS A HANDOFF, NOT A DEFECT.
      // `readFileSync` and `lstatSync` are two calls, and a lock changes hands
      // between them: the holder unlinks (the read fails ENOENT), another
      // contender links its own lock (the lstat sees a file). Reading that as
      // "unusable" threw on ~12% of contended operations under 8 processes and
      // told the operator to delete a lock a LIVE holder owned — the cap
      // violation this lock exists to prevent. A regular file cannot answer a
      // read ENOENT on its own, so this is always the race: go round, still
      // bounded by the deadline. A file this process truly cannot read fails
      // EACCES/EPERM, not ENOENT, and is still refused below.
      if (st.isFile() && err.code === "ENOENT") return { raw: null, why: null };
      if (st.isFile()) return { raw: null, why: `a regular file this process cannot read (${err.code})` };
      return { raw: null, why: `neither a regular file nor a symlink (${err.code})` };
    } catch (lerr) {
      // The name itself is gone: the lock was released. The one case the old
      // `continue` was written for, and the only one it may still take.
      if (lerr.code === "ENOENT") return { raw: null, why: null };
      return { raw: null, why: `a name that cannot even be stat'ed (${lerr.code})` };
    }
  }
}

function readRaw(p) {
  return readLock(p).raw;
}

/**
 * "The fleet lease lock cannot be taken, and waiting will not change that."
 *
 * Its own class so the coordinator's failure is attributable. R7: the
 * alternative this replaces was not an error at all, it was silence at 100% CPU.
 */
export class LeaseLockUnusableError extends Error {
  constructor(lock, why) {
    /* THE REMEDY MUST NOT ASSERT WHAT THE ERRNO CONTRADICTS.
     *
     * This said "Remove or rename — no lease is held by it" for every cause.
     * That is true of a directory or a dangling symlink sitting at the lock's
     * name, and FALSE of EACCES/EPERM: under the isolated-participant posture
     * this runtime documents, a lock this process cannot read is most often a
     * lock a LIVE holder on another uid is using — `holderAlive` treats exactly
     * that errno as "alive" twenty lines from here. Telling the operator to
     * delete it would hand two supervisors the same tree, which is the incident
     * the whole lease exists to prevent. Found by review 2026-09-18.
     *
     * So the sentence is split: an unusable NAME is safe to clear, a permission
     * this process does not have is not, and the reader is told which one the user
     * is looking at. */
    const permission = /EACCES|EPERM/.test(String(why));
    super(
      `the fleet lease lock cannot be taken: ${lock} is ${why}.\n` +
      (permission
        ? `  This process cannot read it, which is NOT evidence that nobody holds it — under\n` +
          `  the isolated-participant posture a live holder on another uid reads exactly this\n` +
          `  way. Do NOT delete it before checking: \`ls -l ${lock}\` for its owner, and look\n` +
          `  for a running stwin fleet under that account. Clear it only once you have.`
        : `  A lock is a small regular file this runtime creates and removes. Nothing here\n` +
          `  will ever be claimable, so waiting for it is waiting forever.\n` +
          `  Remove or rename ${lock} — no lease is held by it — and run the command again.`),
    );
    this.name = "LeaseLockUnusableError";
    this.code = "STWIN_LEASE_LOCK_UNUSABLE";
    this.lock = lock;
  }
}

/**
 * Publish the lock ALREADY POPULATED — the same primitive as `src/log.js` and
 * a repo lock outside this repository, for the same reason.
 *
 * `openSync(lock, "wx")` creates the file and only THEN writes the holder into
 * it. A waiter that reads the lock inside that gap gets no parseable pid, so it
 * cannot ask whether the holder is alive and falls back to age — the one path on
 * which a live holder's lock is taken away from it. `link` fails EEXIST just as
 * `O_EXCL` does, and leaves no such gap.
 */
function claimLock(lock, mine) {
  const staging = `${lock}.${process.pid}.${randomBytes(6).toString("hex")}`;
  const fd = openSync(staging, "wx");
  try { writeSync(fd, mine); fsyncSync(fd); } finally { closeSync(fd); }
  try {
    linkSync(staging, lock);
    return true;
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    return false;
  } finally {
    try { unlinkSync(staging); } catch { /* the link, if it took, holds the inode */ }
  }
}

/**
 * Take a lock away from a holder that is provably gone — and only then.
 *
 * THE DEFECT THIS REPLACES. The claim was atomic; the break was not:
 *
 *     try { age = Date.now() - statSync(lock).mtimeMs } catch { age = LOCK_STALE_MS + 1 }
 *
 * "The lockfile vanished between my failed open and my stat" was read as "the
 * lock is infinitely old, therefore abandoned" — and the very next line unlinked
 * whatever now held that name, which by then is a DIFFERENT, LIVE process's
 * lock. Two processes then ran the critical section together and MAX_WRITERS was
 * violated. Measured: 3 granted where 2 is the cap, in 1 of 20 rounds, with the
 * trace naming it — STALE_BREAK_UNLINK, victim_live:true. One in twenty is why
 * the six-process attack test beside this file stayed green over it.
 *
 * A file that vanished is not an abandoned holder; it is a lock that has just
 * been RELEASED, and the answer is to go round and claim it, not to delete
 * whatever replaced it. So there is no longer any path from "I could not read
 * it" to "I may remove it".
 *
 * The removal itself claims the victim by `rename`, which fails ENOENT if
 * another breaker got there first, so exactly one process can break one lock;
 * and it is preceded by re-reading the bytes, so a lock that changed while this
 * process was deciding is left alone.
 */
function breakAbandoned(lock, assessedRaw) {
  if (assessedRaw === null) return false;
  if (readRaw(lock) !== assessedRaw) return false; // it moved on; reassess
  const claimed = `${lock}.broken.${process.pid}.${randomBytes(6).toString("hex")}`;
  try { renameSync(lock, claimed); } catch { return false; }
  try { unlinkSync(claimed); } catch { /* already gone */ }
  return true;
}

function withLeaseLock(fleetDir, fn) {
  mkdirSync(fleetDir, { recursive: true });
  const lock = join(fleetDir, "leases.lock");
  const deadline = Date.now() + LOCK_WAIT_MS;
  // Written into the lockfile and compared on release, so this process can only
  // ever remove the lock it actually took. Without it, a process whose lock was
  // broken underneath it deletes its successor's lock on the way out.
  const nonce = randomBytes(12).toString("hex");
  const mine = JSON.stringify({ pid: process.pid, at: new Date().toISOString(), nonce });
  // A lock is only broken after the SAME holder has been seen here unchanged for
  // LOCK_STALE_MS, so a lock that is merely busy is never mistaken for one that
  // is abandoned.
  let seen = null;
  let seenSince = Date.now();

  // The deadline is the one thing every path through this loop must pass, so it
  // is a closure rather than a line that each `continue` has to remember not to
  // jump over. The `raw === null` branch below is exactly the `continue` that
  // forgot.
  const tooLate = () => {
    if (Date.now() <= deadline) return;
    const age = Math.round((Date.now() - seenSince) / 1000);
    throw new Error(
      `could not acquire the fleet lease lock within ${LOCK_WAIT_MS}ms (held at ${lock}, ${age}s old)`,
    );
  };

  for (;;) {
    if (claimLock(lock, mine)) break;

    const { raw, why } = readLock(lock);
    if (raw === null) {
      // The name exists and can never be a lock — no amount of waiting fixes
      // that, so say so by name instead of spinning to the heat death.
      if (why !== null) throw new LeaseLockUnusableError(lock, why);
      // Released under us — claim it, do not break it. Still bounded: another
      // process taking and dropping the lock in a tight cycle must not hold this
      // one here past its deadline either.
      tooLate();
      continue;
    }

    const holder = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    if (raw !== seen) { seen = raw; seenSince = Date.now(); }

    // Provably gone beats any clock — and `holderAlive` is the only definition
    // of "gone" in this file.
    //
    // There used to be a second one, a local `alive()` whose catch-all
    // `catch { return false }` read EPERM as dead. EPERM from `kill(pid, 0)` is
    // the kernel saying THE PROCESS EXISTS and you may not signal it, which is
    // precisely the isolated-participant posture this runtime runs streams
    // under. So a live supervisor owned by another uid was judged provably gone,
    // its lock was broken on the spot, and two processes entered the mutate
    // section together — the cap violation this whole lock was built to close.
    // One predicate, used everywhere: refusing to steal is the safe direction to
    // be wrong in, and it has to be the same answer in both places or the file
    // disagrees with itself.
    const dead = holder?.pid ? !holderAlive(holder.pid) : false;
    if (dead || Date.now() - seenSince > LOCK_STALE_MS) {
      if (breakAbandoned(lock, raw)) continue;
    }

    tooLate();
    // Busy-wait briefly: these critical sections are a few milliseconds long.
    const until = Date.now() + 5;
    while (Date.now() < until) { /* spin */ }
  }

  let out;
  let lostLock = false;
  try {
    out = fn();
  } finally {
    // Never release another holder's lock.
    const held = readRaw(lock);
    let ours = false;
    try { ours = JSON.parse(held).nonce === nonce; } catch { ours = false; }
    if (ours) { try { unlinkSync(lock); } catch { /* already gone */ } }
    else lostLock = true;
  }

  // The named guard (R7), the same discipline as the ledger's "another writer
  // appended inside this one's lock". If the lock stopped being ours while we
  // were inside it, mutual exclusion did NOT hold, and every read-mutate-write
  // above may have raced. Say so by name; a cap violation that nobody can
  // attribute is the expensive kind.
  if (lostLock) {
    throw new Error(
      `the fleet lease lock was taken from this process while it held it (${lock}). ` +
      `Mutual exclusion failed; the lease state this call produced cannot be trusted.`,
    );
  }
  return out;
}

/**
 * Try to acquire a write lease for a stream.
 * @returns {{ ok: true, token: string } | { ok: false, reason: string }}
 */
export function acquireWriteLease(fleetDir, stream_key, path_prefix) {
  return withLeaseLock(fleetDir, () => acquireWriteLeaseLocked(fleetDir, stream_key, path_prefix));
}

function acquireWriteLeaseLocked(fleetDir, stream_key, path_prefix) {
  const state = loadLeases(fleetDir);
  const active = state.writers.filter((w) => !w.released);

  // `code` is the machine-readable half: the coordinator used to key its
  // retry decision off `reason.includes("cap")`, and a stream whose
  // path_prefix contained the letters "cap" (src/capture, capability…)
  // turned a genuine path conflict into a 120s poll and a wrong "timeout".
  if (active.length >= MAX_WRITERS) {
    return { ok: false, code: "cap",
      reason: `write lease cap (${MAX_WRITERS}) reached — waiting streams: ${active.map((w) => w.stream_key).join(", ")}` };
  }

  for (const w of active) {
    if (pathsConflict(w.path_prefix, path_prefix)) {
      return { ok: false, code: "path-conflict",
        reason: `path conflict with active stream ${w.stream_key} on ${w.path_prefix}` };
    }
  }

  const token = `wl_${stream_key}_${Date.now().toString(36)}`;
  // `pid` is what makes recovery distinguishable from theft. Without it
  // `resetActiveLeases` cannot tell a supervisor that died from one that is
  // still running, and it released both. See the comment on that function.
  state.writers.push({ stream_key, path_prefix, token, pid: process.pid, acquiredAt: new Date().toISOString(), released: false });
  saveLeases(fleetDir, state);
  return { ok: true, token };
}

export function releaseWriteLease(fleetDir, token) {
  return withLeaseLock(fleetDir, () => {
  const state = loadLeases(fleetDir);
  const w = state.writers.find((x) => x.token === token);
  if (w) w.released = true;
  saveLeases(fleetDir, state);
  });
}

/**
 * Merge lane — only one merge at a time.
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function acquireMergeLane(fleetDir, stream_key) {
  return withLeaseLock(fleetDir, () => {
  const state = loadLeases(fleetDir);
  if (state.merge?.locked) {
    return { ok: false, reason: `merge lane held by ${state.merge.holder}` };
  }
  state.merge = { locked: true, holder: stream_key, pid: process.pid };
  saveLeases(fleetDir, state);
  return { ok: true };
  });
}

export function releaseMergeLane(fleetDir) {
  withLeaseLock(fleetDir, () => {
    const state = loadLeases(fleetDir);
    state.merge = { locked: false, holder: null };
    saveLeases(fleetDir, state);
  });
}

/**
 * Release leases left open when a supervisor DIED mid-run — and only those.
 *
 * THIS USED TO RELEASE EVERY LEASE, INCLUDING LIVE ONES.
 *
 * `fleetRun` calls it unconditionally at startup (coordinator.js), with no repo
 * lock around the run itself. So a second `stwin fleet run` on the same repo
 * began by releasing the FIRST run's write leases and unlocking its merge lane —
 * measured going from two active writers and a held merge lane to zero and
 * unlocked — after which a third stream took both. Two supervisors then wrote
 * the same paths and merged concurrently, which is the exact collision the lease
 * file exists to prevent.
 *
 * It was not a race. It was the recovery path doing precisely what it was
 * written to do, because it had no way to tell a dead holder from a live one.
 *
 * `test/attack/a-lease-is-not-granted-twice.test.js` passes 10/10 under six
 * racing processes and always did: it exercises `acquireWriteLease`, which is
 * correct. Nothing exercised the startup reset ABOVE it, so a green suite
 * certified an invariant that was being handed away one call earlier. That is
 * worse than an untested invariant. The test beside this change therefore holds
 * a lease with the pid of a REAL live process it spawns, rather than asserting
 * on a hand-written pid that proves nothing about liveness.
 *
 * The holder's pid is now stamped at acquire time and consulted here. The
 * liveness test is the one that outside repo lock already uses, including
 * its treatment of our OWN pid as not-alive: a lease this process left behind is
 * from a previous run inside this process and is genuinely stale.
 *
 * A lease carrying NO pid was written before this change and its holder is
 * unknowable. Those are still released — that is today's behaviour, and the
 * failure mode of keeping them would be a repo permanently unable to start a
 * fleet with no way back in. One run under this code and every lease has a pid.
 */
export function resetActiveLeases(fleetDir) {
  withLeaseLock(fleetDir, () => {
  // The recovery path must survive the thing it recovers from. A torn file used
  // to throw here exactly as it did everywhere else, leaving no way back in.
  let state;
  try {
    state = loadLeases(fleetDir);
  } catch (err) {
    if (err?.code !== "LEASES_CORRUPT") throw err;
    saveLeases(fleetDir, { writers: [], merge: { locked: false, holder: null } });
    return;
  }
  let changed = false;
  const kept = [];
  for (const w of state.writers) {
    if (!w.released) {
      if (holderAlive(w.pid)) { kept.push(w.stream_key); continue; }
      w.released = true;
      changed = true;
    }
  }
  if (state.merge?.locked && !holderAlive(state.merge.pid)) {
    state.merge = { locked: false, holder: null, pid: null };
    changed = true;
  }
  if (kept.length) {
    // Say it rather than silently doing less than the caller asked: a fleet that
    // starts and immediately caps out is otherwise indistinguishable from a bug.
    process.stderr.write(
      `  ⛓ leases held by a live supervisor, not reset: ${kept.join(", ")}\n`,
    );
  }
  if (changed) saveLeases(fleetDir, state);
  });
}

/**
 * Is the process that took this lease still running?
 *
 * Same shape as that outside repo lock, deliberately, including the two
 * answers that look odd out of context:
 *   · our OWN pid is NOT alive — a lease this process left is from a previous
 *     run inside it, and is exactly what the reset exists to clear;
 *   · a missing pid is NOT alive — see the note on `resetActiveLeases`.
 * `kill(pid, 0)` throws EPERM for a live process owned by another user, which
 * counts as alive: refusing to steal is the safe direction to be wrong in.
 */
function holderAlive(pid) {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

/**
 * Two lease prefixes conflict when the filesystem would open one inside the
 * other. This was a plain string compare, so `src` and `SRC` were leased to two
 * live writers at once — one directory on case-insensitive APFS. It is asked
 * through `prefixesOverlap` (parse-streams.js) so a caller that builds a
 * manifest without `validateStreams` still meets the fold here, at the layer
 * where the second writer is admitted.
 */
function pathsConflict(a, b) {
  return prefixesOverlap(String(a ?? ""), String(b ?? ""));
}

export { MAX_WRITERS };
