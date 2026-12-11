/**
 * An outage is not a sign-out (QA-30 item 5).
 *
 * `requireAuth()` (src/lib/session.js) asks `connect()` (src/lib/connect.js)
 * whether this browser is signed in. When the sign-in backend did not answer,
 * `connect()` caught the failure and returned `mode: "demo"` like any other,
 * and `requireAuth()` sent a browser that still held a live session to
 * `/login?next=…` — an outage looked exactly like being signed out.
 *
 * These arms load the REAL session.js → connect.js → supabase-os-client.js
 * graph through Vite's SSR loader, so `import.meta.env` carries a Supabase
 * project the way a build does (node alone has no `import.meta.env`, so the
 * Supabase branch of connect() never runs under a plain import). The project
 * is a local node:http server that answers the way GoTrue does. The browser is
 * a stub whose localStorage is a Map this file owns; `location.href` records
 * where the page was sent.
 *
 *   1. signed in, GET /auth/v1/user drops the socket   -> no redirect; throws
 *      the named sentence with `offline: true`
 *   2. signed in, token expired, the refresh drops      -> the same
 *   3. signed in, GET /auth/v1/user answers 503         -> the same (a gateway
 *      5xx decided nothing about the session)
 *   control 4. GoTrue answers 403 session_not_found     -> /login, as before
 *   control 5. nothing stored                           -> /login, as before
 *   control 6. signed in, GoTrue answers                -> live client, no redirect
 *
 * NOT_MEASURED: how each page renders the sentence (they show a non-redirect
 * throw's message; not driven here), a real browser, a live GoTrue.
 */
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const API_VERSION = { "x-supabase-api-version": "2024-01-01" };
const EMAIL = "a@example.test";
const USER = { id: "00000000-0000-0000-0000-000000000001", aud: "authenticated", email: EMAIL };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (exp) => `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
  sub: USER.id, email: EMAIL, exp, aud: "authenticated", role: "authenticated", session_id: "s-1",
})}.sig`;

let mode = "drop";
let srv;
let base;
let vite;
let session;

before(async () => {
  srv = createHttpServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const path = req.url.split("?")[0];
      const json = (status, body) => {
        res.writeHead(status, { "content-type": "application/json", ...API_VERSION });
        res.end(JSON.stringify(body));
      };
      if (mode === "drop") { req.socket.destroy(); return; }
      if (mode === "503") return json(503, { message: "upstream unavailable" });
      if (mode === "403") return json(403, { code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" });
      if (req.method === "GET" && path === "/auth/v1/user") return json(200, USER);
      return json(404, { code: "not_found", msg: `no route ${req.method} ${path}` });
    });
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${srv.address().port}`;

  process.env.VITE_SUPABASE_URL = base;
  process.env.VITE_SUPABASE_ANON_KEY = "anon-test-key";
  process.env.VITE_SUPABASE_FUNCTIONS_URL = `${base}/functions/v1`;
  const { createServer } = await import("vite");
  vite = await createServer({
    root: ROOT,
    configFile: false,
    envFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  session = await vite.ssrLoadModule("/src/lib/session.js");
});

after(async () => {
  await vite?.close();
  srv.closeAllConnections?.();
  await new Promise((resolve) => srv.close(resolve));
  delete process.env.VITE_SUPABASE_URL;
  delete process.env.VITE_SUPABASE_ANON_KEY;
  delete process.env.VITE_SUPABASE_FUNCTIONS_URL;
});

const STORAGE_KEY = "sb-127-auth-token"; // auth-js: sb-<first host label>-auth-token
let store;
let sentTo;

function signedIn({ expired = false } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const exp = expired ? now - 60 : now + 3600;
  store.set(STORAGE_KEY, JSON.stringify({
    access_token: jwt(exp), refresh_token: "refresh-live", token_type: "bearer",
    expires_in: 3600, expires_at: exp, user: USER,
  }));
}

/* auth-js opens a BroadcastChannel per client in a "browser"; node keeps the
 * process alive on it, and the clients connect() builds are not reachable from
 * here to close. No channel: the multi-tab sync is not what is under test. */
const realBroadcastChannel = globalThis.BroadcastChannel;

beforeEach(() => {
  delete globalThis.BroadcastChannel;
  store = new Map();
  sentTo = undefined;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const loc = new URL("https://sessiontwin.ai/os");
  Object.defineProperty(loc, "href", { get() { return "https://sessiontwin.ai/os"; }, set(v) { sentTo = v; }, configurable: true });
  globalThis.window = {
    location: loc,
    history: { state: null, replaceState() {} },
    addEventListener() {}, removeEventListener() {},
    localStorage: globalThis.localStorage,
  };
  globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" };
  Object.defineProperty(globalThis, "location", { configurable: true, value: loc });
});

afterEach(() => {
  globalThis.BroadcastChannel = realBroadcastChannel;
  delete globalThis.localStorage;
  delete globalThis.window;
  delete globalThis.document;
  delete globalThis.location;
});

async function outcome() {
  try {
    return { resolved: await session.requireAuth("/os") };
  } catch (error) {
    return { error };
  }
}

function assertOffline(o, what) {
  assert.equal(sentTo, undefined, `${what}: the page was sent to ${sentTo} — an outage read as a sign-out`);
  assert.ok(o.error, `${what}: requireAuth resolved`);
  assert.equal(o.error.offline, true, `${what}: got "${o.error.message}"`);
  assert.equal(o.error.message, session.BACKEND_DID_NOT_ANSWER);
  assert.doesNotMatch(o.error.message, /^redirecting to /, "a page would swallow it as a redirect");
  assert.ok(store.has(STORAGE_KEY), `${what}: the stored session was removed`);
}

describe("an outage is not a sign-out", () => {
  it("1. signed in, GET /auth/v1/user drops: no redirect, the named sentence", async () => {
    mode = "drop";
    signedIn();
    assertOffline(await outcome(), "user drop");
  });

  /* auth-js retries a refresh that got no answer with backoff for up to 30s
   * (AUTO_REFRESH_TICK_DURATION_MS) before it gives up; this arm waits it out. */
  it("2. signed in, token expired, the refresh drops: no redirect, the named sentence", { timeout: 90_000 }, async () => {
    mode = "drop";
    signedIn({ expired: true });
    assertOffline(await outcome(), "refresh drop");
  });

  it("3. signed in, GET /auth/v1/user answers 503: no redirect, the named sentence", async () => {
    mode = "503";
    signedIn();
    assertOffline(await outcome(), "503");
  });

  it("control 4. GoTrue says the session is gone (403): /login, as before", async () => {
    mode = "403";
    signedIn();
    const o = await outcome();
    assert.equal(o.error?.message, "redirecting to sign in");
    assert.match(String(sentTo), /^\/login\?next=/);
  });

  it("control 5. nothing stored: /login, as before", async () => {
    mode = "ok";
    const o = await outcome();
    assert.equal(o.error?.message, "redirecting to sign in");
    assert.match(String(sentTo), /^\/login\?next=/);
  });

  it("control 6. signed in and GoTrue answers: the live client, no redirect", async () => {
    mode = "ok";
    signedIn();
    const o = await outcome();
    assert.ok(o.resolved, `requireAuth threw: ${o.error?.message}`);
    assert.equal(o.resolved.me.email, EMAIL);
    assert.equal(sentTo, undefined);
  });
});
