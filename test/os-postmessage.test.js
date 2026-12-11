import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isTrustedOsMessage, osPostTargetOrigin } from "../src/lib/os-postmessage.js";

describe("os-postmessage", () => {
  it("rejects wrong origin", () => {
    const ok = isTrustedOsMessage(
      { origin: "https://evil.example", data: { source: "stwin-vision", type: "approve" } },
      "stwin-vision",
      { origin: "http://localhost:8787" },
    );
    assert.equal(ok, false);
  });

  it("rejects matching origin + source without bound sourceWindow (fail closed)", () => {
    const ok = isTrustedOsMessage(
      { origin: "http://localhost:8787", data: { source: "stwin-vision", type: "ready" } },
      "stwin-vision",
      { origin: "http://localhost:8787" },
    );
    assert.equal(ok, false);
  });

  it("rejects wrong source even on same origin", () => {
    const iframe = {};
    const ok = isTrustedOsMessage(
      { origin: "http://localhost:8787", source: iframe, data: { source: "other", type: "ready" } },
      "stwin-vision",
      { origin: "http://localhost:8787", sourceWindow: iframe },
    );
    assert.equal(ok, false);
  });

  it("osPostTargetOrigin returns provided origin", () => {
    assert.equal(osPostTargetOrigin("http://localhost:8787"), "http://localhost:8787");
  });

  /* SEC-39: an unknown origin was answered with "*" — post to anyone. */
  it("osPostTargetOrigin never answers \"*\" — no origin is refused, not widened", () => {
    for (const bad of ["", "*", "  ", undefined, null]) {
      assert.throws(() => osPostTargetOrigin(bad === undefined ? "" : bad), /refusing to post to "\*"/, String(bad));
    }
  });

  it("rejects matching origin+source when sourceWindow does not match", () => {
    const iframe = {};
    const other = {};
    const ok = isTrustedOsMessage(
      { origin: "http://localhost:8787", source: other, data: { source: "stwin-vision", type: "hire" } },
      "stwin-vision",
      { origin: "http://localhost:8787", sourceWindow: iframe },
    );
    assert.equal(ok, false);
  });

  it("accepts when sourceWindow matches", () => {
    const iframe = {};
    const ok = isTrustedOsMessage(
      { origin: "http://localhost:8787", source: iframe, data: { source: "stwin-vision", type: "hire" } },
      "stwin-vision",
      { origin: "http://localhost:8787", sourceWindow: iframe },
    );
    assert.equal(ok, true);
  });
});
