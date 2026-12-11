/**
 * Advance must not refuse missions mid-create (chat/hire race).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  missingContractDecision,
  CONTRACT_FREEZE_GRACE_MS,
} from "../base44/shared/twin.js";

describe("contract freeze grace", () => {
  it("skips young contract-less missions", () => {
    const now = Date.now();
    const d = missingContractDecision({
      created_date: new Date(now - 1_000).toISOString(),
    }, now);
    assert.equal(d.action, "skip");
  });

  it("refuses stale contract-less missions", () => {
    const now = Date.now();
    const d = missingContractDecision({
      created_date: new Date(now - CONTRACT_FREEZE_GRACE_MS - 1).toISOString(),
    }, now);
    assert.equal(d.action, "refuse");
  });

  it("refuses when created_date is missing (cannot prove youth)", () => {
    const d = missingContractDecision({}, Date.now());
    assert.equal(d.action, "refuse");
  });
});
