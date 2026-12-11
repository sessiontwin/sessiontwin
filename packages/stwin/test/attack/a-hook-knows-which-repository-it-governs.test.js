// The stale / misplaced hooks install.
//
// The install that locked an agent out of this repository for a whole run was a
// leftover from the day before, at the wrong directory level: it sat in a folder
// that is **not a git repository at all**, routed every tool call, and pointed
// at a `lib.mjs` that had since gone stale. `stwin hooks install` had accepted
// that target without a word — exit 0, `✓ .claude/settings.json`.
//
// A governed repository that is not a repository cannot work: `baseRev`,
// `verify` on a clean checkout, and every effect probe are git operations. An
// install there is not a configuration choice, it is a mistake the runtime can
// see at install time and did not look for.
//
// Two guards, and they are different in kind:
//   · at INSTALL time — refuse a target that cannot be governed, and say why
//   · at RUN time — a hook asked to govern a repository it was not installed
//     into fails OPEN and LOUD. Not closed: blocking everything on an
//     uncertainty is precisely what produced the lock-out, and a hook that
//     cannot tell whose repository this is has no verdict to enforce.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scrubbedStwinEnv } from "../helpers/env.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

function dir(prefix, { git = true } = {}) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  if (git) {
    const g = (...a) => spawnSync("git", a, { cwd: d, stdio: "ignore" });
    g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
    writeFileSync(join(d, "f.txt"), "x"); g("add", "-A"); g("commit", "-q", "-m", "i");
  }
  const env = scrubbedStwinEnv();
  env.STWIN_REPO = d;
  return {
    d, env,
    cli: (...a) => spawnSync("node", [CLI, ...a], { cwd: d, encoding: "utf8", env }),
    cleanup: () => rmSync(d, { recursive: true, force: true }),
  };
}

describe("an install that cannot be governed is refused", () => {
  // THREE-CASE OBSERVABLE — the value is the exit code of `hooks install`:
  //   healthy   a git repository        -> 0, and the scripts are there
  //   wrong     not a repository        -> nonzero, nothing written, and it says why
  //   crashed   the CLI never ran       -> asserted as a harness failure, separately

  test("healthy: a real repository installs", () => {
    const m = dir("stwin-inst-ok-");
    try {
      const r = m.cli("hooks", "install", "--claude");
      assert.equal(r.status, 0, `harness failure — install: ${plain(r.stderr)}`);
      assert.ok(existsSync(join(m.d, ".stwin", "hooks", "pre-tool.mjs")));
      assert.ok(existsSync(join(m.d, ".claude", "settings.json")));
    } finally { m.cleanup(); }
  });

  test("wrong: a directory that is not a git repository is refused, and nothing is written", () => {
    const m = dir("stwin-inst-nogit-", { git: false });
    try {
      const r = m.cli("hooks", "install", "--claude");
      assert.notEqual(r.status, 0,
        "an install into a non-repository routes every tool call at a runtime that cannot work");
      assert.match(plain(r.stderr), /git/i, "the refusal must say what is wrong");
      assert.match(plain(r.stderr), /stwin \w|git init/, "…and what to do about it (B1b)");
      assert.equal(existsSync(join(m.d, ".claude", "settings.json")), false,
        "a refused install must not leave routing behind — that is the lock-out, installed");
      assert.equal(existsSync(join(m.d, ".stwin", "hooks")), false,
        "…nor the scripts it routes to");
    } finally { m.cleanup(); }
  });
});

describe("a hook knows which repository it governs", () => {
  const PRE_TOOL = (root) => join(root, ".stwin", "hooks", "pre-tool.mjs");
  const run = (script, repo, env) => spawnSync("node", [script], {
    cwd: repo, encoding: "utf8", env: { ...env, STWIN_BIN: CLI, STWIN_REPO: repo },
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: repo,
      tool_name: "Bash", tool_input: { command: "ls" } }),
  });

  test("the install records the repository it was installed into", () => {
    const m = dir("stwin-inst-cfg-");
    try {
      assert.equal(m.cli("hooks", "install", "--claude").status, 0, "harness failure — install");
      const cfg = JSON.parse(readFileSync(join(m.d, ".stwin", "hooks", "config.json"), "utf8"));
      assert.ok(cfg.repo, "the install must record its own repository, or nothing can check it later");
      assert.equal(cfg.repo, m.d);
    } finally { m.cleanup(); }
  });

  test("a hook asked to govern a DIFFERENT repository fails open, and says so", () => {
    // Constructed deliberately: the scripts are installed for one repository and
    // invoked against another. That is the shape of an install at the wrong
    // directory level, and of a `.stwin` copied between trees.
    const home = dir("stwin-inst-home-");
    const other = dir("stwin-inst-other-");
    try {
      assert.equal(home.cli("hooks", "install", "--claude").status, 0, "harness failure — install");
      const r = run(PRE_TOOL(home.d), other.d, other.env);
      assert.equal(r.status, 0,
        "an uncertain hook must not block every tool call — that is the lock-out this came from");
      assert.match(plain(r.stderr), /govern/i, "it must say it is not governing this repository");
      assert.match(plain(r.stderr), /stwin hooks install/,
        "…and name the command that fixes it (B1b)");
    } finally { home.cleanup(); other.cleanup(); }
  });

  test("and the same hook in its OWN repository is silent", () => {
    // The control. If this ever starts warning, the check above is passing for
    // the wrong reason.
    const m = dir("stwin-inst-self-");
    try {
      assert.equal(m.cli("hooks", "install", "--claude").status, 0, "harness failure — install");
      const r = run(PRE_TOOL(m.d), m.d, m.env);
      assert.equal(r.status, 0);
      assert.doesNotMatch(plain(r.stderr), /not governing/i,
        "a hook in the repository it was installed into has nothing to warn about");
    } finally { m.cleanup(); }
  });
});
