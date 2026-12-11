/**
 * `grep -n "AbortSignal\|timeout\|AbortController" src/lib/os-api.js` finds
 * nothing — correctly, because `os-api.js` never calls `fetch` at all; every
 * one of its ~35 wrappers calls `invoke()` → `client.functions.invoke`, and
 * both real clients `src/lib/supabase-os-client.js` builds already route that
 * specific call through `fetchJsonWithTimeout`
 * (see `test/spa-an-edge-call-cannot-hang-forever.test.js`).
 *
 * What was NOT bounded: the nine `sb.auth.*` calls `createSupabaseAuthOsClient`
 * makes directly against `@supabase/auth-js` — `getUser` (`client.auth.me`),
 * `getSession`'s own silent refresh (`client.auth.isAuthenticated`),
 * `signInWithPassword`, `signUp`, `verifyOtp`, `resend`, `signInWithOAuth`,
 * `signInWithOtp`, `signOut`. Confirmed by reading the library, not assumed:
 * `node_modules/@supabase/auth-js/dist/module/lib/fetch.js`'s `_handleRequest`
 * calls a bare `fetcher(url, params)` with no `AbortController` and no
 * timeout option anywhere in the package. `client.auth.me()` is called from
 * `src/lib/session.js` (`requireAuth`, `ensureWorkspace`) and
 * `src/lib/connect.js` (three call sites) — on every page load, before a
 * single Edge Function is ever reached. A black-holed connection there
 * reproduces the exact "loading never becomes false" defect this file's
 * sibling test already closed for `client.functions.invoke`, one layer below
 * it.
 *
 * THE FIX: `createClient(url, key, {global: {fetch}})` is threaded by
 * `@supabase/supabase-js` into every `GoTrueClient` request (confirmed by
 * reading `SupabaseClient.js`'s constructor). `supabaseAuthFetch()` is the
 * bounded `fetch` `createSupabaseAuthOsClient` now hands `createClient` for
 * exactly that reason — and it is not a second implementation of "bounded
 * fetch": it calls `fetchJsonWithTimeout` (the same function the Edge-call
 * path already uses) and repackages its fully-read `{ok, status, json}` into
 * the minimal shape `@supabase/auth-js`'s own `looksLikeFetchResponse` checks
 * for (`status`, `ok`, a `json` function) — so there is exactly one bounded-
 * fetch implementation in this file, not two, and no lazy `.json()` for a
 * stalled body to hang on afterward.
 *
 * MUTATION PROOF (run by hand, not by this file):
 *   1. In src/lib/supabase-os-client.js, change `supabaseAuthFetch`'s body
 *      from calling `fetchJsonWithTimeout` back to a bare passthrough:
 *        `return async function timedAuthFetch(input, init) {
 *           const res = await fetch(input, init);
 *           return { ok: res.ok, status: res.status, json: () => res.json() };
 *         }`
 *   2. `node --test test/supabase-auth-calls-carry-the-same-deadline-as-edge-calls.test.js`
 *      → "a hung transport rejects with a named deadline error, not a
 *      forever-pending promise" and the real-socket stalled-body test both
 *      fail (the promise stays PENDING past the assertion window).
 *   3. Restore. Green again.
 *   Separately, remove `global: { fetch: supabaseAuthFetch() }` from the
 *   `createClient(...)` call in `createSupabaseAuthOsClient` → "the wiring:
 *   createSupabaseAuthOsClient hands createClient a bounded fetch" fails.
 *   Restore. Green again.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  supabaseAuthFetch,
  SUPABASE_AUTH_TIMEOUT_MS,
  EDGE_TIMEOUT_MS,
} from "../src/lib/supabase-os-client.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "src/lib/supabase-os-client.js"), "utf8");

/** Resolves to PENDING after `ms`, without holding the event loop open. */
function pendingAfter(ms) {
  return new Promise((resolve) => {
    setTimeout(() => resolve({ settled: "PENDING" }), ms).unref?.();
  });
}

/** What a promise DID within `ms` — resolved, rejected, or still pending. */
function outcomeWithin(promise, ms) {
  return Promise.race([
    promise.then((value) => ({ settled: "resolved", value }), (error) => ({ settled: "rejected", error })),
    pendingAfter(ms),
  ]);
}

async function withMockedFetch(mock, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function assertIsTheNamedDeadlineError(err) {
  assert.match(err.message, /did not answer within \d+s/);
  assert.match(err.message, /nothing here is known to have succeeded or failed/,
    "§38: a stopped request is Unknown, not a failure and not an empty answer");
  assert.notEqual(err.name, "AbortError", "the raw AbortError message describes nothing to a human");
}

describe("supabaseAuthFetch — the nine sb.auth.* call sites get the same ceiling as Edge calls", () => {
  it("SUPABASE_AUTH_TIMEOUT_MS is a real, named constant — not a fresh unexplained guess", () => {
    assert.match(SRC, /export const SUPABASE_AUTH_TIMEOUT_MS = EDGE_TIMEOUT_MS;/);
    assert.equal(SUPABASE_AUTH_TIMEOUT_MS, EDGE_TIMEOUT_MS, "declared identical to the Edge ceiling, on purpose");
  });

  it("a hung transport rejects with a named deadline error, not a forever-pending promise", async () => {
    // A real black-holed socket DOES honour the abort signal (the OS tears
    // the connection down); this mock has to do the same or it is testing
    // nothing that a real `fetch` would ever do — a mock that ignores
    // `init.signal` hangs regardless of any timeout logic underneath it.
    const hung = (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
    await withMockedFetch(
      hung,
      async () => {
        const started = Date.now();
        const outcome = await outcomeWithin(
          supabaseAuthFetch(50)("https://example.invalid/auth/v1/token", { method: "POST" }),
          5_000,
        );
        assert.notEqual(outcome.settled, "PENDING",
          "the call was never bounded — a hung sb.auth.* call would spin `loading` forever");
        assert.equal(outcome.settled, "rejected");
        assertIsTheNamedDeadlineError(outcome.error);
        assert.ok(Date.now() - started < 5_000, "the call was not bounded at all");
      },
    );
  });

  it("a normal response is untouched — status, ok, and the parsed body pass straight through", async () => {
    await withMockedFetch(
      async () => ({ ok: true, status: 200, json: async () => ({ access_token: "tok_1", user: { id: "u1" } }) }),
      async () => {
        const res = await supabaseAuthFetch(1_000)("https://x/auth/v1/token", { method: "POST" });
        assert.equal(res.ok, true);
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { access_token: "tok_1", user: { id: "u1" } });
      },
    );
  });

  it("an auth error response (4xx) still reaches the caller as itself, not as a timeout", async () => {
    await withMockedFetch(
      async () => ({ ok: false, status: 400, json: async () => ({ error: "invalid_grant", error_description: "Invalid login credentials" }) }),
      async () => {
        const res = await supabaseAuthFetch(1_000)("https://x/auth/v1/token", { method: "POST" });
        assert.equal(res.ok, false);
        assert.equal(res.status, 400);
        assert.deepEqual(await res.json(), { error: "invalid_grant", error_description: "Invalid login credentials" });
      },
    );
  });

  it("an ordinary network error is still an ordinary network error, never relabelled as a timeout", async () => {
    await withMockedFetch(
      async () => { throw new Error("Failed to fetch"); },
      async () => {
        await assert.rejects(
          () => supabaseAuthFetch(1_000)("https://x/auth/v1/token", { method: "POST" }),
          /Failed to fetch/,
        );
      },
    );
  });

  /**
   * Real socket, because the two-TCP-phase defect does not exist on a mocked
   * `fetch` — only a real server can answer headers and then stall the body,
   * the exact shape `fetchJsonWithTimeout`'s own header-comment (2026-09-06)
   * was rewritten to survive.
   */
  it("THE DEFECT ONE LAYER OVER: headers answer, the body never does — the auth path stops too", async () => {
    const srv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write("{"); // one byte, then silence, forever
    });
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${srv.address().port}/auth/v1/token`;
    try {
      const started = Date.now();
      const outcome = await outcomeWithin(
        supabaseAuthFetch(150)(url, { method: "POST" }),
        5_000,
      );
      assert.notEqual(outcome.settled, "PENDING",
        "the body read has no wall-clock ceiling on the auth path either");
      assert.equal(outcome.settled, "rejected");
      assertIsTheNamedDeadlineError(outcome.error);
      assert.ok(Date.now() - started < 5_000, "the call was not bounded at all");
    } finally {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    }
  });

  it("the wiring: createSupabaseAuthOsClient hands createClient a bounded fetch", () => {
    const at = SRC.indexOf("export function createSupabaseAuthOsClient(");
    assert.ok(at > -1, "HARNESS: createSupabaseAuthOsClient not found");
    const open = SRC.indexOf("{", SRC.indexOf(")", at));
    let depth = 0;
    let i = open;
    for (; i < SRC.length; i += 1) {
      if (SRC[i] === "{") depth += 1;
      else if (SRC[i] === "}") { depth -= 1; if (depth === 0) break; }
    }
    const body = SRC.slice(at, i + 1);
    const createClientAt = body.indexOf("createClient(url, anon, {");
    assert.ok(createClientAt > -1, "HARNESS: the createClient(...) call moved or was renamed");
    const createClientCall = body.slice(createClientAt, body.indexOf("});", createClientAt) + 3);
    assert.match(createClientCall, /global:\s*\{\s*fetch:\s*supabaseAuthFetch\(\)\s*\}/,
      "createSupabaseAuthOsClient no longer hands createClient a bounded fetch — "
      + "every sb.auth.* call is unbounded again");
  });
});
