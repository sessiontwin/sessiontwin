// F9 — the demo kills its own participant, and nothing else on the machine.
//
// `demo/run.sh` used to issue `pkill -9 -f "participant.js work"`: a pattern kill
// across every process on the host. During this repository's own review it killed
// participants belonging to three unrelated clones and to the author's working
// copy, and turned `bash test/chaos.sh 10` red twice with
// `ledger:duplicated-effects` — the single strongest assertion in the README —
// with no way for the harness to tell that from a real defect.
//
// The behaviour was corrected in that cycle and nothing tested it, so restoring
// the global kill left the whole suite green. This is that missing test: a
// process outside the repository, whose command line matches the pattern the old
// kill used, must still be alive when the demo is finished with it.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, cpSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { must } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A process environment with every STWIN_* variable stripped.
 *
 *  These tests spawn the real CLI through a shell script. Forwarding the whole
 *  ambient environment means a STWIN_REPO or STWIN_KEY_HOME set in whatever shell
 *  invoked `npm test` silently redirects the child at another mission — a failure
 *  that looks exactly like a product defect. Start from a known environment and
 *  add back only what the test means to say.
 */
function cleanEnv(extra = {}) {
  const env = scrubbedStwinEnv();
  return { ...env, ...extra };
}

/** Copy the runtime WITHOUT the demo's mutable scratch repositories.
 *
 *  `demo/repo` and `demo/twin-repo` are gitignored scratch trees rebuilt by
 *  bootstrap on demand, and a previous run leaves a finished mission in them. A
 *  copy that carries one starts from a mission that is already COMPLETED.
 */
function copyRuntime(from, to) {
  mkdirSync(to, { recursive: true });
  for (const d of ["bin", "src", "demo", "hooks"]) cpSync(join(from, d), join(to, d), { recursive: true });
  cpSync(join(from, "package.json"), join(to, "package.json"));  // "type":"module" — Node 18 does not guess
  cpSync(join(from, "package.json"), join(to, "package.json"));
  for (const scratch of ["repo", "twin-repo"]) rmSync(join(to, "demo", scratch), { recursive: true, force: true });
}


describe("the demo's kill is scoped to the process it started", () => {
  test("a matching process outside the repository survives the demo", async () => {
    const base = mkdtempSync(join(tmpdir(), "stwin-killscope-"));
    let sentinel = null;
    try {
      // A copy of the runtime, so the demo does not mutate the real tree.
      const copy = join(base, "stwin");
      copyRuntime(ROOT, copy);

      // A bystander whose command line is exactly what the old `pkill -f`
      // pattern matched. It belongs to nobody and must be left alone.
      const outside = join(base, "participant.js");
      writeFileSync(outside, "setTimeout(() => {}, 600000);\n");
      // Record the death as it happens. Reading `sentinel.exitCode` after the
      // run is not enough: `spawnSync` blocks the event loop, so a sentinel that
      // has already been SIGKILLed still reports `exitCode === null` — the value
      // a healthy process has — until node gets a turn to reap it. Asserting on
      // that made this very test pass while the global kill was restored.
      let died = null;
      sentinel = spawn("node", [outside, "work"], { stdio: "ignore" });
      sentinel.on("exit", (code, signal) => { died = { code, signal }; });

      await new Promise((r) => setTimeout(r, 300));
      assert.equal(died, null, "the sentinel must be running before the demo starts");

      const r = must("bash", [join(copy, "demo", "run.sh")], {
        cwd: copy, timeout: 240000,
        env: cleanEnv({ FAST: "1", STWIN_STEP_MS: "1", STWIN_KEY_HOME: join(base, "keys") }),
      }, { what: "the demo" });
      // A demo that never reached its kill step cannot demonstrate the kill is
      // scoped, and a surviving sentinel would mean nothing.
      assert.match((r.stdout || "") + (r.stderr || ""), /kill -9/,
        "the demo must have reached the step that kills its participant");
      await new Promise((r) => setTimeout(r, 500));   // let the exit event land

      assert.equal(died, null,
        `the demo killed a process it did not start (${JSON.stringify(died)}) — a harness that reaches ` +
        "outside its own process tree produces failures indistinguishable from product defects");
    } finally {
      try { sentinel?.kill("SIGKILL"); } catch { /* already gone */ }
      rmSync(base, { recursive: true, force: true });
    }
  });
});
