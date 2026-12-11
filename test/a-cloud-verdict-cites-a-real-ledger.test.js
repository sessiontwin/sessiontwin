/**
 * A cloud verdict cites a real ledger.
 *
 * THE DEFECT (audited 2026-08-10). Server-side scrutiny of a completion was a
 * shape check plus "the snapshot does not say passed:false":
 *
 *     snap && typeof snap === "object" && (snap.schema || snap.passed !== undefined || snap.status)
 *
 * `{"schema":"stwin.report.v1","passed":true,"status":"completed"}` satisfies
 * both. `Verdict.create` then wrote `passed: true, verifier: "cli://local"`,
 * which the Company OS renders as verified. The 2026-08-09 production runs are
 * real, and nothing in the protocol distinguished them from that string. Every
 * "verified" in the product was a claim by a holder of the workspace token.
 *
 * The binding hook was already here — `body.local_head`, read at the `start`
 * action — and no client anywhere sent it. Mechanism built, never connected:
 * this repository's stated defect class.
 *
 * THE DISTINGUISHING OBSERVABLE. For a completion posted with no ledger head:
 *
 *     machine_queue      broken:  200, a Verdict with passed:true
 *                        healthy: 400 `ledger_binding: "absent"`, NO Verdict
 *                                 row, and the mission still running
 *     locally started    broken:  a Verdict indistinguishable from a bound one
 *                        healthy: a Verdict whose first `results` row is
 *                                 `{id:"ledger-binding", passed:false}` and
 *                                 whose close step says UNBOUND
 *
 * Asserting only "the close succeeded" cannot tell these apart — the close
 * succeeded in the broken build too, which is the whole finding.
 *
 * WHAT THIS PROVES: a verdict now names a chain — head hash, sequence, length,
 * and the reporting runtime's own re-hash of it. A fabricated completion has to
 * fabricate a chain, and that chain is recorded and can be disagreed with later.
 * WHAT IT DOES NOT PROVE: that the reporting machine is honest. Everything in
 * the head was computed there. This is binding, not remote attestation.
 *
 * HOW IT RUNS. `base44/functions/report/entry.js` is a Deno function: it imports
 * `npm:@base44/sdk` and calls `Deno.serve`. This loads the REAL file, unedited,
 * with the sdk specifier pointed at the harness fake and `Deno` shimmed — the
 * same trick `test/harness/run.js` uses, minus Deno. Nothing in the product is
 * branched for testing, so a guard here is a guard over the deployed bytes.
 */
import { it, before } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as fake from "./harness/base44-fake.js";
import { hashCliToken } from "../base44/functions/report/shared/cli-token.js";
import { digestClaimToken } from "../base44/functions/report/shared/machine-claim.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TOKEN = "stwin_ledger_binding_test";

/** Load the real function under node: real source, fake sdk, shimmed Deno. */
async function loadReportHandler(source = readFileSync(join(ROOT, "base44/functions/report/entry.js"), "utf8")) {
  const fakeUrl = pathToFileURL(join(ROOT, "test/harness/base44-fake.js")).href;
  const sharedUrl = pathToFileURL(join(ROOT, "base44/functions/report/shared/")).href;
  const rewritten = source
    .replace('"npm:@base44/sdk"', JSON.stringify(fakeUrl))
    .replaceAll('"./shared/', `"${sharedUrl}`);
  assert.ok(!rewritten.includes("npm:@base44/sdk"), "harness failure — the sdk specifier survived");

  // A signing key for `appendStep`, and the Deno surface the shared modules read.
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = JSON.stringify(await crypto.subtle.exportKey("jwk", key.privateKey));
  let captured = null;
  globalThis.Deno = {
    serve: (h) => { captured = h; return { finished: Promise.resolve() }; },
    env: { get: (k) => (k === "STWIN_SIGNING_JWK" ? jwk : undefined) },
  };
  await import(`data:text/javascript;base64,${Buffer.from(rewritten, "utf8").toString("base64")}`);
  assert.ok(captured, "harness failure — the report function never called Deno.serve");
  return captured;
}

let handler;
let sr;
let workspaceId;

before(async () => {
  handler = await loadReportHandler();
  sr = fake.createClient().asServiceRole;
  const ws = await sr.entities.Workspace.create({
    name: "Binding workspace",
    slug: "binding",
    owner_email: "founder@example.com",
    member_emails: ["founder@example.com"],
    plan: "pro",
    cli_token_hash: await hashCliToken(TOKEN),
  });
  workspaceId = ws.id;
});

/** POST to the real handler with the linked CLI token. */
async function post(body) {
  const res = await handler(new Request("http://fn/report", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
}

const CLAIM = "morning:claim:secret";

/** A running CLI mission. `queued` gives it the machine_queue lease shape. */
async function mission({ queued = true } = {}) {
  return sr.entities.Mission.create({
    goal: "bind the verdict to the ledger",
    status: "running",
    source: "cli",
    ...(queued ? { kind: "machine_queue" } : {}),
    owner_email: "founder@example.com",
    workspace_id: workspaceId,
    workspace_member_emails: ["founder@example.com"],
    attempts: 0,
    leased_at: new Date().toISOString(),
    lease_holder: await digestClaimToken(CLAIM),
  });
}

/** The head a real `stwin report --json` emits (stwin.ledger.head.v1). */
function head(over = {}) {
  return {
    schema: "stwin.ledger.head.v1",
    hash: "3f".repeat(32),
    seq: 24,
    chain_length: 24,
    chain_ok: true,
    chain_reason: null,
    keyed: true,
    head_hmac: "ab".repeat(32),
    head_json_agrees: true,
    ...over,
  };
}

function snapshot({ local_head = head(), ...over } = {}) {
  return {
    schema: "stwin.report.v1",
    passed: true,
    status: "completed",
    summary: "COMPLETE · VERIFIED",
    citations: { ledger_events: 24, last_seq: 24, ...(local_head ? { local_head } : {}) },
    ...over,
  };
}

const verdictsFor = (id) => fake.dump("Verdict").filter((v) => v.mission_id === id);
const stepsFor = (id) => fake.dump("Step").filter((s) => s.mission_id === id);
const bindingRow = (v) => v.results.find((r) => r.id === "ledger-binding");

describe("a completion that cites no ledger head", () => {
  it("is REFUSED on a machine_queue mission — the fabricated report, executed", async () => {
    const m = await mission();
    // The exact body from the audit: a snapshot that passes every shape check
    // the function used to have, and cites nothing.
    const res = await post({
      action: "close",
      mission_id: m.id,
      claim_token: CLAIM,
      passed: true,
      status: "completed",
      runtime_snapshot: { schema: "stwin.report.v1", passed: true, status: "completed" },
    });

    assert.equal(res.status, 400, `expected a refusal, got ${res.status} ${JSON.stringify(res.body)}`);
    assert.equal(res.body.ledger_binding, "absent");
    assert.match(res.body.error, /local ledger head required/);
    assert.equal(verdictsFor(m.id).length, 0, "a refused close must mint no Verdict at all");

    const after = await sr.entities.Mission.get(m.id);
    assert.equal(after.status, "running", "a refused close must not close the mission");
    assert.ok(after.lease_holder, "a refused close must not drop the lease");
  });

  it("is recorded UNBOUND on a locally started mission, and says so on the row", async () => {
    // Backwards compatibility, deliberately: rows and running machines predate
    // the binding, and turning a real completion into a 400 would destroy
    // evidence to punish an old version. It is accepted and marked, never
    // silently accepted.
    const m = await mission({ queued: false });
    const res = await post({
      action: "close",
      mission_id: m.id,
      passed: true,
      status: "completed",
      runtime_snapshot: { schema: "stwin.report.v1", passed: true, status: "completed" },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.ledger_binding, "absent");

    const [v] = verdictsFor(m.id);
    assert.ok(v, "the close was accepted, so there must be a verdict");
    const binding = bindingRow(v);
    assert.ok(binding, "an unbound verdict must still carry the binding check — silence is the defect");
    assert.equal(binding.passed, false);
    assert.match(binding.actual, /^UNBOUND/);

    const closeStep = stepsFor(m.id).find((s) => s.payload?.verdict_id === v.id);
    assert.equal(closeStep.payload.ledger_binding, "absent");
    assert.equal(closeStep.payload.local_head, null, "no head means null, never a zeroed head");
    assert.match(closeStep.title, /UNBOUND/,
      "an unbound completion must not render with the same title as a bound one");
    assert.doesNotMatch(closeStep.title, /Verified/i,
      "an UNBOUND close is OPEN, not verified");
    assert.match(closeStep.title, /OPEN/);
  });

  it("a client cannot post its own ledger-binding row", async () => {
    const m = await mission({ queued: false });
    await post({
      action: "close",
      mission_id: m.id,
      passed: true,
      status: "completed",
      runtime_snapshot: { schema: "stwin.report.v1", passed: true },
      results: [
        { id: "ledger-binding", passed: true, detail: "trust me" },
        { id: "unittest", passed: true, detail: "24/24" },
      ],
    });
    const [v] = verdictsFor(m.id);
    const rows = v.results.filter((r) => r.id === "ledger-binding");
    assert.equal(rows.length, 1, "the server's binding row is the only one");
    assert.equal(rows[0].passed, false, "a caller cannot vouch for its own binding");
    assert.ok(v.results.some((r) => r.id === "unittest"), "the caller's other results still stand");
  });
});

describe("a completion that cites a head", () => {
  it("binds the verdict to the chain, and records the head verbatim", async () => {
    const m = await mission();
    const snap = snapshot();
    const res = await post({
      action: "close",
      mission_id: m.id,
      claim_token: CLAIM,
      passed: true,
      status: "completed",
      summary: "COMPLETE · VERIFIED",
      runtime_snapshot: snap,
      local_head: snap.citations.local_head,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.ledger_binding, "bound");

    const [v] = verdictsFor(m.id);
    const binding = bindingRow(v);
    assert.equal(binding.passed, true);
    assert.ok(binding.actual.startsWith(head().hash),
      `the verdict cites "${binding.actual}" — not the head that was posted`);
    assert.match(binding.actual, /seq 24 · 24 events · keyed head/);

    const closeStep = stepsFor(m.id).find((s) => s.payload?.verdict_id === v.id);
    assert.equal(closeStep.payload.ledger_binding, "bound");
    assert.deepEqual(closeStep.payload.local_head, head(),
      "the head on the row must be the head on the wire, byte for byte");

    const snapStep = stepsFor(m.id).find((s) => s.payload?.runtime_snapshot);
    assert.deepEqual(snapStep.payload.local_head, head());
    // One head, one number: the hoisted copy and the copy inside the evidence
    // blob are the same object, so no surface can read a different one.
    assert.deepEqual(snapStep.payload.runtime_snapshot.citations.local_head, snapStep.payload.local_head);
  });

  it("an unkeyed head is bound, and is not described as keyed", async () => {
    const m = await mission();
    const snap = snapshot({ local_head: head({ keyed: false, head_hmac: null }) });
    const res = await post({
      action: "close", mission_id: m.id, claim_token: CLAIM,
      passed: true, status: "completed", runtime_snapshot: snap,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.match(bindingRow(verdictsFor(m.id)[0]).actual, /unkeyed head/);
  });

  it("a head nobody checked is not a head that passed", async () => {
    // `chain_ok` missing is a runtime that never verified the chain it cites.
    // Unknown is not verified.
    const m = await mission();
    const res = await post({
      action: "close", mission_id: m.id, claim_token: CLAIM,
      passed: true, status: "completed",
      runtime_snapshot: snapshot({ local_head: head({ chain_ok: undefined }) }),
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.ledger_binding, "invalid");
    assert.match(res.body.error, /chain_ok is not true/);
  });
});

describe("a head that contradicts itself is refused, not tolerated", () => {
  const cases = [
    ["a hash that is not a chain hash", head({ hash: "deadbeef" }), /not a 64-character/],
    ["a sequence that is not a sequence", head({ seq: "24" }), /seq is not a ledger sequence/],
    ["a chain the runtime says broke", head({ chain_ok: false, chain_reason: "payload tampered at seq 3" }), /chain_ok is false \(payload tampered at seq 3\)/],
    ["a head whose seq and length describe different chains", head({ chain_length: 9 }), /describe different chains/],
  ];
  for (const [name, bad, expected] of cases) {
    it(name, async () => {
      const m = await mission();
      const res = await post({
        action: "close", mission_id: m.id, claim_token: CLAIM,
        passed: true, status: "completed", runtime_snapshot: snapshot({ local_head: bad }),
      });
      assert.equal(res.status, 400, `expected a refusal, got ${res.status} ${JSON.stringify(res.body)}`);
      assert.equal(res.body.ledger_binding, "invalid");
      assert.match(res.body.error, expected);
      assert.equal(verdictsFor(m.id).length, 0);
    });
  }

  it("two heads in one close is a refusal, not a preference", async () => {
    // The failure this prevents is subtler than a forgery: two copies of one
    // number that can drift, and a reader with no way to say which one the
    // founder is looking at.
    const m = await mission();
    const res = await post({
      action: "close", mission_id: m.id, claim_token: CLAIM,
      passed: true, status: "completed",
      runtime_snapshot: snapshot(),
      local_head: head({ hash: "11".repeat(32) }),
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /two different ledger heads/);
    assert.equal(verdictsFor(m.id).length, 0);
  });

  it("a locally started mission is refused too when its head is a contradiction", async () => {
    // Absent is tolerated (an old runtime); invalid never is — an old runtime
    // sends nothing, so a broken head is a producer or a forgery, either way a
    // finding rather than a default.
    const m = await mission({ queued: false });
    const res = await post({
      action: "close", mission_id: m.id,
      passed: true, status: "completed",
      runtime_snapshot: snapshot({ local_head: head({ chain_length: 3 }) }),
    });
    assert.equal(res.status, 400);
    assert.equal(verdictsFor(m.id).length, 0);
  });
});

describe("the refusals that were already here still refuse", () => {
  it("machine_queue completed with no runtime_snapshot at all", async () => {
    const m = await mission();
    const res = await post({
      action: "close", mission_id: m.id, claim_token: CLAIM, passed: true, status: "completed",
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /runtime_snapshot required/,
      "the older refusal must still be the one that fires — the binding is added, not substituted");
  });

  it("a snapshot that reports failure cannot close as completed, head or no head", async () => {
    const m = await mission();
    const res = await post({
      action: "close", mission_id: m.id, claim_token: CLAIM, passed: true, status: "completed",
      runtime_snapshot: snapshot({ passed: false }),
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /runtime_snapshot\.passed is false/);
  });

  it("a failed close needs no head — a run that did not pass claims nothing", async () => {
    const m = await mission();
    const res = await post({
      action: "close", mission_id: m.id, claim_token: CLAIM, passed: false, status: "failed",
      runtime_snapshot: { schema: "stwin.report.v1", passed: false, status: "failed" },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const [v] = verdictsFor(m.id);
    assert.equal(v.passed, false);
    assert.equal(bindingRow(v).passed, false, "and it still says the verdict is not bound");
  });
});

describe("the repair path carries the same binding", () => {
  it("a verdict minted for a terminal-without-verdict mission is bound or says it is not", async () => {
    const m = await sr.entities.Mission.create({
      goal: "closed before the verdict landed",
      status: "completed",
      source: "cli",
      owner_email: "founder@example.com",
      workspace_id: workspaceId,
      workspace_member_emails: ["founder@example.com"],
      attempts: 0,
    });
    const res = await post({
      action: "close", mission_id: m.id, passed: true, status: "completed",
      runtime_snapshot: snapshot(),
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.repaired, true, "harness failure — this was meant to exercise the repair path");
    assert.equal(res.body.ledger_binding, "bound");
    const binding = bindingRow(verdictsFor(m.id)[0]);
    assert.equal(binding.passed, true);
    assert.ok(binding.actual.startsWith(head().hash));
  });
});
