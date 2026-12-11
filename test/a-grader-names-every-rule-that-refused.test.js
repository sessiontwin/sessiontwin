/**
 * A grader that refuses a document names every rule that refused it.
 *
 * `checkAll` (src/lib/writer-standard.js) decides W2, W3, W4, W5 and AD (a
 * spelled-out e-mail address, QA-12). `ok` is the AND of all five. Every
 * department grader — the ones `bin/generate-department.js` emits and the
 * hand-written content, marketing and sales graders — printed its failure
 * reasons from a hard-coded `["W2", "W3", "W4", "W5"]`. So a document refused
 * ONLY for a spelled address failed with four lines that all said it passed:
 * the reader was told "no" and handed no reason (QA FIXES follow-up,
 * 2026-11-15).
 *
 *   1. a document refused only by AD: the rule set checkAll decides is read
 *      from checkAll itself, so a sixth rule added later is held here too
 *   2. every reason list printed for checkAll, in the generator's template
 *      and in every checked-in grader, names every rule checkAll decides —
 *      and the AD line it prints carries the spelled address
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkAll } from "../src/lib/writer-standard.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SPELLED = "dana dot whitfield at example dot com";

function refusedOnlyByAd() {
  const dir = mkdtempSync(join(tmpdir(), "grader-reasons-"));
  try {
    const base = readFileSync(join(ROOT, "test/fixtures/content-compliant-sample.md"), "utf8");
    const path = join(dir, "doc.md");
    writeFileSync(path, `${base}\nQuestions go to ${SPELLED}.\n`);
    return checkAll(path, ROOT);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/* The keys of checkAll's result that are decided rules: an object with a boolean `ok`. */
function decidedRules(r) {
  return Object.keys(r).filter((k) => r[k] && typeof r[k] === "object" && typeof r[k].ok === "boolean");
}

/* Every `[ "W2", … ].map((k) => …)` reason list in a file, as arrays of names. */
const REASON_LIST = /\[((?:\s*"[A-Z][A-Z0-9]*"\s*,?)+)\]\.map\(\(k\)\s*=>/g;
function reasonLists(src) {
  return [...src.matchAll(REASON_LIST)].map((m) => [...m[1].matchAll(/"([A-Z][A-Z0-9]*)"/g)].map((x) => x[1]));
}

const FILES = [
  "bin/generate-department.js",
  ...readdirSync(join(ROOT, "test")).filter((f) => f.endsWith(".test.js")).map((f) => `test/${f}`),
].filter((f) => reasonLists(readFileSync(join(ROOT, f), "utf8")).length > 0);

describe("a grader that refuses a document names every rule that refused it", () => {
  const r = refusedOnlyByAd();
  const decided = decidedRules(r);

  it("1. HARNESS: the plant is refused by AD and by nothing else", () => {
    assert.ok(decided.includes("AD"), `checkAll no longer decides AD: ${decided.join(", ")}`);
    assert.equal(r.ok, false, "a spelled-out address passed the standard");
    assert.deepEqual(decided.filter((k) => !r[k].ok), ["AD"]);
  });

  it("2. every reason list printed for checkAll names every rule it decides", () => {
    assert.ok(FILES.includes("bin/generate-department.js"), "HARNESS: the generator's reason list was not found");
    assert.ok(FILES.length >= 16, `HARNESS: found only ${FILES.length} files with a reason list`);
    const short = [];
    for (const f of FILES) {
      for (const list of reasonLists(readFileSync(join(ROOT, f), "utf8"))) {
        const missing = decided.filter((k) => !list.includes(k));
        if (missing.length) short.push(`${f}: [${list.join(", ")}] omits ${missing.join(", ")}`);
        const printed = list.filter((k) => r[k]).map((k) => `  ${k}: ${r[k].detail}`).join("\n");
        if (!missing.length) assert.match(printed, new RegExp(`AD: .*${SPELLED}`), `${f}: the AD line does not carry the address`);
      }
    }
    assert.deepEqual(short, [], "a grader that fails on a rule it does not print hands the reader a no with no reason");
  });
});
