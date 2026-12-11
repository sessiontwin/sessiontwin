/**
 * THE FIRST SCREEN AFTER SIGNUP SAID "THE MANAGEMENT LAYER LAST RAN NULL".
 *
 * `managementLine` speaks four states — `never`, `no_objectives`, `stale`,
 * live — and the live plane could only ever produce two of them:
 *
 *     let state = "stale";
 *     if (ageMs != null && ageMs <= STALE_MS) state = "live";
 *
 * With `last_tick_at` NULL — every brand-new workspace, by definition, because
 * the clock has not fired yet — `lastMs` is NaN, `ageMs` is null, and the
 * payload is `{state:"stale", last_tick_at:null, age_ms:null}`. OverviewView
 * hands that straight to `managementLine`, `ago(null)` returns null, and a
 * template literal renders it as the four-letter word:
 *
 *     "The management layer last ran null"
 *     "…so 0 open objectives have been waiting."
 *
 * The second sentence is worse than the first. It is not a rendering accident,
 * it is a claim about work being kept waiting, made about work that does not
 * exist, on the first screen a stranger sees. "Empty, Blocked and Unknown all
 * beat a beautiful lie" — this was none of the three.
 *
 * BOTH HALVES. The producer says `never` when no tick has ever landed, and
 * `no_objectives` when the company has also stated nothing — the two branches
 * that were already written, already exported, and unreachable. And the
 * presenter no longer builds a label out of an age the payload does not carry,
 * so no future producer can print that word either.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { managementLine } from "../src/lib/super-agent-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const codeOf = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** The management block of the `os` action, bounded by its own statements. */
function managementBlock() {
  const src = read("supabase/functions/workspace/index.ts");
  const at = src.indexOf("const STALE_MS = 1_800_000;");
  assert.ok(at > 0, "HARNESS: the management block was not found");
  const end = src.indexOf("const management = {", at);
  assert.ok(end > at, "HARNESS: could not bound the management block");
  return codeOf(src.slice(at, end));
}

describe("THE DEFECT — a brand-new company, before any tick", () => {
  it("no label is ever built from an age that is not there", () => {
    for (const state of ["stale", "live", "anything-else"]) {
      const line = managementLine({ state, last_tick_at: null, age_ms: null, live_objectives: 0 });
      assert.doesNotMatch(line.label, /null/, `${state} rendered the word null`);
      assert.doesNotMatch(line.detail, /\bnull\b/, `${state} rendered the word null in its detail`);
      assert.doesNotMatch(line.label, /undefined/);
    }
  });

  it("and the producer says `never` rather than `stale` when nothing has ticked", () => {
    assert.match(
      managementBlock(),
      /else if \(!row\.last_tick_at\) state = "never";/,
      "a NULL last_tick_at is still reported as a stale clock with no age",
    );
  });

  it("with nothing stated, it says there is nothing to manage", () => {
    assert.match(
      managementBlock(),
      /state === "never" && liveObjectives === 0/,
      "a founder who has asked for nothing is warned that nothing has run",
    );
    const line = managementLine({ state: "no_objectives", last_tick_at: null, age_ms: null, live_objectives: 0 });
    assert.equal(line.tone, "idle");
    assert.match(line.detail, /not evidence/i, "it must claim neither running nor dead");
  });

  it("`never` with real objectives is still a warning, and names the clock", () => {
    const line = managementLine({ state: "never", last_tick_at: null, age_ms: null, live_objectives: 2 });
    assert.equal(line.tone, "warn");
    assert.match(line.label, /never run/);
    assert.doesNotMatch(line.label, /null/);
    assert.match(line.detail, /2 open objectives/);
  });
});

describe("the sentences that were right stay right", () => {
  it("a live clock reports how long ago it ran", () => {
    const line = managementLine({ state: "live", last_tick_at: "x", age_ms: 3 * 60_000, live_objectives: 1 });
    assert.equal(line.tone, "ok");
    assert.match(line.label, /3 minutes ago/);
    assert.match(line.detail, /1 open objective under management/);
  });

  it("a genuinely stale clock still says so, with its age", () => {
    const line = managementLine({ state: "stale", last_tick_at: "x", age_ms: 3 * 3600_000, live_objectives: 2 });
    assert.equal(line.tone, "warn");
    assert.match(line.label, /last ran 3 hours ago/);
    assert.equal(line.blocked_on_ops, true);
    assert.match(line.detail, /2 open objectives have been waiting/);
  });

  it("no management block at all is UNKNOWN, not idle", () => {
    const line = managementLine(null);
    assert.equal(line.tone, "unknown");
    assert.match(line.label, /UNKNOWN/);
  });

  it("a live clock over an empty company still reports itself live", () => {
    // `no_objectives` is chosen only when the clock has ALSO never run, so a
    // working scheduler is never hidden behind "nothing to manage".
    const block = managementBlock();
    assert.match(block, /if \(ageMs != null && ageMs <= STALE_MS\) state = "live";/);
    const at = block.indexOf('state = "live"');
    const noObj = block.indexOf('state = "no_objectives"');
    assert.ok(at < noObj, "the live check must be decided before the empty-company one");
  });
});
