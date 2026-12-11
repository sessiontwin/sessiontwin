/**
 * Every Auth REFUSAL must reach the /login door as an Auth error, not a
 * TypeError.
 *
 * `supabaseAuthFetch()` (src/lib/supabase-os-client.js) is the `fetch` that
 * `createSupabaseAuthOsClient` hands `createClient({global: {fetch}})`, so it
 * is what `@supabase/auth-js` calls for every `sb.auth.*` request. On a
 * non-2xx answer auth-js 2.116.0 runs `handleError` (lib/fetch.js), which
 * calls `parseResponseAPIVersion(response)` (lib/helpers.js), which calls
 * `response.headers.get("x-supabase-api-version")` unconditionally. The
 * wrapper used to return `{ ok, status, json }` with no `headers`, so every
 * refusal threw `TypeError: Cannot read properties of undefined (reading
 * 'get')` instead of resolving `{ error }`:
 *
 *   - a wrong password                     -> TypeError, not invalid_credentials
 *   - a magic link for an unknown address  -> TypeError, so Login.jsx's
 *     AUTH_HAS_NO_SUCH_USER branch (src/pages/Login.jsx:91) never matches and
 *     the door cannot give every address the same answer
 *   - a dead session (session_not_found)   -> TypeError, and the dead session
 *     is never removed from storage
 *   - sign-out against a dead session      -> TypeError, and sign-out never
 *     clears storage
 *
 * These arms build the REAL `createClient` from this package's
 * node_modules, wired with the real `supabaseAuthFetch()`, against a local
 * node:http server that answers the way GoTrue does. No network, no
 * credentials, no HOME, no browser storage — the session lives in an
 * in-memory storage object this file owns.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { supabaseAuthFetch } from "../src/lib/supabase-os-client.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOGIN_SRC = readFileSync(join(ROOT, "src/pages/Login.jsx"), "utf8");

/*
 * Login.jsx does not export this regex. It is copied from
 * src/pages/Login.jsx:91, and the first test below proves the copy is still
 * the line the door runs, so the copy cannot drift silently.
 */
const AUTH_HAS_NO_SUCH_USER_LINE =
  "const AUTH_HAS_NO_SUCH_USER = /signups? not allowed for otp|otp_disabled/i;";
const AUTH_HAS_NO_SUCH_USER = /signups? not allowed for otp|otp_disabled/i;

const STORAGE_KEY = "stwin-test-auth-token";
const API_VERSION = { "x-supabase-api-version": "2024-01-01" };

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function liveSession() {
  const now = Math.floor(Date.now() / 1000);
  return JSON.stringify({
    access_token: "header.payload.signature",
    refresh_token: "refresh-1",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: now + 3600,
    user: { id: "00000000-0000-0000-0000-000000000001", aud: "authenticated", email: "a@example.test" },
  });
}

/** What GoTrue answers, by path. Each answer carries the API version header. */
function goTrueRefusal(req) {
  const path = req.url.split("?")[0];
  if (req.method === "POST" && path === "/auth/v1/token") {
    return [400, { code: "invalid_credentials", msg: "Invalid login credentials" }];
  }
  if (req.method === "POST" && path === "/auth/v1/otp") {
    return [422, { code: "otp_disabled", msg: "Signups not allowed for otp" }];
  }
  if (req.method === "GET" && path === "/auth/v1/user") {
    return [403, { code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" }];
  }
  if (req.method === "POST" && path === "/auth/v1/logout") {
    return [403, { code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" }];
  }
  return [404, { code: "not_found", msg: `no route ${req.method} ${path}` }];
}

let srv;
let base;
const seen = [];

before(async () => {
  srv = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push(`${req.method} ${req.url.split("?")[0]}`);
      const [status, body] = goTrueRefusal(req);
      res.writeHead(status, { "content-type": "application/json", ...API_VERSION });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  srv.closeAllConnections?.();
  await new Promise((resolve) => srv.close(resolve));
});

function client(storage) {
  return createClient(base, "anon-test-key", {
    auth: {
      storage,
      storageKey: STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: { fetch: supabaseAuthFetch(5_000) },
  });
}

/** Run an auth call and say what it DID: resolved with a value, or threw. */
async function outcome(call) {
  try {
    return { settled: "resolved", value: await call() };
  } catch (error) {
    return { settled: "threw", error };
  }
}

function assertResolved(o, what) {
  assert.equal(o.settled, "resolved",
    `${what} THREW instead of resolving { error }: ${o.error?.name}: ${o.error?.message}`);
}

describe("an Auth refusal reaches the door as an Auth error, never as a TypeError", () => {
  it("HARNESS: the regex copied here is still the line Login.jsx runs", () => {
    assert.ok(LOGIN_SRC.includes(AUTH_HAS_NO_SUCH_USER_LINE),
      "src/pages/Login.jsx no longer declares AUTH_HAS_NO_SUCH_USER as copied here — re-copy it");
  });

  it("(a) a wrong password resolves an AuthApiError with code invalid_credentials", async () => {
    const o = await outcome(() => client(memoryStorage()).auth.signInWithPassword({
      email: "a@example.test", password: "wrong",
    }));
    assertResolved(o, "signInWithPassword on 400");
    const { error } = o.value;
    assert.ok(error, "a refused sign-in resolved with no error at all");
    assert.equal(error.name, "AuthApiError");
    assert.equal(error.status, 400);
    assert.equal(error.code, "invalid_credentials");
    assert.equal(error.message, "Invalid login credentials");
  });

  it("(b) a magic link for an unknown address resolves an error the door's AUTH_HAS_NO_SUCH_USER matches", async () => {
    const o = await outcome(() => client(memoryStorage()).auth.signInWithOtp({
      email: "nobody@example.test", options: { shouldCreateUser: false },
    }));
    assertResolved(o, "signInWithOtp on 422");
    const { error } = o.value;
    assert.ok(error, "a refused magic link resolved with no error at all");
    assert.equal(error.name, "AuthApiError");
    assert.equal(error.code, "otp_disabled");
    assert.match(String(error.message), AUTH_HAS_NO_SUCH_USER,
      "Login.jsx cannot recognise this refusal, so the door would tell a stranger whether the address has an account");
  });

  it("(c) a dead session (403 session_not_found) resolves AuthSessionMissingError and is removed from storage", async () => {
    const storage = memoryStorage({ [STORAGE_KEY]: liveSession() });
    const o = await outcome(() => client(storage).auth.getUser());
    assertResolved(o, "getUser on 403 session_not_found");
    const { data, error } = o.value;
    assert.ok(error, "a dead session resolved with no error at all");
    assert.equal(error.name, "AuthSessionMissingError");
    assert.equal(data.user, null);
    assert.equal(storage.getItem(STORAGE_KEY), null,
      "the dead session is still in storage — every later call will present it again");
  });

  it("(d) sign-out against a dead session (403) resolves and clears storage", async () => {
    const storage = memoryStorage({ [STORAGE_KEY]: liveSession() });
    const o = await outcome(() => client(storage).auth.signOut());
    assertResolved(o, "signOut on 403");
    assert.equal(o.value.error, null, "auth-js treats a 403 on logout as signed out; nothing should be reported");
    assert.equal(storage.getItem(STORAGE_KEY), null,
      "sign-out did not clear the stored session — the user cannot sign out");
  });

  it("HARNESS: each arm actually reached the fake GoTrue (no arm passed without a request)", () => {
    for (const route of ["POST /auth/v1/token", "POST /auth/v1/otp", "GET /auth/v1/user", "POST /auth/v1/logout"]) {
      assert.ok(seen.includes(route), `no request reached ${route}; seen: ${seen.join(", ")}`);
    }
  });

  it("the wrapper's response carries headers, statusText and text() as well as json()", async () => {
    const res = await supabaseAuthFetch(5_000)(`${base}/auth/v1/token`, { method: "POST", body: "{}" });
    assert.equal(res.ok, false);
    assert.equal(res.status, 400);
    assert.equal(typeof res.headers?.get, "function", "no headers.get — auth-js handleError will throw");
    assert.equal(res.headers.get("x-supabase-api-version"), "2024-01-01");
    assert.equal(typeof res.statusText, "string");
    assert.deepEqual(await res.json(), { code: "invalid_credentials", msg: "Invalid login credentials" });
    assert.deepEqual(JSON.parse(await res.text()), { code: "invalid_credentials", msg: "Invalid login credentials" });
  });
});
