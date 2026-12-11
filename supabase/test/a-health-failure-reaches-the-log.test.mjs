/**
 * /HEALTH'S FAILURE REACHES THE LOG, EVEN THOUGH IT NEVER REACHES THE CALLER.
 *
 * Audit F117 (wave 2, 2026-09-29). `health/index.ts` answers an anonymous
 * caller with a fixed word on its failure arms — right, and pinned by
 * `other-edge-a-liveness-answer-is-not-a-diagnostic-channel.test.mjs` — and
 * its header promises the real message "stays where an operator can already
 * read it, in the function's own logs". Nothing logged it: the db arm dropped
 * `error`, the catch arm bound nothing, and the `logged` wrapper lifts only a
 * top-level `reason` (health nests it under `db`), so during an outage the
 * request line said 503 and nothing else.
 *
 * Executed, not read: `test/harness/supabase-plane/health-log-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const probe = planeProbeResults("health-log");

describe("deno is present, or the executed half of this file proves nothing and says so", () => {
  it("the probe ran", () => {
    assert.ok(probe.denoAvailable, "UNVERIFIED: deno is not installed, so /health was never run. This is not a pass.");
  });
});

describe("each failure arm: the fixed word to the caller, the detail to the log", () => {
  for (const [state, word] of [["dbFailed", "db_unreachable"], ["threw", "health_check_threw"]]) {
    it(`${state}: 503 ${word}, the database's sentence in the log and not the body`, () => {
      if (!probe.denoAvailable) return;
      const { marker } = probe.results;
      const r = probe.results[state];
      assert.equal(r.status, 503, r.text);
      assert.equal(JSON.parse(r.text).db.reason, word);
      assert.ok(!r.text.includes(marker), `the anonymous caller got the database's text: ${r.text}`);
      assert.ok(r.log.some((l) => l.includes(marker)), `the detail never reached the log: ${JSON.stringify(r.log)}`);
    });
  }

  it("unconfigured: 503 control_plane_unconfigured, the secret names in the log only", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.unconfigured;
    assert.equal(r.status, 503, r.text);
    assert.equal(JSON.parse(r.text).db.reason, "control_plane_unconfigured");
    assert.doesNotMatch(r.text, /SUPABASE_URL|SUPABASE_SERVICE_ROLE_KEY/);
    assert.ok(r.log.some((l) => /SUPABASE_URL/.test(l)), `the operator's log has no reason: ${JSON.stringify(r.log)}`);
  });
});
