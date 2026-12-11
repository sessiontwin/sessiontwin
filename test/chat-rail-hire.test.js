/**
 * Q6 — ChatRail hire chip + honest founder_query miss.
 *
 * Hire opens the existing door (onOpenHire). A missing query action is named
 * as a control-plane gap — never dressed as a finished instruct chain.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseObjectiveFromChat } from "../src/lib/founder-home.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("Q6 — ChatRail hire chip", () => {
  it("exposes an onOpenHire chip and never claims Chain complete", () => {
    const src = read("src/components/os/ChatRail.jsx");
    assert.match(src, /onOpenHire/);
    assert.match(src, /onOpenHire\?\.\("engineering"\)/);
    assert.match(src, />\s*Hire …\s*</);
    assert.doesNotMatch(src, /Chain complete/);
    assert.doesNotMatch(src, /hireAgent/);
    assert.doesNotMatch(
      src,
      /Hired ·|hire complete|joined the team/i,
      "must not fake a completed hire in the transcript",
    );
  });

  /* Audit F18 (2026-09-29): this block pinned "query door is not on this
   * control plane" and `status === 404` by source regex as the honest 404
   * fallback. The check was dead (`res` is the parsed body) and the sentence
   * was shown for EVERY failure, a 503 or a timeout included. Which failure
   * gets which sentence is now driven, not grepped, by
   * test/a-failed-query-is-not-a-missing-door.test.js. */
  it("asks founder_query for a plain question — never invents Chain complete", () => {
    const src = read("src/components/os/ChatRail.jsx");
    assert.match(src, /fetchFounderQuery/);
    assert.doesNotMatch(src, /Chain complete/);
  });

  it("keeps Objective: / יעד: / Achieve: on createObjective", () => {
    const src = read("src/components/os/ChatRail.jsx");
    assert.match(src, /parseObjectiveFromChat/);
    assert.match(src, /createObjective/);
    assert.deepEqual(parseObjectiveFromChat("Objective: ship billing"), {
      statement: "ship billing",
      target: null,
    });
    assert.deepEqual(parseObjectiveFromChat("Achieve: close the loop"), {
      statement: "close the loop",
      target: null,
    });
    assert.deepEqual(parseObjectiveFromChat("יעד: לשלוח את התיקון"), {
      statement: "לשלוח את התיקון",
      target: null,
    });
  });
});
