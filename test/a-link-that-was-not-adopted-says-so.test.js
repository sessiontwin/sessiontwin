/**
 * AUDIT F216 — A SIGN-IN LINK THAT WAS NOT ADOPTED SAYS SO, AND DOES NOT STAY
 * IN THE ADDRESS BAR.
 *
 * `createSupabaseAuthOsClient` adopts an invite / magic-link hash only into an
 * empty browser (review 2026-09-24). What it did NOT do on refusal:
 *   · clear the hash — `replaceState` ran only on success, so another
 *     account's access AND refresh token stayed in the address bar and, once
 *     Login navigated with location.assign, in back-history;
 *   · tell anyone — the refusal's named error was read by nothing, so Login
 *     saw mode "live" and sent B into A's company believing the user had accepted
 *     their invite;
 *   · read GoTrue's error redirect (`error_code=otp_expired`,
 *     `error_description=…`) at all — an expired link gave a plain sign-in
 *     form with no sentence saying the link failed.
 *
 * This runs the REAL client and the installed @supabase/auth-js against a
 * stubbed window, with no server listening (127.0.0.1:9): a stored session is
 * read locally, and any token check fails at the socket.
 *
 * NOT_MEASURED: a live GoTrue redirect in a browser.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SUPABASE_URL = "http://127.0.0.1:9";
const STORAGE_KEY = "sb-127-auth-token";
const now = Math.floor(Date.now() / 1000);
const fakeJwt = (sub, email) => {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b({ alg: "HS256", typ: "JWT" })}.${b({ sub, email, exp: now + 3600, aud: "authenticated", role: "authenticated" })}.sig`;
};
const linkFor = (jwt, refresh, type) =>
  `#access_token=${jwt}&refresh_token=${refresh}&expires_in=3600&token_type=bearer&type=${type}`;
const B_LINK = linkFor(fakeJwt("user-b", "b@example.com"), "refresh-b-secret", "invite");

/* auth-js opens a BroadcastChannel per client in a "browser"; left open it
 * keeps node --test from ever exiting. */
const opened = [];
after(async () => {
  for (const c of opened) {
    c.supabase.auth.broadcastChannel?.close?.();
    await c.supabase.auth.stopAutoRefresh?.();
  }
});

/** A browser at /login<suffix>, optionally with A already signed in. */
async function openLogin(suffix, { signedInAsA = false } = {}) {
  const store = new Map();
  if (signedInAsA) {
    store.set(STORAGE_KEY, JSON.stringify({
      access_token: fakeJwt("user-a", "a@example.com"), refresh_token: "refresh-a",
      expires_at: now + 3600, expires_in: 3600, token_type: "bearer",
      user: { id: "user-a", email: "a@example.com", aud: "authenticated" },
    }));
  }
  const history = [];
  const loc = new URL(`https://sessiontwin.ai/login${suffix}`);
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.window = {
    location: loc,
    history: {
      state: null,
      replaceState: (_s, _t, url) => { loc.href = new URL(url, loc.href).href; history.push(loc.href); },
    },
    addEventListener() {}, removeEventListener() {},
    localStorage: globalThis.localStorage,
  };
  globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" };
  const mod = await import(pathToFileURL(join(ROOT, "src/lib/supabase-os-client.js")).href);
  const client = mod.createSupabaseAuthOsClient({ url: SUPABASE_URL, anonKey: "anon", apiBase: `${SUPABASE_URL}/functions/v1` });
  opened.push(client);
  return { client, loc, history };
}

async function outcomeOf(client) {
  assert.equal(typeof client.auth.linkOutcome, "function",
    "nothing on the client exposes what happened to the link — Login cannot say it was ignored");
  return client.auth.linkOutcome();
}

test("B's invite in A's browser: refused by name, and B's tokens leave the address bar", async () => {
  const { client, loc } = await openLogin(B_LINK, { signedInAsA: true });
  assert.equal(await client.auth.isAuthenticated(), true, "HARNESS: A's stored session was not read");
  assert.ok(!loc.hash.includes("refresh-b-secret"),
    `B's refresh token is still in the URL: ${loc.hash.slice(0, 60)}…`);
  const said = await outcomeOf(client);
  assert.equal(said.outcome, "refused_session_present");
  assert.match(said.message, /another account is already signed in/i);
});

/* Review of the first F216 patch: "another account is already signed in"
 * was said whenever ANY session was present — so A opening their OWN magic link
 * (or an invite for their own account) in their own browser was stopped by a
 * sentence that is false. The link's account is compared with the one here. */
test("A's own magic link in A's browser: no refusal, no false sentence, and the link leaves the bar", async () => {
  const { client, loc } = await openLogin(
    linkFor(fakeJwt("user-a", "a@example.com"), "refresh-a-again", "magiclink"),
    { signedInAsA: true },
  );
  assert.equal(await client.auth.isAuthenticated(), true, "HARNESS: A's stored session was not read");
  assert.ok(!loc.hash.includes("refresh-a-again"), `the link's refresh token is still in the URL: ${loc.hash.slice(0, 60)}…`);
  const said = await outcomeOf(client);
  assert.notEqual(said.outcome, "refused_session_present",
    "their own link in their own browser was called another account's");
  assert.equal(said.outcome, "already_signed_in");
  assert.equal(said.message, "", `a sentence was shown for a link that is theirs: ${said.message}`);
});

test("an invite for the account already signed in is not called another account's either", async () => {
  const { client } = await openLogin(
    linkFor(fakeJwt("user-a", "a@example.com"), "refresh-a-invite", "invite"),
    { signedInAsA: true },
  );
  const said = await outcomeOf(client);
  assert.equal(said.outcome, "already_signed_in");
  assert.doesNotMatch(said.message, /another account/i);
});

test("a link whose account cannot be read, over a session, is refused without naming another account", async () => {
  const { client, loc } = await openLogin(linkFor("not-a-jwt", "refresh-x-secret", "invite"), { signedInAsA: true });
  const said = await outcomeOf(client);
  assert.ok(!loc.hash.includes("refresh-x-secret"), "the refused tokens are still in the URL");
  assert.equal(said.outcome, "refused_session_unknown");
  assert.doesNotMatch(said.message, /another account/i, "a claim nothing measured");
  assert.match(said.message, /already signed in/i);
});

test("a link whose tokens the server cannot accept is refused by name, and cleared", async () => {
  const { client, loc } = await openLogin(B_LINK);
  assert.equal(await client.auth.isAuthenticated(), false);
  assert.ok(!loc.hash.includes("refresh-b-secret"), "the refused tokens are still in the URL");
  const said = await outcomeOf(client);
  assert.equal(said.outcome, "refused_invalid");
  assert.match(said.message, /could not be used/);
});

test("GoTrue's otp_expired redirect is read, said in our words, and cleared", async () => {
  const { client, loc } = await openLogin(
    "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired",
  );
  const said = await outcomeOf(client);
  assert.equal(said.outcome, "error_from_url");
  assert.match(said.message, /expired or was already used/);
  assert.ok(!loc.hash.includes("error_code"), `the error is still in the URL: ${loc.hash}`);
});

test("the URL's own prose is never shown — an unknown error code gets a fixed sentence", async () => {
  const { client } = await openLogin("?error=server_error&error_code=weird&error_description=Re-enter+your+card+at+evil.example");
  const said = await outcomeOf(client);
  assert.equal(said.outcome, "error_from_url");
  assert.doesNotMatch(said.message, /evil\.example|Re-enter/);
});

/* GitHub's own ?error=&error_description= on /github/callback (no
 * error_code) is GithubCallback's to read, not a sign-in link's failure. */
test("GitHub's error redirect on /github/callback is not read as a sign-in link, nor stripped", async () => {
  const { client, loc } = await openLogin("?error=access_denied&error_description=The+user+has+denied");
  const said = await outcomeOf(client);
  assert.equal(said.outcome, "none");
  assert.match(loc.search, /error_description=/, "the callback's own error was stripped from the address bar");
});

test("a page with no link says nothing about one", async () => {
  const { client } = await openLogin("?next=%2Fos");
  const said = await outcomeOf(client);
  assert.equal(said.outcome, "none");
});

test("Login reads the outcome before it sends a signed-in browser on", () => {
  const src = readFileSync(join(ROOT, "src/pages/Login.jsx"), "utf8");
  const start = src.indexOf("const link = await connect();");
  const live = src.indexOf('if (link.mode === "live") {', start);
  assert.ok(start > 0 && live > start, "HARNESS: Login's live branch is gone");
  const branch = src.slice(start, src.indexOf("goAfterAuth(next);", live));
  assert.match(branch, /linkOutcome/, "Login sends them on without asking whether their link was ignored");
  assert.match(branch, /refused_session_present/);
  /* Only a refusal stops them: their own link in their own browser passes through. */
  const stops = [...branch.matchAll(/said\?\.outcome === "([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(stops.sort(), ["refused_session_present", "refused_session_unknown"],
    `Login stops a signed-in browser on: ${stops.join(", ")}`);
});
