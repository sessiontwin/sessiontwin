/**
 * A RULING CANNOT CITE ANOTHER COMPANY'S MISSION.
 *
 * `founder_ruling` checked the subject_* ids against the caller's workspace,
 * and not `mission_id` — the provenance a `document` or `skill` ruling may
 * carry. So company A could store an append-only row pointing at company B's
 * mission. On a real cluster that row is permanent (the table refuses UPDATE,
 * and DELETE while A exists), and the founder_rulings FK `on delete no action`
 * then refuses B's own workspace deletion. The same call answered 200 for a
 * foreign uuid and 409 for a missing one: an existence oracle across tenants.
 *
 * Calls the REAL handler through
 * `test/harness/supabase-plane/founder-ruling-mission-tenancy-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "founder-ruling-mission-tenancy-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never "refused"
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(r && r.control, "the probe printed no results");
  });

  it("PREMISE — their own mission as provenance is accepted", () => {
    assert.equal(r.control.status, 200, JSON.stringify(r.control));
    assert.equal(r.control.mission_id, "11111111-1111-4111-8111-111111111111");
  });

  it("PREMISE — a foreign subject_mission_id was already refused", () => {
    assert.equal(r.foreignSubject.status, 404, JSON.stringify(r.foreignSubject));
  });
});

describe("mission_id is held to the same tenant boundary as the subject", () => {
  it("another company's mission as mission_id is refused, and nothing is stored", () => {
    assert.equal(r.foreign.status, 404, `a foreign mission_id was accepted: ${JSON.stringify(r.foreign)}`);
    assert.equal(r.storedInA_citingB, 0, "a row in A now points at B's mission");
  });

  it("a foreign mission and a missing one answer alike, so the door is no existence oracle", () => {
    assert.equal(r.missing.status, r.foreign.status);
    assert.equal(r.missing.error, r.foreign.error);
  });
});
