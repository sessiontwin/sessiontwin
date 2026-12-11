// K0.1 (AU10) and K0.2 — the R11 third shape, and the injection that hid in it.
//
// R11 names three ways a check ceases to exist rather than failing. The sweeps so
// far covered the NaN/parse shape (`launches >= NaN`, GATE F0) and the
// missing-argument shape. This is the third: a swallowed exception leaving an
// optimistic default, so a measurement that never happened prints as a clean
// result.
//
//   K0.1a  src/recover.js — `let drift = "none"` … `} catch {}`
//          A git invocation that threw left "none" in place and the morning report
//          printed `world drift: none` for a measurement that did not run.
//   K0.1b  src/verify.js  — `let dirty = ""` … `catch {}` → `uncommitted: 0`
//          A `git status` that threw produced "0 uncommitted files", i.e. a clean
//          workspace, on a verdict that never looked.
//
// K0.2 is the same file family and was found by the adversarial pass:
//
//     available({requires: ["nonexistent-xyz; echo INJECTED > /tmp/K02-PROOF.txt"]})
//     -> {"ok":true}   and /tmp/K02-PROOF.txt was written
//
// `spawnSync("command", ["-v", bin], {shell: true})` joined its arguments into one
// shell string, so `requires` — which arrives from `participants.json`, a file in
// the tree the participant edits — was interpolated into it. The injected command
// supplied the exit status, so the PATH guard reported "available" for a binary
// that does not exist, and ran whatever followed the separator. REPRODUCED before
// fixing; the security session reasoned it and said it had not run it.
//
// ── THREE-CASE OBSERVABLES ───────────────────────────────────────────────────
//
// K0.1a  (drift string when git fails, does it say "none", does a real clean repo still say "none")
//   defect   ("none",    YES, yes)   a failed measurement reads as a measured clean one
//   healthy  ("unknown…", no, yes)
//   broken   ("unknown…", no, NO )   over-tight: a genuinely clean repo now reports unknown
//
// K0.1b  (uncommitted when `git status` fails, what the CLI prints, clean-repo value)
//   defect   (0,    nothing, 0)      indistinguishable from a measured clean tree
//   healthy  (null, a warning, 0)
//   broken   (null, a warning, null) over-tight: a working repo can no longer be counted
//
// K0.2   (return value, did the injected command run, does a real binary still resolve)
//   defect   (ok:true,  YES, yes)
//   healthy  (ok:false, no,  yes)
//   broken   (ok:false, no,  NO )    over-tight: `requires` no longer works at all
//
// The third case in each is the load-bearing one. Reporting "unknown" always, or
// refusing every `requires`, would satisfy every negative case above.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, existsSync, rmSync, unlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must } from "../helpers/spawn.js";
import { available } from "../../src/participant.js";
import { reconcile } from "../../src/recover.js";
import { verify } from "../../src/verify.js";
import { Log } from "../../src/log.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A repo, plus a PATH whose `git` fails for exactly one subcommand.
 *
 *  The subcommand is the first argument that is not a global option — NOT `$1`.
 *  src/verify.js runs every git call as `git -c core.hooksPath=/dev/null -c …
 *  <subcommand>` (test/attack/the-verifier-runs-no-program-the-repository-
 *  names.test.js), so a fake that read `$1` saw `-c`, never matched, let the
 *  real `git status` succeed, and K0.1b measured nothing while still asserting
 *  a throw. The fake finds the subcommand the way git does. */
function repoWithBrokenGit(failFor) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-k01-"));
  const bin = mkdtempSync(join(tmpdir(), "stwin-k01-bin-"));
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(bin, "git"), [
    "#!/bin/sh",
    "sub=; skip=",
    'for a in "$@"; do',
    '  if [ -n "$skip" ]; then skip=; continue; fi',
    '  case "$a" in -c|-C) skip=1 ;; -*) ;; *) sub="$a"; break ;; esac',
    "done",
    `if [ "$sub" = "${failFor}" ]; then exit 1; fi`,
    `exec ${real} "$@"`,
    "",
  ].join("\n"));
  chmodSync(join(bin, "git"), 0o755);
  const git = (...a) => must("git", a, { cwd: dir }, { what: `git ${a[0]}` });
  git("init", "-q", ".");
  git("config", "user.email", "t@t.t");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "f.txt"), "x\n");
  // The mission directory lives inside the repo and is untracked, so without this
  // a "clean" fixture measures as dirty and the positive control tests the wrong
  // thing. Ignoring it is what makes "none" mean "the working tree is clean".
  writeFileSync(join(dir, ".gitignore"), ".stwin/\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  return { dir, bin, cleanup: () => { rmSync(dir, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true }); } };
}

describe("a failed measurement is never reported as a clean one", () => {
  test("K0.1a — drift says it could not measure, instead of 'none'", () => {
    const { dir, bin, cleanup } = repoWithBrokenGit("status");
    const saved = process.env.PATH;
    try {
      const log = new Log(join(dir, ".stwin"));
      log.append("MissionCreated", { id: "m", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });
      process.env.PATH = bin + delimiter + saved;
      const r = reconcile(log, dir);
      assert.notEqual(r.drift, "none",
        "git status failed — reporting 'none' is a measurement that did not happen");
      assert.match(r.drift, /unknown|could not measure/i, `got ${JSON.stringify(r.drift)}`);
    } finally { process.env.PATH = saved; cleanup(); }
  });

  test("K0.1a positive control — a genuinely clean repo still reports 'none'", () => {
    const { dir, cleanup } = repoWithBrokenGit("no-such-subcommand");
    try {
      const log = new Log(join(dir, ".stwin"));
      log.append("MissionCreated", { id: "m", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });
      const r = reconcile(log, dir);
      assert.equal(r.drift, "none",
        "over-tight: a clean working tree must still measure as clean, or the signal is worthless");
    } finally { cleanup(); }
  });

  test("K0.1b — uncommitted is null when it could not be counted, never 0", () => {
    const { dir, bin, cleanup } = repoWithBrokenGit("status");
    const saved = process.env.PATH;
    try {
      process.env.PATH = bin + delimiter + saved;
      const r = verify({ outcomes: [{ id: "t", run: "true" }], invariants: [] }, dir, {});
      assert.equal(r.uncommitted, null,
        "0 means 'counted, and there were none'; a throw must not borrow that value");
    } finally { process.env.PATH = saved; cleanup(); }
  });

  test("K0.1b positive control — a working repo still counts, and counts zero when clean", () => {
    const { dir, cleanup } = repoWithBrokenGit("no-such-subcommand");
    try {
      const r = verify({ outcomes: [{ id: "t", run: "true" }], invariants: [] }, dir, {});
      assert.equal(r.uncommitted, 0, "a clean repo must count 0, not report unknown");
      writeFileSync(join(dir, "new.txt"), "y\n");
      const r2 = verify({ outcomes: [{ id: "t", run: "true" }], invariants: [] }, dir, {});
      assert.equal(r2.uncommitted, 1, "and a dirty one must count what is there");
    } finally { cleanup(); }
  });

  test("K0.1b — the CLI distinguishes 'could not count' from 'counted zero'", () => {
    // The value is only worth carrying if the reader is told. Asserted at the
    // source because that is the layer the reporting defect lives at (R6).
    const src = readFileSync(join(ROOT, "bin", "stwin.js"), "utf8");
    assert.match(src, /r\.uncommitted === null/,
      "bin/stwin.js must branch on null before the truthiness check, or the warning never prints");
    assert.match(src, /could not count uncommitted files/);
  });

  test("K0.2 — `requires` cannot inject a shell command, and cannot fake availability", () => {
    const proof = join(tmpdir(), `k02-proof-${process.pid}.txt`);
    if (existsSync(proof)) unlinkSync(proof);
    try {
      const r = available({ id: "e", command: "node", requires: [`nonexistent-xyz; echo INJECTED > ${proof}`] });
      assert.equal(r.ok, false, "a binary that does not exist must not report available");
      assert.equal(existsSync(proof), false,
        "the injected command executed — `requires` reached a shell as syntax, not as an argument");
    } finally { if (existsSync(proof)) unlinkSync(proof); }
  });

  test("K0.2 positive control — a real binary and a shell builtin still resolve", () => {
    assert.equal(available({ id: "y", command: "node", requires: ["node"] }).ok, true,
      "over-tight: `requires` must still work, or every adapter becomes unavailable");
    assert.equal(available({ id: "z", command: "node", requires: ["cd"] }).ok, true,
      "`command -v` resolved builtins before the fix and must still do so");
    const miss = available({ id: "x", command: "node", requires: ["definitely-not-a-real-binary-zzz"] });
    assert.equal(miss.ok, false);
    assert.match(miss.reason, /not on PATH/);
  });
});
