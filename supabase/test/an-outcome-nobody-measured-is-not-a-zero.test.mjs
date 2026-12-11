/**
 * `mission_outcomes` GETS ITS FIRST WRITER, AND ITS FIRST CHANCE TO LIE.
 *
 * The table has six numeric columns the founder would read to decide whether
 * the machine is safe to leave running overnight. Every one of them has a
 * value that means "we did not measure this" and a value that means "we
 * measured it and it was zero", and they are not the same value.
 *
 * A writer that reaches for 0 whenever it does not know produces a ledger
 * saying every mission was free, instant, uninterrupted and broke nothing.
 * That ledger would be green for ever and worth nothing. These tests hold the
 * distinction column by column.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const mo = await import(pathToFileURL(join(ROOT, "functions/_shared/mission-outcome-write.ts")).href);
const { missionOutcomeRow, writeMissionOutcome, isMissingOutcomesRelation, OUTCOME_VERDICTS } = mo;

const BASE = {
  workspaceId: "w1",
  missionId: "m1",
  employeeId: "a1",
  workflowKind: "machine_queue",
  verdict: "PASS",
  humanTouches: 0,
};

describe("the row", () => {
  it("copies the decided verdict and the mission's own kind", () => {
    const r = missionOutcomeRow(BASE);
    assert.equal(r.verdict, "PASS");
    assert.equal(r.workflow_kind, "machine_queue");
    assert.equal(r.employee_id, "a1");
  });

  it("refuses a word outside the closed four", () => {
    for (const bad of ["passed", "ok", "SUCCESS", "", null, "pass"]) {
      assert.equal(missionOutcomeRow({ ...BASE, verdict: bad }), null, `${bad} must not become an outcome`);
    }
    for (const good of OUTCOME_VERDICTS) {
      assert.ok(missionOutcomeRow({ ...BASE, verdict: good }));
    }
  });

  it("refuses a row that cannot say which mission it is about", () => {
    assert.equal(missionOutcomeRow({ ...BASE, missionId: "" }), null);
    assert.equal(missionOutcomeRow({ ...BASE, workspaceId: null }), null);
  });
});

describe("NULL means NOT_MEASURED, and 0 means measured", () => {
  it("an absent attempt_cost leaves every cost column NULL — never 0", () => {
    const r = missionOutcomeRow(BASE);
    assert.equal(r.cost_usd, null);
    assert.equal(r.tokens, null);
    assert.equal(r.wall_clock_seconds, null);
    assert.notEqual(r.cost_usd, 0);
    assert.notEqual(r.tokens, 0);
  });

  it("TOKENS ARE BOTH HALVES OR NEITHER — output alone is a different quantity", () => {
    assert.equal(missionOutcomeRow({ ...BASE, attemptCost: { output_tokens: 812 } }).tokens, null);
    assert.equal(missionOutcomeRow({ ...BASE, attemptCost: { input_tokens: 9392 } }).tokens, null);
    assert.equal(
      missionOutcomeRow({ ...BASE, attemptCost: { input_tokens: 9392, output_tokens: 812 } }).tokens,
      10204,
    );
  });

  it("a measured zero cost survives as 0 — the distinction cuts both ways", () => {
    assert.equal(missionOutcomeRow({ ...BASE, attemptCost: { usd: 0 } }).cost_usd, 0);
  });

  it("session_seconds and regressions are ALWAYS null — nothing measures either", () => {
    const r = missionOutcomeRow({ ...BASE, attemptCost: { usd: 1, input_tokens: 2, output_tokens: 3, wall_seconds: 27.016 } });
    assert.equal(r.session_seconds, null);
    assert.equal(r.regressions, null);
    assert.equal(r.wall_clock_seconds, 27, "wall time IS measured and is rounded to the column's integer");
  });

  it("human_touches is a COUNT and must be present — a null count refuses the row", () => {
    assert.equal(missionOutcomeRow({ ...BASE, humanTouches: null }), null);
    assert.equal(missionOutcomeRow({ ...BASE, humanTouches: 0 }).human_touches, 0);
    assert.equal(missionOutcomeRow({ ...BASE, humanTouches: 3 }).human_touches, 3);
  });

  it("the migration made regressions nullable rather than letting the writer invent a 0", () => {
    const sql = readFileSync(
      join(ROOT, "migrations/20260906123000_the_first_writer_of_an_outcome_cannot_count_regressions.sql"),
      "utf8",
    );
    assert.match(sql, /alter column regressions drop not null/);
    assert.match(sql, /alter column regressions drop default/, "a default 0 under a nullable column is the same fiction with one more step");
  });
});

describe("the write cannot break a verdict", () => {
  const fakeClient = (opts) => ({
    from(table) {
      return {
        select() {
          return {
            eq() {
              return {
                eq() {
                  return Promise.resolve(opts.countError ? { error: { message: "boom" } } : { count: opts.count ?? 0, error: null });
                },
              };
            },
          };
        },
        insert() {
          return Promise.resolve({ error: opts.insertError ?? null });
        },
      };
    },
  });

  it("records when everything works", async () => {
    const r = await writeMissionOutcome(fakeClient({ count: 2 }), BASE);
    assert.deepEqual(r, { outcome_recorded: true, outcome_status: "recorded" });
  });

  it("AN UNREADABLE TOUCH COUNT WRITES NOTHING — it does not write a 0", async () => {
    const r = await writeMissionOutcome(fakeClient({ countError: true }), BASE);
    assert.equal(r.outcome_recorded, false);
    assert.equal(r.outcome_status, "outcome_touches_unreadable");
  });

  it("an unmigrated plane is a NAMED status, not a throw", async () => {
    const r = await writeMissionOutcome(
      fakeClient({ insertError: { code: "42P01", message: 'relation "mission_outcomes" does not exist' } }),
      BASE,
    );
    assert.equal(r.outcome_status, "outcome_relation_missing");
  });

  it("a second verify on the same mission is already_recorded, not an error", async () => {
    const r = await writeMissionOutcome(fakeClient({ insertError: { code: "23505", message: "duplicate key" } }), BASE);
    assert.equal(r.outcome_status, "already_recorded");
  });

  it("it never throws, whatever the client does — and says WHICH read died", async () => {
    // A client that explodes on the first `from` kills the touch count, and
    // that is the honest word: we could not count their interruptions, so no row.
    const exploding = { from() { throw new Error("kaboom"); } };
    const r = await writeMissionOutcome(exploding, BASE);
    assert.equal(r.outcome_recorded, false);
    assert.equal(r.outcome_status, "outcome_touches_unreadable");

    // A client that counts fine and then explodes on the INSERT is a different
    // fact and gets a different word. Collapsing the two would hide which half
    // of the write is broken.
    let call = 0;
    const explodingInsert = {
      from() {
        call += 1;
        if (call === 1) {
          return { select: () => ({ eq: () => ({ eq: () => Promise.resolve({ count: 1, error: null }) }) }) };
        }
        throw new Error("kaboom on insert");
      },
    };
    const r2 = await writeMissionOutcome(explodingInsert, BASE);
    assert.equal(r2.outcome_recorded, false);
    assert.equal(r2.outcome_status, "outcome_write_failed");
  });

  it("no client at all is a word, not a crash", async () => {
    assert.equal((await writeMissionOutcome(null, BASE)).outcome_status, "outcome_no_client");
  });

  it("42P01 is recognised by code and by message", () => {
    assert.equal(isMissingOutcomesRelation({ code: "42P01" }), true);
    assert.equal(isMissingOutcomesRelation({ message: 'relation "mission_outcomes" does not exist' }), true);
    assert.equal(isMissingOutcomesRelation({ message: "some other failure" }), false);
    assert.equal(isMissingOutcomesRelation(null), false);
  });
});

describe("the wire", () => {
  it("verify writes the outcome AFTER the verdict is committed, and reports what happened", () => {
    const src = readFileSync(join(ROOT, "functions/verify/index.ts"), "utf8");
    const insertAt = src.indexOf('.insert({ ...decision.row');
    const outcomeAt = src.indexOf("const outcome = await writeMissionOutcome(");
    assert.ok(insertAt > 0 && outcomeAt > insertAt, "the outcome must not be written before the verdict exists");
    assert.ok(src.includes("...outcome,"), "the response says whether it landed");
  });

  it("it reads the mission's kind, so workflow_kind is measured rather than labelled", () => {
    const src = readFileSync(join(ROOT, "functions/verify/index.ts"), "utf8");
    // `claim_count` rides the same read since audit F249 (it scopes skills_granted).
    assert.match(src, /select\("id, status, workspace_id, executor, agent_id, kind, claim_count"\)/);
  });
});
