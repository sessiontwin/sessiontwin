// Drive the done gate the way another engine does: run the exact command that
// engine's hooks file declares, with that engine's payload on stdin.
//
// Not a test file — `test/*.test.js` does not match it.
//
// Running the declared command (not gate-hook.mjs directly) is the point: a
// hooks file that names the wrong path, forgets `--engine`, or names an event
// the gate ignores fails here, at the layer the engine would meet it (rule 6).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./spawn.js";
import { scratch } from "./scratch.js";

export const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "plugin");
export const RED = "export const add = (a, b) => a - b;\n";
export const GREEN = "export const add = (a, b) => a + b;\n";
const TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../add.js";
test("adds two numbers", () => assert.equal(add(2, 3), 5));
`;

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" }).trim();

/** A committed project: green code, a test, and the bar `npm test`. */
export function project() {
  const dir = scratch("stwin-engine-");
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }));
  writeFileSync(join(dir, "test", "add.test.js"), TEST);
  writeFileSync(join(dir, "add.js"), GREEN);
  mkdirSync(join(dir, ".stwin"));
  writeFileSync(join(dir, ".stwin", "done-when"), "npm test\n");
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  return dir;
}

/**
 * The command strings a hooks file declares for one event, in either shape:
 * Claude/Codex/Gemini `{hooks:{Event:[{hooks:[{command}]}]}}` or Copilot
 * `{version:1,hooks:{Event:[{bash|command}]}}`.
 */
export function declaredCommands(hooksFile, event) {
  const doc = JSON.parse(readFileSync(hooksFile, "utf8"));
  const groups = doc.hooks?.[event] || [];
  const out = [];
  for (const g of groups) {
    if (Array.isArray(g.hooks)) for (const h of g.hooks) out.push(h.command);
    else out.push(g.bash ?? g.command);
  }
  return out.filter(Boolean);
}

/**
 * Run the one command `hooksFile` declares for `event`, through sh, with
 * `vars` substituted the way the engine substitutes `${name}` before running
 * it, and `env` in the environment. Asserts the gate RAN (its stwin line on
 * stderr), so "never started" cannot pass as "allowed".
 */
export function runDeclared(hooksFile, event, payload, { vars = {}, env = {} } = {}) {
  const cmds = declaredCommands(hooksFile, event);
  assert.equal(cmds.length, 1, `harness: ${hooksFile} should declare exactly one ${event} command, found ${cmds.length}`);
  let cmd = cmds[0];
  for (const [k, v] of Object.entries(vars)) cmd = cmd.split("${" + k + "}").join(v);
  const r = must("sh", ["-c", cmd], {
    input: JSON.stringify(payload),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", ...env },
    timeout: 120_000,
  }, { what: `${event} hook declared in ${hooksFile}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line, so it may not have run:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}
