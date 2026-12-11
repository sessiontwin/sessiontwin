// A bookkeeping write must not undo a new link.
//
// `noteCloudSuccess` runs after every successful cloud call in `morning watch`
// and goes through `patchMeta`: read cloud.json, merge one timestamp, write it
// back with a temp file and an atomic rename. The rename makes each write
// whole; it does not make read-modify-write one step. A `morning link` /
// `morning connect` that landed between the patch's read and its rename was
// overwritten with the OLD link's metadata — after `saveCloudConfig` had
// already deleted the old workspace's token (audit F222) — so the machine was
// left naming a credential that no longer exists: linkStatus
// `missing_credential`, unlinked by a diagnostic. The same window let a
// bookkeeping write undo `revokeLocalCredential`'s `revoked_at`.
//
// Measured with two processes (one looping noteCloudSuccess, one re-linking):
// 13 of 20 re-links lost. Here the interleaving is made exact instead of
// probable: node:fs's `fsyncSync` is wrapped (module.syncBuiltinESMExports, so
// cloud.js's named import sees it) and the competing write happens at the
// patch's fsync — after its read, before its rename, which is where the other
// process's write lands in the real race.
//
// Hand-port of morning afb5a0f (2026-11-20). The monorepo has a second
// read-modify-write of cloud.json beside patchMeta — K3's `recordLinkOffice`,
// which records an office on the link that is here — so it gets the same arm.
//
// HOME and MORNING_HOME are temp directories and MORNING_CREDENTIAL_STORE=file,
// so no Keychain is touched.

import { it, before, after, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import fs, { mkdtempSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OLD = "stwin_OLDTOKEN0123456789abcdef";
const NEW = "stwin_NEWTOKEN0123456789abcdef";
const API = "https://example.invalid/functions/v1";

let root;
let cloud;
const saved = {};
const origFsync = fs.fsyncSync;

/** Run `competitor` once, at the next fsync, inside whatever write is in flight. */
function atNextFsync(competitor) {
  let fired = false;
  fs.fsyncSync = function (...args) {
    const r = origFsync.apply(this, args);
    if (!fired) {
      fired = true;
      fs.fsyncSync = origFsync;
      syncBuiltinESMExports();
      competitor();
    }
    return r;
  };
  syncBuiltinESMExports();
  return () => fired;
}

before(async () => {
  for (const k of ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "MORNING_TOKEN_TTL_MS"]) saved[k] = process.env[k];
  cloud = await import(`../lib/cloud.js?bookkeeping-relink-${Date.now()}`);
});

after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "morning-bookkeeping-relink-"));
  mkdirSync(join(root, "home"), { recursive: true });
  mkdirSync(join(root, "mh"), { recursive: true });
  process.env.HOME = join(root, "home");
  process.env.MORNING_HOME = join(root, "mh");
  process.env.MORNING_CREDENTIAL_STORE = "file";
  process.env.MORNING_TOKEN_TTL_MS = "0";
  cloud.saveCloudConfig({ workspace_id: "ws-old", token: OLD, api_base: API });
});

afterEach(() => {
  fs.fsyncSync = origFsync;
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
});

const onDisk = () => JSON.parse(readFileSync(join(root, "mh", "cloud.json"), "utf8"));

describe("a bookkeeping write does not undo a new link", () => {
  it("a re-link that lands inside noteCloudSuccess's write survives it", () => {
    const fired = atNextFsync(() => cloud.saveCloudConfig({ workspace_id: "ws-new", token: NEW, api_base: API }));
    cloud.noteCloudSuccess();
    assert.equal(fired(), true, "harness — the re-link never ran inside the patch");

    const meta = onDisk();
    assert.equal(meta.workspace_id, "ws-new",
      `the re-link was overwritten by a timestamp: cloud.json names ${meta.workspace_id} (${meta.token_prefix})`);
    assert.match(String(meta.token_prefix), /^stwin_NEWTOK/);
    const status = cloud.linkStatus();
    assert.equal(status.ok, true, `the machine was left unlinked: ${JSON.stringify(status)}`);
    assert.equal(status.workspace_id, "ws-new");
  });

  it("a revocation that lands inside noteCloudSuccess's write is not undone", () => {
    const fired = atNextFsync(() => cloud.revokeLocalCredential("Unauthorized — test"));
    cloud.noteCloudSuccess();
    assert.equal(fired(), true, "harness — the revocation never ran inside the patch");

    const meta = onDisk();
    assert.ok(meta.revoked_at, "a bookkeeping write erased revoked_at");
    assert.ok(meta.revoked_token_account, "a bookkeeping write orphaned the quarantine slot");
    assert.equal(cloud.isLinked(), false);
  });

  it("the patch that stood down says so — it is not reported as written", () => {
    atNextFsync(() => cloud.saveCloudConfig({ workspace_id: "ws-new", token: NEW, api_base: API }));
    const r = cloud.noteCloudSuccess();
    assert.equal(r.ok, false);
    assert.equal(r.reason, "relinked");
  });

  it("a re-link that lands inside recordLinkOffice's write survives it (K3)", () => {
    const fired = atNextFsync(() => cloud.saveCloudConfig({ workspace_id: "ws-new", token: NEW, api_base: API }));
    const r = cloud.recordLinkOffice(() => "https://office.example.invalid");
    assert.equal(fired(), true, "harness — the re-link never ran inside the office write");
    const meta = onDisk();
    assert.equal(meta.workspace_id, "ws-new",
      `the re-link was overwritten by an office record: cloud.json names ${meta.workspace_id} (${meta.token_prefix})`);
    assert.equal(cloud.linkStatus().ok, true, `the machine was left unlinked: ${JSON.stringify(cloud.linkStatus())}`);
    assert.equal(r.ok, false, `the dropped office write was reported as recorded: ${JSON.stringify(r)}`);
    assert.equal(r.reason, "relinked");
  });

  it("control: with nothing in between, the office is recorded", () => {
    const r = cloud.recordLinkOffice(() => "https://office.example.invalid");
    assert.equal(r.ok, true, JSON.stringify(r));
    const meta = onDisk();
    assert.equal(meta.office_url, "https://office.example.invalid");
    assert.equal(meta.workspace_id, "ws-old");
  });

  it("control: with nothing in between, the bookkeeping is written", () => {
    const r = cloud.noteCloudSuccess(Date.parse("2026-11-13T00:00:00Z"));
    assert.equal(r.ok, true);
    const meta = onDisk();
    assert.equal(meta.last_success_at, "2026-11-13T00:00:00.000Z");
    assert.equal(meta.workspace_id, "ws-old");
    assert.equal(cloud.linkStatus().ok, true);
  });
});
