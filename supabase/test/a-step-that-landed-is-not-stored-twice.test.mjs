/**
 * A STEP BATCH THE PLANE STORED IS NOT STORED A SECOND TIME BY THE RETRY
 * (audit F164).
 *
 * `report/index.ts`'s `steps` action appended every item at `max(seq) + 1`
 * with no dedupe. A batch that landed but was answered after the worker's own
 * 30 s bound is reported to the worker as a timeout, the worker keeps its
 * cursor and retries (as `morning/lib/cloud.js` tells it to), and the plane
 * stored the same ledger events again — measured by the audit proof as
 * `local_seq [1,2,3,1,2,3]` on one mission.
 *
 * Two halves, both required:
 *   1. BEHAVIOURAL — `_shared/step-dedupe.ts` is imported and run: an item whose
 *      chain hash is already stored (or repeated in the batch) is skipped, and
 *      an item with no trustworthy hash is always written.
 *   2. WIRED — the shipped `steps` block reads the stored hashes and inserts
 *      only what the helper returned as fresh. A helper nobody calls is not a
 *      dedupe.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const loadDedupe = () => import(pathToFileURL(join(SUPA, "functions/_shared/step-dedupe.ts")).href);
function stepBlock() {
  const code = blankComments(readFileSync(join(SUPA, "functions/report/index.ts"), "utf8"));
  const at = code.indexOf('action === "step" || action === "steps"');
  assert.ok(at > 0, "HARNESS: report has no step/steps action");
  return { code, block: code.slice(at, code.indexOf('action === "release"', at)) };
}

const h = (c) => c.repeat(64);
const step = (hash, seq) => ({ kind: "note", title: `event ${seq}`, payload: { local_seq: seq, ...(hash ? { local_hash: hash } : {}) } });

describe("the dedupe rule, run", () => {
  it("a retried batch whose events are all stored writes nothing", async () => {
    const { stepsNotYetStored } = await loadDedupe();
    const batch = [step(h("a"), 1), step(h("b"), 2), step(h("c"), 3)];
    const { fresh, skipped } = stepsNotYetStored(batch, [h("a"), h("b"), h("c")]);
    assert.deepEqual(fresh, [], "the plane would now hold the same ledger events twice");
    assert.equal(skipped, 3);
  });

  it("only the events not yet stored are written, in order", async () => {
    const { stepsNotYetStored } = await loadDedupe();
    const batch = [step(h("a"), 1), step(h("b"), 2), step(h("c"), 3)];
    const { fresh, skipped } = stepsNotYetStored(batch, [h("a")]);
    assert.deepEqual(fresh.map((s) => s.payload.local_seq), [2, 3]);
    assert.equal(skipped, 1);
  });

  it("the same event twice in one batch is written once", async () => {
    const { stepsNotYetStored } = await loadDedupe();
    const { fresh } = stepsNotYetStored([step(h("d"), 4), step(h("d"), 4)], []);
    assert.equal(fresh.length, 1);
  });

  it("the key is the chain hash, not local_seq — a restarted ledger's seq 1 is a different event", async () => {
    const { stepsNotYetStored } = await loadDedupe();
    const { fresh } = stepsNotYetStored([step(h("e"), 1)], [h("a")]);
    assert.equal(fresh.length, 1);
  });

  it("an item with no well-formed hash is always written — dedupe never guesses", async () => {
    const { stepsNotYetStored, localHashesOf } = await loadDedupe();
    const batch = [step(null, 1), step("not-a-hash", 2), { kind: "note", title: "prose" }];
    const { fresh, skipped } = stepsNotYetStored(batch, ["not-a-hash"]);
    assert.equal(fresh.length, 3);
    assert.equal(skipped, 0);
    assert.deepEqual(localHashesOf(batch), []);
  });
});

describe("the shipped steps block uses it", () => {
  it("imports the rule from _shared/step-dedupe.ts", () => {
    const { code } = stepBlock();
    assert.ok(/import\s*\{[^}]*\bstepsNotYetStored\b[^}]*\}\s*from\s*"\.\.\/_shared\/step-dedupe\.ts"/.test(code),
      "report/index.ts does not import stepsNotYetStored from _shared/step-dedupe.ts");
  });

  it("reads the stored hashes of this mission, filtered by payload->>local_hash", () => {
    const { block } = stepBlock();
    assert.match(block, /\.in\(\s*"payload->>local_hash"\s*,\s*hashes\s*\)/,
      "the steps block never asks the timeline which of this batch's events it already holds");
  });

  it("inserts only what the rule returned as fresh", () => {
    const { block } = stepBlock();
    assert.match(block, /stepsNotYetStored\(\s*batch\s*,\s*storedHashes\s*\)/);
    assert.match(block, /for\s*\(\s*const item of fresh\s*\)/,
      "the insert loop still walks the raw batch — a retried batch is stored twice");
  });
});
