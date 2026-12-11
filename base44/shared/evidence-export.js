/**
 * Third-party-checkable evidence export (cloud Merkle ledger).
 *
 * A stranger with this JSON and the named public keys can re-run the same
 * audit the product uses — signatures, Merkle root, inclusion, consistency
 * against witnessed checkpoints — without trusting the server that stored
 * the rows.
 *
 * Honest scope — see EVIDENCE_CLAIMS. This is binding, not remote attestation.
 * Never "tamper-proof". Never "enterprise security". Never "isolation LIVE".
 */

import { auditLedger } from "./audit.js";
import { stepLeaf } from "./steps.js";
import { verifyInclusion } from "./merkle.js";

export const EVIDENCE_FORMAT = "sessiontwin.evidence.v1";

export const EVIDENCE_CLAIMS = Object.freeze({
  format: EVIDENCE_FORMAT,
  proves: Object.freeze([
    "ECDSA signatures on exported steps under named public keys",
    "Merkle tree root of the exported leaves",
    "inclusion of a nominated seq in that root",
    "consistency against previously witnessed checkpoints, if any",
  ]),
  does_not_prove: Object.freeze([
    "the reporting machine was honest (binding, not remote attestation)",
    "cross-UID participant isolation LIVE",
    "tamper-proof storage",
    "instant membership revoke (Base44 LWW — eventual denorm heal)",
    "enterprise security / SSO / SOC2",
  ]),
  isolation_live: false,
  tamper_proof: false,
  enterprise_security: false,
  revoke: "eventual",
  /** Soft-CAS is control-plane honesty, not a ledger proof. D4.6 stays blocked. */
  soft_cas: "soft",
  d4_6: "BLOCKED-ON-PLATFORM",
});

/**
 * @param {object[]} events
 * @param {object[]} identities  public keys only — never private material
 * @param {object[]} [checkpoints]
 * @param {{ proveSeq?: number | null, exportedAt?: string }} [opts]
 */
export async function exportEvidence(events, identities, checkpoints = [], { proveSeq = null, exportedAt } = {}) {
  const seq = proveSeq ?? (events.length ? events[events.length - 1].seq : null);
  const publicIdentities = identities.map((i) => ({
    fingerprint: i.fingerprint,
    public_jwk: i.public_jwk,
  }));
  const verdict = await auditLedger(events, publicIdentities, checkpoints, { proveSeq: seq });
  return {
    format: EVIDENCE_FORMAT,
    exported_at: exportedAt || new Date().toISOString(),
    size: events.length,
    merkle_root: verdict.root,
    prove_seq: seq,
    inclusion: verdict.proof,
    events,
    identities: publicIdentities,
    checkpoints,
    audit: {
      ok: verdict.ok,
      findings: verdict.findings,
      first_break: verdict.first_break,
      anchored: verdict.anchored,
      consistency: verdict.consistency,
    },
    claims: { ...EVIDENCE_CLAIMS },
  };
}

/**
 * Re-verify a bundle. Does not need the original server or private keys.
 * @param {object} bundle
 */
export async function verifyEvidence(bundle) {
  if (!bundle || bundle.format !== EVIDENCE_FORMAT) {
    return { ok: false, reasons: ["unknown or missing format"] };
  }
  const claims = bundle.claims || {};
  if (claims.isolation_live === true || claims.enterprise_security === true || claims.tamper_proof === true) {
    return { ok: false, reasons: ["bundle overclaims (LIVE isolation / enterprise security / tamper-proof)"] };
  }
  const revoke = String(claims.revoke ?? "").toLowerCase();
  if (/\binstant\b|\bimmediately?\b/.test(revoke) && !/\beventual\b/.test(revoke)) {
    return { ok: false, reasons: ["bundle overclaims instant revoke (deny — revoke is eventual under LWW)"] };
  }
  if (claims.d4_6 != null && claims.d4_6 !== "BLOCKED-ON-PLATFORM") {
    return { ok: false, reasons: ["bundle overclaims D4.6 (must stay BLOCKED-ON-PLATFORM on Base44)"] };
  }
  if (claims.soft_cas === true || claims.soft_cas === "hard" || claims.soft_cas === "CAS") {
    return { ok: false, reasons: ["bundle overclaims Soft-CAS as hard/real CAS"] };
  }

  const events = Array.isArray(bundle.events) ? bundle.events : [];
  const identities = Array.isArray(bundle.identities) ? bundle.identities : [];
  const checkpoints = Array.isArray(bundle.checkpoints) ? bundle.checkpoints : [];
  const verdict = await auditLedger(events, identities, checkpoints, {
    proveSeq: bundle.prove_seq,
  });

  if (!verdict.ok) {
    return {
      ok: false,
      reasons: (verdict.findings || []).map((f) => f.detail || f.kind),
      audit: verdict,
    };
  }
  if (verdict.root !== bundle.merkle_root) {
    return { ok: false, reasons: ["exported merkle_root does not match recomputed root"] };
  }

  const reasons = ["audit ok", "merkle root matches"];

  if (bundle.inclusion && bundle.prove_seq != null && events.length) {
    const row = events.find((e) => e.seq === bundle.prove_seq) ?? events[bundle.prove_seq];
    if (!row) {
      return { ok: false, reasons: ["prove_seq not present in exported events"] };
    }
    const leaf = await stepLeaf(row);
    const inc = await verifyInclusion(
      leaf,
      bundle.inclusion.seq ?? bundle.prove_seq,
      bundle.inclusion.size ?? events.length,
      bundle.inclusion.path,
      bundle.merkle_root,
    );
    if (!inc) return { ok: false, reasons: ["inclusion proof failed"] };
    reasons.push("inclusion proof verified");
  }

  return {
    ok: true,
    reasons,
    size: verdict.size,
    root: verdict.root,
    anchored: verdict.anchored,
  };
}
