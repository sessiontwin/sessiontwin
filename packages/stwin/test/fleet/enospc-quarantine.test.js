import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync, rmSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { removeAllStreamWorktrees } from "../../src/fleet/worktree.js";

describe("fleet worktree cleanup helper", () => {
  it("removeAllStreamWorktrees is idempotent and clears worktree dirs", () => {
    const repo = mkdtempSync(join(tmpdir(), "fleet-clean-"));
    try {
      const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
      g("init", "-q");
      g("config", "user.email", "f@t.dev");
      g("config", "user.name", "fleet");
      g("config", "commit.gpgsign", "false");
      writeFileSync(join(repo, "readme.txt"), "fleet\n");
      g("add", "-A");
      g("commit", "-q", "-m", "init");

      const fleetDir = join(repo, ".stwin", "fleet");
      const wt = join(fleetDir, "worktrees", "alpha");
      mkdirSync(wt, { recursive: true });
      writeFileSync(join(wt, "marker.txt"), "x\n");
      // Not a real git worktree — helper must still wipe the directory.
      removeAllStreamWorktrees(repo, fleetDir);
      assert.ok(!existsSync(wt) || readdirSync(join(fleetDir, "worktrees")).length === 0);

      // Idempotent on empty/missing.
      removeAllStreamWorktrees(repo, fleetDir);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
