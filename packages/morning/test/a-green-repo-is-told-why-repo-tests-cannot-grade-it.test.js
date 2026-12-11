/**
 * A GREEN REPOSITORY IS TOLD WHY `repo-tests` CANNOT GRADE IT.
 *
 * `{"verifier":"repo-tests"}` is the bar "the repository's own tests pass",
 * paired with a guard that the mission may not add, edit or delete a test.
 * On a repository whose tests ALREADY pass, that bar can never go from red to
 * green: there is nothing failing for the work to fix, and the guard forbids
 * the mission from adding the failing test itself. That is a real conflict
 * and the mission cannot run.
 *
 * What the customer was told was not that conflict. `stwin init --force
 * --done-when "npm test"` refused "already satisfied", and
 * `claimedAlreadySatisfied` closed the mission with a remedy about removing
 * the repository's `contract.json` — a file this repository never had and
 * that has nothing to do with why the bar cannot work.
 *
 * THE RULE. Before `stwin init`, the declared test command is measured at
 * base. Green, the mission is refused with the real reason: this bar grades a
 * repository whose tests fail now, and the remedy is to commit the failing
 * test first or to choose a different bar. No word about `contract.json`.
 *
 * RED ON BASE (morning 97e0619): `blocked.do` names `contract.json` and
 * `blocked.why` says nothing about the tests passing.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runMission } from "../lib/run.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

/** package.json {scripts:{test:"node --test"}} and one test, passing (or not). */
function scratchRepo({ green }) {
  const repo = tempDir(`green-repo-tests-${green ? "green" : "red"}-`);
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "green@test.invalid");
  git("config", "user.name", "Green Test");
  writeFileSync(join(repo, "package.json"), JSON.stringify({
    name: "green-scratch", version: "1.0.0", private: true, scripts: { test: "node --test" },
  }, null, 2) + "\n");
  mkdirSync(join(repo, "test"));
  writeFileSync(join(repo, "test", "sum.test.js"),
    `const test = require("node:test");\nconst assert = require("node:assert");\n`
    + `test("one plus one", () => assert.equal(1 + 1, ${green ? 2 : 3}));\n`);
  git("add", "-A");
  git("commit", "-qm", "seed");
  return repo;
}

describe("a repo-tests mission on a repository whose tests already pass", () => {
  const saved = {};
  before(() => {
    for (const k of ["HOME", "MORNING_HOME"]) saved[k] = process.env[k];
    const home = tempDir("green-repo-tests-home-");
    process.env.HOME = home;
    process.env.MORNING_HOME = join(home, ".morning");
  });
  after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("is refused with the real conflict, and the remedy is not about contract.json", async () => {
    const repo = scratchRepo({ green: true });
    const out = await runMission({
      repo,
      goal: "make the tests pass",
      doneWhen: { verifier: "repo-tests" },
      provenance: "remote",
      demo: true,
      cloud: false,
    });
    assert.equal(out.ok, false, "a bar that cannot go from red to green may not start a mission");
    assert.ok(out.blocked?.why && out.blocked?.do, `a refusal names why and what to do: ${JSON.stringify(out)}`);
    assert.match(out.blocked.why, /pass/, `the why names that the tests already pass: ${out.blocked.why}`);
    assert.match(out.blocked.why, /repo-tests/);
    assert.doesNotMatch(out.blocked.do, /contract\.json/, `the remedy is about a file this mission never had: ${out.blocked.do}`);
    assert.doesNotMatch(out.blocked.why, /contract\.json/);
    assert.match(out.blocked.do, /failing test/, `the remedy names the failing test to commit first: ${out.blocked.do}`);
    // Refused before anything was written or started.
    assert.equal(existsSync(join(repo, ".stwin", "events.jsonl")), false, "no mission was started");
    assert.equal(existsSync(join(repo, "contract.json")), false, "no contract was written");
  });

  it("a repository whose tests fail now still gets past the gate (the control)", async () => {
    const repo = scratchRepo({ green: false });
    const out = await runMission({
      repo,
      goal: "make the tests pass",
      doneWhen: { verifier: "repo-tests" },
      provenance: "remote",
      demo: true,
      cloud: false,
    });
    assert.ok(!["done-when", "init"].includes(out.phase), `a red repository is what this bar grades: ${out.phase} — ${out.error}`);
    assert.notEqual(out.close_as_failed, true);
  });
});
