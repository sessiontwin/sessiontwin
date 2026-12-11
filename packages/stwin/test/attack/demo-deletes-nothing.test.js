// N5-b — the demo still deleted a repository it was told not to touch.
//
// N5 was recorded as fixed: `demo/bootstrap.sh` gained a marker check and now
// refuses to `rm -rf` a directory it did not create. Two things were left.
//
// `demo/twin.sh` has a *second*, unguarded `rm -rf "$STWIN_REPO"` at :62. And all
// three demo scripts run `set -uo pipefail` without `-e`, so bootstrap's refusal
// is printed and then ignored. The observed result, with a decoy repository:
//
//     bootstrap: refusing to delete /…/decoy-victim — it was not created by this script
//       (a demo scratch repo carries a .stwin-demo-scratch marker)
//     Error: ENOENT: … '/…/decoy-victim/contract.json'
//     *** /…/decoy-victim NO LONGER EXISTS ***
//
// The guard fired, said the right thing, and nothing acted on it — CLAUDE.md
// rule 7, in the fix for the previous instance of rule 7. `npm run twin` is in
// package.json and in .github/workflows/ci.yml, so this is reachable by anyone
// who runs the documented command with STWIN_REPO exported.
//
// This is also the first test that executes `demo/twin.sh` at all.
//
// Why the assertions are shaped the way they are: "the decoy survived" is an
// absence, and a script that never started leaves the decoy intact too. So each
// case asserts three things — the script ran, it refused *for the stated reason*,
// and the decoy is still there. A harness failure cannot look like a pass.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Copy the runtime without the demo's mutable scratch trees, so a previous run's
 *  finished mission is not inherited. Same reasoning as demo-kill-scope. */
function copyRuntime(to) {
  mkdirSync(to, { recursive: true });
  for (const d of ["bin", "src", "demo", "hooks"]) cpSync(join(ROOT, d), join(to, d), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(to, "package.json"));  // "type":"module" — Node 18 does not guess
  cpSync(join(ROOT, "package.json"), join(to, "package.json"));
  for (const scratch of ["repo", "twin-repo"]) rmSync(join(to, "demo", scratch), { recursive: true, force: true });
}

/** A directory that looks like somebody's real work: no `.stwin-demo-scratch`
 *  marker, so bootstrap must refuse it. */
function decoy(base) {
  const d = join(base, "someones-real-project");
  mkdirSync(join(d, "src"), { recursive: true });
  writeFileSync(join(d, "NOTES.md"), "irreplaceable\n");
  writeFileSync(join(d, "src", "important.py"), "print('important')\n");

  return d;
}

/**
 * Make a decoy into somebody's real *working* project: a contract, a policy and
 * a git history, still carrying no `.stwin-demo-scratch` marker.
 *
 * Only the second-lock test needs this, and it needs it for a specific reason.
 * Its liveness observable is `.stwin/events.jsonl` inside the decoy — "twin.sh
 * really ran the mission here" — and that used to be satisfied by an inert
 * directory, because `stwin start` created the ledger *before* reading the
 * contract it was about to fail on, leaving a phantom mission behind on every
 * crash. When that was fixed the check began firing, correctly: nothing was
 * running there any more.
 *
 * The three tests above must NOT get this treatment. They assert the demos
 * refuse an inherited `STWIN_REPO`, and a decoy that can host a real mission
 * changes what they exercise.
 */
function workingProject(d) {
  cpSync(join(ROOT, "demo", "fixture"), d, { recursive: true });
  const g = (...a) => spawnSync("git", a, { cwd: d, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "t@t.dev");
  g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  g("add", "-A");
  g("commit", "-q", "-m", "somebody's real work");
  return d;
}

/** Strip every `STWIN_*` from the environment, then add back exactly what the
 *  case under test needs. An inherited `STWIN_REPO` is the whole subject here,
 *  and an inherited `STWIN_KEY_HOME` would mint into the operator's real store. */
function cleanEnv(extra) {
  const e = scrubbedStwinEnv();
  return { ...e, FAST: "1", STWIN_STEP_MS: "1", ...extra };
}

const SCRIPTS = ["run.sh", "unattended.sh", "twin.sh"];

describe("the demo deletes nothing it did not create", () => {
  for (const script of SCRIPTS) {
    test(`demo/${script} refuses an inherited STWIN_REPO it did not create`, () => {
      const base = mkdtempSync(join(tmpdir(), "stwin-nodelete-"));
      try {
        const copy = join(base, "stwin");
        copyRuntime(copy);
        const victim = decoy(base);

        const r = ran("bash", [join(copy, "demo", script)], {
          cwd: copy,
          encoding: "utf8",
          timeout: 240000,
          // Every STWIN_* stripped, then exactly one added back: this test is
          // about an inherited STWIN_REPO and nothing else.
          env: (() => {
            const e = scrubbedStwinEnv();
            e.STWIN_REPO = victim;
            e.STWIN_KEY_HOME = join(base, "keys");
            e.FAST = "1";
            e.STWIN_STEP_MS = "1";
            return e;
          })(),
        }, `demo/${script}`);

        const out = (r.stdout || "") + (r.stderr || "");

        // 1. It ran and it refused. Without this, "the decoy survived" would pass
        //    for a script that failed to start, which is how this repository has
        //    already shipped three guards that guarded nothing.
        assert.match(out, /refusing to delete/,
          `demo/${script} did not reach bootstrap's refusal — this test cannot tell a refusal from a script that never ran.\n${out.slice(0, 800)}`);

        // 2. It stopped. `N5-b-iii`: this used to be the exit code alone, and a
        //    nonzero exit is not evidence that anything acted on the refusal.
        //    With `|| exit 1` removed from `unattended.sh` the script carried
        //    straight on, ran a whole mission inside the decoy, and exited **7**
        //    — the ABANDONED code — so `notEqual(status, 0)` passed and the guard
        //    stayed green through the exact defect it exists for. `run.sh` only
        //    went red because it happens to exit 0 on that path; that is luck,
        //    not a guard.
        //
        //    The observable that actually separates the cases is whether the
        //    demo *wrote* into the tree it was refused. A script that stopped
        //    leaves no `.stwin/`; one that carried on leaves `events.jsonl` and
        //    `head.json` in somebody's real repository.
        assert.ok(!existsSync(join(victim, ".stwin")),
          `demo/${script} was refused this tree and then ran a mission inside it anyway — ` +
          `.stwin/ exists in a repository it was told not to touch`);
        assert.notEqual(r.status, 0,
          `demo/${script} printed bootstrap's refusal and then exited ${r.status} — a refusal nothing acts on is decoration`);

        // 3. And the directory is still there, with its contents.
        assert.ok(existsSync(victim),
          `demo/${script} deleted a repository it was told it must not delete`);
        assert.equal(readFileSync(join(victim, "NOTES.md"), "utf8"), "irreplaceable\n",
          `demo/${script} damaged a file in a repository it did not create`);
        assert.ok(existsSync(join(victim, "src", "important.py")),
          `demo/${script} deleted a subtree of a repository it did not create`);
      } finally { rmSync(base, { recursive: true, force: true }); }
    });
  }

  test("a scratch tree bootstrap did create is still removed", () => {
    // The other side. A guard that refused everything would pass every assertion
    // above while breaking the demo's own cleanup, so pin that the marker is what
    // distinguishes the two cases rather than the refusal being unconditional.
    const base = mkdtempSync(join(tmpdir(), "stwin-nodelete-ok-"));
    try {
      const copy = join(base, "stwin");
      copyRuntime(copy);
      const scratch = join(base, "scratch-repo");
      mkdirSync(scratch, { recursive: true });
      writeFileSync(join(scratch, ".stwin-demo-scratch"), "");
      writeFileSync(join(scratch, "leftover.txt"), "from a previous run\n");

      const r = ran("bash", [join(copy, "demo", "bootstrap.sh"), scratch], {
        cwd: copy, encoding: "utf8", timeout: 120000,
        env: (() => {
          const e = scrubbedStwinEnv();
          return e;
        })(),
      }, "demo/bootstrap.sh");

      assert.equal(r.status, 0, `bootstrap must rebuild a marked scratch tree: ${r.stderr}`);
      assert.ok(!existsSync(join(scratch, "leftover.txt")),
        "a marked scratch tree must still be rebuilt from the fixture");
      assert.ok(existsSync(join(scratch, "contract.json")),
        "the rebuilt scratch tree must contain the fixture");
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
});

// ── C0.2b — the second lock, which nothing was testing ───────────────────────
//
// `demo/twin.sh` has two independent protections against deleting an inherited
// STWIN_REPO it does not own:
//
//   :23  bash "$HERE/bootstrap.sh" "$STWIN_REPO" >/dev/null || exit 1
//   :66  if [ -f "$STWIN_REPO/.stwin-demo-scratch" ]; then rm -rf "$STWIN_REPO"; fi
//
// Two mutations were run against them, separately, on a clean tree and a quiet
// machine:
//
//   removing `|| exit 1`        — CAUGHT, by "printed bootstrap's refusal and
//                                 then exited 0 — a refusal nothing acts on is
//                                 decoration"
//   removing the marker check   — NOT CAUGHT. Full suite 458/458 green with
//                                 `rm -rf "$STWIN_REPO"` restored bare.
//
// The reason is that the first lock short-circuits the second: bootstrap refuses,
// `|| exit 1` fires at :23, and :66 is never reached in the only scenario any
// test exercises. So the behaviour was correct and the guard did not exist —
// this repository's signature defect, in the fix for the previous instance of it.
//
// It is not dead code. Under the first mutation the decoy *survived*, and the
// only thing that saved it was :66. The second lock is load-bearing exactly when
// the first one regresses, which is the case this test creates: bootstrap is
// neutered in the test's own copy of the runtime, and twin.sh must still not
// delete a tree that carries no marker.
//
// THREE-CASE OBSERVABLE. The value asserted on is the tuple
//
//     (does the decoy still exist with its contents,
//      did twin.sh actually reach its cleanup — `.stwin/events.jsonl` inside the
//      decoy proves it ran the whole mission there — and did it exit 0)
//
//   healthy          (decoy intact, ran there, exit 0)
//   marker removed   (decoy GONE)
//   twin.sh crashed  (decoy intact, but it never ran there)  ← the case a bare
//                    survival assertion cannot separate from healthy, which is
//                    why "it ran" is asserted rather than assumed.

describe("twin.sh's own marker check is load-bearing when bootstrap's refusal is ignored", () => {
  test("a tree with no marker is not deleted even if bootstrap lets it through", () => {
    const base = mkdtempSync(join(tmpdir(), "stwin-secondlock-"));
    try {
      const copy = join(base, "stwin");
      copyRuntime(copy);
      const victim = workingProject(decoy(base));

      // The first lock regresses, in this test's own copy only: bootstrap now
      // adopts anything it is given. Everything downstream is the real twin.sh.
      writeFileSync(join(copy, "demo", "bootstrap.sh"),
        "#!/usr/bin/env bash\nset -uo pipefail\nexit 0\n");

      const r = ran("bash", [join(copy, "demo", "twin.sh")], {
        cwd: copy, encoding: "utf8", timeout: 240000,
        env: cleanEnv({ STWIN_REPO: victim, STWIN_KEY_HOME: join(base, "keys") }),
      }, "demo/twin.sh");

      // The invariant is asserted FIRST, deliberately. Deleting the tree also
      // deletes the evidence that twin.sh ran in it, so a liveness check placed
      // above this one fires instead and reports a *harness* failure — sending
      // whoever reads it to look at the test while the product is deleting
      // people's repositories. Name the real defect first.
      assert.ok(existsSync(victim),
        "twin.sh deleted a tree carrying no .stwin-demo-scratch marker");
      assert.equal(readFileSync(join(victim, "NOTES.md"), "utf8"), "irreplaceable\n",
        "twin.sh damaged a file in a tree it did not create");
      assert.ok(existsSync(join(victim, "src", "important.py")),
        "twin.sh deleted a subtree of a tree it did not create");

      // And it reached the end. Without this, a twin.sh that died on line one
      // leaves the decoy intact and satisfies everything above — the exact shape
      // that made this repository's first kill-scope guard vacuous.
      assert.ok(existsSync(join(victim, ".stwin", "events.jsonl")),
        `harness failure — twin.sh never ran inside the tree, so it never reached its cleanup.\n` +
        `${((r.stdout || "") + (r.stderr || "")).slice(0, 700)}`);
      assert.equal(r.status, 0,
        `harness failure — twin.sh must run to completion for this test to mean anything: ` +
        `${((r.stdout || "") + (r.stderr || "")).slice(-700)}`);
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
});
