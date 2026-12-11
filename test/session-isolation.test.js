/**
 * Browser session isolation — workspace id must not bleed across accounts.
 * Two Cursor tabs on the same origin share localStorage; switching users must
 * drop the old workspace binding so missions from workspace A never render
 * under workspace B's session.
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bindSessionUser, getWorkspaceId, setWorkspaceId } from "../src/lib/session.js";

const store = new Map();

beforeEach(() => {
  store.clear();
  global.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => { store.set(k, v); },
    removeItem: (k) => { store.delete(k); },
  };
});

afterEach(() => {
  delete global.localStorage;
});

test("switching users clears the bound workspace id", () => {
  bindSessionUser("alice@example.com");
  setWorkspaceId("ws-alice");
  assert.equal(getWorkspaceId(), "ws-alice");

  bindSessionUser("bob@example.com");
  assert.equal(getWorkspaceId(), null);
});

test("same user keeps workspace id", () => {
  bindSessionUser("alice@example.com");
  setWorkspaceId("ws-alice");
  bindSessionUser("alice@example.com");
  assert.equal(getWorkspaceId(), "ws-alice");
});

test("sign-out clears workspace and user keys", () => {
  bindSessionUser("alice@example.com");
  setWorkspaceId("ws-alice");
  bindSessionUser(null);
  assert.equal(getWorkspaceId(), null);
});

test("switching users drops the old id even when the Supabase client wrote the new email first", () => {
  // Audit F256: supabase-os-client.js me() stores the signed-in email under its
  // own EMAIL_KEY before any caller binds. When that key was also the one
  // bindSessionUser compared against, B's bind saw prev === next and kept A's id.
  const client = readFileSync(new URL("../src/lib/supabase-os-client.js", import.meta.url), "utf8");
  const clientKey = /const EMAIL_KEY = "([^"]+)"/.exec(client)?.[1];
  assert.ok(clientKey, "HARNESS: supabase-os-client.js EMAIL_KEY not found");
  assert.match(client, /writeLs\(EMAIL_KEY, email\);/, "HARNESS: me() no longer writes EMAIL_KEY");

  bindSessionUser("alice@example.com");
  setWorkspaceId("ws-alice");
  localStorage.setItem(clientKey, "bob@example.com"); // client.auth.me() for bob
  bindSessionUser("bob@example.com");
  assert.equal(getWorkspaceId(), null, "bob's session still carries alice's company id");
});
