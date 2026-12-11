/**
 * A LABEL REQUEST CANNOT SPEND WITHOUT BOUND (F192).
 *
 * `label_company_map` sends the areas it is handed to the model lane on the
 * platform's key (SESSIONTWIN_ANTHROPIC_KEY — our bill, not theirs). It capped
 * how MANY areas, not how long each one was, so any owner could put 40 paths
 * of 50 KB — about 2 MB — on the wire in one call. A stored company map never
 * carries an area string longer than repo-scan's bound (200 chars), so a
 * longer path or language names no area the user has: it is refused whole, before
 * the lane is touched, and the largest prompt a request can send is bounded.
 *
 * The probe drives the real handler with `fetch` stubbed for
 * api.anthropic.com only. `denoAvailable: false` is NOT_MEASURED, never a pass.
 * A per-workspace call budget is a separate decision (F229), not this file.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

/* 40 areas at the 200-char bound, JSON-encoded, plus the system prompt and
 * request envelope. Well under this; 2 MB is two orders of magnitude over. */
const WIRE_CEILING_BYTES = 32 * 1024;

let probe;
before(() => { probe = planeProbeResults("label-company-map"); });

describe("label_company_map — the real handler, the lane's wire measured", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  it("40 caller-supplied paths of 50 KB each reach no model", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.hugePaths;
    assert.equal(r.anthropic_calls, 0,
      `UNBOUNDED PROMPT: one label_company_map call put ${r.bytes_on_wire} bytes on the wire (status ${r.status})`);
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.equal(r.reason, "area_too_long");
  });

  it("a 50 KB language string reaches no model either", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.hugeLanguage;
    assert.equal(r.anthropic_calls, 0, `${r.bytes_on_wire} bytes on the wire (status ${r.status})`);
    assert.equal(r.status, 400, JSON.stringify(r));
  });

  it("CONTROL: a real map's areas are still labelled, in one small call", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.realMap;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.labels, 3);
    assert.equal(r.anthropic_calls, 1);
    assert.ok(r.bytes_on_wire < WIRE_CEILING_BYTES, `${r.bytes_on_wire} bytes`);
  });

  it("the largest request the handler accepts stays under the ceiling", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.fortyAtTheBound;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.anthropic_calls, 1);
    assert.ok(r.bytes_on_wire < WIRE_CEILING_BYTES,
      `40 areas at the bound put ${r.bytes_on_wire} bytes on the wire (ceiling ${WIRE_CEILING_BYTES})`);
  });
});
