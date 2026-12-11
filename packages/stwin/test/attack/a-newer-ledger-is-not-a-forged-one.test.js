// An upgrade must not be reported as an attack.
//
// Found 2026-08-21 by audit. A record is `{seq, ts, actor, type, prev, hash}`
// plus payload, and the hash covers all of it — so a field can never be added to
// a record after the fact without breaking every hash ever written. That part is
// inherent and correct. What was not correct is what this build SAID when it met
// a ledger from a different version.
//
// Reproduced then: take a valid ledger, add one field the way a future writer
// would, re-chain it correctly with `hashEvent(prev, core)`, and ask this build:
//
//     { ok: false, seq: 2, reason: "payload tampered" }
//
// Identical, to the word, to a forgery. An operator who upgraded — or rolled
// back — would be told the evidence chain the user is asked to trust had been
// attacked. Alarming, wrong, and it points at the wrong fix.
//
// The marker lives in `head.json`, outside the chain, and is read before the
// chain is walked.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Log, LEDGER_FORMAT, hashEvent, GENESIS } from "../../src/log.js";
import { scratch } from "../helpers/scratch.js";

function ledger(events = ["MissionStarted", "EffectProposed", "MissionCompleted"]) {
  const dir = scratch("stwin-format-");
  const log = new Log(dir);
  for (const type of events) log.append({ type, note: `real ${type}` });
  return { dir, head: join(dir, "head.json"), events: join(dir, "events.jsonl") };
}

/** Rewrite head.json's format marker, leaving everything else exactly as it was. */
function stampFormat(headPath, format) {
  const meta = JSON.parse(readFileSync(headPath, "utf8"));
  writeFileSync(headPath, JSON.stringify({ ...meta, format }));
}

describe("a newer ledger is not a forged one", () => {
  test("a ledger this build wrote carries the marker", () => {
    const { head } = ledger();

    assert.equal(JSON.parse(readFileSync(head, "utf8")).format, LEDGER_FORMAT);
  });

  test("a healthy ledger still verifies, marker and all", () => {
    const { dir } = ledger();

    assert.equal(new Log(dir).verifyChain().ok, true);
  });

  test("a ledger from a NEWER build is named as a version difference", () => {
    const { dir, head } = ledger();
    stampFormat(head, LEDGER_FORMAT + 1);

    const v = new Log(dir).verifyChain();

    assert.equal(v.ok, false);
    assert.equal(v.format, LEDGER_FORMAT + 1);
    assert.equal(v.understands, LEDGER_FORMAT);
    assert.match(v.reason, /newer version of the runtime/);
    assert.match(v.reason, /NOT tampering/);
    // The whole point. If this word can appear here, the fix did nothing.
    assert.doesNotMatch(v.reason, /tampered/);
  });

  test("the newer-format verdict does not accuse, even when records really did change", () => {
    // The realistic upgrade: a future writer adds a field AND re-chains
    // correctly. Before the marker this was verbatim "payload tampered".
    const { dir, head, events } = ledger();
    const recs = readFileSync(events, "utf8").trim().split("\n").map((l) => JSON.parse(l));

    recs[1].actor_kind = "supervisor";              // the hypothetical v2 field
    let prev = GENESIS;
    for (const r of recs) {
      const { prev: _p, hash: _h, ...core } = r;
      r.prev = prev;
      r.hash = hashEvent(prev, core);
      prev = r.hash;
    }
    writeFileSync(events, recs.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const meta = JSON.parse(readFileSync(head, "utf8"));
    writeFileSync(head, JSON.stringify({ ...meta, hash: prev, format: LEDGER_FORMAT + 1 }));

    const v = new Log(dir).verifyChain();

    assert.equal(v.ok, false);
    assert.doesNotMatch(v.reason, /tampered/, "an upgrade must never read as an attack");
    assert.match(v.reason, /upgrade to read it/);
  });

  // ── the marker must not become a way to silence the chain check ─────────────

  test("an OLDER marker is still fully verified, not waved through", () => {
    const { dir, head, events } = ledger();
    stampFormat(head, 1);

    // Genuine tampering, under a marker this build understands.
    const raw = readFileSync(events, "utf8");
    writeFileSync(events, raw.replace("real EffectProposed", "real EffectFORGED!"));

    const v = new Log(dir).verifyChain();

    assert.equal(v.ok, false);
    assert.match(v.reason, /tampered/, "a known format must still be checked to the byte");
  });

  test("a junk marker does not become a free pass", () => {
    for (const junk of [0, -3, "99", 1.5, null, {}]) {
      const { dir, head, events } = ledger();
      const meta = JSON.parse(readFileSync(head, "utf8"));
      writeFileSync(head, JSON.stringify({ ...meta, format: junk }));
      writeFileSync(
        events,
        readFileSync(events, "utf8").replace("real EffectProposed", "real EffectFORGED!"),
      );

      const v = new Log(dir).verifyChain();
      assert.equal(v.ok, false, `format ${JSON.stringify(junk)} must not verify a forged ledger`);
      assert.match(
        v.reason, /tampered/,
        `format ${JSON.stringify(junk)} is not a version, so the chain check must give the verdict`,
      );
    }
  });

  test("a ledger with no marker at all is read as format 1, not as suspect", () => {
    const { dir, head } = ledger();
    const { format, ...withoutMarker } = JSON.parse(readFileSync(head, "utf8"));
    writeFileSync(head, JSON.stringify(withoutMarker));

    // Every ledger on every machine that predates the marker looks like this.
    assert.equal(new Log(dir).verifyChain().ok, true);
  });
});
