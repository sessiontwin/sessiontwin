/**
 * A FAILED TOKEN LOOKUP ON THE PLANE IS NOT A REVOCATION.
 *
 * When the plane's own read of `workspaces.cli_token_hash` fails (a statement
 * timeout, a full pool), `_shared/auth.ts` answered — until the plane fix that
 * ships beside this file — exactly what it answers for an unknown token's
 * status, with its own words:
 *
 *     HTTP 401  {"error":"auth lookup failed"}
 *
 * `report()` counted any non-rate-limit 401 toward AUTH_FAILURES_BEFORE_REVOKE,
 * and `morning watch` polls every 15s, so two polls inside one plane-side fault
 * deleted the Mac's credential. Every Mac of every company polling through the
 * same fault unlinked itself, and each needed the owner to pair it again.
 *
 * The plane now answers 503 `auth_lookup_failed` for this. This file is the
 * other half: a Mac talking to a plane that has not been redeployed yet — or
 * any plane that still says "auth lookup failed" — must read those words as the
 * plane failing, which is what they say, and never as the credential failing.
 * The same carve-out the rate limit already has, for the same reason.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOME = process.env.HOME;
let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "morning-lookup-"));
  process.env.HOME = dir;
  process.env.MORNING_CREDENTIAL_STORE = "file";
});
afterEach(() => {
  process.env.HOME = HOME;
  rmSync(dir, { recursive: true, force: true });
});

async function freshCloud() {
  return import(`../lib/cloud.js?lookup-${Math.random().toString(36).slice(2)}`);
}

async function link(cloud) {
  cloud.saveCloudConfig({
    workspace_id: "ws-live",
    token: "stwin_test_token_value_padding_123456",
    api_base: "https://example.test/api/functions",
  });
  assert.equal(cloud.isLinked(), true, "fixture failed to link");
}

function serve(status, body) {
  globalThis.fetch = async () => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const meta = () => JSON.parse(readFileSync(join(dir, ".morning", "cloud.json"), "utf8"));

describe("the plane failing to look a token up is the plane failing", () => {
  it("four 401 'auth lookup failed' in a row keep the Mac linked, and none is counted", async () => {
    const cloud = await freshCloud();
    await link(cloud);
    serve(401, { error: "auth lookup failed" });
    for (let i = 0; i < 4; i += 1) {
      const res = await cloud.report("claim", { workspace_id: "ws-live" });
      assert.equal(res.ok, false);
      assert.notEqual(res.reason, "revoked_token",
        `poll ${i + 1}: a transient 'auth lookup failed' unlinked the Mac — revoked_at=${meta().revoked_at}`);
      assert.notEqual(res.reason, "auth_unconfirmed", `poll ${i + 1} was counted toward a revocation`);
    }
    assert.equal(cloud.isLinked(), true, "the credential did not survive a plane-side lookup failure");
    assert.equal(meta().revoked_at, undefined);
    assert.equal(meta().auth_failures, undefined, "a lookup failure was written into the revocation count");
  });

  it("a lookup failure between two real refusals does not make the second one the first", async () => {
    const cloud = await freshCloud();
    await link(cloud);
    serve(401, { error: "auth lookup failed" });
    await cloud.report("claim", { workspace_id: "ws-live" });
    serve(401, { error: "Unauthorized — unknown CLI token" });
    const first = await cloud.report("claim", { workspace_id: "ws-live" });
    assert.equal(first.reason, "auth_unconfirmed", "a lookup failure counted as the first of two refusals");
    assert.equal(cloud.isLinked(), true);
  });

  it("doctor reads it as the server failing, with the same classifier the worker uses", async () => {
    const cloud = await freshCloud();
    const c = cloud.classifyCloudRefusal(401, "auth lookup failed");
    assert.equal(c.credentialShaped, false, "doctor and the worker read a failed lookup as a revocation");
    assert.equal(c.planeDegraded, true);
    await link(cloud);
    const fetchImpl = async () => new Response(JSON.stringify({ error: "auth lookup failed" }), {
      status: 401, headers: { "content-type": "application/json" },
    });
    const probe = await cloud.probeCloud({ fetchImpl });
    assert.equal(probe.state, "server_error", `doctor told them ${probe.state} for a plane-side lookup failure`);
  });

  it("the plane's own 503 for it is never counted either", async () => {
    const cloud = await freshCloud();
    await link(cloud);
    serve(503, { error: "This credential could not be checked just now — nothing is revoked; try again in a moment.", reason: "auth_lookup_failed" });
    for (let i = 0; i < 3; i += 1) {
      const res = await cloud.report("claim", { workspace_id: "ws-live" });
      assert.equal(res.reason, undefined);
    }
    assert.equal(cloud.isLinked(), true);
  });
});

describe("NEGATIVE CONTROL — a real revocation still takes the credential", () => {
  it("two 401 'unknown CLI token' revoke, exactly as before", async () => {
    const cloud = await freshCloud();
    await link(cloud);
    serve(401, { error: "Unauthorized — unknown CLI token" });
    const first = await cloud.report("claim", { workspace_id: "ws-live" });
    assert.equal(first.reason, "auth_unconfirmed");
    const second = await cloud.report("claim", { workspace_id: "ws-live" });
    assert.equal(second.reason, "revoked_token", "a confirmed revocation did not revoke");
    assert.equal(cloud.isLinked(), false);
    assert.equal(existsSync(join(dir, ".morning", "cli.token.ws-live")), false, "the secret survived a revocation");
  });
});
