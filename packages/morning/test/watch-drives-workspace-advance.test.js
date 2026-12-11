/**
 * Session K — watch/tick POSTs the Session A machine-heartbeat contract.
 *
 * Same door as sessiontwin/scripts/machine-heartbeat.mjs:
 *   POST {api}/workspace
 *   Authorization: Bearer <token>
 *   { action: "advance", workspace_id }   // never mission_id
 *
 * Failures are named (not_linked / refused / failed). Unconfigured is
 * BLOCKED-ON-OPS — never "the company is ticking". Removing the POST turns
 * this suite red.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  driveManagementTick,
  machineAdvanceRequest,
  resolveMachineAdvanceToken,
  companyClockCheck,
  managementTickLine,
  readManagementJournal,
} from "../lib/watch.js";
import { saveCloudConfig } from "../lib/cloud.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const WATCH_SRC = readFileSync(join(HERE, "../lib/watch.js"), "utf8");
const DRIVER = WATCH_SRC.slice(
  WATCH_SRC.indexOf("export async function driveManagementTick"),
  WATCH_SRC.indexOf("export function managementTickLine"),
);

process.env.MORNING_CREDENTIAL_STORE = "file";

const WS = "ws_k_advance";
const CONFIG = {
  workspace_id: WS,
  api_base: "https://cloud.invalid/api/functions",
  token: "stwin_linked_cli",
};

let home;
let prevHome;
const dirs = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "k-advance-home-"));
  dirs.push(home);
  prevHome = process.env.HOME;
  process.env.HOME = home;
  mkdirSync(join(home, ".morning", "locks"), { recursive: true });
});

afterEach(() => {
  process.env.HOME = prevHome;
});

process.on("exit", () => {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

function jsonRes(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `HTTP ${status}`,
    json: async () => payload,
  };
}

function fakeAdvanceCloud({
  advanceStatus = 200,
  advanceError = null,
  stampAfter = "2026-08-12T15:00:00.000Z",
} = {}) {
  const posts = [];
  const management = {
    state: "stale",
    last_tick_at: "2026-08-11T18:04:05.228Z",
    age_ms: 7_148_032,
    stale_after_ms: 1_800_000,
  };
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts?.body || "{}");
    posts.push({
      url: String(url),
      method: opts?.method,
      headers: opts?.headers || {},
      body,
    });
    if (body.action === "os") {
      return jsonRes(200, { management: { ...management } });
    }
    if (body.action === "advance") {
      if (advanceStatus !== 200) {
        return jsonRes(advanceStatus, { error: advanceError || `HTTP ${advanceStatus}` });
      }
      management.last_tick_at = stampAfter;
      management.state = "live";
      return jsonRes(200, { ok: true, heartbeat: true, advanced: [], workspace_id: WS });
    }
    return jsonRes(500, { error: `unexpected ${url}` });
  };
  return { fetchImpl, posts };
}

describe("machineAdvanceRequest is the Session A heartbeat shape", () => {
  it("POST /workspace, action=advance, workspace_id, Bearer, no mission_id", () => {
    const req = machineAdvanceRequest({
      apiBase: "https://sessiontwin-ai.base44.app/api/functions/",
      workspaceId: "ws-prod",
      token: "stsa_deadbeef",
    });
    assert.equal(req.url, "https://sessiontwin-ai.base44.app/api/functions/workspace");
    assert.equal(req.body.action, "advance");
    assert.equal(req.body.workspace_id, "ws-prod");
    assert.equal(Object.hasOwn(req.body, "mission_id"), false);
    assert.equal("mission_id" in req.body, false);
    assert.equal(req.headers.Authorization, "Bearer stsa_deadbeef");
  });

  it("SESSIONTWIN_SERVICE_TOKEN wins over the linked CLI token", () => {
    const r = resolveMachineAdvanceToken(
      { token: "stwin_cli" },
      { SESSIONTWIN_SERVICE_TOKEN: "stsa_machine" },
    );
    assert.deepEqual(r, { token: "stsa_machine", source: "SESSIONTWIN_SERVICE_TOKEN" });
  });
});

describe("watch/tick attempts the documented advance POST (mocked HTTP OK)", () => {
  it("the driver POSTs action=advance with no mission_id and records driven", async () => {
    const cloud = fakeAdvanceCloud();
    const r = await driveManagementTick({
      config: CONFIG,
      env: {},
      fetchImpl: cloud.fetchImpl,
    });
    assert.equal(r.state, "driven");
    const advance = cloud.posts.filter((p) => p.body.action === "advance");
    assert.equal(advance.length, 1, "exactly one workspace advance");
    assert.match(advance[0].url, /\/workspace$/);
    assert.doesNotMatch(advance[0].url, /\/advance$/);
    assert.equal(advance[0].method, "POST");
    assert.equal(advance[0].body.action, "advance");
    assert.equal(advance[0].body.workspace_id, WS);
    assert.equal("mission_id" in advance[0].body, false);
    assert.equal(advance[0].headers.Authorization, "Bearer stwin_linked_cli");
    assert.equal(readManagementJournal(WS).last_driven_at, "2026-08-12T15:00:00.000Z");
  });

  it("prefers SESSIONTWIN_SERVICE_TOKEN (stsa_) on the wire", async () => {
    const cloud = fakeAdvanceCloud();
    await driveManagementTick({
      config: CONFIG,
      env: { SESSIONTWIN_SERVICE_TOKEN: "stsa_from_f0" },
      fetchImpl: cloud.fetchImpl,
    });
    for (const p of cloud.posts) {
      assert.equal(p.headers.Authorization, "Bearer stsa_from_f0");
    }
    const advance = cloud.posts.find((p) => p.body.action === "advance");
    assert.ok(advance);
    assert.equal("mission_id" in advance.body, false);
  });

  it("a 403 is refused, not a silent tick", async () => {
    const cloud = fakeAdvanceCloud({ advanceStatus: 403, advanceError: "forbidden" });
    const r = await driveManagementTick({
      config: CONFIG,
      env: {},
      fetchImpl: cloud.fetchImpl,
    });
    assert.equal(r.state, "refused");
    assert.equal(r.status, 403);
    assert.equal(readManagementJournal(WS).last_driven_at, undefined);
    assert.match(managementTickLine(r), /REFUSED/);
    assert.doesNotMatch(managementTickLine(r), /driven/);
  });

  it("unlinked / no token is BLOCKED-ON-OPS and makes no POST", async () => {
    const cloud = fakeAdvanceCloud();
    const r = await driveManagementTick({
      config: { workspace_id: WS },
      env: {},
      fetchImpl: cloud.fetchImpl,
    });
    assert.equal(r.state, "not_linked");
    assert.match(r.error, /BLOCKED-ON-OPS/);
    assert.doesNotMatch(r.error, /the company is ticking/i);
    assert.deepEqual(cloud.posts, []);
    assert.match(managementTickLine(r), /BLOCKED-ON-OPS/);
  });
});

describe("mutation: remove the POST → red", () => {
  it("driveManagementTick calls machineAdvanceRequest, not ${base}/advance", () => {
    assert.match(DRIVER, /machineAdvanceRequest/);
    assert.match(DRIVER, /advance\.url/);
    assert.match(DRIVER, /advance\.body/);
    assert.doesNotMatch(DRIVER, /\$\{base\}\/advance/);
  });

  it("the helper body is action=advance and has no mission_id field", () => {
    const src = WATCH_SRC.slice(
      WATCH_SRC.indexOf("export function machineAdvanceRequest"),
      WATCH_SRC.indexOf("export function resolveMachineAdvanceToken"),
    );
    assert.match(src, /action:\s*"advance"/);
    assert.match(src, /workspace_id/);
    assert.doesNotMatch(src, /mission_id/);
  });
});

describe("doctor copy: unconfigured is not running, never ticking — in founder words", () => {
  // Re-anchored 2026-09-17: these rows used to be asserted on the company's
  // own bookkeeping word "BLOCKED-ON-OPS". The same truth — the clock is not
  // running here and nothing has been seen to tick — is now asserted in the
  // words the row shows a stranger. The watch-log line (`driveManagementTick`,
  // `managementTickLine`, asserted above) keeps its ops vocabulary.
  it("unlinked machine", () => {
    const c = companyClockCheck({ env: {}, nowMs: Date.now() });
    assert.equal(c.name, "Company clock");
    assert.equal(c.ok, false);
    assert.match(c.detail, /not running on this machine/);
    assert.match(c.detail, /not linked/);
    assert.doesNotMatch(c.detail, /is ticking/);
    assert.doesNotMatch(c.detail, /BLOCKED-ON-OPS|\bF0\b/, "ops vocabulary does not reach the founder");
    assert.doesNotMatch(c.fix, /BLOCKED-ON-OPS|\bF0\b/);
    assert.match(c.fix, /SESSIONTWIN_SERVICE_TOKEN/);
    assert.match(c.fix, /morning link/);
  });

  it("linked but never driven", () => {
    saveCloudConfig({ workspace_id: WS, api_base: CONFIG.api_base, token: CONFIG.token });
    const c = companyClockCheck({ env: {}, nowMs: Date.now() });
    assert.equal(c.ok, false);
    assert.match(c.detail, /has never advanced the company/);
    assert.match(c.detail, new RegExp(`workspace ${WS} is linked`));
    assert.doesNotMatch(c.detail, /is ticking/);
    assert.doesNotMatch(c.detail, /BLOCKED-ON-OPS|\bF0\b/);
    assert.doesNotMatch(c.fix, /BLOCKED-ON-OPS|\bF0\b/);
    assert.match(c.fix, /SESSIONTWIN_SERVICE_TOKEN/);
  });
});
