/**
 * MEMORY READ WITHOUT ITS OBJECTIVES IS NOT AN EMPTY LIBRARY.
 *
 * Audit F174. `buildOsBriefSnapshot` builds `memory` whenever approvals
 * loaded, from `organizationMemory(approvals, objectives || [])`. When the
 * objectives read FAILED, every "Outcome verified" memory was dropped in
 * silence: `memory: []`, `memory_truncated: false`, and MemoryView printed
 * "No earned memory yet. Answer approval questions to teach the Twin." /
 * "0 memories" over an achieved, verifier-cited objective it never read.
 *
 * The snapshot now says the memory is PARTIAL (`memory_partial`), and the
 * view's `memorySurface` renders that as partial — never "empty".
 * Driven through the real `buildOsBriefSnapshot` and the real `memorySurface`
 * sliced out of MemoryView.jsx, the way `test/memory-view-honesty.test.js`
 * loads it.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { buildOsBriefSnapshot } = await import(pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href);

function loadMemorySurface() {
  const src = readFileSync(join(ROOT, "..", "src/components/os/views/MemoryView.jsx"), "utf8");
  const start = src.indexOf("export const MEMORY_UNKNOWN");
  const end = src.indexOf("/** Only when the row already carries");
  assert.ok(start >= 0 && end > start, "HARNESS: honesty helpers moved in MemoryView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  return new Function(`${slice}\nreturn memorySurface;`)();
}

const ACHIEVED = {
  id: "ob-1", status: "achieved", statement: "Ship the billing fix", updated_at: "2026-09-27T10:00:00Z",
  outcome_evidence: { verdict_ids: ["v-1"], closed_at: "2026-09-27T10:00:00Z" },
};
const ANSWERED = {
  id: "ap-1", answered: true, answer: "approve", answered_by: "human", pattern: "deploy on friday",
  answered_at: "2026-09-26T10:00:00Z", created_at: "2026-09-26T09:00:00Z",
};

describe("a failed objectives read makes memory partial, never empty", () => {
  it("HARNESS: with objectives loaded, the verified outcome IS a memory", () => {
    const snap = buildOsBriefSnapshot({ approvals: [], objectives: [ACHIEVED] });
    assert.equal(snap.memory.length, 1);
    assert.notEqual(snap.data_limits.memory_partial, true);
  });

  it("no human answers and the objectives read failed: Memory does not say 'No earned memory yet'", () => {
    const memorySurface = loadMemorySurface();
    const snap = buildOsBriefSnapshot({ approvals: [] /* objectives: read failed, key omitted */ });
    const dl = snap.data_limits;
    assert.equal(dl.objectives_read, false, "HARNESS: the plane knows the read failed");
    const surface = memorySurface(snap.memory, dl);
    assert.notEqual(surface.state, "empty",
      `Memory says: "${surface.subtitle}" / "${surface.countLine}"`);
    assert.equal(dl.memory_partial, true, "the snapshot must say its memory is missing the outcomes");
    assert.doesNotMatch(surface.subtitle, /No earned memory yet/);
    assert.match(surface.countLine, /partial/);
  });

  it("with human answers the precedents show, and the missing outcomes are named", () => {
    const memorySurface = loadMemorySurface();
    const snap = buildOsBriefSnapshot({ approvals: [ANSWERED] });
    assert.ok(snap.memory.length >= 1, "HARNESS: the precedent is a memory");
    const surface = memorySurface(snap.memory, snap.data_limits);
    assert.equal(surface.state, "ready");
    assert.match(surface.countLine, /partial/);
    assert.match(surface.subtitle, /could not be read/);
  });

  it("control: both reads succeeded and nothing earned — an empty library is a fact", () => {
    const memorySurface = loadMemorySurface();
    const snap = buildOsBriefSnapshot({ approvals: [], objectives: [] });
    const surface = memorySurface(snap.memory, snap.data_limits);
    assert.equal(surface.state, "empty");
  });
});
