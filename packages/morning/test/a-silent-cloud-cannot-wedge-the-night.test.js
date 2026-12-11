// A cloud that stops answering must not stop the night.
//
// `report()` in lib/cloud.js is the ONE funnel for every network call morning
// makes — pending, claim, steps, close, release, start, status — and it had no
// bound on any of them. `fetch` looks bounded and is not. Measured on this host,
// 2026-08-10, node v22.22.0, against servers written for the purpose:
//
//   accepts the request, never answers   → rejected after 301_071 ms (undici's
//                                          300s headersTimeout: five minutes for
//                                          ONE poll of a fifteen-second loop)
//   sends headers, then one byte every
//   20s, forever                         → `await res.json()` NEVER returned.
//                                          Still waiting at 480s when the probe
//                                          was killed. undici restarts its
//                                          bodyTimeout on every chunk, so a
//                                          trickle is unbounded by construction.
//
// That is the same freeze `credential-store.js` bounds at 2s for `security` —
// the one already found wedging this machine — sitting one layer over in the
// network path, on the product's headline use: close the laptop, `morning watch`
// keeps working. It freezes with no message, no ledger entry and no timeout.
//
// THE DISTINGUISHING OBSERVABLE (rule 4). Not "did it fail" — a plain unit test
// cannot tell "fast because the server was quick" from "fast because we bound
// it", and asserting only that an error string is absent passes hardest when
// nothing ran (rule 4 again). The values that differ between the healthy and the
// broken run are:
//
//   elapsed        bounded: ≈ the deadline. unbounded: the test times out.
//   reason         "timeout" — a NAMED transient, not a generic crash.
//   and for the trickle case, `headersSeen` proves the server really did answer
//   the headers, so the bound being exercised is the BODY bound and not the
//   header bound that undici already had.
//
// The second half of this file is the close-fabrication half: an unreadable 2xx
// body used to become `{ok: true}` via `res.json().catch(() => ({}))`. For
// `close` that meant `runMission` persisted `closed: true` for a close that
// never landed, and `flushPendingCloud` skips a closed mission forever. The
// observable there is `ok` itself: false, with the status still reported.

import { test, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { report, cloudTimeoutMs, DEFAULT_CLOUD_TIMEOUT_MS } from "../lib/cloud.js";

/** How long we allow a bounded call to take before calling it unbounded. */
const DEADLINE_MS = 1500;
const PATIENCE_MS = 12_000;
/**
 * The runner's own ceiling, so an UNBOUNDED call fails in twenty seconds instead
 * of hanging the suite. Without it, removing the deadline to check this guard
 * goes red would wedge the run rather than fail it — a gate you cannot watch
 * refuse is not a gate (rule 13), including this one.
 */
const RUNNER_TIMEOUT_MS = 20_000;

let home;
let savedHome;
let servers = [];

/**
 * A server that answers however the test tells it to, and reports what it did.
 * `hits` is the harness assertion (rule 5): if the request never arrived, the
 * elapsed time proves nothing about a bound.
 */
async function serve(handler) {
  const state = { hits: 0, headersSeen: false, timers: [] };
  const srv = createServer((req, res) => {
    state.hits += 1;
    // No pooled keep-alive sockets — see the fleet guard's note; a reaped socket
    // reads as a connection failure and would blame the bound for it.
    res.setHeader("Connection", "close");
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => handler(res, state, raw));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  servers.push({ srv, state });
  const { port } = srv.address();
  return { state, apiBase: `http://127.0.0.1:${port}/api/functions` };
}

function link(apiBase) {
  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, ".morning", "cloud.json"),
    `${JSON.stringify({ workspace_id: "ws-quiet", api_base: apiBase, credential_store: "file" })}\n`,
    { mode: 0o600 },
  );
  writeFileSync(join(home, ".morning", "cli.token.ws-quiet"), "stwin_quiet\n", { mode: 0o600 });
}

before(() => {
  home = mkdtempSync(join(tmpdir(), "morning-quiet-cloud-"));
  savedHome = process.env.HOME;
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  process.env.MORNING_CLOUD_TIMEOUT_MS = String(DEADLINE_MS);
});

after(async () => {
  for (const { srv, state } of servers.splice(0)) {
    for (const t of state.timers) clearInterval(t);
    // `close()` waits for open connections, and these servers exist precisely to
    // hold connections open forever — so without this the teardown hangs rather
    // than the assertion failing. Rule 13 applied to the harness: an instrument
    // that wedges instead of reporting cannot be watched refusing. Found by
    // watching exactly that happen while mutation-proving this guard.
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
  }
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  delete process.env.MORNING_CLOUD_TIMEOUT_MS;
  delete process.env.MORNING_CREDENTIAL_STORE;
  rmSync(home, { recursive: true, force: true });
});

describe("a cloud that stops answering cannot wedge the night", () => {
  test("a server that never answers at all is abandoned at the deadline", { timeout: RUNNER_TIMEOUT_MS }, async (t) => {
    t.diagnostic("unbounded: undici gives up at 300s; this test would time out first");
    const { apiBase, state } = await serve(() => { /* the black hole */ });
    link(apiBase);

    const started = Date.now();
    const r = await report("pending", {});
    const elapsed = Date.now() - started;

    assert.equal(state.hits, 1, "harness failure — the request never reached the server");
    assert.ok(elapsed < PATIENCE_MS, `took ${elapsed}ms — the cloud call is not bounded`);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "timeout", "a timeout must be named, not reported as a generic failure");
    assert.match(r.error, /timed out after 1500ms/);
  });

  test("a server that answers its headers and then trickles forever is abandoned too", { timeout: RUNNER_TIMEOUT_MS }, async (t) => {
    t.diagnostic("this is the unbounded one: bodyTimeout restarts on every byte");
    const { apiBase, state } = await serve((res, s) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write("{");
      s.headersSeen = true;
      // One byte every 200ms, forever — never a complete JSON document.
      s.timers.push(setInterval(() => { try { res.write(" "); } catch { /* closed */ } }, 200));
    });
    link(apiBase);

    const started = Date.now();
    const r = await report("claim", { mission_id: "m-1" });
    const elapsed = Date.now() - started;

    assert.equal(state.hits, 1, "harness failure — the request never reached the server");
    assert.equal(state.headersSeen, true,
      "harness failure — the server never sent headers, so this exercises the header bound, not the body bound");
    assert.ok(elapsed < PATIENCE_MS, `took ${elapsed}ms — the BODY read is not bounded`);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "timeout");
  });

  test("a timed-out claim is a transient, never a lost lease", { timeout: RUNNER_TIMEOUT_MS }, async () => {
    // The direction matters as much as the bound. `isDefinitiveClaimLoss` decides
    // whether the worker keeps its lease and retries or throws the mission away.
    // Nobody told us we lost anything — we got no answer — so the lease is kept.
    const { isDefinitiveClaimLoss } = await import("../lib/run.js");
    const { apiBase } = await serve(() => { /* black hole */ });
    link(apiBase);
    const r = await report("claim", { mission_id: "m-1" });
    assert.equal(r.ok, false);
    assert.equal(isDefinitiveClaimLoss(r), false,
      "a silent cloud must not read as 'another machine holds this lease'");
  });

  test("a 200 whose body cannot be read is not a success", async () => {
    // `res.json().catch(() => ({}))` turned this into `{ok: true}`. For `close`
    // that is a close that never landed, persisted as `closed: true` — and
    // flushPendingCloud skips a closed mission forever.
    const { apiBase, state } = await serve((res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("<html>upstream said no</html>"); // 200, and not JSON
    });
    link(apiBase);

    const r = await report("close", { mission_id: "m-1", passed: true });
    assert.equal(state.hits, 1, "harness failure — the request never reached the server");
    assert.equal(r.ok, false, "an unreadable 200 must never be reported as a completed close");
    assert.equal(r.reason, "unreadable_response");
    assert.equal(r.status, 200, "the status we did observe must still be reported");
  });

  test("a readable 200 still succeeds — the control", async () => {
    // Without this, every assertion above would hold just as well if `report`
    // were mutated to return {ok:false} unconditionally. The bound would then be
    // a ban on cloud calls rather than a deadline.
    const { apiBase } = await serve((res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, mission_id: "m-live", count: 0 }));
    });
    link(apiBase);
    const r = await report("pending", {});
    assert.equal(r.ok, true, "a healthy cloud must still be reachable");
    assert.equal(r.mission_id, "m-live");
  });

  describe("the deadline itself cannot silently become no deadline", () => {
    test("a non-numeric ceiling falls back rather than becoming NaN", () => {
      // rule 11: `AbortSignal.timeout(NaN)` is not a loose deadline, it is none.
      for (const raw of ["", undefined, "abc", "0", "-1", "NaN", "Infinity"]) {
        const got = cloudTimeoutMs(raw === undefined ? {} : { MORNING_CLOUD_TIMEOUT_MS: raw });
        assert.ok(Number.isFinite(got) && got > 0,
          `MORNING_CLOUD_TIMEOUT_MS=${JSON.stringify(raw)} produced ${got}`);
        if (raw !== "") assert.equal(got, DEFAULT_CLOUD_TIMEOUT_MS);
      }
    });

    test("a real ceiling is honoured", () => {
      assert.equal(cloudTimeoutMs({ MORNING_CLOUD_TIMEOUT_MS: "4500" }), 4500);
    });
  });
});
