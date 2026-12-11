#!/usr/bin/env node
/**
 * Export or verify a sessiontwin.evidence.v1 bundle from stdin/file.
 *
 *   node scripts/export-evidence.mjs verify < bundle.json
 *   node scripts/export-evidence.mjs verify path/to/bundle.json
 *
 * Prints claims honesty (revoke eventual, isolation not LIVE, D4.6 blocked).
 */
import { readFileSync } from "node:fs";
import {
  verifyEvidence,
  EVIDENCE_FORMAT,
  EVIDENCE_CLAIMS,
} from "../base44/shared/evidence-export.js";

const args = process.argv.slice(2);
const mode = args[0] === "verify" ? "verify" : args[0];
if (mode !== "verify") {
  console.error("usage: node scripts/export-evidence.mjs verify [bundle.json]  # or stdin");
  process.exit(2);
}

const path = args[1];
const raw = path ? readFileSync(path, "utf8") : readFileSync(0, "utf8");
const bundle = JSON.parse(raw);
if (bundle.format !== EVIDENCE_FORMAT) {
  console.error(`expected ${EVIDENCE_FORMAT}, got ${bundle.format}`);
  process.exit(2);
}
const v = await verifyEvidence(bundle);
const claims = bundle.claims || {};
const honesty = {
  format: bundle.format,
  revoke: claims.revoke ?? EVIDENCE_CLAIMS.revoke,
  isolation_live: claims.isolation_live === true,
  enterprise_security: claims.enterprise_security === true,
  tamper_proof: claims.tamper_proof === true,
  soft_cas: claims.soft_cas ?? EVIDENCE_CLAIMS.soft_cas,
  d4_6: claims.d4_6 ?? EVIDENCE_CLAIMS.d4_6,
  verify_ok: v.ok,
  reasons: v.reasons,
};
console.log(JSON.stringify({ verify: v, honesty }, null, 2));
process.exit(v.ok ? 0 : 1);
