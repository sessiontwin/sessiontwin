/**
 * The three attacks, and the guard for each.
 *
 * Every test below names the observable that separates a healthy run from a
 * broken one. A test that only asserts "the honest case verifies" would pass
 * just as hard against a verifier that returns `true` unconditionally, so each
 * positive here is paired with the tamper it is supposed to refuse.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { canonical } from "../base44/shared/canonical.js";
import {
  leafHash, nodeHash, root, inclusionProof, verifyInclusion,
  consistencyProof, verifyConsistency,
} from "../base44/shared/merkle.js";
import { generateIdentity, sign, verify, fingerprint } from "../base44/shared/sign.js";

/** n events, as the ledger would canonicalise them. */
const events = (n, mutate = {}) =>
  Array.from({ length: n }, (_, i) => canonical({ seq: i, action: `step-${i}`, ...(mutate[i] || {}) }));

const leaves = async (n, mutate) => Promise.all(events(n, mutate).map(leafHash));

// ── canonical ───────────────────────────────────────────────────────────────

test("canonical is key-order independent", () => {
  assert.equal(canonical({ b: 1, a: 2 }), canonical({ a: 2, b: 1 }));
});

test("canonical survives a JSON round trip", () => {
  const v = { z: [1, null, "x"], a: { n: 3.5 } };
  assert.equal(canonical(v), canonical(JSON.parse(JSON.stringify(v))));
});

test("canonical does not collide [undefined] with []", () => {
  assert.notEqual(canonical([undefined]), canonical([]));
});

// ── inclusion: attack 1, a user edits one record ────────────────────────────

test("inclusion proof verifies for every leaf", async () => {
  for (const n of [1, 2, 3, 5, 8, 13]) {
    const ls = await leaves(n);
    const r = await root(ls);
    for (let i = 0; i < n; i++) {
      const p = await inclusionProof(ls, i);
      assert.equal(await verifyInclusion(ls[i], i, n, p, r), true, `n=${n} i=${i}`);
    }
  }
});

test("ATTACK 1 — one edited event fails its own proof", async () => {
  const n = 9, target = 4;
  const honest = await leaves(n);
  const r = await root(honest);
  const p = await inclusionProof(honest, target);

  // The observable: same index, same proof, same published root — only the
  // event's bytes changed. Healthy = true, tampered = false.
  const tampered = (await leaves(n, { [target]: { action: "step-4-EDITED" } }))[target];

  assert.equal(await verifyInclusion(honest[target], target, n, p, r), true);
  assert.equal(await verifyInclusion(tampered, target, n, p, r), false);
});

test("a proof for the wrong index is refused", async () => {
  const ls = await leaves(8);
  const r = await root(ls);
  const p = await inclusionProof(ls, 3);
  assert.equal(await verifyInclusion(ls[3], 5, 8, p, r), false);
});

test("a padded proof is refused on shape, not just digest", async () => {
  const ls = await leaves(4);
  const r = await root(ls);
  const p = await inclusionProof(ls, 1);
  assert.equal(await verifyInclusion(ls[1], 1, 4, [...p, p[0]], r), false);
});

test("an index outside the tree is refused", async () => {
  const ls = await leaves(4);
  assert.equal(await verifyInclusion(ls[0], 9, 4, [], await root(ls)), false);
});

/**
 * Both guards below were found unguarded by mutation: the suite stayed green
 * with `sn === 0` deleted, and green again with the 0x01 node prefix changed to
 * 0x00. The earlier "padded proof" test only ever caught those on the digest,
 * which is the same as not catching them.
 */

test("a truncated proof is refused even when the claimed root matches", async () => {
  // Without the `sn === 0` shape check the verifier consumes no proof, never
  // walks the tree, and accepts a bare leaf as the root of a 2-leaf tree.
  // Distinguishing observable: shape check present = false, absent = true.
  const ls = await leaves(2);
  assert.equal(await verifyInclusion(ls[0], 0, 2, [], ls[0]), false);
  assert.equal(await verifyInclusion(ls[0], 0, 2, await inclusionProof(ls, 0), await root(ls)), true);
});

test("leaf and node use different domain prefixes", async () => {
  // Recomputed here independently, with the prefixes written out, so that any
  // change to either constant fails this test rather than silently allowing an
  // interior node to be presented as a logged event.
  const { createHash } = await import("node:crypto");
  const sha = (buf) => createHash("sha256").update(buf).digest("hex");
  const unhex = (h) => Buffer.from(h, "hex");

  const l = await leafHash("x");
  assert.equal(l, sha(Buffer.concat([Buffer.from([0x00]), Buffer.from("x", "utf8")])));

  const ls = await leaves(2);
  assert.equal(
    await nodeHash(ls[0], ls[1]),
    sha(Buffer.concat([Buffer.from([0x01]), unhex(ls[0]), unhex(ls[1])])),
  );
});

// ── consistency: attack 3, history is rewritten wholesale ───────────────────

test("appending stays consistent with the published root", async () => {
  for (const [m, n] of [[1, 2], [3, 8], [5, 9], [7, 13], [8, 16]]) {
    const all = await leaves(n);
    const old = await root(all.slice(0, m));
    const now = await root(all);
    const p = await consistencyProof(all, m);
    assert.equal(await verifyConsistency(m, n, p, old, now), true, `m=${m} n=${n}`);
  }
});

test("ATTACK 3 — a rewritten prefix cannot prove consistency", async () => {
  const m = 5, n = 11;
  const honest = await leaves(n);
  const oldRoot = await root(honest.slice(0, m));   // what the auditor wrote down

  // The server rewrites an event that is already inside the witnessed prefix,
  // then recomputes every node above it. Its new tree is internally perfect.
  const rewritten = await leaves(n, { 2: { action: "step-2-REWRITTEN" } });
  const newRoot = await root(rewritten);
  const p = await consistencyProof(rewritten, m);

  // Healthy = true against the honest tree, false against the rewritten one.
  assert.equal(await verifyConsistency(m, n, await consistencyProof(honest, m), oldRoot, await root(honest)), true);
  assert.equal(await verifyConsistency(m, n, p, oldRoot, newRoot), false);
});

test("a shrinking tree is refused", async () => {
  const ls = await leaves(8);
  assert.equal(await verifyConsistency(8, 4, [], await root(ls), await root(ls.slice(0, 4))), false);
});

// ── signatures: attack 2, the server itself rewrites ────────────────────────

test("a signed event verifies under its own key", async () => {
  const { publicJwk, privateKey } = await generateIdentity();
  const msg = canonical({ seq: 1, action: "deploy" });
  assert.equal(await verify(publicJwk, msg, await sign(privateKey, msg)), true);
});

test("ATTACK 2 — the server edits the event and the signature refuses", async () => {
  const { publicJwk, privateKey } = await generateIdentity();
  const honest = canonical({ seq: 1, action: "deploy", target: "staging" });
  const sig = await sign(privateKey, honest);

  // asServiceRole bypasses every row-level rule and rewrites the row in place.
  // It carries the original signature forward, because it cannot make another.
  const forged = canonical({ seq: 1, action: "deploy", target: "production" });

  assert.equal(await verify(publicJwk, honest, sig), true);
  assert.equal(await verify(publicJwk, forged, sig), false);
});

test("another identity's signature does not verify", async () => {
  const a = await generateIdentity();
  const b = await generateIdentity();
  const msg = canonical({ seq: 2 });
  assert.equal(await verify(a.publicJwk, msg, await sign(b.privateKey, msg)), false);
});

test("a malformed key is a refusal, not a throw", async () => {
  const { privateKey } = await generateIdentity();
  const msg = canonical({ seq: 3 });
  assert.equal(await verify({ kty: "EC", crv: "P-256", x: "!!", y: "!!" }, msg, await sign(privateKey, msg)), false);
});

test("a fingerprint is stable across JWK key order", async () => {
  const { publicJwk } = await generateIdentity();
  const shuffled = { y: publicJwk.y, crv: publicJwk.crv, kty: publicJwk.kty, x: publicJwk.x };
  assert.equal(await fingerprint(publicJwk), await fingerprint(shuffled));
});
