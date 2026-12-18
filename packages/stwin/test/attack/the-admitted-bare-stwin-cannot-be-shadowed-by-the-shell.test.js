// The bare `stwin` the hook admits unproposed cannot be shadowed by a shell
// function or alias — hook gap 2 of 2026-10-24, re-checked 2026-12-18.
//
// `stwin status` (a control-plane read) and `stwin repair --strategy …` (a
// repair declaration) are answered with an explicit ALLOW and nothing on the
// ledger, on the premise that the bare word reaches the runtime.
// `bareStwinShadow` checks where PATH sends it. But the shell consults its
// aliases and functions BEFORE PATH, and the vendor's Bash tool sources a shell
// snapshot before every command. The 2026-10-24 record named the prelude's
// `unalias stwin`; there is no prelude at this HEAD, and a plain `unalias` would
// not help: a function named `unalias` shadows it (measured — bash runs the
// function and the alias survives). At the head of `main` on 2026-12-18 the hook
// allowed `stwin status` AS WRITTEN, and with a function `stwin` in the shell's
// startup file bash ran the function.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): what bash prints when it runs the
// command the hook allowed, under a startup file (BASH_ENV) that defines a
// function and an alias `stwin`, functions named `unalias`, `exec`, `command`,
// `builtin` and the runtime's absolute path —
//
//   shadowed   "SHADOW" (the participant's function ran, unproposed)
//   pinned     "REAL-RUNTIME status" (the verified runtime ran)
//
// Rule 5: the same startup file is shown to shadow the UNPINNED command, so a
// pass is never a startup file that did nothing.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { anchored, allowed, plain } from "../helpers/anchored-hook.js";
import { pinBareStwin } from "../../hooks/lib.mjs";

function shadowingStartup(m, runtime) {
  const f = join(m.base, "startup.sh");
  writeFileSync(f, [
    "shopt -s expand_aliases",
    "stwin() { echo SHADOW; }",
    "alias stwin='echo SHADOW'",
    "unalias() { echo SHADOW; }",
    "command() { echo SHADOW; }",
    "builtin() { echo SHADOW; }",
    "exec() { echo SHADOW; }",
    `function ${runtime} { echo SHADOW; }`,
    "",
  ].join("\n"));
  return f;
}

function runUnder(m, startup, command) {
  // Two-stage, as the vendor does it: the startup file is sourced, THEN the
  // command is parsed — so aliases defined there are live for it.
  const r = spawnSync("bash", ["-c", `source ${JSON.stringify(startup)}\neval "$CMD"`], {
    cwd: m.d, encoding: "utf8", env: { ...process.env, CMD: command },
  });
  return (r.stdout || "") + (r.stderr || "");
}

describe("hook gap 2: the admitted bare stwin runs the verified runtime, whatever the shell defines", () => {
  for (const command of ["stwin status", "stwin status && stwin log", "stwin repair --strategy \"retry the build; then verify\""]) {
    test(`\`${command}\``, () => {
      const m = anchored("stwin-shadow-");
      try {
        const runtime = join(m.root, "bin", "stwin");
        writeFileSync(runtime, `#!/bin/sh\necho "REAL-RUNTIME $*"\n`);
        chmodSync(runtime, 0o755);
        const startup = shadowingStartup(m, runtime);
        assert.match(runUnder(m, startup, command), /SHADOW/,
          "harness failure — the startup file does not shadow the unpinned command");

        const r = m.pre("Bash", { command }, m.d, { extraEnv: { PATH: `${join(m.root, "bin")}:${process.env.PATH}` } });
        assert.equal(r.status, 0, `the admission was refused: ${plain(r.stderr)}`);
        assert.ok(allowed(r), "the admission did not answer with an allow");
        assert.equal(m.proposed(), 0, "an admission is not a proposal");
        const out = JSON.parse(r.stdout).hookSpecificOutput;
        const pinned = out.updatedInput?.command;
        assert.equal(typeof pinned, "string", "the hook allowed the bare word as written — no updatedInput pins it to the runtime");
        const ran = runUnder(m, startup, pinned);
        assert.doesNotMatch(ran, /SHADOW/, `the pinned command still ran the participant's shadow:\n${pinned}\n${ran}`);
        assert.match(ran, /REAL-RUNTIME (status|repair)/, `the pinned command did not run the runtime:\n${pinned}\n${ran}`);
      } finally { m.cleanup(); }
    });
  }
});

describe("pinBareStwin keeps the separators and refuses what it cannot rebuild", () => {
  test("separators are the participant's own", () => {
    const p = pinBareStwin("stwin status || stwin log", "/opt/s/stwin");
    assert.match(p, /\) \|\| \(/);
    assert.match(p, /^POSIXLY_CORRECT=1 && \{/);
  });
  test("a path with a quote, or a relative path, is not pinned", () => {
    assert.equal(pinBareStwin("stwin status", "/opt/it's/stwin"), null);
    assert.equal(pinBareStwin("stwin status", "bin/stwin"), null);
  });
});
