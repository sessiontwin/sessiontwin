/**
 * SEC-19 round 3 — `governed()` refuses a repository whose settings still carry
 * only the old fail-OPEN PreToolUse line.
 *
 * The plain `"node" "$CLAUDE_PROJECT_DIR/.stwin/hooks/pre-tool.mjs"` exits 1 when
 * the script is missing, and Claude Code proceeds on any exit but 2. `stwin
 * hooks install` now writes a fail-closed wrapper and migrates the old line; a
 * launch over a repository that was never reinstalled is refused, with the
 * reinstall as the fix. Observable: `governed(...).ok` — true on base, false
 * after — with the real installer's output as the control.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";
import { governed } from "../../src/participant.js";
import { claudeSettings } from "../../src/hooks.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKED = { id: "claude-code", command: "node", governance: "hooks" };
const LEGACY_PRE = `"node" "$CLAUDE_PROJECT_DIR/.stwin/hooks/pre-tool.mjs"`;
const POST = `"node" "$CLAUDE_PROJECT_DIR/.stwin/hooks/post-tool.mjs"`;

function repoWith(settings) {
  const repo = scratch("stwin-failopen-");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  mkdirSync(join(repo, ".stwin", "hooks"), { recursive: true });
  for (const f of ["lib.mjs", "pre-tool.mjs", "post-tool.mjs"]) {
    copyFileSync(join(HERE, "..", "..", "hooks", f), join(repo, ".stwin", "hooks", f));
  }
  writeFileSync(join(repo, ".claude", "settings.json"), JSON.stringify(settings(repo)));
  return repo;
}

describe("a fail-open settings line is refused at launch", () => {
  test("CONTROL: what the installer writes today is governed", () => {
    const r = governed(HOOKED, repoWith(claudeSettings));
    assert.equal(r.ok, true, r.reason);
  });
  test("the pre-SEC-19 line alone is refused, and the reason names the reinstall", () => {
    const r = governed(HOOKED, repoWith(() => ({ hooks: {
      PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: LEGACY_PRE }] }],
      PostToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: POST }] }],
    } })));
    assert.equal(r.ok, false);
    assert.match(r.reason, /fail-OPEN/);
    assert.match(r.reason, /stwin hooks install/);
  });
});
