// The working docs (STATE.md, NEXT.md, ENGINEERING.md, CLAUDE.md, ci.yml) went
// stale in four specific, documented ways on 2026-08-01: they claimed the Twin
// decider was not built (it shipped), that the fencing token had no production
// call site (F1 wired it), that http_readback was unimplemented (22a8853), and
// they cited a checkout path that no longer exists. STRATEGY.md then QUOTED one
// of those stale sentences as evidence about the live repository — a stale doc
// is a live input to someone's model. These guards pin each claim's removal.
//
// Idiom follows test/claims.test.js: strike-through spans are corrections and
// do not count as claims; prose wraps, so everything is matched after
// whitespace normalization; and wherever possible the guard is a PARITY check
// against the tree (doc claim ⟺ code state), not a pin on a sentence.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { droppedFromPublicTree } from "./helpers/public-tree.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A ~~struck~~ span is a correction, not a claim. Strip those, then collapse
 *  whitespace so a line wrap cannot hide a sentence from a regex. */
function claims(file) {
  const raw = readFileSync(join(ROOT, file), "utf8");
  return raw.replace(/~~[\s\S]*?~~/g, " ").replace(/\s+/g, " ");
}
/** Same stripping, but line-scoped — for table-row assertions. */
function claimLines(file) {
  return readFileSync(join(ROOT, file), "utf8")
    .replace(/~~[\s\S]*?~~/g, " ")
    .split("\n");
}

describe("the working docs do not contradict the tree", () => {
  test("ENGINEERING.md's Twin row cannot say the decider is unbuilt while src/twin.js exists", () => {
    // Parity, not prose-pinning: the precondition is the code.
    assert.ok(readFileSync(join(ROOT, "src", "twin.js"), "utf8").length > 500,
      "src/twin.js is the premise of this guard and must exist");
    const rows = claimLines("ENGINEERING.md").filter((l) => /^\|\s*Twin\s*\|/.test(l));
    assert.ok(rows.length >= 1, "the build-status table must still have a Twin row");
    for (const row of rows) {
      assert.ok(!/not built|unbuilt|no decider/i.test(row),
        `the Twin row claims the decider is unbuilt while src/twin.js ships it: ${row.trim()}`);
    }
  });

  test("no doc claims the fencing token lacks a production call site while the wiring exists", async (t) => {
    // The premise: the F1 wiring is present in the tree this suite runs against.
    const wired = ["src/supervise.js", "src/log.js", "src/participant.js", "bin/stwin.js"]
      .filter((f) => existsSync(join(ROOT, f)) &&
        /STWIN_FENCING_TOKEN/.test(readFileSync(join(ROOT, f), "utf8")));
    assert.ok(wired.length >= 2,
      `the fencing wiring must exist for this guard's premise (found in: ${wired.join(", ") || "nowhere"})`);
    for (const file of ["STATE.md", "NEXT.md", "CLAUDE.md"]) await t.test(file, (st) => {
      const notMeasured = droppedFromPublicTree(file);
      if (notMeasured) return st.skip(notMeasured);
      const doc = claims(file);
      // "only its own tests", "only in its own tests", "just their own tests",
      // "nothing but its own test" — the first version of this guard required
      // the no-preposition form and a reworded restatement walked past it (M7).
      const ONLY_TESTS = "(only|just|nothing but)[^|.]{0,30}own tests?";
      assert.ok(
        !/no production call site[^|.]{0,160}token/i.test(doc) &&
        !new RegExp(`token[^|.]{0,160}(no production call site|presented by no production|${ONLY_TESTS})`, "i").test(doc) &&
        !new RegExp(`fencing[^|.]{0,160}${ONLY_TESTS}`, "i").test(doc),
        `${file} still claims the fencing token has no production call site; ` +
        `the wiring lives in ${wired.join(", ")}`);
    });
  });

  test("NEXT.md cannot present http_readback as unimplemented while effects.js resolves it", (t) => {
    assert.match(readFileSync(join(ROOT, "src", "effects.js"), "utf8"),
      /case "http_readback"/, "the probe implementation is the premise of this guard");
    const notMeasured = droppedFromPublicTree("NEXT.md");
    if (notMeasured) return t.skip(notMeasured);
    const doc = claims("NEXT.md");
    assert.ok(
      !/http_readback[^.]{0,200}(returns|resolves?)[^.]{0,40}.?UNKNOWN/i.test(doc) &&
      !/http_readback[^.]{0,140}\bunimplemented\b/i.test(doc) &&
      !/http_readback[^.]{0,200}cannot do network/i.test(doc),
      "NEXT.md still describes http_readback as unimplemented");
  });

  test("NEXT.md does not send the next session to a checkout that no longer exists", (t) => {
    const notMeasured = droppedFromPublicTree("NEXT.md");
    if (notMeasured) return t.skip(notMeasured);
    assert.ok(!/Downloads\/files\/stwin/.test(claims("NEXT.md")),
      "NEXT.md still cites the dead ~/Downloads checkout as the working copy");
  });

  test("no doc still says a live model has never been run, now that one has", async (t) => {
    // Added 2026-08-02, the day it stopped being true. STATE.md's headline
    // section carried this sentence for the whole life of the project; the
    // moment it became false is the moment the doc starts costing something,
    // because it is the sentence every planning decision was built on.
    for (const file of ["STATE.md", "NEXT.md"]) await t.test(file, (st) => {
      const notMeasured = droppedFromPublicTree(file);
      if (notMeasured) return st.skip(notMeasured);
      const doc = claims(file);
      assert.ok(
        !/[Nn]o run against a live model has (ever )?happened/.test(doc) &&
        !/never (been )?run against a live model/i.test(doc),
        `${file} still claims no live-model run has happened; one ran on 2026-08-02 ` +
        `(12 launches, ABANDONED — recorded in STATE.md)`);
    });
  });

  test("ci.yml does not describe P1 as currently failing for privacy — the claim STRATEGY.md once quoted as live evidence", () => {
    const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8")
      .replace(/\s+/g, " ");
    assert.ok(!/fails while the repository is private/i.test(ci),
      "ci.yml again claims, in the present tense, that the repo is private");
  });
});
