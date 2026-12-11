/**
 * SEC-13 (audit 2026-11-13): A CODE WAITS FOR THEIR CONSENT.
 *
 * Until 2026-11-15 `GET /oauth/callback` minted the MCP authorization code and
 * 302'd it to the client's redirect URI the moment their Supabase sign-in
 * completed. The user never saw which client, or which redirect host, the user was
 * authorising — so a link to `/oauth/authorize` built by anyone who had
 * registered a client (registration is open) turned their sign-in into a code
 * for that client.
 *
 * Now the callback renders a consent page naming the client (its registered
 * `client_name`, or "unregistered client <id>") and the redirect host, and the
 * code is minted only by `POST /oauth/consent` on Approve. That POST is bound
 * to the pending authorization: one-time, five minutes, a CSRF token from the
 * page, a cookie set on their browser by the page, and this server's Origin.
 * Deny returns `error=access_denied` to the redirect URI (RFC 6749 §4.1.2.1).
 *
 * THE DISTINGUISHING OBSERVABLE: the callback's status and Location. Before the
 * fix it is 302 with `code=` in the Location; after, 200 with no Location, and
 * `oauthStore.codes` holds nothing until an Approve that passes every binding.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { oauthStore } from "../src/oauth/store.js";
import { sha256Base64Url } from "../src/oauth/crypto.js";
import { startFakeSupabase, withSupabaseEnv, passConsent } from "./fake-supabase-auth.js";

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "consent-test-pkce-verifier-0123456789-abcdefghij";
const CHALLENGE = sha256Base64Url(VERIFIER);
const SECRET = "consent-test-secret";

async function withDoor(fn) {
  const fake = await startFakeSupabase();
  const prev = { url: process.env.MCP_PUBLIC_URL, secret: process.env.OAUTH_JWT_SECRET };
  process.env.OAUTH_JWT_SECRET = SECRET;
  try {
    await withSupabaseEnv(fake, async () => {
      const server = createApp({ oauth: true });
      const listener = await new Promise((r) => { const l = server.listen(0, () => r(l)); });
      const base = `http://127.0.0.1:${listener.address().port}`;
      process.env.MCP_PUBLIC_URL = base;
      try {
        await fn({ base, fake });
      } finally {
        await new Promise((r) => listener.close(() => r()));
      }
    });
  } finally {
    await fake.close();
    if (prev.url === undefined) delete process.env.MCP_PUBLIC_URL; else process.env.MCP_PUBLIC_URL = prev.url;
    if (prev.secret === undefined) delete process.env.OAUTH_JWT_SECRET; else process.env.OAUTH_JWT_SECRET = prev.secret;
  }
}

async function register(base, client_name = "Consent Test Client") {
  const res = await fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name, redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: "none" }),
  });
  assert.equal(res.status, 201, "harness failure: registration refused");
  return res.json();
}

/** authorize → Supabase → the callback's own response (not followed). */
async function callback(base, clientId, state = "st-consent") {
  const authorize = await fetch(`${base}/oauth/authorize?client_id=${encodeURIComponent(clientId)}`
    + `&redirect_uri=${encodeURIComponent(CLAUDE_CALLBACK)}`
    + `&code_challenge=${CHALLENGE}&code_challenge_method=S256&state=${state}`, { redirect: "manual" });
  assert.equal(authorize.status, 302, "harness failure: authorize did not send the browser to Supabase");
  const supabase = await fetch(authorize.headers.get("location"), { redirect: "manual" });
  assert.equal(supabase.status, 302, "harness failure: the fake Supabase did not return a code");
  return fetch(supabase.headers.get("location"), { redirect: "manual" });
}

/** The consent page, read the way a browser holds it. */
async function consentPage(base, clientId) {
  const res = await callback(base, clientId);
  assert.equal(res.status, 200, `the callback did not render a consent page: ${res.status} ${res.headers.get("location") || ""}`);
  const html = await res.text();
  const pick = (name) => html.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1];
  const cookie = String(res.headers.get("set-cookie") || "").split(";")[0];
  assert.ok(pick("consent_id") && pick("csrf_token") && cookie, "harness failure: the consent page is missing its binding");
  return { res, html, consent_id: pick("consent_id"), csrf: pick("csrf_token"), cookie };
}

function post(base, fields, headers = {}) {
  return fetch(`${base}/oauth/consent`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields),
  });
}

describe("SEC-13: the callback shows them the client and the host, and mints nothing", () => {
  test("the callback answers a consent page, not a code", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const codesBefore = oauthStore.codes.size;
      const grantsBefore = oauthStore.grants.size;
      const res = await callback(base, client.client_id);
      assert.equal(res.headers.get("location"), null, `the callback still sends a code straight to the client: ${res.headers.get("location")}`);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, /data-field="client">Consent Test Client</, "the page does not name the client");
      assert.match(html, /data-field="redirect-host">claude\.ai</, "the page does not name the redirect host");
      assert.match(html, /value="approve"/);
      assert.match(html, /value="deny"/);
      assert.match(String(res.headers.get("content-security-policy")), /frame-ancestors 'none'/, "the consent page can be framed");
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.match(String(res.headers.get("set-cookie")), /HttpOnly/);
      assert.match(String(res.headers.get("set-cookie")), /SameSite=Strict/);
      assert.equal(oauthStore.codes.size, codesBefore, "a code was minted before the user approved");
      assert.equal(oauthStore.grants.size, grantsBefore, "a grant was held before the user approved");
    });
  });

  test("a client with no registered name is shown as 'unregistered client <id>', escaped", async () => {
    await withDoor(async ({ base }) => {
      const id = `raw-<b>client</b>-${Date.now()}`;
      oauthStore.saveClient({ client_id: id, redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: "none", created_at: Date.now() });
      const { html } = await consentPage(base, id);
      assert.match(html, /data-field="client">unregistered client raw-&lt;b&gt;client&lt;\/b&gt;-\d+</);
      assert.doesNotMatch(html, /<b>client<\/b>/, "the client id reached the page unescaped");
    });
  });
});

describe("SEC-13: Approve mints the code; Deny returns access_denied", () => {
  test("Approve: the code, the state and the issuer reach the redirect URI, and the code redeems with PKCE", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const res = await passConsent(await callback(base, client.client_id), { decision: "approve" });
      assert.equal(res.status, 302);
      const back = new URL(res.headers.get("location"));
      assert.equal(`${back.origin}${back.pathname}`, CLAUDE_CALLBACK);
      assert.equal(back.searchParams.get("state"), "st-consent");
      assert.equal(back.searchParams.get("iss"), base);
      const code = back.searchParams.get("code");
      assert.ok(code, "Approve sent no code");
      const tok = await fetch(`${base}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CLAUDE_CALLBACK, client_id: client.client_id, code_verifier: VERIFIER }),
      });
      assert.equal(tok.status, 200);
      assert.ok((await tok.json()).access_token);
    });
  });

  test("Deny: error=access_denied with the state, no code, no grant", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const cb = await callback(base, client.client_id);
      assert.equal(cb.status, 200, "harness: no consent page to deny");
      const codesBefore = oauthStore.codes.size;
      const grantsBefore = oauthStore.grants.size;
      const res = await passConsent(cb, { decision: "deny" });
      assert.equal(res.status, 302);
      const back = new URL(res.headers.get("location"));
      assert.equal(`${back.origin}${back.pathname}`, CLAUDE_CALLBACK);
      assert.equal(back.searchParams.get("error"), "access_denied");
      assert.equal(back.searchParams.get("state"), "st-consent");
      assert.equal(back.searchParams.get("code"), null);
      assert.equal(oauthStore.codes.size, codesBefore);
      assert.equal(oauthStore.grants.size, grantsBefore);
    });
  });
});

describe("SEC-13: the approval is bound to the pending authorization", () => {
  async function refusedAndNothingMinted(base, fields, headers) {
    const codesBefore = oauthStore.codes.size;
    const res = await post(base, fields, headers);
    assert.equal(res.headers.get("location"), null, "an unbound approval reached the client");
    assert.equal(oauthStore.codes.size, codesBefore, "an unbound approval minted a code");
    return res;
  }

  test("CONTROL: the honest POST, built by hand, is approved", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const p = await consentPage(base, client.client_id);
      const res = await post(base, { consent_id: p.consent_id, csrf_token: p.csrf, decision: "approve" }, { Cookie: p.cookie, Origin: base });
      assert.equal(res.status, 302);
      assert.ok(new URL(res.headers.get("location")).searchParams.get("code"));
    });
  });

  for (const [name, mutate] of [
    ["without the cookie the page set", (p, base) => [{ consent_id: p.consent_id, csrf_token: p.csrf, decision: "approve" }, { Origin: base }]],
    ["with a wrong CSRF token", (p, base) => [{ consent_id: p.consent_id, csrf_token: "x".repeat(43), decision: "approve" }, { Cookie: p.cookie, Origin: base }]],
    ["with no CSRF token", (p, base) => [{ consent_id: p.consent_id, decision: "approve" }, { Cookie: p.cookie, Origin: base }]],
    ["from another origin", (p) => [{ consent_id: p.consent_id, csrf_token: p.csrf, decision: "approve" }, { Cookie: p.cookie, Origin: "https://evil.example" }]],
    ["with neither Origin nor Referer", (p) => [{ consent_id: p.consent_id, csrf_token: p.csrf, decision: "approve" }, { Cookie: p.cookie }]],
  ]) {
    test(`an approval ${name} is refused, mints nothing, and spends the consent`, async () => {
      await withDoor(async ({ base }) => {
        const client = await register(base);
        const p = await consentPage(base, client.client_id);
        const [fields, headers] = mutate(p, base);
        const res = await refusedAndNothingMinted(base, fields, headers);
        assert.equal(res.status, 403);
        assert.equal(res.headers.get("x-sessiontwin-refusal"), "consent_not_bound");
        // One-time: even the honest answer cannot follow a refused one.
        const honest = await refusedAndNothingMinted(base, { consent_id: p.consent_id, csrf_token: p.csrf, decision: "approve" }, { Cookie: p.cookie, Origin: base });
        assert.equal(honest.status, 400);
        assert.equal(honest.headers.get("x-sessiontwin-refusal"), "authorization_session_lost");
      });
    });
  }

  test("another sign-in's cookie does not approve this one", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const mine = await consentPage(base, client.client_id);
      const theirs = await consentPage(base, client.client_id);
      const cookie = theirs.cookie.replace(`stwin_consent_${theirs.consent_id}`, `stwin_consent_${mine.consent_id}`);
      const res = await refusedAndNothingMinted(base, { consent_id: mine.consent_id, csrf_token: mine.csrf, decision: "approve" }, { Cookie: cookie, Origin: base });
      assert.equal(res.status, 403);
    });
  });

  test("an approval replayed after it succeeded is authorization_session_lost", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const p = await consentPage(base, client.client_id);
      const fields = { consent_id: p.consent_id, csrf_token: p.csrf, decision: "approve" };
      const headers = { Cookie: p.cookie, Origin: base };
      assert.equal((await post(base, fields, headers)).status, 302);
      const again = await refusedAndNothingMinted(base, fields, headers);
      assert.equal(again.status, 400);
      assert.equal(again.headers.get("x-sessiontwin-refusal"), "authorization_session_lost");
    });
  });

  test("an approval after five minutes is authorization_session_lost", async () => {
    await withDoor(async ({ base }) => {
      const client = await register(base);
      const p = await consentPage(base, client.client_id);
      const realNow = Date.now;
      const skew = 5 * 60 * 1000 + 1000;
      Date.now = () => realNow() + skew;
      try {
        const res = await refusedAndNothingMinted(base, { consent_id: p.consent_id, csrf_token: p.csrf, decision: "approve" }, { Cookie: p.cookie, Origin: base });
        assert.equal(res.status, 400);
        assert.equal(res.headers.get("x-sessiontwin-refusal"), "authorization_session_lost");
      } finally {
        Date.now = realNow;
      }
    });
  });
});
