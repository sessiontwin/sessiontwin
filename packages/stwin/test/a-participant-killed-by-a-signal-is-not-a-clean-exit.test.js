// A `claude` killed by a signal is not a participant that finished.
//
// `bin/participant-claude.mjs` exited with `r.status ?? 0` on every path.
// spawnSync reports `status: null` for a child that died by a signal, so an
// OOM kill, a SIGKILL from a timeout or a SIGSEGV after partial output became
// exit 0 — and src/supervise.js reads `code === 0 && !signal` as a clean exit,
// so a crash could be judged an inert participant that simply did nothing.
// (Audit stwin-cli-fleet-hooks-8: a fake `claude` that echoes `partial` and
// runs `kill -9 $$` made the wrapper exit 0.)
//
// The distinguishing observable: the wrapper's exit status. Healthy: 137
// (128 + SIGKILL), with the signal named on stderr. Broken: 0. Every output
// shape the wrapper branches on is covered, because each had its own exit.
// The control — a `claude` that exits 0 normally — still exits 0.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, chmodSync, cpSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ran } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// The wrapper reports cost through `stwin cost` beside it; snapshot it with the
// tree it runs, as test/participant-claude.test.js does.
const SNAPSHOT = scratch("stwin-psig-snap-");
for (const d of ["bin", "src", "hooks"]) cpSync(join(ROOT, d), join(SNAPSHOT, d), { recursive: true });
cpSync(join(ROOT, "package.json"), join(SNAPSHOT, "package.json"));
const WRAPPER = join(SNAPSHOT, "bin", "participant-claude.mjs");

/** A `claude` that prints `out` and then either exits 0 or kills itself with SIGKILL. */
function fakeClaude(out, { die }) {
  const bin = scratch("stwin-psig-fake-");
  writeFileSync(join(bin, "claude"),
    `#!/bin/sh\ncat <<'FAKE_EOF'\n${out}\nFAKE_EOF\n${die ? "kill -9 $$\n" : "exit 0\n"}`);
  chmodSync(join(bin, "claude"), 0o755);
  return bin;
}

function runWrapper(fakeBin) {
  const cwd = scratch("stwin-psig-cwd-");
  return ran(process.execPath, [WRAPPER, "do the thing"], {
    cwd,
    env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, STWIN_REPO: cwd, STWIN_KEY_HOME: scratch("stwin-psig-keys-") },
  }, "participant-claude.mjs");
}

const SHAPES = [
  ["output that is not JSON", "partial"],
  ["JSON with no cost figure", JSON.stringify({ type: "result", result: "half an answer" })],
  ["JSON with a cost figure", JSON.stringify({ type: "result", result: "half an answer", total_cost_usd: 0.01 })],
];

describe("participant-claude does not launder a signal death into exit 0", () => {
  for (const [what, out] of SHAPES) {
    test(`${what}, then SIGKILL: the wrapper exits 137 and names the signal`, () => {
      const r = runWrapper(fakeClaude(out, { die: true }));
      assert.notEqual(r.status, 0,
        `claude was SIGKILLed and the wrapper reported a clean exit:\n${r.stderr}`);
      assert.equal(r.status, 137, `expected 128 + SIGKILL(9), got ${r.status}:\n${r.stderr}`);
      assert.match(r.stderr, /killed by SIGKILL/);
    });
  }

  test("control: a claude that exits 0 still gives exit 0", () => {
    const r = runWrapper(fakeClaude(SHAPES[1][1], { die: false }));
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /killed by/);
    assert.match(r.stdout, /half an answer/, "harness failure: the wrapper did not run the fake claude");
  });
});
