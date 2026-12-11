/**
 * A runtime gate arrived as one welded sentence — verb, JSON blob, reason,
 * deadline and decision id in a single title. On a queue of four they were
 * shape-identical, so the only parts that differed (which command, which
 * reason) were the parts hardest to find.
 *
 * The split must be lossless: every fact still on the card, and anything the
 * parser does not recognise rendered exactly as it arrived.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decisionHeadline } from "../src/lib/decision-presentation.js";

const GATE =
  'shell.run on {"command":"graphify update . --no-cluster 2>&1 | tail -5"}'
  + " — intent was influenced by untrusted content effect: shell.run"
  + " if nobody answers: deny at 2026-08-23T20:53:45.454Z decision: dec_12bf4d7b";

describe("a gate is not a wall of text", () => {
  it("splits the welded title into the fields the card already has", () => {
    const h = decisionHeadline({ title: GATE });
    assert.equal(h.structured, true);
    assert.equal(h.action, "shell.run");
    assert.equal(h.target, "graphify update . --no-cluster 2>&1 | tail -5");
    assert.equal(h.mono, true);
    assert.equal(h.why, "intent was influenced by untrusted content");
    assert.equal(h.fallback, "deny at 2026-08-23T20:53:45.454Z");
    assert.equal(h.ref, "dec_12bf4d7b");
  });

  it("loses no fact — every part of the title is still reachable", () => {
    const h = decisionHeadline({ title: GATE });
    for (const fact of [h.action, h.target, h.why, h.fallback, h.ref]) {
      assert.ok(fact, "a field went missing");
      assert.ok(GATE.includes(fact.split(" at ")[0]), `${fact} was invented`);
    }
    assert.equal(h.title, GATE, "the original must survive for fallback rendering");
  });

  it("an unrecognised title is passed through untouched, never mangled", () => {
    const plain = "A mission has been running for 64 minutes without a check-in.";
    const h = decisionHeadline({ title: plain });
    assert.equal(h.structured, false);
    assert.equal(h.title, plain);
    assert.equal(h.target, undefined);
  });

  it("a malformed blob degrades to the raw title rather than half a card", () => {
    const broken = "shell.run on {not json} — something happened";
    assert.equal(decisionHeadline({ title: broken }).structured, false);
  });

  it("a non-command target is not dressed up as mono", () => {
    const h = decisionHeadline({ title: 'file.write on {"path":"/tmp/x"} — needs review' });
    assert.equal(h.structured, true);
    assert.equal(h.target, "/tmp/x");
    assert.equal(h.mono, false);
  });

  it("empty and missing titles do not throw", () => {
    assert.equal(decisionHeadline({}).structured, false);
    assert.equal(decisionHeadline(null).structured, false);
  });
});
