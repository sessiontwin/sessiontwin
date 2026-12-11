// An inherited test harness is not the child's verdict.
//
// MEASURED 2026-08-21. Node's test runner exports `NODE_TEST_CONTEXT` into every
// child process it spawns. A `node --test` process that INHERITS that variable
// reads it as "run() is being called recursively", skips the file, and reports
// the empty, passing run of a suite that never executed:
//
//     node --test red.test.js                        → exit 1   (the real failure)
//     NODE_TEST_CONTEXT=child-v8 node --test red…     → exit 0   (a false green)
//
// `runCommand`'s two spawn sites (the argv path and the shell path) used to pass
// no `env`, so a child inherited `process.env` WHOLE — `NODE_TEST_CONTEXT`
// included whenever this happens: stwin's OWN suite running the verifier, which
// is how most of the verifier's coverage runs. A stwin test asserting "the
// verifier catches a failing suite" could then pass because the child exited 0
// for the wrong reason. That is the green-suite-is-a-floor trap aimed at the
// verifier itself, and it is exactly where a false green hides a real regression.
//
// The fix (src/command.js `childEnv`) strips every `NODE_TEST_*` key from the
// environment a governed subprocess is handed, so whether the child's tests
// passed is the CHILD's verdict, not one inherited from the harness that
// launched this parent.
//
// This file must itself run under `node --test`, so `NODE_TEST_CONTEXT` is set
// on THIS process — that is the whole point: the parent is poisoned, and the
// scrub must un-poison the child. The premise is asserted, not assumed: if the
// variable is absent, the cases below would prove nothing, so they skip loudly
// rather than pass vacuously (rule 13: a test that cannot run is not a test that
// passed).
//
// Mutation-proved: with the `env` scrub reverted at either spawn site, the red
// child inherits NODE_TEST_CONTEXT, exits 0, and `runCommand` reports success —
// the assertions below go red. Proof pasted into the change record.

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch.js";
import { runCommand, childEnv } from "../../src/command.js";

/** POSIX single-quote so a path with a space or a dash reaches argv as one word. */
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** A suite that genuinely fails: it must exit non-zero in a clean environment. */
const RED = `import { test } from "node:test";
import assert from "node:assert/strict";
test("this suite is red on purpose", () => { assert.equal(1, 2); });
`;

/** Write the red fixture into a scratch dir and return its `node --test <file>` string. */
function redRun() {
  const dir = scratch("stwin-childenv-");
  const file = join(dir, "red.test.js");
  writeFileSync(file, RED);
  return { dir, file, command: `${sq(process.execPath)} --test ${sq(file)}` };
}

test("childEnv strips NODE_TEST_* and keeps everything else, without mutating the input", () => {
  const base = { PATH: "/usr/bin", NODE_TEST_CONTEXT: "child-v8", NODE_TEST_SOMETHING: "x", HOME: "/h" };
  const out = childEnv(base);
  assert.equal(out.NODE_TEST_CONTEXT, undefined, "NODE_TEST_CONTEXT survived the scrub");
  assert.equal(out.NODE_TEST_SOMETHING, undefined, "a NODE_TEST_* key survived the scrub");
  assert.equal(out.PATH, "/usr/bin", "PATH must be kept intact");
  assert.equal(out.HOME, "/h", "an unrelated key must be kept intact");
  assert.equal(base.NODE_TEST_CONTEXT, "child-v8", "childEnv mutated its caller's env — it must clone");
});

test("runCommand (argv path) reports a red `node --test` child as FAILURE, harness or not", (t) => {
  if (!process.env.NODE_TEST_CONTEXT) {
    t.diagnostic("NODE_TEST_CONTEXT is unset — run this file under `node --test` or it proves nothing");
    t.skip("premise absent: not running under node --test, so the inheritance being tested cannot occur");
    return;
  }
  const { command } = redRun();
  const res = runCommand(command, { cwd: process.cwd(), timeoutMs: 60_000 });

  assert.equal(res.refused, null, `the command was refused, not run: ${res.refused}`);
  assert.equal(res.mode, "argv", `expected the argv path, got ${res.mode}`);
  assert.ok(res.result, "runCommand returned no result object");
  assert.equal(res.result.error ?? null, null, `the child failed to spawn: ${res.result.error}`);
  assert.notEqual(res.result.status, 0,
    "a red `node --test` child was reported as PASSING — NODE_TEST_CONTEXT was inherited and the child exited 0 for the wrong reason (the scrub is missing)");
  assert.equal(res.result.status, 1, `expected the child's own failing status 1, got ${res.result.status}`);
});

test("runCommand (shell path) reports a red `node --test` child as FAILURE, harness or not", (t) => {
  if (!process.env.NODE_TEST_CONTEXT) {
    t.diagnostic("NODE_TEST_CONTEXT is unset — run this file under `node --test` or it proves nothing");
    t.skip("premise absent: not running under node --test, so the inheritance being tested cannot occur");
    return;
  }
  const { command } = redRun();
  // A locally authored contract may opt into a shell; provenance is local here.
  const res = runCommand(command, { cwd: process.cwd(), timeoutMs: 60_000, shell: true });

  assert.equal(res.refused, null, `the shell command was refused, not run: ${res.refused}`);
  assert.equal(res.mode, "shell", `expected the shell path, got ${res.mode}`);
  assert.ok(res.result, "runCommand returned no result object");
  assert.equal(res.result.error ?? null, null, `the child failed to spawn: ${res.result.error}`);
  assert.notEqual(res.result.status, 0,
    "a red `node --test` child was reported as PASSING through the shell path — the shell spawn site also inherited NODE_TEST_CONTEXT");
});
