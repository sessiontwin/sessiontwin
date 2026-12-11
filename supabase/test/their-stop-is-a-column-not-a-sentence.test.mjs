/**
 * THEIR STOP IS A COLUMN, NOT A SENTENCE (TECH-DEBT E5, 2026-09-30).
 *
 * `cancel_mission` records a founder's stop as `failed`, and `advance` must
 * hold that work and ask their rather than retry it as a failure. The observer
 * (`founderStopped`, _shared/super-agent-observe-edge.ts) told the two apart
 * with a regex over the prose summary "Stopped by <their email> — reason". A
 * worker's own close summary could imitate the sentence, and rewording it
 * would have turned every stop into a retried failure with every suite green.
 *
 * Now `missions.founder_stopped_at` (migration 20260930150000) is the marker:
 *   · a row that carries the column is decided by it — set is their stop, null
 *     is not, whatever the summary says;
 *   · a row that does not carry it (a plane the migration has not reached, or
 *     a legacy caller) falls back to the sentence;
 *   · the stop write and the `advance` read retry without the column when the
 *     plane refuses it by name, so neither 500s between the two deploys.
 * The executed half (the real handler writes the column) is in
 * a-founder-can-stop-a-mission-without-a-service-role-write.test.mjs and
 * a-mission-the-user-stopped-is-not-restarted-as-a-retry.test.mjs.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const obs = await import(pathToFileURL(join(ROOT, "functions/_shared/super-agent-observe-edge.ts")).href);

const STOPPED_AT = "2026-09-30T10:00:00.000Z";

describe("the column decides whenever the row carries it", () => {
  it("a stop marked by the column is their stop, however the summary reads", () => {
    assert.equal(obs.founderStopped({ status: "failed", summary: "Stopped (reworded one day)", founder_stopped_at: STOPPED_AT }), true);
    assert.equal(obs.founderStopped({ status: "failed", summary: null, founder_stopped_at: STOPPED_AT }), true);
  });

  it("a null column is not their stop, even under their sentence — a worker cannot forge one", () => {
    assert.equal(obs.founderStopped({ status: "failed", summary: "Stopped by founder@example.com — not now", founder_stopped_at: null }), false);
  });

  it("the observer holds a column-marked stop and retries a column-null failure", () => {
    const held = obs.observeObjectiveAdvance(
      [{ id: "m1", status: "failed", summary: "reworded", founder_stopped_at: STOPPED_AT }], {});
    assert.equal(held.action, "escalate", JSON.stringify(held));
    assert.match(held.question, /You stopped this objective's last mission/);
    const forged = obs.observeObjectiveAdvance(
      [{ id: "m1", status: "failed", summary: "Stopped by worker@example.com — gave up", founder_stopped_at: null }], {});
    assert.equal(forged.action, "enqueue", JSON.stringify(forged));
    assert.equal(forged.reason, "retry");
  });
});

describe("a row without the column falls back to the sentence (rows from before the change)", () => {
  it("the legacy sentence, email included, is their stop; anything else is not", () => {
    assert.equal(obs.founderStopped({ status: "failed", summary: "Stopped by founder@example.com — not now" }), true);
    assert.equal(obs.founderStopped({ status: "failed", summary: "Stopped by rate limit after 3 tries" }), false);
    assert.equal(obs.founderStopped({ status: "failed", summary: "tests failed" }), false);
    assert.equal(obs.founderStopped(null), false);
  });

  it("the sentence the handler writes is the sentence the fallback reads", () => {
    assert.equal(obs.founderStopped({ summary: obs.founderStopSummary("founder@example.com", "wrong repo") }), true);
    assert.equal(obs.founderStopped({ summary: obs.founderStopSummary("founder@example.com", "") }), true);
    assert.equal(obs.founderStopSummary("f@x.co", "r".repeat(900)).length, 500);
  });

  it("the observer still holds a legacy stop", () => {
    const d = obs.observeObjectiveAdvance([{ id: "m1", status: "failed", summary: "Stopped by founder@example.com" }], {});
    assert.equal(d.action, "escalate", JSON.stringify(d));
  });
});

describe("a plane without the column is retried without it, never refused", () => {
  it("isMissingFounderStopColumn matches only this column's absence", () => {
    assert.equal(obs.isMissingFounderStopColumn({ code: "42703", message: 'column missions.founder_stopped_at does not exist' }), true);
    assert.equal(obs.isMissingFounderStopColumn({ code: "PGRST204", message: "Could not find the 'founder_stopped_at' column of 'missions' in the schema cache" }), true);
    assert.equal(obs.isMissingFounderStopColumn({ code: "42703", message: "column missions.claim_count does not exist" }), false);
    assert.equal(obs.isMissingFounderStopColumn({ code: "57014", message: "canceling statement due to statement timeout" }), false);
    assert.equal(obs.isMissingFounderStopColumn(null), false);
  });

  const SRC = blankComments(read("functions/workspace/index.ts"));
  const between = (from, to) => {
    const a = SRC.indexOf(from);
    assert.notEqual(a, -1, `HARNESS: ${from} not found`);
    const b = SRC.indexOf(to, a + from.length);
    return SRC.slice(a, b === -1 ? undefined : b);
  };

  it("cancel_mission writes the column, and on a plane without it writes the stop anyway", () => {
    const stop = between('if (action === "cancel_mission")', 'if (action === "');
    assert.match(stop, /\[FOUNDER_STOP_COLUMN\]:\s*stoppedAt/);
    assert.match(stop, /summary:\s*stopSummary/);
    assert.match(stop, /founderStopSummary\(email,\s*stopReason\)/);
    assert.match(stop, /isMissingFounderStopColumn\(stopErr\)[\s\S]{0,120}stopWrite\(false\)/);
  });

  it("advance reads the column beside the others, and on a plane without it reads the rest", () => {
    const adv = between('if (action === "advance")', "const linked = linkedRead.rows");
    assert.match(adv, /FOUNDER_STOP_COLUMN/);
    assert.match(adv, /isMissingFounderStopColumn\(linkedRead\.error\)[\s\S]{0,80}linkedQuery\(false\)/);
  });

  it("the migration adds the column and backfills with the pattern the fallback reads", () => {
    const sql = read("migrations/20260930150000_her_stop_is_a_column_not_a_sentence.sql");
    assert.match(sql, /alter table public\.missions\s+add column if not exists founder_stopped_at timestamptz;/);
    assert.match(sql, /set founder_stopped_at = updated_at\s+where founder_stopped_at is null\s+and status = 'failed'\s+and summary ~ '\^Stopped by \[\^\[:space:\]@\]\+@\[\^\[:space:\]@\]\+'/);
  });
});
