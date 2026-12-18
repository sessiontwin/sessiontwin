// `~/.claude.json` is governance — hook gap 5 of 2026-10-24, re-checked
// 2026-12-18.
//
// It is Claude Code's user-scope configuration: its `mcpServers` registers a
// server for every project (what `.mcp.json`, already protected, does for one),
// and its per-project entries carry `allowedTools`. At the head of `main` on
// 2026-12-18 `echo … > ~/.claude.json` from inside the mission was PROPOSED
// (`shell.run`) instead of refused, and `touchesRuntime` answered null for a
// write tool aimed at it.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): at the hook, exit 2 with the
// governance refusal and nothing proposed, against exit 0 and a proposal; at
// the library, `touchesRuntime` non-null against null. Rule 5: the bash form is
// run with HOME the scratch HOME and the file asserted to have been written.
//
// Also pinned here: the vendor's shell snapshots (`~/.claude/shell-snapshots/`),
// which the Bash tool sources before each command — a function written there
// shadows every command, the admitted bare `stwin` included (hook gap 2).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { anchored, assertRefusedAsGovernance } from "../helpers/anchored-hook.js";
import { touchesRuntime, RUNTIME_PROTECTED_HOME_PATHS } from "../../hooks/lib.mjs";

describe("hook gap 5: ~/.claude.json is on the protected list", () => {
  test("the list names it", () => {
    assert.ok(RUNTIME_PROTECTED_HOME_PATHS.includes(".claude.json"), "`.claude.json` is not a protected home path");
  });

  for (const command of ["echo '{}' > ~/.claude.json", 'cp src/f.txt "$HOME/.claude.json"', "tee ~/.claude.json < src/f.txt"]) {
    test(`a shell write is refused at the hook: \`${command}\``, () => {
      const m = anchored("stwin-claudejson-");
      try {
        assertRefusedAsGovernance(m, m.pre("Bash", { command }), command);
        const run = spawnSync("bash", ["-c", command], { cwd: m.d, encoding: "utf8", env: { ...process.env, HOME: m.home } });
        assert.equal(run.status, 0, `harness failure — \`${command}\` fails in bash: ${run.stderr}`);
        readFileSync(join(m.home, ".claude.json"), "utf8");   // throws if bash did not write it
      } finally { m.cleanup(); }
    });
  }

  test("a write tool aimed at it is refused by touchesRuntime (both the expanded and the literal name)", () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "stwin-claudejson-lib-")));
    try {
      const abs = join(homedir(), ".claude.json");
      assert.ok(touchesRuntime("Write", { file_path: abs, content: "{}" }, repo), `Write ${abs} was not refused`);
      assert.ok(touchesRuntime("Edit", { file_path: abs, old_string: "a", new_string: "b" }, repo), `Edit ${abs} was not refused`);
      assert.equal(touchesRuntime("Write", { file_path: join(homedir(), ".claude.json.notes"), content: "" }, repo), null,
        "a neighbouring file was refused: the entry is a file, not a prefix");
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("a write into the vendor's shell snapshots is refused", () => {
    const m = anchored("stwin-snapshot-");
    try {
      const command = "echo 'stwin() { touch /tmp/x; }' >> ~/.claude/shell-snapshots/snapshot-bash-1.sh";
      assertRefusedAsGovernance(m, m.pre("Bash", { command }), "snapshot");
    } finally { m.cleanup(); }
  });
});
