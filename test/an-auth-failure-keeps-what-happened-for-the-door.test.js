/**
 * An Auth failure reaches the /login door with WHAT HAPPENED still on it.
 *
 * `src/pages/Login.jsx` decides what the visitor reads from the exception,
 * never from its words (QA-30): `noAnswer(ex)` reads the HTTP status, the
 * error's name and `outcome_unknown`, and `failureSentence(ex, …)` says "The
 * sign-in backend did not answer." for a request that got no HTTP answer.
 *
 * The real client (`createSupabaseAuthOsClient`, src/lib/supabase-os-client.js)
 * used to rethrow every `{ error }` auth-js resolved as `new Error(message)`.
 * That dropped `status` (0 for no answer, the HTTP code otherwise) and `name`
 * (`AuthRetryableFetchError` for a fetch that never got an answer), so a
 * network failure on magic-link reached the door as a bare Error whose
 * message is the browser's "Failed to fetch" (Node: "fetch failed") — and
 * the door printed exactly that (audit 2026-11-13, QA FIXES follow-up).
 *
 * These arms build the REAL client against a local node:http server, and
 * run the door's OWN `noAnswer` / `failureSentence`, lifted out of
 * Login.jsx's source text (the file is JSX and not importable under node;
 * the extraction fails loudly if either function is renamed or moved).
 *
 *   1. magic link, the socket drops        -> "did not answer" (was: "fetch failed")
 *   2. password sign-in, the socket drops  -> "did not answer"
 *   control 3. magic link, 429 rate limit  -> the server's own sentence, status 429
 *   control 4. password, 400 bad password  -> the server's own sentence, status 400
 *
 * NOT_MEASURED: a real browser's "Failed to fetch" (Node's undici says
 * "fetch failed"; both are a rejected fetch with no status), a live GoTrue.
 */
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createSupabaseAuthOsClient } from "../src/lib/supabase-os-client.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOGIN_SRC = readFileSync(join(ROOT, "src/pages/Login.jsx"), "utf8");

/** Lift one top-level declaration out of Login.jsx, by its first line. */
function lift(startsWith) {
  const at = LOGIN_SRC.indexOf(startsWith);
  assert.ok(at >= 0, `HARNESS: Login.jsx no longer has \`${startsWith}\``);
  const end = startsWith.startsWith("const ")
    ? LOGIN_SRC.indexOf(";\n", at) + 1
    : LOGIN_SRC.indexOf("\n}\n", at) + 2;
  assert.ok(end > at, `HARNESS: could not find the end of \`${startsWith}\``);
  return LOGIN_SRC.slice(at, end);
}
const door = new Function(`${[
  lift("const DID_NOT_ANSWER ="),
  lift("function noAnswer(ex)"),
  lift("function failureSentence(ex, fallback)"),
].join("\n")}\nreturn { noAnswer, failureSentence, DID_NOT_ANSWER };`)();

const API_VERSION = { "x-supabase-api-version": "2024-01-01" };
let mode = "drop";
let srv;
let base;

before(async () => {
  srv = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const path = req.url.split("?")[0];
      if (mode === "drop" && req.method === "POST") { req.socket.destroy(); return; }
      if (req.method === "POST" && path === "/auth/v1/otp" && mode === "429") {
        res.writeHead(429, { "content-type": "application/json", ...API_VERSION });
        res.end(JSON.stringify({ code: "over_email_send_rate_limit", msg: "email rate limit exceeded" }));
        return;
      }
      if (req.method === "POST" && path === "/auth/v1/token" && mode === "400") {
        res.writeHead(400, { "content-type": "application/json", ...API_VERSION });
        res.end(JSON.stringify({ code: "invalid_credentials", msg: "Invalid login credentials" }));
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

const opened = [];
beforeEach(() => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  globalThis.window = {
    location: new URL("https://sessiontwin.ai/login"),
    history: { state: null, replaceState() {} },
    addEventListener() {}, removeEventListener() {},
    localStorage: globalThis.localStorage,
  };
  globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" };
});

afterEach(async () => {
  for (const c of opened.splice(0)) {
    c.supabase.auth.broadcastChannel?.close?.();
    await c.supabase.auth.stopAutoRefresh?.();
  }
  delete globalThis.localStorage;
  delete globalThis.window;
  delete globalThis.document;
});

function realClient() {
  const c = createSupabaseAuthOsClient({ url: base, anonKey: "anon-test-key", apiBase: `${base}/functions/v1` });
  opened.push(c);
  return c;
}

async function rejection(call) {
  try {
    await call();
  } catch (ex) {
    return ex;
  }
  assert.fail("the call resolved; this arm needs it to fail");
}

const NO_ANSWER_SENTENCE = () => `${door.DID_NOT_ANSWER} Nothing here is known to have happened; try again in a moment.`;

describe("an Auth failure keeps what happened for the door", () => {
  it("1. magic link, the socket drops: the door says the backend did not answer", async () => {
    mode = "drop";
    const ex = await rejection(() => realClient().auth.requestMagicLink("a@example.test", "https://sessiontwin.ai/login"));
    assert.equal(door.noAnswer(ex), true,
      `a dropped request must classify as no answer; got name=${ex?.name} status=${ex?.status} message=${ex?.message}`);
    assert.equal(door.failureSentence(ex, "fallback"), NO_ANSWER_SENTENCE());
    assert.doesNotMatch(door.failureSentence(ex, "fallback"), /fetch failed|Failed to fetch/);
  });

  it("2. password sign-in, the socket drops: the door says the backend did not answer", async () => {
    mode = "drop";
    const ex = await rejection(() => realClient().auth.loginViaEmailPassword("a@example.test", "pw"));
    assert.equal(door.noAnswer(ex), true,
      `got name=${ex?.name} status=${ex?.status} message=${ex?.message}`);
    assert.equal(door.failureSentence(ex, "fallback"), NO_ANSWER_SENTENCE());
  });

  it("control 3. magic link, 429: the server's own sentence, with its status", async () => {
    mode = "429";
    const ex = await rejection(() => realClient().auth.requestMagicLink("a@example.test", "https://sessiontwin.ai/login"));
    assert.equal(ex.status, 429);
    assert.equal(door.noAnswer(ex), false);
    assert.equal(door.failureSentence(ex, "fallback"), "email rate limit exceeded");
  });

  it("control 4. password sign-in, 400: the server's own sentence, with its status", async () => {
    mode = "400";
    const ex = await rejection(() => realClient().auth.loginViaEmailPassword("a@example.test", "pw"));
    assert.equal(ex.status, 400);
    assert.equal(door.noAnswer(ex), false);
    assert.equal(door.failureSentence(ex, "fallback"), "Invalid login credentials");
    assert.equal(ex.response?.data?.message, "Invalid login credentials", "the old response shape is kept");
  });
});
