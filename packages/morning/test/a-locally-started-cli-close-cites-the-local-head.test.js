/**
 * Locally-started CLI close must cite the local ledger head.
 *
 * Session C bound machine_queue: the server 400s a completion with no head.
 * Locally-started CLI (`morning run` → cloudStart, no lease token) was left
 * OPEN — a `{passed:true}` with no chain landed UNBOUND and was still a
 * Verdict whose `passed` boolean was true. This file is the client half of
 * closing that gap.
 *
 * THE DISTINGUISHING OBSERVABLE is what reached the wire from `syncToCloud`
 * with no `claim_token` (the local-start path), never what this test
 * recomputed:
 *
 *     with a real head     broken:  close body has no `local_head`
 *                          healthy: the exact object the snapshot carried
 *     without a head       broken:  a completed close is posted
 *                          healthy: `syncToCloud` refuses, nothing posted,
 *                                   `ledger_binding: "absent"`
 *
 * Asserting only that the close returned `{ok:true}` cannot tell these apart:
 * the fake cloud answers 200 either way.
 *
 * Mutation: drop the hoist of `local_head` on this path → the with-head
 * close arrives unbound. Drop `completedCloseNeedsHead` → the without-head
 * close is posted as completed.
 */
import { it, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { Log } from "stwin";

const ROOT = dirname(fileURLToPath(import.meta.url));
const CLOUD_SRC = readFileSync(join(ROOT, "..", "lib", "cloud.js"), "utf8");
const RUN_SRC = readFileSync(join(ROOT, "..", "lib", "run.js"), "utf8");

let home;
let savedHome;
let server;
const seen = [];
const dirs = [];

function ledgerRepo(prefix = "morning-local-start-") {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(repo);
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "m-local",
    goal: "locally-started close cites its head",
    contract: {},
    policy: {},
    budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 },
  });
  log.append("EffectProposed", { id: "e1", tool: "Edit", target: "src/x.js" });
  log.append("EffectResolved", { id: "e1", ok: true });
  log.append("VerificationVerdict", {
    verdict: "PASS",
    verifier: "cli://local",
    results: [{ id: "unittest", status: "PASS", detail: "24/24" }],
  });
  log.append("MissionPhaseChanged", { to: "COMPLETED" });
  return { repo, log };
}

function unsignedRepo() {
  // A ledger `stwin report --json` will not fold into a snapshot (no
  // MissionCreated, no chain) but `inferOutcome` still reads as passed.
  // That is the production hole: snapshot null, outcome completed, close
  // used to go out with no head.
  const repo = mkdtempSync(join(tmpdir(), "morning-local-start-unsigned-"));
  dirs.push(repo);
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  writeFileSync(
    join(repo, ".stwin", "events.jsonl"),
    `${JSON.stringify({ type: "MissionCompleted", data: { summary: "typed by hand" } })}\n`,
  );
  return repo;
}

let syncToCloud;
let stwinReportSnapshot;

before(async () => {
  home = mkdtempSync(join(tmpdir(), "morning-local-start-home-"));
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
      }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
    workspace_id: "ws-local-start",
    api_base: `http://127.0.0.1:${port}/api/functions`,
    credential_store: "file",
  })}\n`, { mode: 0o600 });
  writeFileSync(join(home, ".morning", "cli.token.ws-local-start"), "stwin_local_start\n", { mode: 0o600 });

  const cloud = await import(`../lib/cloud.js?t=local-start-${Date.now()}`);
  cloud.saveCloudConfig({
    token: "stwin_local_start",
    workspace_id: "ws-local-start",
    api_base: `http://127.0.0.1:${port}/api/functions`,
  });
  const run = await import(`../lib/run.js?t=local-start-${Date.now()}`);
  syncToCloud = run.syncToCloud;
  const stwin = await import(`../lib/stwin.js?t=local-start-${Date.now()}`);
  stwinReportSnapshot = stwin.stwinReportSnapshot;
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

describe("locally-started CLI close cites the local ledger head", () => {
  it("with a real head, syncToCloud posts it and no claim_token", { timeout: 120000 }, async () => {
    const { repo } = ledgerRepo();
    const snapshot = stwinReportSnapshot(repo);
    assert.ok(snapshot, "harness failure — stwin report --json produced nothing");
    const head = snapshot.citations?.local_head;
    assert.ok(head, "the real runtime printed a report with no ledger head");

    const r = await syncToCloud(repo, "m-local", 0, "cli://claude-code", null);
    assert.equal(r.ok, true, r.error);

    const close = seen.find((b) => b.action === "close");
    assert.ok(close, "harness failure — no close reached the server");
    assert.equal("claim_token" in close, false, "locally-started close must not carry a lease token");
    assert.deepEqual(close.local_head, head, "what reached the wire is not what the runtime printed");
    assert.deepEqual(close.runtime_snapshot.citations.local_head, close.local_head);
  });

  it("without a head, a completed local-start close is refused and never verified", async () => {
    const repo = unsignedRepo();
    const r = await syncToCloud(repo, "m-unsigned", 0, "cli://claude-code", null);
    assert.equal(r.ok, false, "an unsigned completed close must not succeed");
    assert.equal(r.ledger_binding, "absent");
    assert.equal(r.phase, "close");
    assert.equal(
      seen.filter((b) => b.action === "close").length,
      0,
      "an unsigned completed close must not reach the wire",
    );
  });

  it("mutation: drop hoist of local_head on the local-start path → the close is unbound", () => {
    assert.match(
      RUN_SRC,
      /cloudClose\(/,
      "syncToCloud (local-start and claimed) must still close through cloudClose",
    );
    const mutated = CLOUD_SRC.replace(
      /local_head:\s*localHeadFromSnapshot\(runtime_snapshot\),?/,
      "",
    );
    assert.equal(
      /local_head:\s*localHeadFromSnapshot\(runtime_snapshot\)/.test(mutated),
      false,
      "the mutation did not remove the hoist",
    );
    assert.match(
      CLOUD_SRC,
      /local_head:\s*localHeadFromSnapshot\(runtime_snapshot\)/,
      "live cloudClose must still hoist local_head — without that line a"
        + " locally-started close with a real ledger arrives unbound",
    );
  });
});
