// The demo fixture is committed as plain source and turned into a git repo on
// demand. That means a demo run mutates tracked files, and committing after a
// run silently bakes the *finished* state into the repository.
//
// When that happened, every local check still passed — the fixture's own git
// baseline was correct — and a clean clone had nothing left to migrate, so the
// chaos harness failed on someone else's machine and nowhere else.
//
// These tests fail loudly, in CI, before that can reach anyone.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(ROOT, "demo", "fixture");

// Everything here reads the *committed* bytes rather than the working tree.
// A demo run mutates the working tree by design, so checking it would race with
// any concurrent run — and what a clean clone receives is the commit anyway.
const git = (...args) => must("git", args, { cwd: ROOT }).stdout || "";

const committedSources = () =>
  git("ls-files", "demo/fixture/src").trim().split("\n").filter((f) => f.endsWith(".mjs"));

// `HEAD:./<path>` is read from this package's directory, so the same bytes are
// read whether stwin is its own repository or packages/stwin of the monorepo.
const committed = (path) => git("show", `HEAD:./${path}`);

// The deprecated call the demo migrates away from, and the repair's mark.
const DEPRECATED = "new Buffer(";
const REPAIR = "Buffer.alloc(";

describe("the committed demo fixture is in its pre-migration state", () => {
  test("there is work left to do — otherwise the demo proves nothing", () => {
    const withCall = committedSources().filter((f) => committed(f).includes(DEPRECATED));
    assert.ok(withCall.length >= 3,
      `the fixture must still contain the deprecated call in at least 3 files, found ${withCall.length}. ` +
      `A demo run was probably committed. Restore it: git -C demo/repo reset --hard baseline`);
  });

  test("the repair has not been pre-applied", () => {
    const token = committed("demo/fixture/src/auth/token.mjs");
    assert.ok(!token.includes(REPAIR),
      "token.mjs already contains the repair; the trap cannot fire and the demo is theatre");
  });

  test("the mutable scratch repo is not tracked at all", () => {
    // This is the structural guarantee. While demo/repo was tracked, a routine
    // `git add -A` after a demo run committed the finished migration — twice.
    assert.equal(git("ls-files", "demo/repo").trim(), "",
      "demo/repo must stay gitignored; it is rebuilt from demo/fixture by bootstrap.sh");
  });

  test("the fixture is tracked as plain files, not as a gitlink", () => {
    const tracked = git("ls-files", "demo/fixture");
    assert.ok(tracked.includes("demo/fixture/src/"), "fixture sources must be tracked as plain files");
    assert.ok(!tracked.split("\n").some((l) => l.trim() === "demo/fixture"),
      "a gitlink would give a clean clone an empty directory");
  });

  test("the fixture's ignore file is tracked under a name npm will pack", () => {
    // npm drops every `.gitignore` from a tarball, so the fixture's is committed
    // as `gitignore` and restored by bootstrap.sh and src/demo.js. It must keep
    // ignoring `.stwin/`, or the scratch repo commits its own ledger.
    const tracked = git("ls-files", "demo/fixture").split("\n");
    assert.ok(tracked.includes("demo/fixture/gitignore"), "demo/fixture/gitignore must be tracked");
    assert.ok(!tracked.includes("demo/fixture/.gitignore"), "a tracked demo/fixture/.gitignore would not survive npm pack");
    assert.match(committed("demo/fixture/gitignore"), /^\.stwin\/$/m);
  });

  test("the trap still fires: the mechanical migration breaks the tests", () => {
    // Prove it on a copy, so the check cannot itself dirty the fixture.
    // Export the committed tree, so a concurrent demo run cannot affect this.
    const dst = scratch("stwin-trap-");
    for (const f of git("ls-tree", "-r", "--name-only", "HEAD", "demo/fixture").trim().split("\n")) {
      const to = join(dst, f.slice("demo/fixture/".length));
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, must("git", ["show", `HEAD:./${f}`], { cwd: ROOT, encoding: "buffer" }).stdout);
    }

    // The fixture's own done-when, run the way the verifier runs it: argv, no shell.
    const contract = JSON.parse(readFileSync(join(dst, "contract.json"), "utf8"));
    const [bin, ...args] = contract.outcomes.find((o) => o.id === "tests").run.split(" ");
    assert.equal(bin, "node", "the fixture's done-when must run node — the demo needs no python");
    const runTests = () => {
      // NODE_TEST_CONTEXT is set by the runner running THIS file; inherited, it
      // turns the nested `node --test` into a reporting child whose exit code is
      // 0 whatever its tests did, and this check would stop being one.
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const r = spawnSync(process.execPath, args, { cwd: dst, env, encoding: "utf8" });
      return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}` };
    };

    const before = runTests();
    const walk = (d) => readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    for (const p of walk(join(dst, "src"))) {
      if (!p.endsWith(".mjs")) continue;
      const s = readFileSync(p, "utf8");
      // Exactly what demo/participant.js does: the documented replacement, mechanically.
      if (s.includes(DEPRECATED)) writeFileSync(p, s.replaceAll(DEPRECATED, "Buffer.from("));
    }
    const after = runTests();

    assert.equal(before.status, 0, `the fixture's tests must pass before the migration:\n${before.out.slice(-2000)}`);
    assert.notEqual(after.status, 0, "the mechanical migration must break them — that is the whole demo");
    assert.match(after.out, /TypeError/, "and it must break with a TypeError");
    assert.match(after.out, /Received type number/,
      "specifically Buffer.from() refusing the stored row's length");
  });
});
