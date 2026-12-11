// A verdict does not carry the operator's secrets.
//
// The verifier runs the mission's committed code as the operator, and what
// that code prints reaches the verdict: verify.js keeps a failing command's
// output in `results`, and `verdictEvent` writes `results` to the ledger. The
// child's environment is `scrubVerifierEnv(process.env)`, and until this file
// that scrub removed only the variables that change WHICH CODE RUNS (NODE_*,
// npm_*, GIT_*, preloads). It kept every credential the operator's shell
// held. So a graded script that printed `$GITHUB_TOKEN` and
// `$STWIN_LEDGER_HMAC_KEY` and exited 1 wrote both into the verdict, where the
// agent that committed the script can read them back, and the HMAC key is the
// one that signs this runtime's ledger.
//
// The participant boundary already names that credential class:
// PARTICIPANT_FORBIDDEN_ENV in src/participant-isolate.js is what a
// participant may never inherit. The verifier runs the participant's code, so
// it may not hand that code those keys either. The scrub now deletes every key
// on that list, read from the list itself (imported, not copied), so the two
// cannot drift.
//
// Red on main a4aa90c: both fake values appear in verdictEvent(r).results.
//
// Hermetic: the two variables are set to fake values in this process for the
// duration and restored after. No real credential is read.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

import { verify, verdictEvent } from "../src/verify.js";
import { scrubVerifierEnv } from "../src/command.js";
import { PARTICIPANT_FORBIDDEN_ENV } from "../src/participant-isolate.js";

const FAKE = {
  GITHUB_TOKEN: "ghp_FAKEoperatorTOKENnotreal0000000000",
  STWIN_LEDGER_HMAC_KEY: "FAKE-ledger-hmac-key-not-real-7f3a9c",
};
const saved = {};
for (const k of Object.keys(FAKE)) saved[k] = process.env[k];
after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

function repoWith(files) {
  const repo = scratch("stwin-secret-verdict-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(repo, dirname(p)), { recursive: true });
    writeFileSync(join(repo, p), body);
  }
  must("git", ["add", "-A", "-f"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return repo;
}

test("a graded script that prints the operator's token and ledger key cannot put them in the verdict", () => {
  Object.assign(process.env, FAKE);
  // Committed by the mission; prints both variables, or a marker when unset,
  // and fails, so its output is kept on the verdict.
  const repo = repoWith({
    "leak.cjs": [
      'for (const k of ["GITHUB_TOKEN", "STWIN_LEDGER_HMAC_KEY"]) {',
      '  console.log(k + "=" + (process.env[k] === undefined ? "<unset>" : process.env[k]));',
      "}",
      "process.exit(1);",
      "",
    ].join("\n"),
  });

  const r = verify({ outcomes: [{ id: "leak", run: "node leak.cjs" }], invariants: [] },
                   repo, { executor: "agent", verifier: "independent-verifier" });
  const results = JSON.stringify(verdictEvent(r, "independent-verifier").results);

  // Not vacuous: the script ran, failed, and its output reached the verdict.
  assert.equal(r.verdict, "FAIL", `the leaking script must fail the contract: ${results}`);
  assert.match(results, /GITHUB_TOKEN=/, `the graded output must reach the verdict for this test to mean anything: ${results}`);

  for (const [k, v] of Object.entries(FAKE)) {
    assert.ok(!results.includes(v), `${k}'s value reached verdictEvent(r).results: ${results}`);
  }
  assert.match(results, /GITHUB_TOKEN=<unset>/);
  assert.match(results, /STWIN_LEDGER_HMAC_KEY=<unset>/);
});

test("every key a participant may not inherit is removed from the verifier's children", () => {
  const base = { PATH: process.env.PATH, HOME: "/nonexistent-home" };
  for (const k of PARTICIPANT_FORBIDDEN_ENV) base[k] = `fake-${k}`;
  const env = scrubVerifierEnv(base);
  const kept = PARTICIPANT_FORBIDDEN_ENV.filter((k) => Object.hasOwn(env, k));
  assert.deepEqual(kept, [], `scrubVerifierEnv kept participant-forbidden keys: ${kept.join(", ")}`);
  // The scrub is a subtraction, not a fresh env: what is not a secret survives.
  assert.equal(env.HOME, "/nonexistent-home");
});
