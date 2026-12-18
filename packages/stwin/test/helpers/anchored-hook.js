// A repository under a mission, and copies of THIS build's hooks outside it —
// the harness `a-session-is-bound-to-its-anchor.test.js` uses, shared by the
// guards for the six hook gaps recorded 2026-10-24.
//
// Each hook copy is a plugin layout under the scratch HOME
// (`<home>/.claude/plugins/cache/<name>/stwin/0.0.0/hooks/`) with its own
// `bin/stwin` shim to the real CLI. CLAUDE_PROJECT_DIR is the repository, and
// the control plane is a logging stub: `status` answers 0 only under a mission,
// `effect propose` returns a fresh id and capability per call. Nothing touches
// the real `~/.claude`.

import {
  mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, copyFileSync, chmodSync, realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { scrubbedStwinEnv } from "./env.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, "..", "..");
const CLI = join(ROOT, "bin", "stwin.js");
const HOOK_SOURCES = ["lib.mjs", "pre-tool.mjs", "post-tool.mjs"];
export const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

function writeStub(path, log) {
  writeFileSync(path, `
const fs = require("fs"), path = require("path");
const a = process.argv.slice(2);
const repo = process.env.STWIN_REPO || "";
fs.appendFileSync(${JSON.stringify(log)}, repo + "\\t" + a.slice(0, 2).join(" ") + "\\n");
if (a[0] === "status") {
  let n = 0; try { n = fs.statSync(path.join(repo, ".stwin", "events.jsonl")).size; } catch {}
  process.exit(n > 0 ? 0 : 1);
}
if (a[0] === "effect" && a[1] === "propose") {
  const n = fs.readFileSync(${JSON.stringify(log)}, "utf8").split("\\n").filter((l) => l.includes("effect propose")).length;
  process.stdout.write(JSON.stringify({ id: "eff_" + n, capability: "cap_" + n }));
}
process.exit(0);
`.trim() + "\n");
}

const g = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8" });

/** @param {{ copies?: string[] }} opts  one hook copy per name (default one: "local") */
export function anchored(prefix, { copies = ["local"] } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const d = join(base, "repo");
  mkdirSync(join(d, "src"), { recursive: true });
  g(d, "init", "-q"); g(d, "config", "user.email", "t@t.dev"); g(d, "config", "user.name", "t");
  writeFileSync(join(d, "src", "f.txt"), "original\n"); g(d, "add", "-A"); g(d, "commit", "-q", "-m", "i");
  mkdirSync(join(d, ".stwin"), { recursive: true });
  writeFileSync(join(d, ".stwin", "events.jsonl"), JSON.stringify({ seq: 1, type: "MissionStarted" }) + "\n");

  const home = join(base, "home");
  const roots = {};
  for (const name of copies) {
    const root = join(home, ".claude", "plugins", "cache", name, "stwin", "0.0.0");
    mkdirSync(join(root, "hooks"), { recursive: true });
    for (const f of HOOK_SOURCES) copyFileSync(join(ROOT, "hooks", f), join(root, "hooks", f));
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "stwin"),
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`);
    chmodSync(join(root, "bin", "stwin"), 0o755);
    roots[name] = root;
  }

  const log = join(base, "calls.log");
  writeFileSync(log, "");
  const stub = join(base, "stub-stwin.js");
  writeStub(stub, log);

  const env = scrubbedStwinEnv({ HOME: home, STWIN_BIN: stub });
  delete env.STWIN_REPO;
  delete env.CLAUDE_PLUGIN_ROOT;
  env.CLAUDE_PROJECT_DIR = d;

  const hook = (copy, name, tool, toolInput, cwd, { extraEnv = {}, toolUseId } = {}) =>
    spawnSync(process.execPath, [join(roots[copy], "hooks", name)], {
      cwd, encoding: "utf8", env: { ...env, CLAUDE_PLUGIN_ROOT: roots[copy], ...extraEnv },
      input: JSON.stringify({
        hook_event_name: name === "pre-tool.mjs" ? "PreToolUse" : "PostToolUse",
        session_id: "s", cwd, tool_name: tool, tool_input: toolInput,
        ...(toolUseId ? { tool_use_id: toolUseId } : {}),
        ...(name === "post-tool.mjs" ? { tool_response: { stdout: "", exitCode: 0 } } : {}),
      }),
    });
  const calls = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => {
    const [repo, cmd] = l.split("\t");
    return { repo, cmd };
  });
  const first = copies[0];
  return {
    base, d, home, roots, root: roots[first], env, log,
    pre: (tool, toolInput, cwd = d, opts) => hook(first, "pre-tool.mjs", tool, toolInput, cwd, opts),
    preFrom: (copy, tool, toolInput, cwd = d, opts) => hook(copy, "pre-tool.mjs", tool, toolInput, cwd, opts),
    calls,
    statusAsked: () => calls().filter((c) => c.cmd === "status").length,
    proposed: () => calls().filter((c) => c.cmd === "effect propose").length,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

export const allowed = (r) => {
  try { return JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision === "allow"; } catch { return false; }
};

/**
 * Refused as the runtime's own governance: exit 2, the tamper refusal on
 * stderr, NOTHING proposed — and the hook demonstrably ran (it wrote stderr).
 */
export function assertRefusedAsGovernance(m, r, what) {
  assert.ok(r.status === 0 || r.status === 2, `${what}: harness failure — the hook crashed (exit ${r.status}): ${plain(r.stderr)}`);
  assert.equal(r.status, 2,
    `${what}: exit ${r.status} (${allowed(r) ? "an explicit ALLOW" : `stdout ${JSON.stringify(r.stdout)}`}), ` +
    `control-plane calls ${JSON.stringify(m.calls())} — the call was not refused. stderr: ${plain(r.stderr).split("\n")[0]}`);
  assert.match(plain(r.stderr), /refusing to let the participant modify its own governance/,
    `${what}: refused, but not as the runtime's own governance: ${plain(r.stderr).split("\n")[0]}`);
  assert.equal(m.proposed(), 0, `${what}: refused only after proposing it`);
}

/** Proposed and allowed: the honest side of each guard. */
export function assertProposedAndAllowed(m, r, what) {
  assert.equal(r.status, 0, `${what}: an honest call was refused — ${plain(r.stderr).split("\n")[0]}`);
  assert.ok(m.proposed() >= 1, `${what}: nothing was proposed (calls ${JSON.stringify(m.calls())})`);
  assert.ok(allowed(r), `${what}: proposed, but not answered with an allow`);
}
