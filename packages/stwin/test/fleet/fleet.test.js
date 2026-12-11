import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { validateStreams, prefixesOverlap, parseStreamsContent } from "../../src/fleet/parse-streams.js";
import { acquireWriteLease, releaseWriteLease, MAX_WRITERS } from "../../src/fleet/leases.js";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "fleet", "two-streams.json");
const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

function hardCleanup(repo, keys) {
  const wtRoot = join(repo, ".stwin", "fleet", "worktrees");
  if (existsSync(wtRoot)) {
    for (const name of readdirSync(wtRoot)) {
      spawnSync("git", ["worktree", "remove", "--force", join(wtRoot, name)], { cwd: repo, stdio: "ignore" });
    }
  }
  spawnSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
  rmSync(repo, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
}

function scaffoldRepo() {
  const repo = mkdtempSync(join(tmpdir(), "fleet-"));
  const keys = mkdtempSync(join(tmpdir(), "fleet-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "fleet");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "fleet\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  return { repo, keys, cleanup: () => hardCleanup(repo, keys) };
}

function stwin(args, repo, keys) {
  return spawnSync("node", [CLI, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys, STWIN_FORCE_SCRIPT: "1" },
  });
}

describe("fleet leases", () => {
  it("allows up to MAX_WRITERS concurrent non-conflicting leases", () => {
    const dir = mkdtempSync(join(tmpdir(), "fleet-lease-"));
    const a = acquireWriteLease(dir, "a", "src/a");
    const b = acquireWriteLease(dir, "b", "src/b");
    assert.ok(a.ok);
    assert.ok(b.ok);
    releaseWriteLease(dir, a.token);
    releaseWriteLease(dir, b.token);
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects a third concurrent writer", () => {
    const dir = mkdtempSync(join(tmpdir(), "fleet-lease-"));
    acquireWriteLease(dir, "a", "src/a");
    acquireWriteLease(dir, "b", "src/b");
    const c = acquireWriteLease(dir, "c", "src/c");
    assert.equal(c.ok, false);
    rmSync(dir, { recursive: true, force: true });
  });

  it("detects path prefix overlap", () => {
    assert.ok(prefixesOverlap("streams/a", "streams/a/extra"));
    assert.ok(!prefixesOverlap("streams/a", "streams/b"));
  });
});

describe("fleet stream validation", () => {
  it("rejects overlapping path_prefix at init", () => {
    assert.throws(
      () => validateStreams({
        streams: [
          { id: "x", goal: "g", path_prefix: "shared", done_when: "true" },
          { id: "y", goal: "g", path_prefix: "shared/sub", done_when: "true" },
        ],
      }),
      /overlap/,
    );
  });

  it("rejects invalid JSON streams file", () => {
    assert.throws(
      () => parseStreamsContent("{ not json"),
      /invalid JSON/,
    );
  });
});

describe("fleet two-stream happy path", () => {
  it("runs two disjoint streams and passes parent contract", { timeout: 120000 }, () => {
    const { repo, keys, cleanup } = scaffoldRepo();
    try {
      const init = stwin(["fleet", "init", "--streams-file", FIXTURE], repo, keys);
      assert.equal(init.status, 0, init.stderr + init.stdout);

      const run = stwin(["fleet", "run"], repo, keys);
      assert.equal(run.status, 0, run.stderr + run.stdout);
      assert.match(run.stdout, /2\/2 streams verified/);
      assert.match(run.stdout, /Parent contract: PASS/);

      assert.ok(existsSync(join(repo, ".stwin", "fleet", "manifest.json")));
    } finally {
      cleanup();
    }
  });
});

describe("fleet conflict quarantine", () => {
  it("refuses overlapping streams at init", () => {
    const { repo, keys, cleanup } = scaffoldRepo();
    try {
      const bad = join(repo, "bad-streams.json");
      writeFileSync(bad, JSON.stringify({
        parent: { goal: "bad", done_when: "true" },
        streams: [
          { id: "a", goal: "g", path_prefix: "same", done_when: "true" },
          { id: "b", goal: "g", path_prefix: "same", done_when: "true" },
        ],
      }));
      const init = stwin(["fleet", "init", "--streams-file", bad], repo, keys);
      assert.notEqual(init.status, 0);
      assert.match(init.stderr + init.stdout, /overlap/);
    } finally {
      cleanup();
    }
  });
});
