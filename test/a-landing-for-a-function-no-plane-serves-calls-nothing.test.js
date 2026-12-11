/**
 * SEC-39 REMAINDER (security audit 2026-11-13). Two link-landing pages called
 * edge functions that no live plane serves:
 *
 *   · /magic          called `auth-link` (action `consume`) behind a button
 *   · /gmail/callback called `gmail-oauth` (action `callback`) with Google's code
 *
 * Both are Base44 functions. supabase/functions/ has neither, and a production
 * build's connect() never builds a Base44 client. So each page could only fail
 * — after a sign-in redirect, in the Gmail case, carrying a live OAuth code
 * through it. Each now says the feature is not available and calls nothing.
 *
 * The distinguishing observables: the number of calls the rendered page makes
 * to connect()/requireAuth()/invoke() (0 vs >= 1), and the page's own words.
 * The premise is checked too: the day supabase/functions grows either
 * function, the first test fails and says to restore the page.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const dataUrl = (code) => "data:text/javascript;base64," + Buffer.from(code).toString("base64");

const HOOKS = dataUrl(`
const h = () => globalThis.__LANDING__;
export function useState(init) {
  const s = h(); const k = s.slot++;
  if (!(k in s.state)) s.state[k] = typeof init === "function" ? init() : init;
  return [s.state[k], (v) => { s.state[k] = typeof v === "function" ? v(s.state[k]) : v; }];
}
export function useEffect(fn) { h().effects.push(fn); }
`);
/* Every module through which a page could reach a plane, counted. */
const STUBS = {
  "../lib/connect.js": dataUrl(`export async function connect() {
    globalThis.__LANDING__.connects += 1; return { mode: "live", client: { platform: "supabase" }, login: () => {}, why: "" }; }`),
  "../lib/session.js": dataUrl(`
    export async function requireAuth() { globalThis.__LANDING__.signIn += 1; return { client: { platform: "supabase" } }; }
    export function bindSessionUser() {}
    export function goAfterAuth() { globalThis.__LANDING__.navigated += 1; }`),
  "../lib/api.js": dataUrl(`export async function invoke(_c, name) {
    globalThis.__LANDING__.invoked.push(name); return {}; }`),
};

const loaded = new Map();
async function loadPage(rel) {
  if (loaded.has(rel)) return loaded.get(rel);
  const file = join(ROOT, rel);
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(file, "utf8"), rel.split("/").pop(), { jsx: { runtime: "automatic" } });
  const code0 = out.code
    .replace(/^import\s+"[^"]+\.css";?\s*$/gm, "")
    .replace(/import\.meta\.env/g, "({ DEV: false })"); // what a production build sees
  const code = code0.replace(/^((?:import|export)\s[^;]*?\sfrom\s*)"([^"]+)"/gm, (_, head, spec) => {
    let url;
    if (spec === "react") url = HOOKS;
    else if (STUBS[spec]) url = STUBS[spec];
    else if (spec.startsWith(".")) url = pathToFileURL(join(dirname(file), spec)).href;
    else url = pathToFileURL(require.resolve(spec)).href;
    return `${head}"${url}"`;
  });
  assert.ok(code.includes(HOOKS), `HARNESS: ${rel} no longer imports its hooks from react`);
  const mod = await import(dataUrl(code));
  loaded.set(rel, mod);
  return mod;
}

async function visit(rel, url) {
  const { default: Page } = await loadPage(rel);
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { MemoryRouter } = await import(pathToFileURL(require.resolve("react-router-dom")).href);
  const s = { slot: 0, state: {}, effects: [], connects: 0, signIn: 0, invoked: [], navigated: 0 };
  const hadDocument = "document" in globalThis;
  const savedDocument = globalThis.document;
  const savedLocation = globalThis.location;
  globalThis.__LANDING__ = s;
  globalThis.document = { title: "" };
  globalThis.location = { href: `https://sessiontwin.ai${url}` };
  try {
    const render = () => {
      s.slot = 0;
      s.effects = [];
      return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [url] }, createElement(Page)));
    };
    for (let round = 0; round < 3; round += 1) {
      render();
      for (const fn of s.effects) fn();
      for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); // eslint-disable-line no-await-in-loop
    }
    const html = render();
    for (const fn of s.effects) fn();
    return { html, tab: globalThis.document.title, s };
  } finally {
    delete globalThis.__LANDING__;
    if (hadDocument) globalThis.document = savedDocument;
    else delete globalThis.document;
    if (savedLocation === undefined) delete globalThis.location;
    else globalThis.location = savedLocation;
  }
}

test("premise: no live plane serves auth-link or gmail-oauth", () => {
  assert.ok(existsSync(join(ROOT, "supabase/functions/workspace")), "harness failure: supabase/functions not where expected");
  for (const fn of ["auth-link", "gmail-oauth"]) {
    assert.equal(existsSync(join(ROOT, "supabase/functions", fn)), false,
      `supabase/functions/${fn} exists now — the page that calls it can be restored; revisit this test`);
  }
  const connect = readFileSync(join(ROOT, "src/lib/connect.js"), "utf8");
  assert.match(connect, /why: REFUSAL/, "harness failure: connect() no longer ends in its named refusal");
  assert.doesNotMatch(connect, /@base44\/sdk/, "connect() loads the Base44 SDK again — revisit this test");
});

test("/magic with a token calls nothing and says the link cannot sign in", async () => {
  const { html, s } = await visit("src/pages/Magic.jsx", "/magic?token=abc123&next=%2Fos");
  assert.equal(s.connects, 0, "/magic reached for the auth client");
  assert.deepEqual(s.invoked, [], "/magic called a plane");
  assert.equal(s.signIn, 0);
  assert.match(html, /<h1>This link cannot sign you in<\/h1>/, html);
  assert.match(html, /no longer runs, so it cannot sign you in/);
  assert.doesNotMatch(html, /Continue to SessionTwin|Finish signing in/, "the page still offers a button that can only fail");
  assert.match(html, /href="\/login\?next=%2Fos"/, "the way out to sign in is gone");
});

test("/magic source sends nothing to any plane", () => {
  const src = blankComments(readFileSync(join(ROOT, "src/pages/Magic.jsx"), "utf8"));
  assert.doesNotMatch(src, /\binvoke\s*\(|\bconnect\s*\(|"auth-link"/);
});

test("/gmail/callback with a code, in a production build, calls nothing and says Gmail is not here", async () => {
  const { html, tab, s } = await visit("src/pages/GmailCallback.jsx", "/gmail/callback?code=4%2F0real-looking-code&state=xyz");
  assert.equal(s.signIn, 0, "the callback sent the visitor through sign-in carrying an OAuth code nobody can redeem");
  assert.deepEqual(s.invoked, [], "the callback called gmail-oauth, which no plane serves");
  assert.equal(s.connects, 0);
  assert.match(html, /<h1>Gmail is not connected here<\/h1>/, html);
  assert.match(html, /Gmail sign-in is not on this control plane/);
  assert.match(html, /<span class="pill">not connected<\/span>/);
  assert.doesNotMatch(html, /4\/0real-looking-code|real-looking/, "the code is printed on the page");
  assert.match(tab, /^Gmail is not connected here/);
});

test("/gmail/callback with no code still says the data is missing (unchanged)", async () => {
  const { html, s } = await visit("src/pages/GmailCallback.jsx", "/gmail/callback");
  assert.match(html, /<h1>Missing authorization data<\/h1>/);
  assert.equal(s.signIn + s.invoked.length + s.connects, 0);
});
