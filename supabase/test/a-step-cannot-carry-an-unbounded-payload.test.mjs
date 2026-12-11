/**
 * A STEP CANNOT CARRY AN UNBOUNDED PAYLOAD (PLAN-TO-100-2026-09-24 B7).
 *
 * `report`'s `step` / `steps` action is the only door from the local worker
 * into `mission_steps`. Until 2026-09-27 `detail` was cut SILENTLY at 20,000
 * characters and `payload` had no bound at all. `_shared/step-bounds.ts` now
 * holds the cap, the measurement behind it and the schema of what a step may
 * carry; `morning/lib/step-bounds.js` is the client half.
 *
 * THREE INSTRUMENTS.
 *   1. EXECUTED — the cloud's bound is imported and run at the boundary
 *      (exactly at the cap, cap + 1).
 *   2. EXECUTED ACROSS THE WIRE — morning's copy is run on the same inputs and
 *      must produce the same bytes, so the client can never send what the
 *      cloud would then cut a second, different way.
 *   3. BY SOURCE — the steps handler is a Deno function that builds a live
 *      Supabase client and cannot be imported here, so the call sites are
 *      pinned inside the `step`/`steps` block. Weaker than execution, and said.
 *
 * WHAT THIS DOES NOT DECIDE: which categories of data may leave the Mac. That
 * is the founder's open legal Q5; the module enforces size only.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requirePackage } from "../../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const sb = await import(pathToFileURL(join(ROOT, "functions/_shared/step-bounds.ts")).href);
const REPORT = readFileSync(join(ROOT, "functions/report/index.ts"), "utf8");
const MODULE_SRC = readFileSync(join(ROOT, "functions/_shared/step-bounds.ts"), "utf8");

/* Absent when morning is not checked out beside this repository — NOT_MEASURED,
 * and the parity tests say so rather than passing quietly. */
let morning = null;
try {
  morning = await import(pathToFileURL(requirePackage("morning", "lib", "step-bounds.js")).href);
} catch {
  morning = null;
}

const bytes = (s) => new TextEncoder().encode(s).length;
const payloadBytes = (p) => bytes(JSON.stringify(p));
/** {"x":"aaa…"} — 8 bytes of frame. */
const payloadOf = (n) => ({ x: "a".repeat(n - 8) });

describe("the caps", () => {
  it("20,000 bytes of detail and 32 KiB of payload JSON — and the measurement is written beside them", () => {
    assert.equal(sb.STEP_DETAIL_MAX_BYTES, 20_000);
    assert.equal(sb.STEP_PAYLOAD_MAX_BYTES, 32_768);
    // The numbers are only as good as the sentence that says where they came
    // from; if that sentence goes, the cap becomes a guess.
    assert.match(MODULE_SRC, /487 steps/);
    assert.match(MODULE_SRC, /Largest `payload` 2,542 bytes/);
    assert.match(MODULE_SRC, /PROPOSAL/);
    assert.match(MODULE_SRC, /Q5/);
  });
});

describe("executed: detail at the boundary", () => {
  it("exactly at the cap is stored whole", () => {
    const s = "a".repeat(sb.STEP_DETAIL_MAX_BYTES);
    const r = sb.boundStepDetail(s);
    assert.equal(r.truncated, false);
    assert.equal(r.detail, s);
  });

  it("cap + 1 is cut, ends with a marker naming the cloud, and fits", () => {
    const r = sb.boundStepDetail("a".repeat(sb.STEP_DETAIL_MAX_BYTES + 1));
    assert.equal(r.truncated, true);
    assert.match(r.detail, /…\[truncated by cloud: 20001 bytes, cap 20000\]$/,
      "a silent cut reads as the whole text");
    assert.ok(bytes(r.detail) <= sb.STEP_DETAIL_MAX_BYTES);
  });

  it("a multi-byte character is never split", () => {
    const r = sb.boundStepDetail("日本".repeat(sb.STEP_DETAIL_MAX_BYTES));
    assert.ok(bytes(r.detail) <= sb.STEP_DETAIL_MAX_BYTES);
    assert.ok(!r.detail.includes("�"));
  });
});

describe("executed: payload at the boundary", () => {
  it("HARNESS: payloadOf(n) is n bytes", () => {
    assert.equal(payloadBytes(payloadOf(sb.STEP_PAYLOAD_MAX_BYTES)), sb.STEP_PAYLOAD_MAX_BYTES);
  });

  it("exactly at the cap is stored whole", () => {
    const p = payloadOf(sb.STEP_PAYLOAD_MAX_BYTES);
    const r = sb.boundStepPayload(p);
    assert.equal(r.truncated, false);
    assert.deepEqual(r.payload, p);
  });

  it("cap + 1 keeps the routing scalars, drops the big key and names it", () => {
    const p = { ...payloadOf(sb.STEP_PAYLOAD_MAX_BYTES + 1 - 34), stwin_type: "Note", local_seq: 7 };
    assert.equal(payloadBytes(p), sb.STEP_PAYLOAD_MAX_BYTES + 1, "HARNESS: the input is cap + 1");
    const r = sb.boundStepPayload(p);
    assert.equal(r.truncated, true);
    assert.equal(r.payload.stwin_type, "Note");
    assert.equal(r.payload.local_seq, 7);
    assert.equal(r.payload.x, undefined);
    assert.deepEqual(r.payload.payload_truncated, {
      by: "cloud",
      original_bytes: sb.STEP_PAYLOAD_MAX_BYTES + 1,
      cap_bytes: sb.STEP_PAYLOAD_MAX_BYTES,
      dropped_keys: ["x"],
      dropped_count: 1,
    });
    assert.ok(payloadBytes(r.payload) <= sb.STEP_PAYLOAD_MAX_BYTES);
  });

  it("a non-object payload is {} — as the handler always stored it", () => {
    for (const p of [null, undefined, "s", 3, ["a"]]) assert.deepEqual(sb.boundStepPayload(p).payload, {});
  });

  it("a caller cannot forge the marker on a payload that had to be reduced", () => {
    const r = sb.boundStepPayload({ blob: "y".repeat(40_000), payload_truncated: { by: "nobody" } });
    assert.equal(r.payload.payload_truncated.by, "cloud");
  });

  it("the worst case still fits: 200 long keys of 290-byte strings", () => {
    const p = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`.padEnd(60, "k"), "v".repeat(290)]));
    const r = sb.boundStepPayload(p);
    assert.ok(payloadBytes(r.payload) <= sb.STEP_PAYLOAD_MAX_BYTES, `${payloadBytes(r.payload)} bytes stored`);
  });
});

describe("executed across the wire: morning bounds a step the same way", () => {
  const cases = [
    ["detail at cap", () => "a".repeat(20_000)],
    ["detail cap+1", () => "a".repeat(20_001)],
    ["detail multibyte", () => "é".repeat(15_000)],
  ];
  for (const [name, make] of cases) {
    it(name, () => {
      assert.ok(morning, "NOT_MEASURED — morning is not checked out beside this repository, so the two halves were not compared");
      const theirs = morning.boundStepDetail(make());
      const ours = sb.boundStepDetail(make(), { by: "morning" });
      assert.deepEqual(theirs, ours);
    });
  }

  const payloads = [
    ["payload at cap", () => payloadOf(32_768)],
    ["payload cap+1", () => ({ ...payloadOf(32_768 + 1 - 34), stwin_type: "Note", local_seq: 7 })],
    ["payload 200 keys", () => Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, "v".repeat(400)]))],
  ];
  for (const [name, make] of payloads) {
    it(name, () => {
      assert.ok(morning, "NOT_MEASURED — morning is not checked out beside this repository");
      assert.deepEqual(morning.boundStepPayload(make()), sb.boundStepPayload(make(), { by: "morning" }));
    });
  }

  it("and the constants are the same numbers", () => {
    assert.ok(morning, "NOT_MEASURED — morning is not checked out beside this repository");
    for (const k of ["STEP_DETAIL_MAX_BYTES", "STEP_PAYLOAD_MAX_BYTES", "STEP_PAYLOAD_SCALAR_MAX_BYTES", "STEP_PAYLOAD_MAX_KEPT_KEYS"]) {
      assert.equal(morning[k], sb[k], k);
    }
  });
});

describe("by source: the steps handler stores only bounded detail and payload", () => {
  const at = REPORT.indexOf('if (action === "step" || action === "steps")');
  const block = REPORT.slice(at, REPORT.indexOf("/* THE SAME SET AS THE PRE-WRITE GATE ABOVE", at));

  it("HARNESS: the block was found and holds the insert", () => {
    assert.ok(at > 0, "report no longer has a step/steps action");
    assert.match(block, /from\("mission_steps"\)\.insert\(\{/);
  });

  it("the payload that is spread is the bounded one", () => {
    assert.match(block, /const rawPayload = boundStepPayload\(item\.payload, \{ by: "cloud" \}\)\.payload;/);
    assert.match(block, /\.\.\.rawPayload,/);
    assert.doesNotMatch(block, /item\.payload as Record<string, unknown>/,
      "the raw wire payload is stored again");
  });

  it("the detail is bounded with a marker, never sliced silently", () => {
    assert.match(block, /detail: item\.detail \? boundStepDetail\(item\.detail, \{ by: "cloud" \}\)\.detail : "",/);
    assert.doesNotMatch(block, /String\(item\.detail\)\.slice\(/);
  });

  it("the one wire string the cloud stamps into the payload is bounded too", () => {
    assert.match(block, /local_event: item\.local_event \? String\(item\.local_event\)\.slice\(0, 120\) : null,/);
  });
});
