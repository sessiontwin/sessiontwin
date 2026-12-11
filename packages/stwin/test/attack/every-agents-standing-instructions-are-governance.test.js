/**
 * SEC-17 round 3 — the rest of what agent CLIs auto-load from the project tree.
 *
 * `.claude/rules/` (path-scoped memory) and `.claude/output-styles/` (system
 * prompt replacements) are compiled into the next Claude Code session; Gemini
 * CLI loads `GEMINI.md` at every level; Cursor loads `.cursorrules` and
 * `.cursor/rules/`, and `.cursor/hooks.json` is the hook map `stwin hooks
 * install` writes to govern Cursor; Copilot reads
 * `.github/copilot-instructions.md`. Each was a plain `file.write` on base.
 *
 * NOT covered, stated: files a CLAUDE.md pulls in with an `@path` import.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { touchesRuntime } from "../../hooks/lib.mjs";

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });
const repo = () => { const r = realpathSync(mkdtempSync(join(tmpdir(), "stwin-agents-"))); scratch.push(r); return r; };
const refused = (tool, input) => Boolean(touchesRuntime(tool, input, repo()));

const FILES = [
  ".claude/rules/testing.md", ".claude/output-styles/terse.md", "GEMINI.md", "packages/x/GEMINI.md",
  ".cursorrules", ".cursor/rules/x.mdc", ".cursor/hooks.json", ".cursor/cli.json",
  ".github/copilot-instructions.md",
];

describe("every agent's standing instructions are governance", () => {
  test("CONTROL: ordinary docs and config are not refused", () => {
    for (const p of ["docs/guide.md", ".github/workflows/ci.yml", ".cursor-notes.md", "rules/x.md"]) {
      assert.equal(refused("Write", { file_path: p, content: "x" }), false, p);
    }
  });
  for (const p of FILES) {
    test(`a tool write and a shell write to ${p} are refused`, () => {
      assert.equal(refused("Write", { file_path: p, content: "x" }), true);
      assert.equal(refused("Bash", { command: `echo x > ${p}` }), true);
    });
  }
  test("in another case too", () => {
    assert.equal(refused("Write", { file_path: "gemini.md", content: "x" }), true);
    assert.equal(refused("Write", { file_path: ".Claude/Rules/x.md", content: "x" }), true);
  });
  test("reading them is not refused", () => {
    assert.equal(refused("Bash", { command: "cat GEMINI.md .cursorrules" }), false);
  });
});
