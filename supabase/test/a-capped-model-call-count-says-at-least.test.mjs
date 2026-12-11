/**
 * A MODEL-CALL COUNT READ THROUGH A CAPPED WINDOW SAYS "AT LEAST".
 *
 * The measured defect (audit F231, 2026-09-29). `advance` folded
 * `model_lane_calls` with `.limit(TWIN_INFERENCE_CAP)`, no order and no
 * `truncated` bit. A company with 600 calls got `inference.calls = 500` and
 * the token sum of an arbitrary 500 rows, and TwinView printed "500 calls in
 * this window" — a number that never moved again however much the user spent,
 * against twin-presentation's own rule 2 ("where truncated is true the line
 * says 'at least N', never N").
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
    // A throw inside the probe is a HARNESS defect, not "the count is honest".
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
    for (const name of ["control", "capped"]) {
      const s = results[name];
      assert.equal(s.advance_status, 200, `${name}: advance did not answer 200`);
      assert.equal(s.twin_error, null, `${name}: the fold was skipped — ${s.twin_error}`);
      assert.equal(s.inference_status, null, `${name}: the meter read failed`);
      assert.ok(s.inference, `${name}: no snapshot was written`);
    }
  });
});

describe("under the cap the count is exact", () => {
  it("3 rows are 3 calls, not truncated, and the line says 3 calls", () => {
    const inf = results.control.inference;
    assert.equal(inf.calls, 3);
    assert.notEqual(inf.truncated, true);
    assert.match(inferenceLine(inf), /^3 calls /);
  });
});

describe("past the cap the count is a lower bound and says so", () => {
  it("the snapshot marks the window truncated", () => {
    const inf = results.capped.inference;
    assert.equal(inf.calls, results.cap);
    assert.equal(
      inf.truncated,
      true,
      `${results.capped.rows_in_table} rows in the table, snapshot ${JSON.stringify(inf)} — a window shown as a total`,
    );
  });

  it("the line the user reads says 'at least', never the cap as an exact number", () => {
    const line = inferenceLine(results.capped.inference);
    assert.match(line, new RegExp(`at least ${results.cap} calls`));
    assert.doesNotMatch(line, new RegExp(`^${results.cap} calls`));
  });

  it("the window is the NEWEST calls, not an arbitrary heap-order slice", () => {
    // The newest `cap` rows carry 100 input tokens each; the 100 oldest 1000.
    assert.equal(results.capped.inference.input_tokens, results.cap * 100);
  });
});
