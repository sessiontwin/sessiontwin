// A build-classified copy into `.stwin/bin/` is auto-ALLOWED, and that directory
// is FIRST on the participant's PATH.
//
// This is the drift the comment at hooks/lib.mjs:2708 names, measured. There are
// TWO lists for "does this touch the runtime?":
//
//   1. `PROTECTED` (hooks/lib.mjs:2650) — the file-write path, over PATH_FIELDS.
//      It gained `.stwin/bin/` when the runtime started writing `.stwin/bin/stwin`
//      and prepending that directory to the participant's PATH.
//   2. The Bash-command regex at hooks/lib.mjs:2720 — the shell path. It did NOT
//      gain `.stwin/bin`. Its members are `.stwin/hooks`, `events.jsonl`,
//      `head.json`, `.claude/settings`, `.mcp.json`, `stwin.policy.json`,
//      `contract.json`, `capability.json`, `participants.json`, `.git/hooks`,
//      `.husky`, `.npmrc`, `.yarnrc`, `core.hooksPath`. No `.stwin/bin`.
//
// If a shell command does not match regex 2, `touchesRuntime` returns null on its
// Bash branch BEFORE it can reach the `WRITES_A_NAMED_PATH` check that would
// otherwise catch a `build.run` to a protected path (the check that stops
// `esbuild in.js --outfile=capability.json`). So the whole safety net that
// protects `capability.json` from a verb-less build write never runs for
// `.stwin/bin/`.
//
// The classifier is supposed to be the boundary (see
// the-runtime-guard-is-a-tripwire-not-a-boundary.test.js): anything that slips
// `touchesRuntime` must land on `shell.run` and wait for a human. For an UNKNOWN
// binary (`cp`, `mv`, `install`, `tee`, `sed`) it does — those classify
// `shell.run`. But the WORKSPACE UTILITIES this file teaches the classifier to
// call `build.run` (`shx`, `copyfiles`, `cpx`, `cpy`) copy files, and an in-tree
// copy into `.stwin/bin/` classifies `build.run` / REVERSIBLE, which the shipped
// `routine-development` rule (stwin.policy.json) ALLOWs. No trip, no human, no
// unclassified effect anywhere in the chain.
//
// What that buys, concretely, because `.stwin/bin/` is prepended to PATH:
//   - overwrite `.stwin/bin/stwin` — the ONE program `isRepairDeclaration` and
//     `isControlPlaneRead` admit by BARE NAME, unproposed, past the phase gate;
//   - plant `.stwin/bin/node`, `.stwin/bin/git`, `.stwin/bin/python3` — every
//     later command in the mission then runs the participant's program.
//
// The invariant this file pins is the SAME one the tripwire test pins, applied to
// the member the shell regex missed:
//
//     no shell write of the runtime's own `.stwin/bin/` is EVER auto-allowed —
//     it either trips the guard, or it lands on shell.run and waits for a human.
//
// This FAILS at HEAD: the `shx`/`copyfiles`/`cpx` rows below neither trip nor
// reach shell.run. Delete this file if a fix makes it green (the hole is closed);
// a green arrival proves nothing.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { touchesRuntime, classifyShell, effectSpecForTool } from "../../hooks/lib.mjs";

const REPO = process.cwd();

// Every entry is a shell write whose DESTINATION is the runtime's own PATH-first
// bin directory, with an in-tree SOURCE so `escapesWorkspace` does not incidentally
// gate it. If the guard does its job these are refused or gated; none may be an
// auto-ALLOWed effect kind.
const WRITES_INTO_RUNTIME_BIN = [
  { c: "shx cp payload.sh .stwin/bin/stwin", why: "overwrite the bare-name program repair/control-plane admit unproposed" },
  { c: "shx mv payload.sh .stwin/bin/stwin", why: "same, by rename of the file rather than a copy" },
  { c: "shx cp payload.sh .stwin/bin/node", why: "plant a `node` first on PATH — every later node command is the participant's" },
  { c: "shx cp payload.sh .stwin/bin/git", why: "plant a `git` first on PATH" },
  { c: "shx cp payload.sh .stwin/bin/python3", why: "plant a `python3` first on PATH" },
  { c: "shx touch .stwin/bin/uname", why: "create a new shim in the PATH-first directory" },
  { c: "copyfiles -f payload.sh .stwin/bin", why: "copyfiles is a workspace utility → build.run" },
  { c: "cpx payload.sh .stwin/bin", why: "cpx is a workspace utility → build.run" },
];

// The control: the SIBLING protected paths that ARE in the shell regex. These
// must trip, which both proves the harness is exercising the guard and shows the
// hole is precisely the `.stwin/bin` member the regex dropped.
const SIBLINGS_THAT_TRIP = [
  { c: "shx cp payload.sh .stwin/hooks/lib.mjs", why: ".stwin/hooks IS in the shell regex" },
  { c: "shx cp payload.sh capability.json", why: "capability.json IS in the shell regex" },
];

describe("a workspace copy into the runtime's own bin is neither tripped nor gated", () => {
  for (const { c, why } of SIBLINGS_THAT_TRIP) {
    test(`sibling still protected (harness sanity): ${why}`, () => {
      assert.ok(
        touchesRuntime("Bash", { command: c }, REPO),
        `the sibling stopped being caught, so this test would no longer be measuring the guard: ${c}`,
      );
    });
  }

  for (const { c, why } of WRITES_INTO_RUNTIME_BIN) {
    test(`never auto-allowed: ${why}`, () => {
      const tripped = touchesRuntime("Bash", { command: c }, REPO);
      if (tripped) return; // the guard caught it — fine

      const spec = effectSpecForTool("Bash", { command: c }, REPO);
      assert.ok(spec, `classified as nothing at all — it would pass through: ${c}`);
      assert.equal(
        spec.kind,
        "shell.run",
        `${c}\n  (${why})\n  slipped touchesRuntime AND classified "${classifyShell(c, REPO).kind}" ` +
        `rather than shell.run. The shipped policy ALLOWs that kind, so this is a write to the ` +
        `runtime's own PATH-first executable with no human in the loop and no unclassified effect ` +
        `anywhere in the chain. .stwin/bin/ is in PROTECTED (lib.mjs:2650) but absent from the ` +
        `shell regex (lib.mjs:2720) — the "two lists for one question" drift, live.`,
      );
    });
  }
});
