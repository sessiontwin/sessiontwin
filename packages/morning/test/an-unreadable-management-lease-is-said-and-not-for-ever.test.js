/**
 * AN UNREADABLE MANAGEMENT LEASE IS SAID OUT LOUD, AND IS NOT REFUSED FOR EVER.
 *
 * `acquireManagementLease` (lib/watch.js) refuses a lease file that exists and
 * names no pid — "refused by name", its comment said, with "remove it by hand".
 * Two things were wrong with that, measured at HEAD on 2026-09-24:
 *
 *   NOBODY WAS TOLD THE NAME. `driveManagementTick` folded that refusal into
 *   state "skipped_not_leader" — the same state as a healthy sibling worker
 *   holding the lease — and `managementTickLine` returns null for it, so
 *   nothing reached the watch log. The text went only to the heartbeat's
 *   `management_tick_error`, which nothing in lib/ or bin/ reads. An empty
 *   lease gave `managementTickLine(...) === null`.
 *
 *   IT HAD NO END. `acquireRepoLock` bounds the same refusal by age
 *   (`UNREADABLE_LOCK_STALE_MS`, the 2026-09-24 repo-lock fix): unreadable
 *   bytes unchanged past it are nobody's write in progress. The management
 *   lease returned before ever reaching that bound, so a zero-byte lease left
 *   by the pre-merge truncating refresh stopped every worker in the workspace
 *   from driving the company tick, for good.
 *
 * Both halves are asserted, plus the control that keeps the quiet case quiet:
 * a live sibling holding the lease is still "skipped_not_leader" and says
 * nothing, and a FRESH unreadable lease is still refused and left on disk.
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import {
  driveManagementTick,
  managementLeasePath,
  acquireManagementLease,
  releaseManagementLease,
  managementTickLine,
} from "../lib/watch.js";
import { UNREADABLE_LOCK_STALE_MS } from "../lib/repo-lock.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const WS = "ws_unreadable_lease";
const CONFIG = { workspace_id: WS, api_base: "https://cloud.invalid/api/functions", token: "stwin_faketoken" };

let home;
let prevHome;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mgmt-unreadable-home-"));
  prevHome = process.env.HOME;
  process.env.HOME = home;
  mkdirSync(join(home, ".morning", "locks"), { recursive: true });
});
afterEach(() => {
  process.env.HOME = prevHome;
  rmSync(home, { recursive: true, force: true });
});

/** A cloud that counts calls; a stale company whose stamp an advance moves. */
function fakeCloud() {
  const calls = [];
  let management = { state: "stale", last_tick_at: "2026-08-11T18:04:05.228Z", age_ms: 7148032, stale_after_ms: 1800000 };
  const res = (status, payload) => ({ ok: status < 300, status, statusText: `HTTP ${status}`, json: async () => payload });
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts?.body || "{}");
    const what = String(url).endsWith("/advance") ? "advance" : `workspace:${body.action}`;
    calls.push(what);
    if (what === "workspace:advance") {
      management = { ...management, last_tick_at: "2026-08-11T20:15:00.000Z", state: "live" };
      return res(200, { ok: true, advanced: [] });
    }
    return res(200, { management });
  };
  return { fetchImpl, calls };
}

function plant(p, bytes, mtimeMs) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, bytes);
  const at = new Date(mtimeMs);
  utimesSync(p, at, at);
}

const run = (opts) => driveManagementTick({ config: CONFIG, env: {}, ...opts });

test("a FRESH unreadable lease is refused, left on disk, and its file is named in the watch log line", async () => {
  const p = managementLeasePath(WS);
  plant(p, "", Date.now());
  const cloud = fakeCloud();
  const r = await run({ fetchImpl: cloud.fetchImpl, pid: process.pid });

  assert.deepEqual(cloud.calls, [], "a worker refused the lease must make no call at all");
  assert.notEqual(r.state, "skipped_not_leader",
    "an unreadable lease was reported in the same state as a healthy sibling holding it");
  assert.match(String(r.error), /unreadable \(no pid in it\)/);
  const line = managementTickLine(r);
  assert.ok(line, "the refusal produced no watch log line — the operator is never shown the file");
  assert.ok(line.includes(p), `the line does not name the lease file: ${line}`);
  assert.equal(existsSync(p), true, "a fresh unreadable lease must not be deleted");
  assert.equal(readFileSync(p, "utf8"), "");
});

test("a lease unreadable just inside the window is still refused (the bound did not become 'any age')", () => {
  const p = managementLeasePath(WS);
  plant(p, '{"pid":', Date.now() - UNREADABLE_LOCK_STALE_MS + 30_000);
  const got = acquireManagementLease(WS, { pid: process.pid });
  assert.equal(got.ok, false);
  assert.match(String(got.error), /unreadable \(no pid in it\)/);
  assert.equal(existsSync(p), true);
});

test("an unreadable lease left long ago is cleared and the tick is driven, not stranded for ever", async () => {
  const p = managementLeasePath(WS);
  plant(p, "", 0); // mtime 1970-01-01: nobody's write in progress
  const cloud = fakeCloud();
  const r = await run({ fetchImpl: cloud.fetchImpl, pid: process.pid });
  assert.equal(r.state, "driven", `a stale empty lease stranded the company clock: ${JSON.stringify(r)}`);
  assert.equal(cloud.calls.filter((c) => c === "workspace:advance").length, 1, "one tick, driven");
  assert.equal(existsSync(p), false, "the lease is given back after the tick");
});

test("CONTROL — a live sibling holding the lease is still skipped_not_leader, and still quiet", async () => {
  const p = managementLeasePath(WS);
  writeFileSync(p, `${JSON.stringify({ pid: process.ppid, workspace_id: WS, acquired_at: new Date().toISOString() })}\n`);
  const cloud = fakeCloud();
  const r = await run({ fetchImpl: cloud.fetchImpl, pid: process.pid });
  assert.equal(r.state, "skipped_not_leader");
  assert.equal(r.holder_pid, process.ppid);
  assert.equal(managementTickLine(r), null, "a healthy sibling is not news");
  assert.deepEqual(cloud.calls, []);
  releaseManagementLease(WS, { pid: process.ppid });
});
