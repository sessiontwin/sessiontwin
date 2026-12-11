/**
 * A PAGE OF THE METER IS NOT THE WINDOW (F191).
 *
 * `model_lane_usage` asked for `.limit(MODEL_LANE_USAGE_ROW_CAP)` = 5000 rows,
 * but PostgREST answers at most `max_rows` whatever `.limit()` asks for —
 * `supabase/config.toml` pins 1000, which is also Supabase's default. A window
 * of 3000 calls came back as 1000 rows, `summarizeModelLaneCalls` compared
 * 1000 against 5000, and the reply said `rows_capped: false`: a third of the
 * spend, presented as the whole window, on the one surface built so the
 * founder can decide about model cost.
 *
 * Two things now make the cut visible: the cap can never exceed the server's
 * page, and the handler reads the window's exact row count beside the rows,
 * so a server page smaller than the cap is still said, not implied.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const meter = await import(pathToFileURL(join(ROOT, "functions/_shared/model-lane-meter.ts")).href);

function configMaxRows() {
  const toml = read("config.toml");
  const api = toml.slice(toml.indexOf("[api]"), toml.indexOf("\n[", toml.indexOf("[api]") + 1));
  const m = api.match(/^max_rows\s*=\s*(\d+)/m);
  assert.ok(m, "supabase/config.toml [api] names no max_rows — the page size this test is about is unknown");
  return Number(m[1]);
}

function meteredWindow(n) {
  return Array.from({ length: n }, () => ({
    lane_use: "routing", outcome: "ok", decision: null,
    model_served: "claude-haiku", input_tokens: 100, output_tokens: 10,
  }));
}

describe("model_lane_usage says when its answer is a page and not the window", () => {
  it("the row cap is never larger than the page PostgREST will return", () => {
    const maxRows = configMaxRows();
    assert.ok(meter.MODEL_LANE_USAGE_ROW_CAP <= maxRows,
      `MODEL_LANE_USAGE_ROW_CAP=${meter.MODEL_LANE_USAGE_ROW_CAP} but config.toml max_rows=${maxRows}: ` +
      "a full server page would read as an uncapped window");
  });

  it("3000 metered calls in the window, returned as one server page, are reported as capped", () => {
    const maxRows = configMaxRows();
    const page = meteredWindow(3000).slice(0, maxRows);
    const s = meter.summarizeModelLaneCalls(page, {
      windowHours: 24, since: null, rowCap: meter.MODEL_LANE_USAGE_ROW_CAP, windowRows: 3000,
    });
    assert.equal(s.rows_capped, true,
      `SILENT UNDERCOUNT: calls=${s.totals.calls} input_tokens.sum=${s.totals.input_tokens?.sum} ` +
      `rows_counted=${s.rows_counted} row_cap=${s.row_cap} rows_capped=${s.rows_capped} (true window: 3000 calls)`);
  });

  it("a server page smaller than the cap is still said, when the window's count is larger", () => {
    const s = meter.summarizeModelLaneCalls(meteredWindow(250), { rowCap: 1000, windowRows: 3000 });
    assert.equal(s.rows_capped, true);
    assert.equal(s.rows_in_window, 3000);
  });

  it("CONTROL: a window that fits is not called capped", () => {
    const s = meter.summarizeModelLaneCalls(meteredWindow(40), { rowCap: 1000, windowRows: 40 });
    assert.equal(s.rows_capped, false);
    assert.equal(s.rows_in_window, 40);
    assert.equal(s.totals.calls, 40);
  });

  it("an unread count is not a count: rows_in_window is null, and the cap rule alone decides", () => {
    const s = meter.summarizeModelLaneCalls(meteredWindow(40), { rowCap: 1000 });
    assert.equal(s.rows_in_window, null);
    assert.equal(s.rows_capped, false);
  });

  it("the handler reads the window's exact count and hands it to the summary", () => {
    const src = read("functions/workspace/index.ts");
    const block = src.slice(src.indexOf('action === "model_lane_usage"'), src.indexOf('action === "model_lane_status"'));
    assert.match(block, /\.select\("lane_use, outcome, decision, model_served, input_tokens, output_tokens", \{ count: "exact" \}\)/);
    assert.match(block, /windowRows: usageCount/);
  });
});
