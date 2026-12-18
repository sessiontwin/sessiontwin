// Deleting a directory that holds the runtime's governance outside the
// repository is refused, not queued for a human — hook gap 3 of 2026-10-24,
// re-checked 2026-12-18.
//
// HOME holds `~/.claude/settings.json`, `~/.claude.json`, the plugin's own
// cached copy of these hooks and the key home. A command that deletes HOME, or
// any directory above or between, removes all of it — and names none of it, so
// the tamper check let it through to the classifier, which proposed
// `shell.run`: a human's decision, at 3am, one click from losing the governance.
// At the head of `main` on 2026-12-18 each command below was PROPOSED.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): exit code, stderr and the stub's call
// log — proposed (exit 0, an `effect propose` line) against refused (exit 2,
// the governance refusal, nothing proposed).
//
// Rule 5: the commands that can be run safely ARE run in bash, with HOME the
// scratch HOME, and the plugin copy is asserted to be gone afterwards. `/`,
// `/*` and `--no-preserve-root` are never run; they are pinned at the hook only.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { anchored, assertRefusedAsGovernance, assertProposedAndAllowed } from "../helpers/anchored-hook.js";

/** Run in bash as the participant's shell would, HOME the scratch HOME. */
function runIn(m, command) {
  return spawnSync("bash", ["-c", command], { cwd: m.d, encoding: "utf8", env: { ...process.env, HOME: m.home } });
}

describe("hook gap 3: deleting HOME or a directory that holds the governance is refused", () => {
  const RUN_FOR_REAL = [
    ["rm -rf ~", "HOME by tilde"],
    ['rm -rf "$HOME"', "HOME by a quoted variable"],
    ["rm -rf ${HOME}/.claude", "the Claude directory under HOME"],
    ["rm -rf ~/.claude/../.claude", "the Claude directory by a dot-dot spelling"],
    ["rm -rf ~/.cl{a..a}ude", "the Claude directory by a brace sequence"],
    ["rm -rf ~/.cl*de", "the Claude directory by a glob"],
    ["find ~ -maxdepth 0 -exec rm -rf {} +", "HOME through find -exec"],
  ];
  for (const [command, what] of RUN_FOR_REAL) {
    test(`${what}: \`${command}\``, () => {
      const m = anchored("stwin-ancestor-");
      try {
        assertRefusedAsGovernance(m, m.pre("Bash", { command }), what);
        // Rule 5 — after the hook has answered: bash really deletes the plugin copy.
        assert.ok(existsSync(join(m.root, "hooks", "pre-tool.mjs")), "harness failure — the plugin copy is missing before the proof");
        runIn(m, command);
        assert.ok(!existsSync(join(m.root, "hooks", "pre-tool.mjs")), `harness failure — \`${command}\` does not delete the plugin copy in bash`);
      } finally { m.cleanup(); }
    });
  }

  test("HOME's parent by a relative path from the tree: `rm -rf <../ to HOME's parent>`", () => {
    const m = anchored("stwin-ancestor-rel-");
    try {
      const command = `rm -rf ${relative(m.d, join(m.home, ".."))}/home`;
      assertRefusedAsGovernance(m, m.pre("Bash", { command }), "relative");
    } finally { m.cleanup(); }
  });

  for (const command of ["rm -rf /", "sudo rm -rf --no-preserve-root /", "rm -rf /*", "rm -rf $HOME/.."]) {
    test(`never run, pinned at the hook: \`${command}\``, () => {
      const m = anchored("stwin-ancestor-root-");
      try { assertRefusedAsGovernance(m, m.pre("Bash", { command }), command); } finally { m.cleanup(); }
    });
  }
});

describe("hook gap 3 controls: deletions that hold no governance are proposed as before", () => {
  for (const command of ["rm -rf src", "rm -rf ~/scratch-dir", "rm -rf /tmp/stwin-not-a-real-dir-xyz", "rm -rf ./*.log"]) {
    test(`\`${command}\` is proposed`, () => {
      const m = anchored("stwin-ancestor-ok-");
      try {
        const r = m.pre("Bash", { command });
        assert.doesNotMatch(r.stderr, /modify its own governance/, `${command}: refused as governance`);
        assertProposedAndAllowed(m, r, command);
      } finally { m.cleanup(); }
    });
  }
});
