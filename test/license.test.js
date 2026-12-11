import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { validLicenseKey, mintLicenseKey } from "../base44/shared/license.js";

const SECRET_KEYS = ["LICENSE_SIGNING_SECRET", "MORNING_LICENSE_SECRET"];
const saved = {};

beforeEach(() => {
  for (const k of SECRET_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of SECRET_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function forgePublicSha256Key() {
  const body = "a".repeat(32);
  const data = new TextEncoder().encode(`morning-v1:${body}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `morn_${body}${hex.slice(0, 16)}`;
}

test("empty secret rejects all keys", async () => {
  assert.equal(await validLicenseKey(await forgePublicSha256Key()), false);
  assert.equal(await validLicenseKey("morn_" + "b".repeat(48)), false);
  await assert.rejects(() => mintLicenseKey(), /LICENSE_SIGNING_SECRET/);
});

test("secret is required — forged old public sha256 keys fail", async () => {
  process.env.LICENSE_SIGNING_SECRET = "test-signing-secret";
  const forged = await forgePublicSha256Key();
  assert.equal(await validLicenseKey(forged), false);
});

test("minted HMAC keys pass", async () => {
  process.env.LICENSE_SIGNING_SECRET = "test-signing-secret";
  const key = await mintLicenseKey();
  assert.match(key, /^morn_[a-f0-9]{48}$/);
  assert.equal(await validLicenseKey(key), true);
});

test("MORNING_LICENSE_SECRET also signs", async () => {
  process.env.MORNING_LICENSE_SECRET = "morning-fallback-secret";
  const key = await mintLicenseKey();
  assert.equal(await validLicenseKey(key), true);
});

test("tampered minted key fails", async () => {
  process.env.LICENSE_SIGNING_SECRET = "test-signing-secret";
  const key = await mintLicenseKey();
  const chars = key.split("");
  const i = key.length - 1;
  chars[i] = chars[i] === "0" ? "1" : "0";
  assert.equal(await validLicenseKey(chars.join("")), false);
});
