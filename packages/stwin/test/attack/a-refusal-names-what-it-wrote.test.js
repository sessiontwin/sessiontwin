// A refusal that writes a file says which file.
//
// Found by walking the front door on a repository the runtime had never seen:
//
//     $ stwin init
//     ✗ no outcome — refusing to write a contract that cannot be graded
//     $ echo $?
//     1
//     $ ls
//     a.txt   stwin.policy.json          <-- never mentioned by the command
//
// The write itself is deliberate and already guarded by
// `init-writes-a-contract-start-accepts.test.js`: the policy does not depend on
// the goal, so refusing the *contract* should not cost the user the half that
// was inferable. That reasoning is sound and this file does not touch it.
//
// What was missing is the sentence. An operator sees a red refusal and a
// directory that changed, with nothing connecting the two, and `git add -A`
// stages a file produced by a command that exited 1. R7 says refuse loudly; a
// refusal that quietly writes is loud about the wrong half.
//
// The distinguishing observable is the text of the refusal, not the exit code
// and not the directory listing — both are identical before and after the fix.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** A git repository containing exactly the files given, and nothing else. */
function repoWith(files, prefix) {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  const keys = mkdtempSync(join(tmpdir(), prefix + "keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  for (const [name, body] of Object.entries(files)) writeFileSync(join(repo, name), body);
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const env = scrubbedStwinEnv();
  env.STWIN_REPO = repo;
  env.STWIN_KEY_HOME = keys;
  return {
    repo,
    before: readdirSync(repo).sort(),
    now: () => readdirSync(repo).sort(),
    cli: (...args) => ran("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args.join(" ")}`),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
}

/** Every file the run created, so a new write cannot appear unannounced. */
const added = (m) => m.now().filter((f) => !m.before.includes(f));

describe("a refusal names what it wrote", () => {
  test("the no-outcome refusal names every file it created", () => {
    // Nothing here declares a test command, so `contractFor` yields no outcomes.
    const m = repoWith({ "a.txt": "x\n" }, "stwin-refusal-nothing-");
    try {
      const r = m.cli("init");
      const out = r.stdout + r.stderr;

      // R5: prove the run reached the path under test. An `init` that crashed on
      // startup also writes nothing and announces nothing, and would let this
      // pass with the guard absent.
      assert.equal(r.status, 1, `expected a refusal, got status ${r.status}\n${out}`);
      assert.match(out, /refusing to write a contract that cannot be graded/,
        "this test is only meaningful on the no-outcome refusal path");

      for (const f of added(m)) {
        assert.ok(out.includes(f),
          `\`stwin init\` exited 1 and created ${f} without naming it in its output`);
      }
      // And the contract — the half it is refusing — is still never written.
      assert.ok(!existsSync(join(m.repo, "contract.json")),
        "a refused contract must not be on disk");
    } finally { m.cleanup(); }
  });

  test("the already-satisfied refusal names every file it created", () => {
    // A `--done-when` that already passes. Since 2026-09-17 the INFERRED half
    // being true no longer refuses (it is synthesised into work-plus-regression
    // instead — see a-satisfied-contract-is-not-a-refusal-to-work.test.js), so
    // the founder's own already-true predicate is now the only way onto this
    // refusal path, and it is still a refusal: a misspecified predicate is
    // still misspecified.
    const m = repoWith({ "Makefile": "test:\n\ttrue\n", "a.txt": "x\n" }, "stwin-refusal-satisfied-");
    try {
      const r = m.cli("init", "--done-when", "true");
      const out = r.stdout + r.stderr;

      assert.equal(r.status, 1, `expected a refusal, got status ${r.status}\n${out}`);
      assert.match(out, /already satisfied|already passes/,
        "this test is only meaningful on the already-satisfied refusal path");

      for (const f of added(m)) {
        assert.ok(out.includes(f),
          `\`stwin init\` exited 1 and created ${f} without naming it in its output`);
      }
      assert.ok(!existsSync(join(m.repo, "contract.json")),
        "a refused contract must not be on disk");
    } finally { m.cleanup(); }
  });

  test("a successful init still writes and names both files", () => {
    // The fix must not have turned an announcement into a suppression.
    const m = repoWith({ "a.txt": "x\n" }, "stwin-refusal-control-");
    try {
      const r = m.cli("init", "--done-when", "test -f done.txt");
      const out = r.stdout + r.stderr;
      assert.equal(r.status, 0, `expected success, got ${r.status}\n${out}`);

      // `.gitignore` joined this list when `init` started keeping the ledger and
      // the precedent store out of `git add -A`. The assertion that matters is
      // the loop below — every file created is named — not this inventory.
      assert.deepEqual(added(m).sort(), [".gitignore", "contract.json", "stwin.policy.json"],
        "a successful init must write the contract, the policy, and the ignore rules");
      for (const f of added(m)) {
        assert.ok(out.includes(f), `a successful init created ${f} without naming it`);
      }
    } finally { m.cleanup(); }
  });
});
