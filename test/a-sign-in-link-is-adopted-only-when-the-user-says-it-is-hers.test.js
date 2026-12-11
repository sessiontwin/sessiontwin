/**
 * SIGN-IN CSRF (security audit 2026-11-13, SEC-14 / team note W1).
 *
 * `createSupabaseAuthOsClient` used to hand any `#access_token=…&refresh_token=…
 * &type=magiclink|invite|signup` hash to `setSession` the moment the page
 * loaded, whenever the browser had no session. Anyone could send them
 * `/login#<their own tokens>` and the user was silently signed into THEIR account.
 *
 * Now the link is held, the user is shown "Continue as <email>" (the email read
 * from the unverified token — display only), and nothing reaches the server
 * until the user clicks it. "Not me" drops it.
 *
 * The distinguishing observable: the number of requests to GoTrue's /user
 * endpoint (what `setSession` calls to check the token) BEFORE the user confirms —
 * 1 on the vulnerable client, 0 now — and `isAuthenticated()` before confirming
 * (true on the vulnerable client with a cooperating server, false now).
 *
 * Runs the REAL client and installed @supabase/auth-js against a stubbed
 * window and a stubbed fetch. NOT_MEASURED: a live GoTrue redirect in a browser.
 */
import { test, describe, it, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { implicitLinkPrompt } from "../src/lib/supabase-os-client.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SUPABASE_URL = "http://127.0.0.1:9";
const now = Math.floor(Date.now() / 1000);
const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
const fakeJwt = (sub, email) =>
  `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub, email, exp: now + 3600, aud: "authenticated", role: "authenticated" })}.sig`;
const linkFor = (jwt, refresh, type) =>
  `#access_token=${jwt}&refresh_token=${refresh}&expires_in=3600&token_type=bearer&type=${type}`;
const ATTACKER_LINK = linkFor(fakeJwt("user-m", "mallory@example.com"), "refresh-m-secret", "magiclink");

describe("implicitLinkPrompt — what the confirmation step says", () => {
  it("names the account the SERVER returned, never one decoded from the link", () => {
    assert.deepEqual(
      implicitLinkPrompt({ access_token: fakeJwt("u", "them@company.com"), type: "invite" }, { id: "user-m", email: "Mallory@Example.com" }),
      { type: "invite", email: "mallory@example.com", userId: "user-m", continueLabel: "Continue as mallory@example.com", warning: "" });
  });
  it("no server answer is no prompt — a link nobody vouched for is not offered", () => {
    assert.equal(implicitLinkPrompt({ access_token: fakeJwt("u", "them@company.com"), type: "magiclink" }, null), null);
    assert.equal(implicitLinkPrompt({ access_token: fakeJwt("u", "them@company.com"), type: "magiclink" }, { email: "them@company.com" }), null);
  });
  /* Round 3 (re-verifier): these used to get a generic "Continue with the
   * account in this link" and were adopted on one click — the user confirmed an
   * account the user was never shown. A link whose account cannot be named is
   * not offered at all. */
  it("an account with no address, or one unfit to display, is no prompt — never a generic label", () => {
    for (const bad of [undefined, "", "no-at-sign", "a b@example.com", "<x>@example.com", "x\n@example.com",
      `${"a".repeat(250)}@example.com`, 7]) {
      assert.equal(implicitLinkPrompt({ type: "magiclink" }, { id: "u", email: bad }), null, String(bad));
    }
  });
  it("an address with non-ASCII letters is shown with its domain in punycode, and a warning", () => {
    const p = implicitLinkPrompt({ type: "magiclink" }, { id: "u", email: "mallory@ex\u0430mple.com" });
    const ascii = new URL("http://ex\u0430mple.com").hostname;
    assert.ok(ascii.startsWith("xn--"), "HARNESS: the domain did not punycode");
    assert.equal(p.email, `mallory@${ascii}`);
    assert.equal(p.continueLabel, `Continue as mallory@${ascii}`);
    assert.match(p.warning, /not only plain letters/i);
    assert.match(p.warning, /mallory@ex\u0430mple\.com/, "the warning does not name the address as the server sent it");
    const local = implicitLinkPrompt({ type: "magiclink" }, { id: "u", email: "m\u0430llory@example.com" });
    assert.match(local.warning, /not only plain letters/i, "a look-alike letter before the @ went unwarned");
    assert.equal(implicitLinkPrompt({ type: "magiclink" }, { id: "u", email: "mallory@example.com" }).warning, "",
      "a plain address was warned about");
  });
  it("no link, or a type nobody sends by email, is no prompt", () => {
    assert.equal(implicitLinkPrompt(null, { id: "u", email: "b@example.com" }), null);
    assert.equal(implicitLinkPrompt({ type: "recovery" }, { id: "u", email: "b@example.com" }), null);
  });
});

/* ---- the real client ---- */

const opened = [];
after(async () => {
  for (const c of opened) {
    c.supabase.auth.broadcastChannel?.close?.();
    await c.supabase.auth.stopAutoRefresh?.();
  }
});

let userCalls = 0;
let refreshCalls = 0;
/* Round 3: the users the stub /user answers with, in order; then Mallory. */
let serverUsers = [];
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
beforeEach(() => {
  userCalls = 0;
  refreshCalls = 0;
  serverUsers = [];
  /* A cooperating GoTrue: any token it is shown is valid. This is the
   * attacker's best case — his tokens are real. */
  globalThis.fetch = async (input) => {
    const url = String(input?.url || input);
    if (url.includes("/auth/v1/token") && url.includes("refresh_token")) {
      refreshCalls += 1;
      return new Response(JSON.stringify({
        access_token: fakeJwt("user-m", "mallory@example.com"), refresh_token: "refresh-m-rotated",
        expires_in: 3600, expires_at: now + 3600, token_type: "bearer",
        user: { id: "user-m", email: "mallory@example.com", aud: "authenticated" },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("/auth/v1/user")) {
      userCalls += 1;
      const user = serverUsers.shift() || { id: "user-m", email: "mallory@example.com" };
      return new Response(JSON.stringify({ aud: "authenticated", ...user }),
        { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
  };
});

async function openPage(suffix) {
  const store = new Map();
  const loc = new URL(`https://sessiontwin.ai/login${suffix}`);
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.window = {
    location: loc,
    history: { state: null, replaceState: (_s, _t, url) => { loc.href = new URL(url, loc.href).href; } },
    addEventListener() {}, removeEventListener() {},
    localStorage: globalThis.localStorage,
  };
  globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" };
  const mod = await import(pathToFileURL(join(ROOT, "src/lib/supabase-os-client.js")).href);
  const client = mod.createSupabaseAuthOsClient({ url: SUPABASE_URL, anonKey: "anon", apiBase: `${SUPABASE_URL}/functions/v1` });
  opened.push(client);
  return { client, loc, mod, store };
}

test("someone else's magic link in an empty browser is NOT adopted on load — the user is asked first", async () => {
  const { client, loc, store } = await openPage(ATTACKER_LINK);
  const said = await client.auth.linkOutcome();
  assert.equal(await client.auth.isAuthenticated(), false,
    "the browser was signed into the link's account without their saying the link was theirs");
  /* The server WAS asked whose link it is (round 2: the label must be its
   * answer), but nothing reached their browser's storage. */
  assert.equal(userCalls, 1, "HARNESS: the link was never checked with the server");
  assert.deepEqual([...store.keys()].filter((k) => /auth-token/.test(k)), [],
    "a session was stored before the user confirmed");
  assert.equal(said.outcome, "needs_confirmation");
  assert.equal(said.email, "mallory@example.com");
  assert.equal(said.continueLabel, "Continue as mallory@example.com");
  assert.ok(!loc.hash.includes("refresh-m-secret"), "the held link's refresh token is still in the address bar");
  /* "Not me": the link is dropped, and a later confirm cannot adopt it. */
  assert.equal((await client.auth.discardLink()).outcome, "discarded");
  assert.equal((await client.auth.confirmLink()).outcome, "discarded");
  assert.equal(await client.auth.isAuthenticated(), false);
  assert.equal(userCalls, 1, "a discarded link was sent to the server again");
});

test("their own magic link still signs them in — once the user clicks Continue", async () => {
  const { client } = await openPage(ATTACKER_LINK);
  assert.equal((await client.auth.linkOutcome()).outcome, "needs_confirmation");
  const done = await client.auth.confirmLink();
  assert.equal(done.outcome, "adopted", `confirming did not adopt: ${JSON.stringify(done)}`);
  assert.equal(userCalls, 2, "HARNESS: adopting never asked the (stub) server to check the token");
  assert.equal(await client.auth.isAuthenticated(), true);
  assert.equal((await client.auth.linkOutcome()).outcome, "adopted");
});

test("a second client in the same page load (StrictMode) still asks — the hash is gone but the link is held", async () => {
  const first = await openPage(ATTACKER_LINK);
  await first.client.auth.linkOutcome();
  assert.equal(first.loc.hash, "", "HARNESS: the first client did not clear the hash");
  /* Same module, same load, hash already cleared. */
  const second = first.mod.createSupabaseAuthOsClient({ url: SUPABASE_URL, anonKey: "anon", apiBase: `${SUPABASE_URL}/functions/v1` });
  opened.push(second);
  const said = await second.auth.linkOutcome();
  assert.equal(said.outcome, "needs_confirmation");
  assert.equal(await second.auth.isAuthenticated(), false);
  await second.auth.discardLink();
  /* Once answered, a third client in the same load has nothing to ask. */
  const third = first.mod.createSupabaseAuthOsClient({ url: SUPABASE_URL, anonKey: "anon", apiBase: `${SUPABASE_URL}/functions/v1` });
  opened.push(third);
  assert.equal((await third.auth.linkOutcome()).outcome, "none");
});

test("Login renders the confirmation and only adopts on the Continue click", () => {
  const src = readFileSync(join(ROOT, "src/pages/Login.jsx"), "utf8");
  assert.match(src, /said\?\.outcome === "needs_confirmation"/, "Login never reads that a link is waiting for them");
  const panel = src.slice(src.indexOf('panel === "confirmLink"'));
  assert.ok(src.includes('panel === "confirmLink"'), "Login has no confirmation panel");
  assert.match(panel, /continueLabel/, "the button does not say whose account the user continues as");
  assert.match(panel, /confirmLink\(\)/, "Continue does not adopt the link");
  assert.match(panel, /Not me/);
  assert.match(panel, /discardLink\(\)/, "Not me does not drop the link");
});

/* Round 2 (independent verifier, 2026-11-13). The first fix labelled the
 * button from the link's UNVERIFIED access token. An unsigned, expired token
 * naming their address beside the attacker's REAL refresh token showed
 * "Continue as them@company.com" — and auth-js `_setSession` goes straight to
 * a refresh with an expired access token, so confirming adopted the
 * attacker's session. The label must be the account the SERVER returns. */
test("a forged token naming their address cannot borrow their name for the attacker's refresh token", async () => {
  const forged = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "x", email: "them@company.com", exp: 1 })}.AAAA`;
  const { client } = await openPage(linkFor(forged, "mallory-real-refresh", "magiclink"));
  const said = await client.auth.linkOutcome();
  assert.equal(await client.auth.isAuthenticated(), false, "signed in before the user confirmed anything");
  assert.notEqual(said.email, "them@company.com", "the button names an address the server never vouched for");
  assert.doesNotMatch(String(said.continueLabel), /them@company\.com/, `label: ${said.continueLabel}`);
  assert.equal(said.outcome, "needs_confirmation");
  assert.equal(said.email, "mallory@example.com", "the label is not the account the server returned");
  /* What the user confirms is what the user gets. */
  const done = await client.auth.confirmLink();
  assert.equal(done.outcome, "adopted");
  const user = (await client.supabase.auth.getSession()).data.session?.user;
  assert.equal(user?.email, said.email, "the adopted account is not the one the user was shown");
});

/* Round 3 (re-verifier). The adopted-user check had no test: removing it
 * stayed green. A server that answers one account when the link is checked
 * and another when it is adopted must not leave their signed in as the second. */
test("the account adopted must be the account the user confirmed — a switch between check and adopt is undone", async () => {
  serverUsers = [{ id: "user-a", email: "a@example.com" }, { id: "user-b", email: "b@example.com" }];
  const { client } = await openPage(ATTACKER_LINK);
  const said = await client.auth.linkOutcome();
  assert.equal(said.email, "a@example.com", "HARNESS: the stub's first answer was not what the user was shown");
  const done = await client.auth.confirmLink();
  assert.equal(userCalls, 2, "HARNESS: adopting never asked the server");
  assert.equal(done.outcome, "refused_invalid", `adopted an account the user was not shown: ${JSON.stringify(done)}`);
  assert.equal(await client.auth.isAuthenticated(), false, "left signed in as the account the user never confirmed");
});

test("a link whose account has no address, or an over-long one, is refused — not adopted under a generic label", async () => {
  for (const user of [{ id: "user-x" }, { id: "user-y", email: `${"a".repeat(250)}@example.com` }]) {
    serverUsers = [user];
    const { client } = await openPage(ATTACKER_LINK);
    const said = await client.auth.linkOutcome();
    assert.equal(said.outcome, "refused_invalid", `${JSON.stringify(user)}: ${JSON.stringify(said)}`);
    assert.match(said.message, /could not tell which account/);
    assert.equal((await client.auth.confirmLink()).outcome, "refused_invalid");
    assert.equal(await client.auth.isAuthenticated(), false);
  }
});

test("a look-alike address reaches the confirmation with its warning, and Login shows it", async () => {
  serverUsers = [{ id: "user-m", email: "mallory@ex\u0430mple.com" }];
  const { client } = await openPage(ATTACKER_LINK);
  const said = await client.auth.linkOutcome();
  assert.equal(said.outcome, "needs_confirmation");
  assert.match(said.email, /^mallory@xn--/);
  assert.match(said.warning, /not only plain letters/i);
  await client.auth.discardLink();
  const src = readFileSync(join(ROOT, "src/pages/Login.jsx"), "utf8");
  assert.match(src.slice(src.indexOf('panel === "confirmLink"')), /pendingLink\.warning/, "Login never shows the warning");
  assert.match(src, /warning: said\.warning/, "Login drops the warning from the outcome");
});
