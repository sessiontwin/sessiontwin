/**
 * A RATE LIMIT MUST NOT UNLINK THE MACHINE.
 *
 * Measured against production on 2026-08-11 with a valid `stsa_` service token,
 * three reads about four seconds apart:
 *
 *     HTTP 200
 *     HTTP 200
 *     HTTP 500  {"error":"Rate limit exceeded"}
 *
 * and, minutes earlier, the same token on the same endpoint:
 *
 *     HTTP 401  {"error":"Unauthorized — service-account token rejected"}
 *
 * Nothing was wrong with the token. The platform expresses its rate limit as a
 * 500 sometimes and as a 401 that blames the credential other times — and
 * `report()` called `revokeLocalCredential()` on ANY 401. `morning watch` polls
 * every 15 seconds. Two reads inside four seconds already trip the limit.
 *
 * So the failure was: ordinary polling → one 401 → local secret wiped → machine
 * unlinked → every future mission sits Ready forever, until a human notices and
 * runs `morning link` again. Overnight, that is the whole product.
 *
 * §14 already fixed this from the other side once — a mission-scoped 403 read
 * as credential revocation, taking the worker out of the fleet. The 403 branch
 * was narrowed then and the 401 branch was left alone, because nobody knew the
 * server would say 401 about something that heals in four seconds.
 *
 * The rule now: a revocation is CONFIRMED, never assumed.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOME = process.env.HOME;
let dir;

/* The credential lives under $HOME/.morning. Point HOME at a scratch directory
 * so this test can watch a real credential be kept or destroyed. */
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "morning-auth-"));
  process.env.HOME = dir;
  process.env.MORNING_CREDENTIAL_STORE = "file";
});
afterEach(() => {
  process.env.HOME = HOME;
  rmSync(dir, { recursive: true, force: true });
});

async function freshCloud() {
  // Fresh module instance per test: the meta path is resolved from HOME.
  return import(`../lib/cloud.js?auth-${Math.random().toString(36).slice(2)}`);
}

async function link(cloud, { token = "stwin_test_token_value_padding_123456" } = {}) {
  cloud.saveCloudConfig({
    workspace_id: "ws-live",
    token,
    api_base: "https://example.test/api/functions",
  });
  assert.equal(cloud.isLinked(), true, "fixture failed to link");
}

/** Answer every fetch with one canned response. */
function serve(status, body) {
  globalThis.fetch = async () => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("a credential survives what the platform says under load", () => {
  it("the exact production pair — 401 'token rejected' then 500 'Rate limit exceeded' — keeps the machine linked", async () => {
    const cloud = await freshCloud();
    await link(cloud);

    serve(401, { error: "Unauthorized — service-account token rejected" });
    const first = await cloud.report("claim", { workspace_id: "ws-live" });
    assert.equal(first.ok, false);
    assert.equal(first.reason, "auth_unconfirmed", "the first refusal was treated as a revocation");
    assert.equal(cloud.isLinked(), true, "one 401 unlinked the machine");

    serve(500, { error: "Rate limit exceeded" });
    const second = await cloud.report("claim", { workspace_id: "ws-live" });
    assert.equal(second.ok, false);
    assert.notEqual(second.reason, "revoked_token");
    assert.equal(cloud.isLinked(), true, "a rate limit unlinked the machine");
  });

  it("an explicit rate limit never counts, however many arrive", async () => {
    const cloud = await freshCloud();
    await link(cloud);
    for (const [status, error] of [[429, "Too Many Requests"], [500, "Rate limit exceeded"], [429, "rate limit"]]) {
      serve(status, { error });
      const res = await cloud.report("claim", { workspace_id: "ws-live" });
      assert.equal(res.reason, undefined, `${status} ${error} was counted as a credential failure`);
    }
    assert.equal(cloud.isLinked(), true);
  });

  it("a success clears the count — a lone 401 hours ago is not half a revocation", async () => {
    const cloud = await freshCloud();
    await link(cloud);

    serve(401, { error: "Unauthorized" });
    await cloud.report("claim", { workspace_id: "ws-live" });
    assert.equal(cloud.isLinked(), true);

    serve(200, { ok: true, empty: true });
    const good = await cloud.report("claim", { workspace_id: "ws-live" });
    assert.equal(good.ok, true);

    // The counter is back to zero, so the next 401 is again only the first.
    serve(401, { error: "Unauthorized" });
    await cloud.report("claim", { workspace_id: "ws-live" });
    assert.equal(cloud.isLinked(), true, "a 401 after a success behaved as the second failure");
  });
});

describe("a real revocation still takes the credential — fail closed", () => {
  it("NEGATIVE CONTROL — two consecutive 401s revoke, and say so", async () => {
    const cloud = await freshCloud();
    await link(cloud);

    serve(401, { error: "token revoked" });
    const first = await cloud.report("claim", { workspace_id: "ws-live" });
    assert.equal(first.reason, "auth_unconfirmed");
    assert.equal(cloud.isLinked(), true);

    const second = await cloud.report("claim", { workspace_id: "ws-live" });
    assert.equal(second.reason, "revoked_token", "a confirmed revocation did not revoke");
    assert.equal(cloud.isLinked(), false, "the credential survived a confirmed revocation");
  });

  it("the count survives a restart — two refusals is two, across processes", async () => {
    const first = await freshCloud();
    await link(first);
    serve(401, { error: "Unauthorized" });
    await first.report("claim", { workspace_id: "ws-live" });
    assert.equal(first.isLinked(), true);

    // A worker that crashed between the two refusals must not forget the first.
    const restarted = await freshCloud();
    await restarted.report("claim", { workspace_id: "ws-live" });
    assert.equal(restarted.isLinked(), false, "the first refusal was forgotten on restart");
  });

  it("a mission-scoped 403 still never touches the credential (§14, unchanged)", async () => {
    const cloud = await freshCloud();
    await link(cloud);
    for (let i = 0; i < 4; i += 1) {
      serve(403, { error: "claim_token required — this mission is leased to another machine" });
      const res = await cloud.report("close", { workspace_id: "ws-live", mission_id: "m1" });
      assert.equal(res.reason, undefined);
    }
    assert.equal(cloud.isLinked(), true, "a lease refusal unlinked the machine");
  });

  it("the wipe, when it happens, records why", async () => {
    const cloud = await freshCloud();
    await link(cloud);
    serve(401, { error: "token revoked by owner" });
    await cloud.report("claim", { workspace_id: "ws-live" });
    await cloud.report("claim", { workspace_id: "ws-live" });

    const meta = JSON.parse(readFileSync(join(dir, ".morning", "cloud.json"), "utf8"));
    assert.match(String(meta.revoke_reason), /token revoked by owner/);
    assert.ok(meta.revoked_at, "no revocation timestamp was written");
  });
});
