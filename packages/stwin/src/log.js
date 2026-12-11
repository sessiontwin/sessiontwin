// The append-only, hash-chained event log.
// This is the only thing in the system that is written. Everything else is a fold.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { openSync, writeSync, fsyncSync, closeSync, readFileSync, existsSync,
         mkdirSync, appendFileSync, unlinkSync, renameSync, statSync, readSync, rmSync,
         linkSync, writeFileSync, chmodSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { hostname, uptime as osUptime } from "node:os";

/**
 * Write every byte, or throw. `fs.writeSync` performs ONE `write(2)` and returns
 * the count actually written; it is not guaranteed to consume the whole buffer.
 * A short write happens without an error when the filesystem fills up partway
 * through the buffer, or when the call is interrupted. The previous code
 * discarded that return value and then called `fsyncSync` — so a torn record
 * was made durable by the very call meant to guarantee integrity, and `append`
 * returned the event it believed it had written. A torn tail is terminal here:
 * every later append, read, head and reconcile throws LedgerCorrupt forever.
 *
 * Looping is the whole fix. If the loop cannot make progress, fail loudly and
 * name the condition, rather than fsyncing a half-record.
 */
function writeAllSync(fd, text) {
  const buf = Buffer.from(text, "utf8");
  let off = 0;
  while (off < buf.length) {
    let n;
    try {
      n = writeSync(fd, buf, off, buf.length - off);
    } catch (err) {
      if (err && err.code === "EAGAIN") continue;
      // A full disk is the single most likely way this throws, and it reached
      // the operator as a bare Node errno — `ENOSPC: no space left on device,
      // write` — with nothing saying which file, what it cost, or what to do.
      // The ledger is the one thing in this system that is written; when it
      // cannot be extended, the mission cannot proceed, and the message should
      // say that in those words rather than making someone decode an errno.
      if (err && (err.code === "ENOSPC" || err.code === "EDQUOT")) {
        const full = err.code === "ENOSPC" ? "the disk is full" : "the disk quota is exhausted";
        err.message =
          `${full}: the ledger could not be extended after ${off} of ${buf.length} bytes. ` +
          `Nothing was recorded, and the last complete record is still intact. ` +
          `Free space and re-run; if a record was torn by an earlier crash, ` +
          `\`stwin repair --ledger-tail --dry-run\` will show it. (${err.code})`;
      } else {
        err.message = `${err.message} (after ${off} of ${buf.length} bytes)`;
      }
      throw err;
    }
    if (!(n > 0)) {
      throw new Error(
        `short write made no progress: ${off} of ${buf.length} bytes written — refusing to fsync a torn record`,
      );
    }
    off += n;
  }
  return off;
}


/**
 * Ledger head authentication (HMAC).
 *
 * THREAT MODEL
 * ------------
 * Unkeyed hash chain: detects crash/torn write and casual edits. A writer who
 * can rewrite events.jsonl AND recompute every hash can forge a valid chain.
 *
 * Default everywhere, including the test suite: a Runtime-local key at
 * ~/.stwin/keys/ledger-hmac (0600), auto-created on first use. Env
 * STWIN_LEDGER_HMAC_KEY (≥16 chars) overrides the file key.
 *
 * Only two things produce an unkeyed ledger, and both are deliberate:
 *   - STWIN_ALLOW_UNKEYED_LEDGER=1|true|yes  (operator, per process)
 *   - new Log(dir, { hmacKey: null })        (caller, per instance)
 * A key that was required and could not be loaded throws
 * LedgerKeyUnavailableError. It never degrades to unkeyed.
 *
 * With a key: head.json carries head_hmac over seq:hash:fencingToken.
 * verifyChain() fails if the head was rewritten without the key, including a
 * stripped head_hmac on a non-empty ledger (otherwise an attacker deletes the
 * mac and forges a self-consistent hash chain).
 *
 * Back-compat: empty ledgers may lack head_hmac. Existing unkeyed missions are
 * upgraded by `upgradeLegacyHead()` once (Runtime holds the key, verifies the
 * hash chain, then signs). Accepting an unsigned head is an ARGUMENT to that
 * one method — `verifyChain({ acceptUnsignedHead: true })` — never an ambient
 * environment variable. STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD is read nowhere.
 *
 * Protects: offline verify on another machine with the key, backup integrity,
 * attackers without the key. Does NOT protect: same-UID participant who can
 * read ~/.stwin/keys (use participant OS isolation); loss/theft of the key;
 * an attacker who rewrites the entire chain AND the head with the stolen key.
 *
 * Never claim "tamper-proof" — only "keyed head authentication when a key is active".
 */

export function ledgerHmacKeyPath(home = homedir()) {
  return join(home, ".stwin", "keys", "ledger-hmac");
}

/**
 * May this process run with an unauthenticated (hash-chain-only) ledger?
 *
 * Exactly one way in: the operator sets STWIN_ALLOW_UNKEYED_LEDGER to `1`,
 * `true` or `yes`. Anything else — unset, `0`, `off`, `TRUE`, ` 1`, a typo —
 * is fail-closed, because a spelling mistake must not silently remove head
 * authentication.
 *
 * There is deliberately NO harness shortcut here. This used to read
 *
 *     if (env.NODE_TEST_CONTEXT) return true;
 *
 * which meant one settable environment variable — any value, including `0`
 * and the empty string, and set by anything that launches the runtime, not
 * only by `node --test` — turned a forged ledger from `ok:false, "head cache
 * disagrees with chain"` into `ok:true`. The suite does not need it: with no
 * key in the environment every test resolves the same Runtime-local file key
 * as production does, so the suite now exercises the keyed path instead of
 * routing around it. See test/attack/a-ledger-key-cannot-be-switched-off.test.js.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 */
export function unkeyedLedgerAllowed(env = process.env) {
  const v = env.STWIN_ALLOW_UNKEYED_LEDGER;
  return v === "1" || v === "true" || v === "yes";
}

/**
 * The key could not be loaded, and the ledger will NOT quietly continue
 * unauthenticated. Thrown rather than returned because the only alternative
 * this code used to have was `return null`, which reads at every call site as
 * "no key configured" — indistinguishable from "the key store is broken".
 */
export class LedgerKeyUnavailableError extends Error {
  /** @param {string} where @param {unknown} cause */
  constructor(where, cause) {
    const detail = cause instanceof Error ? cause.message : String(cause ?? "unknown");
    super(
      `ledger HMAC key unavailable (${where}): ${detail}\n` +
      "  refusing to fall back to an unauthenticated ledger. To proceed, either\n" +
      "    - repair the key store (dir 0700, file 0600, ≥16 chars of material), or\n" +
      "    - set STWIN_LEDGER_HMAC_KEY to ≥16 chars, or\n" +
      "    - accept a hash-chain-only ledger explicitly with STWIN_ALLOW_UNKEYED_LEDGER=1\n" +
      "      (detects crash and casual edits, NOT a deliberate rewrite).",
    );
    this.name = "LedgerKeyUnavailableError";
    this.code = "STWIN_LEDGER_KEY_UNAVAILABLE";
    this.where = where;
    this.cause = cause;
  }
}

/**
 * Ensure ~/.stwin/keys/ledger-hmac exists (0600). Returns key material.
 * @param {string} [home]
 */
export function ensureLedgerHmacKeyFile(home = homedir()) {
  const keysDir = join(home, ".stwin", "keys");
  mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(keysDir, 0o700);
  } catch { /* best-effort */ }
  const path = ledgerHmacKeyPath(home);
  if (!existsSync(path)) {
    const material = randomBytes(32).toString("hex");
    writeFileSync(path, `${material}\n`, { encoding: "utf8", mode: 0o600 });
  }
  try {
    chmodSync(path, 0o600);
  } catch { /* best-effort */ }
  const k = readFileSync(path, "utf8").trim();
  if (k.length < 16) {
    throw new Error("ledger HMAC key file is too short (<16 chars)");
  }
  return k;
}

/**
 * Resolve HMAC key for production integrity mode.
 * Order: STWIN_ALLOW_UNKEYED_LEDGER → env STWIN_LEDGER_HMAC_KEY → file key.
 *
 * `null` is returned for exactly one reason — the operator said unkeyed is
 * acceptable. Every failure path throws. It used to `catch { return null }`
 * around the key file, so an unreadable 0700 directory, a full disk or a
 * truncated key file dropped head authentication for the whole process and
 * said nothing; the next `verifyChain()` then reported `keyed: false, ok: true`
 * over a ledger nobody had authenticated. Rule 11: a check that ceases to
 * exist is worse than a check that fails.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @param {{ home?: string, allowFile?: boolean }} [opts]
 * @returns {string | null} key material, or null only when unkeyed is allowed
 * @throws {LedgerKeyUnavailableError} when a key was required and could not be loaded
 */
export function resolveLedgerHmacKey(env = process.env, opts = {}) {
  if (unkeyedLedgerAllowed(env)) return null;
  const k = String(env.STWIN_LEDGER_HMAC_KEY || "").trim();
  if (k.length >= 16) return k;
  if (k.length > 0) {
    // Set, and too short. Silently falling through to the file key signs the
    // ledger with a key the operator did not choose, and every later verify
    // against the key they *did* choose fails for a reason nothing names.
    throw new LedgerKeyUnavailableError(
      "STWIN_LEDGER_HMAC_KEY",
      new Error(`key material is ${k.length} chars; at least 16 are required`),
    );
  }
  // The caller asked for env-only resolution and the env has no key. Not a
  // failure to load anything — there was nothing to load.
  if (opts.allowFile === false) return null;
  const home = opts.home || env.HOME || homedir();
  try {
    return ensureLedgerHmacKeyFile(home);
  } catch (err) {
    throw new LedgerKeyUnavailableError(ledgerHmacKeyPath(home), err);
  }
}

/** @param {{ seq: number, hash: string, fencingToken: number }} meta */
export function signHeadMeta(meta, key) {
  return createHmac("sha256", key)
    .update(`stwin-head-v1:${meta.seq}:${meta.hash}:${Number(meta.fencingToken) || 0}`)
    .digest("hex");
}

/** @param {{ seq: number, hash: string, fencingToken: number, head_hmac?: string }} meta */
export function verifyHeadMetaAuth(meta, key, opts = {}) {
  if (!key) return { ok: true, reason: null };
  if (!meta || typeof meta.head_hmac !== "string" || !meta.head_hmac) {
    if (opts.allowLegacyMissing) return { ok: true, reason: null, legacy: true };
    return { ok: false, reason: "head auth missing" };
  }
  const expect = signHeadMeta(meta, key);
  if (meta.head_hmac !== expect) return { ok: false, reason: "head auth mismatch" };
  return { ok: true, reason: null };
}

/** Block this thread without spinning. The log is written from short-lived CLI
 *  processes, so a synchronous wait is simpler and safer than making the whole
 *  append path async. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Is this process still running?
 *
 *  `signal 0` delivers nothing — it only asks the kernel whether the pid exists and
 *  whether we may signal it. EPERM means it exists and belongs to someone else,
 *  which is still alive. Guarded to pid > 1 because a non-positive pid addresses a
 *  process *group*, which this must never do.
 */
function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code === "EPERM"; }
}

/**
 * Which boot of this machine is running, as a string, and where the answer came from.
 *
 * READ, NOT COMPUTED. This used to run `sysctl -n kern.boottime` on every platform
 * and, when that failed, fall back to `floor(now/1000 - uptime)`. On Linux there
 * is no such sysctl key, so every process importing this module printed
 * `sysctl: cannot stat /proc/sys/kern/boottime` to stderr and then COMPUTED its
 * boot time from two clocks read a few microseconds apart. Sampled across eight
 * processes the result was stable — but two clocks straddling a second boundary
 * disagree by one, and `HOST_ID` equality is what decides `pidIsOurs` in
 * `breakIfStale`. A holder whose host string is off by one second is treated as
 * FOREIGN, its live pid is never asked, and its lock is broken on age alone: a
 * stale-lock steal against a live writer, the exact shape of the 2026-08-25 lock
 * incidents.
 *
 * So the kernel is asked for the number it already holds, on each platform in
 * the one place it publishes it:
 *   linux   → the `btime` line of /proc/stat (seconds since the epoch, an integer
 *             the kernel wrote once at boot; every process reads the same bytes)
 *   others  → `sysctl -n kern.boottime`, byte-for-byte the previous behaviour on
 *             macOS, where it is the published source
 * Only when the platform's own source gives no answer is the value computed, and
 * then it is SAID, once, on stderr — because a computed boot time is a weaker
 * identity and an operator reading a lock incident deserves to know that. No
 * platform spawns a tool it does not have: Linux never runs `sysctl`.
 *
 * Every input is injectable so a test can drive the read path and the computed
 * path apart on a machine where, most seconds, they agree.
 *
 * @param {{platform?: string, readFile?: (p: string, enc: string) => string,
 *          exec?: typeof execFileSync, now?: () => number, uptime?: () => number,
 *          warn?: (msg: string) => void}} [deps]
 * @returns {{boot: string, source: "proc-stat" | "sysctl" | "computed"}}
 */
export function bootIdentity({
  platform = process.platform, readFile = readFileSync, exec = execFileSync,
  now = Date.now, uptime = osUptime, warn = (m) => process.stderr.write(m + "\n"),
} = {}) {
  if (platform === "linux") {
    try {
      const m = /^btime (\d+)$/m.exec(String(readFile("/proc/stat", "utf8")));
      if (m) return { boot: m[1], source: "proc-stat" };
    } catch { /* fall through to the computed answer, and say so */ }
  } else {
    try {
      const boot = String(exec("sysctl", ["-n", "kern.boottime"], { encoding: "utf8" })).trim();
      if (boot) return { boot, source: "sysctl" };
    } catch { /* fall through to the computed answer, and say so */ }
  }
  let boot;
  try { boot = String(Math.floor(now() / 1000 - uptime())); } catch { boot = "unknown-boot"; }
  warn(`stwin: boot time is not readable on ${platform} (`
     + (platform === "linux" ? "no btime in /proc/stat" : "sysctl kern.boottime gave nothing")
     + `); host identity uses a computed value ${boot}, which can differ by one second between processes`);
  return { boot, source: "computed" };
}

/**
 * Which machine, and which boot of it, is asking.
 *
 * A pid is only meaningful on the host that issued it. A repository on
 * a synced-drive path means a lockfile can be written by one device and inspected
 * by another, where that pid belongs to a different process or to nothing at
 * all — and `processAlive` would answer confidently about the wrong thing, in
 * both directions: wedging on a stranger's live pid, or breaking a lock whose
 * holder is alive on the other machine. The boot time distinguishes reboots on
 * the same host, where pids are reissued from the start.
 *
 * `HOST_BOOT_SOURCE` says which of `bootIdentity`'s paths produced it, so a test
 * can tell a read identity from a computed one without re-deriving it.
 */
const BOOT = bootIdentity();
export const HOST_BOOT_SOURCE = BOOT.source;
export const HOST_ID = `${hostname()}#${BOOT.boot}`;

// Monotonic per-process suffix for head-meta temp files. Two writes from the
// same process must not share a temp path either.
let writeSeq = 0;

export class LockTimeout extends Error {
  constructor(ms) { super(`could not acquire the ledger lock within ${ms}ms`); this.name = "LockTimeout"; }
}

/**
 * A writer whose lease has been superseded tried to append.
 *
 * This is the split-brain guarantee. A participant that was declared dead may
 * still be alive enough to write; its fencing token is stale, and the ledger —
 * not the caller — is what refuses it.
 */
export class StaleWriter extends Error {
  constructor(given, current) {
    super(`fencing token ${given} is stale; the current lease holds ${current}. This writer was superseded.`);
    this.name = "StaleWriter";
    this.given = given; this.current = current;
  }
}

/**
 * The bytes on disk are not a ledger.
 *
 * A kill between an event's bytes reaching the disk and its newline leaves a
 * fragment, while `head.json` still points at the last good event. `append()`
 * trusted that cache, opened the file in "a" mode, and fused the next event onto
 * the fragment — one line holding the tail of one event and the head of another,
 * destroying both. `read()`, `fold()` and `verifyChain()` then threw for the rest
 * of the mission. One crash, total loss, and no way back.
 *
 * A torn ledger is refused loudly instead: the mission stops, which is a state
 * an operator can act on.
 */
export class LedgerCorrupt extends Error {
  constructor(reason, line = null) {
    super(`the ledger is corrupt: ${reason}`);
    this.name = "LedgerCorrupt";
    this.line = line;
    /** The reason without the prefix, so a caller can name it in its own sentence. */
    this.reason = reason;
  }
}

/** The hash a chain starts from. An empty log's head is this. */
export const GENESIS = "0".repeat(64);

/**
 * The on-disk ledger format this build writes and understands.
 *
 * WHY THIS EXISTS. A record is `{seq, ts, actor, type, prev, hash}` plus its
 * payload, and its hash covers all of it. There is therefore no way to add a
 * field to a record later: every existing hash would change, and the chain — the
 * thing the whole product rests on — would break for every ledger ever written.
 * Migration by rewriting history is not available to us, by construction and on
 * purpose.
 *
 * That is fine. What was NOT fine is what a build meeting a ledger from a
 * different version would say about it. Audited 2026-08-21: take a valid ledger,
 * add one field the way a future writer would, re-chain it correctly, and this
 * build reports
 *
 *     { ok: false, seq: 2, reason: "payload tampered" }
 *
 * — the same verdict, in the same words, as a forgery. An operator upgrading or
 * rolling back would be told their evidence had been attacked. That is the worst
 * available answer: it is alarming, it is wrong, and it points at the wrong fix.
 *
 * So the version lives in the head cache, which is a sidecar and not part of the
 * chain, and is checked BEFORE the chain is walked. A ledger with no marker is
 * format 1 — every ledger written before today, and correctly so.
 *
 * The marker is not signed, deliberately. Signing it would only move the
 * question: an attacker who can write `head.json` can already strip the whole
 * file, which `verifyChain` already reports as `head auth missing`. The marker
 * exists to tell VERSIONS apart, not to tell attackers apart, and a field that
 * defends against the wrong threat is how a reader ends up trusting it for
 * something it never provided.
 */
export const LEDGER_FORMAT = 1;

/**
 * How far back from the end of the file `tailEvent()` reads to find the last
 * record — and therefore, today, the largest event this ledger can carry.
 *
 * ── 2026-08-31. NAMED BECAUSE IT IS A CEILING, NOT A TUNING KNOB. ──────────
 *
 * `append()` verifies its own write landed by calling `tailEvent()`, and
 * `tailEvent()` returns `null` for "the window could not settle it" — a
 * mid-line window, a missing terminator, OR a record larger than the window.
 * `append()` cannot tell those apart, so an event bigger than this throws
 * `LedgerCorrupt` blaming "another writer appended inside this one's lock",
 * which is a false accusation: nothing raced, the record simply did not fit.
 * Measured 2026-08-31 with a 76 KB payload.
 *
 * Exported so the one writer that produces a payload anywhere near this size
 * (`sealToolchainBaseline`, src/supervise.js) can measure itself against the
 * real number instead of a copy of it that drifts.
 */
export const LEDGER_TAIL_WINDOW = 64 * 1024;

/**
 * The largest serialised record (`JSON.stringify(event) + "\n"`, in UTF-8
 * bytes) `append()` will write.
 *
 * ── 2026-10-11. REFUSED BEFORE THE WRITE, NOT DISCOVERED AFTER IT. ─────────
 *
 * Above, the 2026-08-31 note named the ceiling; it did not move where the
 * ceiling bit. `append()` still wrote and fsynced the record, then failed its
 * own landed check, then threw before `writeHeadMeta`. The bytes stayed on
 * disk and the head did not describe them, so every later command saw "head
 * cache disagrees with chain" and exited 8 — forged, for good. Measured
 * 2026-10-11 with a 70 KB `shell.run` heredoc through `stwin effect propose`:
 * the propose exited 1, and `stwin status` exited 8 on every call after it.
 *
 * The margin below the window is headroom, not arithmetic: a record that fits
 * the window exactly is read back correctly today, and a kilobyte under it
 * stays correct if the window is ever read with a leading partial line. The
 * two producers that budget for size (src/supervise.js, the `MissionCreated`
 * of bin/stwin.js) budget their payload at `LEDGER_TAIL_WINDOW - 2048`, which
 * this leaves room for.
 */
export const LEDGER_RECORD_MAX_BYTES = LEDGER_TAIL_WINDOW - 1024;

/** The only `ts` shape `append()` writes: `new Date().toISOString()`. */
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** How long a head.json temp must sit untouched, its writer gone, before the
 *  ledger repair treats it as a killed writer's leftover. */
export const STALE_HEAD_TEMP_MS = 60_000;

/**
 * This event does not fit in one ledger record, and nothing was written.
 *
 * Distinct from `LedgerCorrupt` on purpose: the ledger is fine, it is the event
 * that is wrong, and the remedy (make the event smaller) is the caller's — not
 * an operator repairing a chain. Nothing is truncated to make it fit: a
 * `shell.run` command shortened here would match exact-set envelopes the real
 * command does not, which is a widening of what a human approved.
 */
export class EventTooLarge extends Error {
  constructor(type, bytes, limit) {
    super(`event ${type} is ${bytes} bytes; one ledger record may be at most ${limit} bytes. ` +
      `Nothing was written — the ledger and its head are unchanged. Make the event smaller; ` +
      `it is not truncated, because a shortened command is a different command.`);
    this.name = "EventTooLarge";
    this.code = "STWIN_EVENT_TOO_LARGE";
    this.type = type;
    this.bytes = bytes;
    this.limit = limit;
  }
}

/**
 * Deterministic JSON: keys sorted, recursively, `undefined` dropped.
 * Two structurally equal values must always serialise identically, or the hash
 * chain means nothing.
 *
 * It must also agree with what comes back off disk. The hash is computed over
 * the in-memory payload and re-checked over the *parsed* one, so any value whose
 * JSON round trip is not the identity made the ledger accuse itself: one
 * `new Date()` in a payload — `{}` on the way out, a string on the way back —
 * and `verifyChain()` reported "payload tampered" forever on a log nobody had
 * touched. An integrity signal that cries wolf is worse than none, because the
 * operator learns to ignore the one line that matters.
 *
 * So this mirrors `JSON.stringify` exactly where they used to differ: `toJSON`
 * is honoured, and a hole in an array is `null` rather than nothing at all.
 * @param {unknown} v
 * @returns {string}
 */
export function canonical(v) {
  if (v !== null && typeof v === "object" && typeof v.toJSON === "function") v = v.toJSON();
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) {
    // `[1, , 2]` serialises as `[1,null,2]`, so it must hash that way too —
    // and `[undefined]` must not collide with `[]`.
    return "[" + Array.from(v, (x) => (x === undefined ? "null" : canonical(x))).join(",") + "]";
  }
  const keys = Object.keys(v).filter((k) => v[k] !== undefined && typeof v[k] !== "function").sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
}

/**
 * @param {string} prev  hash of the preceding event, or GENESIS
 * @param {object} core  the event without its `prev`/`hash` fields
 * @returns {string} sha256 hex
 */
export function hashEvent(prev, core) {
  return createHash("sha256").update(prev + canonical(core)).digest("hex");
}

/**
 * Parse ledger text exactly as `Log.read()` does — `read()` calls this. There
 * is ONE parser on purpose: the D6 repair once had its own, which skipped blank
 * lines that `read()` refuses, so it re-signed a head over a ledger the verifier
 * then called unparseable (A5). Anything that decides about a ledger's bytes
 * parses them here.
 * @param {string} raw
 * @returns {object[]}
 * @throws {LedgerCorrupt}
 */
export function parseLedgerText(raw) {
  const text = raw.trim();
  if (!text) return [];
  return text.split("\n").map((l, i) => {
    let v;
    try { v = JSON.parse(l); }
    catch { throw new LedgerCorrupt(`record ${i + 1} does not parse`, i + 1); }
    // A line that parses is not therefore a record. `null` parsed, and every
    // reader then dereferenced it — `walkChain` destructured it, `fold` and the
    // fence scan read `.type` — so `verifyChain()`, whose contract is a verdict
    // and not an exception, threw a TypeError and `stwin status`/`stwin repair`
    // died with a stack trace instead of naming the damage. Refused here, at the
    // one parser, so every reader takes the existing LedgerCorrupt path.
    if (v === null || typeof v !== "object" || Array.isArray(v)) {
      throw new LedgerCorrupt(`record ${i + 1} is not a record`, i + 1);
    }
    return v;
  });
}

/**
 * Walk a chain from genesis exactly as `verifyChain()` does — `verifyChain()`
 * calls this. `index` is the 1-based position of the record that broke it.
 * @param {object[]} events
 * @returns {{ok: true, events: number, head: string, fencingToken: number}
 *          |{ok: false, seq: unknown, index: number, reason: string}}
 */
export function walkChain(events) {
  let prev = GENESIS;
  let expectedSeq = 1;
  let fencingToken = 0;
  for (const e of events) {
    const { prev: p, hash, ...core } = e;
    if (p !== prev) return { ok: false, seq: e.seq, index: expectedSeq, reason: "prev-hash mismatch" };
    if (e.seq !== expectedSeq) return { ok: false, seq: e.seq, index: expectedSeq, reason: "sequence gap" };
    if (hashEvent(prev, core) !== hash) return { ok: false, seq: e.seq, index: expectedSeq, reason: "payload tampered" };
    if (e.type === "LeaseAcquired" && typeof e.payload?.fencingToken === "number") {
      fencingToken = e.payload.fencingToken;
    }
    prev = hash;
    expectedSeq++;
  }
  return { ok: true, events: expectedSeq - 1, head: prev, fencingToken };
}

/**
 * Would `text` with `head` written beside it verify? The repair asks this of
 * the ledger it is ABOUT to leave, before it writes anything, using the same
 * parser and chain walk as `verifyChain()`.
 * @returns {{ok: boolean, reason?: string}}
 */
export function verifyLedgerCandidate(text, head) {
  let events;
  try { events = parseLedgerText(text); }
  catch (e) { if (e instanceof LedgerCorrupt) return { ok: false, reason: e.reason }; throw e; }
  if (events.some((e) => !e || typeof e !== "object" || Array.isArray(e))) return { ok: false, reason: "a line is not a record" };
  const w = walkChain(events);
  if (!w.ok) return { ok: false, reason: `${w.reason} at record ${w.index}` };
  if (w.events !== head.seq || w.head !== head.hash) return { ok: false, reason: "the head would not describe the chain's end" };
  if (w.fencingToken !== head.fencingToken) return { ok: false, reason: "the head would not carry the chain's fencing token" };
  return { ok: true };
}

/**
 * The key's signature over a `LedgerRepaired` record: every field of it except
 * its own hash and the seal itself. A repair killed between its two writes
 * leaves this record past a head that has not moved — and only a record this
 * key sealed may finish that repair. A writer without the key can chain a
 * record that SAYS LedgerRepaired; it cannot seal one. Exported for tests that
 * must build a correctly sealed record to prove the checks AFTER the seal; it
 * grants nothing a holder of the key could not already do.
 */
export function sealRepairRecord(coreWithPrev, key) {
  const { payload, ...rest } = coreWithPrev;
  const { seal: _seal, ...unsealed } = payload && typeof payload === "object" ? payload : {};
  return createHmac("sha256", key)
    .update(`stwin-ledger-repair-v1:${canonical({ ...rest, payload: unsealed })}`)
    .digest("hex");
}

/** Is `ev` a LedgerRepaired record sealed by `key`? */
function openRepairSeal(ev, key) {
  if (!key || !ev || typeof ev.payload !== "object" || ev.payload === null) return false;
  const seal = ev.payload.seal;
  if (typeof seal !== "string" || !/^[0-9a-f]{64}$/.test(seal)) return false;
  const { hash: _hash, ...coreWithPrev } = ev;
  return timingSafeEqual(Buffer.from(seal, "hex"), Buffer.from(sealRepairRecord(coreWithPrev, key), "hex"));
}

/**
 * Drop an unterminated trailing record, and nothing else.
 *
 * A torn tail is terminal today: `assertIntact` throws, and every later append,
 * read, head and reconcile throws with it, forever. There is no way back — and
 * `stwin repair` cannot help, because its first act is `log.read()`, which
 * throws too. A crash or a full disk between two bytes ends the mission.
 *
 * A torn TAIL is the one corruption an append-only log can safely repair:
 * nothing follows it, so no committed record depends on it, and the chain up to
 * the previous terminator is untouched. Everything else — a bad hash, a
 * sequence gap, an unparseable record in the MIDDLE — is refused here, because
 * repairing those would mean deciding what the history should have been.
 *
 * Returns what was removed so the caller can show the operator the bytes it
 * destroyed. Destroying data silently is not a repair.
 *
 * `append` is written after the surviving prefix IN THE SAME RENAME, so the
 * D6 repair records its `LedgerRepaired` event in the one write that removes
 * the fragment — a kill can leave the file before or after, never between.
 *
 * The prefix is judged by `parseLedgerText()` and `walkChain()`, the functions
 * `read()` and `verifyChain()` use; a blank line or a sequence gap before the
 * tear is damage that is not confined to the tail.
 *
 * @param {string} file  path to the JSONL ledger
 * @param {{append?: string}} [opts]
 * @returns {{repaired: boolean, reason: string, droppedBytes: number, dropped: string, keptRecords: number}}
 */
export function repairTornTail(file, { append = "" } = {}) {
  let size;
  try { size = statSync(file).size; }
  catch { return { repaired: false, reason: "no ledger at that path", droppedBytes: 0, dropped: "", keptRecords: 0 }; }
  if (!size) return { repaired: false, reason: "the ledger is empty — nothing to repair", droppedBytes: 0, dropped: "", keptRecords: 0 };

  const raw = readFileSync(file, "utf8");
  if (raw.endsWith("\n")) {
    return {
      repaired: false,
      reason: "the last record is terminated — this ledger is not torn, so nothing here is safe to remove",
      droppedBytes: 0, dropped: "", keptRecords: raw.split("\n").filter(Boolean).length,
    };
  }

  const cut = raw.lastIndexOf("\n");
  const kept = cut === -1 ? "" : raw.slice(0, cut + 1);
  const dropped = raw.slice(cut + 1);

  // Everything that survives must already be sound. If the damage reaches
  // further back than the final record, this is not a torn tail and refusing is
  // the only honest answer.
  const refuse = (reason) => ({ repaired: false, reason, droppedBytes: 0, dropped: "", keptRecords: 0 });
  let events;
  try { events = parseLedgerText(kept); }
  catch (e) {
    if (e instanceof LedgerCorrupt) return refuse(`${e.reason} — the damage is not confined to the tail`);
    throw e;
  }
  const bad = events.findIndex((e) => !e || typeof e !== "object" || Array.isArray(e));
  if (bad !== -1) return refuse(`record ${bad + 1} is not a record — the damage is not confined to the tail`);
  const w = walkChain(events);
  if (!w.ok) return refuse(`the chain breaks at record ${w.index} — the damage is not confined to the tail`);

  // Write the surviving prefix through a temp file, so the repair itself cannot
  // be the thing that truncates the ledger.
  writeLedgerAtomically(file, kept + append);

  return {
    repaired: true,
    reason: "removed one unterminated trailing record; the chain before it verified",
    droppedBytes: Buffer.byteLength(dropped, "utf8"),
    dropped,
    keptRecords: events.length,
  };
}

/** Replace the whole ledger file in one rename, fsynced. Never a truncation in place. */
function writeLedgerAtomically(file, text) {
  const tmp = `${file}.repair-${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    const fd = openSync(tmp, "w");
    try { writeAllSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, file);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing left to clean */ }
    throw err;
  }
  // A directory fsync makes the rename itself durable. Not available on every
  // platform; the rename is atomic either way.
  try { const dfd = openSync(dirname(file), "r"); try { fsyncSync(dfd); } finally { closeSync(dfd); } }
  catch { /* best effort */ }
}

/**
 * The append-only, hash-chained mission ledger — the only thing in the system
 * that is written. Everything else is a fold over it.
 *
 * Backed by a plain JSONL file so it can be read, grepped and audited without
 * this code.
 */
export class Log {
  /**
   * @param {string} dir
   * @param {{now?: () => string, hmacKey?: string | null, home?: string}} [opts]
   *   hmacKey: null disables keyed head; string forces key; undefined → resolveLedgerHmacKey().
   *   home: Runtime HOME for default file key (tests inject a temp home).
   */
  constructor(dir, { now, hmacKey, home, faultAfterEventFsync, faultAfterRepairRecord } = {}) {
    this.now = now || (() => new Date().toISOString());
    // TEST-ONLY fault injection: called after an appended record is fsynced and
    // before head.json is renamed into place — the D6 crash window. Only a
    // FUNCTION arms it. Every channel a mission can write through (environment,
    // contract.json, policy, argv, a file under .stwin/) carries data, never a
    // function, and no shipped call site passes this option; both are asserted
    // by test/attack/a-crash-between-an-event-and-its-head-is-recoverable.test.js.
    this._faultAfterEventFsync = typeof faultAfterEventFsync === "function" ? faultAfterEventFsync : null;
    // TEST-ONLY, same rule: called after a repair's LedgerRepaired record is
    // renamed into events.jsonl and before the head is signed at it — the
    // repair's own crash window.
    this._faultAfterRepairRecord = typeof faultAfterRepairRecord === "function" ? faultAfterRepairRecord : null;
    this.dir = dir;
    this.file = join(dir, "events.jsonl");
    this.hmacKey = hmacKey !== undefined
      ? hmacKey
      : resolveLedgerHmacKey(process.env, { home: home || process.env.HOME || undefined });
    mkdirSync(dir, { recursive: true });
    if (!existsSync(this.file)) appendFileSync(this.file, "");
  }

  /**
   * Every event, in order. @returns {object[]} @throws {LedgerCorrupt}
   *
   * A RECORD STILL BEING WRITTEN IS NOT A CORRUPT LEDGER (QA-08).
   *
   * `append()` writes under the lock; this reads outside it, for the reason
   * `verifyChain()` gives (a lockfile created and removed is a write, and the
   * read paths promise none). The supervisor polls `head()` every 25 ms while a
   * participant PROCESS appends, so a read can land between the first and last
   * byte of a record — and the unterminated half it sees used to be reported
   * as `record N does not parse` about an intact ledger. Measured with a
   * second-process writer: 1 in 93,986 reads (200 B records), 4 in 23,292 (6 KB).
   *
   * So exactly ONE refusal is taken again: the record that failed is the LAST
   * line, it has NO terminator, and the ledger was NOT at rest while it was read
   * (a writer holds the lock, or the file changed under the read). That is the
   * only shape a write in progress can leave. Everything else is refused as it
   * always was, at once: a bad record in the middle, a bad last record that
   * is terminated (its writer finished), and an unterminated last record on a
   * ledger at rest (a crash-torn tail — `repairTornTail()` exists for that).
   * The wait is bounded, and at the bound the same refusal stands, so this can
   * turn a misread into the true ledger and never a torn tail into a shorter
   * one. Inside this process's own lock nothing else can be writing, and the
   * lockfile there is our own, so no wait.
   * Guarded by test/attack/a-record-still-being-written-is-not-a-corrupt-ledger.test.js.
   */
  read() {
    const deadline = Date.now() + 3_000;
    for (;;) {
      const before = this.ledgerStamp();
      const raw = readFileSync(this.file, "utf8");
      try { return parseLedgerText(raw); }
      catch (e) {
        if (!(e instanceof LedgerCorrupt) || this._lockHeld) throw e;
        const unterminatedLast = !raw.endsWith("\n") && e.line === raw.trim().split("\n").length;
        if (!unterminatedLast) throw e;
        const atRest = this.ledgerStamp() === before && !existsSync(this.file + ".lock");
        // Known cost, not changed here: head() is synchronous, so a writer stalled mid-record can block a poller's event loop for up to 3 s.
        if (atRest || Date.now() > deadline) throw e;
        sleepSync(2);
      }
    }
  }

  /**
   * Refuse to extend a ledger whose last record is torn.
   *
   * Cheap: one byte, to see whether the file ends where a record ends. The
   * fallback read only happens when the tail window could not settle it.
   * @throws {LedgerCorrupt}
   */
  assertIntact() {
    let size;
    try { size = statSync(this.file).size; } catch { return; }
    if (!size) return;

    const buf = Buffer.alloc(1);
    const fd = openSync(this.file, "r");
    try { readSync(fd, buf, 0, 1, size - 1); } finally { closeSync(fd); }
    if (buf.toString("utf8") !== "\n") {
      throw new LedgerCorrupt("the last record has no terminator — it was torn by a crash mid-append");
    }
    // `null` here means the tail window could not decide (a record larger than
    // the window); a full read settles it, and throws if it really is torn.
    if (this.tailEvent() === null) this.read();
  }

  /** The last event, or null on an empty log. @returns {object|null} */
  head() {
    const e = this.read();
    return e.length ? e[e.length - 1] : null;
  }

  /**
   * Append an event and fsync before returning.
   *
   * Callers that are about to touch the world depend on this having reached the
   * disk — that single ordering is the whole recovery guarantee.
   * @param {string} type
   * @param {object} payload
   * @param {string} [actor]
   * @returns {object} the event, with its seq and hash
   */
  append(type, payload, actor = "runtime", { fencingToken } = {}) {
    return this.withLock(() => {
      // Never extend a ledger whose last record is torn.
      this.assertIntact();

      // Read the head *inside* the lock. Reading it outside is what let two
      // concurrent writers derive the same seq and the same prev-hash, and the
      // chain broke at the second event.
      const h = this.headMeta();

      // A presented token must be a number before it can be compared. `NaN <
      // anything` is false, so `Number(process.env.STWIN_FENCING_TOKEN)` on an
      // unset variable used to sail straight through this check — the guard
      // would not fail, it would cease to exist, which is the worse of the two.
      if (fencingToken !== undefined) {
        if (!Number.isFinite(fencingToken) || fencingToken < h.fencingToken) {
          throw new StaleWriter(fencingToken, h.fencingToken);
        }
      }

      // The frontier has a floor. `nextToken` used to be last-wins, so a
      // superseded writer could append its own `LeaseAcquired` carrying a lower
      // number and re-admit itself — and `fold()` and `rebuildHeadMeta()` agreed
      // with it, so rebuilding from the log did not help. A lease may only ever
      // move the frontier forward.
      if (type === "LeaseAcquired" && typeof payload?.fencingToken === "number"
          && payload.fencingToken <= h.fencingToken) {
        throw new StaleWriter(payload.fencingToken, h.fencingToken);
      }

      const core = {
        seq: h.seq + 1,
        ts: this.now(),
        actor,
        type,
        payload,
      };
      const event = { ...core, prev: h.hash, hash: hashEvent(h.hash, core) };

      // Serialise BEFORE the file is opened, and refuse a record the landed
      // check below could not read back. Refusing here leaves events.jsonl and
      // head.json exactly as they were; refusing after the write is what used
      // to leave an orphaned record and a mission that read as forged forever.
      const line = JSON.stringify(event) + "\n";
      const bytes = Buffer.byteLength(line, "utf8");
      if (bytes > LEDGER_RECORD_MAX_BYTES) throw new EventTooLarge(type, bytes, LEDGER_RECORD_MAX_BYTES);

      const fd = openSync(this.file, "a");
      try {
        writeAllSync(fd, line);
        fsyncSync(fd); // durability point. Not optional.
      } finally {
        closeSync(fd);
      }

      // The record is durable and head.json does not yet describe it. A kill
      // here is what `repairInterruptedAppend()` exists to recover (D6).
      if (this._faultAfterEventFsync) this._faultAfterEventFsync(event);

      // Did we actually land where we thought we would?
      //
      // Everything above assumes exclusive access between reading the head and
      // writing. If that assumption ever fails, the damage is silent: two
      // writers derive the same seq, both append, and nothing notices until
      // someone counts. CI counted, once, and reported `24 !== 25` from a test
      // with no way to say who else had been inside.
      //
      // O_APPEND makes the write itself atomic, so the tail after our write is
      // either our event or somebody's later one. If it is not ours, a second
      // writer was in here with us — the mutual exclusion this whole class rests
      // on did not hold, and continuing would extend a chain from a hash that is
      // no longer the head. Refuse, and say so (R7). A guard that turns silent
      // corruption into a named failure is worth more than one that prevents a
      // race nobody can reproduce.
      //
      // `null` from the tail window means "the window could not settle it", not
      // "nothing is there". A full read settles it, as in assertIntact(), and
      // throws LedgerCorrupt itself if the file really is unparseable.
      let landed = this.tailEvent();
      if (landed === null) {
        const all = this.read();
        landed = all.length ? all[all.length - 1] : null;
      }
      if (!landed || landed.hash !== event.hash) {
        throw new LedgerCorrupt(
          `another writer appended inside this one's lock — expected seq ${event.seq} ` +
          `(${event.hash.slice(0, 12)}) at the head, found ` +
          (landed ? `seq ${landed.seq} (${landed.hash.slice(0, 12)})` : "nothing") +
          `. Mutual exclusion failed; the chain is not safe to extend.`);
      }

      // A lease event is what moves the fencing frontier.
      const nextToken = type === "LeaseAcquired" && typeof payload?.fencingToken === "number"
        ? payload.fencingToken : h.fencingToken;
      this.writeHeadMeta({ seq: event.seq, hash: event.hash, fencingToken: nextToken });
      // We wrote this event, so we know the frontier it leaves behind without
      // re-reading the ledger to find out.
      this._fenceAt = { hash: event.hash, token: nextToken };
      return event;
    });
  }

  // ── Locking ─────────────────────────────────────────────────────────────
  //
  // An exclusive-create lock file. Crude, portable, and correct for the one
  // thing that matters: only one process may be between reading the head and
  // writing the next event.

  /** @template T @param {() => T} fn @returns {T} */
  withLock(fn, { timeoutMs = 10_000, staleMs = 30_000, holdMs = 1_000 } = {}) {
    const lock = this.file + ".lock";
    const deadline = Date.now() + timeoutMs;
    // What this waiter has been watching. A lock is only ever broken after the
    // same holder has been seen here, unchanged, for `holdMs` — so a lock that
    // is merely busy is never mistaken for one that is abandoned.
    const watch = { nonce: undefined, since: Date.now() };
    // A token unique to this acquisition, written into the lockfile. Release
    // compares it, so a holder can only ever remove the lock it actually took.
    const nonce = randomBytes(12).toString("hex");
    const mine = JSON.stringify({ pid: process.pid, at: Date.now(), nonce, host: HOST_ID });

    for (;;) {
      try {
        // Publish the lock ALREADY POPULATED, by writing a private file and
        // hard-linking it into place. `link` fails EEXIST if the lock is held,
        // so it is exactly as exclusive as `open(O_CREAT|O_EXCL)` was — but it
        // never leaves an *empty* lockfile visible.
        //
        // That window mattered. `open(lock,"wx")` creates the file, and only
        // then is the holder's identity written into it. A waiter that read the
        // lock inside that gap got no parseable pid, and `breakIfAbandoned` has
        // no one to ask about liveness in that case, so it falls back to the
        // lockfile's age — the one path on which a *live* holder's lock can be
        // taken away from it. Two writers then sit inside the critical section,
        // read the same head, and derive the same seq. Observed on CI as
        // `no two events may share a sequence number  24 !== 25`.
        //
        // With the link form there is no gap: the file is complete before it is
        // reachable under the lock name, so the age fallback is only ever
        // reached by a lock whose holder really did die.
        const staging = `${lock}.${process.pid}.${nonce}`;
        const fd = openSync(staging, "wx");
        try { writeSync(fd, mine); fsyncSync(fd); } finally { closeSync(fd); }
        try {
          linkSync(staging, lock);
          break;
        } finally {
          // The staging name is ours alone; the link (if it succeeded) keeps the
          // inode alive under the lock name.
          try { unlinkSync(staging); } catch { /* already gone */ }
        }
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
        if (!this.breakIfAbandoned(lock, staleMs, watch, holdMs)) {
          if (Date.now() > deadline) throw new LockTimeout(timeoutMs);
          sleepSync(2 + Math.floor((Date.now() % 7)));
        } else if (Date.now() > deadline) {
          // The break succeeded but our budget is gone; refuse rather than
          // livelock against whoever keeps re-taking it.
          throw new LockTimeout(timeoutMs);
        }
      }
    }

    // Held-by-me: a `verifyChain()` reached from inside this critical section
    // (repairs diagnose through it) sees this process's own lockfile, and must
    // not wait on itself to finish.
    const outer = this._lockHeld;
    this._lockHeld = true;
    try { return fn(); }
    finally { this._lockHeld = outer; this.releaseLock(lock, nonce); }
  }

  /**
   * Remove a lock whose holder is provably gone. @returns {boolean} whether it did.
   *
   * Liveness used to be the lockfile's mtime and nothing else:
   *
   *     if (Date.now() - statSync(lock).mtimeMs > staleMs) { unlinkSync(lock); continue; }
   *
   * which is wrong in both directions. A holder that had *died* still wedged every
   * writer for the full `staleMs`. And a live holder's lock was stolen the moment it
   * looked old — without the holder being told, so it carried on working inside a
   * critical section a second writer had just entered. Three real processes were
   * observed inside together, and from the moment the first one left, two were
   * inside with no lockfile at all.
   *
   * The holder's process is the signal. Age is kept only for the one case it is
   * still fit for: a lockfile with no readable pid, which is what a crash between
   * create and write leaves behind, and which must not be permanent.
   */
  /**
   * @param {{nonce: string|null, since: number}} watch  what THIS waiter has been
   *   watching, carried across retries. Breaking requires continuous observation
   *   of one identity; see below.
   */
  breakIfAbandoned(lock, staleMs, watch, holdMs) {
    let mtimeMs;
    try { mtimeMs = statSync(lock).mtimeMs; }
    catch { return true; }              // already gone — retry immediately

    let holder = null;
    try { holder = JSON.parse(readFileSync(lock, "utf8")); } catch { /* unreadable */ }
    const pid = holder && Number.isInteger(holder.pid) && holder.pid > 1 ? holder.pid : null;
    const nonce = holder && typeof holder.nonce === "string" ? holder.nonce : null;

    // Which lock am I looking at? Not "is there a lock" — *which one*.
    //
    // This is the fix for a race that put two writers inside the critical
    // section, proven from a trace rather than argued:
    //
    //   52768  releases its lock, unlinks it, and exits
    //   52687  had already read the lockfile and seen pid=52768
    //   52687  asks processAlive(52768) -> false, and unlinks "the" lock
    //   52708  ACQUIRED           <- but the lock 52687 deleted was a SUCCESSOR's
    //   52686  ACQUIRED           <- so both of these got in, 9ms apart
    //   52708  SEQ 4 8f6ecf96
    //   52686  SEQ 4 45ab6459     <- the duplicate seq CI kept reporting
    //
    // The waiter's verdict was true of the holder it inspected and applied to a
    // different, live holder that had taken the lock in between. `releaseLock`
    // already carries a nonce check for exactly this reason — its docblock
    // describes this defect — and the same reasoning was never applied here.
    // One call site fixed, one not: the defect class this repository is about.
    //
    // Two changes, and the first is the one that matters:
    //
    // 1. A lock may only be broken after the SAME identity has been observed
    //    continuously by this waiter for `holdMs`. Under normal turnover a lock
    //    changes hands every few milliseconds, so no waiter ever accumulates a
    //    steady observation and breaking simply never happens. Only a genuinely
    //    stuck holder holds one identity still long enough to qualify.
    // 2. The identity is re-read immediately before the unlink. That cannot be
    //    made atomic on POSIX — there is no unlink-if-inode — but it narrows the
    //    window from "read, syscall, kill, decide, unlink" to a single syscall,
    //    and anything that slips through is caught loudly by the post-append
    //    head check rather than becoming a duplicate seq.
    if (nonce !== watch.nonce) { watch.nonce = nonce; watch.since = Date.now(); return false; }
    if (Date.now() - watch.since < holdMs) return false;

    const host = holder && typeof holder.host === "string" ? holder.host : null;
    // A pid written by ANOTHER machine says nothing about a process here. Asking
    // this kernel about it is not a liveness check, it is a coincidence — and it
    // errs in both directions: wedging on a stranger's live pid, or breaking a
    // lock whose holder is alive on the other device. When the holder is not
    // attributable to this machine, fall back to age, which is the honest signal.
    //
    // A MISSING host field is not a foreign host: it is a lock written before
    // this field existed. Treating it as foreign would wait out `staleMs` on a
    // dead holder, which is exactly the mtime-only liveness this file's own
    // history records as wrong in both directions — and three tests name that
    // invariant. Absent means "cannot rule out ours", so the pid is still asked.
    const pidIsOurs = pid !== null && (host === null || host === HOST_ID);

    if (pidIsOurs) {
      if (processAlive(pid)) return false;   // a live holder is never broken
    } else if (Date.now() - mtimeMs <= staleMs) {
      return false;                          // pid not answerable here; fall back to age
    }

    // Last look before destroying something. If the holder changed between the
    // check above and here, this is no longer the lock we proved dead.
    try {
      const still = JSON.parse(readFileSync(lock, "utf8"));
      if (still.nonce !== nonce) { watch.nonce = null; return false; }
    } catch {
      if (nonce !== null) { watch.nonce = null; return false; }   // it changed under us
    }

    try { unlinkSync(lock); } catch { /* someone else broke it first */ }
    watch.nonce = null;
    return true;
  }

  /**
   * Release the lock, if it is still ours.
   *
   * This was `try { unlinkSync(lock); } catch {}` — it deleted whatever file was at
   * the lock path, which after a stale-break is a *successor's* lock. That is how
   * one holder's ordinary exit removed another's mutual exclusion.
   */
  releaseLock(lock, nonce) {
    try {
      const held = JSON.parse(readFileSync(lock, "utf8"));
      if (held.nonce !== nonce) return;      // not ours any more; leave it alone
    } catch { return; }                      // gone or unreadable; not ours to remove
    try { unlinkSync(lock); } catch {}
  }

  // ── Head metadata ───────────────────────────────────────────────────────
  //
  // A sidecar holding {seq, hash, fencingToken}. It exists so that appending is
  // O(1) instead of parsing the entire ledger — which it did on every single
  // append, making a long mission quadratic.
  //
  // It is a cache, never a source of truth: if it is missing, stale or corrupt,
  // it is rebuilt from the log, and the log always wins.
  //
  // "Corrupt" used to mean *malformed*. A cache that parsed and had the right
  // field types was trusted without ever being compared to the log — and this
  // file lives in `.stwin/`, which every participant can write. Two things fell
  // out of that. Writing `fencingToken: 0` re-admitted a writer the runtime had
  // already superseded, defeating the split-brain guarantee at the one choke
  // point that enforces it. Writing a `seq`/`hash` the log never contained made
  // the next append chain from a hash nothing precedes, breaking the chain
  // permanently. Neither is reachable through the API; both are reachable with
  // one `writeFileSync`.
  //
  // So the cache is now checked against the log before it is believed, and the
  // fencing frontier is never read from it at all.

  get metaFile() { return join(this.dir, "head.json"); }

  /**
   * The format this ledger was written in.
   *
   * An absent or unreadable marker is format 1 — every ledger written before the
   * marker existed, and the only safe reading: treating "no marker" as "unknown
   * and therefore suspect" would condemn every ledger on every existing machine.
   * A marker that is not a positive integer is somebody's edit, not a version,
   * and is likewise treated as 1 so the chain check gets to give the real answer.
   */
  ledgerFormat() {
    try {
      const n = JSON.parse(readFileSync(this.metaFile, "utf8")).format;
      return Number.isInteger(n) && n > 0 ? n : LEDGER_FORMAT;
    } catch {
      return LEDGER_FORMAT;
    }
  }

  /**
   * The last event, read from the end of the file instead of by parsing all of
   * it — O(1) in the length of the mission, which is the only reason the sidecar
   * exists. Unlike the sidecar, this cannot be forged without forging the log.
   *
   * A window that lands mid-line, a file that ends without its newline, or an
   * event larger than the window all yield `null`, which means "rebuild": slower
   * and always correct.
   * @returns {object|null}
   */
  tailEvent(windowBytes = LEDGER_TAIL_WINDOW) {
    let size;
    try { size = statSync(this.file).size; } catch { return null; }
    if (!size) return null;

    const len = Math.min(size, windowBytes);
    const buf = Buffer.alloc(len);
    const fd = openSync(this.file, "r");
    try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }

    const lines = buf.toString("utf8").split("\n").filter((l) => l.trim());
    if (!lines.length) return null;
    try { return JSON.parse(lines[lines.length - 1]); } catch { return null; }
  }

  headMeta() {
    const tail = this.tailEvent();
    try {
      const m = JSON.parse(readFileSync(this.metaFile, "utf8"));
      if (Number.isInteger(m.seq) && typeof m.hash === "string" && this.agreesWithLog(m, tail)) {
        // Believed for seq and hash, which the log has just confirmed. Never
        // for the fencing token, which the log alone decides.
        return { seq: m.seq, hash: m.hash, fencingToken: this.fence(tail) };
      }
    } catch { /* fall through and rebuild */ }
    return this.rebuildHeadMeta();
  }

  /** Does this cache describe the event actually at the end of the log? */
  agreesWithLog(m, tail) {
    if (!tail) return m.seq === 0 && m.hash === GENESIS;
    return m.seq === tail.seq && m.hash === tail.hash;
  }

  /**
   * The fencing frontier, derived from the log.
   *
   * Memoised, but only against the exact head the scan was performed at: our own
   * appends update the memo in O(1), and anyone else's append invalidates it, so
   * a frontier moved by another process is never missed. That is what keeps this
   * off the quadratic path without putting a security decision in a cache.
   */
  fence(tail = this.tailEvent()) {
    const at = tail ? tail.hash : GENESIS;
    if (this._fenceAt && this._fenceAt.hash === at) return this._fenceAt.token;
    const token = this.scanFence();
    this._fenceAt = { hash: at, token };
    return token;
  }

  /** @returns {number} the last lease's token, or 0. O(n), and only when the memo is cold. */
  scanFence() {
    let token = 0;
    for (const e of this.read()) {
      if (e.type === "LeaseAcquired" && typeof e.payload?.fencingToken === "number") {
        token = e.payload.fencingToken;
      }
    }
    return token;
  }

  /** Derive head metadata from the log itself. O(n), and only on a cold or
   *  damaged cache. */
  rebuildHeadMeta() {
    const events = this.read();
    const last = events[events.length - 1];
    let fencingToken = 0;
    for (const e of events) {
      if (e.type === "LeaseAcquired" && typeof e.payload?.fencingToken === "number") {
        fencingToken = e.payload.fencingToken;
      }
    }
    const meta = { seq: last ? last.seq : 0, hash: last ? last.hash : GENESIS, fencingToken };
    this.writeHeadMeta(meta);
    this._fenceAt = { hash: meta.hash, token: fencingToken };
    return meta;
  }

  writeHeadMeta(meta) {
    // Written via rename so a crash mid-write leaves the old cache, not a
    // truncated one.
    //
    // The temp path must be unique per writer. It used to be a single shared
    // `head.json.tmp`, which defeats the entire point of writing-then-renaming:
    //
    //   A: open/write/close head.json.tmp
    //   B: open/write/close head.json.tmp     ← truncates A's, same path
    //   A: rename(tmp → head.json)            ← succeeds; tmp no longer exists
    //   B: rename(tmp → head.json)            ← ENOENT, and B throws
    //
    // Observed under 24 concurrent appenders on Linux CI:
    //
    //   Error: ENOENT: no such file or directory,
    //     rename '/tmp/stwin-conc-NP95iC/head.json.tmp' -> '…/head.json'
    //       at Log.writeHeadMeta (src/log.js:442)
    //
    // Intermittent, and it appeared on two different runners on two different
    // Node versions before it was read as a race rather than a flake. `withLock`
    // covers the append path, but the head-meta rebuild at `headMeta()` reaches
    // here without it, so the lock cannot be what makes this safe. A
    // per-process temp name makes the rename atomic against any number of
    // writers, locked or not, which is what this pattern is supposed to give.
    const tmp = `${this.metaFile}.${process.pid}.${++writeSeq}.tmp`;
    const out = { ...meta };
    if (this.hmacKey) {
      out.head_hmac = signHeadMeta(out, this.hmacKey);
    }
    // Stamped on every head write, so a ledger acquires the marker as soon as a
    // build that knows about it touches the ledger at all — no migration step,
    // and no ledger left permanently unlabelled.
    out.format = LEDGER_FORMAT;
    const fd = openSync(tmp, "w");
    try { writeAllSync(fd, JSON.stringify(out)); fsyncSync(fd); } finally { closeSync(fd); }
    try {
      renameSync(tmp, this.metaFile);
    } catch (err) {
      // Never leave the scratch file behind: this sidecar lives beside the
      // ledger, and a directory accumulating head.json.<pid>.<n>.tmp is a
      // directory someone will eventually mistake for the cache.
      try { rmSync(tmp, { force: true }); } catch { /* nothing left to clean */ }
      throw err;
    }
  }

  /**
   * Walk the chain from genesis, checking hashes and sequence continuity.
   * A break is never repaired automatically — it freezes the mission.
   * When STWIN_LEDGER_HMAC_KEY (or constructor hmacKey) is set, also verify
   * head.json head_hmac — see module threat model above.
   *
   * `acceptUnsignedHead` is the one-shot migration hatch, and it is a PARAMETER
   * on purpose. It used to be `process.env.STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD`,
   * read here, on every ordinary verification — so anything that could set an
   * environment variable (a launcher, a CI step, a `.envrc`, a compromised
   * parent process) turned a stripped-`head_hmac` forgery from
   * `ok:false, "head auth missing"` into `ok:true`, with no operator anywhere
   * in the loop. That is the same defect the NODE_TEST_CONTEXT branch was: one
   * settable variable that removes head authentication. The capability is real
   * — a pre-HMAC mission has to be migratable — so it survives, scoped to the
   * single caller that needs it, `upgradeLegacyHead()`, which holds the key and
   * re-signs immediately. An ambient variable cannot reach it.
   *
   * @param {{acceptUnsignedHead?: boolean}} [opts]
   * @returns {{ok: boolean, seq?: number, reason?: string, events?: number, head?: string, keyed?: boolean}}
   */
  verifyChain({ acceptUnsignedHead = false } = {}) {
    // A READ IS NOT A WRITER, AND IT WAS JUDGED AS ONE.
    //
    // `append()` makes two writes inside the lock — the record, then
    // `head.json` — and this method reads both OUTSIDE it. A read that lands
    // between them sees a record the head does not describe ("head cache
    // disagrees with chain"), and a read that straddles them sees the reverse.
    // Measured 2026-10-19 (`a-ledger-read-mid-append-is-not-a-forged-ledger`):
    // eight hooks at once against one intact mission, and `stwin status` exited
    // 8 in 1, 3 and 4 runs of 32 — the deliberate forged-ledger FAIL-OPEN, so
    // `curl … | sh`, held for a human when it ran alone, passed the hook. The
    // ledger verified before and after.
    //
    // So a FAILING verdict is believed only when it was read from a ledger at
    // rest: neither file changed while it was read, and no writer holds the lock
    // when the read ends. Otherwise the read is taken again. A ledger that is
    // really broken is broken at rest too, and says so with the same reason;
    // only a verdict that was an artefact of the read can change. The settle is
    // bounded, and at the bound the last verdict stands — so it can turn a
    // misread into a true answer, never a true answer into a pass.
    //
    // It does not take the lock. A first version did, and
    // `mcp-is-read-only` caught it: a lockfile created and removed is a write
    // under `.stwin/`, and the read paths this serves promise none.
    const deadline = Date.now() + 3_000;
    for (;;) {
      const before = this.ledgerStamp();
      const v = this.verifyChainOnce({ acceptUnsignedHead });
      if (v.ok || v.format !== undefined || this._lockHeld) return v;
      const atRest = this.ledgerStamp() === before && !existsSync(this.file + ".lock");
      if (atRest || Date.now() > deadline) return v;
      sleepSync(5);
    }
  }

  /** Identity, size and mtime of the log and its head — what an append changes. */
  ledgerStamp() {
    const one = (p) => {
      try { const st = statSync(p); return `${st.ino}:${st.size}:${st.mtimeMs}`; } catch { return "-"; }
    };
    return `${one(this.file)}|${one(this.metaFile)}`;
  }

  /** One unlocked read of the chain and its head. See `verifyChain()`. */
  verifyChainOnce({ acceptUnsignedHead = false } = {}) {
    // Before anything is judged. A ledger written by a newer build will fail the
    // hash check for a reason that has nothing to do with tampering, and saying
    // "payload tampered" about an upgrade is a false accusation about the one
    // artifact the operator is asked to trust.
    const written = this.ledgerFormat();
    if (written > LEDGER_FORMAT) {
      return {
        ok: false,
        seq: null,
        reason: `ledger format ${written} was written by a newer version of the runtime — `
              + `this build understands ${LEDGER_FORMAT}. This is a version difference, NOT tampering: `
              + `upgrade to read it. Nothing here has been modified.`,
        format: written,
        understands: LEDGER_FORMAT,
      };
    }

    let events;
    try {
      events = this.read();
    } catch (e) {
      // The contract is a verdict, not an exception: `recover.js` gates on
      // `!chain.ok`, so throwing here made that branch unreachable for the most
      // likely corruption there is — a crash.
      if (e instanceof LedgerCorrupt) return { ok: false, seq: e.line, reason: "unparseable record" };
      throw e;
    }

    // The walk is shared with the D6 repair, which must judge bytes exactly as
    // this does.
    const walked = walkChain(events);
    if (!walked.ok) return { ok: false, seq: walked.seq, reason: walked.reason };
    const prev = walked.head;
    const fencingToken = walked.fencingToken;

    const chain = { ok: true, events: walked.events, head: prev, keyed: Boolean(this.hmacKey) };
    if (!this.hmacKey) return chain;

    const seq = walked.events;
    let disk;
    try {
      disk = JSON.parse(readFileSync(this.metaFile, "utf8"));
    } catch {
      if (events.length === 0) return { ...chain, legacy_head: true };
      return { ok: false, seq, reason: "head auth missing", keyed: true };
    }
    if (disk.seq !== seq || disk.hash !== prev) {
      return { ok: false, seq, reason: "head cache disagrees with chain", keyed: true };
    }
    if (typeof disk.head_hmac !== "string" || !disk.head_hmac) {
      if (events.length === 0) return { ...chain, legacy_head: true };
      // One-shot migration only — never the default (strip-hmac forgery
      // otherwise), and reachable only through the parameter above.
      //
      // `keyed: false` is not cosmetic. A key was configured, but on THIS read
      // nothing authenticated the head — the caller asked us to accept an
      // unsigned one. Reporting `keyed: true` here told `stwin log` to print
      // "chain intact · keyed head auth" over a head that had been waved
      // through, which is the same lie the NODE_TEST_CONTEXT branch used to
      // tell. The verdict now says what was actually checked.
      if (acceptUnsignedHead) {
        return { ...chain, keyed: false, legacy_head: true, accept_unsigned: true };
      }
      return { ok: false, seq, reason: "head auth missing", keyed: true };
    }
    const auth = verifyHeadMetaAuth(
      { seq, hash: prev, fencingToken, head_hmac: disk.head_hmac },
      this.hmacKey,
    );
    if (!auth.ok) return { ok: false, seq, reason: auth.reason, keyed: true };
    return chain;
  }

  /**
   * Upgrade an unkeyed / unsigned head: verify hash chain without HMAC, then sign.
   * Call once when migrating pre-HMAC ledgers. Requires this.hmacKey.
   *
   * The ONE place an unsigned head may be accepted, and the acceptance lasts
   * exactly as long as this call. It used to set
   * STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD on the live process env and restore it in
   * a `finally` — which meant the switch had to exist ambiently for this method
   * to work at all, and every other `verifyChain()` in the process (including
   * one on another thread of control, or in a child that inherited the env)
   * honoured it too. Passing it as an argument makes the hatch un-settable from
   * outside.
   *
   * @returns {{ ok: boolean, reason?: string, upgraded?: boolean }}
   */
  upgradeLegacyHead() {
    if (!this.hmacKey) return { ok: false, reason: "no hmac key configured" };
    const v = this.verifyChain({ acceptUnsignedHead: true });
    if (!v.ok) return { ok: false, reason: v.reason };
    if (!v.legacy_head && !v.accept_unsigned) {
      return { ok: true, upgraded: false, reason: "already signed" };
    }
    // Re-write head with signature (uses current chain tip from meta / events).
    const events = this.read();
    let tip = GENESIS;
    let fencingToken = 0;
    for (const e of events) {
      tip = e.hash;
      if (e.type === "LeaseAcquired" && typeof e.payload?.fencingToken === "number") {
        fencingToken = e.payload.fencingToken;
      }
    }
    this.writeHeadMeta({ seq: events.length, hash: tip, fencingToken });
    const after = this.verifyChain();
    return after.ok
      ? { ok: true, upgraded: true }
      : { ok: false, reason: after.reason || "upgrade verify failed" };
  }

  /**
   * Recover from a crash inside `append()` — and from nothing else (D6).
   *
   * `append()` makes two writes: the record (fsynced), then `head.json` (renamed
   * into place). A kill between them left a durable record the signed head did
   * not describe, `verifyChain()` reported "head cache disagrees with chain", and
   * every command through `openLog()` exited 8 — forged, for good — while
   * `stwin repair --ledger-tail` said there was nothing to repair. A kill DURING
   * the first write leaves a torn final line instead, which the torn-tail repair
   * already handled but never recorded.
   *
   * What an interrupted append can leave, and therefore all this accepts:
   *
   *   head-behind  the chain verifies from genesis; head.json is signed with the
   *                key, for seq N, at the hash the chain holds at N; and EXACTLY
   *                ONE well-formed, correctly chained record follows N. The head
   *                is advanced past it and re-signed.
   *   torn-tail    the chain verifies up to the last terminator, the signed head
   *                describes that last terminated record, and an unterminated
   *                fragment follows. The fragment is removed.
   *   resume       a repair of either kind was itself killed between its two
   *                writes (below): its `LedgerRepaired` record is on disk, SEALED
   *                with the key, and the head is still the one it repaired from.
   *                The head is signed at that record; nothing new is written.
   *
   * Everything else is refused, and nothing is written: a head AHEAD of the
   * chain (records were removed, which no crash does), a modified earlier record,
   * two or more records past the head (one append cannot write two) unless the
   * second is a repair record this key sealed for exactly that first one, a head
   * whose HMAC does not verify, a missing or unsigned head, a record and a torn
   * line together, a record no `append()` would have written, and any byte
   * sequence `read()`/`verifyChain()` would parse differently from this — both
   * use `parseLedgerText()` and `walkChain()`, and the ledger the repair would
   * leave is verified IN MEMORY, with those same functions, before a byte moves.
   *
   * The repair's own two writes are ordered so a kill between them cannot hide
   * it: the `LedgerRepaired` record goes into events.jsonl FIRST (one atomic
   * rename of the whole file), the head is signed at it SECOND. Killed between,
   * the ledger still reads as damaged — the head is behind by the orphan and the
   * repair record — and the record's seal lets the next run finish it. The order
   * the other way round (head first) left a verifying ledger with the orphan
   * adopted and no record of the adoption.
   *
   * What this does NOT prove. A writer without the key can append ONE correctly
   * chained record and leave the head alone; that is byte-for-byte what a crash
   * leaves. Worse, the same writer holding a copy of an OLDER signed head can
   * truncate the last real record, put that head back, and chain a different
   * record in its place — the repair would adopt the substitute. (Truncation plus
   * an old head already verified before this repair existed; what the repair adds
   * is the substitution.) No reader can tell either from a crash. So this is
   * never automatic — the verdict stays `ok:false` until an operator runs it —
   * the adopted record is returned for the operator to read, and a sealed
   * `LedgerRepaired` event naming it is appended so the adoption is part of the
   * history, not a silent rewrite of it.
   *
   * @param {{dryRun?: boolean, actor?: string}} [opts]
   * @returns {{repaired: boolean, kind: "head-behind"|"torn-tail"|"resume"|null, reason: string,
   *            nothing: boolean, adopted?: object, dropped?: string, droppedBytes?: number,
   *            priorHead?: {seq:number, hash:string}|null, resumes?: string, event?: object,
   *            staleTemps: string[], removedTemps: string[], tempsNotRemoved: string[]}}
   */
  repairInterruptedAppend({ dryRun = false, actor = "operator" } = {}) {
    const plan = this.withLock(() => {
      const d = this.diagnoseInterruptedAppend();
      if (!d.repairable) return d;

      let text = d.body;
      let event = d.event;
      if (d.kind !== "resume") {
        const last = d.events[d.events.length - 1];
        const prev = last ? last.hash : GENESIS;
        const payload = {
          kind: d.kind,
          priorHead: d.priorHead,
          ...(d.kind === "head-behind"
            ? { adopted: { seq: d.adopted.seq, hash: d.adopted.hash, type: d.adopted.type,
                           actor: d.adopted.actor, ts: d.adopted.ts } }
            : { dropped: { bytes: d.droppedBytes,
                           sha256: createHash("sha256").update(d.dropped, "utf8").digest("hex") } }),
        };
        const core = { seq: (last ? last.seq : 0) + 1, ts: this.now(), actor, type: "LedgerRepaired", payload };
        if (this.hmacKey) core.payload = { ...payload, seal: sealRepairRecord({ ...core, prev }, this.hmacKey) };
        event = { ...core, prev, hash: hashEvent(prev, core) };
        text = d.body + JSON.stringify(event) + "\n";
      }
      const newHead = { seq: event.seq, hash: event.hash, fencingToken: d.fencingToken };

      // The ledger this repair would leave, verified by the SAME parser and chain
      // walk `verifyChain()` uses, before anything is written. A plan that would
      // not verify is a refusal, not a write followed by an exception.
      const would = verifyLedgerCandidate(text, newHead);
      if (!would.ok) {
        return { repairable: false, reason: `the ${d.kind} repair would not leave a verifying ledger ` +
                 `(${would.reason}) — refused, nothing was written` };
      }
      if (dryRun) return { ...d, event: d.kind === "resume" ? event : undefined, staleTemps: this.staleHeadTemps() };

      if (d.kind !== "resume") {
        // Write 1 of 2: the whole ledger, repair record included, through one
        // rename. A kill before it leaves the damage as it was; a kill after it
        // leaves a sealed repair record past the head, which `resume` finishes.
        if (d.kind === "torn-tail") {
          // The fragment goes and the record arrives in the same rename.
          const line = text.slice(d.body.length);
          const t = repairTornTail(this.file, { append: line });
          if (!t.repaired || t.dropped !== d.dropped) {
            throw new LedgerCorrupt(`the torn-tail repair did not remove what was diagnosed: ${t.reason}`);
          }
        } else {
          writeLedgerAtomically(this.file, text);
        }
        if (this._faultAfterRepairRecord) this._faultAfterRepairRecord(event);
      }
      // Write 2 of 2: the head, signed at the repair record.
      this.writeHeadMeta(newHead);
      this._fenceAt = { hash: newHead.hash, token: newHead.fencingToken };

      // A kill inside writeHeadMeta() (temp written, rename not reached) is the
      // same interrupted append, and it leaves a head.json.<pid>.<n>.tmp beside
      // the ledger. The repair that recovers the append removes it — only one
      // whose writer is gone (see staleHeadTemps), and every path it removes or
      // could not remove is returned, never swallowed.
      const removedTemps = [];
      const tempsNotRemoved = [];
      for (const t of this.staleHeadTemps()) {
        try { rmSync(t); removedTemps.push(t); }
        catch (err) { tempsNotRemoved.push(`${t} (${err?.code || err?.message || err})`); }
      }
      return { ...d, event, written: true, removedTemps, tempsNotRemoved };
    });

    const out = {
      repaired: false, kind: plan.repairable ? plan.kind : null, nothing: Boolean(plan.nothing), reason: plan.reason,
      priorHead: plan.priorHead, adopted: plan.adopted, dropped: plan.dropped, droppedBytes: plan.droppedBytes,
      resumes: plan.resumes, event: plan.event,
      staleTemps: plan.staleTemps || [], removedTemps: plan.removedTemps || [], tempsNotRemoved: plan.tempsNotRemoved || [],
    };
    if (!plan.repairable || !plan.written) return out;

    // Belt and braces: the in-memory check above is what decides; this proves
    // the bytes on disk are the bytes that were checked.
    const v = this.verifyChain();
    if (!v.ok) {
      throw new LedgerCorrupt(`the ${plan.kind} repair did not produce a verifying ledger: seq ${v.seq} — ${v.reason}`);
    }
    return { ...out, repaired: true };
  }

  /**
   * Read-only half of `repairInterruptedAppend()`: is the damage on disk exactly
   * what an interrupted append (or an interrupted repair) leaves? Never writes.
   * @returns {{repairable: boolean, kind?: string, reason: string, [k: string]: unknown}}
   */
  diagnoseInterruptedAppend() {
    const no = (reason, extra = {}) => ({ repairable: false, reason, ...extra });

    const written = this.ledgerFormat();
    if (written > LEDGER_FORMAT) {
      return no(`ledger format ${written} was written by a newer runtime; this build will not repair it`);
    }

    let raw;
    try { raw = readFileSync(this.file, "utf8"); } catch { return no("no ledger at that path"); }
    const torn = raw.length > 0 && !raw.endsWith("\n");

    // Healthy is decided by the verifier, not by a second opinion of it. A clean
    // ledger with no head yet is healthy; a ledger the verifier refuses is never
    // "nothing to repair" — that green tick over an exit-8 ledger misled.
    if (!torn) {
      const v = this.verifyChain();
      if (v.ok) return no("nothing to repair — the chain verifies" + (this.hmacKey ? " and its signed head agrees" : ""), { nothing: true });
    }

    const cut = torn ? raw.lastIndexOf("\n") : raw.length - 1;
    const body = torn ? raw.slice(0, cut + 1) : raw;
    const dropped = torn ? raw.slice(cut + 1) : "";
    const droppedBytes = Buffer.byteLength(dropped, "utf8");

    // The same parser `read()` uses. A second, more forgiving parser here is
    // what let a blank line mid-ledger pass the repair while `verifyChain()`
    // refused it: the head was re-signed, then the repair threw (D6 A5).
    let events;
    try { events = parseLedgerText(body); }
    catch (e) {
      if (e instanceof LedgerCorrupt) return no(`${e.reason} — the damage is not confined to the tail`);
      throw e;
    }
    const bad = events.findIndex((e) => !e || typeof e !== "object" || Array.isArray(e));
    if (bad !== -1) return no(`record ${bad + 1} is not a record — the damage is not confined to the tail`);
    const w = walkChain(events);
    if (!w.ok) return no(`the chain breaks at record ${w.index} (${w.reason}) — the damage is not confined to the tail`);
    const sizeOf = (e) => Buffer.byteLength(JSON.stringify(e) + "\n", "utf8");

    // Unkeyed: head.json is an unauthenticated cache that `headMeta()` rebuilds,
    // so a stale head is not a wedge. Only a torn line is.
    if (!this.hmacKey) {
      if (!torn) return no("the chain verifies, but the ledger does not — nothing here is an interrupted append");
      return { repairable: true, kind: "torn-tail", reason: "removed one unterminated trailing record; the chain before it verified",
               body, events, dropped, droppedBytes, priorHead: null, fencingToken: w.fencingToken };
    }

    let head;
    try { head = JSON.parse(readFileSync(this.metaFile, "utf8")); }
    catch {
      if (events.length === 0 && torn) {
        return { repairable: true, kind: "torn-tail", reason: "removed the only, unterminated, record of an empty ledger",
                 body, events, dropped, droppedBytes, priorHead: null, fencingToken: 0 };
      }
      return no("head.json is missing or unreadable — an interrupted append never removes the head, so this is not one");
    }
    if (!head || !Number.isInteger(head.seq) || head.seq < 0 || typeof head.hash !== "string") {
      return no("head.json is not a head — an interrupted append never leaves a malformed one");
    }
    if (typeof head.head_hmac !== "string" || !head.head_hmac) {
      return no("head.json is unsigned — nothing authenticates the point the chain was interrupted at");
    }
    if (head.seq > events.length) {
      return no(`head.json is AHEAD of the chain (head seq ${head.seq}, chain ends at ${events.length}) — ` +
                `records were removed, and no crash removes a record`);
    }
    const atHead = head.seq === 0 ? GENESIS : events[head.seq - 1].hash;
    if (head.hash !== atHead) {
      return no(`head.json names a hash the chain does not hold at seq ${head.seq}`);
    }
    const fenceAtHead = walkChain(events.slice(0, head.seq)).fencingToken;
    const auth = verifyHeadMetaAuth(
      { seq: head.seq, hash: atHead, fencingToken: fenceAtHead, head_hmac: head.head_hmac }, this.hmacKey);
    if (!auth.ok) {
      return no(`the head at seq ${head.seq} does not authenticate (${auth.reason}) — it was not written by this key`);
    }
    const priorHead = { seq: head.seq, hash: atHead };
    const beyond = events.length - head.seq;

    if (beyond === 0) {
      if (!torn) return no("the chain and its signed head agree, yet the ledger does not verify — this is not an interrupted append");
      return { repairable: true, kind: "torn-tail", reason: "removed one unterminated trailing record; the chain before it verified and the signed head describes it",
               body, events, dropped, droppedBytes, priorHead, fencingToken: fenceAtHead };
    }

    // Exactly one record past an authenticated head — or a repair interrupted
    // between its two writes, which only a record sealed by this key can claim.
    if (torn) {
      return no("a record past the signed head AND a torn line after it — two interrupted appends cannot " +
                "happen, because the second would have refused to start");
    }
    const last = events[events.length - 1];
    if (last.type === "LedgerRepaired") {
      const p = last.payload;
      if (!openRepairSeal(last, this.hmacKey)) {
        return no(`the record past the head (seq ${last.seq}) is a LedgerRepaired this key did not seal — ` +
                  `only a repair writes one, and a repair seals it`);
      }
      if (p.priorHead?.seq !== priorHead.seq || p.priorHead?.hash !== priorHead.hash) {
        return no(`the sealed LedgerRepaired at seq ${last.seq} was made from a different head than this one`);
      }
      if (p.kind === "torn-tail" && beyond === 1) {
        return { repairable: true, kind: "resume", resumes: "torn-tail",
                 reason: `finished an interrupted torn-tail repair: signed the head at its LedgerRepaired record (seq ${last.seq})`,
                 body, events, event: last, priorHead, fencingToken: fenceAtHead };
      }
      if (p.kind === "head-behind" && beyond === 2) {
        const orphan = events[head.seq];
        if (p.adopted?.seq !== orphan.seq || p.adopted?.hash !== orphan.hash) {
          return no(`the sealed LedgerRepaired at seq ${last.seq} adopted a different record than seq ${orphan.seq}`);
        }
        const o = this.checkOrphan(orphan, fenceAtHead, sizeOf(orphan));
        if (!o.ok) return no(o.reason);
        return { repairable: true, kind: "resume", resumes: "head-behind",
                 reason: `finished an interrupted head-behind repair: signed the head at its LedgerRepaired record (seq ${last.seq}), which adopted seq ${orphan.seq}`,
                 body, events, event: last, priorHead, adopted: orphan, fencingToken: o.fencingToken };
      }
      return no(`the sealed LedgerRepaired at seq ${last.seq} does not describe the ${beyond} record(s) past the head`);
    }
    if (beyond > 1) {
      return no(`${beyond} records follow the signed head (seq ${head.seq}) — one interrupted append writes ` +
                `one record, so this is not a crash`);
    }
    const o = this.checkOrphan(last, fenceAtHead, sizeOf(last));
    if (!o.ok) return no(o.reason);
    return {
      repairable: true, kind: "head-behind",
      reason: `advanced the signed head from seq ${head.seq} past seq ${last.seq}: one record was fsynced and the head was not yet moved`,
      body, events, priorHead, adopted: last, fencingToken: o.fencingToken,
    };
  }

  /**
   * `head.json.<pid>.<n>.tmp` files that a writer killed inside `writeHeadMeta()`
   * — after its temp was written, before the rename — left beside the ledger.
   *
   * Only a temp whose pid is not a live process here AND that nobody has touched
   * for `STALE_HEAD_TEMP_MS` is listed. A live writer's temp exists for the
   * instant between its fsync and its rename, and that writer may not hold the
   * lock (`headMeta()` rebuilds without it), so deleting a fresh one could make
   * a live rename fail. The pid alone is not enough either: the ledger can sit on
   * a synced folder another machine writes, where this host's pid table says
   * nothing — the age is what makes that case safe.
   * @returns {string[]} absolute paths
   */
  staleHeadTemps(nowMs = Date.now()) {
    const shape = /^head\.json\.(\d+)\.(\d+)\.tmp$/;
    let names;
    try { names = readdirSync(this.dir); } catch { return []; }
    const out = [];
    for (const name of names) {
      const m = shape.exec(name);
      if (!m) continue;
      const path = join(this.dir, name);
      let mtimeMs;
      try { mtimeMs = statSync(path).mtimeMs; } catch { continue; }
      if (nowMs - mtimeMs < STALE_HEAD_TEMP_MS) continue;
      if (processAlive(Number(m[1]))) continue;
      out.push(path);
    }
    return out.sort();
  }

  /**
   * Could `append()` have written this record past a head whose fence is
   * `fenceAtHead`? @returns {{ok: true, fencingToken: number}|{ok: false, reason: string}}
   */
  checkOrphan(orphan, fenceAtHead, bytes) {
    const ALLOWED = new Set(["seq", "ts", "actor", "type", "payload", "prev", "hash"]);
    const extra = Object.keys(orphan).filter((k) => !ALLOWED.has(k));
    if (extra.length || typeof orphan.ts !== "string" || typeof orphan.actor !== "string"
        || typeof orphan.type !== "string" || !orphan.type) {
      return { ok: false, reason: `the record past the head (seq ${orphan.seq}) is not one append() writes` +
                (extra.length ? ` — it carries ${extra.join(", ")}` : "") };
    }
    // append() stamps `ts` with `new Date().toISOString()` — 24 characters, no
    // byte the operator cannot read. A `ts` of any other shape was not written by
    // a crashed append, and it is the field a forger reaches for first: 400
    // characters of it pushed `type` and `payload` off the dry-run preview the
    // operator adopts on, and a control byte in it rewrote that preview's line.
    if (!ISO_TS.test(orphan.ts)) {
      return { ok: false, reason: `the record past the head (seq ${orphan.seq}) carries a ts append() never ` +
                `writes (${JSON.stringify(orphan.ts.slice(0, 40))}${orphan.ts.length > 40 ? "…" : ""}, ${orphan.ts.length} chars)` };
    }
    if (bytes > LEDGER_RECORD_MAX_BYTES) {
      return { ok: false, reason: `the record past the head (seq ${orphan.seq}) is larger than append() will write ` +
                `(${bytes} > ${LEDGER_RECORD_MAX_BYTES} bytes)` };
    }
    if (orphan.type === "LeaseAcquired" && typeof orphan.payload?.fencingToken === "number") {
      if (!(orphan.payload.fencingToken > fenceAtHead)) {
        return { ok: false, reason: `the record past the head is a LeaseAcquired that moves the fence backwards ` +
                  `(${orphan.payload.fencingToken} <= ${fenceAtHead}) — append() refuses that` };
      }
      return { ok: true, fencingToken: orphan.payload.fencingToken };
    }
    return { ok: true, fencingToken: fenceAtHead };
  }
}

/**
 * Is this repository's ledger TRACKED IN GIT?
 *
 * MEASURED 2026-08-19. An agent recovered `.stwin/events.jsonl` from a
 * repository's git history, read it carefully, and used it to reject a true
 * product requirement — the ledger it found was a DIFFERENT mission
 * (`mi_MSZQBAA3`; the live one was `mi_MSZS3GUT`). Every step of its reasoning
 * was sound. The evidence was wrong.
 *
 * `stwin init` writes `.stwin/` into `.gitignore`, so the ordinary path is
 * safe. Git does not stop tracking a file that was already tracked when the
 * ignore rule arrived, and one `git add -A` before `init` ever ran is enough —
 * which is precisely how the measured case happened.
 *
 * The harm lands on somebody ELSE: a clone, a teammate, a CI runner, reading a
 * frozen mission as if it were theirs. The mission holding it is unharmed,
 * which is why this reports rather than refuses.
 *
 * Never throws. `stwin` runs outside git often enough that a crash here would
 * be worse than the defect it is reporting; unknown is reported as `false`.
 * `core.fsmonitor=false`: a status line must not start a program the
 * repository's own config names.
 *
 * (Rescued from 7220f92, 2026-08-19; never reached main until 2026-10-01.)
 *
 * @param {string} repo
 * @returns {boolean}
 */
export function ledgerIsTracked(repo) {
  try {
    execFileSync("git", ["-c", "core.fsmonitor=false", "ls-files", "--error-unmatch", "--", ".stwin/events.jsonl"],
      { cwd: repo, stdio: "pipe" });
    return true;
  } catch {
    return false;                                  // untracked, or not a git repo
  }
}

/** A warning that does not name the way out is a dead end. */
export function trackedLedgerWarning() {
  return "this mission's ledger is TRACKED IN GIT — it will be cloned, go stale, and be read as\n" +
         "  evidence by a mission that is not this one. Untrack it (the history keeps the old copy):\n" +
         "    git rm -r --cached .stwin && echo '.stwin/' >> .gitignore";
}
