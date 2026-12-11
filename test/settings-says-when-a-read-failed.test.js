/**
 * SETTINGS SAYS WHEN A READ FAILED — and does not demote the owner to Member.
 *
 * Settings is the page where the owner invites people and pays. Measured on
 * main (2026-10-08), every load failure on it was swallowed:
 *
 *   · the boot effect ended in `catch { /* redirect *\/ }`, so a failed
 *     `workspace list` left a blank page with no sentence and no Retry;
 *   · the per-company effect ended in `catch { /* ignore *\/ }` around `get`,
 *     `auth.me()`, `list_connections` and `list_repositories`/`list_repos`.
 *     `isOwner` starts `false`, so on a 503 the owner read "Member", "Only the
 *     owner can delete this company", "Only the owner can approve a classic
 *     connection" and "Only the owner can invite" — about themselves;
 *   · the health card's Retry reset `healthState` to ABSENT, the read threw
 *     again, and the error was dropped: the FAILED card vanished, which reads
 *     as "nothing left to do" (§38);
 *   · a failed repository list — a secondary read — threw the company, the
 *     owner check and billing away with it.
 *
 * And the Plan tab printed internal jargon beside Subscribe ("Paying users
 * (D5.3) stay BLOCKED-ON-FOUNDER", "design-partner experiment") — words for
 * the founder's backlog, not for a customer deciding whether to pay.
 *
 * HOW THIS FILE MEASURES. It runs the real code, never only a regex over it:
 *   · both load effects are lifted out of `useEffect(...)` by their own
 *     dependency arrays and RUN against a fake client, the recipe
 *     `a-failed-read-is-not-a-progress-state.test.js` uses for OS.runtime.jsx;
 *   · the page itself is compiled and rendered through react-dom/server in a
 *     MemoryRouter, before any read has answered (`ws` null), which is
 *     exactly the screen a failed read leaves behind.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { invoke } from "../src/lib/api.js";
import { blankComments } from "./tests-source-block.js";
import {
  HEALTH_ABSENT,
  HEALTH_FAILED,
  HEALTH_OK,
  readHealthOutcome,
} from "../src/lib/use-workspace-health.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SETTINGS_PATH = join(ROOT, "src/pages/Settings.jsx");
const SRC = readFileSync(SETTINGS_PATH, "utf8");
const require = createRequire(join(ROOT, "package.json"));

const OWNER = "owner@acme.test";
const MATE = "mate@acme.test";

/* ── loading the real page module ───────────────────────────────────────── */

/**
 * The dev-bypass gate, answered the way a production build answers it (Node
 * has no `import.meta.env`, so the real gate throws when called). Every other
 * export of the real module is passed through untouched.
 */
const devBypassStub = (absPath) => "data:text/javascript;base64," + Buffer.from(
  `export * from "${pathToFileURL(absPath).href}";\n`
  + "export function devBypassEnabled() { return false; }\n",
).toString("base64");

const loaded = new Map();
async function loadModule(absPath) {
  if (loaded.has(absPath)) return loaded.get(absPath);
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(absPath, "utf8"), absPath.split("/").pop(), {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(absPath);
  /* A stylesheet is the bundler's business; `import.meta.env` is folded the
   * way `vite build` folds it for production. */
  const code0 = out.code
    .replace(/^import\s+"[^"]+\.css";?\s*$/gm, "")
    .replace(/import\.meta\.env/g, "({ DEV: false })");
  const IMPORT = /^((?:import|export)\s[^;]*?\sfrom\s*)"([^"]+)"/gm;
  const urls = new Map();
  for (const [, , spec] of code0.matchAll(IMPORT)) {
    if (urls.has(spec)) continue;
    if (/dev-bypass\.js$/.test(spec)) urls.set(spec, devBypassStub(join(dir, spec)));
    else if (spec.startsWith(".") && spec.endsWith(".jsx")) urls.set(spec, (await loadModule(join(dir, spec))).url);
    else if (spec.startsWith(".")) urls.set(spec, pathToFileURL(join(dir, spec)).href);
    else urls.set(spec, pathToFileURL(require.resolve(spec)).href);
  }
  const code = code0.replace(IMPORT, (_, head, spec) => `${head}"${urls.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  const entry = { url, mod: await import(url) };
  loaded.set(absPath, entry);
  return entry;
}

async function settingsModule() {
  return (await loadModule(SETTINGS_PATH)).mod;
}

/* ── the two load effects, lifted and run ───────────────────────────────── */

/** The body of the `useEffect` that opens at `openMarker` and closes at `closeMarker`. */
function liftEffect(openMarker, closeMarker) {
  const open = SRC.indexOf(openMarker);
  assert.ok(open > 0, `HARNESS: the effect opening ${JSON.stringify(openMarker)} is gone — this guard measures nothing`);
  const close = SRC.indexOf(closeMarker, open);
  assert.ok(close > open, `HARNESS: the effect could not be bounded by ${JSON.stringify(closeMarker)}`);
  return SRC.slice(open + "useEffect(() => {".length, close);
}

const DETAIL_BODY = liftEffect(
  "useEffect(() => {\n    if (!client || !activeWsId) return undefined;",
  "}, [client, activeWsId, healthRetryTick]);",
);
const BOOT_BODY = liftEffect(
  "useEffect(() => {\n    document.title = \"Settings — sessiontwin\";",
  "}, [navigate",
);

/**
 * Run a lifted effect body. Every `setX` the body calls lands in `state.x`
 * (functional updates included); every other free name comes from `env`.
 * A name in neither is a ReferenceError, which fails loudly.
 */
async function runEffect(body, env, state) {
  const setter = (name) => {
    const key = name[3].toLowerCase() + name.slice(4);
    return (v) => { state[key] = typeof v === "function" ? v(state[key]) : v; };
  };
  const scope = new Proxy(env, {
    has: (t, k) => typeof k === "string" && (k in t || /^set[A-Z]/.test(k)),
    get: (t, k) => {
      if (k === Symbol.unscopables) return undefined;
      if (k in t) return t[k];
      if (typeof k === "string" && /^set[A-Z]/.test(k)) return setter(k);
      return undefined;
    },
  });
  // eslint-disable-next-line no-new-func
  const run = new Function("scope", `with (scope) { ${body} }`);
  run(scope);
  // The body fires an async IIFE and returns its cleanup; let it settle.
  for (let i = 0; i < 50; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setImmediate(r));
  }
  return state;
}

const WORKSPACE = {
  id: "ws1",
  name: "Acme",
  owner_email: OWNER,
  member_emails: [OWNER, MATE],
  platform: "supabase",
};

/** A client whose reads answer, unless `fail` names the action (or "billing" / "me"). */
function fakeClient({ fail = {}, platform = "supabase", me = OWNER } = {}) {
  const calls = [];
  const refuse = (key) => {
    const e = new Error(fail[key]);
    e.status = 503;
    throw e;
  };
  return {
    calls,
    platform,
    auth: {
      async me() {
        if (fail.me) refuse("me");
        return { email: me };
      },
    },
    functions: {
      async invoke(name, body) {
        const key = name === "billing" ? "billing" : body?.action;
        calls.push(key);
        if (fail[key]) refuse(key);
        switch (key) {
          case "list": return { data: { workspaces: [{ id: "ws1", name: "Acme" }] } };
          case "list_signup_invites": return { data: { ok: false } };
          case "get": return { data: { workspace: { ...WORKSPACE, platform } } };
          case "billing": return { data: { plan: "free", free_runs: 3, stripe_configured: true, price_label: "$X/mo" } };
          case "list_connections": return { data: { connections: [{ id: "c1", github_login: "acme" }] } };
          case "list_mail_connections": return { data: { connections: [] } };
          case "connection_health": return { data: { workspace: { cli_linked: true } } };
          case "list_repositories": return { data: { repositories: [{ id: "r1", full_name: "acme/app" }] } };
          case "list_repos": return { data: { repositories: [{ id: "r1", full_name: "acme/app" }] } };
          default: return { data: {} };
        }
      },
    },
  };
}

async function settingsEnv() {
  const mod = await settingsModule();
  return {
    invoke, // the REAL invoke, envelope unwrapping and all
    readHealthOutcome,
    HEALTH_ABSENT,
    HEALTH_OK,
    HEALTH_FAILED,
    ...mod, // whatever pure helpers the page exports for its effects
  };
}

async function runDetail(client, state = {}) {
  const env = { ...(await settingsEnv()), client, activeWsId: "ws1" };
  return runEffect(DETAIL_BODY, env, state);
}

describe("1 · the company read: a failure is said, never swallowed", () => {
  it("a 503 on `workspace get` is named in loadErr, and the health card reads FAILED", async () => {
    const state = await runDetail(fakeClient({ fail: { get: "edge function returned 503" } }));
    // On main this reads "Expected values to be strictly equal: 'string' !== 'undefined'":
    // the catch was `catch { /* ignore */ }` and nothing was ever set.
    assert.equal(typeof state.loadErr, "string", "the failure was swallowed — loadErr was never set");
    assert.ok(state.loadErr.trim().length > 0, "loadErr is set but empty");
    assert.equal(state.healthState, HEALTH_FAILED,
      "the read-state was reset to ABSENT and left there — a failed read must read FAILED");
  });

  it("Retry with `get` still failing keeps FAILED — the card does not vanish", async () => {
    const client = fakeClient({ fail: { get: "edge function returned 503" } });
    const state = await runDetail(client);
    assert.equal(state.healthState, HEALTH_FAILED);
    // The health card's Retry re-runs this same effect (healthRetryTick).
    await runDetail(client, state);
    assert.equal(state.healthState, HEALTH_FAILED,
      "Retry reset the state to ABSENT and dropped the error: the FAILED card vanished");
    assert.ok(String(state.loadErr || "").trim(), "the second failure was not named");
  });

  it("a failed `auth.me()` is a failure too — ownership is unread, not 'member'", async () => {
    const state = await runDetail(fakeClient({ fail: { me: "auth timed out" } }));
    assert.ok(String(state.loadErr || "").trim(), "the failed identity read was swallowed");
    assert.notEqual(state.isOwner, false, "an unread identity was recorded as 'not the owner'");
  });

  it("a successful run clears the previous failure", async () => {
    const state = await runDetail(fakeClient({ fail: { get: "503" } }));
    await runDetail(fakeClient(), state);
    assert.equal(state.loadErr, "", "a stale error sat over a page that has since read cleanly");
    assert.equal(state.healthState, HEALTH_OK);
    assert.equal(state.isOwner, true);
    assert.equal(state.ws?.id, "ws1");
  });

  it("a redirect to sign in is not a failure to report", async () => {
    const state = await runDetail(fakeClient({ fail: { get: "redirecting to sign in" } }));
    assert.ok(!state.loadErr, `a navigation was reported as a failure: ${state.loadErr}`);
  });
});

describe("2 · a secondary read failing does not throw the company away", () => {
  it("list_repositories AND list_repos failing still sets ws, isOwner and billing", async () => {
    const state = await runDetail(fakeClient({
      fail: { list_repositories: "502", list_repos: "502" },
    }));
    // On main this reads "undefined !== 'ws1'": the repo read threw past
    // setWs, and the owner was left at the default `false`.
    assert.equal(state.ws?.id, "ws1", "a failed repository list discarded the company");
    assert.equal(state.isOwner, true, "a failed repository list discarded ownership");
    assert.equal(state.billing?.plan, "free", "a failed repository list discarded billing");
    assert.equal(state.healthState, HEALTH_OK, "health answered; it must not be thrown away either");
    assert.ok(String(state.loadErr || "").trim(), "the failed repository read must still be named");
  });

  it("on the legacy plane, list_connections failing still sets ws and isOwner", async () => {
    const state = await runDetail(fakeClient({
      platform: "base44",
      fail: { list_connections: "500" },
    }));
    assert.equal(state.ws?.id, "ws1");
    assert.equal(state.isOwner, true);
    assert.deepEqual(state.repositories?.map((r) => r.full_name), ["acme/app"],
      "the repository read that succeeded was dropped with the one that failed");
    assert.ok(String(state.loadErr || "").trim());
  });

  it("a member is still a member when everything answers", async () => {
    const state = await runDetail(fakeClient({ me: MATE }));
    assert.equal(state.isOwner, false);
    assert.equal(state.loadErr, "");
  });
});

describe("3 · the boot read: a failed workspace list is said, with a way to retry", () => {
  async function runBoot({ requireAuth, client }) {
    const state = {};
    const navigated = [];
    const env = {
      ...(await settingsEnv()),
      document: { title: "" },
      requireAuth,
      navigate: (path) => navigated.push(path),
      getWorkspaceId: () => null,
    };
    if (client) env.client = client;
    await runEffect(BOOT_BODY, env, state);
    return { state, navigated };
  }

  it("a 503 on `workspace list` is named in loadErr", async () => {
    const client = fakeClient({ fail: { list: "edge function returned 503" } });
    const { state } = await runBoot({ requireAuth: async () => ({ client, me: { email: OWNER } }) });
    // On main: `catch { /* redirect */ }` — nothing set, a blank page.
    assert.ok(String(state.loadErr || "").trim(), "a failed workspace list was swallowed");
  });

  it("requireAuth's own redirect throw stays silent", async () => {
    const { state } = await runBoot({
      requireAuth: async () => { throw new Error("redirecting to sign in"); },
    });
    assert.ok(!state.loadErr, `the sign-in redirect was reported as a failure: ${state.loadErr}`);
  });

  it("a clean boot picks the company and reports nothing", async () => {
    const client = fakeClient();
    const { state, navigated } = await runBoot({ requireAuth: async () => ({ client, me: { email: OWNER } }) });
    assert.equal(state.activeWsId, "ws1");
    assert.deepEqual(navigated, []);
    assert.ok(!state.loadErr);
  });
});

/* ── the screen, before any read has answered ───────────────────────────── */

async function renderSettingsTab(hash) {
  const mod = await settingsModule();
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { MemoryRouter } = await import(pathToFileURL(require.resolve("react-router-dom")).href);
  const prior = globalThis.location;
  globalThis.location = { hash, pathname: "/settings", search: "" };
  try {
    return renderToStaticMarkup(
      createElement(MemoryRouter, { initialEntries: ["/settings"] }, createElement(mod.default)),
    );
  } finally {
    globalThis.location = prior;
  }
}

const textOf = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");

describe("4 · while the company is unread, nobody is told the user is a Member", () => {
  for (const [hash, line] of [
    ["#profile", "the Role row"],
    ["#general", "the delete-company line"],
    ["#connections", "the classic-connection line"],
    ["#team", "the invite line"],
  ]) {
    it(`${hash}: ${line} says Unknown, not Member and not 'Only the owner can'`, async () => {
      const text = textOf(await renderSettingsTab(hash));
      // On main: "Member", "Only the owner can delete this company.",
      // "Only the owner can approve a classic connection.", "Only the owner can invite."
      assert.doesNotMatch(text, /\bMember\b/, `${hash} calls an unread viewer a Member`);
      assert.doesNotMatch(text, /Only the owner can/, `${hash} tells an unread viewer the user is not the owner`);
    });
  }

  it("#profile says Unknown for the role", async () => {
    const text = textOf(await renderSettingsTab("#profile"));
    assert.match(text, /Role\s+Unknown/, "the Role row does not say Unknown while ownership is unread");
  });

  it("the load-error banner carries a Retry", () => {
    const code = blankComments(SRC);
    const at = code.indexOf("{loadErr && (");
    assert.ok(at > 0, "no branch renders loadErr");
    const banner = code.slice(at, at + 1200);
    assert.match(banner, /\{loadErr\}/, "the banner does not show what failed");
    assert.match(banner, /onClick=\{retryLoad\}[\s\S]*Retry/, "the banner has no Retry");
  });
});

describe("5 · the Plan tab speaks to a customer, not to the backlog", () => {
  const JARGON = /BLOCKED-ON-FOUNDER|D5\.3|\bD5\b|design-partner experiment/;

  it("the rendered Plan tab carries no internal jargon (billing unread)", async () => {
    const text = textOf(await renderSettingsTab("#plan"));
    // On main: "Paying users (D5) stay BLOCKED-ON-FOUNDER".
    assert.doesNotMatch(text, JARGON);
  });

  it("with Stripe configured and a price, the note names the price and no jargon", async () => {
    const mod = await settingsModule();
    assert.equal(typeof mod.planCheckoutNote, "function",
      "Settings.jsx does not export planCheckoutNote — the Plan note cannot be measured");
    /* portal_configured added 2026-11-13 (legal audit L-05): a priced
     * checkout with no online way to cancel is the defect, and its note now
     * says why there is no Subscribe button instead of naming a price. */
    const billing = { plan: "free", stripe_configured: true, price_label: "$X/mo", portal_configured: true };
    const note = mod.planCheckoutNote(billing);
    assert.doesNotMatch(note, JARGON);
    assert.match(note, /\$X\/mo/, "the note does not name the price billing reported");
    assert.match(note, /when (it|they|a run) starts?/i, "the note drops the counting rule");
  });

  it("the Plan tab's code draws that note, and no jargon in its JSX", () => {
    const at = SRC.indexOf('{tab === "plan" && (');
    const end = SRC.indexOf('{tab === "team" && (', at);
    assert.ok(at > 0 && end > at, "HARNESS: could not bound the Plan tab");
    const code = blankComments(SRC.slice(at, end));
    assert.match(code, /planCheckoutNote\(billing\)/);
    assert.doesNotMatch(code, JARGON);
  });

  it("no note is invented before billing answers, and an unpriced Stripe says so", async () => {
    const mod = await settingsModule();
    assert.equal(mod.planCheckoutNote(null), "");
    const unpriced = mod.planCheckoutNote({ plan: "free", stripe_configured: true, price_label: "  " });
    assert.doesNotMatch(unpriced, JARGON);
    assert.doesNotMatch(unpriced, /undefined|null/);
    // Unconfigured Stripe is said by the Plan tab's own JSX, which the
    // jargon check on the tab's code above covers.
    assert.equal(mod.planCheckoutNote({ plan: "free", stripe_configured: false }), "");
    assert.equal(mod.planCheckoutNote({ plan: "pro", stripe_configured: true, price_label: "$X/mo" }), "",
      "a paid plan is told the price of what it already has");
  });
});
