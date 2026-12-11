/**
 * THE SPA HALF OF GITHUB SIGN-IN FOR THE REPOSITORY PICKER (PLAN-TO-100 A3).
 *
 * `supabase/test/a-github-sign-in-is-finished-once-by-the-owner-who-started-it.test.mjs`
 * pins the plane. This pins what the founder sees and what the browser sends:
 *
 *   - with GitHub sign-in NOT configured on the plane, the picker says so in
 *     words and draws NO button (rendered, not grepped);
 *   - configured, it draws "Connect GitHub" and says, before the press, that
 *     GitHub asks for `repo` and why;
 *   - status not yet known, or unreadable, draws no button either;
 *   - /github/callback posts nothing unless GitHub came back with the state
 *     this tab sent, and what it hands the picker is names, never a token;
 *   - the three os-api calls send exactly their action and nothing else.
 *
 * NOT MEASURED HERE: a real browser walking to github.com and back. No OAuth
 * App existed when this was written.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { fetchGithubOAuthStatus, startGithubOAuth, finishGithubOAuth } from "../src/lib/os-api.js";
import {
  GITHUB_NOT_CONFIGURED_SENTENCE,
  GITHUB_SCOPE_SENTENCE,
  callbackStateRefusal,
  githubSignInOffer,
  mergeRepoLists,
  peekListedRepos,
  safeReturnPath,
  saveListedRepos,
  savePendingGithubOAuth,
  takePendingGithubOAuth,
} from "../src/lib/github-oauth-picker.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const PREVIEW = read("src/components/ConnectWorkspacePreview.jsx");
const SETUP = read("src/pages/OnboardingSetup.jsx");
const CALLBACK = read("src/pages/GithubCallback.jsx");

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    dump: () => [...m.values()].join("\n"),
  };
}

/** Render one JSX fragment cut from a component, with the named locals bound. */
async function renderFragment(source, startMarker, endMarker, locals) {
  const at = source.indexOf(startMarker);
  assert.ok(at > 0, `HARNESS: ${startMarker} not found`);
  const end = endMarker == null ? source.length : source.indexOf(endMarker, at);
  assert.ok(end > at, `HARNESS: ${endMarker} not found after the start`);
  const { transformWithOxc } = await import("vite");
  const { renderToStaticMarkup } = require("react-dom/server");
  const names = Object.keys(locals);
  const jsx = `export default function F({ ${names.join(", ")} }) { return (<>${source.slice(at, end)}</>); }`;
  const out = await transformWithOxc(jsx, "fragment.jsx", { jsx: { runtime: "automatic" } });
  const code = out.code.replace(
    /from "react\/jsx-runtime"/g,
    `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
  );
  const mod = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  return renderToStaticMarkup(mod.default(locals));
}

const noop = () => {};

describe("githubSignInOffer — a button only on a measured yes", () => {
  it("configured:false is the not-configured sentence and no label", () => {
    const o = githubSignInOffer({ ok: true, configured: false, reason: "github_oauth_not_configured" });
    assert.equal(o.kind, "not_configured");
    assert.equal(o.label, undefined);
    assert.equal(o.sentence, GITHUB_NOT_CONFIGURED_SENTENCE);
    assert.match(o.sentence, /not configured/);
  });
  it("a 503 refusal naming github_oauth_not_configured is the same", () => {
    assert.equal(githubSignInOffer({ error: "x", reason: "github_oauth_not_configured" }).kind, "not_configured");
  });
  it("not asked yet is checking; an unreadable status is unknown — neither is a button", () => {
    assert.equal(githubSignInOffer(null).kind, "checking");
    assert.equal(githubSignInOffer({ error: "network" }).kind, "unknown");
    assert.equal(githubSignInOffer({ configured: true, error: "odd" }).kind, "unknown");
  });
  it("configured:true is Connect GitHub, with the repo scope said before the press", () => {
    const o = githubSignInOffer({ ok: true, configured: true, scopes: ["repo"] });
    assert.equal(o.kind, "button");
    assert.equal(o.label, "Connect GitHub");
    assert.equal(o.sentence, GITHUB_SCOPE_SENTENCE);
    assert.match(o.sentence, /“repo”/);
    assert.match(o.sentence, /revokes it/);
  });
});

describe("the default door, rendered: not configured says so and draws no button", () => {
  const START = "{!gitReady && onConnectGitHub";
  const END = '<p className="f5-or">or</p>';

  it("not configured: the sentence, and zero <button>", async () => {
    const html = await renderFragment(PREVIEW, START, END, {
      gitReady: false, onConnectGitHub: undefined, githubSignIn: githubSignInOffer({ configured: false }), githubBusy: false,
    });
    assert.ok(html.includes("GitHub sign-in is not configured on this plane yet"), html);
    assert.doesNotMatch(html, /<button/, "a button was drawn for a sign-in the plane cannot do");
  });

  it("not configured, even if a handler were passed by mistake: still no button", async () => {
    const html = await renderFragment(PREVIEW, START, END, {
      gitReady: false, onConnectGitHub: noop, githubSignIn: githubSignInOffer({ configured: false }), githubBusy: false,
    });
    assert.doesNotMatch(html, /<button/);
  });

  it("status unknown: words, no button", async () => {
    const html = await renderFragment(PREVIEW, START, END, {
      gitReady: false, onConnectGitHub: noop, githubSignIn: githubSignInOffer({ error: "down" }), githubBusy: false,
    });
    assert.match(html, /could not be checked/);
    assert.doesNotMatch(html, /<button/);
  });

  it("configured: one Connect GitHub button and the scope sentence", async () => {
    const html = await renderFragment(PREVIEW, START, END, {
      gitReady: false, onConnectGitHub: noop, githubSignIn: githubSignInOffer({ configured: true }), githubBusy: false,
    });
    assert.equal((html.match(/<button/g) || []).length, 1);
    assert.match(html, />Connect GitHub</);
    assert.match(html, /revokes it at GitHub/);
  });
});

describe("the classic picker, rendered: the same rule", () => {
  const START = '{githubOffer.kind === "button" ? (';
  const END = "Mission routing needs the repository name";

  /* The fragment ends at the <p> that opens the "Mission routing" sentence. */
  const endOfOffer = () => SETUP.lastIndexOf("<p", SETUP.indexOf(END, SETUP.indexOf(START)));

  it("not configured: the sentence and no button", async () => {
    const html = await renderFragment(SETUP.slice(0, endOfOffer()), START, null, {
      githubOffer: githubSignInOffer({ configured: false }), gitBusy: false, listing: false, startGitHubOAuth: noop,
    });
    assert.match(html, /GitHub sign-in is not configured on this plane yet/);
    assert.doesNotMatch(html, /<button/);
  });

  it("configured: Connect GitHub", async () => {
    const html = await renderFragment(SETUP.slice(0, endOfOffer()), START, null, {
      githubOffer: githubSignInOffer({ configured: true }), gitBusy: false, listing: false, startGitHubOAuth: noop,
    });
    assert.match(html, />Connect GitHub</);
  });

  it("the setup page asks the plane before offering, and starts on the plane it is on", () => {
    assert.match(SETUP, /fetchGithubOAuthStatus\(client, workspaceId\)/);
    assert.match(SETUP, /onConnectGitHub=\{!isSupabase \|\| githubOffer\.kind === "button" \? startGitHubOAuth : undefined\}/);
    assert.match(SETUP, /startGithubOAuth\(client, workspaceId\)/);
    assert.match(SETUP, /savePendingGithubOAuth\(/);
  });
});

describe("the callback: nothing is posted unless GitHub returned this tab's state", () => {
  it("no pending sign-in, or a different state, is refused in the browser", () => {
    assert.match(callbackStateRefusal(null, "stgh_x"), /did not start/);
    assert.match(callbackStateRefusal({ state: "stgh_a" }, "stgh_b"), /did not start/);
    assert.match(callbackStateRefusal({ state: "stgh_a" }, ""), /did not start/);
    assert.equal(callbackStateRefusal({ state: "stgh_a" }, "stgh_a"), null);
  });

  it("the page checks before it calls finishGithubOAuth", () => {
    const branch = CALLBACK.slice(CALLBACK.indexOf('client?.platform === "supabase"'));
    const check = branch.indexOf("callbackStateRefusal(");
    const post = branch.indexOf("finishGithubOAuth(");
    assert.ok(check > 0 && post > check, "the state check must precede the post");
    assert.ok(branch.slice(check, post).includes("return;"), "a refused state must return before posting");
  });

  it("a pending sign-in is read once, and returns only to a path in this app", () => {
    const s = memoryStorage();
    savePendingGithubOAuth({ state: "stgh_1", workspaceId: "ws-1", returnTo: "https://evil.example/x" }, s);
    const p = takePendingGithubOAuth(s);
    assert.deepEqual(p, { state: "stgh_1", workspaceId: "ws-1", returnTo: "/onboarding/setup" });
    assert.equal(takePendingGithubOAuth(s), null, "a pending sign-in could be taken twice");
    assert.equal(safeReturnPath("//evil.example"), "/onboarding/setup");
    assert.equal(safeReturnPath("/onboarding/setup"), "/onboarding/setup");
  });

  it("what reaches the picker is names — a token-shaped field the server never sends is not kept either", () => {
    const s = memoryStorage();
    saveListedRepos({ ok: true, repos: [{ full_name: "maya/app", private: true }], truncated: false, unreadable: 0,
      access_token: "gho_SHOULD_NOT_BE_KEPT" }, s, 1_000);
    assert.doesNotMatch(s.dump(), /gho_/);
    assert.deepEqual(peekListedRepos(s, 2_000).repos, [{ full_name: "maya/app", private: true }]);
    assert.equal(peekListedRepos(s, 1_000 + 31 * 60 * 1000), null, "a stale list was offered as current");
  });

  it("registered names and listed names merge to one row per repository", () => {
    const merged = mergeRepoLists(
      [{ full_name: "Maya/App", registered: true }],
      [{ full_name: "maya/app", private: true }, { full_name: "maya/site", private: false }],
    );
    assert.deepEqual(merged.map((r) => r.full_name), ["Maya/App", "maya/site"]);
    assert.equal(merged[0].registered, true);
  });
});

describe("the three calls send their action and nothing else", () => {
  function capturingClient() {
    const sent = [];
    return { sent, functions: { invoke: async (name, body) => { sent.push({ name, body }); return { data: { ok: true }, error: null }; } } };
  }
  it("status, start, callback", async () => {
    const c = capturingClient();
    await fetchGithubOAuthStatus(c, "ws-1");
    await startGithubOAuth(c, "ws-1");
    await finishGithubOAuth(c, "ws-1", { code: "abc", state: "stgh_1" });
    assert.deepEqual(c.sent, [
      { name: "workspace", body: { action: "github_oauth_status", workspace_id: "ws-1" } },
      { name: "workspace", body: { action: "github_oauth_start", workspace_id: "ws-1" } },
      { name: "workspace", body: { action: "github_oauth_callback", workspace_id: "ws-1", code: "abc", state: "stgh_1" } },
    ]);
  });
});
