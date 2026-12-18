/**
 * A uid for which file permissions hold — so a test that measures "this cannot
 * be read" or "this cannot be removed" measures something when the suite runs
 * as root.
 *
 * Root reads a 0000 file, removes a non-empty 0555 directory and writes through
 * any mode bits. A test whose distinguishing observable is a permission refusal
 * therefore measures nothing as root: either it fails with a HARNESS sentence,
 * or — worse — it passes because the refusal never happened, and a reverted fix
 * cannot turn it red. The cloud containers this suite runs in are root.
 *
 * `unprivileged()` answers, for this process:
 *
 *   { already: true }                 not root: permissions already hold here
 *   { uid, gid, name }                root, and a child spawned with that uid/gid
 *                                     was MEASURED to be refused a 0000 file
 *   { refused: "<why>" }              root, and no such child could be had
 *
 * The probe is the property, not the uid lookup: a uid that exists but whose
 * child still reads a 0000 file (CAP_DAC_OVERRIDE, a user namespace, a node that
 * ignores `uid`) is refused, by name. The probe child prints its own uid and the
 * error code, so a child that never started is a refusal too, never a pass.
 *
 * `handTo(path, who)` / `takeBack(path)` chown a tree to that uid and back to
 * this process's, without following symlinks — for files the child must own.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, chownSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

let cached = null;

/** The passwd entry for the first of `names` that exists, read from /etc/passwd. */
function passwdEntry(names) {
  let text = "";
  try { text = readFileSync("/etc/passwd", "utf8"); } catch { return null; }
  const rows = text.split("\n").map((l) => l.split(":")).filter((r) => r.length >= 4);
  for (const name of names) {
    const r = rows.find((x) => x[0] === name);
    if (r && Number(r[2]) > 0) return { name, uid: Number(r[2]), gid: Number(r[3]) };
  }
  return null;
}

const DEFAULT_USERS = ["nobody", "nfsnobody"];

/** `users`: the passwd names to try, in order (for this helper's own test; callers omit it). */
export function unprivileged({ users = DEFAULT_USERS } = {}) {
  const memo = users === DEFAULT_USERS;
  if (memo && cached) return cached;
  const r = measure(users);
  if (memo) cached = r;
  return r;
}

function measure(users) {
  if (typeof process.getuid !== "function") return { refused: "this platform has no uids (process.getuid is absent)" };
  if (process.getuid() !== 0) return { already: true };
  const who = passwdEntry(users);
  if (!who) return { refused: `running as root, and /etc/passwd names none of ${users.join(", ")} to run the permission-dependent part as` };
  const dir = mkdtempSync(join(tmpdir(), "stwin-unprivileged-probe-"));
  try {
    chmodSync(dir, 0o755);
    const secret = join(dir, "secret");
    writeFileSync(secret, "x");
    chmodSync(secret, 0o000);
    const src = `let code = "READ"; try { require("fs").readFileSync(${JSON.stringify(secret)}); } catch (e) { code = e.code; } console.log(JSON.stringify({ uid: process.getuid(), code }));`;
    const r = spawnSync(process.execPath, ["-e", src], {
      uid: who.uid, gid: who.gid, cwd: dir, encoding: "utf8", timeout: 30_000,
      env: { PATH: process.env.PATH || "/usr/bin:/bin", HOME: dir },
    });
    let seen = null;
    try { seen = JSON.parse(String(r.stdout).trim()); } catch { /* not started */ }
    if (r.error || !seen) {
      return { refused: `running as root, and a child as ${who.name} (uid ${who.uid}) did not run: ${r.error?.message || `exit ${r.status}, ${String(r.stderr).trim().slice(0, 300)}`}` };
    }
    if (seen.uid !== who.uid) return { refused: `running as root, and a child spawned as uid ${who.uid} reported uid ${seen.uid}` };
    if (seen.code !== "EACCES") {
      return { refused: `running as root, and a child as ${who.name} (uid ${who.uid}) was not refused a 0000 file (got ${seen.code}) — permissions do not hold for it either` };
    }
    return { ...who };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function chownTree(p, uid, gid) {
  let st;
  try { st = lstatSync(p); } catch { return; }
  // lchown semantics: chownSync on a symlink would follow it out of the tree.
  if (st.isSymbolicLink()) return;
  chownSync(p, uid, gid);
  if (st.isDirectory()) for (const n of readdirSync(p)) chownTree(join(p, n), uid, gid);
}

/** Give the tree at `path` to `who` ({ uid, gid }). Root only. */
export function handTo(path, who) { chownTree(path, who.uid, who.gid); }

/** Give the tree at `path` back to this process's uid/gid. */
export function takeBack(path) { chownTree(path, process.getuid(), process.getgid()); }

/**
 * As root: run the node:test file `fileUrl` in a child `node --test` as `who`,
 * with a private HOME/TMPDIR it owns and STWIN_TEST_UNPRIVILEGED_CHILD=1, and
 * require every name in `arms` to come back `ok` — a name that never comes back
 * is a HARNESS failure (the child did not reach it), never a pass. `extraArgs`
 * go before the file (e.g. a --test-name-pattern). `lend` names single files
 * the test itself must chmod (a shipped file of this repository): each is
 * chowned to `who` for the child's run and given back to its recorded owner
 * afterwards, whatever happened. Returns the child's stdout.
 */
export function runArmsAs(who, fileUrl, arms, { extraArgs = [], env: extraEnv = {}, timeout = 300_000, lend = [] } = {}) {
  if (who.refused) throw new assert.AssertionError({ message: `HARNESS: running as root, and no uid for which permissions hold could be had, so these arms measure nothing here: ${who.refused}` });
  const base = mkdtempSync(join(tmpdir(), "stwin-unprivileged-run-"));
  const lent = [];
  try {
    for (const p of lend) {
      const st = lstatSync(p);
      if (!st.isFile()) throw new Error(`HARNESS: runArmsAs lends single regular files only, and ${p} is not one`);
      lent.push([p, st.uid, st.gid]);
      chownSync(p, who.uid, who.gid);
    }
    // HOME and TMPDIR are SIBLINGS, never one inside the other: the linux
    // sandbox lays a discard-on-exit overlay over HOME, so a TMPDIR under HOME
    // silently drops every graded command's writes to $TMPDIR — and a test of
    // what a graded command leaves behind there would measure nothing.
    chmodSync(base, 0o711);
    const home = join(base, "home");
    const tmp = join(base, "tmp");
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(tmp, { mode: 0o700 });
    handTo(home, who);
    handTo(tmp, who);
    const env = { ...process.env, ...extraEnv, STWIN_TEST_UNPRIVILEGED_CHILD: "1", HOME: home, TMPDIR: tmp, XDG_CONFIG_HOME: join(home, ".config") };
    // NODE_TEST_CONTEXT is how node:test recognises its own child; without
    // dropping it the nested run refuses to run the file at all.
    delete env.NODE_TEST_CONTEXT;
    const out = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...extraArgs, fileURLToPath(fileUrl)], {
      uid: who.uid, gid: who.gid, cwd: tmp, encoding: "utf8", env, timeout,
    });
    const tail = `${out.stdout}\n${out.stderr}`.slice(-3000);
    assert.equal(out.error, undefined, `HARNESS: the nested node --test did not start as ${who.name}: ${out.error?.message}`);
    for (const name of arms) {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      assert.match(out.stdout, new RegExp(`^\\s*(?:not )?ok \\d+ - ${esc}(?: # SKIP.*)?$`, "m"),
        `HARNESS, not a product failure — the nested run as ${who.name} never reached "${name}":\n${tail}`);
      assert.doesNotMatch(out.stdout, new RegExp(`^\\s*ok \\d+ - ${esc} # SKIP`, "m"),
        `as ${who.name} (uid ${who.uid}): "${name}" SKIPPED in the child — a skip is not a measurement:\n${tail}`);
      assert.match(out.stdout, new RegExp(`^\\s*ok \\d+ - ${esc}$`, "m"), `as ${who.name} (uid ${who.uid}): "${name}" failed:\n${tail}`);
    }
    assert.equal(out.status, 0, tail);
    assert.match(out.stdout, new RegExp(`^# pass ${arms.length}$`, "m"), `exactly the ${arms.length} arms ran and passed as ${who.name}:\n${tail}`);
    assert.match(out.stdout, /^# fail 0$/m, tail);
    return out.stdout;
  } finally {
    for (const [p, uid, gid] of lent) chownSync(p, uid, gid);
    rmSync(base, { recursive: true, force: true });
  }
}

/** True in the child runArmsAs spawned. Throws if that child is root — it would measure nothing. */
export function isUnprivilegedChild() {
  if (process.env.STWIN_TEST_UNPRIVILEGED_CHILD !== "1") return false;
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    throw new Error("STWIN_TEST_UNPRIVILEGED_CHILD is set but this process is root, so it would measure nothing");
  }
  return true;
}

/**
 * For ONE test whose observable is a permission refusal. Call it first in the
 * test body with the test's exact name:
 *
 *   if (measuredAsUnprivileged("<this test's name>", import.meta.url)) return;
 *
 * Not root: returns false and the body runs here, where permissions hold.
 * Root: re-runs exactly that test in a child `node --test` as an unprivileged
 * uid (runArmsAs: it must come back ok by name), and returns true — the body
 * already ran, measured, in the child. No such uid: throws HARNESS. Never a skip.
 */
export function measuredAsUnprivileged(name, fileUrl, opts = {}) {
  const who = unprivileged();
  if (who.already) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  runArmsAs(who, fileUrl, [name], { ...opts, extraArgs: [`--test-name-pattern=${esc}`, ...(opts.extraArgs || [])] });
  return true;
}
