/**
 * A BODY THAT NEVER ARRIVED IS NOT AN EMPTY ANSWER (audit F233).
 *
 * `AbortSignal.timeout(MODEL_LANE_TIMEOUT_MS)` covers the response body as
 * well as the headers. When Anthropic sent headers in time and the body did
 * not finish, `res.json()` rejected with a TimeoutError, `.catch(() => null)`
 * turned that into "no body", and the call was metered `empty_text` with
 * http_status 200 and null tokens — under a comment saying tokens were
 * MEASURED. The caller was told "model lane returned no text", and the
 * `timed_out` bucket that model_lane_usage's by_outcome exists to count
 * undercounted. A 200 whose body was not JSON landed in the same bucket.
 *
 * Measured before the repair, against the real module:
 *   body stream errors with DOMException TimeoutError → outcome empty_text
 *
 * The rule now: `empty_text` is a parsed body with no text in it. A deadline
 * while reading the body is `timed_out`; any other unreadable body is
 * `transport_failed` — the closed vocabulary the model_lane_calls CHECK
 * holds, so no word is invented for it.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ml = await import(pathToFileURL(join(ROOT, "functions/_shared/model-lane.ts")).href);

const env = (k) => (k === "SESSIONTWIN_ANTHROPIC_KEY" ? "sk-test" : undefined);

/** A 200 whose headers arrived and whose body stream then fails with `err`. */
function bodyFailsWith(err) {
  return async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"content":[{"type":"te'));
      controller.error(err);
    },
  }), { status: 200, headers: { "content-type": "application/json" } });
}

async function call(fetchImpl) {
  return await ml.callModelLane({ system: "s", prompt: "p", getenv: env, fetchImpl });
}

describe("the meter says why a 200 produced no answer", () => {
  it("a deadline that fires while the body is read is timed_out, not empty_text", async () => {
    const out = await call(bodyFailsWith(new DOMException("The operation timed out.", "TimeoutError")));
    assert.equal(out.ok, false);
    assert.equal(out.reason, "model_lane_failed");
    assert.equal(out.meter.outcome, "timed_out",
      `a body cut off by the deadline was metered ${out.meter.outcome}: ${JSON.stringify({ error: out.error, http_status: out.meter.http_status })}`);
    assert.doesNotMatch(out.error, /returned no text/, "the caller was told the model answered with nothing");
    assert.equal(out.meter.http_status, 200, "the headers did arrive, and that stays measured");
    assert.equal(out.meter.input_tokens, null);
  });

  it("the older AbortError spelling is the same deadline", async () => {
    const out = await call(bodyFailsWith(new DOMException("aborted", "AbortError")));
    assert.equal(out.meter.outcome, "timed_out");
  });

  it("a body that is not JSON is transport_failed, not empty_text", async () => {
    const out = await call(async () => new Response("<html>gateway</html>", { status: 200 }));
    assert.equal(out.ok, false);
    assert.equal(out.meter.outcome, "transport_failed");
    assert.doesNotMatch(out.error, /returned no text/);
  });

  it("CONTROL — a parsed body with no text blocks is still empty_text, and a real answer is ok", async () => {
    const empty = await call(async () => new Response(JSON.stringify({ content: [], usage: { input_tokens: 12, output_tokens: 0 } }), { status: 200 }));
    assert.equal(empty.meter.outcome, "empty_text");
    assert.equal(empty.meter.input_tokens, 12);
    const ok = await call(async () => new Response(JSON.stringify({ content: [{ type: "text", text: "NONE" }] }), { status: 200 }));
    assert.equal(ok.ok, true);
    assert.equal(ok.meter.outcome, "ok");
  });

  it("every outcome used here is in the closed vocabulary the table's CHECK holds", () => {
    for (const w of ["timed_out", "transport_failed", "empty_text", "ok"]) {
      assert.ok(ml.MODEL_LANE_OUTCOMES.includes(w), w);
    }
  });
});
