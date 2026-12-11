// `stwin init` keeps the runtime's own state out of the user's commits.
//
// After one mission, `git add -A` in a user's repository staged three
// runtime-owned paths:
//
//     .stwin/events.jsonl        the ledger
//     .stwin/head.json           the head cache
//     .stwin-precedents.jsonl    what the Twin has learned
//
// `git check-ignore` exited 1 for all three; `grep -ri gitignore src/ bin/`
// returned nothing. This project's own `.gitignore` ignores exactly these, and
// the comment beside the precedent store says why: *"Committing it would ship
// one operator every other operator noticed."*
//
// It is not tidiness. `src/precedent.js` records that the forged-precedent
// attack worked partly because the store *"was not even ignored"* — three
// appended lines flip the Twin from `abstain` to `approve`. Committing it puts
// that file in every clone, and in every pull request.
//
// `.stwin/head.json` is a third path the original finding text missed, which is
// why the guard below enumerates what `git status` actually reports instead of
// asserting two known names.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

function repo(prefix, seed = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const keys = mkdtempSync(join(tmpdir(), prefix + "keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "a.txt"), "x\n");
  for (const [n, b] of Object.entries(seed)) writeFileSync(join(dir, n), b);
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const env = scrubbedStwinEnv();
  env.STWIN_REPO = dir;
  env.STWIN_KEY_HOME = keys;
  return {
    dir, git: g, env,
    must: (args) => must("node", [CLI, ...args], { cwd: dir, encoding: "utf8", env }, { what: `stwin ${args.join(" ")}` }),
    cli: (...a) => ran("node", [CLI, ...a], { cwd: dir, encoding: "utf8", env }, `stwin ${a.join(" ")}`),
    cleanup: () => { rmSync(dir, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
}

/** Everything `git add -A` would stage that the runtime, not the user, wrote. */
function stagedRuntimePaths(m) {
  m.git("add", "-A");
  return (m.git("status", "--short").stdout || "")
    .split("\n").map((l) => l.slice(3).trim()).filter(Boolean)
    .filter((p) => p.startsWith(".stwin"));
}

describe("the runtime does not land in the user's commits", () => {
  test("after init and a mission, no runtime-owned path is staged", () => {
    const m = repo("stwin-ignore-");
    try {
      m.must(["init", "--done-when", "test -f done.txt"]);
      m.must(["start", "make done.txt"]);

      const staged = stagedRuntimePaths(m);
      assert.deepEqual(staged, [],
        `\`git add -A\` staged runtime state: ${staged.join(", ")}`);
    } finally { m.cleanup(); }
  });

  test("an existing .gitignore is appended to, never rewritten", () => {
    const m = repo("stwin-ignore-existing-", { ".gitignore": "node_modules/\n*.log\n" });
    try {
      m.must(["init", "--done-when", "test -f done.txt"]);
      const body = readFileSync(join(m.dir, ".gitignore"), "utf8");

      assert.match(body, /node_modules\//, "the user's existing rules must survive");
      assert.match(body, /\*\.log/, "the user's existing rules must survive");
      assert.match(body, /\.stwin\//, "the ledger must be ignored");
      assert.match(body, /\.stwin-precedents\.jsonl/, "the precedent store must be ignored");
    } finally { m.cleanup(); }
  });

  test("running init twice does not duplicate the rules", () => {
    const m = repo("stwin-ignore-twice-");
    try {
      m.must(["init", "--done-when", "test -f done.txt"]);
      const first = readFileSync(join(m.dir, ".gitignore"), "utf8");
      m.cli("init", "--done-when", "test -f done.txt");   // refuses to overwrite; must not append again
      const second = readFileSync(join(m.dir, ".gitignore"), "utf8");

      assert.equal(second, first, "a second init rewrote or appended to .gitignore");
      const hits = (second.match(/^\.stwin\/$/gm) || []).length;
      assert.equal(hits, 1, `.stwin/ appears ${hits} times`);
    } finally { m.cleanup(); }
  });

  test("a repo that already ignores these is left completely alone", () => {
    const m = repo("stwin-ignore-alreadyok-", { ".gitignore": ".stwin/\n.stwin-precedents.jsonl\n" });
    try {
      const before = readFileSync(join(m.dir, ".gitignore"), "utf8");
      m.must(["init", "--done-when", "test -f done.txt"]);
      assert.equal(readFileSync(join(m.dir, ".gitignore"), "utf8"), before,
        "a .gitignore that already covers the runtime must not be touched");
    } finally { m.cleanup(); }
  });
});
