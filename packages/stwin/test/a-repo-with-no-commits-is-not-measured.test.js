/**
 * A REPOSITORY WITH NO COMMITS HAS NOT BEEN MEASURED.
 *
 * `contractSatisfiedAlready` evaluates the contract against a clean checkout of
 * HEAD. In a repository with no commits there is no HEAD to check out, the
 * registry refuses, and the function fails OPEN: it records `out.unchecked`,
 * which nothing reads, and answers `satisfied: false`. So on a fresh `git init`,
 * `stwin init` printed "this contract is false right now." about a contract
 * nothing had evaluated — a sentence §38 forbids, because the honest word for
 * it is UNKNOWN, not false.
 *
 * `init` still writes the contract (test/fleet pins that it works before a
 * first commit) but says UNKNOWN instead of false. The CONTROL is the same
 * repository after one commit, where init says "false right now" — so the
 * UNKNOWN cannot be satisfied by never measuring anything.
 *
 * This test is the init half ONLY. A `stwin start` refusal for the same
 * repository was tried (4cfc1b5) and dropped: morning's fixtures `git init`
 * without committing and call `stwin start`, and two of its suites went red
 * when vendored. Whether start should refuse is a founder decision.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

function freshRepo(prefix) {
  const dir = scratch(prefix);
  const home = scratch(prefix + "home-");
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
  };
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  // A suite that passes, so the inferred contract is about something real.
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fresh", scripts: { test: "node -e 0" } }));
  const env = scrubbedStwinEnv({
    HOME: home, STWIN_REPO: dir, MORNING_HOME: join(home, ".morning"),
  });
  const cli = (...args) => spawnSync("node", [CLI, ...args], { cwd: dir, encoding: "utf8", env });
  return { dir, g, cli };
}

describe("a repository with no commits is not measured", () => {
  test("stwin init does not call an unevaluated contract false", () => {
    const m = freshRepo("stwin-nocommit-init-");
    const r = m.cli("init");
    const out = plain(r.stdout) + plain(r.stderr);
    assert.doesNotMatch(out, /this contract is false right now/,
      `init called a contract it never evaluated false:\n${out}`);
    // init still writes the contract — writing one before the first commit is
    // ordinary, and test/fleet pins that it works — but names the state truly.
    assert.match(out, /this repository has no commits yet/, `init did not say why nothing was measured:\n${out}`);
    assert.match(out, /UNKNOWN/, `init did not name the contract's state as UNKNOWN:\n${out}`);
  });

  test("CONTROL: after one commit, init measures the contract and calls it false", () => {
    const m = freshRepo("stwin-nocommit-control-");
    m.g("add", "-A"); m.g("commit", "-q", "-m", "init");
    const init = m.cli("init", "--done-when", "test -f README.md");
    assert.equal(init.status, 0, `init refused a committed repository:\n${plain(init.stderr)}`);
    assert.match(plain(init.stdout), /this contract is false right now/);
    assert.doesNotMatch(plain(init.stdout), /UNKNOWN/, "a measured contract was still called UNKNOWN");
  });
});
