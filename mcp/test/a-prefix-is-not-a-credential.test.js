/**
 * ANY BEARER STARTING WITH "stwin_" WALKED PAST THE WHOLE OAUTH SERVER.
 *
 * `resolveBearer` short-circuited on a six-character string prefix:
 *
 *     if (token.startsWith("stwin_")) {
 *       return { ok: true, ctx: {
 *         cliToken: token,
 *         accessToken: process.env.STWIN_ACCESS_TOKEN || null,
 *         workspaceId: process.env.STWIN_WORKSPACE_ID || null, sub: null } };
 *     }
 *
 * No signature, no lookup, no upstream call, no expiry — and then it handed the
 * caller the SERVER's own credentials out of the operator's environment.
 * `loadConfig` puts that access token into `SessionTwinClient`'s session, so a
 * stranger sending `Authorization: Bearer stwin_x` was acting AS THE OPERATOR:
 * reading their connected inbox, instructing the secretary chain, answering the
 * human-in-the-loop approvals this product exists to protect.
 *
 * Everything built around it is correct and was verified by the audit that found
 * this — dynamic client registration, PKCE REQUIRED (not merely accepted),
 * single-use authorization codes bound to client and redirect_uri, an
 * exact-match redirect allowlist with no widening at authorize time, a signed
 * JWT. All of it was decoration, on the one door a stranger reaches from the
 * internet, because six characters walked around it.
 *
 * THE PATH ITSELF IS LEGITIMATE. An operator running this locally passes their own
 * CLI token instead of completing an OAuth dance. What was missing is the only
 * thing that makes a string a credential: that it must MATCH. It is compared to
 * the configured `STWIN_TOKEN` in constant time, and with none configured there
 * is nothing to match against, so there is no pass-through at all.
 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { resolveBearer } from "../src/oauth/middleware.js";
import { secretEquals } from "../src/oauth/crypto.js";

const OPERATOR = "stwin_live_0123456789abcdef0123456789abcdef";
const saved = {};

function reqWith(bearer) {
  return { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} };
}

beforeEach(() => {
  for (const k of ["STWIN_TOKEN", "STWIN_ACCESS_TOKEN", "STWIN_WORKSPACE_ID"]) {
    saved[k] = process.env[k];
  }
  process.env.STWIN_TOKEN = OPERATOR;
  process.env.STWIN_ACCESS_TOKEN = "operator-session-token";
  process.env.STWIN_WORKSPACE_ID = "ws-operator";
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("THE DEFECT — a prefix walked in", () => {
  it("a bearer that merely LOOKS like a CLI token is refused", async () => {
    const r = await resolveBearer(reqWith("stwin_x"));
    assert.equal(r.ok, false, "any string starting with stwin_ was accepted");
    assert.equal(r.status, 401);
  });

  it("and it is never handed the operator's environment", async () => {
    const r = await resolveBearer(reqWith("stwin_not_the_real_one"));
    assert.equal(r.ok, false);
    assert.equal(r.ctx, undefined, "a refused caller was still given a context");
    assert.notEqual(JSON.stringify(r), JSON.stringify({ accessToken: "operator-session-token" }));
  });

  it("a near-miss of the real token is refused — no prefix credit", async () => {
    for (const near of [
      OPERATOR.slice(0, -1),
      `${OPERATOR}x`,
      OPERATOR.toUpperCase(),
      "stwin_",
      "stwin_live_",
    ]) {
      const r = await resolveBearer(reqWith(near));
      assert.equal(r.ok, false, `accepted a near-miss: ${near}`);
    }
  });

  it("with no STWIN_TOKEN configured there is no pass-through at all", async () => {
    delete process.env.STWIN_TOKEN;
    for (const t of ["stwin_x", OPERATOR, "stwin_"]) {
      const r = await resolveBearer(reqWith(t));
      assert.equal(r.ok, false, `accepted ${t} with nothing configured to match`);
    }
  });

  it("an empty configured token does not match an empty-ish bearer", async () => {
    process.env.STWIN_TOKEN = "";
    assert.equal((await resolveBearer(reqWith("stwin_"))).ok, false);
    assert.equal(secretEquals("", ""), false, "two empty secrets must not compare equal");
  });
});

describe("the operator's own token still works — this closed a hole, not a door", () => {
  it("the exact configured token is accepted", async () => {
    const r = await resolveBearer(reqWith(OPERATOR));
    assert.equal(r.ok, true, "the operator can no longer use their own CLI token");
    assert.equal(r.ctx.cliToken, OPERATOR);
  });

  it("and only then does it carry the environment that is theirs", async () => {
    const r = await resolveBearer(reqWith(OPERATOR));
    assert.equal(r.ctx.accessToken, "operator-session-token");
    assert.equal(r.ctx.workspaceId, "ws-operator");
    assert.equal(r.ctx.sub, "operator:cli", "the principal must be nameable, not null");
  });
});

describe("every other path is unchanged", () => {
  it("no bearer at all is still 401 when auth is required", async () => {
    assert.deepEqual(await resolveBearer(reqWith(null)), { ok: false, status: 401 });
  });

  it("no bearer is still allowed through when auth is not required", async () => {
    const r = await resolveBearer(reqWith(null), { requireAuth: false });
    assert.equal(r.ok, true);
    assert.equal(r.ctx, null);
  });

  it("a garbage non-stwin bearer is still 401 by JWT verification", async () => {
    const r = await resolveBearer(reqWith("not-a-jwt-at-all"));
    assert.equal(r.ok, false);
    assert.equal(r.status, 401);
  });
});

describe("the comparison is constant time and hash-based", () => {
  it("equal secrets compare equal, unequal ones do not", () => {
    assert.equal(secretEquals("abc", "abc"), true);
    assert.equal(secretEquals("abc", "abd"), false);
  });

  it("and secrets of DIFFERENT lengths compare without throwing", () => {
    // `timingSafeEqual` throws on unequal-length buffers; hashing first keeps
    // the comparison at 32 bytes so a length difference is not a side channel
    // and not an exception.
    assert.equal(secretEquals("short", "a-much-longer-secret-value"), false);
    assert.equal(secretEquals("a-much-longer-secret-value", "short"), false);
  });

  it("absent secrets are never equal", () => {
    for (const [a, b] of [[null, null], [undefined, ""], ["", null], [null, "x"]]) {
      assert.equal(secretEquals(a, b), false, `${String(a)} vs ${String(b)}`);
    }
  });
});
