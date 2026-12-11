/**
 * A verdict the ledger did not produce.
 *
 * THE DEFECT. `stwin report --json` is the evidence a completion travels on:
 * `morning` posts it to Mission Control, the cloud writes a Verdict from it, and
 * the OS renders that Verdict as verified. Everything it cited about the ledger
 * was two integers —
 *
 *     citations: { ledger_events: 24, last_seq: 24 }
 *
 * — a count and an index. Both are typeable. A hand-written
 * `{"schema":"stwin.report.v1","passed":true,"status":"completed"}` was, in the
 * protocol, indistinguishable from the real 2026-08-09 production runs. The
 * hash chain, the fencing token and the HMAC-signed head all existed and none of
 * them left the machine.
 *
 * THE DISTINGUISHING OBSERVABLE. `snap.citations.local_head`:
 *
 *     a report folded from a real ledger   an object whose `hash` is the tail
 *                                          event's own chain hash, `seq` its
 *                                          sequence, `chain_length` the number
 *                                          of events, `chain_ok` the result of
 *                                          re-hashing every one of them
 *     a report typed by hand               null — there is no chain to read a
 *                                          head from, and this function will not
 *                                          invent one
 *
 * `null` is the whole point of the shape. It is not `{hash: "", seq: 0}`, which
 * would be a head-shaped object that a consumer's `if (head)` accepts. Unknown
 * is not zero (CLAUDE.md rule 11), and an unbound report must not be able to
 * pass for a bound one by carrying a zeroed head.
 *
 * WHAT IT DOES NOT PROVE. The head is computed on the machine that wrote the
 * ledger. A client that forges the whole chain forges a head that agrees with
 * it. This is binding — a verdict now names a chain that can be re-read and
 * disagreed with — not attestation.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Log, GENESIS } from "../../src/log.js";
import { compileReportSnapshot, localLedgerHead, LOCAL_HEAD_SCHEMA } from "../../src/report-snapshot.js";
import { scratch } from "../helpers/scratch.js";

const KEY = "test-ledger-hmac-key-32b!";

/** A repo with a real, keyed `.stwin` ledger holding a small mission. */
function missionRepo(prefix = "stwin-head-", { hmacKey = KEY } = {}) {
  const repo = scratch(prefix);
  const dir = join(repo, ".stwin");
  const log = new Log(dir, { hmacKey });
  log.append("MissionCreated", {
    id: "m-head",
    goal: "bind the verdict to the ledger",
    contract: {},
    policy: {},
    budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 },
  });
  log.append("EffectProposed", { id: "e1", tool: "Edit", target: "src/x.js" });
  log.append("EffectResolved", { id: "e1", ok: true });
  log.append("VerificationVerdict", {
    verdict: "PASS",
    verifier: "cli://local",
    results: [{ id: "unittest", status: "PASS", detail: "24/24" }],
  });
  log.append("MissionPhaseChanged", { to: "COMPLETED" });
  return { repo, dir, log };
}

const eventsOf = (dir) =>
  readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

describe("a report cites the head the ledger actually produced", () => {
  it("the head is the tail event's own chain hash, and the chain is re-walked", () => {
    const { repo, dir, log } = missionRepo();
    const events = eventsOf(dir);
    const snap = compileReportSnapshot(events, { repo });
    const head = snap.citations.local_head;

    assert.ok(head, "a report folded from a real ledger must carry a head");
    assert.equal(head.schema, LOCAL_HEAD_SCHEMA);

    // Against the ledger itself, not against a re-derivation in this test.
    const meta = log.headMeta();
    const chain = log.verifyChain();
    assert.equal(chain.ok, true, `harness failure — the fixture ledger did not verify: ${chain.reason}`);
    assert.equal(head.hash, meta.hash, "the cited head is not the ledger's head");
    assert.equal(head.hash, chain.head, "the cited head is not the head verifyChain() walked to");
    assert.equal(head.seq, meta.seq);
    assert.equal(head.chain_length, events.length);
    assert.equal(head.chain_ok, true);
    assert.equal(head.chain_reason, null);
    assert.notEqual(head.hash, GENESIS);
  });

  it("the keyed head signature travels; an unkeyed ledger says so", () => {
    const { repo: keyedRepo, dir: keyedDir } = missionRepo("stwin-head-keyed-");
    const keyed = localLedgerHead(eventsOf(keyedDir), keyedRepo);
    const onDisk = JSON.parse(readFileSync(join(keyedDir, "head.json"), "utf8"));
    assert.equal(keyed.keyed, true);
    assert.equal(keyed.head_hmac, onDisk.head_hmac,
      "the MAC on the wire is not the MAC the runtime signed");
    assert.equal(keyed.head_json_agrees, true);

    const { repo: plainRepo, dir: plainDir } = missionRepo("stwin-head-unkeyed-", { hmacKey: null });
    const plain = localLedgerHead(eventsOf(plainDir), plainRepo);
    assert.equal(plain.keyed, false, "a head.json we READ and found unsigned is `false`");
    assert.equal(plain.head_hmac, null);

    // THE DISTINGUISHING OBSERVABLE for the third state: not looking at all.
    // `false` claims we looked; `null` says we could not tell. A consumer that
    // renders "unkeyed head" over a sidecar nobody opened is fabricating.
    const unread = localLedgerHead(eventsOf(keyedDir), undefined);
    assert.equal(unread.keyed, null, "no repo to read: keyed is unknown, and unknown is not false");
    assert.equal(unread.head_json_agrees, null);
    assert.equal(unread.hash, keyed.hash, "the chain half of the head does not need the sidecar");
  });

  it("a hand-written report carries NO head — the fabrication cannot cite a chain", () => {
    // This is the exact body the audit showed the cloud used to accept: a
    // snapshot that says `passed`, folded from events nobody chained.
    const snap = compileReportSnapshot([
      { type: "MissionCreated", payload: { id: "m1", goal: "ship it", contract: {}, policy: {}, budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 } } },
      { type: "VerificationVerdict", payload: { verdict: "PASS", verifier: "cli://local", results: [{ id: "unittest", status: "PASS" }] } },
      { type: "MissionPhaseChanged", payload: { to: "COMPLETED" } },
    ]);
    assert.equal(snap.passed, true, "harness failure — this fixture is meant to CLAIM a pass");
    assert.equal(snap.citations.local_head, null,
      "a report with no chain behind it must cite no head — not a zeroed one");
    // And the old citations are unchanged, so nothing that read them broke.
    assert.equal(snap.citations.ledger_events, 3);
  });

  it("an empty ledger has no head, and a tail with no hash has no head", () => {
    assert.equal(localLedgerHead([], "/nonexistent"), null);
    assert.equal(localLedgerHead([{ seq: 1, type: "X" }], undefined), null);
    assert.equal(localLedgerHead([{ seq: 1, type: "X", hash: "nothex" }], undefined), null);
    assert.equal(localLedgerHead(null, undefined), null);
  });

  it("a tampered payload is reported as a broken chain, not as a clean head", () => {
    const { repo, dir } = missionRepo("stwin-head-tamper-");
    const events = eventsOf(dir);
    // Rewrite the goal in place, leaving every hash exactly as it was — the
    // forgery a plain count of events cannot see.
    events[0].payload.goal = "something the operator never asked for";
    const head = localLedgerHead(events, repo);
    assert.ok(head, "a broken chain still has a tail to name");
    assert.equal(head.chain_ok, false);
    assert.match(head.chain_reason, /payload tampered at seq 1/);
  });

  it("a spliced ledger cannot hide behind the head", () => {
    const { repo, dir } = missionRepo("stwin-head-splice-");
    const full = eventsOf(dir);

    // Drop an event from the middle. The tail hash is untouched and the count
    // still looks plausible — only walking the chain shows it.
    const spliced = [full[0], ...full.slice(2)];
    const head = localLedgerHead(spliced, repo);
    assert.equal(head.chain_ok, false);
    assert.match(head.chain_reason, /prev-hash mismatch|sequence gap/);

    // And the self-contradiction the cloud can see without the events: a chain
    // whose head seq no longer equals its length.
    assert.equal(head.seq, full[full.length - 1].seq);
    assert.equal(head.chain_length, spliced.length);
    assert.notEqual(head.seq, head.chain_length);
  });

  it("a rewritten head.json disagrees out loud instead of being believed", () => {
    const { repo, dir } = missionRepo("stwin-head-sidecar-");
    const events = eventsOf(dir);
    const meta = JSON.parse(readFileSync(join(dir, "head.json"), "utf8"));
    writeFileSync(join(dir, "head.json"), JSON.stringify({ ...meta, seq: meta.seq + 40 }));

    const head = localLedgerHead(events, repo);
    assert.equal(head.chain_ok, true, "the events themselves are still sound");
    assert.equal(head.head_json_agrees, false,
      "a sidecar that describes a different chain must not read as agreement");
    // The chain, never the cache, decides what the head IS.
    assert.equal(head.seq, events[events.length - 1].seq);
  });

  it("the head is stable across two compilations of the same ledger", () => {
    const { repo, dir } = missionRepo("stwin-head-determinism-");
    const events = eventsOf(dir);
    const a = compileReportSnapshot(events, { repo });
    const b = compileReportSnapshot(events, { repo });
    assert.deepEqual(a.citations.local_head, b.citations.local_head);
  });
});
