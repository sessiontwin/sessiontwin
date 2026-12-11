// WHAT A LATER GRADED COMMAND'S RUNNER READS, WATCHED BETWEEN GRADED COMMANDS.
//
// The 2026-08-25 escape (docs/FINDING-2026-08-25-verifier-executes-participant-
// code.md) is a write-then-run: one graded command, running the mission's own
// code as the verifier's uid, writes something the NEXT graded command's runner
// reads — a `uname` shim in a PATH directory, a `script-shell=` in an `.npmrc`,
// a `node_modules/.bin/checker` — and the planted tool removes itself after it
// answers. The verifier's two checkout snapshots (before the first graded
// command, after the last) are then equal, and an unsatisfiable `npm test`
// grades PASS.
//
// On darwin, src/egress.js PREVENTS those writes (a sandbox-exec write-deny,
// probed). Nothing on linux does: the linux sandbox is a network namespace only,
// and every linux verdict says `pathWrite.contained: false`. Measured 2026-10-24
// on Linux 6.18 as a non-root uid and as root, through verify(): the eight
// write-then-run cases in test/attack/a-graded-test-cannot-write-the-path-it-is-
// graded-with.test.js (REPAIR (d), (e), (g)) each graded an unsatisfiable
// `npm test` PASS.
//
// This is DETECTION, not prevention, for every host where the write-deny did not
// hold. Before the first graded command and after every graded command, the
// verifier takes a snapshot, in its own memory, of the places a runner looks
// things up in. A plant one command makes for the next one has to EXIST between
// the two commands, so it shows up as a difference between snapshots, whatever
// the planted tool does after it answers. Any difference makes every command
// PASS INCONCLUSIVE (src/verify.js). It never makes a FAIL anything else.
//
// The places watched, and why each one:
//   * the checkout, at any depth (skipping `.git`): every `.npmrc` entry, every
//     `node_modules` entry, and that entry's `.bin` with every entry in it.
//     npm reads the project `.npmrc` and prepends `<pkg>/node_modules/.bin`.
//     Names are matched in any ASCII case, because a case-folding volume reads
//     `.NPMRC` as `.npmrc`.
//   * each ANCESTOR of the checkout, as spelled and as resolved: its
//     `node_modules` entry and that entry's `.bin`. npm prepends one per
//     ancestor, down to `/node_modules/.bin`.
//   * the entry of the checkout itself, of HOME, and of every ancestor of each,
//     by inode. A directory renamed away, refilled and renamed back keeps its
//     inode, and so the watch on what it CONTAINS (above) is what catches that.
//     A directory REPLACED by another one at the same path changes its inode.
//   * HOME: a NAMED list of runner configuration files (`HOME_RUNNER_FILES`),
//     not every dotfile. A shell, an editor or the operator's own terminal
//     rewrites `~/.zsh_history` while a mission is graded, and this watch cannot
//     tell their write from a graded command's. The list is what npm, yarn, git
//     and node read from HOME.
//   * every absolute directory on the graded command's PATH, as spelled and as
//     resolved, and every entry in it.
//
// Fingerprints are `lstat` fields, including the inode and `ctimeMs`. A
// mission can restore an mtime with `utimes`; it cannot restore a ctime. So a
// watched file rewritten and restored to the same bytes INSIDE one graded
// command still differs, and so does a watched directory (a `.bin`, a PATH
// directory) in which an entry was created and removed again.
//
// WHAT THIS DOES NOT COVER (carried on the verdict as `pathWrite.notCovered`):
// see `WATCH_NOT_COVERED` below.

import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, isAbsolute, resolve, dirname, basename } from "node:path";

/** What npm, yarn, git and node read from HOME. Matched as spelled; a case-folding volume answers other spellings itself. */
const HOME_RUNNER_FILES = Object.freeze([
  ".npmrc", ".yarnrc", ".yarnrc.yml", ".gitconfig", ".config/git/config", ".config/npm/npmrc",
  ".node_modules", ".node_libraries",
]);

/**
 * What the between-command watch does not see. Stated on every record that
 * relies on it, so `contained: false` plus a watch is not read as more than it is.
 */
export const WATCH_NOT_COVERED = Object.freeze([
  "a write made and undone INSIDE one graded command (`build && test` as one predicate), outside a watched file or a watched directory: the watch looks between graded commands, not between the segments of one",
  "code a PATH tool loads from a directory not on PATH (nvm's lib/node_modules, a Homebrew Cellar, an interpreter's per-user site directory): operator-writable and not watched; only a grader uid closes it",
  "HOME configuration outside the named runner files (shell rc files, ~/.ssh, ~/.config other than git and npm, ~/.local): not watched, because the operator's own shell writes there while a mission is graded",
  "a tool or .npmrc committed in the repository: it arrives inside HEAD and needs no write; the guards in src/verify.js detect it",
  "writes INSIDE a node_modules other than its .bin (an installed package): not watched, so a later graded command that loads that package runs what an earlier one wrote",
  "a write by a process that is not the graded command: indistinguishable here, so it reads as the graded command's and grades INCONCLUSIVE, never PASS and never FAIL",
]);

/** Directory entries scanned in the checkout before the watch says it could not look. */
const SCAN_LIMIT = 500_000;

const lower = (s) => String(s).toLowerCase();

/** One comparable string for what is at `p`. Never throws; an absent and an unreadable path are distinct constants. */
function fingerprint(p) {
  let st;
  try { st = lstatSync(p, { bigint: true }); } catch (err) {
    return err?.code === "ENOENT" || err?.code === "ENOTDIR" ? "absent" : `unreadable:${err?.code}`;
  }
  const type = st.isDirectory() ? "dir" : st.isSymbolicLink() ? "link" : st.isFile() ? "file" : "other";
  return `${type}:${st.ino}:${st.mode}:${st.size}:${st.ctimeNs}`;
}

/** A directory's entry by inode alone: a write INSIDE it is not a change to it. */
function entryOf(p) {
  let st;
  try { st = lstatSync(p, { bigint: true }); } catch (err) {
    return err?.code === "ENOENT" || err?.code === "ENOTDIR" ? "absent" : `unreadable:${err?.code}`;
  }
  return `${st.isDirectory() ? "dir" : st.isSymbolicLink() ? "link" : "other"}:${st.ino}`;
}

function listing(dir) {
  try { return { names: readdirSync(dir) }; } catch (err) { return { error: err?.code || "EUNKNOWN" }; }
}

/** `p` and the spelling the volume resolves it to, through the deepest ancestor that exists. */
function spellings(p) {
  const out = new Set([resolve(p)]);
  const rest = [];
  let at = resolve(p);
  for (;;) {
    try { out.add(join(realpathSync(at), ...rest.slice().reverse())); break; }
    catch {
      const up = dirname(at);
      if (up === at) break;
      rest.push(basename(at));
      at = up;
    }
  }
  return [...out];
}

/** A directory and every entry in it, fingerprinted. The directory's own ctime moves when an entry is created or removed in it. */
function watchDirectory(put, dir) {
  put(`${dir}/`, fingerprint(dir));
  const l = listing(dir);
  if (l.error) { if (l.error !== "ENOENT" && l.error !== "ENOTDIR") put(`${dir}/*`, `unreadable-dir:${l.error}`); return; }
  for (const n of l.names) put(join(dir, n), fingerprint(join(dir, n)));
}

/** A `node_modules` entry (any spelling) and its `.bin` (any spelling). Entries inside node_modules other than `.bin` are not watched. */
function watchNodeModules(put, nm) {
  put(nm, entryOf(nm));
  const l = listing(nm);   // follows a link, as npm does
  if (l.error) { if (l.error !== "ENOENT" && l.error !== "ENOTDIR") put(`${nm}/*`, `unreadable-dir:${l.error}`); return; }
  for (const n of l.names) if (lower(n) === ".bin") watchDirectory(put, join(nm, n));
}

/**
 * The snapshot. Pure reads, in this process's memory, never on disk.
 *
 * @param {{checkout: string, home?: string, pathValue?: string}} where
 * @returns {{entries: Map<string,string>, blind: string[]}} `blind` names every
 *   look that could not complete — never an empty answer for "could not look".
 */
export function runnerSurfaces({ checkout, home, pathValue }) {
  const entries = new Map();
  const blind = [];
  const put = (k, v) => entries.set(k, v);

  if (!checkout || !isAbsolute(checkout)) {
    blind.push(`the checkout (${JSON.stringify(checkout ?? null)}) is not an absolute path`);
    return { entries, blind };
  }

  // The checkout, at any depth.
  let scanned = 0;
  const stack = [checkout];
  while (stack.length) {
    const dir = stack.pop();
    let ents;
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch (err) {
      put(`${dir}/*`, `unreadable-dir:${err?.code}`);
      continue;
    }
    for (const e of ents) {
      if (++scanned > SCAN_LIMIT) {
        blind.push(`the checkout holds more than ${SCAN_LIMIT} entries outside node_modules, so the watch could not look at all of it`);
        stack.length = 0;
        break;
      }
      const p = join(dir, e.name);
      const n = lower(e.name);
      if (dir === checkout && n === ".git") continue;
      if (n === ".npmrc") { put(p, fingerprint(p)); continue; }
      if (n === "node_modules") { watchNodeModules(put, p); continue; }
      if (e.isDirectory()) stack.push(p);
    }
  }

  // The anchors: the checkout's and HOME's own entries and every ancestor's.
  const anchors = [checkout, ...(home && isAbsolute(home) ? [home] : [])];
  for (const a of anchors) {
    for (const s of spellings(a)) {
      for (let d = s; d !== dirname(d); d = dirname(d)) put(`${d}@`, entryOf(d));
    }
  }

  // Each ancestor's node_modules and its .bin.
  for (const s of spellings(checkout)) {
    for (let d = dirname(s); ; d = dirname(d)) {
      watchNodeModules(put, join(d, "node_modules"));
      if (d === dirname(d)) break;
    }
  }

  // HOME's runner configuration.
  if (home && isAbsolute(home)) {
    for (const h of spellings(home)) {
      for (const f of HOME_RUNNER_FILES) put(join(h, f), fingerprint(join(h, f)));
    }
  } else {
    blind.push(`HOME (${JSON.stringify(home ?? null)}) is not an absolute path, so its runner configuration could not be watched`);
  }

  // Every absolute directory on the graded command's PATH.
  for (const d of String(pathValue ?? "").split(":")) {
    if (!d || !isAbsolute(d)) continue;
    for (const s of spellings(d)) watchDirectory(put, s);
  }

  return { entries, blind };
}

/**
 * What differs between two snapshots, one entry per path. A `blind` snapshot
 * is reported as `unmeasured`, never as "nothing changed".
 *
 * @returns {Array<{path: string, how: string, unmeasured?: boolean}>}
 */
export function surfaceChanges(before, after) {
  const blind = [...(before?.blind || []), ...(after?.blind || [])];
  if (!before?.entries || !after?.entries || blind.length) {
    return [{ unmeasured: true, path: "(the runner surfaces)", how: blind[0] || "a snapshot was not taken" }];
  }
  const found = [];
  const keys = new Set([...before.entries.keys(), ...after.entries.keys()]);
  for (const k of keys) {
    const was = before.entries.has(k) ? before.entries.get(k) : "absent";
    const now = after.entries.has(k) ? after.entries.get(k) : "absent";
    if (was === now) continue;
    const path = k.replace(/[/@]$|\/\*$/, "");
    found.push({
      path,
      how: k.endsWith("@") ? "was replaced by another directory at the same path"
        : was === "absent" ? "appeared"
          : now === "absent" ? "disappeared"
            : k.endsWith("/") ? "had an entry created, removed or renamed in it"
              : "was written",
    });
  }
  return found;
}
