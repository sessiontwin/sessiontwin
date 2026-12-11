/**
 * The product may not describe a posture it has never worked in.
 *
 * THE DECISION THIS PINS (BACKLOG § "needs-operator", option C, taken
 * 2026-08-22). Measured 2026-08-21: an isolated participant runs as a foreign
 * uid, cannot read the ledger HMAC key in the operator's 0700 home, and the
 * runtime correctly refuses to fall back to an unauthenticated ledger — so it
 * cannot perform a single governed effect, and the mission is ABANDONED.
 *
 * Until this decision, the module said the production default was isolation
 * and that `STWIN_ALLOW_SAME_UID_PARTICIPANT=1` was "CI/demo only". Both
 * halves misled: the "production" posture cannot do governed work at all, and
 * the "CI/demo" hatch is the only configuration in which this product has ever
 * done governed work end to end — including the live loop that closed on
 * 2026-08-21.
 *
 * What C changes is the CLAIM, not the behaviour. These tests hold both sides
 * of that: the honesty, and the fact that nothing was loosened to buy it.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { assertParticipantIsolation, isolationRequired } from "../../src/participant-isolate.js";

const SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "participant-isolate.js"),
  "utf8",
);

describe("the same-UID opt-in is not sold as a test convenience", () => {
  test("the misleading labels are gone", () => {
    /* Scoped to the LABELS, not the words: the module now explains why it
     * stopped calling the opt-in a demo hatch, and that explanation has to be
     * allowed to name the thing it retired. */
    assert.doesNotMatch(SRC, /CI\/demo only/);
    assert.doesNotMatch(SRC, /CI\/demo escape hatch/);
  });

  test("the module states the measured incompatibility in writing", () => {
    /* Comment prose wraps, so the claim is matched against the docstring with
     * its ` * ` continuations flattened — a test that forced the source to
     * keep a sentence on one line would be the test dictating formatting. */
    const prose = SRC.replace(/\n\s*\*\s?/g, " ");
    assert.match(prose, /cannot perform a SINGLE governed effect/i);
    assert.match(prose, /EACCES|cannot read/i);
    assert.match(prose, /ABANDONED/);
  });

  test("the refusal tells an operator what provisioning will and will not buy", () => {
    const refusal = assertParticipantIsolation({}, { preflightSudo: false, skipAutoDetect: true });
    assert.equal(refusal.ok, false, "still refuses");
    assert.match(refusal.reason, /isolation required/i, "and says so first");
    assert.match(
      refusal.reason,
      /no isolated participant can currently do governed work/i,
      "an operator who provisions on the strength of this message would hit EACCES and learn nothing",
    );
    assert.match(refusal.reason, /STWIN_ALLOW_SAME_UID_PARTICIPANT=1/, "and names the way out");
    /* The nested status note is what a caller renders when it wants the short
     * form; it must not contradict the reason above by calling the opt-in a
     * convenience. */
    assert.match(refusal.status.note, /cannot perform governed effects/i);
  });
});

describe("and nothing was loosened to buy that honesty", () => {
  test("isolation is still REQUIRED by default", () => {
    assert.equal(isolationRequired({}), true, "the default must stay fail-closed");
  });

  test("an unprovisioned machine still refuses rather than silently running same-UID", () => {
    const r = assertParticipantIsolation({}, { preflightSudo: false, skipAutoDetect: true });
    assert.equal(r.ok, false);
    assert.notEqual(r.status.status, "isolated");
    assert.equal(r.status.same_os_user, true);
    assert.equal(r.status.require, true, "still required — the message changed, the gate did not");
  });

  test("same-UID is still reached only by an explicit opt-in", () => {
    assert.equal(isolationRequired({ STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" }), false);
    assert.equal(isolationRequired({ STWIN_ALLOW_SAME_UID_PARTICIPANT: "0" }), true);
    assert.equal(isolationRequired({ STWIN_ALLOW_SAME_UID_PARTICIPANT: "" }), true);
    assert.equal(isolationRequired({ NODE_TEST_CONTEXT: "1" }), true,
      "the 2026-08-09 fix stands: a stray env var does not turn the boundary off");
  });

  test("the same-UID note still says what it costs", () => {
    const r = assertParticipantIsolation(
      { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" },
      { preflightSudo: false, skipAutoDetect: true },
    );
    assert.equal(r.ok, true, "the opt-in is accepted");
    assert.match(r.status.note, /readable by absolute path/i,
      "choosing the working posture must keep naming what it gives up");
  });
});

describe("the fix that keeps both properties is named, not implied", () => {
  test("option A is recorded with the module that would carry it", () => {
    assert.match(SRC, /participant-channel\.js/,
      "a decision to defer must say what it defers to, or it reads as a decision to stop");
  });
});
