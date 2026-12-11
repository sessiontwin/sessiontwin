// One durable whole-file write, for everything that is not the ledger.
//
// Eight modules had grown their own copy of temp-then-rename — `cancel.js`,
// `backlog.js`, `hooks.js`, `graph.js`, `supervise.js`, `participant-isolate.js`,
// `fleet/coordinator.js`, `fleet/leases.js` — each with the same comment saying
// the same thing, and each carrying the same two defects. Eight copies of a
// durability primitive is eight places to fix it and one place anyone reads.
//
// DEFECT 1 — the promise was only half kept.
//
//   writeFileSync(tmp, body); renameSync(tmp, path);
//
// That survives `kill -9`: the rename is atomic, so a reader sees the old file
// or the new one, never a torn one. It does NOT survive power loss or a kernel
// panic. `rename` orders the directory entry, not the data behind it — the
// metadata can reach the disk while the temp file's blocks have not, and the
// file that comes back after the reboot is the new name over zero-length or
// garbage content. The file that was already there is gone either way. That is
// the case these callers exist to prevent, and it was the one case they missed.
//
// `log.js` has always known this — `fsyncSync(fd); // durability point. Not
// optional.` — and the ledger is durable because of it. The eight copies were
// written by reading the SHAPE of `writeHeadMeta` and not its reason.
//
// DEFECT 2 — the temp name could collide with itself.
//
// Every copy built `${path}.${process.pid}.${Date.now().toString(36)}.tmp`.
// `Date.now()` has millisecond resolution, so two writes from one process in the
// same millisecond choose the SAME temp path, and that is precisely the race
// `log.js:897` documents at length after it was seen on CI:
//
//   A: write tmp · B: write tmp (truncates A's) · A: rename · B: rename → ENOENT
//
// A process-local counter cannot collide with itself, and the pid cannot collide
// with another process. `log.js` uses exactly this and says why.
//
// WHAT THIS DOES NOT PROMISE. `fsync` is the portable durability point and is
// what the ledger relies on, but on macOS it flushes to the drive, not through
// the drive's own write cache — only `F_FULLFSYNC` does that, and Node exposes
// no binding for it. So: durable against power loss on every platform where
// `fsync` is honoured end to end, and strictly better than the previous
// behaviour everywhere. Overstating it would put this file in the same class as
// the thing the audit was looking for.

import { writeFileSync, renameSync, rmSync, openSync, fsyncSync, closeSync, readFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";

/** Process-local, monotonic. Cannot collide with itself; the pid does the rest. */
let writeSeq = 0;

/** Close without letting a failure mask the error we are already handling. */
function closeQuietly(fd) {
  if (fd === null) return;
  try { closeSync(fd); } catch { /* the descriptor is going away regardless */ }
}

/**
 * Write the whole file, or leave the previous one exactly as it was.
 *
 * @param {string} path                 final path
 * @param {string|Buffer} body          complete contents
 * @param {object} [opts]               passed to writeFileSync (mode, encoding)
 */
export function writeFileAtomicSync(path, body, opts) {
  const tmp = `${path}.${process.pid}.${++writeSeq}.tmp`;
  let fd = null;
  try {
    writeFileSync(tmp, body, opts);

    // The data, before the rename publishes the name.
    fd = openSync(tmp, "r");
    fsyncSync(fd);
    closeQuietly(fd);
    fd = null;

    renameSync(tmp, path);

    // The rename itself. Without this the directory entry can still be lost,
    // which would leave the OLD file — recoverable, and the reason this is not
    // fatal if the platform refuses to open a directory.
    let dir = null;
    try {
      dir = openSync(dirname(path), "r");
      fsyncSync(dir);
    } catch {
      /* a filesystem that will not fsync a directory still got the data above */
    } finally {
      closeQuietly(dir);
    }
  } catch (err) {
    closeQuietly(fd);
    try { rmSync(tmp, { force: true }); } catch { /* nothing left to clean */ }
    throw err;
  }
}

/**
 * A JSON artifact that says what it is and which version of itself it is.
 *
 * FOURTEEN OF THE FIFTEEN JSON FILES THIS RUNTIME WRITES TO DISK CARRIED NO
 * VERSION AT ALL, and their readers did a bare `JSON.parse`. The ledger is the
 * one exception — `LEDGER_FORMAT = 1` in `src/log.js`, enforced on read — and it
 * is the exception because that file learned the lesson the hard way.
 *
 * Costs nothing until the day a format changes, and on that day costs
 * everything: an old reader handed a new file does not fail, it MISREADS. It
 * takes a field that moved as absent, a field that changed meaning at its old
 * meaning, and carries on producing verdicts.
 *
 * THE TWO DIRECTIONS ARE NOT SYMMETRIC, and that asymmetry is the whole design.
 *
 *   · A file with NO version is version 1. It predates versioning, exactly as
 *     `src/log.js:1022` treats an unmarked ledger as format 1 rather than as
 *     tampering. Refusing here would brick every artifact already on disk on
 *     every machine, which is a worse failure than the one being prevented.
 *
 *   · A file from a NEWER version is REFUSED, by name and number. This is the
 *     half that matters. An older build reading a future artifact cannot know what
 *     it does not know, and "carry on and hope" is how a corrupted state machine
 *     starts. The refusal names the artifact, both versions, and what to do.
 *
 * The schema NAME is checked too. A manifest read as a lease file is not a
 * version problem, it is a wiring problem, and it should say so rather than
 * producing confident nonsense about missing fields.
 */
export function writeJsonArtifactSync(path, body, { schema, version = 1, ...opts } = {}) {
  if (!schema) throw new Error("writeJsonArtifactSync: every artifact must name its schema");
  // The stamps go FIRST and are spread over, not under: an artifact whose own
  // body carries a `schema` key must not be able to lie about what it is.
  const stamped = { ...body, schema, schema_version: version };
  writeFileAtomicSync(path, `${JSON.stringify(stamped, null, 2)}\n`, opts);
}

/**
 * @returns {{ok: true, body: object, version: number} | {ok: false, error: string, reason: string}}
 */
export function readJsonArtifactSync(path, { schema, version = 1 } = {}) {
  if (!schema) throw new Error("readJsonArtifactSync: name the schema you expect");
  if (!existsSync(path)) return { ok: false, reason: "absent", error: `no ${schema} at ${path}` };

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    // Deliberately not a fallback. A torn artifact is a fact about the machine
    // and the caller has to decide what to do about it; guessing an empty object
    // here is how `hooks.js` overwrote an operator's deny-list.
    return { ok: false, reason: "unparseable", error: `${schema} at ${path} is not JSON: ${err.message}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "unparseable", error: `${schema} at ${path} is not an object` };
  }

  const found = parsed.schema ?? schema;
  if (found !== schema) {
    return {
      ok: false,
      reason: "wrong_schema",
      error: `${path} is a "${found}", not a "${schema}" — something is wired to the wrong file`,
    };
  }

  const v = Number.isInteger(parsed.schema_version) ? parsed.schema_version : 1;
  if (v > version) {
    return {
      ok: false,
      reason: "from_the_future",
      error: `${schema} at ${path} is version ${v}; this build understands ${version}. `
        + "It was written by a newer version. Upgrade, or move this file aside — "
        + "reading it with an older reader would misread it, not fail on it.",
    };
  }
  return { ok: true, body: parsed, version: v };
}
