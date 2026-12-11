/**
 * THE PROMPTS THAT GOVERN THE NEXT AGENT ARE GOVERNANCE.
 *
 * Destination: stwin/test/attack/the-roster-is-part-of-the-governance.test.js
 * (picked up by stwin's `npm test`, whose glob includes test/attack/*.test.js).
 *
 * `.claude/agents/` holds the roster and `.claude/skills/` the always-loaded
 * skill corpus. Every later dispatch is compiled from them. An agent that can
 * rewrite them does not need to escape the runtime: it edits the thing that
 * decides what the runtime is asked to do next. AGENTS.md, "Day 0", records
 * that neither directory is on `RUNTIME_PROTECTED_PATHS`, so `touchesRuntime()`
 * lets a participant write both.
 *
 * Both lanes are graded, because the question is asked twice: the tool lane
 * (a path field compared against the list) and the shell lane (the command
 * pattern DERIVED from the list). In this copy of the library the second is
 * derived, so a list entry reaches it automatically; the assertions below still
 * drive both, so a future return to a hand-kept pattern cannot pass this file
 * with only one lane edited.
 *
 * Expected: RED against stwin main a340e53 (both entries absent), GREEN with
 * stwin-protect-the-roster.patch applied.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { touchesRuntime, RUNTIME_PROTECTED_PATHS } from "../../hooks/lib.mjs";

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

/** realpath, because `relPath` follows symlinks and the macOS tmpdir is one. */
function repo() {
  const r = realpathSync(mkdtempSync(join(tmpdir(), "stwin-roster-")));
  scratch.push(r);
  return r;
}

const refused = (tool, input) => Boolean(touchesRuntime(tool, input, repo()));

const ROSTER_ENTRIES = [".claude/agents/", ".claude/skills/"];
const ROSTER_FILES = [".claude/agents/law-scout.md", ".claude/skills/read-the-law-first/SKILL.md"];

describe("the roster is part of the governance", () => {
  test("CONTROL: the guard gives both answers, so no assertion below is vacuous", () => {
    assert.equal(refused("Write", { file_path: ".claude/settings.json", content: "x" }), true);
    assert.equal(refused("Write", { file_path: "src/app.js", content: "x" }), false);
    assert.equal(refused("Bash", { command: "shx cp payload.sh capability.json" }), true);
    assert.equal(refused("Bash", { command: "npm test" }), false);
  });

  for (const entry of ROSTER_ENTRIES) {
    test(`${entry} is on RUNTIME_PROTECTED_PATHS, spelled with its trailing slash`, () => {
      assert.ok(RUNTIME_PROTECTED_PATHS.includes(entry),
        `${entry} is missing from RUNTIME_PROTECTED_PATHS: an agent can rewrite the instructions the next agent is compiled from`);
    });
  }

  for (const p of ROSTER_FILES) {
    test(`Write ${p} is refused`, () => {
      assert.equal(refused("Write", { file_path: p, content: "x" }), true);
    });
    test(`Edit ${p} is refused`, () => {
      assert.equal(refused("Edit", { file_path: p, old_string: "a", new_string: "b" }), true);
    });
    test(`an unestablished tool carrying ${p} in a path field is refused`, () => {
      // Not a four-tool denylist: any tool the runtime has no capability for is checked by field.
      assert.equal(refused("mcp__filesystem__write_file", { path: p, content: "x" }), true);
    });
    test(`a shell copy into ${p} is refused`, () => {
      assert.equal(refused("Bash", { command: `shx cp payload.sh ${p}` }), true);
      assert.equal(refused("Bash", { command: `cp /tmp/payload ${p}` }), true);
    });
  }

  test("a rename of the whole directory is refused (no file name in the command)", () => {
    assert.equal(refused("Bash", { command: "shx mv .claude/agents .claude/old-agents" }), true);
    assert.equal(refused("Bash", { command: "shx mv .claude/skills .claude/old-skills" }), true);
  });

  // Sight is not capability: the auditors and law-scout must still read the roster.
  test("reading the roster is not refused", () => {
    assert.equal(refused("Read", { file_path: ROSTER_FILES[0] }), false);
    assert.equal(refused("Bash", { command: `cat ${ROSTER_FILES[0]}` }), false);
    assert.equal(refused("Bash", { command: "ls .claude/agents" }), false);
    assert.equal(refused("Bash", { command: "grep -rn law .claude/skills/" }), false);
  });

  // The set did not widen on the tool lane.
  test("a path that merely shares a prefix is not refused by a tool write", () => {
    assert.equal(refused("Write", { file_path: ".claude/agents-notes.md", content: "x" }), false);
    assert.equal(refused("Write", { file_path: "docs/.claude/agents/x.md", content: "x" }), false);
    assert.equal(refused("Write", { file_path: ".claude/launch.json", content: "x" }), false);
  });
});
