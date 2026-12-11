/**
 * A PARTICIPANT ASKS. IT DOES NOT COMMAND.
 *
 * Measured 2026-08-16 on a live mission: under `--isolate user` the PreToolUse
 * hook runs as `stwin-agent`, the ledger HMAC key is in the founder's
 * ~/.stwin/keys at 0700, and so `stwin status` exited 1 with EACCES and EVERY
 * tool call was refused. The refusal was right — a control plane that cannot be
 * asked has not said yes — but the participant had no way to ask.
 *
 * The channel exists so it can ask. Which makes it a privilege boundary from an
 * untrusted process to the one process holding the key, and the danger is not
 * that it breaks — it is that it quietly becomes a general stwin RPC. A worker
 * that can name any verb names `effect resolve` and authorises its own effect:
 * the worker becomes the governor, through a hole opened for its convenience
 * (THE-COMPANY.md §19).
 *
 * These tests are mostly about what the channel REFUSES.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  CHANNEL_VERSION,
  PARTICIPANT_VERBS,
  isParticipantVerb,
  encodeRequest,
  decodeRequest,
  encodeResponse,
  decodeResponse,
  argvFor,
  REFUSED,
  MAX_REQUEST_BYTES,
} from "../src/participant-channel.js";

const propose = (spec = { kind: "write", path: "docs/x.md" }) =>
  encodeRequest({ id: "r1", verb: "propose", spec });

describe("the allowlist is the security property", () => {
  it("HARNESS — the two legitimate verbs actually work", () => {
    // Rule 5: if nothing were accepted, every refusal below would pass for the
    // wrong reason.
    assert.equal(decodeRequest(encodeRequest({ id: "r0", verb: "status" })).ok, true);
    assert.equal(decodeRequest(propose()).ok, true);
    assert.deepEqual([...PARTICIPANT_VERBS].sort(), ["propose", "status"]);
  });

  it("THE ESCALATION: a worker cannot reach any verb that AUTHORISES", () => {
    // Each of these would let the participant approve its own work.
    for (const verb of [
      "resolve", "effect resolve", "approve", "settle", "close", "verdict",
      "start", "abort", "log", "key", "init", "hooks", "run",
    ]) {
      const r = decodeRequest(encodeRequest({ id: "x", verb }));
      assert.equal(r.ok, false, `the channel accepted "${verb}"`);
      assert.equal(r.reason, REFUSED.FORBIDDEN_VERB, verb);
    }
  });

  it("the allowlist is closed — a new CLI verb is refused until added here", () => {
    assert.equal(isParticipantVerb("some-future-verb"), false);
    assert.equal(isParticipantVerb(""), false);
    assert.equal(isParticipantVerb(null), false);
    assert.equal(isParticipantVerb(["status"]), false);
    assert.equal(isParticipantVerb({ verb: "status" }), false);
  });

  it("the participant never contributes an argv WORD", () => {
    // It names an intention; the supervisor decides the command. A spec that
    // tries to smuggle flags lands inside one JSON argument, never as argv.
    const hostile = { kind: "write", path: "x", extra: "--force; rm -rf /" };
    const req = decodeRequest(encodeRequest({ id: "r", verb: "propose", spec: hostile }));
    assert.equal(req.ok, true);
    const argv = argvFor(req.request);
    assert.deepEqual(argv.slice(0, 2), ["effect", "propose"]);
    assert.equal(argv.length, 3, "the spec must be exactly one argv word");
    assert.equal(JSON.parse(argv[2]).extra, hostile.extra);
    assert.deepEqual(argvFor({ verb: "status" }), ["status"]);
    assert.equal(argvFor({ verb: "resolve" }), null);
    assert.equal(argvFor(null), null);
  });
});

describe("a malformed peer is answered, never obeyed and never fatal", () => {
  it("refuses junk without throwing", () => {
    for (const bad of ["", "not json", "[]", "null", "3", '{"v":1}']) {
      const r = decodeRequest(bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.ok(r.reason, "a refusal must name a reason");
    }
  });

  it("refuses a version it does not know, rather than guessing", () => {
    const r = decodeRequest(JSON.stringify({ v: CHANNEL_VERSION + 1, verb: "status" }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, REFUSED.BAD_VERSION);
  });

  it("refuses a propose with no usable spec", () => {
    for (const spec of [null, undefined, "write", 42, [], {}, { kind: "" }, { kind: "   " }]) {
      const r = decodeRequest(JSON.stringify({ v: CHANNEL_VERSION, id: "r", verb: "propose", spec }));
      assert.equal(r.ok, false, JSON.stringify(spec));
      assert.equal(r.reason, REFUSED.BAD_SPEC, JSON.stringify(spec));
    }
  });

  it("refuses an oversized request unread — the keyholder must not fall over", () => {
    const huge = JSON.stringify({ v: CHANNEL_VERSION, verb: "propose", spec: { kind: "w", pad: "x".repeat(MAX_REQUEST_BYTES) } });
    const r = decodeRequest(huge);
    assert.equal(r.ok, false);
    assert.equal(r.reason, REFUSED.TOO_LARGE);
  });
});

describe("an answer that cannot be understood is a refusal", () => {
  it("HARNESS — a real answer round-trips", () => {
    const r = decodeResponse(encodeResponse({ id: "r1", status: 0, stdout: "ok" }));
    assert.equal(r.ok, true);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "ok");
  });

  it("THE DIRECTION THAT MATTERS: garbage never decodes to success", () => {
    /* This is what decides whether a tool call runs. A caller that forgets to
     * check `ok` must still fail closed, so `status` is non-zero on every
     * unreadable answer — never 0, which the hook reads as "authorised". */
    for (const bad of ["", "not json", "[]", "null", '{"v":1}', '{"v":2,"status":0}', '{"v":1,"status":"0"}']) {
      const r = decodeResponse(bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.notEqual(r.status, 0, `an unreadable answer decoded to SUCCESS: ${JSON.stringify(bad)}`);
    }
  });

  it("a refusal explains itself", () => {
    assert.match(decodeResponse("nope").stderr, /not JSON/i);
  });

  it("a non-zero status from the supervisor is passed through intact", () => {
    // The hook distinguishes exit 3 (policy blocked) from 4 and from 8.
    for (const status of [1, 2, 3, 4, 8]) {
      const r = decodeResponse(encodeResponse({ status, stderr: "blocked" }));
      assert.equal(r.ok, true);
      assert.equal(r.status, status);
    }
  });
});
