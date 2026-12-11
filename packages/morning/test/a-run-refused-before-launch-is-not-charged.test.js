// A run refused before its participant launches is not charged.
//
// `morning run` charged the free meter (recordRun) and THEN called runMission,
// whose own refusals come before anything runs: `ensureInit` refusing to
// overwrite a contract.json that does not run the --done-when the user named, a bad
// --employee id, a hook install that failed. Measured: three attempts refused
// at init, each telling them to add --force, spent the month — and the fourth,
// with the --force the refusal asked for, was refused "free tier: 3 verified
// runs per month". a-refused-run-is-not-a-run.test.js covers the license's own
// refusal; this is the bin's. Audit F257.
//
// Drives the real bin/morning.js with HOME in a temp dir, a fake `codex` on
// PATH, and --no-cloud. Nothing reaches the network.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PARTICIPANT_ENV } from "./helpers/participant-env.mjs";
// PARTICIPANT_ENV: `morning run`'s isolation gate comes before init and before
// the meter. Without it the run gets past the gate only where an isolated
// participant user resolves on its own (`stwin-agent`, provisioned on the
// author's Mac); on a CI runner it is refused at the gate, before anything this
// file looks at (test/helpers/participant-env.mjs).

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "morning.js");
let w;

before(() => {
  w = mkdtempSync(join(tmpdir(), "morning-refund-"));
  for (const d of ["home", "bin", "repo"]) mkdirSync(join(w, d));
  writeFileSync(join(w, "bin", "codex"), "#!/bin/sh\necho codex-fake 1.0\n");
  chmodSync(join(w, "bin", "codex"), 0o755);
  execFileSync("git", ["init", "-q", join(w, "repo")]);
  // A contract that does not run the --done-when below: ensureInit refuses it without --force.
  writeFileSync(join(w, "repo", "contract.json"), '{"version":1,"outcomes":[]}\n');
});

after(() => rmSync(w, { recursive: true, force: true }));

function runsThisMonth() {
  const p = join(w, "home", ".morning", "state.json");
  if (!existsSync(p)) return 0;
  const runs = JSON.parse(readFileSync(p, "utf8")).runs || {};
  return Object.values(runs).reduce((a, b) => a + b, 0);
}

test("three `morning run` attempts refused at init spend no free run", () => {
  let last;
  for (let i = 0; i < 3; i += 1) {
    last = spawnSync(process.execPath, [
      BIN, "run", "fix it", "--repo", join(w, "repo"),
      "--executor", "cli://codex", "--done-when", "npm run lint", "--no-cloud",
    ], {
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...PARTICIPANT_ENV,
        HOME: join(w, "home"),
        PATH: `${join(w, "bin")}:/usr/bin:/bin`,
        MORNING_CREDENTIAL_STORE: "file",
      },
    });
    // Guards the guard: this must be the init refusal, not some earlier stop.
    assert.notEqual(last.status, 0, `attempt ${i + 1} was not refused`);
    assert.match(last.stderr, /stopped at init/, `attempt ${i + 1} stopped elsewhere:\n${last.stderr}`);
  }
  assert.equal(runsThisMonth(), 0, `free runs spent by 3 refused attempts: ${runsThisMonth()}`);
});
