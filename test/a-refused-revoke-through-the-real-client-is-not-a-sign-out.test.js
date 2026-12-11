/**
 * A sign-out the server did not confirm is not a sign-out — through the REAL
 * client, not a stub.
 *
 * `test/a-sign-out-that-failed-is-not-a-sign-out.test.js` proves that
 * `signOut()` (src/lib/session.js) stops when `client.auth.logout()`
 * rejects. It proves it with a hand-written client whose `logout` throws. The
 * real client's `logout()` (src/lib/supabase-os-client.js) never threw:
 * `sb.auth.signOut()` from @supabase/auth-js RESOLVES `{ error }` when the
 * revoke is refused (a 500) or never arrives (the socket drops), and
 * `logout()` discarded that result. So on a shared machine the founder was
 * shown the signed-out shell while the server still held a live refresh
 * token for their session.
 *
 * These arms build the REAL `createSupabaseAuthOsClient` against a local
 * node:http server that answers the way GoTrue does, in a stubbed browser
 * whose localStorage is a Map this file owns. No network beyond 127.0.0.1,
 * no credentials, no HOME, no real browser storage.
 *
 * What is held:
 *   1. POST /auth/v1/logout answers 500     -> logout() rejects
 *   2. the socket drops before an answer    -> logout() rejects
 *   3. signOut(realClient) on a 500         -> rejects and never navigates
 *   control: a 403 (session already gone)  -> logout() resolves; auth-js
 *            treats it as signed out, and so does this product
 *   control: a 204 (revoke confirmed)       -> logout() resolves
 *
 * NOT_MEASURED: a live GoTrue, and a real browser's storage.
 */
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createSupabaseAuthOsClient } from "../src/lib/supabase-os-client.js";
import { signOut } from "../src/lib/session.js";

const EMAIL_KEY = "stwin_session_email";
const EMAIL = "a@example.test";
const STORAGE_KEY = "sb-127-auth-token"; // auth-js: sb-<first host label>-auth-token
const API_VERSION = { "x-supabase-api-version": "2024-01-01" };
const now = Math.floor(Date.now() / 1000);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const ACCESS = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
  sub: "00000000-0000-0000-0000-000000000001", email: EMAIL, exp: now + 3600,
  aud: "authenticated", role: "authenticated", session_id: "s-1",
})}.sig`;
const USER = { id: "00000000-0000-0000-0000-000000000001", aud: "authenticated", email: EMAIL };

/** How POST /auth/v1/logout answers for the arm that is running. */
let logoutMode = "500";
const seen = [];
let srv;
let base;

before(async () => {
  srv = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const path = req.url.split("?")[0];
      seen.push(`${req.method} ${path} ${req.method === "POST" && path === "/auth/v1/logout" ? logoutMode : ""}`.trim());
      if (req.method === "GET" && path === "/auth/v1/user") {
        res.writeHead(200, { "content-type": "application/json", ...API_VERSION });
        res.end(JSON.stringify(USER));
        return;
      }
      if (req.method === "POST" && path === "/auth/v1/logout") {
        if (logoutMode === "drop") { req.socket.destroy(); return; }
        if (logoutMode === "204") { res.writeHead(204, API_VERSION); res.end(); return; }
        const status = Number(logoutMode);
        const body = status === 403
          ? { code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" }
          : { code: "unexpected_failure", msg: "Unexpected failure, please check server logs for more information" };
        res.writeHead(status, { "content-type": "application/json", ...API_VERSION });
        res.end(JSON.stringify(body));
        return;
      }
      res.writeHead(404, { "content-type": "application/json", ...API_VERSION });
      res.end(JSON.stringify({ code: "not_found", msg: `no route ${req.method} ${path}` }));
    });
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  srv.closeAllConnections?.();
  await new Promise((resolve) => srv.close(resolve));
});

let store;
let navigatedTo;
const opened = [];

beforeEach(() => {
  store = new Map();
  navigatedTo = undefined;
  store.set(STORAGE_KEY, JSON.stringify({
    access_token: ACCESS, refresh_token: "refresh-live-secret", token_type: "bearer",
    expires_in: 3600, expires_at: now + 3600, user: USER,
  }));
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  globalThis.window = {
    location: new URL("https://sessiontwin.ai/os"),
    history: { state: null, replaceState() {} },
    addEventListener() {}, removeEventListener() {},
    localStorage: globalThis.localStorage,
  };
  globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" };
  /* session.js navigates with the bare global `location`. */
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: Object.defineProperty({}, "href", {
      get() { return "/os"; },
      set(v) { navigatedTo = v; },
      configurable: true,
    }),
  });
});

afterEach(async () => {
  for (const c of opened.splice(0)) {
    c.supabase.auth.broadcastChannel?.close?.();
    await c.supabase.auth.stopAutoRefresh?.();
  }
  delete globalThis.localStorage;
  delete globalThis.window;
  delete globalThis.document;
  delete globalThis.location;
});

/** The real client, signed in, with its email cache warm (so a clear is observable). */
async function signedInClient() {
  const client = createSupabaseAuthOsClient({ url: base, anonKey: "anon-test-key", apiBase: `${base}/functions/v1` });
  opened.push(client);
  assert.equal(await client.auth.isAuthenticated(), true, "HARNESS: the stored session was not read");
  for (let i = 0; i < 200 && store.get(EMAIL_KEY) !== EMAIL; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.get(EMAIL_KEY), EMAIL, "HARNESS: the email cache never warmed from GET /auth/v1/user");
  return client;
}

function logoutRequests(mode) {
  return seen.filter((s) => s === `POST /auth/v1/logout ${mode}`).length;
}

describe("a refused revoke through the real client is not a sign-out", () => {
  it("1. POST /auth/v1/logout answers 500: logout() rejects", async () => {
    logoutMode = "500";
    const client = await signedInClient();
    const before = logoutRequests("500");
    await assert.rejects(() => client.auth.logout(),
      "the server refused to revoke the session and logout() resolved — the founder is told the user is signed out while their refresh token is live");
    assert.equal(logoutRequests("500"), before + 1, "HARNESS: no logout request reached the fake GoTrue");
    assert.equal(store.get(EMAIL_KEY), EMAIL, "the email was cleared although the sign-out was not confirmed");
  });

  it("2. the socket drops before an answer: logout() rejects", async () => {
    logoutMode = "drop";
    const client = await signedInClient();
    const before = logoutRequests("drop");
    await assert.rejects(() => client.auth.logout(),
      "no answer came back and logout() resolved — nothing is known to have been revoked");
    assert.equal(logoutRequests("drop"), before + 1, "HARNESS: no logout request reached the fake GoTrue");
  });

  it("3. signOut(realClient) on a 500 rejects and never sets location.href", async () => {
    logoutMode = "500";
    const client = await signedInClient();
    await assert.rejects(() => signOut(client),
      "signOut() resolved over a refused revoke");
    assert.equal(navigatedTo, undefined, "location.href was set although the revoke was refused");
  });

  it("control: a 403 (session already gone on the server) still resolves and clears the email", async () => {
    logoutMode = "403";
    const client = await signedInClient();
    await client.auth.logout();
    assert.equal(store.get(EMAIL_KEY), undefined, "a completed sign-out left the email behind");
    assert.equal(store.get(STORAGE_KEY), undefined, "a completed sign-out left the session in storage");
  });

  it("control: a 204 (revoke confirmed) resolves, clears the email, and signOut() navigates to /", async () => {
    logoutMode = "204";
    const client = await signedInClient();
    await signOut(client);
    assert.equal(navigatedTo, "/");
    assert.equal(store.get(EMAIL_KEY), undefined, "a confirmed sign-out left the email behind");
    assert.equal(store.get(STORAGE_KEY), undefined, "a confirmed sign-out left the session in storage");
  });
});
