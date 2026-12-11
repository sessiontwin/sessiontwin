/**
 * A FREE PLAN CANNOT SPEND THE PLATFORM'S MODEL KEY WITHOUT LIMIT.
 *
 * THE DEFECT (audit F229, 3/3 verifiers). `route_question`, `compose_command`
 * and `label_company_map` call Anthropic on SESSIONTWIN_ANTHROPIC_KEY — the
 * platform's key, billed to us — gated only by the owner check. The meter
 * (`model_lane_calls`) was written after each call and read before none: a
 * free-plan owner firing 80 requests got 80 paid calls, and every chat line the
 * local ladder misses costs two.
 *
 * CTO DECISION: a free-plan workspace gets `FREE_PLAN_MODEL_CALLS_PER_DAY`
 * (200) model-lane calls in any 24 hours, counted from the existing meter,
 * refused with a plan-limit sentence and never raw database text. Paid plans
 * unchanged. A count that cannot be read refuses (fail closed): an unreadable
 * meter is not an empty one.
 *
 * WHAT THIS DOES NOT CLOSE: the count is read before the call and the row is
 * written after it, so N requests racing at the boundary can each read 199 —
 * the cap bounds a day's spend to about the cap plus one burst, not exactly.
 *
 * EXECUTED through the real handler: test/harness/supabase-plane/model-lane-allowance-probe.mjs.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test", "harness", "supabase-plane", "model-lane-allowance-probe.mjs");

let probe = null;
let denoAvailable = true;
before(() => {
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
    });
    probe = JSON.parse(out.trim().split("\n").pop());
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
    else throw err; // a throw inside the probe is a HARNESS defect, not a measurement
  }
});

const ACTIONS = ["route", "compose", "label"];

describe("the free plan's model-call allowance", () => {
  it("is one named constant, 200 a day", async () => {
    const meter = await import(pathToFileURL(join(ROOT, "functions/_shared/model-lane-allowance.ts")).href);
    assert.equal(meter.FREE_PLAN_MODEL_CALLS_PER_DAY, 200);
  });

  it("a free workspace with 200 calls in the last 24 hours reaches Anthropic zero more times", (t) => {
    if (!denoAvailable) { t.skip("deno is not installed — NOT_MEASURED"); return; }
    const r = probe.free_at_cap;
    assert.equal(r.anthropic_calls, 0, "every lane action still called the platform key");
    for (const a of ACTIONS) {
      assert.equal(r[a].status, 402, `${a}: ${JSON.stringify(r[a])}`);
      assert.equal(r[a].reason, "free_plan_model_calls");
      assert.match(r[a].error, /Free plan/);
      assert.match(r[a].error, /200/);
    }
  });

  it("the calls left under the cap still go through, up to the cap exactly", (t) => {
    if (!denoAvailable) { t.skip("deno is not installed — NOT_MEASURED"); return; }
    assert.equal(probe.free_below_cap.anthropic_calls, 3, "197 used: three more fit");
    assert.equal(probe.free_below_cap.meter_rows, 200);
  });

  it("calls older than 24 hours do not count", (t) => {
    if (!denoAvailable) { t.skip("deno is not installed — NOT_MEASURED"); return; }
    assert.equal(probe.free_yesterday.anthropic_calls, 3);
  });

  it("a paid plan is unchanged — no cap, and no read of the meter it could fail on", (t) => {
    if (!denoAvailable) { t.skip("deno is not installed — NOT_MEASURED"); return; }
    assert.equal(probe.pro_at_cap.anthropic_calls, 3);
    assert.equal(probe.pro_unreadable.anthropic_calls, 3);
  });

  it("an unreadable meter refuses a free workspace, in a sentence and not in database text", (t) => {
    if (!denoAvailable) { t.skip("deno is not installed — NOT_MEASURED"); return; }
    const r = probe.free_unreadable;
    assert.equal(r.anthropic_calls, 0, "an unreadable count is not a count of zero");
    for (const a of ACTIONS) {
      assert.equal(r[a].status, 503, `${a}: ${JSON.stringify(r[a])}`);
      assert.equal(r[a].reason, "model_lane_allowance_unreadable");
      assert.ok(r[a].error, `${a}: no sentence`);
      assert.ok(!r[a].body_text.includes("XX000") && !r[a].body_text.includes("base/16384"),
        `raw database text reached the founder: ${r[a].body_text}`);
    }
  });
});
