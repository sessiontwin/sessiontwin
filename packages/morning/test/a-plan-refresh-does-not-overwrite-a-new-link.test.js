// A plan refresh must not write back the link it read before its network call.
//
// `refreshCloudPlan` reads the link (`loadCloudConfig`, token included), POSTs
// `status`, waits a whole HTTP round trip, then used to call
// `saveCloudConfig({ ...latest.meta, token: cfg.token, plan, plan_checked_at })`
// — the full link author, with the token it loaded BEFORE the call. If the
// machine was re-linked in that window (`morning link` in another terminal, the
// companion pairing a new workspace), the refresh wrote the OLD workspace's
// token into the NEW workspace's slot, because `latest.meta` named the new
// workspace and `cfg.token` was the old one. The new link then presents a token
// the plane does not know for it, collects two credential-shaped refusals and
// revokes itself: a worker that destroys its own credential by asking which plan
// it is on.
//
// The rule: a plan refresh records `plan` and `plan_checked_at` and nothing else
// (through `patchMeta`, which never introduces a token), and records nothing at
// all when the link it read is not the link on disk any more — the answer it got
// is about the old link.
//
// The re-link happens inside a real loopback server's `status` handler, on
// 127.0.0.1 with an ephemeral port (never 19234), so the race is the real one: the
// request is in flight when the config changes. HOME and MORNING_HOME are temp
// directories and MORNING_CREDENTIAL_STORE=file, so no Keychain is touched.

import { test, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OLD_A = "stwin_OLD_A";
const NEW_B = "stwin_NEW_B";

let root;
let server;
let base;
let cloud;
let store;
let onStatus = null;
const seen = [];
const saved = {};

before(async () => {
  for (const k of ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "MORNING_TOKEN_TTL_MS"]) saved[k] = process.env[k];
  root = mkdtempSync(join(tmpdir(), "morning-plan-relink-"));
  const home = join(root, "home");
  const mh = join(root, "morning-home");
  mkdirSync(home, { recursive: true });
  mkdirSync(mh, { recursive: true });
  process.env.HOME = home;
  process.env.MORNING_HOME = mh;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  process.env.MORNING_TOKEN_TTL_MS = "0";

  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      if (body.action === "status" && onStatus) onStatus();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ plan: "pro" }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  assert.notEqual(port, 19234, "never the founder's companion port");
  base = `http://127.0.0.1:${port}/functions/v1`;

  cloud = await import(`../lib/cloud.js?plan-relink-${Date.now()}`);
  store = await import("../lib/credential-store.js");
});

after(async () => {
  await new Promise((r) => server.close(r));
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

function meta() {
  return JSON.parse(readFileSync(cloud.cloudConfigPath(), "utf8"));
}

describe("a plan refresh does not overwrite a new link", () => {
  test("probe: a re-link during the status request keeps the new workspace's token", async () => {
    cloud.clearCloudConfig();
    cloud.saveCloudConfig({ workspace_id: "ws-A", token: OLD_A, api_base: base });
    onStatus = () => {
      cloud.saveCloudConfig({ workspace_id: "ws-B", token: NEW_B, api_base: base });
    };
    let res;
    try {
      res = await cloud.refreshCloudPlan();
    } finally {
      onStatus = null;
    }
    const last = seen.at(-1);
    assert.equal(last.body.action, "status", "setup: the refresh must have reached the server");
    assert.equal(last.auth, `Bearer ${OLD_A}`, "setup: the refresh must have been sent with the old link");

    const env = { ...process.env, MORNING_CREDENTIAL_STORE: "file" };
    assert.equal(store.loadCliToken("ws-B", env), NEW_B, "the plan refresh wrote the old link's token into the new workspace's slot");
    const m = meta();
    assert.equal(m.workspace_id, "ws-B");
    assert.equal(m.token_prefix, `${NEW_B.slice(0, 12)}…`);
    assert.equal(m.token, undefined, "a plan refresh put a token into cloud.json");
    assert.equal(m.plan, undefined, "the old link's plan was recorded on the new link");
    assert.equal(cloud.loadCloudConfig()?.token, NEW_B);
    assert.equal(res.ok, false, "a refresh whose link changed under it must not report its plan as recorded");
  });

  test("control: with no re-link, only plan and plan_checked_at change", async () => {
    cloud.clearCloudConfig();
    cloud.saveCloudConfig({ workspace_id: "ws-A", token: OLD_A, api_base: base });
    const before_ = meta();
    const res = await cloud.refreshCloudPlan();
    assert.equal(res.ok, true);
    assert.equal(res.plan, "pro");
    const after_ = meta();
    assert.equal(after_.plan, "pro");
    assert.ok(Date.parse(after_.plan_checked_at), "plan_checked_at was not recorded");
    const { plan: _p, plan_checked_at: _c, last_success_at: _l, ...rest } = after_;
    const { plan: _p0, plan_checked_at: _c0, last_success_at: _l0, ...rest0 } = before_;
    assert.deepEqual(rest, rest0, "a plan refresh changed link fields it has no business writing");
    assert.equal(store.loadCliToken("ws-A", { ...process.env, MORNING_CREDENTIAL_STORE: "file" }), OLD_A);
  });
});
