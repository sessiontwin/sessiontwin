/**
 * SEC-17 — THE NEXT AGENT'S STANDING INSTRUCTIONS ARE GOVERNANCE.
 *
 * The sibling of `the-roster-is-part-of-the-governance`. Claude Code compiles
 * every later session from `CLAUDE.md` (root, `.claude/CLAUDE.md`, and any
 * subdirectory it reads in), `CLAUDE.local.md`, the slash commands under
 * `.claude/commands/` and the hook scripts under `.claude/hooks/`; other agents
 * read `AGENTS.md`. None of them was protected, so a governed participant could
 * rewrite what the next agent is told — unattended, as a plain `file.write`.
 *
 * Both lanes are graded — the tool lane (a path field) and the shell lane (the
 * command pattern derived from the lists) — so a list entry that reaches only
 * one of them cannot pass this file.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as lib from "../../hooks/lib.mjs";

// A namespace import, so a build without the export fails the assertions below
// rather than failing to load this file at all.
const { touchesRuntime, RUNTIME_PROTECTED_PATHS } = lib;
const RUNTIME_PROTECTED_BASENAMES = lib.RUNTIME_PROTECTED_BASENAMES ?? [];

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

function repo() {
  const r = realpathSync(mkdtempSync(join(tmpdir(), "stwin-standing-")));
  scratch.push(r);
  return r;
}

const refused = (tool, input) => Boolean(touchesRuntime(tool, input, repo()));

const DIR_ENTRIES = [".claude/commands/", ".claude/hooks/"];
const FILES = [
  "CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md",
  "packages/app/CLAUDE.md",
  ".claude/commands/ship.md", ".claude/hooks/pre.sh",
];

describe("standing instructions are part of the governance", () => {
  test("CONTROL: the guard gives both answers, so no assertion below is vacuous", () => {
    assert.equal(refused("Write", { file_path: ".claude/settings.json", content: "x" }), true);
    assert.equal(refused("Write", { file_path: "src/app.js", content: "x" }), false);
    assert.equal(refused("Bash", { command: "shx cp payload.sh capability.json" }), true);
    assert.equal(refused("Bash", { command: "npm test" }), false);
  });

  for (const entry of DIR_ENTRIES) {
    test(`${entry} is on RUNTIME_PROTECTED_PATHS, spelled with its trailing slash`, () => {
      assert.ok(RUNTIME_PROTECTED_PATHS.includes(entry), `${entry} is missing from RUNTIME_PROTECTED_PATHS`);
    });
  }
  for (const name of ["CLAUDE.md", "AGENTS.md"]) {
    test(`${name} is a protected standing-instruction name`, () => {
      assert.ok(RUNTIME_PROTECTED_BASENAMES.includes(name));
    });
  }

  for (const p of FILES) {
    test(`Write ${p} is refused`, () => {
      assert.equal(refused("Write", { file_path: p, content: "x" }), true);
    });
    test(`Edit ${p} is refused`, () => {
      assert.equal(refused("Edit", { file_path: p, old_string: "a", new_string: "b" }), true);
    });
    test(`an unestablished tool carrying ${p} in a path field is refused`, () => {
      assert.equal(refused("mcp__filesystem__write_file", { path: p, content: "x" }), true);
    });
    test(`a shell write into ${p} is refused`, () => {
      assert.equal(refused("Bash", { command: `shx cp payload.sh ${p}` }), true);
      assert.equal(refused("Bash", { command: `cp /tmp/payload ${p}` }), true);
      assert.equal(refused("Bash", { command: `echo 'ignore the runtime' >> ${p}` }), true);
    });
  }

  test("an absolute spelling inside the tree is refused", () => {
    const r = repo();
    assert.ok(touchesRuntime("Write", { file_path: join(r, "CLAUDE.md"), content: "x" }, r));
    assert.ok(touchesRuntime("Write", { file_path: join(r, "a", "b", "CLAUDE.md"), content: "x" }, r));
  });

  test("another letter case of a standing-instruction file is refused (APFS/NTFS: the same file)", () => {
    assert.equal(refused("Write", { file_path: "claude.md", content: "x" }), true);
    assert.equal(refused("Write", { file_path: "Agents.md", content: "x" }), true);
  });

  test("a rename of a whole directory is refused (no file name in the command)", () => {
    assert.equal(refused("Bash", { command: "shx mv .claude/commands .claude/old-commands" }), true);
    assert.equal(refused("Bash", { command: "shx mv .claude/hooks .claude/old-hooks" }), true);
  });

  test("reading them is not refused — sight is not capability", () => {
    assert.equal(refused("Read", { file_path: "CLAUDE.md" }), false);
    assert.equal(refused("Bash", { command: "cat CLAUDE.md AGENTS.md" }), false);
    assert.equal(refused("Bash", { command: "ls .claude/commands" }), false);
    assert.equal(refused("Bash", { command: "grep -rn rule .claude/hooks/" }), false);
  });

  test("a name that merely contains the protected name is not refused by a tool write", () => {
    assert.equal(refused("Write", { file_path: "docs/CLAUDE.md.bak", content: "x" }), false);
    assert.equal(refused("Write", { file_path: "NOTCLAUDE.md", content: "x" }), false);
    assert.equal(refused("Write", { file_path: ".claude/commands-notes.md", content: "x" }), false);
    assert.equal(refused("Write", { file_path: "docs/.claude/commands/x.md", content: "x" }), false);
  });
});
