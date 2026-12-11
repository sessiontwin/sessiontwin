/**
 * A REFRESH THAT FAILED IS SHOWN AS FAILED, NOT AS THE OLD READING (§38).
 *
 * Settings → Connections → Local tools has a "Refresh status" button. Measured
 * on main (2026-10-09), its handler was
 *
 *     onRefresh={async () => {
 *       await refreshWorkspaceHealth(workspaceId);
 *       await reloadAllHealth();
 *     }}
 *
 * with no try/catch, and `refreshWorkspaceHealth` was
 *
 *     const h = await refreshHealth(workspaceId);
 *     if (h) setHealth(h);
 *
 * `refreshHealth` (src/lib/use-workspace-health.js) records FAILED in its own
 * map and RETHROWS on a transport error, and RESOLVES null when the plane
 * answers `{ data: null, error }`. So on a 503 the click was an unhandled
 * rejection, and on either failure the page's own `health` and `healthState`
 * were never touched: the reading from before the click stayed on screen,
 * graded OK, as if it were the answer to the click.
 *
 * HOW THIS FILE MEASURES. It runs the page's real code, not a regex over it:
 * the `onRefresh` expression and the `refreshWorkspaceHealth` callback are
 * lifted out of Settings.jsx by their own braces and RUN in a scope holding
 * the page module's real exports (compiled the way
 * `settings-says-when-a-read-failed.test.js` compiles it), with every `setX`
 * recorded. Only `refreshHealth` and `reloadAllHealth` — the hook's two
 * functions — are stood in, and the stand-in for `refreshHealth` keeps the
 * hook's contract exactly: graded through the real `readHealthOutcome`, and a
 * throw is rethrown.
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

/** The JS expression inside `attr={ ... }`, at the first `attr={` after `anchor`. */
function liftAttr(anchor, attr) {
  const at = SRC.indexOf(anchor);
  assert.ok(at > 0, `HARNESS: ${JSON.stringify(anchor)} is gone — this guard measures nothing`);
  const open = SRC.indexOf(`${attr}={`, at);
  assert.ok(open > at, `HARNESS: no ${attr}= after ${JSON.stringify(anchor)}`);
  const brace = open + attr.length + 1;
  return SRC.slice(brace + 1, closeOf(SRC, brace) - 1);
}

/** `const name = useCallback(...);` as written in the component. */
function liftCallback(name) {
  const marker = `const ${name} = useCallback(`;
  const at = SRC.indexOf(marker);
  assert.ok(at > 0, `HARNESS: ${marker} is gone`);
  const end = SRC.indexOf("]);", at);
  assert.ok(end > at, `HARNESS: could not bound ${name} by its deps array`);
  return SRC.slice(at, end + 3);
}

/**
 * A scope where every `setX` lands in `state.x`, the page module's exports
 * and `env` are visible, and anything else is a global.
 */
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

/** Build the page's real onRefresh handler, wired to its real refreshWorkspaceHealth. */
async function realOnRefresh({ refreshHealth, reloadAllHealth, state }) {
  const mod = (await loadModule(SETTINGS_PATH)).mod;
  const env = {
    ...mod,
    useCallback: (fn) => fn,
    client: { platform: "supabase" },
    workspaceId: "ws1",
    refreshHealth,
    reloadAllHealth,
    invoke,
    HEALTH_ABSENT,
    HEALTH_OK,
    HEALTH_FAILED,
    readHealthOutcome,
  };
  const scope = scopeFor(env, state);
  // eslint-disable-next-line no-new-func
  env.refreshWorkspaceHealth = new Function("scope", `with (scope) { ${liftCallback("refreshWorkspaceHealth")}\nreturn refreshWorkspaceHealth; }`)(scope);
  const expr = liftAttr('id="conn-tools"', "onRefresh");
  // eslint-disable-next-line no-new-func
  return new Function("scope", `with (scope) { return (${expr}); }`)(scope);
}

/** The hook's `refreshHealth`, contract kept: graded by readHealthOutcome, a throw rethrown. */
function hookRefreshHealth(client) {
  return async (wsId) => {
    const value = await invoke(client, "workspace", { action: "connection_health", workspace_id: wsId });
    return readHealthOutcome(value).health;
  };
}

function planeClient(answer) {
  return {
    platform: "supabase",
    functions: {
      async invoke(_name, body) {
        if (body?.action !== "connection_health") return { data: {} };
        return answer();
      },
    },
  };
}

const OLD = { workspace: { cli_linked: true, worker_online: true } };
const FRESH = { workspace: { cli_linked: true, worker_online: false } };

describe("Refresh status — a failed re-read is FAILED, never the old reading", () => {
  it("connection_health rejects (503): onRefresh resolves, health is cleared and healthState is FAILED", async () => {
    const state = { health: OLD, healthState: HEALTH_OK };
    const client = planeClient(() => { const e = new Error("connection_health failed (503)"); e.status = 503; throw e; });
    let reloaded = 0;
    const onRefresh = await realOnRefresh({
      refreshHealth: hookRefreshHealth(client),
      reloadAllHealth: async () => { reloaded += 1; },
      state,
    });
    let rejected = null;
    await Promise.resolve(onRefresh()).catch((ex) => { rejected = ex; });
    assert.equal(rejected, null, `the click is an unhandled rejection: ${rejected?.message}`);
    assert.equal(state.healthState, HEALTH_FAILED,
      `the user reads the reading from before the click as current (healthState ${state.healthState})`);
    assert.equal(state.health, null, "the old health payload is still on screen after a failed re-read");
    assert.equal(reloaded, 1, "the company list's health was not re-read beside it");
  });

  it("the plane resolves { data: null, error } (supabase-js's shape): FAILED, not the old reading", async () => {
    const state = { health: OLD, healthState: HEALTH_OK };
    const client = planeClient(() => ({ data: null, error: { message: "boom" } }));
    const onRefresh = await realOnRefresh({
      refreshHealth: hookRefreshHealth(client),
      reloadAllHealth: async () => {},
      state,
    });
    await onRefresh();
    assert.equal(state.healthState, HEALTH_FAILED);
    assert.equal(state.health, null);
  });

  it("a re-read that answers is shown and graded OK — a FAILED card from before clears", async () => {
    const state = { health: OLD, healthState: HEALTH_FAILED };
    const client = planeClient(() => ({ data: FRESH }));
    const onRefresh = await realOnRefresh({
      refreshHealth: hookRefreshHealth(client),
      reloadAllHealth: async () => {},
      state,
    });
    await onRefresh();
    assert.equal(state.healthState, HEALTH_OK);
    assert.deepEqual(state.health, FRESH);
  });

  it("the company list's re-read throwing still leaves the click resolved", async () => {
    const state = { health: OLD, healthState: HEALTH_OK };
    const client = planeClient(() => ({ data: FRESH }));
    const onRefresh = await realOnRefresh({
      refreshHealth: hookRefreshHealth(client),
      reloadAllHealth: async () => { throw new Error("list read broke"); },
      state,
    });
    let rejected = null;
    await Promise.resolve(onRefresh()).catch((ex) => { rejected = ex; });
    assert.equal(rejected, null, `the click is an unhandled rejection: ${rejected?.message}`);
    assert.equal(state.healthState, HEALTH_OK);
  });
});
