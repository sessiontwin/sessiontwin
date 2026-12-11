/**
 * BILLING FAILS CLOSED, AND ONE STRIPE EVENT LANDS ONCE — through the
 * handlers that ship, not through stubs of them.
 *
 * The lane brief (p1/billing, 2026-10-01) asked for five properties. All five
 * already held at the MODULE level (`stripe-webhook.test.mjs`,
 * `stripe-checkout.test.mjs`, `a-claim-that-outlives-a-failed-write-…`), each
 * with the ledgers injected as stubs. What none of them executed is the
 * handler's own wiring: `stripe-webhook/index.ts` binds "once per event id" to
 * an INSERT into `idempotency_keys` and reads a 23505 as the duplicate, and
 * `billing/index.ts` owns the unconfigured refusal the SPA reads. This file
 * runs both handlers unmodified under Deno (`stripe-billing-lane-probe.mjs`).
 *
 * MEASURED BEFORE THIS FILE'S CHANGES (kept as the red):
 *   · the unconfigured checkout and the unconfigured webhook answered with
 *     NO machine-readable `reason` — `blocked.missing` said "stripe", which a
 *     client cannot tell from any other blocked{} on the plane;
 *   · a replayed event id was applied THREE times through the handler — three
 *     plan writes, three Stripe re-reads, three `stripe_events` rows for one
 *     event id — because the supabase fake held neither primary key the
 *     handler's idempotency rests on (`idempotency_keys (workspace_id, key)`,
 *     `stripe_events (event_id)`). Real Postgres holds both; nothing executed
 *     the handler against them, so the replay path through the handler had
 *     never run once.
 *
 * WHAT IS DELIBERATELY NOT CHANGED: the unconfigured CHECKOUT answers 501, not
 * 503. Two existing graders pin 501 (`stripe-checkout.test.mjs:192-218`,
 * `test/settings-stripe-honesty.test.js:187`) and this lane may not edit what
 * grades it. The webhook's unconfigured answer was already 503. The named
 * reason is added to both; the status code of the first is a decision for
 * whoever owns those graders, and it is reported, not taken.
 */
import { before, it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const read = (rel) => readFileSync(join(REPO, rel), "utf8");

const wh = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-webhook.ts")).href);
const sc = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-checkout.ts")).href);

// ── module level: the exact edges of Stripe's scheme ───────────────────────

const SECRET = "whsec_" + "lane_unit_not_a_real_secret";
const NOW = 1_760_000_000;
async function signAt(payload, ts, secret = SECRET) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`));
  return `t=${ts},v1=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

describe("the signature scheme, at its exact edges", () => {
  const payload = JSON.stringify({ id: "evt_edge", type: "ping" });

  it("a delivery exactly 300 s old is inside the tolerance, and 301 s is not", async () => {
    const header = await signAt(payload, NOW);
    const at300 = await wh.verifyStripeSignature({ payload, header, secret: SECRET, nowSec: NOW + 300 });
    assert.deepEqual(at300, { ok: true, reason: "verified" });
    const at301 = await wh.verifyStripeSignature({ payload, header, secret: SECRET, nowSec: NOW + 301 });
    assert.deepEqual(at301, { ok: false, reason: "timestamp_out_of_tolerance" });
    const ahead301 = await wh.verifyStripeSignature({ payload, header, secret: SECRET, nowSec: NOW - 301 });
    assert.deepEqual(ahead301, { ok: false, reason: "timestamp_out_of_tolerance" });
  });

  it("the mac is over `t.payload` — the same mac moved to another t is refused", async () => {
    const header = await signAt(payload, NOW);
    const mac = header.split("v1=")[1];
    const moved = `t=${NOW + 1},v1=${mac}`;
    const verdict = await wh.verifyStripeSignature({ payload, header: moved, secret: SECRET, nowSec: NOW });
    assert.deepEqual(verdict, { ok: false, reason: "signature_mismatch" });
    // And a mac over the payload ALONE — no `t.` prefix — is not Stripe's scheme.
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const bare = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)))]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
    const unbound = await wh.verifyStripeSignature({ payload, header: `t=${NOW},v1=${bare}`, secret: SECRET, nowSec: NOW });
    assert.deepEqual(unbound, { ok: false, reason: "signature_mismatch" });
  });

  it("a mac one hex digit off is refused, and so is the right mac in upper case", async () => {
    const header = await signAt(payload, NOW);
    const mac = header.split("v1=")[1];
    const flipped = mac.slice(0, -1) + (mac.endsWith("0") ? "1" : "0");
    assert.equal((await wh.verifyStripeSignature({ payload, header: `t=${NOW},v1=${flipped}`, secret: SECRET, nowSec: NOW })).ok, false);
    assert.equal((await wh.verifyStripeSignature({ payload, header: `t=${NOW},v1=${mac.toUpperCase()}`, secret: SECRET, nowSec: NOW })).ok, false);
  });

  it("the compare is the constant-time one, and it refuses on any difference", () => {
    const src = readFileSync(join(ROOT, "functions/_shared/stripe-webhook.ts"), "utf8");
    assert.match(src, /timingSafeEqualStr\(expected, candidate\)/);
    assert.equal(sc.timingSafeEqualStr("abcd", "abcd"), true);
    assert.equal(sc.timingSafeEqualStr("abcd", "abce"), false);
    assert.equal(sc.timingSafeEqualStr("abcd", "abc"), false);
    assert.equal(sc.timingSafeEqualStr("", ""), false);
  });

  it("no secret refuses before the header is read, by name", async () => {
    const out = await wh.runStripeWebhook({ rawBody: payload, signatureHeader: await signAt(payload, NOW), secret: undefined, nowSec: NOW,
      loadWorkspace: async () => { throw new Error("read a workspace with no secret"); },
      updateWorkspace: async () => { throw new Error("wrote a workspace with no secret"); } });
    assert.equal(out.status, 503);
    assert.equal(out.body.reason, "stripe_webhook_not_configured");
    assert.equal(out.body.processed, false);
  });

  it("runStripeAction's own unconfigured refusal carries the same named reason", async () => {
    const out = await sc.runStripeAction({ action: "create_checkout", workspaceId: "ws-1", email: "a@b.c", env: {} });
    assert.equal(out.body.reason, "stripe_not_configured");
    assert.equal(out.body.stripe_configured, false);
    assert.equal(out.body.checkout_url, null);
  });
});

// ── the fake's keys are the migrations' keys ────────────────────────────────

describe("the fake holds the two primary keys the replay guard rests on", () => {
  const fake = read("test/harness/supabase-plane/supabase-fake.js");
  const control = read("supabase/migrations/20260812190000_control_plane.sql");
  const ledgers = read("supabase/migrations/20260917100000_a_payment_is_redeemed_once_and_a_key_names_its_company.sql");

  it("idempotency_keys is keyed (workspace_id, key) in the migration and in the fake", () => {
    assert.match(control, /create table if not exists public\.idempotency_keys \([\s\S]*?primary key \(workspace_id, key\)/);
    assert.match(fake, /idempotency_keys:\s*\[\["workspace_id",\s*"key"\]\]/);
  });

  it("stripe_events is keyed by event_id in the migration and in the fake", () => {
    assert.match(ledgers, /create table if not exists public\.stripe_events \(\s*event_id\s+text primary key/);
    assert.match(fake, /stripe_events:\s*\[\["event_id"\]\]/);
  });
});

// ── executed: the two handlers that ship ────────────────────────────────────

describe("executed under Deno: billing and stripe-webhook, unmodified", () => {
  let probe = null;
  before(() => {
    try {
      const out = execFileSync("deno", ["run", "-A", join(REPO, "test/harness/supabase-plane/stripe-billing-lane-probe.mjs")], {
        cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
      });
      probe = { denoAvailable: true, results: JSON.parse(out.trim().split("\n").pop()) };
    } catch (err) {
      if (/ENOENT|not found/i.test(String(err?.message))) probe = { denoAvailable: false, results: null };
      else throw err;
    }
  });

  it("deno is installed, or this block proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "deno is not installed — every assertion in this block is NOT_MEASURED, not passing");
  });

  it("missing secret and price: status says stripe_configured false, with no URL and no price", () => {
    const s = probe.results.unconfigured.status;
    assert.equal(s.status, 200);
    assert.equal(s.stripe_configured, false);
    assert.equal(s.checkout_url, null);
    assert.equal(s.price_label, null);
    assert.deepEqual(s.missing_env, ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID"]);
  });

  it("missing secret and price: both checkout actions refuse with a NAMED reason and move nothing", () => {
    for (const action of ["create_checkout", "confirm_checkout"]) {
      const r = probe.results.unconfigured[action];
      assert.equal(r.status, 501, `${action}: ${JSON.stringify(r)}`);
      assert.equal(r.reason, "stripe_not_configured", `${action} named no reason: ${JSON.stringify(r)}`);
      assert.equal(r.ok, false);
      assert.equal(r.stripe_configured, false);
      assert.equal(r.checkout_url, null);
      assert.equal(r.plan_after, "free");
    }
  });

  it("a key with no price, or a price with no key, is not configured either", () => {
    const a = probe.results.unconfigured.key_without_price;
    assert.equal(a.reason, "stripe_not_configured");
    assert.equal(a.stripe_configured, false);
    assert.deepEqual(a.missing_env, ["STRIPE_PRICE_ID"]);
    const b = probe.results.unconfigured.price_without_key;
    assert.equal(b.reason, "stripe_not_configured");
    assert.deepEqual(b.missing_env, ["STRIPE_SECRET_KEY"]);
  });

  it("missing webhook secret: 503 by name, and a would-be-valid upgrade wrote nothing", () => {
    const w = probe.results.unconfigured.webhook;
    assert.equal(w.status, 503);
    assert.equal(w.reason, "stripe_webhook_not_configured");
    assert.equal(w.processed, false);
    assert.equal(w.plan_after, "free");
    assert.equal(probe.results.unconfigured.workspace_writes, 0);
    assert.equal(probe.results.unconfigured.stripe_events, 0);
    assert.equal(probe.results.unconfigured.idempotency_keys, 0);
    assert.equal(probe.results.unconfigured_fetches.stripe, 0, "Stripe was called with nothing configured");
    assert.deepEqual(probe.results.unconfigured_fetches.unexpected, []);
  });

  const untouched = (after) => {
    assert.equal(after.plan, "free");
    assert.equal(after.stripe_subscription_id, null);
    assert.equal(after.workspace_writes, 0);
    assert.equal(after.stripe_reads, 0);
    assert.deepEqual(after.stripe_events, []);
    assert.deepEqual(after.idempotency_keys, []);
    assert.equal(after.bystander_plan, "free");
  };

  it("a forged signature is 400 signature_mismatch and touches nothing", () => {
    const r = probe.results.forged;
    assert.equal(r.status, 400);
    assert.equal(r.reason, "signature_mismatch");
    assert.equal(r.verified, false);
    untouched(r.after);
  });

  it("a tampered body under a real signature is 400 and touches nothing", () => {
    assert.equal(probe.results.tampered.status, 400);
    assert.equal(probe.results.tampered.reason, "signature_mismatch");
    untouched(probe.results.tampered.after);
  });

  it("a stale timestamp, or one from the future, is 400 timestamp_out_of_tolerance", () => {
    for (const k of ["stale", "future"]) {
      assert.equal(probe.results[k].status, 400, k);
      assert.equal(probe.results[k].reason, "timestamp_out_of_tolerance", k);
      untouched(probe.results[k].after);
    }
    assert.equal(probe.results.unsigned.status, 400);
    assert.equal(probe.results.unsigned.reason, "no_signature_header");
    untouched(probe.results.unsigned.after);
  });

  it("a valid event moves exactly its own workspace's row, and records it once", () => {
    const r = probe.results.valid;
    assert.equal(r.status, 200);
    assert.equal(r.processed, true);
    assert.equal(r.plan_changed, true);
    const a = r.after;
    assert.equal(a.plan, "pro");
    assert.equal(a.stripe_customer_id, "cus_lane_a");
    assert.equal(a.stripe_subscription_id, "sub_lane_a");
    assert.equal(a.stripe_event_at, probe.results.event_created_iso);
    assert.equal(a.bystander_plan, "free");
    assert.equal(a.workspace_writes, 1);
    assert.equal(a.stripe_reads, 1, "the subscription was not re-read from Stripe before Pro");
    assert.deepEqual(a.stripe_events, [{
      event_id: "evt_lane_probe_upgrade", workspace_id: probe.results.workspace_id,
      resolution: "applied", plan: "pro", reason: "subscription_active",
    }]);
    assert.deepEqual(a.idempotency_keys, [{ workspace_id: probe.results.workspace_id, key: "stripe_event:evt_lane_probe_upgrade" }]);
  });

  it("a replayed event id is answered duplicate_event: no second write, no second Stripe read, no second row", () => {
    for (const k of ["replay", "replay_again"]) {
      const r = probe.results[k];
      assert.equal(r.status, 200, `${k}: ${JSON.stringify(r)}`);
      assert.equal(r.reason, "duplicate_event", `${k} was applied again: ${JSON.stringify(r)}`);
      assert.equal(r.after.plan, "pro");
      assert.equal(r.after.workspace_writes, 1, `${k} wrote the workspace again`);
      assert.equal(r.after.stripe_reads, 1, `${k} asked Stripe again about a finished event`);
      assert.equal(r.after.stripe_events.length, 1, `${k} recorded the event again`);
      assert.equal(r.after.idempotency_keys.length, 1, `${k} claimed the event again`);
    }
    assert.deepEqual(probe.results.configured_fetches.unexpected, []);
  });
});
