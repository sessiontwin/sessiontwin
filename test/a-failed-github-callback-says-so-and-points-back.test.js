/**
 * A FAILED GITHUB CALLBACK SAYS SO, AND POINTS BACK AT THE DOOR THAT STARTED IT.
 *
 * The GitHub half of BACKLOG #80. GmailCallback's pill stopped saying
 * "connecting" over a sign-in Google did not finish; GithubCallback's did not.
 * In all four failure branches — a cancel or `?error=` from GitHub, a URL with
 * no code or state, a state this tab did not send, and a call that threw — the
 * pill kept its first word, "connecting", above a heading that says it failed.
 *
 * And the way back was wrong. On the Supabase plane the sign-in is started by
 * the repository picker on setup (OnboardingSetup → savePendingGithubOAuth,
 * return_to "/onboarding/setup"), yet three of the four failure branches sent
 * them to /settings#git, a Settings block that cannot start this sign-in again.
 * A cancelled GitHub connect in them first hour read "connecting" and pointed at
 * a dead end.
 *
 * THE PROPERTY: after any failure the pill is not "connecting", and on the
 * Supabase plane the button goes back to the pending sign-in's return_to
 * (default /onboarding/setup), labelled "Back to setup". /settings#git stays
 * only for a sign-in the other plane started (it writes `st_oauth_return`, not
 * a pending sign-in).
 *
 * HOW THIS MEASURES. The real GithubCallback.jsx is compiled with vite's
 * transformWithOxc and rendered through react-dom/server in a MemoryRouter, as
 * the Gmail callback test does. Its own `useState`/`useEffect` come from a
 * stand-in that keeps state between passes and hands the effects to the test:
 * render, run the effects once, let the promises settle, render again. So the
 * real effect bodies and the real JSX run, and what is asserted is the HTML a
 * visitor gets. `requireAuth`, `invoke` and `finishGithubOAuth` are stubs that
 * count their calls; react, react-router-dom and github-oauth-picker.js are the
 * real modules, and sessionStorage is an in-memory stand-in.
 *
 * Mutations that turn this red: drop any one `setPill("not connected")`; send
 * a Supabase failure back to "/settings#git"; take the pending sign-in in the
 * error branch instead of peeking it (the return_to is then gone) — or ignore
 * its return_to.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const PAGE = join(ROOT, "src/pages/GithubCallback.jsx");
const PICKER = join(ROOT, "src/lib/github-oauth-picker.js");

const dataUrl = (code) => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const HOOKS = dataUrl(`
const h = () => globalThis.__GH_PAGE__;
export function useState(init) {
  const s = h(); const k = s.slot++;
  if (!(k in s.state)) s.state[k] = typeof init === "function" ? init() : init;
  return [s.state[k], (v) => { s.state[k] = typeof v === "function" ? v(s.state[k]) : v; }];
}
export function useEffect(fn) { h().effects.push(fn); }
`);
const STUBS = {
  "../lib/session.js": dataUrl(`export async function requireAuth() {
    const s = globalThis.__GH_PAGE__; s.signIn += 1; return s.auth(); }`),
  "../lib/api.js": dataUrl(`export async function invoke(...a) {
    const s = globalThis.__GH_PAGE__; s.invoked += 1; return s.invoke(...a); }`),
  "../lib/os-api.js": dataUrl(`export async function finishGithubOAuth(...a) {
    const s = globalThis.__GH_PAGE__; s.finished += 1; return s.finish(...a); }`),
};

let pageModule;
async function loadPage() {
  if (pageModule) return pageModule;
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(PAGE, "utf8"), "GithubCallback.jsx", {
    jsx: { runtime: "automatic" },
  });
  const code0 = out.code
    .replace(/^import\s+"[^"]+\.css";?\s*$/gm, "")
    .replace(/import\.meta\.env/g, "({ DEV: false })");
  const IMPORT = /^((?:import|export)\s[^;]*?\sfrom\s*)"([^"]+)"/gm;
  const code = code0.replace(IMPORT, (_, head, spec) => {
    let url;
    if (spec === "react") url = HOOKS;
    else if (STUBS[spec]) url = STUBS[spec];
    else if (spec.startsWith(".")) url = pathToFileURL(join(dirname(PAGE), spec)).href;
    else url = pathToFileURL(require.resolve(spec)).href;
    return `${head}"${url}"`;
  });
  assert.ok(code.includes(HOOKS), "HARNESS: the page no longer imports its hooks from react");
  pageModule = await import(dataUrl(code));
  return pageModule;
}

const settle = async () => {
  for (let i = 0; i < 20; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setImmediate(r));
  }
};

function memoryStorage(seed) {
  const m = new Map(Object.entries(seed));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

/**
 * What a visitor's browser shows for /github/callback?<query>, given what this
 * tab's sessionStorage holds and how the plane answers. The main effect runs
 * once, as a mounted page runs it.
 */
async function visit(query, { storage = {}, auth, finish, invoke } = {}) {
  const { default: Page } = await loadPage();
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { MemoryRouter } = await import(pathToFileURL(require.resolve("react-router-dom")).href);
  const s = {
    slot: 0, state: {}, effects: [], signIn: 0, invoked: 0, finished: 0,
    auth: auth || (() => { throw new Error("HARNESS: requireAuth was not expected here"); }),
    finish: finish || (() => { throw new Error("HARNESS: finishGithubOAuth was not expected here"); }),
    invoke: invoke || (() => { throw new Error("HARNESS: invoke was not expected here"); }),
  };
  const saved = {};
  for (const k of ["document", "location", "sessionStorage"]) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  }
  globalThis.__GH_PAGE__ = s;
  globalThis.document = { title: "" };
  globalThis.location = { href: `https://sessiontwin.ai/github/callback?${query}` };
  Object.defineProperty(globalThis, "sessionStorage", {
    value: memoryStorage(storage), configurable: true, writable: true,
  });
  try {
    const render = () => {
      s.slot = 0;
      s.effects = [];
      return renderToStaticMarkup(createElement(MemoryRouter, {
        initialEntries: [`/github/callback?${query}`],
      }, createElement(Page)));
    };
    render();
    for (const fn of s.effects) fn();
    await settle();
    const html = render();
    return { html, s, pill: pillOf(html), cta: ctaOf(html) };
  } finally {
    delete globalThis.__GH_PAGE__;
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  }
}

function pillOf(html) {
  const m = html.match(/<span class="pill[^"]*">([^<]*)<\/span>/);
  assert.ok(m, `HARNESS: the page renders no pill: ${html}`);
  return m[1];
}
function ctaOf(html) {
  const m = html.match(/<a class="btn btn-primary" href="([^"]*)"[^>]*>([^<]*)<\/a>/);
  return m ? { href: m[1].replace(/&amp;/g, "&"), label: m[2] } : null;
}

const picker = await import(pathToFileURL(PICKER).href);
const PENDING_KEY = picker.GITHUB_OAUTH_PENDING_KEY;
/** What OnboardingSetup writes right before it sends them to GitHub (Supabase plane). */
const pendingFrom = (returnTo, state = "stgh_sent") => ({
  [PENDING_KEY]: JSON.stringify({ state, workspace_id: "ws-1", return_to: returnTo }),
});
/** What the other plane writes instead (OnboardingSetup / Settings, non-Supabase). */
const otherPlaneStarted = { st_oauth_return: "/settings#git" };
const supabaseClient = () => ({ client: { platform: "supabase" } });
const otherClient = () => ({ client: { platform: "base44" } });

function assertFailedAndBack(r, back, label) {
  assert.notEqual(r.pill, "connecting", `${label}: the pill reads "connecting" above a failure: ${r.html}`);
  assert.notEqual(r.pill, "connected", `${label}: the pill claims a connection: ${r.html}`);
  assert.notEqual(r.pill, "listed", `${label}: the pill claims a listing: ${r.html}`);
  assert.ok(r.cta, `${label}: the failure offers no way back: ${r.html}`);
  assert.notEqual(r.cta.href, "/settings#git",
    `${label}: a Supabase-plane failure sends them to a Settings block that cannot retry: ${r.html}`);
  assert.equal(r.cta.href, back, `${label}: the way back is not the door that started the sign-in`);
  assert.equal(r.cta.label, "Back to setup", `${label}: ${r.html}`);
  assert.doesNotMatch(r.html, /(Try again|Return to) (from )?Settings/,
    `${label}: the sentence still sends them to Settings: ${r.html}`);
}

/* ── (a) GitHub came back with ?error= ───────────────────────────────────── */

test("(a) a cancel at GitHub says it failed and goes back to setup", async () => {
  for (const code of ["access_denied", "server_error"]) {
    const r = await visit(`error=${code}`, { storage: pendingFrom("/onboarding/setup") });
    assertFailedAndBack(r, "/onboarding/setup", `?error=${code}`);
    assert.match(r.html, code === "access_denied"
      ? /<h1>GitHub authorization cancelled<\/h1>/
      : /<h1>GitHub sign-in not finished<\/h1>/);
    assert.doesNotMatch(r.html, new RegExp(code), "the URL's code reached the page");
    assert.equal(r.s.signIn, 0, "the error branch asked for a sign-in before saying anything");
    assert.equal(r.s.finished + r.s.invoked, 0, "the error branch called the plane");
  }
});

test("(a) the way back is the pending sign-in's own return_to, peeked not invented", async () => {
  const r = await visit("error=access_denied", { storage: pendingFrom("/onboarding/setup?step=repo") });
  assertFailedAndBack(r, "/onboarding/setup?step=repo", "a pending return_to with a query");
  /* No pending sign-in in this tab: the default door is setup, never Settings. */
  const none = await visit("error=access_denied", { storage: {} });
  assertFailedAndBack(none, "/onboarding/setup", "no pending sign-in");
  /* A return_to that is not a same-app path is not followed. */
  const evil = await visit("error=access_denied", { storage: pendingFrom("https://evil.example/x") });
  assertFailedAndBack(evil, "/onboarding/setup", "a foreign return_to");
});

test("(a) a sign-in the other plane started keeps its Settings door", async () => {
  const r = await visit("error=access_denied", { storage: otherPlaneStarted });
  assert.notEqual(r.pill, "connecting", `the pill reads "connecting" above a cancel: ${r.html}`);
  assert.equal(r.cta?.href, "/settings#git");
  assert.equal(r.cta?.label, "Back to Settings");
});

/* ── no code or state in the URL ─────────────────────────────────────────── */

test("a callback with no code or state says it failed and goes back to setup", async () => {
  for (const query of ["code=c1", "state=stgh_sent", ""]) {
    const r = await visit(query, { storage: pendingFrom("/onboarding/setup") });
    assertFailedAndBack(r, "/onboarding/setup", `?${query}`);
    assert.match(r.html, /<h1>Missing authorization data<\/h1>/);
    assert.equal(r.s.signIn + r.s.finished + r.s.invoked, 0);
  }
  const other = await visit("code=c1", { storage: otherPlaneStarted });
  assert.notEqual(other.pill, "connecting");
  assert.equal(other.cta?.href, "/settings#git");
});

/* ── a state this tab did not send ───────────────────────────────────────── */

test("a refused state says it failed, and the plane is never called", async () => {
  const r = await visit("code=c1&state=stgh_forged", {
    storage: pendingFrom("/onboarding/setup", "stgh_sent"),
    auth: supabaseClient,
  });
  assertFailedAndBack(r, "/onboarding/setup", "a forged state");
  assert.match(r.html, /<h1>Could not finish GitHub sign-in<\/h1>/);
  assert.equal(r.s.finished, 0, "a refused state reached the plane");
});

/* ── (b) the call to the plane threw ─────────────────────────────────────── */

test("(b) a throwing finishGithubOAuth on a Supabase client says so and goes back to setup", async () => {
  const r = await visit("code=c1&state=stgh_sent", {
    storage: pendingFrom("/onboarding/setup", "stgh_sent"),
    auth: supabaseClient,
    finish: () => { throw new Error("github-oauth: 502 from the plane"); },
  });
  assert.equal(r.s.finished, 1, "HARNESS: the plane was never called");
  assertFailedAndBack(r, "/onboarding/setup", "a throwing finishGithubOAuth");
  assert.match(r.html, /<h1>Could not connect GitHub<\/h1>/);
  assert.match(r.html, /502 from the plane/, "the failure's reason is not shown");
});

test("(b) a plane answer that is not a list fails the same way", async () => {
  for (const answer of [{ error: "state expired" }, { repos: "nope" }]) {
    const r = await visit("code=c1&state=stgh_sent", {
      storage: pendingFrom("/onboarding/setup?from=picker", "stgh_sent"),
      auth: supabaseClient,
      finish: () => answer,
    });
    assertFailedAndBack(r, "/onboarding/setup?from=picker", JSON.stringify(answer));
  }
});

test("(b) a throw on the other plane keeps its Settings door", async () => {
  const r = await visit("code=c1&state=s1", {
    storage: otherPlaneStarted,
    auth: otherClient,
    invoke: () => { throw new Error("edge down"); },
  });
  assert.equal(r.s.invoked, 1, "HARNESS: the other plane's call was not made");
  assert.notEqual(r.pill, "connecting", `the pill reads "connecting" above a failure: ${r.html}`);
  assert.equal(r.cta?.href, "/settings#git");
  assert.equal(r.cta?.label, "Back to Settings");
});

test("a sign-in redirect is not a failure: nothing is said yet", async () => {
  const r = await visit("code=c1&state=stgh_sent", {
    storage: pendingFrom("/onboarding/setup", "stgh_sent"),
    auth: () => { throw new Error("redirecting to sign in"); },
  });
  assert.equal(r.pill, "connecting");
  assert.equal(r.cta, null, `a button before anything is known: ${r.html}`);
});
