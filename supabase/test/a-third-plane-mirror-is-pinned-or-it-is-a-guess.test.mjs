/**
 * The Edge done-when tables must be identical to the Base44 vocabulary.
 *
 * `supabase/functions/_shared/done-when.ts` is a port of
 * `base44/shared/done-when-vocabulary.js`. The header of the Edge file says the
 * tables must stay identical, but only the Base44↔morning bond has a drift test
 * (`test/done-when-drift.test.js`). This file closes the other bond: Base44↔Edge.
 *
 * If the two tables agree, the three-way chain (morning↔base44↔edge) is fully
 * pinned and drift in any one copy is caught. If they disagree, the edge can
 * accept strings the machine refuses (or refuse strings the machine accepts) —
 * neither is safe, and one produces a live-delivery failure instead of a clean
 * 400 at the API boundary.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, ".."); // supabase/
const REPO = join(ROOT, ".."); // repo root

const base44 = await import(
  pathToFileURL(join(REPO, "base44/shared/done-when-vocabulary.js")).href
);
const edge = await import(
  pathToFileURL(join(ROOT, "functions/_shared/done-when.ts")).href
);

describe("the Edge done-when tables are an exact mirror of the Base44 vocabulary", () => {
  it("DONE_WHEN_VERIFIERS: every Base44 entry is present in Edge with the same value", () => {
    for (const [key, value] of Object.entries(base44.DONE_WHEN_VERIFIERS)) {
      assert.ok(
        key in edge.DONE_WHEN_VERIFIERS,
        `DONE_WHEN_VERIFIERS["${key}"] is in Base44 but missing from Edge`,
      );
      assert.equal(
        edge.DONE_WHEN_VERIFIERS[key],
        value,
        `DONE_WHEN_VERIFIERS["${key}"]: Base44=${JSON.stringify(value)}, Edge=${JSON.stringify(edge.DONE_WHEN_VERIFIERS[key])}`,
      );
    }
  });

  it("DONE_WHEN_VERIFIERS: every Edge entry is present in Base44 (no extra entries)", () => {
    for (const [key, value] of Object.entries(edge.DONE_WHEN_VERIFIERS)) {
      assert.ok(
        key in base44.DONE_WHEN_VERIFIERS,
        `DONE_WHEN_VERIFIERS["${key}"] is in Edge but missing from Base44`,
      );
      assert.equal(
        base44.DONE_WHEN_VERIFIERS[key],
        value,
        `DONE_WHEN_VERIFIERS["${key}"]: Edge=${JSON.stringify(value)}, Base44=${JSON.stringify(base44.DONE_WHEN_VERIFIERS[key])}`,
      );
    }
  });

  it("DONE_WHEN_VERIFIERS: key order is identical (insertion order is part of the contract)", () => {
    assert.deepEqual(
      Object.keys(edge.DONE_WHEN_VERIFIERS),
      Object.keys(base44.DONE_WHEN_VERIFIERS),
      "DONE_WHEN_VERIFIERS key order differs between Edge and Base44",
    );
  });

  it("DONE_WHEN_SPELLINGS: every Base44 spelling is accepted by Edge", () => {
    const edgeSet = new Set(edge.DONE_WHEN_SPELLINGS);
    for (const spelling of base44.DONE_WHEN_SPELLINGS) {
      assert.ok(
        edgeSet.has(spelling),
        `DONE_WHEN_SPELLINGS entry ${JSON.stringify(spelling)} is in Base44 but missing from Edge`,
      );
    }
  });

  it("DONE_WHEN_SPELLINGS: every Edge spelling is accepted by Base44 (no extra entries)", () => {
    const base44Set = new Set(base44.DONE_WHEN_SPELLINGS);
    for (const spelling of edge.DONE_WHEN_SPELLINGS) {
      assert.ok(
        base44Set.has(spelling),
        `DONE_WHEN_SPELLINGS entry ${JSON.stringify(spelling)} is in Edge but missing from Base44`,
      );
    }
  });

  it("DONE_WHEN_SPELLINGS: both planes expose the same total count", () => {
    assert.equal(
      edge.DONE_WHEN_SPELLINGS.length,
      base44.DONE_WHEN_SPELLINGS.length,
      `DONE_WHEN_SPELLINGS length: Edge=${edge.DONE_WHEN_SPELLINGS.length}, Base44=${base44.DONE_WHEN_SPELLINGS.length}`,
    );
  });
});
