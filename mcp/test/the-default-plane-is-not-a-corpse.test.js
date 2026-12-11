/**
 * THE DEFAULT PLANE IS NOT A CORPSE.
 *
 * Measured 2026-09-17 on HEAD 4835e35: `DEFAULT_API_BASE` in `src/config.js`
 * was "https://sessiontwin-ai.base44.app/api/functions" — the plane the
 * product left on 2026-08-21. `morning/lib/cloud.js` fixed its own copy of
 * this defect that day and wrote the reason down; this server kept it for
 * four more weeks. Worse, every "session" tool went through `@base44/sdk`
 * with `serverUrl` hardcoded to base44, so even an operator who set
 * STWIN_API_BASE to Supabase had their dashboard calls sent to the graveyard.
 *
 * This file holds three things:
 *
 *   1. the default names the Supabase plane (`<ref>.supabase.co/functions/v1`)
 *      of the project the operator configured (STWIN_SUPABASE_REF), NEVER
 *      base44 again, and — since 2026-10-24, when the hosted product's own
 *      ref stopped being written into config.js — NO project at all when none
 *      is configured: a call is then refused by name before any request;
 *   2. on that plane every call is the plain HTTP shape with the CLI token —
 *      `POST ${base}/<function>`, Bearer, JSON body — which the Supabase edge
 *      functions accept (`_shared/auth.ts` cli_token mode); the Base44 SDK is
 *      constructed only for an explicit base44 base;
 *   3. a function the Supabase plane does not serve (`chat`, `audit`) is
 *      refused BY NAME, before any request leaves, with
 *      `reason: "function_not_on_plane"` — never a 404 from a plausible URL.
 *
 * MUTATION PROOF (done while writing this): with DEFAULT_API_BASE set back to
 * the base44 URL, "the default names the Supabase plane and never base44"
 * and "loadConfig with nothing set lands on the Supabase plane" go red;
 * restored, green.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { loadConfig, planeOf } from "../src/config.js";
import { SessionTwinClient } from "../src/client.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..", "src");

/* The project every client below talks to. It is an example ref, not anybody's
 * project: which project is real is the operator's configuration. The suite
 * runs with STWIN_SUPABASE_REF set to it (package.json `test:mcp`), so the
 * module-level default and this constant name the same base. */
const EXAMPLE_REF = "exampleprojectref000";
const DEFAULT_API_BASE = `https://${EXAMPLE_REF}.supabase.co/functions/v1`;

/**
 * Load src/config.js and src/client.js in a CHILD process whose environment is
 * exactly `env` plus PATH, with HOME pointed at an empty directory so no
 * operator cloud.json is read. Prints one marked JSON line; a child that never
 * got that far is a harness failure, not a verdict.
 */
function inChild(env, body) {
  const home = mkdtempSync(join(tmpdir(), "mcp-plane-"));
  try {
    const cfg = JSON.stringify(pathToFileURL(join(SRC, "config.js")).href);
    const cli = JSON.stringify(pathToFileURL(join(SRC, "client.js")).href);
    const code = `const c = await import(${cfg}); const { SessionTwinClient } = await import(${cli});
      let fetched = 0; globalThis.fetch = async () => { fetched++; return { ok: true, status: 200, json: async () => ({}) }; };
      const out = await (async () => { ${body} })();
      console.log("RESULT=" + JSON.stringify({ ...out, fetched }));`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      env: { PATH: process.env.PATH, HOME: home, MORNING_HOME: join(home, ".morning"), ...env },
      encoding: "utf8",
      timeout: 30_000,
    });
    const line = String(r.stdout || "").split("\n").find((l) => l.startsWith("RESULT="));
    assert.ok(line, `harness failure: the child never reported (exit ${r.status}):\n${r.stderr}`);
    return JSON.parse(line.slice("RESULT=".length));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function withCleanEnv(fn) {
  const prev = { ...process.env };
  for (const k of ["STWIN_TOKEN", "STWIN_ACCESS_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_API_BASE", "STWIN_SUPABASE_REF", "MORNING_SUPABASE_REF"]) {
    delete process.env[k];
  }
  try { return fn(); } finally { process.env = prev; }
}

describe("1. the default names the configured plane, or none", () => {
  test("with STWIN_SUPABASE_REF set, the default is that project's Supabase plane and never base44", () => {
    const r = inChild({ STWIN_SUPABASE_REF: EXAMPLE_REF }, "return { base: c.DEFAULT_API_BASE, ref: c.SUPABASE_PROJECT_REF };");
    assert.equal(r.base, DEFAULT_API_BASE);
    assert.equal(r.ref, EXAMPLE_REF);
    assert.doesNotMatch(r.base, /base44/i, "the default points at the plane the product left");
    assert.equal(planeOf(r.base), "supabase");
    const m = inChild({ MORNING_SUPABASE_REF: EXAMPLE_REF }, "return { base: c.DEFAULT_API_BASE };");
    assert.equal(m.base, DEFAULT_API_BASE, "morning's env name no longer configures the same plane");
  });

  test("with no project configured there is no default plane — not a built-in one", () => {
    const r = inChild({}, "return { base: c.DEFAULT_API_BASE, ref: c.SUPABASE_PROJECT_REF, auth: c.supabaseAuthConfig() };");
    assert.equal(r.base, "", "config.js defaults to a project nobody configured");
    assert.equal(r.ref, "");
    assert.equal(r.auth.url, "", "the OAuth door defaults to a project nobody configured");
    assert.ok(r.auth.missing.includes("STWIN_SUPABASE_REF"), "the door's missing list does not name the unset project");
  });

  test("a malformed ref is not a plane", () => {
    const r = inChild({ STWIN_SUPABASE_REF: "not a ref" }, "return { base: c.DEFAULT_API_BASE };");
    assert.equal(r.base, "");
  });

  test("with no plane configured a call is refused by name before any request", () => {
    const r = inChild({ STWIN_TOKEN: "stwin_test", STWIN_WORKSPACE_ID: "ws_1" }, `
      const cfg = c.loadConfig({ cloud: null });
      const api = new SessionTwinClient(cfg);
      try { await api.workspace("missions"); return { refused: false, apiBase: cfg.apiBase }; }
      catch (e) { return { refused: true, reason: e.reason, message: e.message, apiBase: cfg.apiBase }; }`);
    assert.equal(r.apiBase, "");
    assert.equal(r.refused, true, "an unconfigured server sent a call somewhere");
    assert.equal(r.reason, "plane_not_configured");
    assert.match(r.message, /No SessionTwin plane is configured/);
    assert.doesNotMatch(r.message, /STWIN_/, "an env name reached the caller");
    assert.equal(r.fetched, 0, "the refusal still sent a request");
  });

  test("the source names no concrete project as a fallback", () => {
    const src = readFileSync(join(SRC, "config.js"), "utf8");
    assert.doesNotMatch(src, /["'`][a-z0-9]{20}["'`]/, "config.js carries a 20-character project ref literal again");
    assert.doesNotMatch(src, /[a-z0-9]{20}\.supabase\.co/, "config.js names a concrete project host");
  });

  test("no source file in this server names the dead base as a default", () => {
    for (const f of ["config.js", "client.js", "tools.js", "resources.js", "server.js"]) {
      const src = readFileSync(join(SRC, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      assert.doesNotMatch(src, /sessiontwin-ai\.base44\.app\/api\/functions/, `${f} still carries the dead base in code`);
    }
  });

  test("loadConfig with only the project configured lands on the Supabase plane", () => {
    const r = inChild({ STWIN_SUPABASE_REF: EXAMPLE_REF }, "const cfg = c.loadConfig({ cloud: null }); return { apiBase: cfg.apiBase, plane: cfg.plane };");
    assert.equal(r.apiBase, DEFAULT_API_BASE);
    assert.equal(r.plane, "supabase");
  });

  test("an operator's explicit base still wins, and is classified honestly", () => {
    withCleanEnv(() => {
      process.env.STWIN_API_BASE = "https://sessiontwin-ai.base44.app/api/functions/";
      assert.equal(loadConfig({ cloud: null }).plane, "base44");
      process.env.STWIN_API_BASE = "http://127.0.0.1:54321/functions/v1";
      assert.equal(loadConfig({ cloud: null }).plane, "unknown");
    });
  });

  test("planeOf classifies by host AND path, never by a word in the URL", () => {
    assert.equal(planeOf("https://abc.supabase.co/functions/v1"), "supabase");
    assert.equal(planeOf("https://abc.supabase.co/functions/v1/"), "supabase");
    assert.equal(planeOf("https://abc.supabase.co/api/functions"), "unknown", "a supabase host with the base44 path shape is not the supabase plane");
    assert.equal(planeOf("https://sessiontwin-ai.base44.app/api/functions"), "base44");
    assert.equal(planeOf("https://evil.example/supabase.co/functions/v1"), "unknown");
    assert.equal(planeOf("not a url"), "unknown");
    assert.equal(planeOf(""), "unknown");
  });
});

/** A fetch that records and answers, so a call's wire shape can be read. */
function recordingFetch(reply = { ok: true }) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => reply };
  };
  return { calls, fetch };
}

describe("2. on the Supabase plane every call is the plain HTTP shape with the CLI token", () => {
  test("a workspace action posts to ${base}/workspace with Bearer CLI token and the action in the body", async () => {
    const { calls, fetch } = recordingFetch({ ok: true, missions: [] });
    const prev = globalThis.fetch;
    globalThis.fetch = fetch;
    try {
      const api = new SessionTwinClient({ cliToken: "stwin_test", workspaceId: "ws_1", apiBase: DEFAULT_API_BASE, accessToken: null });
      const out = await api.workspace("missions", { workspace_id: "ws_1" });
      assert.deepEqual(out, { ok: true, missions: [] });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, `${DEFAULT_API_BASE}/workspace`);
      assert.equal(calls[0].init.method, "POST");
      assert.equal(calls[0].init.headers.Authorization, "Bearer stwin_test");
      assert.equal(calls[0].body.action, "missions");
      assert.equal(calls[0].body.workspace_id, "ws_1");
    } finally {
      globalThis.fetch = prev;
    }
  });

  /* RE-ANCHORED 2026-09-17. This asserted that the CLI token POSTs `/answer`
   * in the plain shape. It did, and the plane now refuses it: an approval is
   * answered by the founder, not by the machine waiting on it (§19), so the
   * handler returns 403 `cli_token_cannot_answer`.
   *
   * There is no "the credential that may answer" on this plane to re-anchor
   * the wire shape onto: `invokeSession` routes every non-base44 base through
   * `invokeCli`, which uses the CLI token and nothing else. So the honest
   * replacement is the refusal, asserted to happen BEFORE the request, plus
   * the control below proving the same client still posts the plain shape for
   * an action it may take. The wire-shape claim is not lost; it moved to a
   * call this credential is actually allowed to make. */
  test("answer is refused before the request, by name — the machine does not answer its own approval", async () => {
    const { calls, fetch } = recordingFetch();
    const prev = globalThis.fetch;
    globalThis.fetch = fetch;
    try {
      const api = new SessionTwinClient({ cliToken: "stwin_test", workspaceId: "ws_1", apiBase: DEFAULT_API_BASE, accessToken: null });
      await assert.rejects(
        () => api.answer({ approval_id: "a1", answer: "deny" }),
        (err) => {
          assert.equal(err.reason, "cli_token_cannot_answer");
          assert.match(err.message, /founder/i);
          return true;
        },
      );
      assert.equal(calls.length, 0, "the refusal was decided by the plane's 403, after the approval left this machine");
    } finally {
      globalThis.fetch = prev;
    }
  });

  test("the two owner-only workspace actions this server used to send are refused before the request", async () => {
    const { calls, fetch } = recordingFetch();
    const prev = globalThis.fetch;
    globalThis.fetch = fetch;
    try {
      const api = new SessionTwinClient({ cliToken: "stwin_test", workspaceId: "ws_1", apiBase: DEFAULT_API_BASE, accessToken: null });
      for (const action of ["founder_instruct", "register_repo"]) {
        await assert.rejects(
          () => api.workspace(action, {}),
          (err) => {
            assert.equal(err.reason, "cli_token_not_owner", action);
            assert.equal(err.action, action);
            assert.match(err.message, /Settings|Employee Chat|service token/i, `${action} refuses without saying how to do it`);
            return true;
          },
        );
      }
      assert.equal(calls.length, 0, "a refused action still reached the network");

      /* CONTROL — an action the CLI token IS granted still goes out, so the
       * refusals above are about the two named actions and not about a client
       * that now refuses everything. */
      await api.workspace("missions", {});
      assert.equal(calls.length, 1);
      assert.equal(calls[0].body.action, "missions");
    } finally {
      globalThis.fetch = prev;
    }
  });

  test("without a CLI token the call refuses by name, and never mentions a Base44 session as the fix", async () => {
    const api = new SessionTwinClient({ cliToken: null, workspaceId: "ws_1", apiBase: DEFAULT_API_BASE, accessToken: "some-base44-token" });
    assert.equal(api.sessionConfigured, false, "a Base44 SDK client must never be built for the Supabase plane");
    assert.equal(api.session(), null);
    await assert.rejects(() => api.workspace("missions"), /CLI token required/);
  });

  test("an explicit base44 base keeps the SDK session path — the legacy plane is not silently rerouted", () => {
    /* `session()` is deliberately NOT called: constructing the Base44 SDK
     * client starts a timer that never lets this process exit (measured; it
     * hung this very suite). The decision is read off the flag the
     * constructor computes without side effects. */
    const api = new SessionTwinClient({ cliToken: null, workspaceId: "ws_1", apiBase: "https://sessiontwin-ai.base44.app/api/functions", accessToken: "tok" });
    assert.equal(api.plane, "base44");
    assert.equal(api.sessionConfigured, true, "the SDK session is the only thing that can talk to base44");
    assert.equal(api._session, null, "and it is not built until used");
  });
});

describe("3. what the Supabase plane does not serve is refused by name, before any request", () => {
  for (const [fn, call] of [["chat", (api) => api.chat({ goal: "x" })], ["audit", (api) => api.audit({ mission_id: "m" })]]) {
    test(`${fn} → function_not_on_plane, zero fetches`, async () => {
      let fetched = 0;
      const prev = globalThis.fetch;
      globalThis.fetch = async () => { fetched++; return { ok: true, status: 200, json: async () => ({}) }; };
      try {
        const api = new SessionTwinClient({ cliToken: "stwin_test", workspaceId: "ws_1", apiBase: DEFAULT_API_BASE, accessToken: null });
        await assert.rejects(call(api), (err) => {
          assert.equal(err.reason, "function_not_on_plane");
          assert.equal(err.function, fn);
          assert.equal(err.plane, "supabase");
          assert.match(err.message, /not (served by|on) the Supabase control plane/);
          return true;
        });
        assert.equal(fetched, 0, "a refusal must not also send the request");
      } finally {
        globalThis.fetch = prev;
      }
    });
  }

  test("the refusal is only for the Supabase plane — an unknown dev base is not second-guessed", async () => {
    const { calls, fetch } = recordingFetch();
    const prev = globalThis.fetch;
    globalThis.fetch = fetch;
    try {
      const api = new SessionTwinClient({ cliToken: "stwin_test", workspaceId: "ws_1", apiBase: "http://127.0.0.1:54321/functions/v1", accessToken: null });
      await api.chat({ goal: "x" });
      assert.equal(calls[0].url, "http://127.0.0.1:54321/functions/v1/chat");
    } finally {
      globalThis.fetch = prev;
    }
  });

  test("the two tools the plane does not serve are gated off it, and no tool still demands a Base44 session", () => {
    const tools = readFileSync(join(SRC, "tools.js"), "utf8");
    assert.doesNotMatch(tools, /requires STWIN_ACCESS_TOKEN/);
    const gated = tools.slice(tools.indexOf("BASE44_SESSION_ONLY_TOOLS = Object.freeze(["));
    assert.match(gated.slice(0, 400), /sessiontwin_audit_ledger/);
    assert.match(gated.slice(0, 400), /sessiontwin_start_cloud_mission/);
  });
});
