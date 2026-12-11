/**
 * The head crosses the wire.
 *
 * THE DEFECT. The local ledger is hash-chained and its head is HMAC-signed, and
 * none of it left the machine. `mapEventToStep` dropped `hash` and `seq` on
 * every Step row, and `cloudClose` posted `passed`, `status`, `summary` and a
 * snapshot — no digest anywhere. So Mission Control held prose about a run and
 * nothing that named the chain the run produced. The cloud's own binding hook
 * (`body.local_head`, read by functions/report/entry.js) had no sender at all.
 *
 * THE DISTINGUISHING OBSERVABLE, and it is what the SERVER received, never what
 * this test recomputed:
 *
 *     close body `local_head`      broken: the key is absent from the body
 *                                  healthy: the exact object the snapshot
 *                                  carried at citations.local_head — same hash,
 *                                  same seq, same chain_length
 *     step payload `local_hash`    broken: absent
 *                                  healthy: the event's own 64-hex chain hash,
 *                                  and `null` (never 0) for an event that never
 *                                  went through Log.append
 *
 * Asserting that `cloudClose` returned `{ok:true}` would not distinguish them:
 * the fake cloud answers 200 either way, which is exactly how this shipped.
 *
 * The last test is the cross-package one: a REAL `stwin report --json`, run as
 * a child process against a REAL ledger, and the head it prints compared to the
 * head this machine would post. Two packages, one number.
 */
import { test, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Log } from "stwin";
import { mapEventToStep, eventsToSteps, readLocalEvents } from "../lib/ledger.js";
import { stwinReportSnapshot } from "../lib/stwin.js";

let home;
let savedHome;
let server;
const seen = [];
const dirs = [];

/** A repo with a real, chained `.stwin` ledger. Key resolves from the temp HOME. */
function ledgerRepo(prefix = "morning-head-") {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(repo);
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "m-wire",
    goal: "carry the head across the wire",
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

let cloudClose;
let localHeadFromSnapshot;

before(async () => {
  home = mkdtempSync(join(tmpdir(), "morning-head-home-"));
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
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, mission_id: body.mission_id, status: "completed" }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
    workspace_id: "ws-head",
    api_base: `http://127.0.0.1:${port}/api/functions`,
    credential_store: "file",
  })}\n`, { mode: 0o600 });
  writeFileSync(join(home, ".morning", "cli.token.ws-head"), "stwin_head\n", { mode: 0o600 });

  // Imported AFTER HOME is redirected — cloud.js resolves ~/.morning per call,
  // but the credential store is read through the same env, so the order is
  // pinned rather than assumed.
  const mod = await import(`../lib/cloud.js?t=${Date.now()}`);
  cloudClose = mod.cloudClose;
  localHeadFromSnapshot = mod.localHeadFromSnapshot;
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

describe("a Step row can be traced back to the event it came from", () => {
  test("every mapped step carries the event's chain hash and sequence", () => {
    const { repo } = ledgerRepo("morning-head-steps-");
    const events = readLocalEvents(repo);
    assert.ok(events.length >= 5, "harness failure — the fixture ledger is empty");

    const steps = eventsToSteps(events);
    assert.ok(steps.length > 0, "harness failure — nothing mapped");
    for (const s of steps) {
      assert.match(String(s.payload.local_hash), /^[0-9a-f]{64}$/,
        `step "${s.title}" cites no chain hash — it cannot be traced to an event`);
      assert.equal(typeof s.payload.local_seq, "number");
    }

    // The strong form: the mapped hashes are the ledger's, in order, not a
    // re-derivation. A step whose hash is not on the chain is not evidence.
    const onChain = new Set(events.map((e) => e.hash));
    for (const s of steps) assert.ok(onChain.has(s.payload.local_hash));
    assert.equal(steps[steps.length - 1].payload.local_seq, events[events.length - 1].seq);
  });

  test("an event that never went through the chain says so — null, not zero", () => {
    // The unknown-type branch and the mapped branch both have to hold this.
    const mapped = mapEventToStep({ type: "MissionCreated", payload: { goal: "typed by hand" } });
    assert.equal(mapped.payload.local_hash, null);
    assert.equal(mapped.payload.local_seq, null);

    const unknown = mapEventToStep({ type: "SomethingNobodyDeclared", payload: { x: 1 } });
    assert.equal(unknown.payload.local_hash, null);
    assert.equal(unknown.payload.local_seq, null);

    // Not `0`: a step at "position zero" is a claim about the chain. A short
    // hash is not a hash either.
    const bogus = mapEventToStep({ type: "MissionCreated", seq: 0, hash: "abc", payload: {} });
    assert.equal(bogus.payload.local_hash, null, "a malformed hash must not be forwarded as a citation");
    assert.equal(bogus.payload.local_seq, 0, "a real seq of 0 is still a number the ledger gave us");
  });
});

describe("the close carries the head, unchanged", () => {
  test("cloudClose posts exactly the head the snapshot carried", async () => {
    const head = {
      schema: "stwin.ledger.head.v1",
      hash: "a".repeat(64),
      seq: 24,
      chain_length: 24,
      chain_ok: true,
      chain_reason: null,
      keyed: true,
      head_hmac: "b".repeat(64),
      head_json_agrees: true,
    };
    const snapshot = {
      schema: "stwin.report.v1",
      passed: true,
      status: "completed",
      summary: "COMPLETE · VERIFIED",
      citations: { ledger_events: 24, last_seq: 24, local_head: head },
    };

    const res = await cloudClose("m-wire", { passed: true, status: "completed", runtime_snapshot: snapshot });
    assert.equal(res.ok, true, res.error);

    const close = seen.find((b) => b.action === "close");
    assert.ok(close, "harness failure — no close reached the server");
    assert.deepEqual(close.local_head, head,
      "the head the server received is not the head the snapshot carried");
    // One number, not two. If these ever differ, Mission Control has two heads
    // for one run and no way to say which the founder is reading.
    assert.deepEqual(close.runtime_snapshot.citations.local_head, close.local_head);
  });

  test("a locally-started completed close with no head is refused, not posted", async () => {
    const res = await cloudClose("m-old", {
      passed: true,
      status: "completed",
      runtime_snapshot: { schema: "stwin.report.v1", passed: true, citations: { ledger_events: 3, last_seq: 3 } },
    });
    assert.equal(res.ok, false);
    assert.equal(res.ledger_binding, "absent");
    assert.equal(seen.length, 0, "an unsigned completed close must not reach the server");
  });

  test("no snapshot invents no head — a failed close still names the absence", async () => {
    await cloudClose("m-bare", { passed: false, status: "failed" });
    const close = seen.find((b) => b.action === "close");
    assert.equal(close.local_head, null);
    assert.equal(localHeadFromSnapshot(null), null);
    assert.equal(localHeadFromSnapshot({ citations: { local_head: "not-an-object" } }), null);
  });
});

describe("VerificationVerdict is independent evidence", () => {
  test("a PASS verdict maps to kind verify with passed on the payload", () => {
    const step = mapEventToStep({
      type: "VerificationVerdict",
      seq: 4,
      hash: "ab".repeat(32),
      data: { verdict: "PASS", verifier: "independent-verifier", results: [] },
    });
    assert.equal(step.kind, "verify");
    assert.equal(step.payload.passed, true);
    assert.equal(step.payload.verdict, "PASS");
    assert.equal(step.payload.stwin_type, "VerificationVerdict");
  });
});

describe("across the process boundary", () => {
  test("the head morning posts is the head the real `stwin report --json` printed", { timeout: 120000 }, async () => {
    const { repo } = ledgerRepo("morning-head-e2e-");
    const snapshot = stwinReportSnapshot(repo);
    assert.ok(snapshot, "harness failure — `stwin report --json` produced nothing to post");

    const head = snapshot.citations?.local_head;
    assert.ok(head, "the real runtime printed a report with no ledger head");
    // Against the ledger on disk, not against a value this test computed.
    const events = readLocalEvents(repo);
    assert.equal(head.hash, events[events.length - 1].hash);
    assert.equal(head.chain_length, events.length);
    assert.equal(head.chain_ok, true);
    assert.equal(head.keyed, true, "the sidecar this mission wrote was signed; the report says otherwise");
    assert.equal(
      head.head_hmac,
      JSON.parse(readFileSync(join(repo, ".stwin", "head.json"), "utf8")).head_hmac,
    );

    await cloudClose("m-real", {
      passed: snapshot.passed,
      status: snapshot.status,
      runtime_snapshot: snapshot,
    });
    const close = seen.find((b) => b.action === "close");
    assert.deepEqual(close.local_head, head, "what reached the wire is not what the runtime printed");
  });
});
