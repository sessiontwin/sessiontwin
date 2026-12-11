import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { internalAuthorized } from "../base44/shared/internal.js";
import { timingSafeEqualStr } from "../base44/shared/constant-time.js";

const ENV_KEYS = ["INTERNAL_SECRET", "CRON_SECRET", "ALLOW_OPEN_INTERNAL"];
const saved = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function reqWith(headerName, value) {
  return { headers: new Headers({ [headerName]: value }) };
}

test("fail closed without secret", () => {
  assert.equal(internalAuthorized(reqWith("x-cron-secret", "anything"), {}), false);
  assert.equal(internalAuthorized(null, { cron_secret: "x" }), false);
});

test("ALLOW_OPEN_INTERNAL=1 opens when no secret", () => {
  process.env.ALLOW_OPEN_INTERNAL = "1";
  assert.equal(internalAuthorized(null, {}), true);
});

test("matching CRON_SECRET allows via header", () => {
  process.env.CRON_SECRET = "cron-test-secret";
  assert.equal(internalAuthorized(reqWith("x-cron-secret", "cron-test-secret"), {}), true);
  assert.equal(internalAuthorized(reqWith("x-cron-secret", "wrong"), {}), false);
});

test("matching CRON_SECRET allows via body", () => {
  process.env.CRON_SECRET = "cron-test-secret";
  assert.equal(internalAuthorized(null, { cron_secret: "cron-test-secret" }), true);
  assert.equal(internalAuthorized(null, { _internal: "cron-test-secret" }), true);
});

/**
 * The internal secret was compared with `===`, three times. These endpoints
 * take the candidate straight off an unauthenticated request body
 * (repo/entry.js: `await req.json()` then internalAuthorized, before any auth),
 * so `===` was an online oracle for the secret's length and its longest
 * matching prefix. The comparison is now constant-time.
 *
 * A same-length wrong secret is the case that matters: a length mismatch
 * short-circuits by design (node:crypto.timingSafeEqual has the same contract),
 * so what must hold is that two same-length candidates are indistinguishable.
 */
test("SECRET: a wrong secret of the same length is rejected on every channel", () => {
  const real = "cron-test-secret";
  const wrong = "cron-test-secreT"; // same length, differs in the last char only
  const nearMiss = "cron-test-secrex"; // same length, longest common prefix
  assert.equal(wrong.length, real.length);
  assert.equal(nearMiss.length, real.length);
  process.env.CRON_SECRET = real;

  assert.equal(internalAuthorized(reqWith("x-cron-secret", wrong), {}), false);
  assert.equal(internalAuthorized(reqWith("x-internal-secret", wrong), {}), false);
  assert.equal(internalAuthorized(null, { _internal: wrong }), false);
  assert.equal(internalAuthorized(null, { cron_secret: wrong }), false);
  assert.equal(internalAuthorized(null, { cron_secret: nearMiss }), false);
});

test("SECRET: the correct secret is accepted on every channel", () => {
  const real = "cron-test-secret";
  process.env.CRON_SECRET = real;
  assert.equal(internalAuthorized(reqWith("x-cron-secret", real), {}), true);
  assert.equal(internalAuthorized(reqWith("x-internal-secret", real), {}), true);
  assert.equal(internalAuthorized(null, { _internal: real }), true);
  assert.equal(internalAuthorized(null, { cron_secret: real }), true);
});

test("SECRET: prefix and suffix of the real secret are rejected", () => {
  process.env.INTERNAL_SECRET = "cron-test-secret";
  assert.equal(internalAuthorized(null, { _internal: "cron-test-secre" }), false);
  assert.equal(internalAuthorized(null, { _internal: "cron-test-secrets" }), false);
  assert.equal(internalAuthorized(null, { _internal: "" }), false);
  assert.equal(internalAuthorized(null, { _internal: null }), false);
  assert.equal(internalAuthorized(null, {}), false);
});

test("SECRET: non-string candidates cannot coerce past the comparison", () => {
  process.env.INTERNAL_SECRET = "1234";
  assert.equal(internalAuthorized(null, { _internal: 1234 }), false);
  assert.equal(internalAuthorized(null, { _internal: ["1234"] }), false);
  assert.equal(internalAuthorized(null, { _internal: { toString: () => "1234" } }), false);
});

test("timingSafeEqualStr: equal strings match, everything else does not", () => {
  assert.equal(timingSafeEqualStr("abcdef", "abcdef"), true);
  assert.equal(timingSafeEqualStr("abcdef", "abcdeg"), false);
  assert.equal(timingSafeEqualStr("abcdef", "abcde"), false);
  assert.equal(timingSafeEqualStr("", ""), false, "a blank secret must never authorize a blank candidate");
  assert.equal(timingSafeEqualStr(undefined, undefined), false);
  assert.equal(timingSafeEqualStr(null, "abc"), false);
});
