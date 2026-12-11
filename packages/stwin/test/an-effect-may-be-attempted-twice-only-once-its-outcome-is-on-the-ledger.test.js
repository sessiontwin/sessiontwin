// An identity names one effect, and one effect may be attempted twice — but
// only once its outcome is written down. `reattemptable()` (src/effects.js)
// and `isRepeatable()` (src/adapters.js) are the two halves of that answer,
// and `fold()`'s EffectProposed case (src/state.js) is where a "yes" from
// `reattemptable` actually does something: it is what stops a second attempt
// from landing on a record still wearing the first attempt's evidence.
//
// Measured on a live governed mission 2026-08-02 — commit 93c2add: `npm test`
// STARTED, exited 1 for a missing dependency, `npm install` fixed it, and the
// identical `npm test` was refused for the rest of the mission because its
// identity was still "spoken for". `git show 93c2add` has the full account.
//
// Every row below is built from a hand-written event array, not a live
// process — `fold()` is pure and total over `{type, payload, ts}` triples,
// and that is the cheapest way to pin a state-machine guard: no shell, no
// fixture repo, just the events a real ledger would have written.

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { fold } from "../src/state.js";
import { reattemptable } from "../src/effects.js";
import { isRepeatable } from "../src/adapters.js";

const ev = (type, payload) => ({ type, payload, ts: new Date().toISOString() });

describe("an effect may be attempted twice, only once its outcome is on the ledger", () => {
  // (1) test.run: proposed -> started -> resolved COMMITTED, then proposed again.
  //
  // The evidence assertion is the row's whole point. `reattemptable` answering
  // `true` is necessary but not sufficient — a fold that still overwrote the
  // record with attempt 1's `evidence` intact would pass every assertion here
  // except this one. `undefined`, not `null` and not the old value: the fold
  // spreads a fresh `p` (the second EffectProposed payload, which carries no
  // `evidence` field) over a brand-new object, it does not carry the field
  // forward from the folded record it is replacing.
  test("test.run settled COMMITTED: reattemptable, and the fold gives attempt 2 a clean record", () => {
    const before = [
      ev("EffectProposed", { id: "e1", kind: "test.run", target: { cmd: "npm test" } }),
      ev("EffectStarted", { id: "e1" }),
      ev("EffectResolved", { id: "e1", outcome: "COMMITTED", evidence: { ok: true } }),
    ];
    const settled = fold(before).effects.get("e1");
    assert.equal(settled.status, "COMMITTED");
    assert.equal(reattemptable(settled), true);

    const after = fold([
      ...before,
      ev("EffectProposed", { id: "e1", kind: "test.run", target: { cmd: "npm test" } }),
    ]).effects.get("e1");
    assert.equal(after.status, "PROPOSED");
    assert.equal(after.evidence, undefined,
      "attempt 2 must not wear attempt 1's evidence — this is the assertion the old fold failed");
  });

  // (2) test.run: proposed -> started, never resolved. Still in flight — the
  // 5-c guard, unweakened. The second proposal must not touch the record at
  // all: status stays STARTED, not merely "not PROPOSED".
  test("test.run STARTED with no resolve: not reattemptable, fold refuses to move it", () => {
    const before = [
      ev("EffectProposed", { id: "e2", kind: "test.run", target: { cmd: "npm test" } }),
      ev("EffectStarted", { id: "e2" }),
    ];
    const started = fold(before).effects.get("e2");
    assert.equal(started.status, "STARTED");
    assert.equal(reattemptable(started), false);

    const after = fold([
      ...before,
      ev("EffectProposed", { id: "e2", kind: "test.run", target: { cmd: "npm test" } }),
    ]).effects.get("e2");
    assert.equal(after.status, "STARTED", "a second proposal while attempt 1 is in flight must not move the record");
  });

  // (3) vcs.commit: resolved COMMITTED, proposed again. Settled, but the kind
  // itself is not repeatable — a second commit under one identity is a second
  // thing that happened to the world, not a second attempt at the first.
  test("vcs.commit settled COMMITTED: not reattemptable, kind is not repeatable", () => {
    const before = [
      ev("EffectProposed", { id: "e3", kind: "vcs.commit", target: {} }),
      ev("EffectStarted", { id: "e3" }),
      ev("EffectResolved", { id: "e3", outcome: "COMMITTED", evidence: { sha: "abc" } }),
    ];
    const settled = fold(before).effects.get("e3");
    assert.equal(reattemptable(settled), false);
    assert.equal(isRepeatable("vcs.commit"), false);

    const after = fold([
      ...before,
      ev("EffectProposed", { id: "e3", kind: "vcs.commit", target: {} }),
    ]).effects.get("e3");
    assert.equal(after.status, "COMMITTED", "a settled non-repeatable kind must stay exactly as the ledger left it");
    assert.equal(after.evidence.sha, "abc");
  });

  // (4) build.run: resolved FAILED, proposed again. Settled AND repeatable —
  // re-running a build re-derives the same artifact rather than producing a
  // second one (src/adapters.js's own note on `build.run`).
  test("build.run settled FAILED: reattemptable, fold gives attempt 2 a clean record", () => {
    const before = [
      ev("EffectProposed", { id: "e4", kind: "build.run", target: { artifact: "dist/out" } }),
      ev("EffectStarted", { id: "e4" }),
      ev("EffectResolved", { id: "e4", outcome: "FAILED", evidence: { reason: "compile error" } }),
    ];
    const settled = fold(before).effects.get("e4");
    assert.equal(reattemptable(settled), true);

    const after = fold([
      ...before,
      ev("EffectProposed", { id: "e4", kind: "build.run", target: { artifact: "dist/out" } }),
    ]).effects.get("e4");
    assert.equal(after.status, "PROPOSED");
    assert.equal(after.evidence, undefined);
  });

  // (5) test.run named by a DecisionQueued (DEFERRED: waiting on a human).
  // Repeatable kind, but not settled — the ledger has not asked the world
  // anything yet, so a second proposal is still a double execution risk, not
  // a next attempt.
  test("test.run DEFERRED (a human is being asked): not reattemptable", () => {
    const before = [
      ev("EffectProposed", { id: "e5", kind: "test.run", target: { cmd: "npm test" } }),
      ev("DecisionQueued", { id: "d1", effectId: "e5", question: "may this run?" }),
    ];
    const deferred = fold(before).effects.get("e5");
    assert.equal(deferred.status, "DEFERRED");
    assert.equal(reattemptable(deferred), false);

    const after = fold([
      ...before,
      ev("EffectProposed", { id: "e5", kind: "test.run", target: { cmd: "npm test" } }),
    ]).effects.get("e5");
    assert.equal(after.status, "DEFERRED", "a second proposal while a human is being asked must not move the record");
  });

  // (6) build.run resolved UNKNOWN, proposed again. Repeatable kind, resolved
  // — but UNKNOWN is not on the allowlist. An unresolved ambiguity quarantines
  // the mission, and is precisely the record a new attempt must not overwrite.
  test("build.run settled UNKNOWN: not reattemptable, even though the kind is repeatable", () => {
    const before = [
      ev("EffectProposed", { id: "e6", kind: "build.run", target: { artifact: "dist/out" } }),
      ev("EffectStarted", { id: "e6" }),
      ev("EffectResolved", { id: "e6", outcome: "UNKNOWN", evidence: null }),
    ];
    const settled = fold(before).effects.get("e6");
    assert.equal(settled.status, "UNKNOWN");
    assert.equal(isRepeatable("build.run"), true, "the kind is repeatable — UNKNOWN alone must be what refuses this");
    assert.equal(reattemptable(settled), false);

    const after = fold([
      ...before,
      ev("EffectProposed", { id: "e6", kind: "build.run", target: { artifact: "dist/out" } }),
    ]).effects.get("e6");
    assert.equal(after.status, "UNKNOWN", "an unresolved ambiguity must not be overwritten by a fresh proposal");
  });

  // (7) `isRepeatable` reads through `adapterFor`, never `ADAPTERS[kind]`
  // directly — so a participant-chosen kind that happens to spell an
  // `Object.prototype` member does not answer here either. Same discipline as
  // `adapterFor`'s own doc comment; this pins it from the repeatability side.
  test("isRepeatable refuses Object.prototype spellings, same as adapterFor", () => {
    assert.equal(isRepeatable("constructor"), false);
    assert.equal(isRepeatable("__proto__"), false);
  });
});
