/**
 * THE VERDICT VOCABULARY CANNOT DRIFT QUIETLY.
 *
 * `lib/brief-narrative.js`'s `VERDICT_ENUM` is a hand-copy of
 * `stwin/src/verifiers/index.js`'s `VERDICTS` — hand-copied, not imported,
 * because `stwin`'s package `exports` map does not publish a `./verifiers`
 * subpath, and the vendored copy in `morning/vendor/` is a tarball snapshot
 * that this same suite already knows can be stale (`vendor:check`'s digest
 * drift). `ledger.js:387-388` hand-copies the identical enum for the
 * identical reason.
 *
 * A hand-copy with no test watching it is exactly how today's defect
 * happened: `VERDICT_WORDS` fell two words behind the real vocabulary in a
 * single day, silently, because nothing would go red when the upstream
 * vocabulary was widened out from under it. This file is that watcher. It
 * does not import `stwin/src/verifiers/index.js` (the `exports` map would
 * refuse it anyway) — it reads the file as TEXT, from the live monorepo
 * checkout this package develops inside, and re-derives the array the same
 * way a careful human reviewer would: by reading the source.
 *
 * If `stwin/src/verifiers/index.js` is not beside morning, this file has
 * nothing to compare against. It used to skip quietly then, which is a drift
 * check that ceases to exist on every machine without the sibling. It now
 * follows test/helpers/sibling.mjs: a HARNESS failure, or — only in a run that
 * declared MORNING_TEST_SIBLINGS=absent, like the CI — a skip naming the file.
 * (The packed tarball ships no tests, so it never runs this file.)
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { VERDICT_ENUM, VERDICT_STEMS, VERDICT_WORDS } from "../lib/brief-narrative.js";
import { stwinPath, stwinSkip } from "./helpers/sibling.mjs";

/* The live upstream list, in the stwin source beside morning. Absent, it is a
 * HARNESS failure — unless the run declared its siblings absent, and then a
 * skip that names it (test/helpers/sibling.mjs). */
const UPSTREAM = ["src", "verifiers", "index.js"];

function readUpstreamVerdicts() {
  const src = readFileSync(stwinPath(...UPSTREAM), "utf8");
  const m = src.match(/export const VERDICTS = Object\.freeze\(\[([^\]]+)\]\)/);
  assert.ok(m, "stwin/src/verifiers/index.js no longer defines VERDICTS the way this test expects to read it");
  return m[1].split(",").map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/^["']|["']$/g, ""));
}

describe("the verdict vocabulary cannot drift quietly", () => {
  it("mirrors the live upstream VERDICTS list", { skip: stwinSkip(...UPSTREAM) }, () => {
    const upstream = readUpstreamVerdicts();
    assert.deepEqual(
      [...VERDICT_ENUM],
      upstream,
      "VERDICT_ENUM in lib/brief-narrative.js has drifted from stwin/src/verifiers/index.js's VERDICTS — " +
        "update VERDICT_ENUM (and VERDICT_STEMS for the new word) to match, this is the exact silent drift " +
        "this test exists to catch",
    );
  });

  it("every enum verdict has a matching stem, so a new verdict cannot ship without a guard for it", () => {
    for (const word of VERDICT_ENUM) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(VERDICT_STEMS, word),
        `VERDICT_ENUM contains "${word}" but VERDICT_STEMS has no entry for it — a model could mint this word unguarded`,
      );
      assert.ok(VERDICT_WORDS.includes(word), `"${word}" is in VERDICT_ENUM but not exported in VERDICT_WORDS`);
    }
  });

  it("UNKNOWN is guarded prose, not a verdict — it must never appear in VERDICT_ENUM", () => {
    // decision-bridge.js's "UNKNOWN" is a fallback placeholder string, not
    // something a verifier ever hands back. If a future change makes UNKNOWN
    // a real verdict, it belongs in stwin's VERDICTS first, and this test's
    // sibling above will catch it landing here without that.
    assert.ok(!VERDICT_ENUM.includes("UNKNOWN"));
    assert.ok(VERDICT_WORDS.includes("UNKNOWN"), "UNKNOWN should still be guarded prose, just not a verdict");
  });
});
