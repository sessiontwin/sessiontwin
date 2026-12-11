/**
 * `morning link` DID NOT REACH THIS SERVER — the documented setup never worked.
 *
 * The README tells the operator to authenticate with `morning link --token
 * stwin_… --workspace <id>`. `loadConfig` then looked for the CLI token in two
 * places only: `STWIN_TOKEN`, or a `token` field in ~/.morning/cloud.json. But
 * morning's `saveCloudConfig` (morning/lib/cloud.js) deliberately strips the
 * token out of cloud.json (`writeMeta`) and stores it in the Keychain, or in
 * `~/.morning/cli.token.<workspace_id>` under the file store. So a freshly
 * linked machine had a cloud.json with a workspace and no token, and every
 * tool answered "CLI token required" to an operator who had done exactly what
 * the README said.
 *
 * And a link made AFTER the server started was never seen at all:
 * `registerSessionTwinTools` and `registerSessionTwinResources` called
 * `loadConfig()` once, at registration, and built one client from it for the
 * life of the process.
 *
 * Every row here runs under a temporary HOME with MORNING_CREDENTIAL_STORE=file
 * and MORNING_HOME unset, so neither the operator's ~/.morning nor their login
 * Keychain is read or written (docs/loop/PROMPT.md §3).
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { loadConfig, morningCloudFile } from "../src/config.js";
import { runWithAuth } from "../src/auth-context.js";
import { createSessionTwinMcpServer } from "../src/server.js";
import { packagePath } from "../../bin/packages.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/* morning is a sibling repository in the workspace, not a dependency of this
 * package. Its own writer is used where it is on disk, so these rows measure
 * agreement with the code that really writes the link, not with a copy of it. */
const MORNING_CLOUD = packagePath("morning", "lib", "cloud.js");
const MORNING_PRESENT = existsSync(MORNING_CLOUD);

const TOKEN = "stwin_linked_0123456789abcdef0123456789abcdef";
const ENV_KEYS = [
  "HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "MORNING_TOKEN_TTL_MS",
  "STWIN_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN",
];
let saved;
let home;
const realHome = homedir();

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-morning-link-")));
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  for (const k of ["MORNING_HOME", "MORNING_TOKEN_TTL_MS", "STWIN_TOKEN", "STWIN_WORKSPACE_ID", "STWIN_API_BASE", "STWIN_ACCESS_TOKEN"]) {
    delete process.env[k];
  }
  /* The guard every row stands on: if HOME did not move, stop before
   * anything reads or writes the operator's own ~/.morning. */
  assert.equal(homedir(), home, "HOME did not move — refusing to touch the operator's home");
  assert.notEqual(morningCloudFile(), join(realHome, ".morning", "cloud.json"));
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(home, { recursive: true, force: true });
});

async function morningSave(cfg) {
  const { saveCloudConfig } = await import(pathToFileURL(MORNING_CLOUD).href);
  saveCloudConfig(cfg, process.env);
}

/* The layout morning's file store writes, by hand, for a checkout of this
 * package alone (mcp.yml's CI has no ../morning): cloud.json holds metadata
 * only, and the secret is a 0600 file named for the workspace. */
function handLink({ token, workspace_id, api_base, dir = join(home, ".morning"), extra = {} }) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "cloud.json"), JSON.stringify({
    workspace_id, api_base, credential_store: "file", token_prefix: `${token.slice(0, 12)}…`, ...extra,
  }));
  writeFileSync(join(dir, `cli.token.${workspace_id}`), `${token}\n`, { mode: 0o600 });
}

async function link(cfg) {
  const { dir: _dir, ...linkCfg } = cfg;   // morning finds its own dir (MORNING_HOME, else ~/.morning)
  if (MORNING_PRESENT) await morningSave(linkCfg);
  else handLink(cfg);
}

function startFakePlane() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* recorded as {} */ }
      seen.push({ path: req.url, authorization: req.headers.authorization || null, body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, plan: "free", workspace_id: body.workspace_id ?? null }));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    base: `http://127.0.0.1:${server.address().port}/functions/v1`,
    seen,
    close: () => new Promise((r) => server.close(() => r())),
  })));
}

async function connectedClient() {
  const server = createSessionTwinMcpServer();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "morning-link-test", version: "0.0.0" });
  await client.connect(clientSide);
  return client;
}

describe("(a) the token morning link stores is the token this server sends", () => {
  test("morning's own saveCloudConfig, file store: loadConfig().cliToken is the linked token", async (t) => {
    if (!MORNING_PRESENT) {
      t.skip(`packages/morning is not on disk (${MORNING_CLOUD}) — the hand-written row below measures the same layout`);
      return;
    }
    await morningSave({ token: TOKEN, workspace_id: "ws_linked" });

    /* Precondition, so the row cannot pass through the legacy field: morning
     * really did keep the token out of cloud.json and in its file store. */
    const meta = JSON.parse(readFileSync(join(home, ".morning", "cloud.json"), "utf8"));
    assert.equal(meta.token, undefined, "morning wrote the token into cloud.json — this row would measure the legacy path");
    assert.equal(meta.workspace_id, "ws_linked");
    assert.ok(existsSync(join(home, ".morning", "cli.token.ws_linked")), "morning's file store did not hold the token");

    const cfg = loadConfig();
    assert.equal(cfg.cliToken, TOKEN, "a linked machine resolved no CLI token — every tool says 'CLI token required'");
    assert.equal(cfg.hasCli, true);
    assert.equal(cfg.workspaceId, "ws_linked");
  });

  test("the same layout written by hand (runs without ../morning)", () => {
    handLink({ token: TOKEN, workspace_id: "ws_hand" });
    const cfg = loadConfig();
    assert.equal(cfg.cliToken, TOKEN);
    assert.equal(cfg.workspaceId, "ws_hand");
  });

  test("MORNING_HOME is where morning keeps the link, so it is where this server reads it", async () => {
    const stateDir = join(home, "worker-state");
    process.env.MORNING_HOME = stateDir;
    await link({ token: TOKEN, workspace_id: "ws_morning_home", dir: stateDir });
    assert.equal(existsSync(join(home, ".morning", "cloud.json")), false, "the link landed in ~/.morning, not MORNING_HOME");
    assert.equal(morningCloudFile(), join(stateDir, "cloud.json"));
    assert.equal(loadConfig().cliToken, TOKEN);
  });

  test("a legacy cloud.json that still carries `token` keeps working", () => {
    mkdirSync(join(home, ".morning"), { recursive: true });
    writeFileSync(join(home, ".morning", "cloud.json"), JSON.stringify({ workspace_id: "ws_legacy", token: "stwin_legacy_plaintext" }));
    assert.equal(loadConfig().cliToken, "stwin_legacy_plaintext");
  });

  test("STWIN_TOKEN still wins over the linked token", () => {
    handLink({ token: TOKEN, workspace_id: "ws_hand" });
    process.env.STWIN_TOKEN = "stwin_from_env";
    assert.equal(loadConfig().cliToken, "stwin_from_env");
  });

  test("a revoked link is not a link, as morning reads it", () => {
    handLink({ token: TOKEN, workspace_id: "ws_revoked", extra: { revoked_at: "2026-10-01T00:00:00.000Z" } });
    assert.equal(loadConfig().cliToken, null);
  });

  test("a locally expired credential is not sent, unless MORNING_TOKEN_TTL_MS disables expiry", () => {
    handLink({ token: TOKEN, workspace_id: "ws_expired", extra: { token_expires_at: "2020-01-01T00:00:00.000Z" } });
    assert.equal(loadConfig().cliToken, null);
    process.env.MORNING_TOKEN_TTL_MS = "0";
    assert.equal(loadConfig().cliToken, TOKEN);
  });

  test("an OAuth tenant still gets nothing from the operator's linked token", () => {
    handLink({ token: TOKEN, workspace_id: "ws_operator" });
    const cfg = runWithAuth(
      { accessToken: "victim-sb", workspaceId: "ws_victim", cliToken: null, sub: "victim@example.com", principal: "oauth" },
      () => loadConfig(),
    );
    assert.equal(cfg.cliToken, null, "the confused deputy is back: a tenant resolved the operator's linked token");
    assert.equal(cfg.workspaceId, "ws_victim");
  });

  test("loadConfig({ cloud: null }) still reads no link at all", () => {
    handLink({ token: TOKEN, workspace_id: "ws_hand" });
    assert.equal(loadConfig({ cloud: null }).cliToken, null);
  });
});

describe("(b) a link made after the server started is seen by the next call", () => {
  test("register with no link, then morning link, then link_status sends the linked bearer", async (t) => {
    t.diagnostic(MORNING_PRESENT ? "linked with morning's saveCloudConfig" : "linked with the hand-written layout (no ../morning)");
    const plane = await startFakePlane();
    const client = await connectedClient();
    try {
      const before = await client.readResource({ uri: "sessiontwin://auth/status" });
      assert.equal(JSON.parse(before.contents[0].text).cli, false, "precondition: nothing is linked yet");

      await link({ token: TOKEN, workspace_id: "ws_after_start", api_base: plane.base });

      const res = await client.callTool({ name: "sessiontwin_link_status", arguments: {} });
      assert.ok(!res.isError, `link_status failed after morning link: ${res.content?.[0]?.text}`);
      assert.equal(plane.seen.length, 1, "no request reached the plane the link names");
      assert.equal(plane.seen[0].path, "/functions/v1/report");
      assert.equal(plane.seen[0].authorization, `Bearer ${TOKEN}`);
      assert.equal(plane.seen[0].body.action, "status");
      /* No assertion on body.workspace_id: report resolves the workspace from
       * the bearer (supabase/functions/report/index.ts), not from the body. */

      const after = await client.readResource({ uri: "sessiontwin://auth/status" });
      const status = JSON.parse(after.contents[0].text);
      assert.equal(status.cli, true, "the auth-status resource still reports the startup state");
      assert.equal(status.workspace_id, "ws_after_start");
    } finally {
      await client.close().catch(() => {});
      await plane.close();
    }
  });

  test("the per-call read alone: a legacy cloud.json token written after startup is sent", async () => {
    /* Isolates defect (2) from defect (1): this layout was readable before the
     * fix, so only the once-at-registration read can make this row fail. */
    const plane = await startFakePlane();
    const client = await connectedClient();
    try {
      mkdirSync(join(home, ".morning"), { recursive: true });
      writeFileSync(join(home, ".morning", "cloud.json"), JSON.stringify({
        workspace_id: "ws_legacy_late", token: "stwin_legacy_late", api_base: plane.base,
      }));
      const res = await client.callTool({ name: "sessiontwin_link_status", arguments: {} });
      assert.ok(!res.isError, `link_status failed: ${res.content?.[0]?.text}`);
      assert.equal(plane.seen[0]?.authorization, "Bearer stwin_legacy_late");
    } finally {
      await client.close().catch(() => {});
      await plane.close();
    }
  });

  test("an unlink after startup is seen too: the next call refuses instead of using the old token", async () => {
    /* The legacy field, because it was readable before the fix too: a server
     * that captured it at registration keeps sending it after the unlink. */
    const plane = await startFakePlane();
    mkdirSync(join(home, ".morning"), { recursive: true });
    writeFileSync(join(home, ".morning", "cloud.json"), JSON.stringify({
      workspace_id: "ws_unlinked", token: "stwin_unlinked", api_base: plane.base,
    }));
    const client = await connectedClient();
    try {
      rmSync(join(home, ".morning"), { recursive: true, force: true });
      const res = await client.callTool({ name: "sessiontwin_link_status", arguments: {} });
      assert.equal(res.isError, true);
      assert.match(res.content[0].text, /CLI token required/);
      assert.equal(plane.seen.length, 0, "a request left with a credential that was unlinked");
    } finally {
      await client.close().catch(() => {});
      await plane.close();
    }
  });
});
