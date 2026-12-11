/**
 * MemoryView honesty — THE-COMPANY.md §22 / §38.
 *
 * Missing memory collection → Unknown / not loaded. Never coerce to [] that
 * reads as “the company remembers nothing because it is empty.”
 * Truncation is named beside the count. Twin will_answer_next_time is the
 * precedent: a flag, not a silent default.
 *
 * Mutation: `memory || []`, invent a sample row, or hide truncated → red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(root, "src/components/os/views/MemoryView.jsx");

function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function loadHonesty() {
  const src = readFileSync(VIEW, "utf8");
  const start = src.indexOf("export const MEMORY_UNKNOWN");
  const end = src.indexOf("/** Only when the row already carries");
  assert.ok(start >= 0 && end > start, "honesty helpers missing from MemoryView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(
    `${slice}\nreturn { MEMORY_UNKNOWN, MEMORY_NOT_LOADED, memoryFromSnapshot, memorySurface };`,
  );
  return fn();
}

const src = readFileSync(VIEW, "utf8");
const code = codeOnly(src);
const honesty = loadHonesty();

describe("MemoryView does not treat omitted memory as an empty library", () => {
  it("source never coerces memory to []", () => {
    assert.doesNotMatch(code, /memory\s*\|\|\s*\[\]/);
    assert.doesNotMatch(code, /memory\s*\?\?\s*\[\]/);
    assert.match(src, /Unknown/);
    assert.match(src, /not loaded/);
    assert.match(src, /memoryFromSnapshot/);
    assert.match(src, /memorySurface/);
    assert.match(src, /memory_truncated/);
  });

  it("omitted / null / non-array → Unknown · not loaded, no fake rows", () => {
    for (const missing of [undefined, null, {}, "memory"]) {
      const surface = honesty.memorySurface(missing);
      assert.equal(surface.loaded, false, String(missing));
      assert.equal(surface.state, "unknown");
      assert.equal(surface.rows, null);
      assert.equal(surface.count, null);
      assert.match(surface.subtitle, /Unknown/);
      assert.match(surface.countLine, /Unknown/);
      assert.match(surface.countLine, /not loaded/);
      assert.doesNotMatch(surface.subtitle, /No earned memory yet/);
      assert.doesNotMatch(surface.emptyLine, /No earned memory yet/);
      assert.doesNotMatch(surface.emptyLine, /learning how you operate/);
    }
  });

  it("memoryFromSnapshot omits the key instead of inventing []", () => {
    assert.equal(honesty.memoryFromSnapshot({}), undefined);
    assert.equal(honesty.memoryFromSnapshot({ brief: {} }), undefined);
    assert.equal(honesty.memoryFromSnapshot(null), undefined);
    assert.deepEqual(honesty.memoryFromSnapshot({ memory: [] }), []);
    assert.deepEqual(honesty.memoryFromSnapshot({ brief: { memory: [] } }), []);
    const row = { title: "A founder decision" };
    assert.deepEqual(honesty.memoryFromSnapshot({ memory: [row] }), [row]);
  });

  it("loaded empty [] is a fact — not Unknown, not invented memories", () => {
    const surface = honesty.memorySurface([]);
    assert.equal(surface.loaded, true);
    assert.equal(surface.state, "empty");
    assert.equal(surface.count, 0);
    assert.deepEqual(surface.rows, []);
    assert.match(surface.subtitle, /No earned memory yet/);
    assert.doesNotMatch(surface.subtitle, /Unknown/);
    assert.equal(surface.countLine, "0 memories");
    assert.doesNotMatch(surface.countLine, /truncated/);
  });

  it("does not invent titles when the collection is missing or empty", () => {
    assert.doesNotMatch(code, /Your company remembers how it decides/);
    assert.doesNotMatch(code, /A founder decision/);
    const missing = honesty.memorySurface(undefined);
    const empty = honesty.memorySurface([]);
    assert.equal(missing.rows, null);
    assert.equal(empty.rows.length, 0);
  });
});

describe("MemoryView names truncation beside the count", () => {
  it("truncated flag appears next to the count", () => {
    const row = { title: "Approve staging?", provenance: {} };
    const surface = honesty.memorySurface([row], { memory_truncated: true });
    assert.equal(surface.loaded, true);
    assert.equal(surface.truncated, true);
    assert.equal(surface.count, 1);
    assert.match(surface.countLine, /1 memory/);
    assert.match(surface.countLine, /truncated/);
  });

  it("truncated empty window is not “the company remembers nothing”", () => {
    const surface = honesty.memorySurface([], { memory_truncated: true });
    assert.equal(surface.state, "truncated-empty");
    assert.equal(surface.truncated, true);
    assert.equal(surface.countLine, "0 memories · truncated");
    assert.match(surface.subtitle, /Unknown/);
    assert.doesNotMatch(surface.subtitle, /No earned memory yet/);
    assert.match(surface.emptyLine, /truncated/);
    assert.match(surface.emptyLine, /not proof/);
    assert.doesNotMatch(surface.subtitle, /No earned memory yet/);
  });

  it("loaded rows without the flag do not say truncated", () => {
    const surface = honesty.memorySurface(
      [{ title: "Approve staging?" }],
      { memory_truncated: false },
    );
    assert.equal(surface.truncated, false);
    assert.equal(surface.countLine, "1 memory");
    assert.doesNotMatch(surface.countLine, /truncated/);
    assert.equal(surface.rows[0].title, "Approve staging?");
  });
});
