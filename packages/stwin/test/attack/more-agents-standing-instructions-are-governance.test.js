/**
 * SEC-17 round 4 — the next wave of agent configuration, and `.claude/` dirs
 * at any level.
 *
 * `.cursor/mcp.json` and `.gemini/settings.json` choose MCP servers (whose tool
 * NAMES the classifier trusts), `.codex/config.toml` configures Codex,
 * `.github/instructions/`, `.windsurfrules` and `.clinerules` are standing
 * instructions; and a nested `pkg/.claude/rules/` is read like a nested
 * CLAUDE.md. All were plain `file.write`s on the integration branch.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { touchesRuntime } from "../../hooks/lib.mjs";

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });
const repo = () => { const r = realpathSync(mkdtempSync(join(tmpdir(), "stwin-more-"))); scratch.push(r); return r; };
const refused = (tool, input) => Boolean(touchesRuntime(tool, input, repo()));

describe("more agents' standing instructions are governance", () => {
  test("CONTROL: lookalikes are not refused", () => {
    for (const p of ["docs/rules/a.md", "src/rules/engine.ts", "src/output-styles.css", "cursor/rules.txt",
      ".github/workflows/ci.yml", "docs/.claude-notes/rules/a.md", "gemini/settings.json"]) {
      assert.equal(refused("Write", { file_path: p, content: "x" }), false, p);
    }
  });
  for (const p of [".cursor/mcp.json", ".gemini/settings.json", ".github/instructions/a.instructions.md",
    ".windsurfrules", ".clinerules", ".clinerules/a.md", ".codex/config.toml", "sub/.windsurfrules",
    "pkg/.claude/rules/a.md", "a/b/.claude/rules/c.md", "pkg/.CLAUDE/Rules/a.md"]) {
    test(`a tool write and a shell write to ${p} are refused`, () => {
      assert.equal(refused("Write", { file_path: p, content: "x" }), true);
      assert.equal(refused("Bash", { command: `echo x > ${p}` }), true);
    });
  }
});
