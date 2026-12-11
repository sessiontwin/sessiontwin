/**
 * Evidence export a third party can check — fixture ledger, no live night.
 *
 * WHAT THIS PROVES: a stranger with the JSON bundle and the named public keys
 * can recompute the Merkle root, inclusion proof, and audit verdict without
 * the original server.
 * WHAT THIS DOES NOT PROVE: isolation LIVE, tamper-proof storage, instant
 * revoke, enterprise security, or that the reporting machine was honest.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateIdentity, sign, fingerprint } from "../base44/shared/sign.js";
import { stepMessage, stepLeaf } from "../base44/shared/steps.js";
import { root } from "../base44/shared/merkle.js";
import {
  EVIDENCE_FORMAT,
  EVIDENCE_CLAIMS,
  exportEvidence,
  verifyEvidence,
} from "../base44/shared/evidence-export.js";

async function fixtureLedger(n = 6) {
  const { publicJwk, privateKey } = await generateIdentity();
  const signer = await fingerprint(publicJwk);
  const identities = [{ fingerprint: signer, public_jwk: publicJwk }];
  const events = [];
  for (let seq = 0; seq < n; seq++) {
    const core = {
      mission_id: "m-export",
      kind: "edit",
      title: `step-${seq}`,
      detail: "",
      state: "done",
      payload: { at: seq },
    };
    events.push({
      seq,
      ...core,
      signer,
      signature: await sign(privateKey, stepMessage(core)),
    });
  }
  for (const e of events) e.leaf_hash = await stepLeaf(e);
  const leaves = [];
  for (const e of events) leaves.push(await stepLeaf(e));
  const checkpoint = { mission_id: "m-export", size: 4, root: await root(leaves.slice(0, 4)), note: "witness" };
  return { events, identities, checkpoint, privateKey };
}

describe("evidence export — third party can check", () => {
  it("an honest fixture verifies on a clean recompute", async () => {
    const { events, identities, checkpoint } = await fixtureLedger(6);
    const bundle = await exportEvidence(events, identities, [checkpoint]);
    assert.equal(bundle.format, EVIDENCE_FORMAT);
    assert.equal(bundle.claims.isolation_live, false);
    assert.equal(bundle.claims.enterprise_security, false);
    assert.equal(bundle.claims.tamper_proof, false);
    assert.equal(bundle.claims.revoke, "eventual");

    const roundTrip = JSON.parse(JSON.stringify(bundle));
    const verdict = await verifyEvidence(roundTrip);
    assert.equal(verdict.ok, true, verdict.reasons?.join("; "));
    assert.ok(verdict.reasons.includes("inclusion proof verified"));
    assert.equal(verdict.size, 6);
  });

  it("a tampered event fails independent verify", async () => {
    const { events, identities, checkpoint } = await fixtureLedger(6);
    const bundle = await exportEvidence(events, identities, [checkpoint]);
    bundle.events[2] = { ...bundle.events[2], title: "EDITED AFTER EXPORT" };
    const verdict = await verifyEvidence(bundle);
    assert.equal(verdict.ok, false);
  });

  it("a forged merkle_root is refused", async () => {
    const { events, identities } = await fixtureLedger(4);
    const bundle = await exportEvidence(events, identities, []);
    bundle.merkle_root = "0".repeat(64);
    const verdict = await verifyEvidence(bundle);
    assert.equal(verdict.ok, false);
    assert.ok(verdict.reasons.some((r) => /merkle_root/.test(r)));
  });

  it("a bundle that claims isolation LIVE is refused even if the log is honest", async () => {
    const { events, identities } = await fixtureLedger(3);
    const bundle = await exportEvidence(events, identities, []);
    bundle.claims = { ...bundle.claims, isolation_live: true };
    const verdict = await verifyEvidence(bundle);
    assert.equal(verdict.ok, false);
    assert.ok(verdict.reasons.some((r) => /overclaims/.test(r)));
  });

  it("instant revoke and Soft-CAS fiction are refused", async () => {
    const { events, identities } = await fixtureLedger(2);
    const base = await exportEvidence(events, identities, []);
    const instant = await verifyEvidence({
      ...base,
      claims: { ...base.claims, revoke: "instant" },
    });
    assert.equal(instant.ok, false);
    assert.ok(instant.reasons.some((r) => /instant revoke|eventual/.test(r)));

    const cas = await verifyEvidence({
      ...base,
      claims: { ...base.claims, d4_6: "SHIPPED", soft_cas: "CAS" },
    });
    assert.equal(cas.ok, false);
  });

  it("claims inventory matches the exported constants", () => {
    assert.equal(EVIDENCE_CLAIMS.isolation_live, false);
    assert.equal(EVIDENCE_CLAIMS.tamper_proof, false);
    assert.equal(EVIDENCE_CLAIMS.enterprise_security, false);
    assert.equal(EVIDENCE_CLAIMS.revoke, "eventual");
    assert.equal(EVIDENCE_CLAIMS.soft_cas, "soft");
    assert.equal(EVIDENCE_CLAIMS.d4_6, "BLOCKED-ON-PLATFORM");
    assert.ok(EVIDENCE_CLAIMS.does_not_prove.some((s) => /isolation LIVE/.test(s)));
    assert.ok(EVIDENCE_CLAIMS.does_not_prove.some((s) => /enterprise security/.test(s)));
    assert.ok(!EVIDENCE_CLAIMS.proves.some((s) => /enterprise security/i.test(s)));
  });
});
