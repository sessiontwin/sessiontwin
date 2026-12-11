/**
 * A `{passed:true}` nobody's ledger produced is not a close.
 *
 * The report function used to accept a three-field snapshot and write
 * `verifier: "cli://local"`. Company OS then rendered that as verified. This
 * file is the node half of the bind: the real `readCloseHead` /
 * `completedCloseBindingError`, plus a scan that the close handler actually
 * calls them. The Deno half is `test/harness/auth-run.js` (forged snapshot
 * refused; honest close `ledger_binding: "bound"`).
 *
 * OPEN, not verified: a locally-started CLI mission (not machine_queue) may
 * still close without a head. That path is recorded UNBOUND. It is not
 * refused here, and it must not be described as verified.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  readCloseHead,
  completedCloseBindingError,
  ledgerBindingResult,
  stripClientBinding,
  LEDGER_BINDING_CHECK_ID,
} from "../base44/shared/ledger-binding.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY_SRC = readFileSync(join(ROOT, "base44/functions/report/entry.js"), "utf8");
const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const ENTRY = code(ENTRY_SRC);
const CLOSE = ENTRY.slice(
  ENTRY.indexOf('if (action === "close")'),
  ENTRY.indexOf('return Response.json({ error: "unknown action"'),
);

const HASH = "ab".repeat(32);
const head = (seq, extra = {}) => ({
  hash: HASH,
  seq,
  chain_length: seq,
  chain_ok: true,
  ...extra,
});

function decide(body, { status = "completed", machineQueue = true } = {}) {
  const headRead = readCloseHead(body);
  return { headRead, error: completedCloseBindingError({ status, machineQueue, headRead }) };
}

describe("a forged snapshot without a matching head is not a close", () => {
  it("the close handler is pointed at, and it calls the bind", () => {
    assert.ok(CLOSE.length > 400, "the close action moved — re-point this scan before trusting it");
    assert.match(CLOSE, /readCloseHead\(/);
    assert.match(CLOSE, /completedCloseBindingError\(/);
    assert.match(CLOSE, /machineQueue:\s*isMachineQueueMission\(mission\)/);
  });

  it("unsigned {passed:true} on machine_queue is refused", () => {
    const { error, headRead } = decide({
      passed: true,
      status: "completed",
      runtime_snapshot: { schema: "stwin.report.v1", passed: true, status: "completed" },
    });
    assert.equal(headRead.state, "absent");
    assert.equal(error?.ledger_binding, "absent");
    assert.match(error.error, /ledger head required/);
  });

  it("a snapshot that does not cite the head beside it is refused", () => {
    const { error, headRead } = decide({
      passed: true,
      status: "completed",
      local_head: head(4),
      runtime_snapshot: {
        schema: "stwin.report.v1",
        passed: true,
        status: "completed",
        citations: { ledger_events: 4 },
      },
    });
    assert.equal(headRead.state, "invalid");
    assert.equal(error?.ledger_binding, "invalid");
    assert.match(headRead.reason, /does not cite/);
  });

  it("two different heads on one close are refused", () => {
    const { error, headRead } = decide({
      passed: true,
      local_head: head(3),
      runtime_snapshot: {
        schema: "stwin.report.v1",
        passed: true,
        citations: { ledger_events: 12, local_head: head(12) },
      },
    });
    assert.equal(headRead.state, "invalid");
    assert.equal(error?.ledger_binding, "invalid");
    assert.match(headRead.reason, /two different ledger heads/);
  });

  it("snapshot counts that disagree with the head are refused", () => {
    const { error, headRead } = decide({
      runtime_snapshot: {
        schema: "stwin.report.v1",
        passed: true,
        citations: { ledger_events: 99, last_seq: 99, local_head: head(4) },
      },
    });
    assert.equal(headRead.state, "invalid");
    assert.equal(error?.ledger_binding, "invalid");
    assert.match(headRead.reason, /ledger_events/);
  });

  it("a chain the runtime did not verify is not bound", () => {
    const { error, headRead } = decide({
      runtime_snapshot: {
        schema: "stwin.report.v1",
        passed: true,
        citations: { local_head: head(4, { chain_ok: false, chain_reason: "tampered" }) },
      },
    });
    assert.equal(headRead.state, "invalid");
    assert.equal(error?.ledger_binding, "invalid");
    assert.match(headRead.reason, /chain_ok is false/);
  });

  it("honest close — matching snapshot head and hoist — is bound and accepted", () => {
    const h = head(12);
    const { error, headRead } = decide({
      passed: true,
      status: "completed",
      local_head: h,
      runtime_snapshot: {
        schema: "stwin.report.v1",
        passed: true,
        status: "completed",
        citations: { ledger_events: 12, last_seq: 12, local_head: h },
      },
    });
    assert.equal(headRead.state, "bound");
    assert.equal(error, null);
    assert.equal(ledgerBindingResult(headRead).passed, true);
    assert.match(ledgerBindingResult(headRead).actual, new RegExp(h.hash));
  });

  it("OPEN: a locally-started CLI close without a head is unbound, not refused", () => {
    const { error, headRead } = decide({
      passed: true,
      status: "completed",
      runtime_snapshot: { schema: "stwin.report.v1", passed: true },
    }, { machineQueue: false });
    assert.equal(headRead.state, "absent");
    assert.equal(error, null, "local-start without a head must stay OPEN, not 400");
    assert.equal(ledgerBindingResult(headRead).passed, false);
    assert.match(ledgerBindingResult(headRead).actual, /UNBOUND/);
  });

  it("a client cannot mint the binding check", () => {
    const stripped = stripClientBinding([
      { id: LEDGER_BINDING_CHECK_ID, passed: true, actual: "forged" },
      { id: "local-done", passed: true },
    ]);
    assert.deepEqual(stripped.map((r) => r.id), ["local-done"]);
  });

  it("mutation: dropping completedCloseBindingError from close re-opens the hole", () => {
    const mutated = CLOSE.replace(/completedCloseBindingError\(/g, "/* mutated */ (");
    assert.equal(
      /completedCloseBindingError\(/.test(mutated),
      false,
      "the mutation did not remove the call — this test is no longer pointed at it",
    );
    assert.match(
      CLOSE,
      /completedCloseBindingError\(/,
      "the live close handler must still call completedCloseBindingError —"
        + " without that call, unsigned {passed:true} is verified again",
    );
  });

  it("mutation: dropping the machineQueue flag accepts a forged machine_queue close", () => {
    const h = readCloseHead({
      runtime_snapshot: { schema: "stwin.report.v1", passed: true },
    });
    const live = completedCloseBindingError({ status: "completed", machineQueue: true, headRead: h });
    const mutated = completedCloseBindingError({ status: "completed", machineQueue: false, headRead: h });
    assert.ok(live, "live policy must refuse a machine_queue close with no head");
    assert.equal(mutated, null, "control: the OPEN local-start path is the mutated shape");
  });
});
