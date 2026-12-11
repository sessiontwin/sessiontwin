/**
 * A RUN RESERVE THAT FAILED IS NOT A RUN CAP.
 *
 * Audit F113. Every start path read `reserve_mission_run` as
 * `if (reserveErr || !reserved?.id) → 402 { error: runCapRefusal(plan), upgrade: true }`.
 * The `?.id` half is right — it is the free-plan cap, and a row of nulls is
 * what the capped workspace gets back (`a-row-of-nulls-is-not-a-yes`). The
 * `reserveErr` half is a server fault: a statement timeout on the UNLIMITED
 * founder plan answered "Started-run limit reached on the founder plan" with
 * an upgrade CTA. A fault is a retryable 503 that says so; only a reserve that
 * answered and matched nothing is the cap.
 *
 * Executed through the real `report` and `workspace` handlers under Deno (see
 * the probe's header). `start_fleet_mission` is driven at runtime too: a free
 * workspace at 3/3 runs is refused with nothing queued and no run spent, and
 * a reserve fault there is the same 503. The last test holds every other start path that sends
 * the 402 to the same split, so a fifth site cannot regrow the joined arm.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runReserveFaultProbeResults } from "./lib/run-reserve-fault-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

let probe;
before(() => { probe = runReserveFaultProbeResults(); });

describe("a reserve that errored is a 503, and the cap is still the cap", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "NOT_MEASURED: deno is not installed, so the real handlers never ran.");
  });

  it("report start: a failed reserve is a retryable 503, not 'limit reached, upgrade'", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.reportStartFault;
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(r.body.reason, "run_reserve_failed");
    assert.equal(r.body.upgrade, undefined, "a server fault is not an upsell");
    assert.doesNotMatch(String(r.body.error), /limit reached/i);
    assert.doesNotMatch(JSON.stringify(r.body), /statement timeout/, "the database's sentence stays in the log");
  });

  it("report start: control — the same call with the RPC answering is a 200", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.reportStartControl.status, 200);
  });

  it("report start: a free workspace that used its runs is still the 402", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.reportStartCapped;
    assert.equal(r.status, 402, JSON.stringify(r.body));
    assert.equal(r.body.upgrade, true);
  });

  it("workspace start_machine_mission: a failed reserve is a 503; the capped workspace is still 402", () => {
    if (!probe.denoAvailable) return;
    const fault = probe.results.machineStartFault;
    assert.equal(fault.status, 503, JSON.stringify(fault.body));
    assert.equal(fault.body.reason, "run_reserve_failed");
    assert.equal(fault.body.upgrade, undefined);
    assert.equal(probe.results.machineStartCapped.status, 402);
  });

  it("workspace start_fleet_mission: a free workspace at 3/3 runs is the 402, and nothing was queued or spent", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.fleetStartCapped;
    assert.equal(r.status, 402, JSON.stringify(r));
    assert.equal(r.body.reason, "run_cap_reached");
    assert.equal(r.body.upgrade, true, "on the free plan an upgrade is the remedy");
    assert.equal(r.fleetQueueMissions, 0, `a capped fleet queued a fleet_queue mission: ${JSON.stringify(r)}`);
    assert.equal(r.missions, 0, JSON.stringify(r));
    assert.equal(r.fleetStreams, 0, `a capped fleet stored its streams: ${JSON.stringify(r)}`);
    assert.equal(r.runsUsed, 3, "a refused fleet spends no run");
  });

  it("workspace start_fleet_mission: a failed reserve is a retryable 503, not the cap, and wrote nothing", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.fleetStartFault;
    assert.equal(r.status, 503, JSON.stringify(r));
    assert.equal(r.body.reason, "run_reserve_failed");
    assert.equal(r.body.upgrade, undefined, "a server fault is not an upsell");
    assert.doesNotMatch(String(r.body.error), /limit reached/i);
    assert.doesNotMatch(JSON.stringify(r.body), /statement timeout/, "the database's sentence stays in the log");
    assert.equal(r.missions, 0, JSON.stringify(r));
    assert.equal(r.fleetStreams, 0, JSON.stringify(r));
  });

  it("workspace start_fleet_mission: control — the same fleet with a run left is queued with both streams", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.fleetStartControl;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.fleetQueueMissions, 1);
    assert.equal(r.fleetStreams, 2);
    assert.equal(r.runsUsed, 3);
  });

  it("nothing in the probe touched the real network", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.fetchCalls, 0);
  });

  it("every start path that can answer the run-cap 402 answers a reserve fault first, separately", () => {
    for (const rel of ["functions/report/index.ts", "functions/workspace/index.ts"]) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      const re = /const \{ data: (\w+), error: (\w+) \} = await sr\.rpc\("reserve_mission_run"/g;
      let m;
      let capSites = 0;
      while ((m = re.exec(src)) !== null) {
        const [, data, err] = m;
        const joined = new RegExp(`if \\(${err} \\|\\| !${data}\\?\\.id\\)\\s*\\{[\\s\\S]{0,400}?\\}, 402\\)`);
        const window = src.slice(m.index, m.index + 3000);
        const guard = window.match(new RegExp(`if \\((?:${err} \\|\\| )?!${data}\\?\\.id\\)[\\s\\S]{0,400}?(?:\\}, 402\\)|upgrade: true \\}, 402\\))`));
        if (!guard) continue;
        capSites += 1;
        assert.doesNotMatch(window, joined, `${rel}: ${err} is still answered as the run cap (402)`);
        assert.match(window.slice(0, guard.index), new RegExp(`if \\(${err}\\)`),
          `${rel}: the ${err} fault arm must come before the cap`);
      }
      assert.ok(capSites > 0, `HARNESS: ${rel} has no run-cap 402 site at all`);
    }
  });
});
