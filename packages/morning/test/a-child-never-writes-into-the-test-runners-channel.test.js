// A stwin child never writes into the test runner's result channel.
//
// MEASURED 2026-10-25, on a fresh clone of the public tree as `stwintest`: a
// plain `npm test` went red once with
//
//     not ok 43 - test/a-fleet-close-nobody-accepted-is-not-a-close.test.js
//       failureType: 'uncaughtException'
//       error: 'Unable to deserialize cloned data due to invalid or unsupported version.'
//
// after every subtest of that file had passed, and the next full run was green.
// Under `node --test` a test file runs in a child whose fd 1 is the runner's
// v8-serialized frame stream (NODE_TEST_CONTEXT=child-v8). lib/stwin.js spawned
// `stwin fleet run` and `stwin run` with `stdio: "inherit"`, so a second process
// wrote into the middle of that stream; the file's own run showed the stwin
// lines ("FLEET fi_… — 2/2 streams verified") in it every time. A two-file
// fixture whose tests spawn an inheriting writer reproduced the same
// uncaughtException in 2 of 3 runs. Interleaving is timing, so the red was
// intermittent; the cause is not.
//
// THE DISTINGUISHING OBSERVABLE (rule 4). Whether a stwin child's stdout bytes
// arrive on the test child's fd 1. A test-shaped process (NODE_TEST_CONTEXT=
// child-v8, its main module a *.test.js file) is run directly with its fd 1 a
// pipe this test reads:
//
//     broken   the marker is in that process's stdout   (the channel)
//     healthy  the marker is in its stderr, not stdout  (read as text)
//
// The controls prove the marker IS stdout output: with no test context, and
// for a CLI a test spawns with the variable leaked into its environment (its
// main module is not a test file), `inherit` is exactly "inherit" and the
// marker is on stdout. Each run must also say it ran (rule 5).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { inheritedStdio } from "../lib/stwin.js";

const STWIN_MODULE = new URL("../lib/stwin.js", import.meta.url).href;
const ASYNC_MARKER = "MARKER-FROM-AN-INHERITING-STWIN-CHILD";
// What the real stwin prints on stdout for a command it does not know.
const SYNC_MARKER = "the mission outlives the process";

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "morning-test-channel-"));
  const fake = join(dir, "fake-stwin.mjs");
  writeFileSync(fake, `process.stdout.write(${JSON.stringify(`${ASYNC_MARKER}\n`)});\n`);
  const body = `
import { stwin, stwinAsync } from ${JSON.stringify(STWIN_MODULE)};
const a = await stwinAsync(["anything"], { repo: ${JSON.stringify(dir)}, inherit: true, bin: ${JSON.stringify(fake)} });
const s = stwin(["no-such-command-for-this-test"], { repo: ${JSON.stringify(dir)}, inherit: true });
process.stderr.write("RAN async=" + a.status + " sync=" + s.status + "\\n");
`;
  writeFileSync(join(dir, "shape.test.mjs"), body);
  writeFileSync(join(dir, "cli.mjs"), body);
  return dir;
}

function runShape(dir, file, env) {
  const r = spawnSync(process.execPath, [join(dir, file)], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.error, undefined, `harness failure — the shape never started: ${r.error?.message}`);
  assert.match(r.stderr, /RAN async=0 sync=\d+/,
    `harness failure — the shape did not reach its end, so nothing was measured.\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  return r;
}

function baseEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

test("inside a test-runner child, an inherited stwin stdout goes to fd 2, never to the channel", () => {
  const dir = scratch();
  try {
    const r = runShape(dir, "shape.test.mjs", { ...baseEnv(), NODE_TEST_CONTEXT: "child-v8" });
    assert.ok(!r.stdout.includes(ASYNC_MARKER),
      "stwinAsync handed the test runner's v8 channel (fd 1) to a stwin child");
    assert.ok(!r.stdout.includes(SYNC_MARKER),
      "stwin() handed the test runner's v8 channel (fd 1) to a stwin child");
    assert.ok(r.stderr.includes(ASYNC_MARKER), "the async child's output must still be shown, on stderr");
    assert.ok(r.stderr.includes(SYNC_MARKER), "the sync child's output must still be shown, on stderr");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("control: with no test context, inherit is exactly inherit (the markers are stdout)", () => {
  const dir = scratch();
  try {
    const r = runShape(dir, "shape.test.mjs", baseEnv());
    assert.ok(r.stdout.includes(ASYNC_MARKER), `the async marker is not stdout output, so the test above proves nothing:\n${r.stdout}`);
    assert.ok(r.stdout.includes(SYNC_MARKER), `the sync marker is not stdout output, so the test above proves nothing:\n${r.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("control: a CLI a test spawns, carrying the variable, keeps its stdout", () => {
  const dir = scratch();
  try {
    const r = runShape(dir, "cli.mjs", { ...baseEnv(), NODE_TEST_CONTEXT: "child-v8" });
    assert.ok(r.stdout.includes(ASYNC_MARKER), "a CLI's stwin output was moved off its stdout because a test's variable leaked into it");
    assert.ok(r.stdout.includes(SYNC_MARKER), "a CLI's stwin output was moved off its stdout because a test's variable leaked into it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the decision itself: only a test file under child-v8 is a channel", () => {
  assert.deepEqual(inheritedStdio({ env: { NODE_TEST_CONTEXT: "child-v8" }, argv: ["node", "/x/a.test.js"] }), ["inherit", 2, "inherit"]);
  assert.deepEqual(inheritedStdio({ env: { NODE_TEST_CONTEXT: "child-v8" }, argv: ["node", "/x/a.test.mjs"] }), ["inherit", 2, "inherit"]);
  assert.equal(inheritedStdio({ env: { NODE_TEST_CONTEXT: "child-v8" }, argv: ["node", "/x/bin/morning.js"] }), "inherit");
  assert.equal(inheritedStdio({ env: {}, argv: ["node", "/x/a.test.js"] }), "inherit");
  assert.equal(inheritedStdio({ env: { NODE_TEST_CONTEXT: "parent" }, argv: ["node", "/x/a.test.js"] }), "inherit");
});
