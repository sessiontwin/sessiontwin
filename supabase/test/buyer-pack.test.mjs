/**
 * Buyer pack — redaction + honesty (offline; no live secrets).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import {
  buildBuyerPack,
  verifyBuyerPackShape,
  redactRow,
  BUYER_PACK_FORMAT,
} from "../scripts/export-buyer-pack.mjs";

describe("buyer evidence pack", () => {
  it("redacts lease_holder and stsa tokens", () => {
    const row = redactRow({
      id: "m1",
      goal: "ship",
      lease_holder: "abc123digest",
      summary: "ok",
      note: "stsa_live_secret_value_here",
    });
    assert.equal(row.lease_holder, "[redacted]");
    assert.equal(row.note, "[redacted]");
    assert.equal(row.goal, "ship");
  });

  it("build + verify round-trip; refuse isolation LIVE fiction", () => {
    const pack = buildBuyerPack({
      workspaceId: "ws-1",
      tipSha: "26acf31",
      missions: [
        {
          id: "m1",
          status: "completed",
          goal: "buyer pack",
          done_when: "npm-test",
          lease_holder: "should-vanish",
        },
      ],
      approvals: [],
      objectives: [{ id: "o1", statement: "Ship buyer export", status: "open" }],
    });
    assert.equal(pack.format, BUYER_PACK_FORMAT);
    assert.equal(pack.missions[0].lease_holder, "[redacted]");
    assert.equal(pack.claims.isolation_live, false);
    assert.equal(verifyBuyerPackShape(pack).ok, true);

    const forged = { ...pack, claims: { ...pack.claims, isolation_live: true } };
    assert.equal(verifyBuyerPackShape(forged).ok, false);
  });

  it("detects sha256 tamper", () => {
    const pack = buildBuyerPack({
      workspaceId: "ws-1",
      missions: [{ id: "m1", goal: "x" }],
    });
    pack.missions[0].goal = "tampered";
    assert.equal(verifyBuyerPackShape(pack).ok, false);
  });
});
