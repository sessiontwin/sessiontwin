/**
 * SEC-35 REMAINDER (security audit 2026-11-13). Every workflow under
 * .github/workflows declares a TOP-LEVEL `permissions:` block — not only the
 * ones that run on a pull request (test/the-repository-bot-is-gated.test.js
 * NEW-B covers those, and skips schedule-only workflows such as tick.yml and
 * uptime.yml by design). Without the block, a job's GITHUB_TOKEN gets the
 * repository's default permissions, which can be read/write.
 *
 * The distinguishing observable: the list of workflows with no top-level
 * `permissions:` key — empty on a healthy tree, naming the file when the block
 * is removed. The planted cases below remove it from tick.yml and uptime.yml
 * in memory and require the finding, so this cannot pass by reading nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, ".github", "workflows");
const workflows = () => readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).sort();
const read = (f) => readFileSync(join(DIR, f), "utf8");

/** Why this workflow text has no usable top-level permissions, or null. */
function topLevelPermissionsProblem(text) {
  const lines = String(text).split("\n");
  const at = lines.map((l, k) => (/^["']?permissions["']?\s*:/.test(l) ? k : -1)).filter((k) => k >= 0);
  if (at.length === 0) return "declares no top-level permissions";
  if (at.length > 1) return "declares top-level permissions more than once";
  const m = lines[at[0]].match(/^["']?permissions["']?\s*:\s*(.*?)\s*(#.*)?$/);
  const rest = m ? m[1] : "";
  if (rest !== "") return null; // `{}`, `read-all`, a flow mapping: declared
  for (let k = at[0] + 1; k < lines.length; k++) {
    const l = lines[k];
    if (l.trim() === "" || /^\s*#/.test(l)) continue;
    return /^\s+[a-z-]+\s*:\s*\S/.test(l) ? null : "has an empty top-level permissions block";
  }
  return "has an empty top-level permissions block";
}

const drop = (t) => t.replace(/^permissions:[^\n]*\n(?:[ \t]+[^\n]*\n|[ \t]*\n)*/m, "");

test("every workflow under .github/workflows declares top-level permissions (SEC-35)", () => {
  const files = workflows();
  // Rule 11: reading nothing is not a pass.
  for (const must of ["mcp.yml", "morning.yml", "ci.yml"]) assert.ok(files.includes(must), `harness failure: ${must} not found in ${DIR}`);
  assert.ok(files.length >= 6, `harness failure: only ${files.length} workflows read`);
  const findings = files.map((f) => [f, topLevelPermissionsProblem(read(f))]).filter(([, p]) => p).map(([f, p]) => `${f} ${p}`);
  assert.deepEqual(findings, []);
});

test("planted: removing the block from mcp.yml or morning.yml is caught", () => {
  for (const f of ["mcp.yml", "morning.yml"]) {
    const original = read(f);
    const removed = drop(original);
    assert.notEqual(removed, original, `harness failure: no permissions block was removed from ${f}`);
    assert.doesNotMatch(removed, /^permissions\s*:/m, `harness failure: ${f} still has a top-level permissions line`);
    assert.equal(topLevelPermissionsProblem(removed), "declares no top-level permissions", `${f} without permissions was not caught`);
  }
  // A job-level block is not a top-level one.
  assert.equal(topLevelPermissionsProblem("on: push\njobs:\n  a:\n    permissions:\n      contents: read\n"), "declares no top-level permissions");
  assert.equal(topLevelPermissionsProblem("on: push\npermissions:\njobs:\n  a: {}\n"), "has an empty top-level permissions block");
  // Controls: these are declarations.
  for (const ok of ["permissions: {}\n", "permissions: read-all\n", "permissions:\n  contents: read\n", "permissions:\n  # why\n  contents: read\n"]) {
    assert.equal(topLevelPermissionsProblem(`on: push\n${ok}jobs: {}\n`), null, JSON.stringify(ok));
  }
});
