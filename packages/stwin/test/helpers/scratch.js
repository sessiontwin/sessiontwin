// A temp directory that cleans itself up when the file finishes.
//
// Not a test file — `test/*.test.js` does not match it.
//
// A green suite left ~187 directories behind per run, and the shared temp root
// on the machine this was measured on held 12,641 of them. Fifteen test files
// called `mkdtempSync` and contained no `rmSync` at all, in two shapes:
//
//   const tmp = () => mkdtempSync(...)          the path is returned and
//                                               forgotten; a fixture builder
//                                               calls it, so one textual use
//                                               leaks a directory per test
//
//   new Log(mkdtempSync(...))                   the path is never bound to
//                                               anything, so cleanup is not
//                                               merely absent, it is impossible
//
// A per-file `after()` cannot help either shape on its own, because nothing
// retains the paths. So the helper retains them: every directory it hands out
// is remembered, and one `after()` — registered automatically on first use —
// removes them all.
//
// `process.on("exit")`, not `after()`. The first version used `after()` and the
// leak barely moved — 187 directories became 184 — because `after()` registered
// lazily from inside a helper, during a running test, does not attach to the
// file's scope. The distinguishing measurement is the directory count under a
// private `TMPDIR`, which is why it was taken before the fix was believed.
//
// An exit hook is safe here precisely because `node --test <files>` runs each
// test FILE in its own child process, so "the process is ending" and "this file
// is finished" are the same moment. It also survives a test that throws, which
// `after()` does not guarantee for every failure mode.

import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, isAbsolute } from "node:path";

const made = [];
let registered = false;

/**
 * A fresh scratch directory, removed when this test file's process exits.
 *
 * @param {string} [prefix] a short name so a leaked directory can be traced
 *                          back to the file that made it
 * @returns {string} the absolute path
 */
export function scratch(prefix = "stwin-") {
  register();
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

function register() {
  if (!registered) {
    registered = true;
    process.on("exit", () => {
      // Never throw out of cleanup: an exception here turns a green run red and
      // sends the reader to the wrong place entirely.
      for (const d of made.splice(0)) {
        try { rmSync(d, { recursive: true, force: true }); } catch { /* nothing left to remove */ }
      }
    });
  }
}

/**
 * The directory to make a scratch directory in when a GRADED COMMAND must
 * write into it and the harness must read what it wrote afterwards — a report
 * file, a marker a detached child leaves, a directory meant to be a writable
 * hole of the Linux write-deny.
 *
 * `tmpdir()`, unless it resolves inside HOME. Then the first of /tmp, /var/tmp
 * and /dev/shm that is a directory outside HOME: under the Linux write-deny
 * (src/egress.js, "LINUX WRITE-DENY") a graded command's HOME is an overlay
 * thrown away when the command ends, and a TMPDIR inside HOME goes with it —
 * so a report written there never reaches the harness, and a "hole" there is
 * not one. That is the product's chosen behaviour (2026-10-26, LV-3: writes
 * into holes under HOME stay discarded), so the harness, not the product,
 * moves. The same three candidates, in the same order, as the product's own
 * scratch mount point (src/egress.js `SCRATCH_OUTSIDE_HOME`).
 *
 * Never a weaker check: every assertion a caller makes on what the graded
 * command reported is unchanged; only where the report lands moves, and only
 * in the layout where it would otherwise be discarded. With TMPDIR a sibling
 * of HOME it is exactly `tmpdir()`.
 */
export function holeTmpdir() {
  const real = (p) => { try { return realpathSync(p); } catch { return null; } };
  const t = tmpdir();
  const T = real(t) ?? t;
  // The HOME a graded command gets: src/egress.js `effectiveHome`.
  let home = process.env.HOME;
  if (!home) { try { home = userInfo().homedir; } catch { home = null; } }
  const H = home && isAbsolute(home) ? real(home) : null;
  const inHome = (p) => !!H && H !== "/" && (p === H || p.startsWith(`${H}/`));
  if (!inHome(T)) return t;
  for (const base of ["/tmp", "/var/tmp", "/dev/shm"]) {
    const r = real(base);
    if (r && !inHome(r)) return base;
  }
  return t;   // nowhere else: the caller's harness check then says so
}

/** `scratch()`, made in `holeTmpdir()`. Removed when this file's process exits. */
export function scratchInAHole(prefix = "stwin-") {
  register();
  const d = mkdtempSync(join(holeTmpdir(), prefix));
  made.push(d);
  return d;
}
