/**
 * A LOCAL INIT REFUSAL KEEPS ITS REMEDY.
 *
 * `stwin init` refuses two first missions on purpose: a repository with no
 * test command and no `--done-when` ("no outcome"), and a `--done-when` that
 * already passes ("already satisfied"). Both refusals are right, and stwin
 * prints the way out — on STDOUT. Only the one-line die message goes to
 * stderr.
 *
 * `ensureInit` returned `r.stderr || r.stdout`, so a local `morning run`
 * refused by init printed one bare line ("no outcome — refusing to write a
 * contract that cannot be graded") and dropped the guidance that names the
 * one flag that fixes it. And the guidance stwin prints names `stwin init`,
 * which is not on a stranger's PATH — the remedy has to be said in morning's
 * own words.
 *
 * THE RULE. The refusal keeps both streams, and a local run refused for
 * either reason carries a `blocked` whose `do` is the `morning run` command
 * with `--done-when`, never `stwin init`.
 *
 * RED ON BASE (morning 97e0619): neither `error` nor `blocked.do` mentions
 * `--done-when`, and there is no `blocked` at all.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

/** A git repository with nothing stwin recognises as a test. */
function noTestsRepo() {
  const repo = tempDir("local-init-refusal-repo-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "local@test.invalid");
  git("config", "user.name", "Local Test");
  writeFileSync(join(repo, "notes.txt"), "nothing to test here\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  return repo;
}

const GOAL = "add a greeting to notes.txt";

function assertMorningRemedy(out, repo) {
  assert.equal(out.ok, false);
  assert.equal(out.phase, "init", `refused by stwin init: ${JSON.stringify(out)}`);
  const said = `${out.error || ""}\n${out.blocked?.do || ""}`;
  assert.match(said, /--done-when/, `the refusal hides the one flag that fixes it: ${said}`);
  assert.ok(out.blocked?.missing && out.blocked?.why && out.blocked?.do, `no blocked: ${JSON.stringify(out)}`);
  assert.ok(out.blocked.do.includes(`morning run ${JSON.stringify(GOAL)} --done-when`),
    `the remedy is the command this person runs: ${out.blocked.do}`);
  assert.doesNotMatch(out.blocked.do, /stwin init/, "stwin is not on a stranger's PATH");
  assert.equal(existsSync(join(repo, ".stwin", "events.jsonl")), false, "no mission was started");
}

describe("a local morning run refused by stwin init keeps its remedy", () => {
  const saved = {};
  before(() => {
    for (const k of ["HOME", "MORNING_HOME"]) saved[k] = process.env[k];
    const home = tempDir("local-init-refusal-home-");
    process.env.HOME = home;
    process.env.MORNING_HOME = join(home, ".morning");
  });
  after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("no test command and no --done-when: the refusal names --done-when in morning's words", async () => {
    const r = noTestsRepo();
    const out = await runMission({ repo: r, goal: GOAL, executorUri: "cli://script", demo: false, cloud: false });
    assertMorningRemedy(out, r);
    assert.match(out.error, /no outcome/, "stwin's own refusal line is kept");
    assert.match(out.error, /no test command found/, "stwin's guidance on stdout is kept, not dropped");
  });

  it("a --done-when that already passes: the refusal names --done-when in morning's words", async () => {
    const r = noTestsRepo();
    const out = await runMission({ repo: r, goal: GOAL, doneWhen: "test -f notes.txt", executorUri: "cli://script", demo: false, cloud: false });
    assertMorningRemedy(out, r);
    assert.match(out.error, /already satisfied/, "stwin's own refusal line is kept");
    assert.match(out.blocked.why, /already passes/, `the why names the real reason: ${out.blocked.why}`);
  });
});
