// A second legal spelling of a directory — the platform's own when it has
// one, a symlink built for the purpose when it does not.
//
// Not a test file — `test/*.test.js` does not match it.
//
// Two attack suites exist because a path spelled the other legal way made
// governance vanish for a whole session: on macOS `/tmp` and `/var` are
// symlinks to `/private/tmp` and `/private/var`, so every `mktemp -d`
// repository has two names and the participant picks which one it types. The
// guards compare TREES (`deepestReal`, `relPath`, `sameTree`), and the tests
// that watch them do it by presenting both spellings.
//
// Those tests were written on the machine that has the alias for free, and
// spelled the alias by hand — `real.replace(/^\/private/, "")`. On Linux
// `/tmp` is a plain directory, so that expression returns its input, the two
// "spellings" are one string, and every assertion comparing them passes
// WITHOUT DISTINGUISHING ANYTHING. That is the shape stwin/CLAUDE.md rule 13
// names: a gate that passes on an input it never examined. Measured
// 2026-09-17 on Ubuntu, node 22: subtests 2-6 of "the tamper guard compares
// trees, not strings" green, subtest 1 (the harness check) red, so the file
// as a whole said FAIL while five of its guards said ok about nothing.
//
// This helper closes that in the direction that verifies MORE, not less. A
// symlink is a capability every POSIX filesystem has, and a symlink component
// anywhere on the path is exactly what `deepestReal` exists to resolve. So:
//
//   macOS   the native `/private` alias, as before — nothing changes there
//   Linux   `<tmpdir>/stwin-alias-XXXX/link -> <real>`, removed on exit
//
// Either way the caller receives two strings that differ and resolve to the
// same directory, and the helper has already proved both halves of that
// sentence — it throws rather than hand back a pair that cannot distinguish.
//
// What this is NOT: a test of `/tmp` itself being a symlink. A test whose
// premise is that specific fact (`realpathSync("/tmp") === "/private/tmp"`)
// keeps that premise and skips with a printed reason where it does not hold —
// see `hasNativeAlias`.

import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made = [];
let registered = false;

/**
 * Does this path have a second spelling on this platform, without our help?
 *
 * `true` exactly when resolving it changes it — the macOS `/private` case.
 * A capability check, not a `process.platform` check, so a Mac whose tmpdir
 * is not aliased answers honestly too.
 *
 * @param {string} p an existing path
 */
export function hasNativeAlias(p) {
  try { return realpathSync(p) !== p; } catch { return false; }
}

/**
 * Two spellings of one existing directory.
 *
 * @param {string} real the directory, ALREADY resolved with `realpathSync`
 *                      — the caller passes the canonical form so the pair is
 *                      unambiguous about which side is which
 * @returns {{ real: string, aliased: string, native: boolean }}
 *   `aliased !== real` and `realpathSync(aliased) === real`, both proven
 *   before returning. `native` says whether the platform supplied the alias
 *   (macOS `/private`) or this helper built one.
 */
export function secondSpelling(real) {
  if (realpathSync(real) !== real) {
    throw new Error(`secondSpelling: pass the resolved path — ${real} resolves to ${realpathSync(real)}`);
  }

  // The platform's own alias. Spelled as the macOS case is spelled, and then
  // CHECKED — a `/private` prefix is only an alias if resolving it comes back.
  const stripped = real.replace(/^\/private(?=\/)/, "");
  if (stripped !== real) {
    let resolves = false;
    try { resolves = realpathSync(stripped) === real; } catch { /* not an alias here */ }
    if (resolves) return { real, aliased: stripped, native: true };
  }

  // Built. One container directory per alias so the link has a home this
  // helper owns outright — rule 8, delete only what you created.
  if (!registered) {
    registered = true;
    process.on("exit", () => {
      for (const d of made.splice(0)) {
        try { rmSync(d, { recursive: true, force: true }); } catch { /* nothing left to remove */ }
      }
    });
  }
  const container = mkdtempSync(join(tmpdir(), "stwin-alias-"));
  made.push(container);
  const aliased = join(container, "link");
  symlinkSync(real, aliased);

  // Proven, not assumed: a helper that handed back one string twice would
  // re-open the very hole it exists to close.
  if (aliased === real) throw new Error(`secondSpelling: built alias is the input: ${aliased}`);
  const back = realpathSync(aliased);
  if (back !== real) throw new Error(`secondSpelling: ${aliased} resolves to ${back}, not ${real}`);
  return { real, aliased, native: false };
}
