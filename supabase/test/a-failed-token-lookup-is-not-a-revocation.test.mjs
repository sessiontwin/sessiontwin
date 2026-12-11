/**
 * A FAILED TOKEN LOOKUP IS NOT A REVOCATION.
 *
 * `resolveAuth` learns who a machine is by reading `workspaces.cli_token_hash`
 * (a `stwin_` bearer) or `service_tokens.token_hash` (a `stsa_` bearer). Until
 * this file, a read that FAILED there answered exactly what an unknown token
 * answers:
 *
 *     _shared/auth.ts   if (error) return { mode: "none", sr, error: "auth lookup failed" };
 *     every handler     401 {"error":"auth lookup failed"}
 *
 * and `morning` (lib/cloud.js, `AUTH_FAILURES_BEFORE_REVOKE = 2`) reads two
 * 401s inside ten minutes as a revocation and deletes the Mac's credential.
 * `morning watch` polls every 15s, so a plane-side read failure lasting about
 * that long unlinked every Mac that polled through it, and each one then needed
 * the owner to approve a new pairing. The workspace read one step later in the
 * same function already answered 503 for exactly this reason ("a machine told
 * it is unauthorized stops retrying"); the token lookups did not.
 *
 * EXECUTED, not read: the real `verify` handler is driven under Deno with the
 * one table the lookup reads made to fail (`auth-lookup-failure-probe.mjs`).
 * Each failing case has two controls — the same bearer with nothing failing
 * gets past auth, and a bearer the plane does not know is still a 401 — so a
 * handler that answered 503 to everything could not pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "auth-lookup-failure-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a harness defect, never a pass
}

describe("a credential that could not be looked up is not an unknown credential", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — this file measured nothing");
  });

  it("CONTROLS — the same bearers get past auth, and unknown bearers are still 401", () => {
    for (const k of ["cli_control_ok", "svc_control_ok"]) {
      assert.ok(r[k].status !== 401 && r[k].status !== 503, `${k}: a good bearer was refused — ${JSON.stringify(r[k])}`);
    }
    assert.equal(r.cli_control_unknown.status, 401, "an unknown CLI token is no longer refused");
    assert.equal(r.svc_control_unknown.status, 401, "an unknown service token is no longer refused");
  });

  it("stwin_: a failed workspaces read answers 503 auth_lookup_failed, never 401", () => {
    assert.equal(r.cli_lookup_failed.status, 503,
      `a failed CLI-token lookup answered ${r.cli_lookup_failed.status} ${JSON.stringify(r.cli_lookup_failed.error)}`
      + " — morning counts two of those as a revocation and wipes the Mac's credential");
    assert.equal(r.cli_lookup_failed.reason, "auth_lookup_failed");
  });

  it("stsa_: a failed service_tokens read answers 503 auth_lookup_failed, never 401", () => {
    assert.equal(r.svc_lookup_failed.status, 503,
      `a failed service-token lookup answered ${r.svc_lookup_failed.status} ${JSON.stringify(r.svc_lookup_failed.error)}`);
    assert.equal(r.svc_lookup_failed.reason, "auth_lookup_failed");
  });

  it("a plane without its service-role environment is degraded, not 'unauthorized', and names no variable", () => {
    assert.equal(r.env_missing.mode, "none");
    assert.equal(r.env_missing.status, 503, `resolveAuth with no service role answered ${JSON.stringify(r.env_missing)}`);
    assert.equal(r.env_missing.reason, "auth_lookup_failed");
    assert.doesNotMatch(String(r.env_missing.error), /SUPABASE_|SERVICE_ROLE/, "the refusal names the plane's configuration");
  });

  it("the database's own sentence reaches the log, not the answer", () => {
    for (const k of ["cli_lookup_failed", "svc_lookup_failed"]) {
      assert.doesNotMatch(String(r[k].error), /statement timeout/, `${k} returned the database's text`);
    }
    assert.ok(r.log.filter((l) => /statement timeout/.test(l)).length >= 2,
      `the failed lookups left no trace for an operator — log: ${JSON.stringify(r.log)}`);
  });
});
