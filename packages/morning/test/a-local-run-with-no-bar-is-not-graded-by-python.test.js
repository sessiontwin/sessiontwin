/**
 * A LOCAL `morning run` WITH NO BAR IS NOT GRADED BY PYTHON.
 *
 * `morning run --help` said `--done-when` was "required when your tests
 * already pass". It was not: measured 2026-10-01 on a green JavaScript repo
 * (`npm test` passing, committed), `morning run "add a feature"` with no
 * --done-when was not refused. `initDoneWhen` handed a LOCAL run
 * DEFAULT_DONE_WHEN, so `stwin init` wrote `python3 -m unittest discover -s
 * tests -t . -q` into contract.json as the `done-when` outcome, a free run was
 * spent, and the agent was launched against a bar no JavaScript repo can pass
 * ("ImportError: Start directory is not importable: 'tests'") — two attempts,
 * then ABANDONED, exit 7, whatever the agent did.
 *
 * The cloud half of this was closed on 2026-09-23
 * (a-cloud-mission-with-no-bar-is-not-graded-by-python.test.js). A local run
 * now takes the same path: with no --done-when, `stwin init` infers the bar
 * from the repository itself — its own tests as the regression half, and a
 * `work` outcome that is false until the tree changes when they already pass.
 *
 * This drives the real bin/morning.js against a real green JS repo, with
 * HOME in a temp dir, a fake `codex` on PATH and --no-cloud, and reads the
 * contract.json it left. Nothing reaches the network or a real agent.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { initDoneWhen } from "../lib/run.js";
import { PARTICIPANT_ENV } from "./helpers/participant-env.mjs";
// PARTICIPANT_ENV: `morning run`'s isolation gate comes before init and before
// the meter. Without it the run gets past the gate only where an isolated
// participant user resolves on its own (`stwin-agent`, provisioned on the
// author's Mac); on a CI runner it is refused at the gate, before anything this
// file looks at (test/helpers/participant-env.mjs).

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "morning.js");
let w;

before(() => {
  w = mkdtempSync(join(tmpdir(), "morning-local-nobar-"));
  for (const d of ["home", "bin", "repo"]) mkdirSync(join(w, d));
  // A fake agent CLI that does nothing: whatever the run gets to, it is not
  // the agent that decides what contract.json says.
  writeFileSync(join(w, "bin", "codex"), "#!/bin/sh\necho codex-fake 1.0\nexit 0\n");
  chmodSync(join(w, "bin", "codex"), 0o755);
  const repo = join(w, "repo");
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "p3", scripts: { test: "node --test" } }, null, 2) + "\n");
  mkdirSync(join(repo, "test"));
  writeFileSync(join(repo, "test", "a.test.js"), 'import { test } from "node:test";\ntest("passes", () => {});\n');
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "green"], { cwd: repo });
  // Guards the guard: the repo's own suite really is green at HEAD.
  execFileSync("npm", ["test"], { cwd: repo, stdio: "ignore", env: { ...process.env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` } });
});

after(() => rmSync(w, { recursive: true, force: true }));

describe("a local run with no --done-when", () => {
  it("gets no bar from initDoneWhen — the repository is asked, as for a claimed mission", () => {
    assert.equal(initDoneWhen(null, "local"), undefined);
    assert.equal(initDoneWhen(undefined, "local"), undefined);
    assert.equal(initDoneWhen("npm run lint", "local"), "npm run lint", "a named bar still wins");
  });

  it("`morning run` on a green JS repo writes no python3 outcome into contract.json", () => {
    const r = spawnSync(process.execPath, [
      BIN, "run", "add a feature", "--repo", join(w, "repo"),
      "--executor", "cli://codex", "--no-cloud",
    ], {
      encoding: "utf8",
      timeout: 180_000,
      env: {
        ...PARTICIPANT_ENV,
        HOME: join(w, "home"),
        PATH: `${join(w, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`,
        MORNING_CREDENTIAL_STORE: "file",
        NO_COLOR: "1",
      },
    });
    const out = `${r.stdout}\n${r.stderr}`;
    const contractPath = join(w, "repo", "contract.json");
    // Guards the guard: the run reached `stwin init`. A run that stopped
    // earlier writes no contract, and "no python3 in it" would be vacuous.
    assert.ok(existsSync(contractPath), `no contract.json — the run stopped before init:\n${out}`);
    const outcomes = JSON.parse(readFileSync(contractPath, "utf8")).outcomes || [];
    const runs = outcomes.map((o) => o.run).filter(Boolean);
    assert.ok(
      !runs.some((c) => /python3/.test(c)),
      `a JS repo was handed a Python bar it can never pass: ${JSON.stringify(outcomes)}`,
    );
    assert.ok(runs.includes("npm test"), `the repo's own suite is not the regression half: ${JSON.stringify(outcomes)}`);
    // Green suite, no --done-when: stwin's synthesised `work` outcome is what
    // the work must make true — never an outcome that is already met.
    assert.ok(outcomes.some((o) => o.id === "work"), `no work outcome on a green repo: ${JSON.stringify(outcomes)}`);
    assert.doesNotMatch(out, /python3 -m unittest/, "the run still talks about the Python default");
  });

  it("`morning run --help` does not promise a refusal that never happens", () => {
    const r = spawnSync(process.execPath, [BIN, "help"], { encoding: "utf8", env: { HOME: join(w, "home"), PATH: "/usr/bin:/bin" } });
    assert.doesNotMatch(r.stdout, /required when your tests already pass/);
    assert.match(r.stdout, /--done-when "<cmd>"/);
  });
});
