/**
 * An empty string must never authorize — the base44/shared/constant-time.js
 * invariant that the Edge re-implementations of timingSafeEqualStr and
 * timingSafeEqualHex must uphold.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const sc = await import(
  pathToFileURL(join(ROOT, "functions/_shared/stripe-checkout.ts")).href
);
const dp = await import(
  pathToFileURL(join(ROOT, "functions/_shared/device-pair.ts")).href
);

describe("empty secret never authorizes", () => {
  it("timingSafeEqualStr('', '') is false", () => {
    assert.strictEqual(sc.timingSafeEqualStr("", ""), false);
  });

  it("timingSafeEqualHex('', '') is false", () => {
    assert.strictEqual(dp.timingSafeEqualHex("", ""), false);
  });
});
