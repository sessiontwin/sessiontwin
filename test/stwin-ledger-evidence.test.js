/**
 * Local Runtime (stwin) evidence export — third party check on a fixture ledger.
 *
 * Imports the workspace script (Session G) and stwin Log. Does not patch
 * stwin governance files. Isolation is not claimed LIVE.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packagePath } from "../bin/packages.mjs";

/**
 * `../../stwin/src/log.js` and `../../scripts/stwin-evidence-export.mjs` are
 * both one level above this repository: `stwin` is a sibling repo in the
 * founder's working tree, and `scripts/` at that level is the top-level
 * workspace scripts directory — neither is tracked inside sessiontwin's own
 * git history. A clean/detached checkout of sessiontwin alone never has them,
 * so the whole suite below is skipped there rather than crashing the file at
 * import time (a top-level `import` of an absent module throws before any
 * `describe`/`it` can run).
 */
const here = dirname(fileURLToPath(import.meta.url));
const logPath = packagePath("stwin", "src", "log.js");
const exportPath = join(here, "..", "..", "scripts", "stwin-evidence-export.mjs");
const SIBLINGS_PRESENT = existsSync(logPath) && existsSync(exportPath);
const SKIP_REASON =
  "workspace file ../../scripts/stwin-evidence-export.mjs (or packages/stwin/src/log.js) "
  + "absent — this guard only runs inside the private workspace "
  + "folder (a clean/detached checkout of sessiontwin alone never has it)";

const { Log } = SIBLINGS_PRESENT ? await import(`file://${logPath}`) : { Log: null };
const {
  EVIDENCE_FORMAT,
  EVIDENCE_CLAIMS,
  exportEvidence,
  verifyEvidence,
} = SIBLINGS_PRESENT
  ? await import(`file://${exportPath}`)
  : { EVIDENCE_FORMAT: null, EVIDENCE_CLAIMS: null, exportEvidence: null, verifyEvidence: null };

const KEY = "test-evidence-hmac-key!!";
const dirs = [];
function tmp() {
  const d = mkdtempSync(join(tmpdir(), "stwin-evidence-"));
  dirs.push(d);
  return d;
}
process.on("exit", () => {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe(
  "stwin ledger evidence export",
  { skip: SIBLINGS_PRESENT ? false : SKIP_REASON },
  () => {
  it("a keyed fixture verifies on a clean machine (JSON round-trip + key)", () => {
    const log = new Log(tmp(), { hmacKey: KEY });
    log.append("MissionCreated", { goal: "export-me" });
    log.append("LeaseAcquired", { fencingToken: 1, participant: "fixture" });
    const bundle = exportEvidence(log, { exportedAt: "2026-08-12T00:00:00.000Z" });
    assert.equal(bundle.format, EVIDENCE_FORMAT);
    assert.equal(bundle.keyed, true);
    assert.equal(bundle.claims.isolation_live, false);
    assert.equal(bundle.claims.tamper_proof, false);
    assert.equal(bundle.claims.enterprise_security, false);

    const roundTrip = JSON.parse(JSON.stringify(bundle));
    const v = verifyEvidence(roundTrip, { hmacKey: KEY });
    assert.equal(v.ok, true, v.reasons?.join("; "));
    assert.equal(v.keyed_checked, true);
    assert.equal(v.events, 2);
  });

  it("hash chain still checks when no key is supplied; HMAC is labelled unchecked", () => {
    const log = new Log(tmp(), { hmacKey: KEY });
    log.append("MissionCreated", { goal: "x" });
    const bundle = exportEvidence(log);
    const v = verifyEvidence(bundle, { hmacKey: null });
    assert.equal(v.ok, true);
    assert.equal(v.keyed_checked, false);
    assert.ok(v.reasons.some((r) => /HMAC not checked/.test(r)));
  });

  it("a tampered payload fails independent verify", () => {
    const log = new Log(tmp(), { hmacKey: KEY });
    log.append("MissionCreated", { goal: "honest" });
    const bundle = exportEvidence(log);
    bundle.events[0] = { ...bundle.events[0], payload: { goal: "forged" } };
    const v = verifyEvidence(bundle, { hmacKey: KEY });
    assert.equal(v.ok, false);
    assert.ok(v.reasons.some((r) => /tampered/.test(r)));
  });

  it("wrong HMAC key fails head auth", () => {
    const log = new Log(tmp(), { hmacKey: KEY });
    log.append("MissionCreated", { goal: "x" });
    const bundle = exportEvidence(log);
    const v = verifyEvidence(bundle, { hmacKey: "definitely-not-the-right-key" });
    assert.equal(v.ok, false);
    assert.match(v.reasons.join(" "), /mismatch|head auth/i);
  });

  it("a bundle that claims isolation LIVE is refused", () => {
    const log = new Log(tmp(), { hmacKey: KEY });
    log.append("MissionCreated", { goal: "x" });
    const bundle = exportEvidence(log);
    bundle.claims = { ...bundle.claims, isolation_live: true };
    const v = verifyEvidence(bundle, { hmacKey: KEY });
    assert.equal(v.ok, false);
    assert.ok(v.reasons.some((r) => /isolation LIVE/.test(r)));
  });

  it("claims inventory constants", () => {
    assert.equal(EVIDENCE_CLAIMS.isolation_live, false);
    assert.equal(EVIDENCE_CLAIMS.enterprise_security, false);
    assert.ok(EVIDENCE_CLAIMS.does_not_prove.some((s) => /isolation LIVE/.test(s)));
  });
});
