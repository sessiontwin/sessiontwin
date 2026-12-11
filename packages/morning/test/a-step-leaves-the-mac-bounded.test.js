/**
 * A STEP LEAVES THIS MACHINE BOUNDED, AND SAYS SO WHEN IT WAS CUT (B7).
 *
 * `cloudSteps` is the one door every step this client writes goes through
 * (`lib/run.js` ×3, `lib/fleet.js`). Nothing bounded a step's `payload` on
 * either side until 2026-09-27. `lib/step-bounds.js` is the client half of the
 * cap; the cloud half, the measurement behind the numbers and the schema of
 * what a step may carry are in
 * `sessiontwin/supabase/functions/_shared/step-bounds.ts`.
 *
 * Executed, not read: the bound is run on real-shaped steps and on the wire
 * body `cloudSteps` actually hands to `fetch`.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  STEP_DETAIL_MAX_BYTES,
  STEP_PAYLOAD_MAX_BYTES,
  boundStepDetail,
  boundStepPayload,
  boundStep,
  utf8Bytes,
} from "../lib/step-bounds.js";

const ROOT = dirname(fileURLToPath(import.meta.url));

const payloadBytes = (p) => utf8Bytes(JSON.stringify(p));
/** A payload whose JSON is exactly `n` bytes: {"x":"aaa…"} is 8 bytes of frame. */
const payloadOf = (n) => ({ x: "a".repeat(n - 8) });

describe("the caps are the numbers the cloud enforces", () => {
  it("20,000 bytes of detail, 32 KiB of payload JSON", () => {
    assert.equal(STEP_DETAIL_MAX_BYTES, 20_000);
    assert.equal(STEP_PAYLOAD_MAX_BYTES, 32_768);
  });
});

describe("detail: at the cap untouched, one byte over cut WITH a marker", () => {
  it("exactly at the cap passes through unchanged", () => {
    const s = "a".repeat(STEP_DETAIL_MAX_BYTES);
    const r = boundStepDetail(s);
    assert.equal(r.truncated, false);
    assert.equal(r.detail, s);
  });

  it("cap + 1 is cut, ends with the marker, and is not over the cap", () => {
    const s = "a".repeat(STEP_DETAIL_MAX_BYTES + 1);
    const r = boundStepDetail(s);
    assert.equal(r.truncated, true);
    assert.equal(r.original_bytes, STEP_DETAIL_MAX_BYTES + 1);
    assert.match(r.detail, /…\[truncated by morning: 20001 bytes, cap 20000\]$/,
      "a cut detail must say it was cut — a silent slice reads as the whole text");
    assert.ok(utf8Bytes(r.detail) <= STEP_DETAIL_MAX_BYTES, `${utf8Bytes(r.detail)} bytes left the Mac`);
  });

  it("never splits a multi-byte character", () => {
    const s = "é".repeat(STEP_DETAIL_MAX_BYTES); // 2 bytes each
    const r = boundStepDetail(s);
    assert.ok(utf8Bytes(r.detail) <= STEP_DETAIL_MAX_BYTES);
    assert.ok(!r.detail.includes("�"), "a character was cut in half");
    assert.ok(r.detail.startsWith("éé"));
  });
});

describe("payload: at the cap untouched, one byte over reduced WITH a marker", () => {
  it("HARNESS: payloadOf(n) really is n bytes", () => {
    assert.equal(payloadBytes(payloadOf(STEP_PAYLOAD_MAX_BYTES)), STEP_PAYLOAD_MAX_BYTES);
  });

  it("exactly at the cap passes through unchanged", () => {
    const p = payloadOf(STEP_PAYLOAD_MAX_BYTES);
    const r = boundStepPayload(p);
    assert.equal(r.truncated, false);
    assert.deepEqual(r.payload, p);
  });

  it("cap + 1 is reduced: small scalars kept, the big key dropped and NAMED", () => {
    const p = { ...payloadOf(STEP_PAYLOAD_MAX_BYTES + 1 - 34), stwin_type: "Note", local_seq: 7 };
    assert.equal(payloadBytes(p), STEP_PAYLOAD_MAX_BYTES + 1, "HARNESS: the input is cap + 1");
    const r = boundStepPayload(p);
    assert.equal(r.truncated, true);
    assert.equal(r.payload.stwin_type, "Note");
    assert.equal(r.payload.local_seq, 7);
    assert.equal(r.payload.x, undefined);
    assert.deepEqual(r.payload.payload_truncated, {
      by: "morning",
      original_bytes: STEP_PAYLOAD_MAX_BYTES + 1,
      cap_bytes: STEP_PAYLOAD_MAX_BYTES,
      dropped_keys: ["x"],
      dropped_count: 1,
    });
    assert.ok(payloadBytes(r.payload) <= STEP_PAYLOAD_MAX_BYTES);
  });

  it("a huge verdict loses its results and keeps its word — the cloud then under-claims", () => {
    const results = Array.from({ length: 500 }, (_, i) => ({
      id: `predicate-${i}-${"p".repeat(280)}`, status: "PASS", judged: "j".repeat(120), detail: "d".repeat(500),
    }));
    const r = boundStepPayload({ passed: true, verdict: "PASS", verifier: "fn://verify", results, stwin_type: "VerificationVerdict" });
    assert.equal(r.truncated, true);
    assert.equal(r.payload.verdict, "PASS");
    assert.equal(r.payload.results, undefined, "a partial results list would be a different verdict");
    assert.deepEqual(r.payload.payload_truncated.dropped_keys, ["results"]);
  });

  it("the worst case still fits: 200 keys of 300-byte strings", () => {
    const p = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`.padEnd(60, "k"), "v".repeat(290)]));
    const r = boundStepPayload(p);
    assert.ok(payloadBytes(r.payload) <= STEP_PAYLOAD_MAX_BYTES, `${payloadBytes(r.payload)} bytes`);
    assert.equal(r.payload.payload_truncated.dropped_count, 200 - 64);
  });
});

describe("boundStep leaves today's traffic exactly as it was", () => {
  it("every step of the real 2026-09-04 proof-run ledger is under both caps and untouched", async () => {
    const { eventsToSteps } = await import("../lib/ledger.js");
    const events = readFileSync(join(ROOT, "fixtures", "proof-run-2026-09-04-ledger.jsonl"), "utf8")
      .split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const steps = eventsToSteps(events, 0);
    assert.ok(steps.length > 20, "HARNESS: the fixture produced almost no steps");
    for (const s of steps) assert.equal(boundStep(s), s, `${s.title} was rewritten`);
  });
});

describe("the wire: cloudSteps sends the bounded step", () => {
  let home;
  let savedHome;
  let originalFetch;
  let posted;
  let cloud;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-step-bounds-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    posted = [];
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ ok: true, written: [] }) };
    };
    cloud = await import(`../lib/cloud.js?t=step-bounds-${Date.now()}`);
    cloud.saveCloudConfig({
      token: "stwin_bounds",
      workspace_id: "ws-bounds",
      api_base: "https://example.test/api/functions",
    });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("an oversized detail and payload never reach fetch whole", async () => {
    const r = await cloud.cloudSteps("m-1", [
      { kind: "note", title: "big", detail: "z".repeat(50_000), payload: { blob: "y".repeat(100_000), local_seq: 3 } },
      { kind: "note", title: "small", detail: "fine", payload: { local_seq: 4 } },
    ]);
    assert.equal(r.ok, true);
    const body = posted.at(-1);
    const [big, small] = body.steps;
    assert.ok(utf8Bytes(big.detail) <= STEP_DETAIL_MAX_BYTES);
    assert.match(big.detail, /\[truncated by morning: 50000 bytes, cap 20000\]$/);
    assert.ok(payloadBytes(big.payload) <= STEP_PAYLOAD_MAX_BYTES);
    assert.deepEqual(big.payload.payload_truncated.dropped_keys, ["blob"]);
    assert.equal(big.payload.local_seq, 3);
    assert.deepEqual(small, { kind: "note", title: "small", detail: "fine", payload: { local_seq: 4 } });
  });
});
