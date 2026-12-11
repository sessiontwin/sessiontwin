import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  mintPairId,
  mintExchangeToken,
  hashExchangeToken,
  devicePairIsActive,
  DEVICE_PAIR_TTL_MS,
} from "../base44/shared/device-pair.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("device-pair", () => {
  it("mints opaque ids and exchange tokens", () => {
    const id = mintPairId();
    const tok = mintExchangeToken();
    assert.match(id, /^[a-f0-9]{24}$/);
    assert.match(tok, /^stpair_[a-f0-9]{48}$/);
    assert.notEqual(mintPairId(), mintPairId());
  });

  it("hashes exchange tokens stably", async () => {
    const tok = mintExchangeToken();
    const a = await hashExchangeToken(tok);
    const b = await hashExchangeToken(tok);
    assert.equal(a, b);
    assert.equal(a.length, 64);
    assert.notEqual(a, await hashExchangeToken(`${tok}x`));
  });

  it("compares digests in constant time", async () => {
    const { timingSafeEqualHex } = await import("../base44/shared/device-pair.js");
    const a = await hashExchangeToken("stpair_abc");
    assert.equal(timingSafeEqualHex(a, a), true);
    assert.equal(timingSafeEqualHex(a, `${a.slice(0, -1)}0`), false);
    assert.equal(timingSafeEqualHex(a, "short"), false);
  });

  it("treats consumed or expired pairs as inactive", () => {
    const now = Date.now();
    assert.equal(devicePairIsActive({
      device_pair_id: "abc",
      device_pair_secret_hash: "h",
      device_pair_status: "pending",
      device_pair_expires_at: new Date(now + DEVICE_PAIR_TTL_MS).toISOString(),
    }, now), true);
    assert.equal(devicePairIsActive({
      device_pair_id: "abc",
      device_pair_secret_hash: "h",
      device_pair_status: "consumed",
      device_pair_expires_at: new Date(now + DEVICE_PAIR_TTL_MS).toISOString(),
    }, now), false);
    assert.equal(devicePairIsActive({
      device_pair_id: "abc",
      device_pair_secret_hash: "h",
      device_pair_status: "pending",
      device_pair_expires_at: new Date(now - 1000).toISOString(),
    }, now), false);
  });

  it("create_device_pair refuses a live pending pair unless replace is true", () => {
    const src = readFileSync(join(root, "base44/functions/workspace/entry.js"), "utf8");
    assert.match(src, /devicePairIsActive\(ws\) && body\.replace !== true/);
    assert.match(src, /a device pair is already pending/);
  });
});
