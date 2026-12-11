/**
 * A PASS SAYS WHERE IT WAS CHECKED.
 *
 * The verdict behind a mission is decided on the company's own Mac; the cloud
 * records it and marks the ledger head `head_authenticated: false`
 * (_shared/verdict-write.ts). A green PASS with nothing beside it read as
 * "SessionTwin verified this". Founder's ruling 2026-09-23: an honest label.
 * And "N completed" on the overview is the worker's own status, not a grade.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DETAIL = readFileSync(join(ROOT, "src/components/os/views/MissionDetailView.jsx"), "utf8");
const OVERVIEW = readFileSync(join(ROOT, "src/components/os/views/OverviewView.jsx"), "utf8");

describe("where a PASS was checked", () => {
  it("the caption names the company's Mac and says the cloud does not re-run it", () => {
    assert.match(DETAIL, /export const PASS_WHERE_CHECKED = "checked on this company's machine — SessionTwin records the result, it does not re-run it";/);
  });
  it("both places that draw the verdict pill draw the caption beside a PASS", () => {
    const uses = DETAIL.match(/vState === "PASS" && <small className="verdict-where"> \{PASS_WHERE_CHECKED\}<\/small>/g) || [];
    assert.equal(uses.length, 2, "a verdict pill lost its caption");
  });
});

describe("the worker's own status is not a grade", () => {
  it("the overview tile says marked done, not completed", () => {
    assert.match(OVERVIEW, /\$\{completedM\} marked done`/);
    assert.doesNotMatch(OVERVIEW, /\$\{completedM\} completed`/);
  });
});
