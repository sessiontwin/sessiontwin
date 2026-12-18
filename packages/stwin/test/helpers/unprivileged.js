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
import { spawnSync } from "node:child_process";
import { chmodSync, chownSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

export function unprivileged() {
  if (cached) return cached;
  if (typeof process.getuid !== "function") return (cached = { refused: "this platform has no uids (process.getuid is absent)" });
  if (process.getuid() !== 0) return (cached = { already: true });
  const who = passwdEntry(["nobody", "nfsnobody"]);
  if (!who) return (cached = { refused: "running as root, and /etc/passwd names no unprivileged 'nobody' user to run the permission-dependent part as" });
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
      return (cached = { refused: `running as root, and a child as ${who.name} (uid ${who.uid}) did not run: ${r.error?.message || `exit ${r.status}, ${String(r.stderr).trim().slice(0, 300)}`}` });
    }
    if (seen.uid !== who.uid) return (cached = { refused: `running as root, and a child spawned as uid ${who.uid} reported uid ${seen.uid}` });
    if (seen.code !== "EACCES") {
      return (cached = { refused: `running as root, and a child as ${who.name} (uid ${who.uid}) was not refused a 0000 file (got ${seen.code}) — permissions do not hold for it either` });
    }
    return (cached = { ...who });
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
