import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  workspaceIdFromSession,
  sessionIsPaid,
  verifyWebhookSignature,
} from "../base44/shared/stripe.js";

describe("workspaceIdFromSession", () => {
  it("reads metadata first", () => {
    assert.equal(workspaceIdFromSession({
      metadata: { workspace_id: "ws-1" },
      client_reference_id: "ws-2",
    }), "ws-1");
  });

  it("falls back to client_reference_id", () => {
    assert.equal(workspaceIdFromSession({ client_reference_id: "ws-9" }), "ws-9");
  });
});

describe("sessionIsPaid", () => {
  it("accepts paid payment_status", () => {
    assert.equal(sessionIsPaid({ payment_status: "paid" }), true);
  });
  it("rejects unpaid", () => {
    assert.equal(sessionIsPaid({ payment_status: "unpaid" }), false);
  });
  it("rejects status complete without paid", () => {
    assert.equal(sessionIsPaid({ status: "complete", payment_status: "unpaid" }), false);
    assert.equal(sessionIsPaid({ status: "complete" }), false);
  });
});

describe("verifyWebhookSignature", () => {
  async function sign(body, secret, ts = String(Math.floor(Date.now() / 1000))) {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${body}`));
    const v1 = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return { ts, header: `t=${ts},v1=${v1}` };
  }

  it("verifies a valid Stripe-style signature", async () => {
    const secret = "whsec_test_secret";
    const body = '{"id":"evt_1"}';
    const { header } = await sign(body, secret);
    assert.equal(await verifyWebhookSignature(body, header, secret), true);
  });

  it("rejects tampered body", async () => {
    const secret = "whsec_test_secret";
    const body = '{"id":"evt_1"}';
    const { header } = await sign(body, secret);
    assert.equal(await verifyWebhookSignature('{"id":"evt_2"}', header, secret), false);
  });

  it("rejects stale timestamp outside skew window", async () => {
    const secret = "whsec_test_secret";
    const body = '{"id":"evt_1"}';
    const { header } = await sign(body, secret, "1234567890");
    assert.equal(await verifyWebhookSignature(body, header, secret), false);
  });
});
