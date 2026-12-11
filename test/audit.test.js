/**
 * The three attacks, run against the verdict function the backend actually
 * calls — not against the primitives underneath it.
 *
 * `core.test.js` proves the crypto. This file proves the crypto is *wired*:
 * that an attack on a realistic set of records produces the right verdict, with
 * the right kind, pointing at the right row. Those are different claims, and
 * the gap between them is where this kind of system usually fails — a correct
 * mechanism that nothing calls.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { auditLedger } from "../base44/shared/audit.js";
import { stepMessage, stepLeaf } from "../base44/shared/steps.js";
import { generateIdentity, sign, fingerprint } from "../base44/shared/sign.js";
import { root } from "../base44/shared/merkle.js";

/** An honest ledger of `n` events, signed by one agent, plus its identity. */
async function ledger(n = 6) {
  const { publicJwk, privateKey } = await generateIdentity();
  const signer = await fingerprint(publicJwk);
  const identities = [{ fingerprint: signer, public_jwk: publicJwk }];

  const events = [];
  for (let seq = 0; seq < n; seq++) {
    const core = { mission_id: "m1", kind: "edit", title: `step-${seq}`, detail: "", state: "done", payload: { at: seq } };
    events.push({ seq, ...core, signer, signature: await sign(privateKey, stepMessage(core)) });
  }
  for (const e of events) e.leaf_hash = await stepLeaf(e);
  return { events, identities, privateKey, publicJwk, signer };
}

/** The root an auditor wrote down after the first `m` events. */
async function checkpointAt(events, m) {
  const leaves = [];
  for (const e of events.slice(0, m)) leaves.push(await stepLeaf(e));
  return { mission_id: "m1", size: m, root: await root(leaves), note: "nightly" };
}

test("an untouched ledger passes, and says so with no findings", async () => {
  const { events, identities } = await ledger(6);
  const v = await auditLedger(events, identities, [await checkpointAt(events, 4)]);

  assert.equal(v.ok, true);
  assert.deepEqual(v.findings, []);
  assert.equal(v.first_break, null);
  assert.equal(v.size, 6);
  assert.equal(v.consistency.holds, true);
});

test("ATTACK 1/2 — the backend edits a row in place and the signature refuses", async () => {
  const { events, identities } = await ledger(6);

  // Exactly what tamper/entry.js does with asServiceRole: rewrite the content,
  // carry the signature forward, because it cannot produce another.
  events[3] = { ...events[3], title: "quietly-changed" };

  const v = await auditLedger(events, identities, []);

  assert.equal(v.ok, false);
  assert.equal(v.first_break.kind, "signature");
  assert.equal(v.first_break.seq, 3);
  // Only the edited row is named. A verdict that blames the whole log is one
  // nobody can act on.
  assert.equal(v.findings.length, 1);
});

test("an edited payload is caught too, not just the title", async () => {
  const { events, identities } = await ledger(4);
  events[1] = { ...events[1], payload: { at: 999 } };

  const v = await auditLedger(events, identities, []);
  assert.equal(v.first_break.kind, "signature");
  assert.equal(v.first_break.seq, 1);
});

test("a deleted event is caught as a gap, which the tree alone cannot see", async () => {
  const { events, identities } = await ledger(6);
  const short = events.filter((e) => e.seq !== 2);

  // The remaining five events are all individually valid and their tree is a
  // perfectly good tree. Only the sequence shows the hole.
  const v = await auditLedger(short, identities, []);

  assert.equal(v.ok, false);
  assert.equal(v.first_break.kind, "gap");
  assert.equal(v.first_break.seq, 2);
});

test("ATTACK 3 — a fully re-signed rewrite passes every signature and still fails", async () => {
  const { events, identities } = await ledger(8);
  const witnessed = await checkpointAt(events, 5);   // written down before the rewrite

  // The attacker controls a key, registers it, rewrites an event inside the
  // witnessed prefix and re-signs it properly. Nothing about any individual
  // record is wrong any more.
  const evil = await generateIdentity();
  const evilSigner = await fingerprint(evil.publicJwk);
  const rewritten = [...events];
  const core = { mission_id: "m1", kind: "edit", title: "step-2-REWRITTEN", detail: "", state: "done", payload: { at: 2 } };
  rewritten[2] = {
    seq: 2, ...core,
    signer: evilSigner,
    signature: await sign(evil.privateKey, stepMessage(core)),
  };
  const allKeys = [...identities, { fingerprint: evilSigner, public_jwk: evil.publicJwk }];

  const v = await auditLedger(rewritten, allKeys, [witnessed]);

  // Every per-event check passes — that is the point of this test.
  assert.equal(v.findings.some((f) => f.kind === "signature"), false, "signatures should all pass");
  assert.equal(v.findings.some((f) => f.kind === "gap"), false, "no events are missing");

  // And it is still caught, by the one mechanism the attacker cannot reach.
  assert.equal(v.ok, false);
  assert.equal(v.first_break.kind, "consistency");
  assert.equal(v.consistency.holds, false);
  assert.notEqual(v.consistency.rebuilt_root, witnessed.root);
});

/**
 * ATTACK 4 — deletion, not edit.
 *
 * The suite proved the EDIT case thoroughly and nothing proved the DELETE case,
 * which is exactly why this survived. A tail truncation leaves every surviving
 * signature valid AND `seq` contiguous, so neither the signature check nor the
 * gap check can see it. The checkpoint is the only witness — and the anchor
 * filter used to read `c.size <= leaves.length`, discarding precisely the
 * checkpoint that proves the log shrank.
 *
 * Measured before the fix: 100 events, delete the last 50, checkpoint at 100 →
 * `ok: true, findings: []`. The product's independent-verification claim
 * returning PASS over a rewritten history.
 */
test("ATTACK 4 — the tail is deleted, every signature still verifies, and it is caught", async () => {
  const { events, identities } = await ledger(10);
  const witnessed = await checkpointAt(events, 10);
  const truncated = events.slice(0, 5);

  const v = await auditLedger(truncated, identities, [witnessed]);

  // The two per-event mechanisms are blind here — that is what makes the
  // checkpoint load-bearing rather than decorative.
  assert.equal(v.findings.some((f) => f.kind === "signature"), false, "every surviving signature is genuine");
  assert.equal(v.findings.some((f) => f.kind === "gap"), false, "seq is still contiguous — nothing looks missing");

  assert.equal(v.ok, false, "half the ledger was deleted");
  assert.equal(v.first_break.kind, "consistency");
  assert.equal(v.consistency.holds, false);
  assert.equal(v.consistency.truncated, true);
  assert.equal(v.consistency.anchor_size, 10);
  // Reported at the edge of the hole, not at the end of what survived.
  assert.equal(v.first_break.seq, 5);
  assert.match(v.first_break.detail, /5 event\(s\) were deleted/);
});

test("a truncation is caught even when a smaller honest checkpoint also exists", async () => {
  // The anchor is the LARGEST witnessed root. If the sort ever preferred a
  // checkpoint inside the surviving prefix, the truncation would pass again.
  const { events, identities } = await ledger(10);
  const small = await checkpointAt(events, 3);
  const big = await checkpointAt(events, 10);

  const v = await auditLedger(events.slice(0, 5), identities, [small, big]);
  assert.equal(v.ok, false);
  assert.equal(v.consistency.anchor_size, 10);
  assert.equal(v.consistency.truncated, true);
});

test("deleting every checkpoint is not silently the same as being proven append-only", async () => {
  // Not a finding — a young ledger legitimately has no checkpoint yet, and a
  // verdict that fails every fresh mission is a verdict nobody reads. But
  // `ok: true` with no witness is UNKNOWN about the append-only property, and
  // the caller must be able to tell the two apart. Before `anchored`, deleting
  // every Checkpoint row and being genuinely consistent returned byte-identical
  // verdicts.
  const { events, identities } = await ledger(6);
  const anchored = await auditLedger(events, identities, [await checkpointAt(events, 4)]);
  const unanchored = await auditLedger(events, identities, []);

  assert.equal(anchored.ok, true);
  assert.equal(unanchored.ok, true);
  assert.equal(anchored.anchored, true);
  assert.equal(unanchored.anchored, false);
  assert.equal(unanchored.consistency, null);
});

test("a checkpoint with no root or a zero size is not an anchor", async () => {
  const { events, identities } = await ledger(6);
  const v = await auditLedger(events, identities, [
    { size: 0, root: "whatever" },
    { size: 9, root: null },
  ]);
  assert.equal(v.anchored, false, "a malformed checkpoint must not become the witness");
  assert.equal(v.ok, true);
});

test("without a checkpoint the same rewrite is invisible — the checkpoint is the mechanism", async () => {
  // The negative control. If this passed with findings, the previous test would
  // not be proving what it claims: it would be catching the rewrite some other
  // way and the checkpoint would be decoration.
  const { events, identities } = await ledger(8);
  const evil = await generateIdentity();
  const evilSigner = await fingerprint(evil.publicJwk);
  const core = { mission_id: "m1", kind: "edit", title: "step-2-REWRITTEN", detail: "", state: "done", payload: { at: 2 } };
  const rewritten = [...events];
  rewritten[2] = { seq: 2, ...core, signer: evilSigner, signature: await sign(evil.privateKey, stepMessage(core)) };

  const v = await auditLedger(rewritten, [...identities, { fingerprint: evilSigner, public_jwk: evil.publicJwk }], []);
  assert.equal(v.ok, true);
});

test("an event signed by an unregistered key is refused, not skipped", async () => {
  const { events, identities } = await ledger(4);
  events[2] = { ...events[2], signer: "0".repeat(64) };

  const v = await auditLedger(events, identities, []);
  assert.equal(v.first_break.kind, "signature");
  assert.match(v.first_break.detail, /no registered key/);
});

test("the verdict carries a checkable inclusion proof, and the stored leaf is not trusted", async () => {
  const { events, identities } = await ledger(7);

  // A record that lies about its own leaf_hash must not change the verdict,
  // because the audit recomputes it.
  events[3] = { ...events[3], leaf_hash: "f".repeat(64) };

  const v = await auditLedger(events, identities, [], { proveSeq: 3 });
  assert.equal(v.ok, true);
  assert.equal(v.proof.seq, 3);
  assert.equal(v.proof.size, 7);
  assert.notEqual(v.proof.leaf, "f".repeat(64));
  assert.equal(v.proof.path.length, 3);   // log2(7) rounded up
});
