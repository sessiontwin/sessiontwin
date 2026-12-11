/**
 * The watch banner names what this Mac can run (F265).
 *
 * `morning watch` printed "executor cli://claude-code" on every non-demo start,
 * a literal no branch derived. On a Codex-only or Cursor-only Mac, or one with
 * no agent CLI at all, the banner named an executor this Mac does not have,
 * while the worker actually claims whatever its wire tools list admits — the
 * hard-coded Claude default this same file calls the §25 silent fallback it
 * forbids. The line is now the wire tools list the claim loop sends.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const codeOf = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

function machine(t, bins) {
  const bin = mkdtempSync(join(tmpdir(), "f265-bin-"));
  const home = mkdtempSync(join(tmpdir(), "f265-home-"));
  t.after(() => { rmSync(bin, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  for (const b of bins) {
    writeFileSync(join(bin, b), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, b), 0o755);
  }
  return { env: { PATH: bin, HOME: home }, execPath: join(home, "no-node-here", "node") };
}

test("the foreground banner is not a hard-coded executor", () => {
  const raw = readFileSync(join(ROOT, "bin", "morning.js"), "utf8");
  // Raw text: the literal holds "//", which the comment stripper would eat.
  assert.doesNotMatch(raw, /console\.log\(`\s*executor cli:\/\/claude-code/,
    "the banner still names Claude Code whatever this Mac has");
  const cli = codeOf(raw);
  assert.match(cli, /watchToolsLine\(/, "the banner does not read the tools this Mac can run");
});

test("a Codex-only Mac is told it runs Codex, not Claude Code", async (t) => {
  const { watchToolsLine } = await import("../lib/executor-ready.js");
  assert.equal(typeof watchToolsLine, "function", "watchToolsLine is not exported");
  const line = watchToolsLine(machine(t, ["codex"]));
  assert.match(line, /cli:\/\/codex/);
  assert.doesNotMatch(line, /claude-code/);
});

test("a Mac with no agent CLI is told it will claim nothing", async (t) => {
  const { watchToolsLine } = await import("../lib/executor-ready.js");
  assert.equal(typeof watchToolsLine, "function", "watchToolsLine is not exported");
  assert.equal(watchToolsLine(machine(t, [])), "tools none — this Mac will claim nothing");
});
