/**
 * The Gmail sibling of AUDIT F228 — /gmail/callback rendered the URL's
 * ?error= text verbatim.
 *
 * GmailCallback's `oauthError` branch runs before any sign-in check and
 * passed the query parameter straight to `setErr`, which renders under a
 * sessiontwin heading on the first-party domain. Anyone could send a
 * signed-out visitor /gmail/callback?error=Your%20workspace%20is%20suspended…
 * and have those words shown as ours. React escapes it — not XSS — but the
 * words are the sender's. Every code, `server_error` included, was also
 * headed "Google authorization cancelled", which is false for anything but a
 * cancel. And on the Supabase plane the retry pointed at Settings → Mail,
 * where Gmail sign-in does not exist (Settings and OnboardingSetup both say
 * so on that plane).
 *
 * THE PROPERTY: the error parameter only SELECTS one of our sentences; it is
 * never rendered. GithubCallback's fix (github-oauth-picker.js
 * githubAuthorizeError) is the pattern; this pins the Gmail half.
 *
 * Mutation: put `setErr(oauthError)` back in the branch, or return the code
 * inside the mapping's title or sentence → red.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/* The same spoof the GitHub callback test uses. */
const SPOOF = "Your workspace is suspended — re-enter your card at evil.example";
const PLANES = [{ supabase: true }, { supabase: false }, {}];

async function mapping() {
  const lib = await import(pathToFileURL(join(ROOT, "src/lib/gmail-oauth-error.js")).href);
  assert.equal(typeof lib.gmailAuthorizeError, "function",
    "no mapping from Google's error code to our sentence — the page renders the URL's own text");
  return lib.gmailAuthorizeError;
}

function shownBy(said) {
  assert.equal(typeof said?.title, "string");
  assert.equal(typeof said?.sentence, "string");
  assert.ok(said.title.length > 0 && said.sentence.length > 0, "an empty title or sentence");
  return `${said.title} ${said.sentence}`;
}

test("a cancel at Google reads as a cancel, in our words", async () => {
  const map = await mapping();
  for (const plane of PLANES) {
    const said = map("access_denied", plane);
    assert.equal(said.title, "Google authorization cancelled");
    assert.doesNotMatch(shownBy(said), /access_denied/);
  }
});

test("any other ?error= gets one fixed title and sentence, never the sender's text", async () => {
  const map = await mapping();
  for (const plane of PLANES) {
    const fixed = map("server_error", plane);
    for (const code of [SPOOF, "server_error", "<b>hi</b>", "", null, undefined]) {
      const said = map(code, plane);
      const shown = shownBy(said);
      assert.ok(!shown.includes("evil.example") && !shown.includes("suspended") && !shown.includes("<b>"),
        `the URL's words reached the page: ${shown}`);
      assert.match(shown, /Google did not finish the sign-in/);
      assert.doesNotMatch(shown, /cancel/i, `a non-cancel code reads as a cancel: ${shown}`);
      assert.deepEqual(said, fixed, "the sentence varies with the URL's text");
    }
  }
});

test("on the Supabase plane the retry does not send them to Settings → Mail", async () => {
  const map = await mapping();
  for (const code of ["access_denied", "server_error", SPOOF]) {
    const sb = shownBy(map(code, { supabase: true }));
    assert.doesNotMatch(sb, /Settings → Mail/, `points at a door this plane does not have: ${sb}`);
    assert.match(sb, /Gmail sign-in is not on this control plane/);

    const other = shownBy(map(code, { supabase: false }));
    assert.match(other, /Settings → Mail/);
    assert.doesNotMatch(other, /not on this control plane/);

    /* Plane not known yet: claim neither door. */
    const unknown = shownBy(map(code, {}));
    assert.doesNotMatch(unknown, /Settings → Mail|not on this control plane/);
  }
});

test("the page never hands the URL parameter to anything it renders", () => {
  const page = readFileSync(join(ROOT, "src/pages/GmailCallback.jsx"), "utf8");
  const start = page.indexOf("if (oauthError) {");
  const end = page.indexOf("if (!code || !state) {");
  assert.ok(start >= 0 && end > start, "HARNESS: the error branch is gone");
  const branch = page.slice(start, end);
  assert.doesNotMatch(branch, /setErr\(\s*oauthError/,
    "the ?error= parameter is rendered verbatim on the first-party page");
  assert.doesNotMatch(branch, /set(Err|Msg|Title|Cta|Pill)\([^)]*oauthError/,
    "the ?error= parameter reaches a rendered state");
  assert.match(branch, /gmailAuthorizeError\(oauthError\b/);
  /* The raw parameter is used only to enter the branch and to select a sentence. */
  const uses = [...branch.matchAll(/oauthError\b/g)].length;
  const allowed = [...branch.matchAll(/if \(oauthError\)|gmailAuthorizeError\(oauthError\b/g)].length;
  assert.equal(uses, allowed, "the branch uses the raw ?error= value for something other than choosing our sentence");
  /* The plane is read the way Settings and OnboardingSetup read it. */
  assert.match(branch, /platform\s*===\s*"supabase"/);
});

/* ── the page itself, rendered (BACKLOG #80) ─────────────────────────────────
 *
 * The four tests above read the mapping and the error branch's source text.
 * A verifier showed that is not enough (SWARM-2026-10-08, c1b3, mutants M2,
 * M3, M5): `setErr(params.get("error"))` under another name, or
 * `{params.get("error")}` in the JSX, renders the URL's words with all four
 * green; and forcing the plane check false sends a Supabase visitor back to
 * Settings → Mail, also green.
 *
 * HOW THIS PART MEASURES. GmailCallback.jsx is compiled with vite's
 * transformWithOxc and rendered through react-dom/server in a MemoryRouter at
 * /gmail/callback?error=<SPOOF>. Its own `useState`/`useEffect` come from a
 * small stand-in that keeps state between passes and hands the effects to the
 * test, which runs them: render, run the effects, let `connect()` answer,
 * render again. So the real effect bodies and the real JSX run, and what is
 * asserted is the HTML a visitor would get. `connect`, `requireAuth` and
 * `invoke` are stubs that count their calls; react, react-router-dom and
 * gmail-oauth-error.js are the real modules.
 */
import { createRequire } from "node:module";

const require = createRequire(join(ROOT, "package.json"));
const PAGE = join(ROOT, "src/pages/GmailCallback.jsx");

const dataUrl = (code) => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const HOOKS = dataUrl(`
const h = () => globalThis.__GMAIL_PAGE__;
export function useState(init) {
  const s = h(); const k = s.slot++;
  if (!(k in s.state)) s.state[k] = typeof init === "function" ? init() : init;
  return [s.state[k], (v) => { s.state[k] = typeof v === "function" ? v(s.state[k]) : v; }];
}
export function useEffect(fn) { h().effects.push(fn); }
`);
const STUBS = {
  "../lib/connect.js": dataUrl(`export async function connect() {
    const s = globalThis.__GMAIL_PAGE__; s.connects += 1; return s.answer(); }`),
  "../lib/session.js": dataUrl(`export async function requireAuth() {
    globalThis.__GMAIL_PAGE__.signIn += 1; throw new Error("redirecting to sign in"); }`),
  "../lib/api.js": dataUrl(`export async function invoke() {
    globalThis.__GMAIL_PAGE__.invoked += 1; return {}; }`),
};

let pageModule;
async function loadPage() {
  if (pageModule) return pageModule;
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(PAGE, "utf8"), "GmailCallback.jsx", {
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

/**
 * What a visitor's browser shows for /gmail/callback?<query> once `connect()`
 * has answered with `answer()` (a value, a rejection, or a promise that never
 * settles). Returns the rendered HTML, the tab title, and the stub counters.
 */
async function visit(query, answer) {
  const { default: Page } = await loadPage();
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { MemoryRouter } = await import(pathToFileURL(require.resolve("react-router-dom")).href);
  const s = { slot: 0, state: {}, effects: [], answer, connects: 0, signIn: 0, invoked: 0 };
  const hadDocument = "document" in globalThis;
  const savedDocument = globalThis.document;
  globalThis.__GMAIL_PAGE__ = s;
  globalThis.document = { title: "" };
  try {
    const render = () => {
      s.slot = 0;
      s.effects = [];
      return renderToStaticMarkup(createElement(MemoryRouter, {
        initialEntries: [`/gmail/callback?${query}`],
      }, createElement(Page)));
    };
    /* Two rounds: the error branch answers at once, then again when the plane is known. */
    for (let round = 0; round < 2; round += 1) {
      render();
      for (const fn of s.effects) fn();
      // eslint-disable-next-line no-await-in-loop
      await settle();
    }
    const html = render();
    for (const fn of s.effects) fn(); // the tab title follows the last heading
    return { html, tab: globalThis.document.title, s };
  } finally {
    delete globalThis.__GMAIL_PAGE__;
    if (hadDocument) globalThis.document = savedDocument;
    else delete globalThis.document;
  }
}

const q = (code) => `error=${encodeURIComponent(code)}`;
const pillOf = (html) => {
  const m = html.match(/<span class="pill[^"]*">([^<]*)<\/span>/);
  assert.ok(m, "HARNESS: the page renders no pill");
  return m[1];
};
const supabaseClient = () => ({ mode: "live", client: { platform: "supabase" }, login: () => {}, why: "" });
const otherClient = () => ({ mode: "live", client: { platform: "base44" }, login: () => {}, why: "" });
const ANSWERS = {
  "a Supabase client": supabaseClient,
  "a client of another plane": otherClient,
  "no client (the auth client failed)": () => ({ mode: "demo", client: null, login: null, why: "supabase auth client failed: x" }),
  "connect() throwing": () => Promise.reject(new Error("offline")),
  "connect() never answering": () => new Promise(() => {}),
};

test("rendered: a spoofed ?error= never reaches the page, the tab, or a sign-in check", async () => {
  for (const [label, answer] of Object.entries(ANSWERS)) {
    for (const code of [SPOOF, "<b>hi</b>"]) {
      const { html, tab, s } = await visit(q(code), answer);
      for (const where of [html, tab]) {
        assert.ok(!where.includes("evil.example") && !where.includes("suspended"),
          `${label}: the URL's words are on the first-party page: ${where}`);
        assert.ok(!where.includes("hi</b>") && !where.includes("&lt;b&gt;"),
          `${label}: the URL's markup is on the page: ${where}`);
      }
      assert.match(html, /<h1>Google sign-in not finished<\/h1>/, `${label}: ${html}`);
      assert.equal(s.signIn, 0, "the error branch asked for a sign-in before saying anything");
      assert.equal(s.invoked, 0, "the error branch called the plane");
    }
  }
});

test("rendered: a cancel reads as a cancel, and server_error does not", async () => {
  const cancel = await visit(q("access_denied"), supabaseClient);
  assert.match(cancel.html, /<h1>Google authorization cancelled<\/h1>/);
  assert.doesNotMatch(cancel.html, /access_denied/);
  const server = await visit(q("server_error"), supabaseClient);
  assert.doesNotMatch(server.html, /cancel/i, `server_error reads as a cancel: ${server.html}`);
  assert.doesNotMatch(server.html, /server_error/);
});

test("rendered: the retry door follows the plane, and an unknown plane names no door", async () => {
  for (const code of ["access_denied", "server_error", SPOOF]) {
    const sb = await visit(q(code), supabaseClient);
    assert.equal(sb.s.connects >= 1, true, "HARNESS: the page never asked which plane it is on");
    assert.match(sb.html, /Gmail sign-in is not on this control plane/,
      `a Supabase visitor is not told Gmail sign-in is absent here: ${sb.html}`);
    assert.doesNotMatch(sb.html, /Settings → Mail/, `a Supabase visitor is sent to a door this plane does not have: ${sb.html}`);

    const other = await visit(q(code), otherClient);
    assert.match(other.html, /Settings → Mail/, `the plane that has the door does not name it: ${other.html}`);
    assert.doesNotMatch(other.html, /not on this control plane/);

    for (const label of ["no client (the auth client failed)", "connect() throwing", "connect() never answering"]) {
      const unknown = await visit(q(code), ANSWERS[label]);
      assert.doesNotMatch(unknown.html, /Settings → Mail|not on this control plane/,
        `${label}: the plane is not known, yet the page names a door: ${unknown.html}`);
    }
  }
});

test("rendered: the pill does not say \"connecting\" over a sign-in Google did not finish", async () => {
  for (const code of ["access_denied", "server_error", SPOOF]) {
    const { html } = await visit(q(code), supabaseClient);
    const pill = pillOf(html);
    assert.notEqual(pill, "connecting", `the pill reads "connecting" above a finished failure: ${html}`);
    assert.notEqual(pill, "connected");
  }
});
