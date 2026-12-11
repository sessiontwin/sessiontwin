/**
 * THE COMPANY'S THINKING, DRIVEN FROM A MACHINE — AND THE THREE WAYS THAT LIES.
 *
 * `functions/advance` is the only thing that moves `last_tick_at`, and
 * `management.state` is derived from that stamp and nothing else. Production,
 * 2026-08-11 ~20:03Z: `state: "stale"`, `age_ms: 7148032` against a
 * `stale_after_ms` of 1800000 — 119 minutes of silence from a scheduler nobody
 * in this repository controls, while two authenticated workers sat on the same
 * machine polling the same backend every 15 seconds.
 *
 * Letting a worker drive it introduces exactly three new ways to be wrong, and
 * this suite is those three:
 *
 *   TWO WORKERS, ONE TICK. There are two `morning watch` processes on this
 *   machine right now, and a sibling lane is repairing a credential file they
 *   corrupted by racing on it. The repo lock cannot help — it is keyed by
 *   repository, and two workers on two repositories would both drive one
 *   company. So the lease is keyed by workspace, and a worker that does not
 *   hold it must make NO network call at all: not a cheap one, not a read.
 *
 *   A TICK THAT DID NOT HAPPEN, READING AS ONE THAT DID. A refusal, a 5xx, a
 *   timeout — and the subtle one: `advance` answering 200 while the company's
 *   stamp does not move. Every one of those must be its own state, and none of
 *   them may write `last_driven_at`.
 *
 *   A CADENCE INVENTED OUT OF THE POLL INTERVAL. 15 seconds is how fast a
 *   founder wants a mission picked up. It has nothing to say about how often a
 *   company needs to think — that number is `stale_after_ms`, which the server
 *   reports about itself, and when the server does not report it the honest
 *   answer is UNKNOWN and no tick at all (§38).
 *
 * The cloud is faked at `fetchImpl`, deliberately: a suite that drove a real
 * `advance` would be spending the founder's model budget to prove a lock works.
 * The fake COUNTS its calls, so every "it did not call" assertion here is
 * accompanied by a case that proves the harness can see a call when there is
 * one (rule 5 — a negative control that cannot fail is not a control).
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  driveManagementTick,
  managementCadenceMs,
  managementLeasePath,
  managementJournalPath,
  readManagementJournal,
  acquireManagementLease,
  releaseManagementLease,
  managementTickLine,
  MANAGEMENT_ATTEMPTS_PER_WINDOW,
  MANAGEMENT_REFUSALS_BEFORE_CONFIRMED,
} from "../lib/watch.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

/** A pid that cannot be alive — the sentinel watch-claim.test.js already uses. */
const DEAD_PID = 2147483646;

const WS = "ws_test_0001";
const CONFIG = {
  workspace_id: WS,
  api_base: "https://cloud.invalid/api/functions",
  token: "stwin_faketoken",
};

/** The poll interval of `morning watch`, here only so a test can prove the
 *  cadence is NOT it. */
const POLL_INTERVAL_MS = 15_000;

let home;
let prevHome;
const dirs = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mgmt-tick-home-"));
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

/**
 * A cloud that answers in the shapes the real one answers in, and remembers
 * every call it was asked to make.
 *
 * `management` is a live object: an `advance` that is scripted to succeed
 * moves `last_tick_at` on it, exactly as the real backend does, so the
 * verification step in the driver is exercised against a stamp that really did
 * or really did not move.
 */
function fakeCloud({
  management = { state: "stale", last_tick_at: "2026-08-11T18:04:05.228Z", age_ms: 7148032, stale_after_ms: 1800000 },
  osStatus = 200,
  osError = null,
  advanceStatus = 200,
  advanceError = null,
  advanceMovesStamp = null,
  onCall = null,
} = {}) {
  const calls = [];
  const state = { management: management ? { ...management } : null };
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts?.body || "{}");
    const what = String(url).replace(/\/$/, "").endsWith("/advance")
      ? "advance"
      : `workspace:${body.action}`;
    calls.push(what);
    if (typeof onCall === "function") await onCall(what, calls.length);
    if (what === "workspace:advance") {
      if (advanceStatus !== 200) {
        return jsonRes(advanceStatus, { error: advanceError || `HTTP ${advanceStatus}` });
      }
      if (advanceMovesStamp) state.management = { ...state.management, last_tick_at: advanceMovesStamp, state: "live" };
      return jsonRes(200, { ok: true, advanced: [] });
    }
    if (osStatus !== 200) return jsonRes(osStatus, { error: osError || `HTTP ${osStatus}` });
    return jsonRes(200, { management: state.management });
  };
  return { fetchImpl, calls, state };
}

function jsonRes(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `HTTP ${status}`,
    json: async () => payload,
  };
}

const run = (opts = {}) => driveManagementTick({ config: CONFIG, env: {}, ...opts });

describe("two workers do not double-tick", () => {
  it("M1 a worker that does not hold the workspace lease makes NO call at all", async () => {
    // A live foreign holder: this test's own parent process, which the kernel
    // agrees exists. Never a fabricated pid — `pidAlive` is not faked here.
    writeFileSync(
      managementLeasePath(WS),
      `${JSON.stringify({ pid: process.ppid, workspace_id: WS, acquired_at: new Date().toISOString() })}\n`,
    );
    const cloud = fakeCloud();
    const r = await run({ fetchImpl: cloud.fetchImpl, pid: process.pid });
    assert.equal(r.state, "skipped_not_leader");
    assert.equal(r.holder_pid, process.ppid);
    assert.deepEqual(cloud.calls, [], "a worker without the lease must not even read");
    assert.equal(existsSync(managementJournalPath(WS)), false, "and must not write the journal");
  });

  it("M2 CONTROL — the same fake cloud does see calls when the lease is free", async () => {
    const cloud = fakeCloud({ advanceMovesStamp: "2026-08-11T20:15:00.000Z" });
    const r = await run({ fetchImpl: cloud.fetchImpl });
    assert.equal(r.state, "driven");
    assert.deepEqual(cloud.calls, ["workspace:os", "workspace:advance", "workspace:os"]);
  });

  it("M3 two drivers overlapping in time produce exactly ONE advance", async () => {
    let releaseSecond;
    const secondStarted = new Promise((res) => { releaseSecond = res; });
    let secondDone;
    const cloud = fakeCloud({
      advanceMovesStamp: "2026-08-11T20:15:00.000Z",
      // The first driver is held inside its first call until the second has
      // been all the way through — so the two genuinely overlap rather than
      // running one after the other and proving nothing.
      onCall: async (what) => {
        if (what === "workspace:os" && !secondDone) {
          secondDone = run({ fetchImpl: cloud.fetchImpl, pid: process.ppid });
          releaseSecond();
          await secondDone;
        }
      },
    });
    const first = await run({ fetchImpl: cloud.fetchImpl, pid: process.pid });
    await secondStarted;
    const second = await secondDone;
    assert.equal(first.state, "driven");
    assert.equal(second.state, "skipped_not_leader");
    assert.equal(cloud.calls.filter((c) => c === "workspace:advance").length, 1, "one company, one tick");
  });

  it("M4 a dead holder is not a holder — the lease is reclaimable after a crash", async () => {
    writeFileSync(
      managementLeasePath(WS),
      `${JSON.stringify({ pid: DEAD_PID, workspace_id: WS, acquired_at: new Date().toISOString() })}\n`,
    );
    const got = acquireManagementLease(WS, { pid: process.pid });
    assert.equal(got.ok, true, "a SIGKILLed worker must not strand the company forever");
    releaseManagementLease(WS, { pid: process.pid });
    assert.equal(existsSync(managementLeasePath(WS)), false);
  });

  it("M5 releasing never removes another process's lease", () => {
    writeFileSync(
      managementLeasePath(WS),
      `${JSON.stringify({ pid: process.ppid, workspace_id: WS, acquired_at: new Date().toISOString() })}\n`,
    );
    const r = releaseManagementLease(WS, { pid: process.pid });
    assert.equal(r.ok, false);
    assert.equal(existsSync(managementLeasePath(WS)), true);
  });

  it("M6 the lease is keyed by WORKSPACE, not by repository", () => {
    // The bug this forecloses: two workers on two repos each hold their own
    // repo lock and both drive one company's management layer.
    const a = managementLeasePath("ws_a");
    const b = managementLeasePath("ws_b");
    assert.notEqual(a, b);
    assert.match(a, /locks[/\\]management-ws_a\.lock$/);
  });
});

describe("a tick that did not happen never reads as one that did", () => {
  it("M7 a refusal is `refused`, and writes nothing that looks like a tick", async () => {
    const cloud = fakeCloud({ advanceStatus: 403, advanceError: "forbidden" });
    const r = await run({ fetchImpl: cloud.fetchImpl });
    assert.equal(r.state, "refused");
    assert.equal(r.status, 403);
    assert.equal(r.error, "forbidden");
    assert.equal(r.confirmed, false, "one refusal is noted, never confirmed");
    const j = readManagementJournal(WS);
    assert.equal(j.last_driven_at, undefined, "a refusal must not stamp a tick");
    assert.match(managementTickLine(r), /REFUSED/);
    assert.doesNotMatch(managementTickLine(r), /driven/);
  });

  it("M8 the second refusal INSIDE the window confirms it, and the third makes no call at all", async () => {
    const t0 = Date.parse("2026-08-11T20:00:00.000Z");
    const cloud = fakeCloud({ advanceStatus: 403, advanceError: "forbidden" });
    await run({ fetchImpl: cloud.fetchImpl, nowMs: t0 });
    // One cadence later (600_000), which is well inside one staleness budget.
    const second = await run({ fetchImpl: cloud.fetchImpl, nowMs: t0 + 600_001 });
    assert.equal(second.state, "refused");
    assert.equal(second.confirmed, true);
    assert.equal(MANAGEMENT_REFUSALS_BEFORE_CONFIRMED, 2);

    const before = cloud.calls.length;
    const third = await run({ fetchImpl: cloud.fetchImpl, nowMs: t0 + 1_200_002 });
    assert.equal(third.state, "skipped_refusal_confirmed");
    assert.equal(third.status, 403);
    assert.equal(cloud.calls.length, before, "a confirmed refusal is not re-litigated every cycle");
    assert.equal(readManagementJournal(WS).last_driven_at, undefined);
  });

  it("M8b two refusals FAR APART never confirm — measured: a 401 that named the credential and healed in 78s", async () => {
    /* 2026-08-11 20:24:00Z, production, service-account read:
     *   HTTP 401 {"error":"Unauthorized — service-account token rejected",
     *             "reason":"unknown_token"}
     * — `unknown_token` is what a REVOKED credential gets, because revoke drops
     * the stored hash. 20:25:18Z, same token, same endpoint: HTTP 200. A
     * counter with no window would have retired this machine's driver forever
     * on two such minutes a month apart. */
    const t0 = Date.parse("2026-08-11T20:00:00.000Z");
    const cloud = fakeCloud({ advanceStatus: 401, advanceError: "Unauthorized — token rejected" });
    const first = await run({ fetchImpl: cloud.fetchImpl, nowMs: t0 });
    assert.equal(first.confirmed, false);
    // One staleness budget (1_800_000) plus a second: the first refusal has
    // aged out, so this is refusal number one again, not number two.
    const later = await run({ fetchImpl: cloud.fetchImpl, nowMs: t0 + 1_800_001 });
    assert.equal(later.state, "refused");
    assert.equal(later.confirmed, false, "two lies a budget apart are not a verdict");
    assert.equal(readManagementJournal(WS).advance_refusals, 1, "the count restarted");
    assert.equal(readManagementJournal(WS).refusal_confirmed_at, undefined);
  });

  it("M8c a blind machine's refusals are counted and NEVER confirmed — no budget, no window", async () => {
    const cloud = fakeCloud({ osStatus: 403, osError: "forbidden" });
    const a = await run({ fetchImpl: cloud.fetchImpl, pid: 5150 });
    const b = await run({ fetchImpl: cloud.fetchImpl, pid: 5151 });
    assert.equal(a.refusals, 1);
    assert.equal(b.refusals, 2);
    assert.equal(b.state, "blind");
    const j = readManagementJournal(WS);
    assert.equal(j.refusal_confirmed_at, undefined, "an unbounded window confirms nothing");
    assert.ok(j.first_read_refusal_at, "but the first one is still written down");
  });

  it("M9 a 5xx is NOT a refusal — it never confirms, because it is not an answer about authority", async () => {
    const cloud = fakeCloud({ advanceStatus: 500, advanceError: "Rate limit exceeded" });
    const a = await run({ fetchImpl: cloud.fetchImpl });
    const b = await run({ fetchImpl: cloud.fetchImpl, nowMs: Date.now() + 3_600_000 });
    assert.equal(a.state, "failed");
    assert.equal(b.state, "failed");
    const j = readManagementJournal(WS);
    assert.equal(j.refusal_confirmed_at, undefined, "this platform sends rate limits as 500 — do not read one as a verdict");
    assert.equal(j.advance_refusals, undefined);
    assert.equal(j.last_driven_at, undefined);
  });

  it("M10 THE HEADLINE — `advance` answers 200 and the stamp does not move: `unverified`, not `driven`", async () => {
    const cloud = fakeCloud({ advanceMovesStamp: null });
    const r = await run({ fetchImpl: cloud.fetchImpl });
    assert.equal(r.state, "unverified");
    assert.equal(r.last_tick_at_before, "2026-08-11T18:04:05.228Z");
    assert.equal(r.last_tick_at_after, "2026-08-11T18:04:05.228Z");
    assert.equal(readManagementJournal(WS).last_driven_at, undefined);
    assert.doesNotMatch(managementTickLine(r), /driven/);
  });

  it("M11 a confirming read that fails is also `unverified` — an unread stamp is not a moved stamp", async () => {
    let n = 0;
    const cloud = fakeCloud({ advanceMovesStamp: "2026-08-11T20:15:00.000Z" });
    const wrapped = async (url, opts) => {
      const body = JSON.parse(opts?.body || "{}");
      const what = body.action === "advance" ? "advance" : "os";
      if (what === "os" && ++n === 2) return jsonRes(500, { error: "gateway is unwell" });
      return cloud.fetchImpl(url, opts);
    };
    const r = await run({ fetchImpl: wrapped });
    assert.equal(r.state, "unverified");
    assert.match(r.error, /confirming read failed/);
    assert.equal(readManagementJournal(WS).last_driven_at, undefined);
  });

  it("M12 a real tick stamps the COMPANY'S time, not this machine's clock", async () => {
    const serverStamp = "2026-08-11T20:15:00.000Z";
    const cloud = fakeCloud({ advanceMovesStamp: serverStamp });
    const localClock = Date.parse("2030-01-01T00:00:00.000Z");
    const r = await run({ fetchImpl: cloud.fetchImpl, nowMs: localClock });
    assert.equal(r.state, "driven");
    assert.equal(r.last_tick_at_after, serverStamp);
    const j = readManagementJournal(WS);
    assert.equal(j.last_driven_at, serverStamp, "the witness is the company's stamp, never ours");
    assert.notEqual(j.last_driven_at, new Date(localClock).toISOString());
  });

  it("M13 a machine that cannot READ the management layer is `blind`, and does not tick anyway", async () => {
    // Measured against production: the worker's own `stwin_` credential gets
    // HTTP 500 "Authentication required to view users" from `workspace`.
    const cloud = fakeCloud({ osStatus: 500, osError: "Authentication required to view users" });
    const r = await run({ fetchImpl: cloud.fetchImpl });
    assert.equal(r.state, "blind");
    assert.equal(r.status, 500);
    assert.deepEqual(cloud.calls, ["workspace:os"], "you cannot verify a tick you cannot see — so do not attempt one");
    assert.equal(readManagementJournal(WS).last_driven_at, undefined);
  });

  it("M14 a blind machine asks once per PROCESS, not once per 15-second cycle", async () => {
    const cloud = fakeCloud({ osStatus: 500, osError: "Authentication required to view users" });
    await run({ fetchImpl: cloud.fetchImpl, pid: 4242 });
    const again = await run({ fetchImpl: cloud.fetchImpl, pid: 4242 });
    assert.equal(again.state, "skipped_blind");
    assert.equal(cloud.calls.length, 1, "no measured budget is no licence to poll");
    // A new process may ask again — a 500 can heal, and this one is not a verdict.
    const fresh = await run({ fetchImpl: cloud.fetchImpl, pid: 4243 });
    assert.equal(fresh.state, "blind");
    assert.equal(cloud.calls.length, 2);
  });

  it("M15 not linked is its own answer, and costs nothing", async () => {
    const cloud = fakeCloud();
    const r = await driveManagementTick({ config: { workspace_id: WS }, env: {}, fetchImpl: cloud.fetchImpl });
    assert.equal(r.state, "not_linked");
    assert.deepEqual(cloud.calls, []);
  });
});

describe("the cadence comes from the budget, not from the loop", () => {
  it("M16 derived from the server's own stale_after_ms", () => {
    assert.equal(managementCadenceMs(1_800_000), 600_000);
    assert.equal(managementCadenceMs(900_000), 300_000);
    assert.equal(MANAGEMENT_ATTEMPTS_PER_WINDOW, 3);
    assert.notEqual(managementCadenceMs(1_800_000), POLL_INTERVAL_MS);
  });

  it("M17 a budget that is not a positive number is UNKNOWN, not a default", () => {
    for (const bad of [0, -1, NaN, undefined, null, "", "soon", Infinity]) {
      assert.equal(managementCadenceMs(bad), null, `${String(bad)} must not become a cadence`);
    }
  });

  it("M18 the cadence follows the server when the server changes its mind", async () => {
    const cloud = fakeCloud({
      management: { state: "stale", last_tick_at: "2026-08-11T18:04:05.228Z", stale_after_ms: 600_000 },
      advanceMovesStamp: "2026-08-11T20:15:00.000Z",
    });
    const r = await run({ fetchImpl: cloud.fetchImpl });
    assert.equal(r.cadence_ms, 200_000, "600000/3 — nothing here is a constant in this file");
  });

  it("M19 stale with no budget: no tick, and no invented interval", async () => {
    const cloud = fakeCloud({
      management: { state: "stale", last_tick_at: "2026-08-11T18:04:05.228Z" },
    });
    const r = await run({ fetchImpl: cloud.fetchImpl });
    assert.equal(r.state, "skipped_unknown_cadence");
    assert.deepEqual(cloud.calls, ["workspace:os"], "§38 — unknown is UNKNOWN, and does not become 15 seconds");
  });

  it("M20 inside the derived window the driver does not call again; past it, it does", async () => {
    const t0 = Date.parse("2026-08-11T20:00:00.000Z");
    const cloud = fakeCloud({ advanceStatus: 500, advanceError: "unwell" });
    await run({ fetchImpl: cloud.fetchImpl, nowMs: t0 });
    const calls = cloud.calls.length;

    // One poll interval later — 15s — nothing happens.
    const soon = await run({ fetchImpl: cloud.fetchImpl, nowMs: t0 + POLL_INTERVAL_MS });
    assert.equal(soon.state, "skipped_not_due");
    assert.equal(soon.cadence_ms, 600_000);
    assert.equal(soon.due_in_ms, 600_000 - POLL_INTERVAL_MS);
    assert.equal(cloud.calls.length, calls, "the poll interval is not the tick interval");

    // A second past the derived window — it asks again.
    const due = await run({ fetchImpl: cloud.fetchImpl, nowMs: t0 + 600_001 });
    assert.notEqual(due.state, "skipped_not_due");
    assert.ok(cloud.calls.length > calls, "and the harness can tell the difference");
  });

  it("M22 THE WIRING — every poll cycle gives the management tick a chance to run", async () => {
    /* This repository's own defect class is a correct mechanism no caller
     * reaches. A tick driver nothing calls is worth exactly nothing, so drive
     * the REAL loop with an injected clock and count — the same way the log
     * rotation proves its own wiring. */
    const { watchLoop } = await import("../lib/watch.js?t=mgmt-wire");
    const { saveCloudConfig } = await import("../lib/cloud.js?t=mgmt-wire");
    const repo = mkdtempSync(join(tmpdir(), "mgmt-tick-repo-"));
    dirs.push(repo);
    saveCloudConfig({ workspace_id: WS, api_base: "https://cloud.invalid", token: "stwin_wire" });

    const ticks = [];
    const beats = [];
    const ac = new AbortController();
    let seen = 0;
    let clock = Date.parse("2026-08-11T20:00:00.000Z");
    const prevErr = console.error;
    console.error = () => {};
    try {
      await watchLoop({
        repo,
        cloud: false,
        intervalMs: 1_000,
        signal: ac.signal,
        now: () => clock,
        sleepFn: async () => { clock += 1_000; },
        onResult: () => { if (++seen >= 3) ac.abort(); },
        rotateLog: () => ({ rotated: false }),
        managementTick: async (opts) => {
          ticks.push(opts);
          return { state: "refused", status: 403, error: "forbidden", confirmed: true };
        },
      });
    } finally {
      console.error = prevErr;
      const { readWatchHeartbeat } = await import("../lib/watch.js?t=mgmt-wire");
      beats.push(readWatchHeartbeat(repo));
    }

    assert.equal(seen, 3, "the loop really ran three cycles");
    assert.equal(ticks.length, 3, `one attempt per cycle: ${ticks.length}`);
    // The loop hands it a clock and nothing else. If it ever handed over
    // `intervalMs`, the cadence would be the poll interval by the back door.
    assert.deepEqual(Object.keys(ticks[0]), ["nowMs"]);
    assert.equal(beats[0].management_tick, "refused", "and the heartbeat carries the STATE, not a boolean");
    assert.equal(beats[0].management_tick_error, "forbidden");
  });

  it("M23 a management tick that throws does not take the mission cycle down with it", async () => {
    const { watchLoop } = await import("../lib/watch.js?t=mgmt-throw");
    const { saveCloudConfig } = await import("../lib/cloud.js?t=mgmt-throw");
    const repo = mkdtempSync(join(tmpdir(), "mgmt-throw-repo-"));
    dirs.push(repo);
    saveCloudConfig({ workspace_id: WS, api_base: "https://cloud.invalid", token: "stwin_throw" });

    const prevErr = console.error;
    console.error = () => {};
    let out;
    try {
      out = await watchLoop({
        repo,
        cloud: false,
        once: true,
        rotateLog: () => ({ rotated: false }),
        managementTick: async () => { throw new Error("the management layer exploded"); },
      });
    } finally {
      console.error = prevErr;
    }
    // The work is the mission; the tick is management. Management does not get
    // to stop the work.
    assert.notEqual(out.phase, "crash");
    const { readWatchHeartbeat } = await import("../lib/watch.js?t=mgmt-throw");
    const beat = readWatchHeartbeat(repo);
    assert.equal(beat.management_tick, "failed");
    assert.match(beat.management_tick_error, /exploded/);
  });

  it("M21 not-stale is a state of its own, and never advances", async () => {
    const cloud = fakeCloud({
      management: { state: "live", last_tick_at: "2026-08-11T20:14:00.000Z", age_ms: 60_000, stale_after_ms: 1_800_000 },
    });
    const r = await run({ fetchImpl: cloud.fetchImpl });
    assert.equal(r.state, "not_stale");
    assert.equal(r.management_state, "live");
    assert.deepEqual(cloud.calls, ["workspace:os"]);
    assert.equal(managementTickLine(r), null, "nothing to tell the operator about");
  });
});
