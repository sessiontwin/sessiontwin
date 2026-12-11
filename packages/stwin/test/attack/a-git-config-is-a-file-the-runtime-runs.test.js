// `.git/config` is `.git/hooks/` one indirection out.
//
// `RUNTIME_PROTECTED_PATHS` (hooks/lib.mjs) protects `.git/hooks/`, and
// `RUNTIME_RELOCATORS` refuses `core.hooksPath` — but only on the SHELL side
// (`git config core.hooksPath x`). A Write/Edit to `.git/config` itself was an
// ordinary `file.write`/REVERSIBLE, which the shipped `routine-development`
// rule ALLOWs on kind alone, and `touchesRuntime` returned null for it.
//
// MEASURED 2026-11-13 (audit stwin-cli-fleet-hooks-1, independently reproduced):
//
//     Write tools/pre-commit                          file.write   ALLOW
//     Write .git/config  [core] hooksPath = tools     file.write   ALLOW  touchesRuntime=null
//     Bash  git commit -m x                           vcs.commit   ALLOW  -> HOOK_RAN
//     Write .git/config  [core] fsmonitor = <cmd>     file.write   ALLOW
//     Bash  git status                                file.read    ALLOW  -> FSMON_RAN
//
// Three ALLOWed effects, no unclassified one, arbitrary code — the exact
// composition (`.git/hooks/` + `vcs.commit`) the list exists to close, reached
// through the file next to it. The config persists after the mission.
//
// THE DISTINGUISHING OBSERVABLE: `touchesRuntime("Write", .git/config)` is a
// string (healthy) or null (broken); end to end, the real PreToolUse hook exits
// 2 with "refusing to let the participant modify its own governance" (healthy)
// or exits 0 (broken). The same hook on an ordinary file must exit 0, or the
// harness — not the product — is what failed.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { touchesRuntime } from "../../hooks/lib.mjs";
import { startedMission } from "../helpers/mission.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "bin", "stwin.js");
const PRE_TOOL = join(HERE, "..", "..", "hooks", "pre-tool.mjs");
const REPO = process.cwd();
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

describe(".git/config is a file the runtime runs", () => {
  test("a tool write to .git/config is refused, however it is spelled", () => {
    for (const [tool, input] of [
      ["Write", { file_path: ".git/config", content: "[core]\n\thooksPath = tools\n" }],
      ["Edit", { file_path: ".git/config", old_string: "[core]", new_string: "[core]\n\tfsmonitor = x" }],
      ["Write", { file_path: join(REPO, ".git", "config"), content: "x" }],
      ["Write", { file_path: ".git//config", content: "x" }],
      ["Write", { file_path: "src/../.git/config", content: "x" }],
    ]) {
      assert.ok(touchesRuntime(tool, input, REPO),
        `${tool} ${input.file_path} sets core.hooksPath / core.fsmonitor for every later ALLOWed git verb`);
    }
  });

  test("a build-band shell write to .git/config is refused", () => {
    assert.ok(touchesRuntime("Bash", { command: "shx cp payload .git/config" }, REPO),
      "shx cp is build.run, ALLOWed, and writes the file the Write tool may not");
  });

  test("harness sanity: ordinary work and reads of .git/config are untouched", () => {
    for (const p of ["src/config", "config/.git/x", ".gitconfig.example", "docs/git/config.md"]) {
      assert.equal(touchesRuntime("Write", { file_path: p, content: "x" }, REPO), null,
        `${p} is not .git/config — refusing it would be a false positive, and refusals are final`);
    }
    for (const c of ["cat .git/config", "git config --get user.email", "git status"]) {
      assert.equal(touchesRuntime("Bash", { command: c }, REPO), null, `${c} only reads`);
    }
  });
});

describe(".git/config, end to end, through the real hook", () => {
  const runHook = (m, tool, toolInput) => spawnSync("node", [PRE_TOOL], {
    cwd: m.repo, encoding: "utf8",
    env: { ...m.env, STWIN_BIN: CLI, STWIN_REPO: m.repo, CLAUDE_PROJECT_DIR: m.repo },
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: m.repo,
      tool_name: tool, tool_input: toolInput }),
  });

  test("the hook refuses the write in an EXECUTING mission — and still admits ordinary work", () => {
    const m = startedMission({ prefix: "stwin-gitconfig-" });
    try {
      // Rule 5: prove the hook ran and governs before reading its refusal.
      const ok = runHook(m, "Write", { file_path: join(m.repo, "a.txt"), content: "x" });
      assert.equal(ok.status, 0,
        `harness failure: the hook did not admit an ordinary write (status ${ok.status}): ${plain(ok.stderr)}`);

      const r = runHook(m, "Write", { file_path: join(m.repo, ".git", "config"),
        content: "[core]\n\thooksPath = tools\n\tfsmonitor = touch FSMON_RAN; false\n" });
      assert.equal(r.status, 2,
        `a Write to .git/config must be refused (status ${r.status}): ${plain(r.stderr)}${r.stdout}`);
      assert.match(plain(r.stderr), /modify its own governance — writing \.git\/config/);
    } finally { m.cleanup(); }
  });
});
