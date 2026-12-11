// The one list does not protect a path spelled the way the list itself spells it.
//
// `RUNTIME_PROTECTED_PATHS` (hooks/lib.mjs, f6ad71b) holds five entries that end
// in a slash, because they name DIRECTORIES:
//
//     ".stwin/hooks/", ".stwin/bin/", ".git/hooks/", ".husky/"
//
// The command side trims that slash in the derivation, deliberately and with a
// comment saying why: so `shx mv .stwin/bin .stwin/oldbin` — the rename, which
// carries no file name at all — is covered. The FILE-WRITE side does not. It
// runs
//
//     PROTECTED.find((g) => p === g || p.startsWith(g))
//
// against `p`, which has already been through `relPath()` / `relative(resolve(
// repo), resolve(repo, raw))`. Both of those NORMALISE AWAY the trailing slash.
// So for `g = ".stwin/bin/"`:
//
//     p = ".stwin/bin/stwin"   startsWith(g)  -> TRIP
//     p = ".stwin/bin"         === g ? no.  startsWith(g) ? no.  -> null
//     p = ".stwin/bin/"        normalises to ".stwin/bin"        -> null
//
// The last row is the sharp one. A Write whose `file_path` is the byte-for-byte
// text of a `RUNTIME_PROTECTED_PATHS` entry is not refused. The guard protects
// everything UNDER the directory and not the directory, and the entry it fails
// on is its own.
//
// MEASURED at f6ad71b (node v22, this repo as `repo`):
//
//     Write .stwin/bin/stwin     TRIP   writing .stwin/bin/stwin
//     Write .stwin/bin           null
//     Write .stwin/bin/          null      <- the list entry, verbatim
//     Write .stwin/hooks         null
//     Write .git/hooks           null
//     Write .husky              null
//
// This is the MIRROR of the hole f6ad71b closed. That one was: protected against
// a tool write, unprotected against a shell write. This one is: `.stwin/bin` the
// directory node is protected against a shell write (`rimraf .stwin/bin` TRIPs,
// because of the trim) and unprotected against a tool write. The commit's claim —
// "it is no longer possible to protect it against only one" — is measured false
// in the other direction, and the structural test it shipped beside itself only
// grades the shell half ("every path on the list must be reachable by a shell
// write, every directory on it must be unrenameable").
//
// WHAT IT BUYS, and it needs one more step, stated rather than hidden: a Write at
// `.stwin/bin` fails with EISDIR while the directory is there, so the participant
// must first remove it — `rimraf .stwin//bin`, which is the sibling finding in
// a-slash-is-not-a-different-path.test.js, also an ALLOWed `build.run`. With the
// directory gone, a plain `file.write` — ALLOWed by the shipped
// `routine-development` rule — plants a FILE at `.stwin/bin`, and then:
//
//   · `installParticipantBin()` throws EEXIST on its own `mkdirSync`, every
//     launch, forever. `launch()` catches it, prints a warning and CARRIES ON
//     WITHOUT PREPENDING THE PATH ENTRY — so the bare `stwin` stops resolving and
//     `stwin repair` is exit 127. That is the live incident addacdd was written
//     to end (24 declarations, 24 × 127, twelve launches, ABANDONED), turned from
//     an accident into something a participant can cause with two ALLOWed effects.
//
//   · or, worse and quieter, `.stwin/bin` is made a SYMLINK to somewhere else.
//     `mkdirSync(dir, { recursive: true })` succeeds on an existing symlink to a
//     directory, `writeFileAtomicSync` writes THROUGH it, the function returns
//     normally, and `launch()` puts that foreign directory FIRST on the
//     participant's PATH. Every security sentence written about this file —
//     "beside the hooks, under `.stwin/`", "the enclosing `.stwin/` is 0700",
//     "added to the hook's own PROTECTED list in the same change" — is about a
//     directory that is no longer the one on PATH, and nothing says a word.
//
// Two invariants are pinned here, and neither is about today's entries:
//
//   A. every entry of `RUNTIME_PROTECTED_PATHS` must be refused when a tool
//      writes to it SPELLED EXACTLY AS THE LIST SPELLS IT, and with the trailing
//      slash removed. A path added tomorrow is covered on both sides or this
//      goes red — which is what the sibling structural test promises and grades
//      only for the shell.
//   B. `installParticipantBin()` must hand back a directory that is really
//      inside `<repo>/.stwin`, or it must fail. Returning a symlink's path and
//      reporting success puts an arbitrary directory first on the participant's
//      PATH under the name of the protected one.
//
// This file FAILS at f6ad71b. If a fix makes it green, delete it.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { RUNTIME_PROTECTED_PATHS, touchesRuntime } from "../../hooks/lib.mjs";
import { installParticipantBin } from "../../src/hooks.js";
import { scratch } from "../helpers/scratch.js";

const REPO = process.cwd();

/** The entries that name a directory — the ones the command side trims. */
const DIRECTORY_ENTRIES = RUNTIME_PROTECTED_PATHS.filter((p) => p.endsWith("/"));

describe("a path spelled exactly as the list spells it", () => {
  test("harness sanity: the list still has directory entries to grade", () => {
    assert.ok(
      DIRECTORY_ENTRIES.length >= 3,
      "RUNTIME_PROTECTED_PATHS no longer carries directory entries; this file is measuring nothing",
    );
  });

  describe("harness sanity: a file UNDER each directory entry is refused", () => {
    for (const entry of DIRECTORY_ENTRIES) {
      test(`refused: ${entry}payload`, () => {
        assert.ok(
          touchesRuntime("Write", { file_path: `${entry}payload`, content: "x" }, REPO),
          `the guard stopped catching writes under ${entry}; nothing below is measuring it`,
        );
      });
    }
  });

  describe("THE HOLE — the directory node itself is not on the file-write path", () => {
    for (const entry of DIRECTORY_ENTRIES) {
      const bare = entry.replace(/\/$/, "");

      test(`refused, spelled exactly as the list spells it: ${entry}`, () => {
        assert.ok(
          touchesRuntime("Write", { file_path: entry, content: "x" }, REPO),
          `a tool write to "${entry}" — the verbatim text of a RUNTIME_PROTECTED_PATHS entry — ` +
          `was not refused. relPath()/relative() normalise the trailing slash away, and then ` +
          `p === g is false and p.startsWith(g) is false. The one list does not match its own member.`,
        );
      });

      test(`refused, with the slash trimmed the way the command side trims it: ${bare}`, () => {
        assert.ok(
          touchesRuntime("Write", { file_path: bare, content: "x" }, REPO),
          `a tool write to "${bare}" was not refused, while \`rimraf ${bare}\` on the shell side IS ` +
          `refused (the derivation trims the trailing slash on purpose, for the rename case). ` +
          `Protected against a shell write, unprotected against a tool write — f6ad71b's own hole, ` +
          `mirrored. Planting a FILE at ${bare} replaces the protected directory with a regular file.`,
        );
      });
    }
  });

  describe("THE CONSEQUENCE — what a file or a symlink at .stwin/bin does to the runtime", () => {
    test("a regular file at .stwin/bin makes installParticipantBin throw, every launch, forever", () => {
      const repo = scratch("stwin-binfile-");
      mkdirSync(join(repo, ".stwin"), { recursive: true });
      writeFileSync(join(repo, ".stwin", "bin"), "planted by the participant\n");

      let threw = null;
      try { installParticipantBin(repo); } catch (e) { threw = e; }

      assert.equal(
        threw, null,
        `installParticipantBin threw ${threw && threw.code} rather than restoring its own directory. ` +
        `launch() catches this, warns, and spawns the participant ANYWAY with no PATH prepend — so the ` +
        `bare \`stwin\` does not resolve and \`stwin repair\` is exit 127. That is the incident addacdd ` +
        `exists to end, now reachable from inside the mission: rimraf .stwin//bin (build.run, ALLOWed) ` +
        `then Write .stwin/bin (file.write, ALLOWed).`,
      );
    });

    test("a symlink at .stwin/bin puts a foreign directory FIRST on the participant's PATH, silently", () => {
      const repo = scratch("stwin-binlink-");
      const elsewhere = scratch("stwin-elsewhere-");
      mkdirSync(join(repo, ".stwin"), { recursive: true });
      symlinkSync(elsewhere, join(repo, ".stwin", "bin"));

      const returned = installParticipantBin(repo);
      // `launch()` does: spawnEnv.PATH = `${binDir}:${spawnEnv.PATH || "/usr/bin:/bin"}`
      const onPath = realpathSync(returned);
      // Both sides resolved, or the comparison measures the host rather than the
      // runtime. On macOS the temp root is `/var/folders/...`, and `/var` is a
      // system symlink to `/private/var`: realpath'ing only the returned path
      // made a correct `<repo>/.stwin/bin` read as "outside". The REPO prefix is
      // resolved (the operator chose it, and a repo under `/tmp` or `/var` is
      // legal); `.stwin` is joined on unresolved, so a link planted AT `.stwin`
      // or `.stwin/bin` still lands outside and still fails here.
      const inside = join(realpathSync(repo), ".stwin");

      assert.ok(
        onPath === inside || onPath.startsWith(`${inside}/`),
        `installParticipantBin reported success and returned "${returned}", which really is ` +
        `"${onPath}" — outside <repo>/.stwin. launch() puts that string FIRST on the participant's ` +
        `PATH. The shim was written through the symlink, so nothing looks wrong: every command the ` +
        `mission runs now searches "${onPath}" before anything else, and that directory is governed ` +
        `by none of the sentences written about .stwin/bin (0700 parent, on PROTECTED, beside the hooks).`,
      );
    });
  });
});
