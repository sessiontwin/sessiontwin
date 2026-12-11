import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { mapEventToStep } from "../lib/ledger.js";

describe("fleet ledger mapping", () => {
  it("maps StreamVerdict with stream_key in payload", () => {
    const step = mapEventToStep({
      type: "StreamVerdict",
      data: { stream_key: "alpha", status: "completed", detail: "verified" },
    });
    assert.ok(step);
    assert.equal(step.payload.stream_key, "alpha");
    assert.equal(step.payload.stream_status, "completed");
  });

  it("maps FleetRollup", () => {
    const step = mapEventToStep({
      type: "FleetRollup",
      data: { streams_pass: 2, streams_total: 2, parent_verdict: "PASS" },
    });
    assert.ok(step);
    assert.match(step.title, /Fleet rollup/);
  });
});
