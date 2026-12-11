/**
 * A REVOKE THAT LANDED IS NOT REPORTED AS A FAILURE (§38, credential safety).
 *
 * Settings → Connections → "Revoke this Mac" cuts a Mac's credential. Measured
 * on main (2026-10-09), its handler ran, inside ONE try:
 *
 *     revoke_cli_token  →  workspace get  →  setCliCmd("")  →  setCliOk(...)
 *                       →  refreshWorkspaceHealth  →  reloadAllHealth
 *     catch (ex) { setCliErr(ex.message) }
 *
 * So when the revoke answered ok and the `get` re-read after it was refused
 * (a 503), "Revoked." was never set and the red line under the button read
 * the re-read's error — a founder who had just cut a credential was told, in
 * effect, that cutting it failed. The credential was gone; the screen said
 * otherwise. The classic-link mint (create_cli_token) and register-by-name
 * (register_repo) had the same shape: a write that landed, reported through
 * the failure of a read after it.
 *
 * The rule pinned here: the write's own answer is reported straight after it
 * arrives; the re-reads run in their own try, and when one does not answer the
 * page says the status was NOT RE-READ — never that the write failed.
 *
 * HOW THIS FILE MEASURES. The real handlers are lifted out of Settings.jsx by
 * their own braces (the revoke and mint `onClick`, the register `onSubmit`)
 * together with the page's real `refreshWorkspaceHealth`, and RUN in a scope
 * holding the page module's real exports and a fake plane client driven
 * through the real `invoke`. Every `setX` is recorded.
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
const SRC = blankComments(readFileSync(SETTINGS_PATH, "utf8"));
const require = createRequire(join(ROOT, "package.json"));

/* ── loading the real page module (same recipe as settings-says-when-a-read-failed) ── */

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

/* ── lifting code out of the page by its own braces ─────────────────────── */

/** Index just past the `}` that closes the `{` at `open` (strings skipped). */
function closeOf(src, open) {
  assert.equal(src[open], "{", "HARNESS: closeOf must start on a brace");
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "\"" || ch === "'") {
      const nl = src.indexOf("\n", i);
      const end = src.indexOf(ch, i + 1);
      if (end > i && (nl < 0 || end < nl)) { i = end; continue; }
    } else if (ch === "`") {
      const end = src.indexOf("`", i + 1);
      assert.ok(end > i, "HARNESS: unterminated template literal");
      i = end;
      continue;
    } else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  throw new Error("HARNESS: unbalanced braces");
}

/** The JS expression inside the LAST `attr={ ... }` that opens before `anchor`. */
function liftAttrBefore(anchor, attr) {
  const at = SRC.indexOf(anchor);
  assert.ok(at > 0, `HARNESS: ${JSON.stringify(anchor)} is gone — this guard measures nothing`);
  const open = SRC.lastIndexOf(`${attr}={`, at);
  assert.ok(open > 0, `HARNESS: no ${attr}= before ${JSON.stringify(anchor)}`);
  const brace = open + attr.length + 1;
  const end = closeOf(SRC, brace);
  assert.ok(end > at || at - end < 120, `HARNESS: the ${attr} handler before ${JSON.stringify(anchor)} closes far from it — wrong handler`);
  return SRC.slice(brace + 1, end - 1);
}

function liftCallback(name) {
  const marker = `const ${name} = useCallback(`;
  const at = SRC.indexOf(marker);
  assert.ok(at > 0, `HARNESS: ${marker} is gone`);
  const end = SRC.indexOf("]);", at);
  assert.ok(end > at, `HARNESS: could not bound ${name} by its deps array`);
  return SRC.slice(at, end + 3);
}

function scopeFor(env, state) {
  const setter = (name) => {
    const key = name[3].toLowerCase() + name.slice(4);
    return (v) => { state[key] = typeof v === "function" ? v(state[key]) : v; };
  };
  return new Proxy(env, {
    has: (t, k) => typeof k === "string" && (k in t || /^set[A-Z]/.test(k)),
    get: (t, k) => {
      if (k === Symbol.unscopables) return undefined;
      if (k in t) return t[k];
      if (typeof k === "string" && /^set[A-Z]/.test(k)) return setter(k);
      return undefined;
    },
  });
}

/* ── the plane ──────────────────────────────────────────────────────────── */

const WS = { id: "ws1", name: "Acme", owner_email: "owner@acme.test", platform: "supabase", cli_linked: true };

/**
 * A plane client. `answers[action]` is a function returning the `data`, or
 * throwing; anything unlisted answers `{}`.
 */
function planeClient(answers) {
  const calls = [];
  return {
    calls,
    platform: "supabase",
    functions: {
      async invoke(_name, body) {
        calls.push(body?.action);
        const answer = answers[body?.action];
        return { data: answer ? answer() : {} };
      },
    },
  };
}

function refused(what) {
  const e = new Error(`${what} failed (503)`);
  e.status = 503;
  return () => { throw e; };
}

/** The hook's `refreshHealth`, contract kept: graded by readHealthOutcome, a throw rethrown. */
function hookRefreshHealth(client) {
  return async (wsId) => {
    const value = await invoke(client, "workspace", { action: "connection_health", workspace_id: wsId });
    return readHealthOutcome(value).health;
  };
}

/** Lift the handler before `anchor` and bind it to a scope over `client`. */
async function realHandler(anchor, attr, client, state, extra = {}) {
  const mod = (await loadModule(SETTINGS_PATH)).mod;
  let reloaded = 0;
  const env = {
    ...mod,
    useCallback: (fn) => fn,
    client,
    workspaceId: "ws1",
    confirm: () => true,
    invoke,
    refreshHealth: hookRefreshHealth(client),
    reloadAllHealth: async () => { reloaded += 1; },
    HEALTH_ABSENT,
    HEALTH_OK,
    HEALTH_FAILED,
    readHealthOutcome,
    ...extra,
  };
  const scope = scopeFor(env, state);
  // eslint-disable-next-line no-new-func
  env.refreshWorkspaceHealth = new Function("scope", `with (scope) { ${liftCallback("refreshWorkspaceHealth")}\nreturn refreshWorkspaceHealth; }`)(scope);
  const expr = liftAttrBefore(anchor, attr);
  // eslint-disable-next-line no-new-func
  const fn = new Function("scope", `with (scope) { return (${expr}); }`)(scope);
  return { fn, reloaded: () => reloaded };
}

const REVOKE = "\"Revoke this machine's credential?";
const MINT = "{cliLinked ? \"Rotate classic link\"";
const REGISTER = "htmlFor=\"repo-name-supabase\"";
const EVENT = { preventDefault() {} };

/** The sentence must say the status was not re-read — and never that the write failed. */
function assertNotReread(said, write, raw) {
  assert.ok(said, `nothing says the status after the ${write} was not re-read`);
  assert.notEqual(said, raw, `the ${write} is reported through the re-read's raw error: ${JSON.stringify(said)}`);
  assert.match(said, /not re-read/i, `the user is not told the status was not re-read: ${JSON.stringify(said)}`);
  assert.match(said, /Unknown/, `the unread status is not called Unknown: ${JSON.stringify(said)}`);
  assert.doesNotMatch(said, new RegExp(`${write.slice(0, 6)}[^.]*(fail|did not|could not|was not (?!re-read))`, "i"),
    `the ${write} itself is called a failure: ${JSON.stringify(said)}`);
}

describe("Revoke this Mac — the revoke's answer is the revoke's result", () => {
  it("revoke answers ok and `get` throws 503: cliOk is set and cliErr does not say the revoke failed", async () => {
    const state = { cliErr: "", cliOk: "", cliCmd: "morning link --token old", ws: WS, health: { workspace: WS }, healthState: HEALTH_OK };
    const client = planeClient({
      revoke_cli_token: () => ({ ok: true, revoked: true }),
      get: refused("workspace"),
      connection_health: () => ({ workspace: { ...WS, cli_linked: false } }),
    });
    const { fn } = await realHandler(REVOKE, "onClick", client, state);
    await fn();
    assert.ok(client.calls.includes("revoke_cli_token"), "HARNESS: the handler never sent the revoke");
    assert.equal(state.cliOk, "Revoked.", `the revoke that landed is not reported (cliOk ${JSON.stringify(state.cliOk)}, cliErr ${JSON.stringify(state.cliErr)})`);
    assert.equal(state.cliCmd, "", "the old link command is still on screen after the credential was cut");
    assertNotReread(state.cliErr, "revoke", "workspace failed (503)");
  });

  it("the handler's own note is the success sentence, not a cheerier one", async () => {
    const note = "Revoked. A run already leased keeps going until it ends.";
    const state = { cliErr: "", cliOk: "", cliCmd: "x", ws: WS };
    const client = planeClient({
      revoke_cli_token: () => ({ ok: true, note }),
      get: refused("workspace"),
      connection_health: refused("connection_health"),
    });
    const { fn } = await realHandler(REVOKE, "onClick", client, state);
    await fn();
    assert.equal(state.cliOk, note);
    assertNotReread(state.cliErr, "revoke", "workspace failed (503)");
    assert.equal(state.healthState, HEALTH_FAILED, "a failed health re-read after the revoke is not graded FAILED");
    assert.equal(state.health, null, "the health from before the revoke is still shown as current");
  });

  it("CONTROL: a refused revoke is still a failure, and nothing says Revoked", async () => {
    const state = { cliErr: "", cliOk: "", cliCmd: "x", ws: WS };
    const client = planeClient({ revoke_cli_token: refused("revoke_cli_token") });
    const { fn } = await realHandler(REVOKE, "onClick", client, state);
    await fn();
    assert.equal(state.cliOk, "");
    assert.match(state.cliErr, /revoke_cli_token failed \(503\)/);
    assert.ok(!client.calls.includes("get"), "a refused revoke still re-read the company as if it had landed");
  });

  it("every re-read answering: no not-re-read sentence, the fresh company, health graded OK", async () => {
    const fresh = { ...WS, cli_linked: false };
    const state = { cliErr: "", cliOk: "", cliCmd: "x", ws: WS };
    const client = planeClient({
      revoke_cli_token: () => ({ ok: true }),
      get: () => ({ workspace: fresh }),
      connection_health: () => ({ workspace: fresh }),
    });
    const { fn, reloaded } = await realHandler(REVOKE, "onClick", client, state);
    await fn();
    assert.equal(state.cliOk, "Revoked.");
    assert.equal(state.cliErr, "");
    assert.deepEqual(state.ws, fresh);
    assert.equal(state.healthState, HEALTH_OK);
    assert.equal(reloaded(), 1);
  });
});

describe("the same split, on the two other writes beside it", () => {
  it("mint: create_cli_token answers and `get` throws — the one-time command and its sentence stay, nothing says it failed", async () => {
    const state = { cliErr: "", cliOk: "", cliCmd: "", ws: WS };
    const client = planeClient({
      create_cli_token: () => ({ token: "stw_one_time" }),
      get: refused("workspace"),
      connection_health: () => ({ workspace: WS }),
    });
    const { fn } = await realHandler(MINT, "onClick", client, state);
    await fn();
    assert.match(state.cliCmd, /morning link --token stw_one_time --workspace ws1/,
      "the token shown once is gone from the screen");
    assert.ok(state.cliOk, "the mint that landed is not reported");
    assertNotReread(state.cliErr, "link", "workspace failed (503)");
  });

  it("register_repo answers and the repository list re-read throws — Registered stays, nothing says it failed", async () => {
    const state = { gitErr: "", gitOk: "", repoName: "acme/app", repositories: [] };
    const client = planeClient({
      register_repo: () => ({ repository: { full_name: "acme/app" } }),
      list_repositories: refused("list_repositories"),
      list_repos: refused("list_repos"),
      connection_health: () => ({ workspace: WS }),
    });
    const { fn } = await realHandler(REGISTER, "onSubmit", client, state, { repoName: "acme/app" });
    await fn(EVENT);
    assert.match(state.gitOk, /Registered acme\/app/, `the registration that landed is not reported (gitErr ${JSON.stringify(state.gitErr)})`);
    assert.equal(state.repoName, "");
    assertNotReread(state.gitErr, "registration", "list_repos failed (503)");
  });

  it("CONTROL: a refused register_repo is still a failure", async () => {
    const state = { gitErr: "", gitOk: "", repoName: "acme/app" };
    const client = planeClient({ register_repo: refused("register_repo") });
    const { fn } = await realHandler(REGISTER, "onSubmit", client, state, { repoName: "acme/app" });
    await fn(EVENT);
    assert.equal(state.gitOk, "");
    assert.match(state.gitErr, /register_repo failed \(503\)/);
  });
});
