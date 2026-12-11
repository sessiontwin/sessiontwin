/**
 * A sign-out whose session revocation was refused by the server is not a
 * sign-out. Before this, signOut() wrapped client.auth.logout() in a try
 * with an empty catch, then set location.href = "/" unconditionally — so a
 * founder whose session the server refused to revoke was shown the
 * signed-out shell while the session remained live.
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { signOut } from "../src/lib/session.js";

const store = new Map();
let navigatedTo;

beforeEach(() => {
  store.clear();
  navigatedTo = undefined;
  global.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => { store.set(k, v); },
    removeItem: (k) => { store.delete(k); },
  };
  global.location = {};
  Object.defineProperty(global.location, "href", {
    get() { return "/current"; },
    set(v) { navigatedTo = v; },
    configurable: true,
  });
});

afterEach(() => {
  delete global.localStorage;
  delete global.location;
});

test("a failed logout is thrown, not swallowed", async () => {
  const client = {
    auth: { logout: async () => { throw new Error("session revoke refused by server"); } },
  };
  await assert.rejects(() => signOut(client), /session revoke refused by server/);
});

test("no navigation happens when logout rejects", async () => {
  const client = {
    auth: { logout: async () => { throw new Error("network error"); } },
  };
  await assert.rejects(() => signOut(client));
  assert.equal(navigatedTo, undefined, "location.href must not be set when logout fails");
});

test("navigation to / happens only when logout succeeds", async () => {
  const client = {
    auth: { logout: async () => {} },
  };
  await signOut(client);
  assert.equal(navigatedTo, "/");
});
