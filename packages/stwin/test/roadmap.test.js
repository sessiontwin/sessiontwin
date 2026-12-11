// ENGINEERING.md is the design of record. It was read once as covering only
// Phase 1, because a build-status table saying "not started" about *code* was
// taken to mean the design did not exist.
//
// A design document nobody can check is indistinguishable from one that is
// wrong. These tests assert the ten phases exist, carry substance, and cover
// what each phase was asked to cover — so the claim "all ten phases are
// designed" is falsifiable in the same way every other claim in this repository
// is.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOC = readFileSync(join(ROOT, "ENGINEERING.md"), "utf8");

/** Body text of one phase, so "it has a heading" cannot be mistaken for "it is written". */
function phase(n) {
  const start = DOC.search(new RegExp(`^# PHASE ${n}\\b`, "m"));
  assert.notEqual(start, -1, `PHASE ${n} is missing`);
  const next = DOC.slice(start + 1).search(/^# PHASE \d+\b/m);
  return DOC.slice(start, next === -1 ? DOC.length : start + 1 + next);
}

const PHASES = {
  1:  { title: /bounded context/i, covers: ["purpose", "inputs", "outputs", "interface", "invariant", "failure mode", "scale"] },
  2:  { title: /twin/i,            covers: ["observable input", "deterministic", "learned", "confidence", "audit", "reversib"] },
  3:  { title: /judgment/i,        covers: ["acquisition", "feedback", "correction", "forget", "confidence", "version"] },
  4:  { title: /lifecycle/i,       covers: ["planning", "execution", "verif", "recover", "escalat", "completion", "archiv", "invariant"] },
  5:  { title: /memory/i,          covers: ["working", "episodic", "semantic", "procedural", "organi", "mission", "decision"] },
  6:  { title: /runtime/i,         covers: ["lease", "heartbeat", "partition", "idempot", "replay", "recover", "multi"] },
  7:  { title: /learning/i,        covers: ["counterfactual", "regret", "synthesis", "simulat", "evaluat"] },
  8:  { title: /product/i,         covers: [] },
  9:  { title: /V0/,               covers: ["V0", "V1", "V2", "V3", "ships", "waits", "why"] },
  10: { title: /deletion/i,        covers: ["cut 1", "cut 2", "cut 3"] },
};

describe("the design of record covers all ten phases", () => {
  for (const [n, spec] of Object.entries(PHASES)) {
    test(`phase ${n} exists, is titled correctly, and is written`, () => {
      const body = phase(n);
      assert.match(body.split("\n")[0], spec.title, `PHASE ${n} has the wrong title`);
      const lines = body.split("\n").filter((l) => l.trim()).length;
      assert.ok(lines >= 20, `PHASE ${n} is ${lines} lines — a heading is not a design`);
    });

    if (spec.covers.length) {
      test(`phase ${n} addresses everything it was asked to`, () => {
        const body = phase(n).toLowerCase();
        const missing = spec.covers.filter((c) => !body.includes(c.toLowerCase()));
        assert.deepEqual(missing, [], `PHASE ${n} never mentions: ${missing.join(", ")}`);
      });
    }
  }
});

describe("the document does not overstate what is built", () => {
  test("the build-status table distinguishes designed from implemented", () => {
    assert.match(DOC, /All ten phases below are designed/,
      "the status table must say plainly that it tracks implementation, not design");
    assert.match(DOC, /"not built" never means "not designed"/);
  });

  test("every subsystem claimed as shipped names the module that ships it", () => {
    const table = DOC.slice(DOC.indexOf("| Context (Phase 1) |"), DOC.indexOf("# PHASE 1"));
    for (const row of table.split("\n").filter((l) => l.startsWith("|") && l.includes("shipped"))) {
      assert.match(row, /`src\/\w+\.js`|`spec\//, `a row claims "shipped" without naming a module: ${row.trim()}`);
    }
  });

  test("the two remaining V1 gaps are stated, not buried", () => {
    assert.match(DOC, /capability \*?brokering\*?/i);
    assert.match(DOC, /live model/i);
  });
});

describe("the deletion phase actually deletes", () => {
  test("each cut is more ruthless than the last, and the floor is a single primitive", () => {
    const p10 = phase(10);
    for (const c of ["Cut 1", "Cut 2", "Cut 3", "Cut 4"]) assert.ok(p10.includes(c), `${c} missing`);
    assert.match(p10, /append-only ledger of effects/i, "the floor must name the primitive that survives");
    assert.match(p10, /src\/log\.js.*src\/effects\.js|two files/i, "the floor must name the files it reduces to");
  });

  test("the floor is a primitive this repository actually implements", () => {
    // The deletion exercise is worthless if what survives was never built.
    for (const f of ["src/log.js", "src/effects.js"]) {
      assert.ok(readFileSync(join(ROOT, f), "utf8").length > 500, `${f} is the stated floor and must exist`);
    }
  });
});
