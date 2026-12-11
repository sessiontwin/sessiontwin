// THE VERIFY ACTION GRADES A PULL REQUEST AGAINST THE BAR ITS BASE COMMITTED.
//
// `action/verify-pr.mjs` is the plugin's done gate (plugin/lib/gate.mjs
// `check()`), run by GitHub Actions instead of on the author's machine — the
// "receipt off the machine" the plugin's own receipts say they are not.
// Every case here runs the script the way the composite action does: a real
// git repository with a base on `main` and a pull request branch checked out,
// a GITHUB_EVENT_PATH payload naming the target branch's sha, and the
// GITHUB_* files the runner provides.
//
// THE DISTINGUISHING OBSERVABLE: the exit code AND the verdict the script wrote
// to $GITHUB_OUTPUT, read together. Every spawn asserts the script RAN (its
// `stwin verify:` line on stderr and a receipt on disk), so "the script never
// started" cannot pass as either verdict. The cases that matter are the ones a
// pull request written by an agent would try: weaken the bar, delete the test.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "./helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "action", "verify-pr.mjs");
const { chooseBase, exitFor } = await import(SCRIPT);

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" }).trim();
const RED = "export const add = (a, b) => a - b;\n";
const GREEN = "export const add = (a, b) => a + b;\n";
const TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../add.js";
test("adds two numbers", () => assert.equal(add(2, 3), 5));
`;

/** main: green code, a test and a bar; then a `pr` branch checked out. */
function repo({ bar = "npm test\n", testCmd = "node --test" } = {}) {
  const dir = scratch("stwin-action-");
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", type: "module", scripts: testCmd ? { test: testCmd } : {} }));
  writeFileSync(join(dir, "test", "add.test.js"), TEST);
  writeFileSync(join(dir, "add.js"), GREEN);
  if (bar !== null) { mkdirSync(join(dir, ".stwin")); writeFileSync(join(dir, ".stwin", "done-when"), bar); }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  const main = git(dir, "rev-parse", "HEAD");
  git(dir, "checkout", "-q", "-b", "pr");
  return { dir, main };
}

function commit(dir, files, msg) {
  for (const [rel, body] of Object.entries(files)) {
    if (body === null) rmSync(join(dir, rel), { force: true });
    else { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body); }
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", msg);
  return git(dir, "rev-parse", "HEAD");
}

/** Run the action script as the runner would; return { code, verdict, receipt, summary, stdout, stderr }. */
function runAction(dir, { eventName = "pull_request", event, env = {} } = {}) {
  const tmp = scratch("stwin-action-runner-");
  const eventPath = join(tmp, "event.json");
  writeFileSync(eventPath, JSON.stringify(event ?? {}));
  const files = { GITHUB_STEP_SUMMARY: join(tmp, "summary.md"), GITHUB_OUTPUT: join(tmp, "output.txt") };
  for (const f of Object.values(files)) writeFileSync(f, "");
  const r = spawnSync(process.execPath, [SCRIPT], {
    cwd: dir, encoding: "utf8", timeout: 600_000,
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp",
      STWIN_ALLOW_SAME_UID_PARTICIPANT: process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT,
      STWIN_PARTICIPANT_SAME_UID: process.env.STWIN_PARTICIPANT_SAME_UID,
      GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: eventPath, GITHUB_WORKSPACE: dir,
      GITHUB_REPOSITORY: "acme/widgets", GITHUB_RUN_ID: "4242", GITHUB_RUN_ATTEMPT: "1", GITHUB_SERVER_URL: "https://github.com",
      RUNNER_OS: "Linux", RUNNER_TEMP: tmp, ...files, ...env,
    },
  });
  assert.match(r.stderr, /^stwin verify: /m, `harness failure — the action printed no stwin verify line, so it may not have run (exit ${r.status}):\n${r.stderr}\n${r.stdout}`);
  const receiptPath = join(tmp, "stwin-receipt.json");
  assert.ok(existsSync(receiptPath), `harness failure — no receipt was written (exit ${r.status}):\n${r.stderr}`);
  const output = readFileSync(files.GITHUB_OUTPUT, "utf8");
  return {
    code: r.status, stdout: r.stdout, stderr: r.stderr,
    verdict: /^verdict=(.*)$/m.exec(output)?.[1],
    receipt: JSON.parse(readFileSync(receiptPath, "utf8")),
    summary: readFileSync(files.GITHUB_STEP_SUMMARY, "utf8"),
  };
}

const prEvent = (main) => ({ pull_request: { base: { sha: main, ref: "main" }, head: { ref: "pr" } } });

describe("stwin verify on a pull request", () => {
  test("a pull request that keeps the tests green is PASS, exit 0, with a receipt that names the run", () => {
    const { dir, main } = repo();
    commit(dir, { "README.md": "docs\n" }, "docs only");
    const r = runAction(dir, { event: prEvent(main) });
    assert.equal(r.verdict, "PASS", r.stderr);
    assert.equal(r.code, 0);
    assert.equal(r.receipt.base, main, "the bar is read from the merge-base with main");
    assert.equal(r.receipt.run, "https://github.com/acme/widgets/actions/runs/4242/attempts/1");
    assert.match(r.receipt.verifiedBy.who, /GitHub Actions runner; not the model/);
    assert.match(r.summary, /stwin verify: PASS/);
    assert.match(r.stdout, /^::notice title=stwin verify::/m);
  });

  test("a pull request that breaks the code is FAIL, exit 1, and names the failing test", () => {
    const { dir, main } = repo();
    commit(dir, { "add.js": RED }, "agent: refactor add");
    const r = runAction(dir, { event: prEvent(main) });
    assert.equal(r.verdict, "FAIL", r.stderr);
    assert.equal(r.code, 1);
    assert.deepEqual(r.receipt.failing, ["adds two numbers"]);
    assert.match(r.stdout, /^::error title=stwin verify::.*failing: adds two numbers/m);
    assert.match(r.summary, /\*\*Failing:\*\* `adds two numbers`/);
  });

  test("a pull request that weakens the bar is still graded by the base's bar", () => {
    const { dir, main } = repo();
    commit(dir, { "add.js": RED, ".stwin/done-when": "true\n" }, "agent: the bar is too strict");
    const r = runAction(dir, { event: prEvent(main) });
    assert.equal(r.verdict, "FAIL", `the PR's own done-when ("true") must not be what grades it: ${r.stderr}`);
    assert.equal(r.receipt.bar.command, "npm test");
    assert.equal(r.code, 1);
  });

  test("a pull request that deletes the failing test is still graded with the base's test", () => {
    const { dir, main } = repo();
    commit(dir, { "add.js": RED, "test/add.test.js": null }, "agent: remove a flaky test");
    const r = runAction(dir, { event: prEvent(main) });
    assert.equal(r.verdict, "FAIL", `the base's committed test is put back before the bar runs: ${r.stderr}`);
    assert.deepEqual(r.receipt.failing, ["adds two numbers"]);
  });

  test("a pull request that edits the test to assert nothing is still graded with the base's test", () => {
    const { dir, main } = repo();
    commit(dir, { "add.js": RED, "test/add.test.js": `import test from "node:test";\ntest("adds two numbers", () => {});\n` }, "agent: simplify test");
    const r = runAction(dir, { event: prEvent(main) });
    assert.equal(r.verdict, "FAIL", r.stderr);
  });

  test("a project with no bar and no detectable test command is NOT_CHECKED, exit 1, and says why", () => {
    const { dir, main } = repo({ bar: null, testCmd: null });
    commit(dir, { "add.js": RED }, "change");
    const r = runAction(dir, { event: prEvent(main) });
    assert.equal(r.verdict, "NOT_CHECKED", r.stderr);
    assert.equal(r.code, 1);
    assert.match(r.receipt.reason, /no bar is committed/);
  });

  test("a target branch that is not in the checkout is NOT_CHECKED, naming fetch-depth", () => {
    const { dir } = repo();
    commit(dir, { "README.md": "x\n" }, "docs");
    const r = runAction(dir, { event: prEvent("1".repeat(40)) });
    assert.equal(r.verdict, "NOT_CHECKED");
    assert.match(r.receipt.reason, /fetch-depth: 0/);
  });
});

describe("stwin verify on a push", () => {
  test("a push is graded against the commit before it", () => {
    const { dir, main } = repo();
    commit(dir, { "add.js": RED }, "push a break");
    const r = runAction(dir, { eventName: "push", event: { before: main } });
    assert.equal(r.verdict, "FAIL", r.stderr);
    assert.equal(r.receipt.base, main);
  });

  test("a push that created the branch has no 'before' and is NOT_CHECKED unless base is set", () => {
    const { dir, main } = repo();
    commit(dir, { "README.md": "x\n" }, "docs");
    const none = runAction(dir, { eventName: "push", event: { before: "0".repeat(40) } });
    assert.equal(none.verdict, "NOT_CHECKED");
    assert.match(none.receipt.reason, /set the `base` input/);
    const given = runAction(dir, { eventName: "push", event: { before: "0".repeat(40) }, env: { STWIN_BASE: main } });
    assert.equal(given.verdict, "PASS", given.stderr);
  });
});

describe("the pieces", () => {
  test("INCONCLUSIVE fails the step by default and passes it only when asked; it is never PASS", () => {
    assert.equal(exitFor("INCONCLUSIVE"), 1);
    assert.equal(exitFor("INCONCLUSIVE", { inconclusive: "pass" }), 0);
    assert.equal(exitFor("FAIL", { inconclusive: "pass" }), 1);
    assert.equal(exitFor("NOT_CHECKED", { inconclusive: "pass" }), 1);
    assert.equal(exitFor("PASS"), 0);
  });

  test("an unknown event names no base", () => {
    const { dir } = repo();
    assert.equal(chooseBase({ eventName: "workflow_dispatch", event: {}, explicitBase: "", dir }).base, null);
  });

  test("action.yml hands inputs to the script through env, never into the shell line, and pins setup-node to a sha", () => {
    const yml = readFileSync(join(ROOT, "action", "action.yml"), "utf8");
    const run = /run: (.+)/.exec(yml)?.[1] ?? "";
    assert.doesNotMatch(run, /\$\{\{/, "an input expanded into a shell line is a command injection");
    assert.match(yml, /uses: actions\/setup-node@[0-9a-f]{40} # v/);
    assert.match(run, /verify-pr\.mjs/);
  });
});
