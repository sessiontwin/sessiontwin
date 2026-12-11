/**
 * ONE DEFINITION OF A FINISHED MISSION (debt E2, 2026-09-29).
 *
 * The Edge had three answers to "is this mission finished?": verify/index.ts
 * and report/index.ts said four words, the Super Agent observer said three.
 * The observer's copy left out `inconclusive`, which migration 20260901130000
 * added to `close_mission`, so an objective holding an `inconclusive` mission
 * answered "a mission is in an unrecognized status — refuse to grade" for as
 * long as that mission existed — even after the founder denied recovery.
 *
 * Decided 2026-09-29: an `inconclusive` close is TERMINAL for the observer and
 * everywhere else. A finished mission is finished; it is just not graded PASS.
 * It is still not a FAILURE, so it never spends a retry.
 *
 * The vocabulary is read from the migration, not restated here: if a fifth
 * close word is ever added to `close_mission`, this suite goes red until
 * `_shared/mission-status.ts` learns it.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

const status = await load("functions/_shared/mission-status.ts");
const obs = await load("functions/_shared/super-agent-observe-edge.ts");
const brain = await load("functions/_shared/company-brain-edge.ts");

const MIGRATION = "migrations/20260901130000_a_mission_nothing_measured_is_not_a_failed_mission.sql";

/** The words inside `if p_status not in (...)` of the migration's function body. */
function closeWordsFromMigration() {
  const sql = read(MIGRATION);
  const m = sql.match(/^\s*if p_status not in \(([^)]*)\) then/m);
  assert.ok(m, `${MIGRATION} no longer carries the close_mission allow-list`);
  return m[1].split(",").map((w) => w.trim().replace(/^'|'$/g, ""));
}

const DENIED = {
  id: "ap-deny",
  pattern: obs.escalationPattern(obs.RECOVERY_EXHAUSTED),
  answer: "deny",
  answered_by: "human",
  answered_at: "2026-09-29T10:00:00Z",
};

describe("the close vocabulary is the migration's, once", () => {
  it("CLOSE_MISSION_STATUSES is exactly close_mission's allow-list in 20260901130000", () => {
    assert.deepEqual([...status.CLOSE_MISSION_STATUSES].sort(), closeWordsFromMigration().sort());
  });

  it("a finished mission is a closed one: TERMINAL is the close vocabulary", () => {
    assert.deepEqual([...status.TERMINAL_MISSION_STATUSES], [...status.CLOSE_MISSION_STATUSES]);
    assert.ok(status.isTerminalMissionStatus("inconclusive"));
    assert.ok(!status.isTerminalMissionStatus("INCONCLUSIVE"), "verdict words are not statuses");
    assert.ok(!status.isTerminalMissionStatus("running"));
    assert.ok(!status.isTerminalMissionStatus(undefined));
  });

  it("inconclusive is finished but not a failure — it never spends a retry", () => {
    assert.ok(!status.FAILED_MISSION_STATUSES.includes("inconclusive"));
  });

  it("the observer and the brain re-export the one definition, not copies", () => {
    assert.equal(obs.TERMINAL_MISSION_STATUSES, status.TERMINAL_MISSION_STATUSES);
    assert.equal(obs.OPEN_MISSION_STATUSES, status.OPEN_MISSION_STATUSES);
    assert.equal(obs.FAILED_MISSION_STATUSES, status.FAILED_MISSION_STATUSES);
    assert.equal(brain.OPEN_MISSION_STATUSES, status.OPEN_MISSION_STATUSES);
    assert.equal(brain.FAILED_MISSION_STATUSES, status.FAILED_MISSION_STATUSES);
  });

  for (const rel of ["functions/verify/index.ts", "functions/report/index.ts"]) {
    it(`${rel} imports the vocabulary and restates none of it`, () => {
      const src = read(rel);
      assert.match(src, /from "\.\.\/_shared\/mission-status\.ts"/);
      assert.doesNotMatch(src, /\[\s*"completed",\s*"failed",\s*"refused"/);
      assert.doesNotMatch(src, /new Set\(\[\s*"completed"/);
    });
  }
});

describe("the observer treats an inconclusive close as terminal", () => {
  it("their deny closes an objective whose last mission closed inconclusive", () => {
    const missions = [
      { id: "m1", status: "failed" },
      { id: "m2", status: "failed" },
      { id: "m3", status: "inconclusive" },
    ];
    const d = obs.observeObjectiveClose(missions, [], { answeredEscalations: [DENIED] });
    assert.equal(d.action, "close", d.why);
    assert.equal(d.to, "failed");
    assert.equal(d.approval_id, "ap-deny");
  });

  it("an inconclusive mission with no escalation stays open for them, not 'unrecognized'", () => {
    const d = obs.observeObjectiveClose([{ id: "m1", status: "inconclusive" }], [], {});
    assert.equal(d.action, "none");
    assert.doesNotMatch(d.why, /unrecognized status/);
  });

  it("a PASS Verdict over an inconclusive mission still closes achieved", () => {
    const d = obs.observeObjectiveClose(
      [{ id: "m1", status: "inconclusive" }],
      [{ id: "v1", mission_id: "m1", passed: true }],
      {},
    );
    assert.equal(d.action, "close");
    assert.equal(d.to, "achieved");
  });

  it("a genuinely unknown status is still refused, not graded", () => {
    const d = obs.observeObjectiveClose([{ id: "m1", status: "banana" }], [], {
      answeredEscalations: [DENIED],
    });
    assert.equal(d.action, "none");
    assert.match(d.why, /unrecognized status/);
  });

  it("advance does not count an inconclusive close as a failure", () => {
    const d = obs.observeObjectiveAdvance([{ id: "m1", status: "inconclusive" }], {});
    assert.equal(d.action, "skip");
  });
});
