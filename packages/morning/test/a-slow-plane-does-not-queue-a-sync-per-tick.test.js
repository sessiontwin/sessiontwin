/**
 * A SLOW PLANE DOES NOT QUEUE A SYNC PER TICK.
 *
 * runMission renews its lease and pushes its evidence from a 12 s heartbeat
 * (`setInterval` -> `syncDelta`). `syncDelta` kept ONE SYNC AT A TIME by
 * chaining every call onto a promise queue, and nothing bounded that queue:
 * every tick that fired while a renew was still waiting on the plane added one
 * more `syncDeltaOnce` behind it. A plane that answers slower than the interval
 * therefore built one queued renew per tick for as long as it stayed slow, and
 * when it recovered the worker fired the whole backlog at it back to back. The
 * post-run `syncDelta` was queued behind that backlog too, so a run that had
 * already finished waited for every stale heartbeat before its verdict could
 * reach the cloud.
 *
 * Deterministic: `setInterval` is mocked, so the 12 s interval is faked time.
 * A proxy in front of the fake cloud holds every `claim` (the renew) for 1.5 s
 * of real time, which is longer than any number of faked intervals. While the
 * participant runs, twenty interval ticks are fired back to back (four minutes
 * of faked time) with the first tick's renew still in flight.
 *
 * The burst's renew is then held at the proxy past the end of the run (until
 * the ledger is terminal, plus a grace for the participant to exit), so the
 * post-run sync starts while that renew is still in flight. That is the
 * moment ONE SYNC AT A TIME exists for: a post-run sync that does not wait
 * shows up here as two renews in flight at once.
 *
 * Bound asserted: from the first tick to the end of the run, at most 2 renews
 * reach the plane (the tick's own, plus the post-run sync's one), and never 2
 * at the same moment. Red on the chained queue: every one of the twenty ticks
 * queued its own renew, and the post-run sync ran after all of them.
 */
import { it, before, after, mock } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { join } from "node:path";

import { runMission } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { persistClaimLocally } from "../lib/watch.js";
import { readLocalEvents } from "../lib/ledger.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const RENEW_DELAY_MS = 1500; // real time; the interval below is faked
const INTERVAL_MS = 12_000; // runMission's heartbeat cadence
const TICKS = 20;
const HOLD_GRACE_MS = 3000; // after the ledger is terminal: the participant exits, the post-run sync starts
const HOLD_CAP_MS = 90_000; // never hold a renew forever, whatever the run does
const TERMINAL = new Set(["MissionCompleted", "MissionQuarantined"]);

let cloud;
let proxy;
let proxyBase;
const prevHome = process.env.HOME;
const prevMorningHome = process.env.MORNING_HOME;

/** Every `claim` the proxy saw, with when it arrived and when it was answered. */
const renews = [];
let renewsInFlight = 0;
let maxRenewsInFlight = 0;
/** Set by the test: hold the next renew until this resolves (then cleared). */
let holdNextRenew = null;

before(async () => {
  applyParticipantEnv();
  cloud = await startFakeCloud();
  const target = new URL(cloud.apiBase);
  proxy = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let action = null;
      try { action = JSON.parse(raw || "{}").action; } catch { /* */ }
      const isRenew = action === "claim";
      let entry = null;
      if (isRenew) {
        entry = { arrived: Date.now(), answered: null };
        renews.push(entry);
        renewsInFlight += 1;
        maxRenewsInFlight = Math.max(maxRenewsInFlight, renewsInFlight);
      }
      const forward = () => {
        const up = request({
          host: target.hostname, port: target.port, path: req.url, method: req.method,
          headers: { ...req.headers, host: target.host },
        }, (upRes) => {
          res.writeHead(upRes.statusCode, upRes.headers);
          upRes.pipe(res);
          upRes.on("end", () => {
            if (entry) { entry.answered = Date.now(); renewsInFlight -= 1; }
          });
        });
        up.on("error", () => {
          if (entry && entry.answered == null) { entry.answered = Date.now(); renewsInFlight -= 1; }
          res.destroy();
        });
        up.end(raw);
      };
      if (isRenew && holdNextRenew) {
        const hold = holdNextRenew;
        holdNextRenew = null;
        hold().then(forward, forward);
      } else if (isRenew) setTimeout(forward, RENEW_DELAY_MS);
      else forward();
    });
  });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  proxyBase = `http://127.0.0.1:${proxy.address().port}${target.pathname}`;
});

after(async () => {
  process.env.HOME = prevHome;
  if (prevMorningHome === undefined) delete process.env.MORNING_HOME;
  else process.env.MORNING_HOME = prevMorningHome;
  if (proxy) await new Promise((r) => proxy.close(r));
  if (cloud) await cloud.close();
  cleanupTempDirs();
});

/** Resolves HOLD_GRACE_MS after the ledger turns terminal, or at HOLD_CAP_MS. */
async function heldUntilTerminal(repo) {
  const start = Date.now();
  while (Date.now() - start < HOLD_CAP_MS) {
    const types = readLocalEvents(repo).map((e) => e?.type || e?.event);
    if (types.some((t) => TERMINAL.has(t))) {
      await new Promise((r) => setTimeout(r, HOLD_GRACE_MS));
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("a plane slower than the heartbeat interval", () => {
  it("collapses every tick during an in-flight renew into at most one follow-up", { timeout: 180_000 }, async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const token = "morning:slow-plane:1";
      const machine = newFixtureMachine("slow-plane");
      process.env.HOME = machine.home;
      process.env.MORNING_HOME = join(machine.home, ".morning");
      saveCloudConfig({ workspace_id: "ws-slow-plane", api_base: proxyBase, token: cloud.token });
      const goal = "fix divide() by zero (slow plane)";
      const m = cloud.addMission({ id: "m-slow-plane", goal, executor: "cli://script", doneWhen: "unittest" });
      m.lease_holder = token;
      m.leased_at = new Date().toISOString();
      persistClaimLocally(machine.repo, { mission_id: m.id, claim_token: token }, goal);

      let burstAt = -1; // index into `renews` where the burst began
      let base = -1;
      const watcher = (async () => {
        // Wait until the launch-gating renew was answered and its evidence
        // pushed, then until the participant is writing ledger events (the
        // interval is live); then fire the whole burst in one synchronous go.
        for (let i = 0; i < 4000 && burstAt < 0; i += 1) {
          await new Promise((r) => setTimeout(r, 25));
          const answered = cloud.calls("steps").length;
          const n = readLocalEvents(machine.repo).length;
          if (answered >= 1 && renews.length >= 1 && renewsInFlight === 0 && base < 0) base = n;
          if (base >= 0 && n > base) {
            burstAt = renews.length;
            // The burst's renew stays in flight until the run has ended.
            holdNextRenew = () => heldUntilTerminal(machine.repo);
            for (let t = 0; t < TICKS; t += 1) mock.timers.tick(INTERVAL_MS);
          }
        }
      })();

      const out = await runMission({
        repo: machine.repo, goal, doneWhen: null, provenance: "remote",
        demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
      });
      await watcher;

      assert.ok(burstAt >= 1, "harness — the burst of interval ticks must really have fired during the run");
      assert.equal(out.phase, "COMPLETE", `harness — the run must complete: ${out.phase} ${out.error ?? ""}`);

      const sinceBurst = renews.slice(burstAt);
      assert.ok(sinceBurst.length >= 1,
        "harness — the first tick of the burst must have sent a renew, or nothing here was measured");

      assert.ok(maxRenewsInFlight <= 1,
        `${maxRenewsInFlight} renews were in flight at the same moment — ONE SYNC AT A TIME was broken`);

      assert.ok(sinceBurst.length <= 2,
        `${TICKS} ticks fired while one renew was in flight, and ${sinceBurst.length} renews reached the plane`
        + " between the burst and the end of the run; a tick during an in-flight sync must collapse into it,"
        + " and the post-run sync may add at most one renew of its own");

      // And not fewer: the post-run sync carries the finished run's evidence,
      // so it must really run once after the in-flight renew, not merely
      // share that renew's (already stale) result.
      assert.equal(sinceBurst.length, 2,
        `${sinceBurst.length} renew(s) between the burst and the end of the run: the post-run sync must run`
        + " exactly once after the in-flight tick, not be folded into it");
    } finally {
      mock.timers.reset();
    }
  });
});
