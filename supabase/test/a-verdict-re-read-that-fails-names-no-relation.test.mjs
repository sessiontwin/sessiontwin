/**
 * A VERDICT RE-READ THAT FAILS AFTER A UNIQUE CONFLICT NAMES NO RELATION.
 *
 * Audit F115 (wave 2, 2026-09-29). The 2026-09-28 pass moved `verify`'s
 * server failures to `internalError()`, and one arm survived: two verify
 * calls race on one mission, the second insert hits
 * `verdicts_mission_attempt_uidx`, and when the re-read of the stored Verdict
 * fails the machine caller received `detail: "<the database's sentence>"`.
 * The 503 and `reason: "verdict_read_failed"` are right and stay; the
 * sentence goes to the function log only.
 *
 * Executed, not read: `test/harness/supabase-plane/verdict-reread-failure-probe.mjs`
 * drives the real report + verify handlers under Deno and replays the race.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const probe = planeProbeResults("verdict-reread-failure");
const DB_WORDS = /duplicate key|constraint|relation "|does not exist|permission denied/;

describe("deno is present, or the executed half of this file proves nothing and says so", () => {
  it("the probe ran", () => {
    assert.ok(probe.denoAvailable, "UNVERIFIED: deno is not installed, so verify was never run. This is not a pass.");
    assert.equal(probe.results.fetchCalls, 0);
  });
});

describe("the second of two racing verify calls", () => {
  it("control: the conflict branch is reached, and a working re-read returns the stored Verdict", () => {
    if (!probe.denoAvailable) return;
    const { first, conflict_reread_ok: ok } = probe.results;
    assert.equal(first.status, 200, first.text);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(JSON.parse(ok.text).verdict_id, JSON.parse(first.text).verdict_id, "the SAME Verdict, read back");
  });

  it("a failed re-read is still a 503 with its reason word", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.conflict_reread_failed;
    assert.equal(r.status, 503, r.text);
    const body = JSON.parse(r.text);
    assert.equal(body.reason, "verdict_read_failed");
    assert.match(body.error, /already recorded/);
  });

  it("and it names no relation — the database's sentence is in the log, not the body", () => {
    if (!probe.denoAvailable) return;
    const { marker } = probe.results;
    const r = probe.results.conflict_reread_failed;
    assert.ok(!r.text.includes(marker), `the database's sentence reached the machine caller: ${r.text}`);
    assert.doesNotMatch(r.text, DB_WORDS);
    assert.equal(JSON.parse(r.text).code, "internal_error");
    assert.ok(r.log.some((l) => l.includes(marker)), `the detail never reached the log: ${JSON.stringify(r.log)}`);
  });
});
