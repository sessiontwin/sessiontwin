/**
 * A MODEL CALL THAT CARRIED NO TOKEN COUNT IS NOT A FREE ONE.
 *
 * The measured defect (audit F230, 2026-09-29). `advance` summed
 * `model_lane_calls` tokens with `Number(r.input_tokens)` and kept whatever
 * was finite — and `Number(null)` is 0. A row that timed out or answered
 * 5xx/529 stores `input_tokens: null` (NOT_MEASURED, model-lane.ts), so three
 * such calls folded into `{ calls: 3, input_tokens: 0, output_tokens: 0 }`
 * and TwinView printed "3 calls in this window · 0 in · 0 out": calls that
 * cost tokens, shown as free. `countOrNull` in the fold guards exactly this,
 * one step too late to see it. A mixed window had the same problem quieter:
 * the measured rows' sum was shown as the whole total.
 *
 * Reproduced through the REAL `workspace/index.ts` by the probe beside the
 * harness; the line is rendered by the REAL `inferenceLine`. This suite
 * asserts on BEHAVIOUR (the snapshot the tick wrote), never on source text.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(
  REPO_ROOT,
  "test",
  "harness",
  "supabase-plane",
  "workspace-handler-twin-inference-probe.mjs",
);
const { inferenceLine } = await import(
  new URL("../../src/lib/twin-presentation.js", import.meta.url).href
);

let denoAvailable = true;
let results = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 180_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  results = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, not "the tally is honest".
    throw err;
  }
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(
      denoAvailable,
      "deno is not installed — this file proved nothing. CI installs it via "
      + "denoland/setup-deno in the supabase-unit job.",
    );
  });

  it("every tick folded and read the meter", () => {
    for (const name of ["control", "unmeasured", "mixed"]) {
      const s = results[name];
      assert.equal(s.advance_status, 200, `${name}: advance did not answer 200`);
      assert.equal(s.twin_error, null, `${name}: the fold was skipped — ${s.twin_error}`);
      assert.equal(s.inference_status, null, `${name}: the meter read failed`);
      assert.ok(s.inference, `${name}: no snapshot was written`);
    }
  });

  it("control: measured rows still sum", () => {
    assert.equal(results.control.inference.calls, 3);
    assert.equal(results.control.inference.input_tokens, 300);
    assert.equal(results.control.inference.output_tokens, 6);
  });
});

describe("rows that carried no tokens are NOT_MEASURED, never 0", () => {
  it("three unmeasured calls fold to calls 3 and null tokens", () => {
    const inf = results.unmeasured.inference;
    assert.equal(inf.calls, 3);
    assert.equal(inf.input_tokens, null, `snapshot ${JSON.stringify(inf)} — unmeasured shown as 0 tokens`);
    assert.equal(inf.output_tokens, null, `snapshot ${JSON.stringify(inf)} — unmeasured shown as 0 tokens`);
  });

  it("and the line the user reads says tokens were not measured", () => {
    const line = inferenceLine(results.unmeasured.inference);
    assert.match(line, /tokens Not measured/);
    assert.doesNotMatch(line, /\b0 in\b/);
  });
});

describe("a mixed window does not present the measured part as the whole", () => {
  it("the snapshot counts the call that carried no tokens", () => {
    const inf = results.mixed.inference;
    assert.equal(inf.calls, 3);
    assert.equal(inf.input_tokens, 200);
    assert.equal(inf.unmeasured_calls, 1, `snapshot ${JSON.stringify(inf)} — the unmeasured call vanished`);
  });

  it("and the line says the sum is a lower bound", () => {
    const line = inferenceLine(results.mixed.inference);
    assert.match(line, /at least 200 in/);
    assert.match(line, /1 call without a token count/);
  });
});
