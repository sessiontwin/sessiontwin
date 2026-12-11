/**
 * THE GITHUB CALLBACK FINISHES ONCE UNDER STRICT MODE (audit F98).
 *
 * main.jsx renders the app inside <StrictMode>, so in `npm run dev` React
 * mounts GithubCallback's effect, cleans it up, and mounts it again. The
 * effect used to take (read AND clear) the pending sign-in right after
 * `await requireAuth(...)` with no `cancelled` check. The discarded first run
 * consumed the state and posted the code to the plane — whose answer it then
 * dropped — and the surviving run found nothing pending and showed "This tab
 * did not start a GitHub sign-in".
 *
 * Driven here, not grepped: the real page module with its React, router,
 * session and API imports replaced by recorders, its effects run in the
 * StrictMode order (mount, clean up, mount), then requireAuth resolved.
 * Exactly one call reaches the plane, from the run that survives, and the
 * page says what that call answered.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const dataUrl = (code) => "data:text/javascript;base64," + Buffer.from(code).toString("base64");

const MOCK_REACT = dataUrl(`
  export const useState = (init) => globalThis.__f98.useState(init);
  export const useEffect = (fn, deps) => globalThis.__f98.useEffect(fn, deps);
`);
const MOCK_ROUTER = dataUrl(`
  export const useSearchParams = () => [new URLSearchParams(globalThis.__f98.search)];
  export const useNavigate = () => globalThis.__f98.navigate;
  export const Link = () => null;
`);
const MOCK_SESSION = dataUrl(`export const requireAuth = (...a) => globalThis.__f98.requireAuth(...a);`);
const MOCK_API = dataUrl(`export const invoke = (...a) => globalThis.__f98.invoke(...a);`);
const MOCK_OS_API = dataUrl(`export const finishGithubOAuth = (...a) => globalThis.__f98.finishGithubOAuth(...a);`);

async function loadPage() {
  const src = readFileSync(join(ROOT, "src/pages/GithubCallback.jsx"), "utf8");
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(src, "GithubCallback.jsx", { jsx: { runtime: "automatic" } });
  const swaps = {
    "react": MOCK_REACT,
    "react-router-dom": MOCK_ROUTER,
    "../lib/session.js": MOCK_SESSION,
    "../lib/api.js": MOCK_API,
    "../lib/os-api.js": MOCK_OS_API,
    "../lib/github-oauth-picker.js": pathToFileURL(join(ROOT, "src/lib/github-oauth-picker.js")).href,
    "react/jsx-runtime": pathToFileURL(require.resolve("react/jsx-runtime")).href,
  };
  let code = out.code.replace(/^import\s+"[^"]+\.css";?\s*$/gm, "");
  code = code.replace(/from\s+"([^"]+)"/g, (m, spec) => {
    assert.ok(spec in swaps, `HARNESS: unexpected import "${spec}" in GithubCallback.jsx`);
    return `from "${swaps[spec]}"`;
  });
  return (await import(dataUrl(code))).default;
}

it("mount, clean up, mount: one call reaches the plane and the page shows its answer", async () => {
  const Page = await loadPage();

  const session = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => (session.has(k) ? session.get(k) : null),
    setItem: (k, v) => { session.set(k, String(v)); },
    removeItem: (k) => { session.delete(k); },
  };
  globalThis.location = { href: "https://sessiontwin.ai/github/callback?code=c1&state=s1" };
  globalThis.document = { title: "" };
  const { savePendingGithubOAuth } = await import("../src/lib/github-oauth-picker.js");
  savePendingGithubOAuth({ state: "s1", workspaceId: "ws-1", returnTo: "/onboarding/setup" });

  const effects = [];
  const shown = { title: [], err: [] };
  const finishes = [];
  const auth = [];
  let slot = 0;
  globalThis.__f98 = {
    search: "code=c1&state=s1",
    navigate: () => {},
    useState: (init) => {
      const name = ["title", "msg", "pill", "err", "cta"][slot++];
      return [init, (v) => { if (shown[name]) shown[name].push(v); }];
    },
    useEffect: (fn) => { effects.push(fn); },
    requireAuth: () => new Promise((resolve) => auth.push(resolve)),
    invoke: async () => { throw new Error("HARNESS: the Base44 path was taken"); },
    finishGithubOAuth: async (_client, workspaceId, body) => {
      finishes.push({ workspaceId, ...body });
      return { repos: [{ full_name: "o/r" }], token_revoked: true };
    },
  };

  Page();
  assert.equal(effects.length, 2, "HARNESS: GithubCallback no longer has two effects");

  // <StrictMode> in development: mount, clean up, mount again.
  const cleanups = effects.map((fn) => fn());
  cleanups.forEach((c) => typeof c === "function" && c());
  effects.map((fn) => fn());

  assert.equal(auth.length, 2, "HARNESS: requireAuth was not awaited by both runs");
  auth.forEach((resolve) => resolve({ client: { platform: "supabase" } }));
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));

  assert.deepEqual(shown.err, [], `the surviving run showed a refusal: ${JSON.stringify(shown.err)}`);
  assert.equal(finishes.length, 1, `expected one call to the plane, saw ${finishes.length}`);
  assert.deepEqual(finishes[0], { workspaceId: "ws-1", code: "c1", state: "s1" });
  assert.equal(shown.title.at(-1), "GitHub listed your repositories",
    `the page never showed the answer of the call that reached the plane: ${JSON.stringify(shown.title)}`);

  delete globalThis.__f98;
  delete globalThis.sessionStorage;
  delete globalThis.location;
  delete globalThis.document;
});
