/**
 * A REPLY MAY NOT SWITCH THE SELECTED COMPANY.
 *
 * `createSupabaseAuthOsClient().functions.invoke` (src/lib/supabase-os-client.js)
 * wrote `json.workspace.id` into `stwin_workspace_id` after EVERY successful
 * call. The plane's `workspace` `get` answers `list[0]` for a signed-in user
 * (supabase/functions/workspace/index.ts, the `get`/`list`/`ensure` branch —
 * BACKLOG #91), not the workspace the request named. So a founder with two
 * companies who opened anything in company B — an employee card, Settings —
 * had their stored selection silently rewritten to company A by the answer.
 * Settings and ApproveMac then acted on A, and a Mac could be linked to the
 * wrong company without their doing anything wrong.
 *
 * The rule held here: a reply body is not a selection. The client writes the
 * stored id only when
 *   - the call created a company (`workspace` `create`) — its new id is the
 *     selection by definition, there is nothing to compare it with, or
 *   - the call was `workspace` `ensure` and no company was selected yet, or
 *   - the reply names exactly the workspace the request named.
 * Pages that switch companies call `setWorkspaceId` themselves.
 *
 * Arms 1-3 are red on a client that writes every reply; 4-6 are the controls
 * that keep the legitimate writes alive (a fix that never writes would pass
 * 1-3 and fail these).
 *
 * The REAL `createSupabaseAuthOsClient` and the real `createClient` are used.
 * `globalThis.fetch` is replaced by a stub that answers the two routes this
 * client reaches (GoTrue `GET /auth/v1/user` for the email cache, and
 * `POST /functions/v1/<name>`), so the file runs the same with or without
 * `--experimental-test-module-mocks` — `npm run test:ci` passes no such flag.
 * localStorage is a Map this file owns. No network, no credentials, no HOME.
 *
 * NOT_MEASURED: a real browser, and the live plane's answer.
 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createSupabaseAuthOsClient } from "../src/lib/supabase-os-client.js";

const WS_KEY = "stwin_workspace_id";
const BASE = "http://127.0.0.1:9";
const STORAGE_KEY = "sb-127-auth-token"; // auth-js: sb-<first host label>-auth-token
const EMAIL = "founder@example.test";
const now = Math.floor(Date.now() / 1000);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const USER = { id: "00000000-0000-0000-0000-0000000000a1", aud: "authenticated", email: EMAIL };
const ACCESS = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
  sub: USER.id, email: EMAIL, exp: now + 3600, aud: "authenticated", role: "authenticated", session_id: "s-1",
})}.sig`;

const WS_A = "ws-A-first-in-list";
const WS_B = "ws-B-the-one-they-chose";

let store;
let realFetch;
/** What the stubbed edge answers for the call that is running. */
let edgeReply;
const sent = [];
const opened = [];

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "x-supabase-api-version": "2024-01-01" },
  });
}

beforeEach(() => {
  store = new Map();
  sent.length = 0;
  edgeReply = { ok: true, workspace: { id: WS_A, name: "Company A" } };
  store.set(STORAGE_KEY, JSON.stringify({
    access_token: ACCESS, refresh_token: "refresh-test", token_type: "bearer",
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
  realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/auth/v1/user") return jsonResponse(200, USER);
    if (url.pathname.startsWith("/functions/v1/")) {
      sent.push({ name: url.pathname.slice("/functions/v1/".length), body: JSON.parse(init.body || "{}") });
      return jsonResponse(200, edgeReply);
    }
    return jsonResponse(404, { error: `no route ${url.pathname}` });
  };
});

afterEach(async () => {
  for (const c of opened.splice(0)) {
    c.supabase.auth.broadcastChannel?.close?.();
    await c.supabase.auth.stopAutoRefresh?.();
  }
  globalThis.fetch = realFetch;
  delete globalThis.localStorage;
  delete globalThis.window;
  delete globalThis.document;
});

function client() {
  const c = createSupabaseAuthOsClient({ url: BASE, anonKey: "anon-test-key", apiBase: `${BASE}/functions/v1` });
  opened.push(c);
  return c;
}

describe("a reply may not switch the selected company", () => {
  it("1. company B selected; `get` naming B answered with A leaves B selected", async () => {
    store.set(WS_KEY, WS_B);
    const res = await client().functions.invoke("workspace", { action: "get", workspace_id: WS_B });
    assert.equal(res.data.workspace.id, WS_A, "HARNESS: the stub did not answer with company A");
    assert.equal(sent.at(-1)?.body.workspace_id, WS_B, "HARNESS: the request did not name company B");
    assert.equal(store.get(WS_KEY), WS_B,
      "the plane's answer (list[0] = company A) overwrote their selection of company B — "
      + "Settings and ApproveMac now act on A");
  });

  it("2. company B selected; a call with the id injected by the client, answered with A, leaves B", async () => {
    store.set(WS_KEY, WS_B);
    await client().functions.invoke("workspace", { action: "employee_chat_list" });
    assert.equal(sent.at(-1)?.body.workspace_id, WS_B, "HARNESS: the stored id was not injected");
    assert.equal(store.get(WS_KEY), WS_B, "a reply naming another company switched their selection");
  });

  it("3. company B selected; `ensure` answered with A leaves B", async () => {
    store.set(WS_KEY, WS_B);
    await client().functions.invoke("workspace", { action: "ensure" });
    assert.equal(store.get(WS_KEY), WS_B, "`ensure` replaced a company the user had already chosen");
  });

  it("4. control: `create` stores the new company's id", async () => {
    store.set(WS_KEY, WS_B);
    edgeReply = { ok: true, workspace: { id: "ws-NEW", name: "New company" } };
    await client().functions.invoke("workspace", { action: "create", name: "New company" });
    assert.equal(store.get(WS_KEY), "ws-NEW", "creating a company no longer selects it");
  });

  it("5. control: `ensure` with nothing selected stores the answer", async () => {
    await client().functions.invoke("workspace", { action: "ensure" });
    assert.equal(sent.at(-1)?.body.workspace_id, undefined, "HARNESS: a workspace id was sent with nothing stored");
    assert.equal(store.get(WS_KEY), WS_A, "`ensure` on an empty browser no longer selects their company");
  });

  it("6. control: a reply naming exactly the requested company is stored", async () => {
    edgeReply = { ok: true, workspace: { id: WS_B, name: "Company B" } };
    await client().functions.invoke("workspace", { action: "get", workspace_id: WS_B });
    assert.equal(store.get(WS_KEY), WS_B, "a reply that matched the request was not stored");
  });
});
