/**
 * An interval tick still in flight when a run ends does not push the same
 * ledger events twice (audit F70).
 *
 * runMission's heartbeat `setInterval(async () => syncDelta())` had no
 * in-flight guard, and the post-run `syncDelta()` did not wait for a tick that
 * was already running. Both read the same `lastSynced` cursor and both pushed
 * from it; the cloud's `steps` action is not idempotent (report/index.ts
 * assigns seq = max+1), so the founder's timeline carried such events twice.
 *
 * Deterministic: setInterval is mocked, and one tick is fired by hand while the
 * participant is running. A proxy in front of the fake cloud delays each
 * `steps` answer by 1.5 s (a slow network — the live plane under load), so the
 * tick is still in flight when the run ends and the post-run sync starts.
 */
import { it, before, after, mock } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";

import { runMission } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { persistClaimLocally } from "../lib/watch.js";
import { readLocalEvents, mapEventToStep } from "../lib/ledger.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

let cloud;
let proxy;
let proxyBase;
const prevHome = process.env.HOME;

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
      const forward = () => {
        const up = request({
          host: target.hostname, port: target.port, path: req.url, method: req.method,
          headers: { ...req.headers, host: target.host },
        }, (upRes) => {
          res.writeHead(upRes.statusCode, upRes.headers);
          upRes.pipe(res);
        });
        up.end(raw);
      };
      if (action === "steps") setTimeout(forward, 1500); else forward();
    });
  });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  proxyBase = `http://127.0.0.1:${proxy.address().port}${target.pathname}`;
});

after(async () => {
  process.env.HOME = prevHome;
  if (proxy) await new Promise((r) => proxy.close(r));
  if (cloud) await cloud.close();
  cleanupTempDirs();
});

describe("an interval tick still in flight when the run ends", () => {
  it("does not push the same ledger event to the cloud twice", { timeout: 180_000 }, async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const token = "morning:overlap:1";
      const machine = newFixtureMachine("overlap");
      process.env.HOME = machine.home;
      saveCloudConfig({ workspace_id: "ws-overlap", api_base: proxyBase, token: cloud.token });
      const goal = "fix divide() by zero (overlap)";
      const m = cloud.addMission({ id: "m-overlap", goal, executor: "cli://script", doneWhen: "unittest" });
      m.lease_holder = token;
      m.leased_at = new Date().toISOString();
      persistClaimLocally(machine.repo, { mission_id: m.id, claim_token: token }, goal);

      let ticked = false;
      let base = -1;
      const watcher = (async () => {
        // Wait until the confirm loop has pushed (a steps call answered), then
        // until the participant has written more ledger events; fire one tick.
        for (let i = 0; i < 4000 && !ticked; i += 1) {
          await new Promise((r) => setTimeout(r, 25));
          const answered = cloud.calls("steps").length;
          const n = readLocalEvents(machine.repo).length;
          if (answered >= 1 && base < 0) base = n;
          if (base >= 0 && n > base) {
                        mock.timers.tick(12_000);
            ticked = true;
          }
        }
      })();

      const out = await runMission({
        repo: machine.repo, goal, doneWhen: null, provenance: "remote",
        demo: true, cloud: true, claimedMissionId: m.id, claimToken: token,
      });
      await watcher;
      // let any straggling in-flight push land
      await new Promise((r) => setTimeout(r, 2500));

      assert.ok(ticked, "harness — the interval tick must really have fired during the run");
      assert.equal(out.phase, "COMPLETE", `harness — the run must complete: ${out.phase} ${out.error ?? ""}`);

      const expected = readLocalEvents(machine.repo).map((e) => mapEventToStep(e)).filter(Boolean).length;
      const titles = m.steps.map((s) => s.title);
      const dup = titles.filter((t, i) => titles.indexOf(t) !== i && !/^Phase/.test(t));
      assert.equal(m.steps.length, expected,
        `the cloud timeline holds ${m.steps.length} rows for ${expected} ledger steps — pushed twice: ${JSON.stringify(dup)}`);
    } finally {
      mock.timers.reset();
    }
  });
});
