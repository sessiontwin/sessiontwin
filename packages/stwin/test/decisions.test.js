// Approvals are the most expensive thing a night can contain. Every test here
// is a way a mission could otherwise have stopped at 3am and waited for someone
// who was asleep.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import { matches } from "../src/policy.js";
import { queue, resolve, pending, applyDefaults, nextDeadlineMs, coveredBy, envelopeId, decisionId, receipt } from "../src/decisions.js";
import { scratch } from "./helpers/scratch.js";

const tmp = () => scratch("stwin-dec-");
const iso = (ms) => new Date(Date.now() + ms).toISOString();

describe("envelopes — the question that is never asked", () => {
  const deployStaging = { kind: "deploy", target: { env: "staging" }, reversibility: "COMPENSABLE" };
  const env = (over = {}) => ({
    id: "env_1", covers: { kind: { eq: "deploy" }, "target.env": { eq: "staging" } },
    expiresAt: iso(3600e3), uses: 0, revoked: false, ...over,
  });

  test("a matching effect inside a live envelope needs no approval", () => {
    assert.equal(coveredBy(env(), deployStaging, Date.now(), matches), true);
  });

  test("an envelope does not leak to a neighbouring environment", () => {
    assert.equal(coveredBy(env(), { kind: "deploy", target: { env: "production" } }, Date.now(), matches), false);
  });

  test("an expired envelope covers nothing", () => {
    assert.equal(coveredBy(env({ expiresAt: iso(-1000) }), deployStaging, Date.now(), matches), false);
  });

  test("a revoked envelope covers nothing, even before it expires", () => {
    assert.equal(coveredBy(env({ revoked: true }), deployStaging, Date.now(), matches), false);
  });

  test("a use cap is a cap — the run after the last one is not covered", () => {
    assert.equal(coveredBy(env({ maxUses: 2, uses: 1 }), deployStaging, Date.now(), matches), true);
    assert.equal(coveredBy(env({ maxUses: 2, uses: 2 }), deployStaging, Date.now(), matches), false);
  });

  test("envelope ids are content-addressed, so the same grant is the same id", () => {
    const c = { kind: { eq: "deploy" } }, e = iso(1000);
    assert.equal(envelopeId(c, e), envelopeId(c, e));
    assert.notEqual(envelopeId(c, e), envelopeId({ kind: { eq: "delete" } }, e));
  });

  test("uses and revocation are derived from the ledger, not tracked separately", () => {
    const log = new Log(tmp());
    log.append("PreauthorizationIssued", { id: "env_1", covers: { kind: { eq: "deploy" } }, expiresAt: iso(3600e3), maxUses: 3 });
    log.append("PreauthorizationUsed", { id: "env_1", effectId: "ef_a" });
    log.append("PreauthorizationUsed", { id: "env_1", effectId: "ef_b" });
    let s = fold(log.read());
    assert.equal(s.envelopes.get("env_1").uses, 2);
    log.append("PreauthorizationRevoked", { id: "env_1" });
    assert.equal(fold(log.read()).envelopes.get("env_1").revoked, true);
  });
});

describe("queued decisions — silence is a decision, and it is recorded as one", () => {
  test("a decision without a default is refused at the point of queueing", () => {
    const log = new Log(tmp());
    assert.throws(() => queue(log, { effectId: "ef_1", question: "?", deadlineMs: 1000 }), /must declare a default/);
  });

  test("a decision without a deadline is refused — that is what hangs until morning", () => {
    const log = new Log(tmp());
    assert.throws(() => queue(log, { effectId: "ef_1", question: "?", byDefault: "deny" }), /must declare a deadline/);
  });

  test("a queued decision appears as pending and carries its default", () => {
    const log = new Log(tmp());
    queue(log, { effectId: "ef_1", question: "delete prod?", byDefault: "deny", deadlineMs: 60_000 });
    const p = pending(fold(log.read()));
    assert.equal(p.length, 1);
    assert.equal(p[0].byDefault, "deny");
  });

  test("a human answer resolves it, and who answered is recorded", () => {
    const log = new Log(tmp());
    const { id } = queue(log, { effectId: "ef_1", question: "q", byDefault: "deny", deadlineMs: 60_000 });
    resolve(log, id, { choice: "approve", author: "alice", rationale: "checked the diff" });
    const s = fold(log.read());
    assert.equal(pending(s).length, 0);
    assert.equal(s.decisions_resolved[0].author, "alice");
    assert.equal(s.decisions_resolved[0].choice, "approve");
  });

  test("an unanswered decision resolves to its default at the deadline, attributed to `default`", () => {
    const log = new Log(tmp());
    queue(log, { effectId: "ef_1", question: "q", byDefault: "deny", deadlineMs: -1 }); // already due
    const applied = applyDefaults(log, fold(log.read()));
    assert.equal(applied.length, 1);
    const s = fold(log.read());
    assert.equal(pending(s).length, 0);
    assert.equal(s.decisions_resolved[0].author, "default");
    assert.equal(s.decisions_resolved[0].choice, "deny");
  });

  test("a decision that is not yet due is left alone", () => {
    const log = new Log(tmp());
    queue(log, { effectId: "ef_1", question: "q", byDefault: "deny", deadlineMs: 60_000 });
    assert.equal(applyDefaults(log, fold(log.read())).length, 0);
    assert.equal(pending(fold(log.read())).length, 1);
  });

  test("pending decisions come back soonest-deadline-first", () => {
    const log = new Log(tmp());
    queue(log, { effectId: "ef_late", question: "late", byDefault: "deny", deadlineMs: 90_000 });
    queue(log, { effectId: "ef_soon", question: "soon", byDefault: "deny", deadlineMs: 10_000 });
    assert.equal(pending(fold(log.read()))[0].question, "soon");
  });

  test("the supervisor can tell how long it may wait", () => {
    const log = new Log(tmp());
    assert.equal(nextDeadlineMs(fold(log.read())), null);
    queue(log, { effectId: "ef_1", question: "q", byDefault: "deny", deadlineMs: 30_000 });
    const ms = nextDeadlineMs(fold(log.read()));
    assert.ok(ms > 25_000 && ms <= 30_000);
  });

  test("decision ids are stable for the same question about the same effect", () => {
    assert.equal(decisionId("ef_1", "q"), decisionId("ef_1", "q"));
    assert.notEqual(decisionId("ef_1", "q"), decisionId("ef_2", "q"));
  });
});

describe("receipts — turning a 3am block into a 7am review", () => {
  test("a receipt records how to undo the thing and until when", () => {
    const log = new Log(tmp());
    const r = receipt(log, { id: "ef_1", kind: "deploy", target: { env: "staging" }, compensate: { type: "rollback" } }, 3600e3);
    assert.ok(new Date(r.revocableUntil) > new Date());
    const s = fold(log.read());
    assert.equal(s.receipts.length, 1);
    assert.deepEqual(s.receipts[0].compensate, { type: "rollback" });
  });

  test("a receipt without a compensation handle still records that fact rather than pretending", () => {
    const log = new Log(tmp());
    receipt(log, { id: "ef_1", kind: "email.send", target: {} }, 1000);
    assert.equal(fold(log.read()).receipts[0].compensate, null);
  });
});
