/**
 * THE PRODUCT MEASURES COST COMPLETELY, THEN THROWS IT AWAY — until this file.
 *
 * Measured against the real 38-event ledger at
 * .stwin/events.jsonl (sessiontwin-demo, this session): 0 of 34 hosted
 * verdicts carried `attempt_cost`. `pack_digest` landed fine — same call,
 * same `cloudVerify`. The loss was local, at the evidence slice in
 * `syncToCloud` (`lib/run.js`):
 *
 *     const evidence = verifyEvidence({ repo, snapshot, events: events.slice(fromEventIndex) });
 *
 * `fromEventIndex` is `pushCloudDelta`'s progress cursor — "which events has
 * the cloud not seen yet" — and `syncDelta()`/`checkpointCursor` advance it
 * on every chunk ACKed *during* the run, so by the time `syncToCloud` runs at
 * the end it usually points at only the last few events, or past the whole
 * ledger. The single `BudgetConsumed` event a mission ever writes sits near
 * the START of its window, so it was always outside that slice.
 *
 * THE FIX threads a second index, `evidenceFromIndex`, through `syncToCloud`
 * — the mission's own start (`beforeCount` / `missionOriginIndex(prior)`),
 * which never advances once the mission begins. This file proves the two
 * indices really do different jobs by giving them DIFFERENT values and
 * checking which one the wire evidence followed.
 *
 * THE INPUT THAT MAKES THIS STOP BEING A CHECK: a `fromEventIndex` that
 * happens to equal `evidenceFromIndex` (e.g. the very first sync of a fresh
 * mission) cannot distinguish "the two indices are correctly separate" from
 * "the code silently collapsed them back into one" — both produce the same
 * wire body. So every ledger here has events BEFORE `fromEventIndex` that
 * only `evidenceFromIndex` can reach, and the assertion is that they show up
 * on the wire. Reverting the `evidenceFromIndex` param (or its default) turns
 * this red — proved in-session, not asserted on faith.
 */
import { it, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Log } from "stwin";

let home;
let savedHome;
let server;
const seen = [];
const dirs = [];

function ledgerRepoWithEarlyCost() {
  const repo = mkdtempSync(join(tmpdir(), "morning-cost-window-"));
  dirs.push(repo);
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "m-window",
    goal: "cost must survive the push cursor",
    contract: {},
    policy: {},
    budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 },
  });
  // index 1 — the ONLY cost event this mission will ever write, early in the
  // window, exactly where the measured production ledger had it.
  log.append("BudgetConsumed", { usd: 0.0827, tokens: { input: 9392, output: 812 } });
  log.append("EffectProposed", { id: "e1", tool: "Edit", target: "src/x.js" });
  log.append("EffectResolved", { id: "e1", ok: true });
  log.append("VerificationVerdict", {
    verdict: "PASS",
    verifier: "cli://local",
    results: [{ id: "unittest", status: "PASS", detail: "24/24" }],
  });
  // index 5 — the last event. A `fromEventIndex` sitting here (all prior
  // chunks already ACKed by the cloud) is the realistic end-of-run cursor.
  log.append("MissionPhaseChanged", { to: "COMPLETED" });
  return repo;
}

let syncToCloud;

before(async () => {
  home = mkdtempSync(join(tmpdir(), "morning-cost-window-home-"));
  savedHome = process.env.HOME;
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";

  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* ignore */ }
      seen.push(body);
      res.setHeader("Connection", "close");
      const binding = body.local_head && typeof body.local_head === "object" ? "bound" : "absent";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        mission_id: body.mission_id,
        status: body.status || (body.passed ? "completed" : "failed"),
        ledger_binding: binding,
        verdict_id: "v-window",
        passed: true,
        attempt: 1,
      }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
    workspace_id: "ws-cost-window",
    api_base: `http://127.0.0.1:${port}/api/functions`,
    credential_store: "file",
  })}\n`, { mode: 0o600 });
  writeFileSync(join(home, ".morning", "cli.token.ws-cost-window"), "stwin_cost_window\n", { mode: 0o600 });

  const cloud = await import(`../lib/cloud.js?t=cost-window-${Date.now()}`);
  cloud.saveCloudConfig({
    token: "stwin_cost_window",
    workspace_id: "ws-cost-window",
    api_base: `http://127.0.0.1:${port}/api/functions`,
  });
  const run = await import(`../lib/run.js?t=cost-window-${Date.now()}`);
  syncToCloud = run.syncToCloud;
});

after(async () => {
  await new Promise((r) => server.close(r));
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  delete process.env.MORNING_CREDENTIAL_STORE;
  rmSync(home, { recursive: true, force: true });
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

beforeEach(() => { seen.length = 0; });

describe("evidence slice follows evidenceFromIndex, not the push cursor", () => {
  it("THIS TEST MUST FAIL if the evidence slice reverts to fromEventIndex alone: " +
     "cost survives a fromEventIndex that sits past the BudgetConsumed event", { timeout: 120000 }, async () => {
    const repo = ledgerRepoWithEarlyCost();

    // Mirror the shipping call site exactly: fromEventIndex is the push
    // cursor (here, everything but the last event already ACKed —
    // pushCloudDelta has nothing new to send), evidenceFromIndex is the
    // mission's own start (index 0), reaching all the way back to the
    // BudgetConsumed event at index 1.
    const r = await syncToCloud(repo, "m-window", 5, "cli://claude-code", null, {
      evidenceFromIndex: 0,
    });
    assert.equal(r.ok, true, r.error);

    const verify = seen.find((b) => b.mission_id === "m-window" && "attempt_cost" in b);
    assert.ok(
      verify,
      `attempt_cost never reached the wire — evidence slice did not use evidenceFromIndex. Posted bodies: ${JSON.stringify(seen)}`,
    );
    assert.equal(verify.attempt_cost.input_tokens, 9392);
    assert.equal(verify.attempt_cost.output_tokens, 812);
    assert.ok(Math.abs(verify.attempt_cost.usd - 0.0827) < 1e-9);
  });

  it("control: with no evidenceFromIndex override, the slice follows fromEventIndex " +
     "and the same cost is (correctly) absent — proves the two indices are not merely both zero", async () => {
    const repo = ledgerRepoWithEarlyCost();
    const r = await syncToCloud(repo, "m-window-control", 5, "cli://claude-code", null);
    assert.equal(r.ok, true, r.error);
    const verify = seen.find((b) => b.mission_id === "m-window-control");
    assert.ok(verify, "harness failure — no verify reached the server");
    assert.equal("attempt_cost" in verify, false,
      "with fromEventIndex=5 and no evidenceFromIndex override, the slice is events.slice(5) — " +
      "one event, no BudgetConsumed — attempt_cost must stay absent, not invented");
  });
});
