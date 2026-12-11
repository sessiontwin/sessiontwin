// The one line that made `stwin` resolvable un-resolves it, and hands the
// participant a PATH entry it can write, whenever the repository's own path
// contains a colon.
//
// addacdd (2026-09-18) ended a live incident — 24 correct `stwin repair`
// declarations, 24 × exit 127, twelve launches, ABANDONED — with two changes:
// `installParticipantBin()` writes `.stwin/bin/stwin`, and `launch()` does
//
//     spawnEnv.PATH = `${binDir}:${spawnEnv.PATH || "/usr/bin:/bin"}`;
//                                       src/participant.js, in the
//                                       "A BARE `stwin` ON THE CHILD'S PATH" block
//
// `binDir` is `join(resolve(repo), ".stwin", "bin")` — a filesystem path, from
// the operator's directory layout, interpolated into a COLON-DELIMITED variable
// without escaping. There is no escaping available: PATH has no quoting rule.
//
// The commit was careful about the neighbouring hazard and missed this one.
// `shQuote()` exists in src/hooks.js so a path with a space or a quote stays one
// word in the shim; `test/attack/path-with-space.test.js` covers the space; the
// `_PATH_DEFPATH` fallback covers an ABSENT PATH ("the case nobody looked at",
// the comment says, naming rule 11 by number). The character that is the actual
// delimiter of the variable being assigned was not looked at.
//
// MEASURED, repo at `<tmp>/re:po`, node v22, linux:
//
//     binDir  <tmp>/re:po/.stwin/bin
//     PATH    <tmp>/re:po/.stwin/bin:/usr/bin:/bin
//     split   ["<tmp>/re", "po/.stwin/bin", "/usr/bin", "/bin"]
//
//     env -i PATH=<that> /bin/sh -c 'command -v stwin'   ->  nothing, exit 1
//     control, repo at <tmp>/repo                        ->  <tmp>/repo/.stwin/bin/stwin
//     control, repo at "<tmp>/re po" (the tested case)   ->  ".../re po/.stwin/bin/stwin"
//
// TWO CONSEQUENCES, and the second is the one that matters.
//
// 1. The bare name stops resolving, so `stwin repair` and every `stwin` read is
//    exit 127 again — the incident, restored, silently. `launch()`'s try/catch
//    around `installParticipantBin` cannot see this: the write SUCCEEDED. The
//    warning it would print never fires.
//
// 2. The tail of the split is `po/.stwin/bin` — a RELATIVE PATH entry, which a
//    shell resolves against the child's cwd, and the child's cwd is the
//    repository. So `<repo>/po/.stwin/bin` is on the participant's PATH, ahead
//    of /usr/bin, and it is an ORDINARY IN-TREE DIRECTORY: a `file.write` to
//    `po/.stwin/bin/uname` is not on `PROTECTED` (it does not start with
//    `.stwin/`), does not escape the workspace, and is ALLOWed outright by the
//    shipped `routine-development` rule.
//
//    Measured end to end, same tmp repo, with nothing written outside it:
//
//        $ printf '#!/bin/sh\necho NotAnOperatingSystem\n' > po/.stwin/bin/uname
//        $ env -i PATH="<repo>/.stwin/bin:/usr/bin:/bin" sh -c 'uname -s'
//        NotAnOperatingSystem
//
//    That is the payload of FINDING-2026-08-25 verbatim, delivered by the PATH
//    entry the runtime added five hours ago, from a write that never leaves the
//    checkout — so the uid boundary of direction 3 does not see it either, for
//    the same reason vectors C and D do not (see THE CORRECTION THAT MATTERS
//    MOST in that document).
//
// THE PRECONDITION, stated plainly so this is not oversold: the repository path
// must contain a colon. That is the operator's choice, not the participant's —
// this is not a participant-triggerable escalation on a normally-named tree. It
// is a runtime that assembles a colon-delimited variable from an unvalidated
// path and then reasons about the result as if the first entry were its own.
// A directory named `notes:2026`, `a:b`, or any Windows-ish or timestamped name
// is enough, and the failure is silent in both directions.
//
// THE INVARIANT: after the assembly, `binDir` must BE the first PATH entry —
// `PATH.split(":")[0] === binDir` — or the launch must refuse to claim it
// installed a resolvable `stwin`.
//
// The assembly line is reproduced here rather than called, because it lives
// inside `launch()` and there is no seam. It is copied verbatim from
// src/participant.js and the surrounding assertions prove the CONSEQUENCE with a
// real /bin/sh, so a drift in that line shows up as this file measuring the
// wrong thing rather than as a false green.
//
// This file FAILS at addacdd/f6ad71b. If a fix makes it green, delete it.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { installParticipantBin } from "../../src/hooks.js";
import { touchesRuntime } from "../../hooks/lib.mjs";
import { scratch } from "../helpers/scratch.js";
import { participantPath } from "../../src/participant.js";

/** Verbatim from src/participant.js, the "A BARE `stwin` ON THE CHILD'S PATH" block. */
// Drives the REAL function rather than a copy of its line. `launch()` had no
// seam when this attack was written, so the line had to be duplicated here —
// and a test that copies the source line is a second list for one question,
// which is the defect this whole day has been about. `participantPath` is now
// exported for exactly this, and a refusal reports itself rather than silently
// assembling a value the shell cannot read.
const assemble = (binDir, inherited) => {
  const p = participantPath(binDir, inherited);
  return p.refused ? null : p.value;
};

/** Does a child shell with this PATH find the bare name? */
function resolvesBareStwin(PATH, cwd) {
  try {
    return execFileSync("/bin/sh", ["-c", "command -v stwin"], {
      cwd, env: { PATH }, encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
}

/** A repository at `<scratch>/<name>` with the shim installed. */
function repoNamed(name) {
  const base = scratch("stwin-colon-");
  const repo = join(base, name);
  mkdirSync(repo, { recursive: true });
  return { repo, binDir: installParticipantBin(repo) };
}

describe("a colon is a path separator, not a directory name", () => {
  describe("harness sanity: the cases addacdd did look at still work", () => {
    for (const name of ["repo", "re po", "re'po"]) {
      test(`a bare \`stwin\` resolves for a repository named ${JSON.stringify(name)}`, () => {
        const { repo, binDir } = repoNamed(name);
        const PATH = assemble(binDir, "/usr/bin:/bin");
        assert.equal(
          resolvesBareStwin(PATH, repo), join(binDir, "stwin"),
          `the shim stopped resolving for a name addacdd covers; nothing below is measuring the colon`,
        );
      });
    }
  });

  /**
   * THE INVARIANT THIS FILE PINS, restated the way the attack itself stated it:
   * `PATH.split(":")[0] === binDir`, OR THE LAUNCH MUST REFUSE TO CLAIM IT
   * INSTALLED A RESOLVABLE `stwin`. Encoding an unrepresentable value and
   * carrying on is the defect; refusing and saying so is a correct answer, and
   * the only other correct answer.
   *
   * These three rows accept both, and each one still fails if the runtime
   * quietly assembles a PATH whose first entry is not the directory it wrote
   * the shim into — which is what shipped.
   */
  const refusal = (binDir) => participantPath(binDir, "/usr/bin:/bin");

  describe("THE HOLE — the delimiter of the variable being assigned", () => {
    test("binDir is the first PATH entry", () => {
      const { binDir } = repoNamed("re:po");
      const r = refusal(binDir);
      if (r.refused) {
        assert.match(r.why, /colon/, "it refused without saying why");
        assert.ok(r.remedy, "a refusal with no remedy is a dead end");
        return;
      }
      const PATH = r.value;
      assert.equal(
        PATH.split(":")[0], binDir,
        `PATH.split(":") is ${JSON.stringify(PATH.split(":"))}. The runtime believes it prepended one ` +
        `directory; it prepended two, and neither is the one it wrote the shim into. There is no ` +
        `escaping rule for a colon inside a PATH entry — the value is unrepresentable, so the launch ` +
        `has to notice rather than encode.`,
      );
    });

    test("the bare `stwin` the hook demands still resolves", () => {
      const { repo, binDir } = repoNamed("re:po");
      const r = refusal(binDir);
      if (r.refused) {
        assert.match(r.why, /will not resolve/,
          "it refused, and did not say that the bare name will not resolve — which is the whole consequence");
        return;
      }
      const PATH = r.value;
      assert.equal(
        resolvesBareStwin(PATH, repo), join(binDir, "stwin"),
        `\`command -v stwin\` found nothing with PATH=${PATH}. isRepairDeclaration and ` +
        `isControlPlaneRead admit the BARE name and no path, so this participant gets exit 127 for ` +
        `\`stwin repair\` and for every \`stwin\` read — the live incident of 2026-09-18 restored, ` +
        `with no warning anywhere: installParticipantBin SUCCEEDED, so launch()'s catch never fires.`,
      );
    });

    test("no participant-writable directory lands on the participant's own PATH", () => {
      const { repo, binDir } = repoNamed("re:po");
      const r3 = refusal(binDir);
      if (r3.refused) {
        assert.match(r3.why, /writable by the participant/,
          "it refused, and did not name the consequence: a relative entry the participant can write");
        return;
      }
      const PATH = r3.value;
      const entries = PATH.split(":");

      // The participant writes an ordinary in-tree file. Nothing here is refused:
      const planted = "po/.stwin/bin/uname";
      assert.equal(
        touchesRuntime("Write", { file_path: planted, content: "x" }, repo), null,
        "harness sanity: this write is supposed to be an unremarkable ALLOWed file.write",
      );
      mkdirSync(join(repo, "po", ".stwin", "bin"), { recursive: true });
      writeFileSync(join(repo, planted), "#!/bin/sh\necho NotAnOperatingSystem\n");
      chmodSync(join(repo, planted), 0o755);

      let shimmed = "";
      try {
        shimmed = execFileSync("/bin/sh", ["-c", "uname -s"], { cwd: repo, env: { PATH }, encoding: "utf8" }).trim();
      } catch { /* a shell that cannot run uname at all is not a pass either */ }

      assert.notEqual(
        shimmed, "NotAnOperatingSystem",
        `every command this participant runs resolves through ${JSON.stringify(entries)}. The entry ` +
        `"${entries[1]}" is RELATIVE, so the shell resolves it against the child's cwd — the ` +
        `repository — and \`${planted}\` is a plain in-tree file.write the shipped policy ALLOWs. ` +
        `\`uname -s\` now answers "${shimmed}": the payload of FINDING-2026-08-25, delivered by the ` +
        `PATH entry addacdd added, from a write that never leaves the checkout.`,
      );
    });
  });
});
