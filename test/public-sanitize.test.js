import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { publicWorkspace, publicMission } from "../base44/shared/public-sanitize.js";

describe("public-sanitize", () => {
  it("strips credential and Stripe fields from workspace", () => {
    const out = publicWorkspace({
      id: "ws1",
      name: "Acme",
      cli_token_hash: "secret-hash",
      cli_token_prefix: "stwin_ab…",
      stripe_customer_id: "cus_x",
      stripe_subscription_id: "sub_y",
    });
    assert.equal(out.cli_token_hash, undefined);
    assert.equal(out.stripe_customer_id, undefined);
    assert.equal(out.stripe_subscription_id, undefined);
    assert.equal(out.cli_linked, true);
    assert.equal(out.cli_token_prefix, "stwin_ab…");
    assert.equal(out.name, "Acme");
  });

  it("strips lease_holder (claim token) from mission", () => {
    const out = publicMission({
      id: "m1",
      status: "running",
      lease_holder: "morning:host:TOKEN",
      leased_at: "2026-01-01T00:00:00.000Z",
      kind: "machine_queue",
    });
    assert.equal(out.lease_holder, undefined);
    assert.equal(out.lease_active, true);
    assert.equal(out.leased_at, "2026-01-01T00:00:00.000Z");
    assert.equal(out.kind, "machine_queue");
  });
});
