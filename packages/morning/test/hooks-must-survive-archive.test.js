/**
 * Settings.json is not governance. After a terminal ledger is archived,
 * `.stwin/hooks/` goes with it and `.claude/settings.json` still names those
 * files. The next claim then abandons: "hook would fail open".
 *
 * Distinguishing pair: settings present + hook scripts missing → install.
 * Settings present + hook scripts present → skip.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { governed, DEFAULT_ADAPTERS } from "stwin/participant";
import { ensureHooks } from "../lib/run.js";

const dirs = [];
function gitRepo(name) {
  const repo = mkdtempSync(join(tmpdir(), `hooks-archive-${name}-`));
  dirs.push(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "t@test.invalid"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "T"], { cwd: repo, stdio: "ignore" });
  return repo;
}

test("settings.json without hook scripts is not already-governed", () => {
  const repo = gitRepo("orphan-settings");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  writeFileSync(
    join(repo, ".claude", "settings.json"),
    JSON.stringify({
      hooks: {
        PreToolUse: [{
          matcher: ".*",
          hooks: [{
            type: "command",
            command: "\"node\" \"$CLAUDE_PROJECT_DIR/.stwin/hooks/pre-tool.mjs\"",
            timeout: 30,
          }],
        }],
      },
    }) + "\n",
  );
  assert.equal(existsSync(join(repo, ".stwin", "hooks", "pre-tool.mjs")), false);

  const claude = DEFAULT_ADAPTERS.find((a) => a.id === "claude-code");
  assert.equal(governed(claude, repo).ok, false, "orphan settings must fail governed()");

  const out = ensureHooks(repo, "claude-code");
  assert.equal(out.ok, true, `install failed: ${out.error}`);
  assert.equal(out.skipped, undefined, "must not skip when hook scripts are missing");
  assert.equal(existsSync(join(repo, ".stwin", "hooks", "pre-tool.mjs")), true);
  assert.equal(existsSync(join(repo, ".stwin", "hooks", "lib.mjs")), true);
  assert.deepEqual(governed(claude, repo), { ok: true });

  const again = ensureHooks(repo, "claude-code");
  assert.equal(again.ok, true);
  assert.equal(again.skipped, true);

  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
