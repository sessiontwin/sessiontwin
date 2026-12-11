/**
 * Two filesystem rules several writers here need, kept in one place.
 *
 * `insecureReason` — is a file or directory something only this account
 * decides? Moved here unchanged from lib/done-when.js (where it guards the
 * operator's done-when allowlist) so the credential store can apply the same
 * check to its directory (SEC-30, 2026-11-13) instead of a second copy.
 *
 * `writeFileNoFollow` — write a file so that a symlink planted at its path, or
 * at its directory, is REFUSED rather than followed (SEC-09 / SEC-30). A
 * committed `.stwin/watch.heartbeat.json -> ~/.ssh/authorized_keys` used to be
 * overwritten through on every watch cycle. The bytes go to a fresh temp file
 * opened O_CREAT|O_EXCL|O_NOFOLLOW in the same directory, are fsynced, and are
 * renamed over the destination: rename replaces the directory entry, never the
 * thing a symlink points at, so even a link planted after the lstat check is
 * replaced, not written through.
 */
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

/**
 * @returns {{why: string, do: string}|null} why it is not trustworthy, or null
 */
export function insecureReason(path, label) {
  const chmod = label === "directory" ? "700" : "600";
  let st;
  try {
    st = statSync(path);
  } catch (err) {
    return { why: `cannot stat ${path}: ${err.message}`, do: `ls -ld ${path}` };
  }
  // 0o022 — group-write or other-write.
  if (st.mode & 0o022) {
    return {
      why: `${path} is writable by other accounts (mode ${(st.mode & 0o777).toString(8)})`
        + ` — chmod ${chmod} it`,
      do: `chmod ${chmod} ${path}`,
    };
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid !== null && st.uid !== uid) {
    return {
      why: `${path} is owned by uid ${st.uid}, not by this account (uid ${uid})`
        + ` — a ${label} another account owns is not an operator decision`,
      do: `sudo chown ${uid} ${path} && chmod ${chmod} ${path}`,
    };
  }
  return null;
}

/** The lstat of `path`, or null when nothing is there. Other errors throw. */
function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Why `path` may not be written by `writeFileNoFollow`, or null.
 * A symlink at the file or at its directory, or a non-regular file, is refused.
 */
export function noFollowProblem(path) {
  const dir = dirname(path);
  const d = lstatOrNull(dir);
  if (!d) return `${dir} does not exist`;
  if (d.isSymbolicLink()) return `${dir} is a symlink — refusing to write through it`;
  if (!d.isDirectory()) return `${dir} is not a directory`;
  const f = lstatOrNull(path);
  if (f && f.isSymbolicLink()) return `${path} is a symlink — refusing to write through it`;
  if (f && !f.isFile()) return `${path} is not a regular file`;
  return null;
}

/**
 * Write `data` to `path` atomically, never through a symlink. Throws (code
 * `ESYMLINK_REFUSED`) when `noFollowProblem` names one; the destination is
 * then untouched.
 */
export function writeFileNoFollow(path, data, { mode = 0o600 } = {}) {
  const problem = noFollowProblem(path);
  if (problem) {
    const err = new Error(problem);
    err.code = "ESYMLINK_REFUSED";
    throw err;
  }
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(tmp, flags, mode);
  try {
    try {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
      let off = 0;
      while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off);
      try { fsyncSync(fd); } catch { /* some filesystems refuse fsync; the rename still orders it */ }
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* already renamed or gone */ }
    throw err;
  }
}

/**
 * Make `dir` (and any missing parents) under `root` without passing through a
 * symlink, and write `path` inside it the same way (verifier round 2,
 * 2026-11-13). `writeFileNoFollow` checked only the file and its last
 * directory; a committed `.stwin -> <operator dir>` one level up, plus
 * `mkdirSync({recursive: true})` following it, still put files outside them
 * repository. Every component from `root` (trusted: the operator named it)
 * down to the file is lstat'ed and must be a real directory; missing ones are
 * made one at a time, never recursively.
 */
export function mkdirWithin(root, dir, { mode = 0o700 } = {}) {
  const rel = relative(root, dir);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    const err = new Error(`${dir} is not inside ${root}`);
    err.code = "ESYMLINK_REFUSED";
    throw err;
  }
  let at = root;
  for (const part of rel.split(sep).filter(Boolean)) {
    at = join(at, part);
    let st = lstatOrNull(at);
    if (!st) {
      try {
        mkdirSync(at, { mode });
      } catch (e) {
        if (e?.code !== "EEXIST") throw e;
      }
      st = lstatSync(at);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      const err = new Error(`${at} is ${st.isSymbolicLink() ? "a symlink" : "not a directory"} — refusing to write through it`);
      err.code = "ESYMLINK_REFUSED";
      throw err;
    }
  }
}

/**
 * Write `path` under `root` with no symlink anywhere between them.
 * `exclusive`: create only (O_CREAT|O_EXCL|O_NOFOLLOW) — throws EEXIST when
 * anything, a symlink included, is already there; never follows it.
 */
export function writeFileNoFollowWithin(root, path, data, { mode = 0o600, dirMode = 0o700, exclusive = false } = {}) {
  mkdirWithin(root, dirname(path), { mode: dirMode });
  if (!exclusive) {
    writeFileNoFollow(path, data, { mode });
    return;
  }
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), mode);
  try {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    let off = 0;
    while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off);
  } finally {
    closeSync(fd);
  }
}

/** Append to `path` under `root`, never through a symlink at it or above it. */
export function appendFileNoFollowWithin(root, path, data, { mode = 0o644, dirMode = 0o755 } = {}) {
  mkdirWithin(root, dirname(path), { mode: dirMode });
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0), mode);
  try {
    const buf = Buffer.from(String(data), "utf8");
    let off = 0;
    while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off);
  } finally {
    closeSync(fd);
  }
}

/**
 * Why `dir` under `root` may not be touched — a symlink or non-directory at
 * some component between them — or null. Missing components are fine (there
 * is nothing to follow). For removals: `rmSync` through a symlinked ancestor
 * deletes what it points at.
 */
export function linkBetween(root, dir) {
  const rel = relative(root, dir);
  if (rel.startsWith("..") || isAbsolute(rel)) return `${dir} is not inside ${root}`;
  let at = root;
  for (const part of rel.split(sep).filter(Boolean)) {
    at = join(at, part);
    const st = lstatOrNull(at);
    if (!st) return null;
    if (st.isSymbolicLink()) return `${at} is a symlink — refusing to go through it`;
    if (!st.isDirectory()) return `${at} is not a directory`;
  }
  return null;
}

/** Throws (ESYMLINK_REFUSED) when `linkBetween` names a problem. */
export function assertNoLinkBetween(root, dir) {
  const problem = linkBetween(root, dir);
  if (problem) {
    const err = new Error(problem);
    err.code = "ESYMLINK_REFUSED";
    throw err;
  }
}
