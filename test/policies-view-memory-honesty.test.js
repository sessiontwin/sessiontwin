/**
 * PoliciesView memory honesty — same law as MemoryView.
 *
 * Missing memory collection → Unknown / not loaded. Never coerce to [] that
 * reads as “the company has learned nothing.” OS.runtime passes snapshot,
 * not `snapshot.memory || brief.memory || []`.
 *
 * Mutation: `memory || []`, invent a sample precedent, or drop Unknown → red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(root, "src/components/os/views/PoliciesView.jsx");
const MEMORY = join(root, "src/components/os/views/MemoryView.jsx");
const OS = join(root, "src/pages/OS.runtime.jsx");

function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function loadMemoryFromSnapshot() {
  const src = readFileSync(MEMORY, "utf8");
  const start = src.indexOf("export function memoryFromSnapshot");
  const end = src.indexOf("export function memorySurface");
  assert.ok(start >= 0 && end > start, "memoryFromSnapshot missing from MemoryView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(`${slice}\nreturn { memoryFromSnapshot };`);
  return fn().memoryFromSnapshot;
}

function loadLearned() {
  const src = readFileSync(VIEW, "utf8");
  const start = src.indexOf("export function learnedPrecedents");
  const end = src.indexOf("export default function PoliciesView");
  assert.ok(start >= 0 && end > start, "learnedPrecedents missing from PoliciesView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(`${slice}\nreturn { learnedPrecedents };`);
  return fn().learnedPrecedents;
}

function loadWritten() {
  const src = readFileSync(VIEW, "utf8");
  const start = src.indexOf("export function writtenPolicies");
  const end = src.indexOf("export function learnedPrecedents");
  assert.ok(start >= 0 && end > start, "writtenPolicies missing from PoliciesView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(`${slice}\nreturn { writtenPolicies };`);
  return fn().writtenPolicies;
}

const src = readFileSync(VIEW, "utf8");
const code = codeOnly(src);
const os = readFileSync(OS, "utf8");
const memoryFromSnapshot = loadMemoryFromSnapshot();
const learnedPrecedents = loadLearned();
const writtenPolicies = loadWritten();

function policiesBlock() {
  const start = os.indexOf("<PoliciesView");
  assert.ok(start >= 0, "PoliciesView missing from OS.runtime");
  const end = os.indexOf("/>", start);
  assert.ok(end > start, "PoliciesView JSX not closed in OS.runtime");
  return os.slice(start, end + 2);
}

describe("PoliciesView does not treat omitted memory as an empty library", () => {
  it("source never coerces memory to [] and imports memoryFromSnapshot", () => {
    assert.doesNotMatch(code, /memory\s*\|\|\s*\[\]/);
    assert.doesNotMatch(code, /memory\s*\?\?\s*\[\]/);
    assert.match(src, /memoryFromSnapshot/);
    assert.match(src, /from ["'].*MemoryView/);
    assert.match(src, /Unknown/);
    assert.match(src, /not loaded/);
    assert.match(code, /snapshot && memory === undefined/);
  });

  it("omitted / null / non-array → Unknown, no fake precedent rows", () => {
    for (const missing of [undefined, null, {}, "memory"]) {
      const learned = learnedPrecedents(missing);
      assert.equal(learned.loaded, false, String(missing));
      assert.equal(learned.state, "unknown");
      assert.equal(learned.rows, null);
      assert.match(learned.emptyLine, /Unknown/);
      assert.match(learned.emptyLine, /not loaded/);
      assert.doesNotMatch(learned.emptyLine, /Nothing yet/);
    }
  });

  it("memoryFromSnapshot omits the key instead of inventing []", () => {
    assert.equal(memoryFromSnapshot({}), undefined);
    assert.equal(memoryFromSnapshot({ brief: {} }), undefined);
    assert.equal(memoryFromSnapshot(null), undefined);
    assert.deepEqual(memoryFromSnapshot({ memory: [] }), []);
    assert.deepEqual(memoryFromSnapshot({ brief: { memory: [] } }), []);
    const row = { title: "A deploy precedent" };
    assert.deepEqual(memoryFromSnapshot({ memory: [row] }), [row]);
  });

  it("loaded empty [] is a fact — not Unknown, not invented precedents", () => {
    const learned = learnedPrecedents([]);
    assert.equal(learned.loaded, true);
    assert.equal(learned.state, "empty");
    assert.deepEqual(learned.rows, []);
    assert.match(learned.emptyLine, /Nothing yet/);
    assert.doesNotMatch(learned.emptyLine, /Unknown/);
  });

  it("does not invent titles when the collection is missing or empty", () => {
    assert.doesNotMatch(code, /A founder decision/);
    assert.doesNotMatch(code, /Your company remembers how it decides/);
    const missing = learnedPrecedents(undefined);
    const empty = learnedPrecedents([]);
    assert.equal(missing.rows, null);
    assert.equal(empty.rows.length, 0);
  });

  it("loaded policy/precedent rows surface; unrelated memory stays empty", () => {
    const row = { title: "Auto-approve staging deploys", desc: "A precedent from Runtime" };
    const ready = learnedPrecedents([row]);
    assert.equal(ready.loaded, true);
    assert.equal(ready.state, "ready");
    assert.equal(ready.rows.length, 1);
    assert.equal(ready.rows[0].title, row.title);

    const unrelated = learnedPrecedents([{ title: "Office snack budget", desc: "Keep the almonds" }]);
    assert.equal(unrelated.loaded, true);
    assert.equal(unrelated.state, "empty");
    assert.equal(unrelated.rows.length, 0);
  });
});

describe("OS.runtime passes snapshot into PoliciesView — never a silent []", () => {
  it("PoliciesView props use snapshot=, not memory || brief.memory || []", () => {
    const block = policiesBlock();
    assert.match(block, /snapshot=\{snapshot\}/);
    assert.doesNotMatch(block, /memory=\{snapshot\.memory/);
    assert.doesNotMatch(block, /brief\?\.memory/);
    assert.doesNotMatch(block, /memory=\{/);
  });

  it("does not coerce omitted policies to []", () => {
    const block = policiesBlock();
    assert.match(block, /policies=\{snapshot\.policies\}/);
    assert.doesNotMatch(block, /policies=\{snapshot\.policies\s*\|\|/);
  });
});

describe("writtenPolicies omitted collection is Unknown, not an empty rulebook", () => {
  it("source exports writtenPolicies and does not coerce policies to []", () => {
    assert.match(src, /export function writtenPolicies/);
    assert.doesNotMatch(code, /policies\s*\|\|\s*\[\]/);
    assert.match(src, /not an empty rulebook/);
  });

  it("omitted / null / non-array → Unknown; loaded [] is No policies", () => {
    for (const missing of [undefined, null, {}, "policies"]) {
      const w = writtenPolicies(missing);
      assert.equal(w.loaded, false, String(missing));
      assert.equal(w.state, "unknown");
      assert.equal(w.rules, null);
      assert.match(w.emptyLine, /Unknown/);
      assert.doesNotMatch(w.emptyLine, /No policies/);
    }
    const empty = writtenPolicies([]);
    assert.equal(empty.loaded, true);
    assert.equal(empty.state, "empty");
    assert.deepEqual(empty.rules, []);
    assert.match(empty.emptyLine, /No policies/);
    assert.doesNotMatch(empty.emptyLine, /Unknown/);
  });
});
