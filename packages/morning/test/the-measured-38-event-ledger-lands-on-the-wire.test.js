/**
 * THE EXACT NUMBERS FROM THE HANDOFF, END TO END.
 *
 * `881ff2f`'s commit message recorded the real 38-event ledger of the one
 * mission that produced an evidenced PASS on the hosted plane:
 *
 *     slice( 0) -> {"wall_seconds":27.016,"input_tokens":9392,"output_tokens":812,"usd":0.0827}
 *     slice(38) -> null
 *
 * `a-verdict-cost-survives-the-push-cursor.test.js` already proves the SHAPE
 * of the fix (two indices, different jobs) with a small synthetic ledger.
 * This file pins the ACTUAL numbers from the handoff, with a controlled clock
 * so `wall_seconds` is not a proxy value but the literal 27.016 the audit
 * measured, flowing through the real `syncToCloud` → `verifyEvidence` →
 * `cloudVerify` path onto an HTTP body — not a unit call to any one of those
 * functions in isolation.
 *
 * It also proves the honest-display half of criterion 17 at the SAME wire
 * level: a mission with timestamps but no `BudgetConsumed` event sends
 * `wall_seconds` and withholds `usd`/`input_tokens`/`output_tokens` — never
 * zeros, never absent keys standing in for "free", never a fabricated dollar
 * pretending to be measured.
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

/** A controlled clock: event N lands at BASE_MS + offsets[N]. */
function clockFrom(offsets) {
  const BASE_MS = Date.parse("2026-09-01T09:00:00.000Z");
  let i = 0;
  return () => new Date(BASE_MS + offsets[Math.min(i++, offsets.length - 1)]).toISOString();
}

function ledgerWithMeasuredCost(repo) {
  // First event at offset 0, last event at offset 27016ms — the exact span
  // the handoff measured, to the millisecond.
  const offsets = [0, 4000, 27016];
  const log = new Log(join(repo, ".stwin"), { now: clockFrom(offsets) });
  log.append("MissionCreated", {
    id: "m-handoff",
    goal: "carry the measured cost end to end",
    contract: {},
    policy: {},
    budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 },
  });
  // The mission's one BudgetConsumed event — the handoff's exact numbers.
  log.append("BudgetConsumed", { usd: 0.0827, tokens: { input: 9392, output: 812 } });
  log.append("MissionPhaseChanged", { to: "COMPLETED" });
  return repo;
}

function ledgerWithNoMeasuredCost(repo) {
  const offsets = [0, 9000];
  const log = new Log(join(repo, ".stwin"), { now: clockFrom(offsets) });
  log.append("MissionCreated", {
    id: "m-no-cost",
    goal: "no BudgetConsumed event ever lands",
    contract: {},
    policy: {},
    budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 },
  });
  log.append("MissionPhaseChanged", { to: "COMPLETED" });
  return repo;
}

let syncToCloud;

before(async () => {
  home = mkdtempSync(join(tmpdir(), "morning-38-event-home-"));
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
        verdict_id: "v-handoff",
        passed: true,
        attempt: 1,
      }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
    workspace_id: "ws-handoff",
    api_base: `http://127.0.0.1:${port}/api/functions`,
    credential_store: "file",
  })}\n`, { mode: 0o600 });
  writeFileSync(join(home, ".morning", "cli.token.ws-handoff"), "stwin_handoff\n", { mode: 0o600 });

  const cloud = await import(`../lib/cloud.js?t=handoff-${Date.now()}`);
  cloud.saveCloudConfig({
    token: "stwin_handoff",
    workspace_id: "ws-handoff",
    api_base: `http://127.0.0.1:${port}/api/functions`,
  });
  const run = await import(`../lib/run.js?t=handoff-${Date.now()}`);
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

describe("the exact handoff numbers reach the verify body", () => {
  it("wall_seconds:27.016, input_tokens:9392, output_tokens:812, usd:0.0827 — verbatim, on the wire", { timeout: 120000 }, async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-handoff-cost-"));
    dirs.push(repo);
    ledgerWithMeasuredCost(repo);

    // fromEventIndex sits past the whole ledger — the realistic end-of-run
    // push cursor, which pushCloudDelta has already advanced past everything.
    // evidenceFromIndex=0 is the mission's own start.
    const r = await syncToCloud(repo, "m-handoff", 3, "cli://claude-code", null, {
      evidenceFromIndex: 0,
    });
    assert.equal(r.ok, true, r.error);

    const verify = seen.find((b) => b.mission_id === "m-handoff" && "attempt_cost" in b);
    assert.ok(verify, `attempt_cost missing from the wire. Posted bodies: ${JSON.stringify(seen)}`);
    assert.deepEqual(verify.attempt_cost, {
      wall_seconds: 27.016,
      input_tokens: 9392,
      output_tokens: 812,
      usd: 0.0827,
    });
  });

  it("honest display: timestamps but no BudgetConsumed — wall_seconds present, usd/tokens absent (never zero)", { timeout: 120000 }, async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-handoff-no-cost-"));
    dirs.push(repo);
    ledgerWithNoMeasuredCost(repo);

    const r = await syncToCloud(repo, "m-no-cost", 2, "cli://claude-code", null, {
      evidenceFromIndex: 0,
    });
    assert.equal(r.ok, true, r.error);

    // Both `cloudClose` (action:"close") and `cloudVerify` post a body
    // carrying `mission_id: "m-no-cost"`; only the verify body lacks `action`
    // (`cloudVerify` posts directly, `report()` always stamps `action`).
    const verify = seen.find((b) => b.mission_id === "m-no-cost" && !("action" in b));
    assert.ok(verify, `no verify body reached the server. Posted bodies: ${JSON.stringify(seen)}`);
    assert.ok("attempt_cost" in verify, "wall_seconds is derivable from timestamps alone and must be sent");
    assert.equal(verify.attempt_cost.wall_seconds, 9);
    assert.equal("usd" in verify.attempt_cost, false, "no BudgetConsumed event — usd must never be invented or zeroed");
    assert.equal("input_tokens" in verify.attempt_cost, false, "no BudgetConsumed event — tokens must never be invented or zeroed");
    assert.equal("output_tokens" in verify.attempt_cost, false);
  });
});
