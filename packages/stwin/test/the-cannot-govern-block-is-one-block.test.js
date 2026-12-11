// The fail-closed block in the two hook entry scripts is one block, written twice.
//
// `hooks/pre-tool.mjs` and `hooks/post-tool.mjs` each carry the code that runs
// when the hook cannot govern — unreadable stdin, a lib.mjs that will not load,
// an exception while governing (W1.2 (a)-(c),
// `a-guard-that-cannot-read-its-input-does-not-wave-the-call-through`). It
// cannot live in lib.mjs, because a broken lib.mjs is one of the things it
// handles. So it is duplicated, and a duplicate is where this repository's
// guards have drifted before: "two lists for one question" (`hooks/lib.mjs`,
// RUNTIME_PROTECTED_PATHS). This pins the two copies to the same bytes.
//
// THE DISTINGUISHING OBSERVABLE: the text between the BEGIN and END markers in
// each file. Healthy: both found, non-trivial, equal. Broken: either marker
// missing (a check that would otherwise compare two empty strings and pass), or
// the two differ.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HOOKS = join(dirname(fileURLToPath(import.meta.url)), "..", "hooks");
const BEGIN = "// ── BEGIN cannot-govern";
const END = "// ── END cannot-govern";

function block(file) {
  const src = readFileSync(join(HOOKS, file), "utf8");
  const a = src.indexOf(BEGIN);
  const b = src.indexOf(END);
  assert.ok(a >= 0, `${file}: no "${BEGIN}" marker — the comparison below would be measuring nothing`);
  assert.ok(b > a, `${file}: no "${END}" marker after the BEGIN marker`);
  assert.equal(src.indexOf(BEGIN, a + 1), -1, `${file}: two BEGIN markers`);
  return src.slice(a, src.indexOf("\n", b) + 1);
}

test("pre-tool.mjs and post-tool.mjs carry the same cannot-govern block, byte for byte", () => {
  const pre = block("pre-tool.mjs");
  const post = block("post-tool.mjs");
  assert.ok(pre.length > 2000, `the block is ${pre.length} bytes — too short to be the fail-closed handler`);
  for (const name of ["function cannotGovern", "function readPayload", "function loadLib", "process.exit(2)"]) {
    assert.ok(pre.includes(name), `the block no longer contains ${name}`);
  }
  assert.equal(post, pre, "the two copies of the cannot-govern block have drifted apart");
});

test("neither entry script imports lib.mjs statically", () => {
  // A static import fails at link time, before the block can run, and node
  // exits 1 — a non-blocking error to Claude Code. That is hole (b).
  for (const file of ["pre-tool.mjs", "post-tool.mjs"]) {
    const src = readFileSync(join(HOOKS, file), "utf8");
    assert.doesNotMatch(src, /^\s*import\s[^;]*from\s+["']\.\/lib\.mjs["']/m,
      `${file} imports ./lib.mjs statically again`);
    assert.match(src, /await import\("\.\/lib\.mjs"\)/, `${file} no longer imports lib.mjs dynamically`);
  }
});
