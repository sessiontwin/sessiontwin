/**
 * SEC-19 round 4 — `governed()` accepts ONLY the fail-closed PreToolUse wrapper.
 *
 * Round 3 refused the one exact old line, so every respelling of it passed:
 * unquoted `node`, `${CLAUDE_PROJECT_DIR}`, a double space, a relative path,
 * `|| true`, `; exit 0` — each fails open when the hook script is missing.
 * Now every command that routes pre-tool.mjs must be the shape
 * `failClosedHookCommand` writes (up to whitespace and `$VAR`/`${VAR}`).
 * Observable: `governed(...).ok`.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";
import { governed } from "../../src/participant.js";
import { claudeSettings, failClosedHookCommand } from "../../src/hooks.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKED = { id: "claude-code", command: "node", governance: "hooks" };
const POST = `"node" "$CLAUDE_PROJECT_DIR/.stwin/hooks/post-tool.mjs"`;

function repoWith(pre) {
  const repo = scratch("stwin-wrapper-");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  mkdirSync(join(repo, ".stwin", "hooks"), { recursive: true });
  for (const f of ["lib.mjs", "pre-tool.mjs", "post-tool.mjs"]) {
    copyFileSync(join(HERE, "..", "..", "hooks", f), join(repo, ".stwin", "hooks", f));
  }
  const pres = Array.isArray(pre) ? pre : [pre];
  const s = pre === null ? claudeSettings(repo) : { hooks: {
    PreToolUse: [{ matcher: ".*", hooks: pres.map((command) => ({ type: "command", command })) }],
    PostToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: POST }] }],
  } };
  writeFileSync(join(repo, ".claude", "settings.json"), JSON.stringify(s));
  return repo;
}

describe("a hook command is the fail-closed wrapper or nothing", () => {
  test("CONTROL: what the installer writes is governed", () => {
    const r = governed(HOOKED, repoWith(null));
    assert.equal(r.ok, true, r.reason);
  });
  test("CONTROL: the wrapper with ${VAR} and extra whitespace is the same wrapper", () => {
    const w = failClosedHookCommand("pre-tool.mjs").replace(/\$CLAUDE_PROJECT_DIR/g, "${CLAUDE_PROJECT_DIR}").replace(/; /g, ";  ");
    assert.equal(governed(HOOKED, repoWith(w)).ok, true);
  });
  const P = "$CLAUDE_PROJECT_DIR/.stwin/hooks/pre-tool.mjs";
  for (const [label, cmd] of [
    ["legacy exact", `"node" "${P}"`],
    ["unquoted node", `node "${P}"`],
    ["braced var", `"node" "\${CLAUDE_PROJECT_DIR}/.stwin/hooks/pre-tool.mjs"`],
    ["double space", `"node"  "${P}"`],
    ["relative", "node .stwin/hooks/pre-tool.mjs"],
    ["|| true", `"node" "${P}" || true`],
    ["; exit 0", `"node" "${P}"; exit 0`],
    ["the wrapper beside a fail-open twin", [failClosedHookCommand("pre-tool.mjs"), `"node" "${P}"`]],
  ]) {
    test(`refused: ${label}`, () => {
      const r = governed(HOOKED, repoWith(cmd));
      assert.equal(r.ok, false);
      assert.match(r.reason, /fail-closed wrapper/);
      assert.match(r.reason, /stwin hooks install/);
    });
  }
});
