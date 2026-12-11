/**
 * A stall question may not state a frozen duration in the present tense.
 *
 * The measured defect (2026-09-28): `inflightDecision` wrote
 * "A mission has been running for 75 minutes without a single check-in" into
 * `approvals.question` at the tick that raised it. The row is read days later,
 * and the sentence kept saying "has been running for 75 minutes" — a claim
 * about NOW that stopped being true one tick after it was written, shown beside
 * a Needs You list whose own measurement had moved on to thousands of minutes.
 *
 * The fix anchors the text to instants and carries them as fields:
 *   · `silent_since` — the last pulse (leased_at, else created_at), ISO
 *   · `mission_started_at` — the row's created_at, ISO, or null
 *   · `raised_at` — the server clock the question was raised on, ISO
 * The minutes stay (the older suite pins "75 minutes" and is not weakened),
 * but in the past tense, bound to `raised_at`.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.parse("2026-08-22T12:00:00.000Z");
const MIN = 60 * 1000;
const ago = (ms) => new Date(NOW - ms).toISOString();
const PLAN = [{ title: "Step one", goal: "do it", done_when: "npm-test" }];

let obs;
before(async () => {
  obs = await import(
    pathToFileURL(join(ROOT, "functions/_shared/super-agent-observe-edge.ts")).href
  );
});

for (const name of ["advance", "plan advance"]) {
  describe(`${name}: the stall question is anchored to times, not frozen in the present`, () => {
    let d;
    before(() => {
      const missions = [{
        id: "m-1",
        status: "running",
        created_at: ago(3 * 60 * MIN),
        leased_at: ago(75 * MIN),
      }];
      d = name === "advance"
        ? obs.observeObjectiveAdvance(missions, { nowMs: NOW })
        : obs.observeObjectivePlanAdvance(PLAN, missions, [], { nowMs: NOW });
    });

    it("escalates (premise)", () => {
      assert.equal(d.action, "escalate", JSON.stringify(d));
      assert.equal(d.reason, obs.MISSION_STALLED);
    });

    it("does not say 'has been running for N minutes'", () => {
      assert.doesNotMatch(
        d.question,
        /has been running for \d+ minutes/,
        "a present-tense duration baked into stored text is false one tick later",
      );
    });

    it("binds the minutes to the moment it was raised, in the past tense", () => {
      assert.match(d.question, /had not checked in for 75 minutes when this was raised/, d.question);
    });

    it("keeps every instant out of the sentence — they ride on the item's fields", () => {
      assert.doesNotMatch(d.question, /\d{4}-\d{2}-\d{2}T/, "an ISO instant in the question splits the Twin's precedent key");
    });

    it("folds to ONE Twin precedent key whatever the minutes and whenever it is raised", async () => {
      const { patternOf } = await import(pathToFileURL(join(ROOT, "functions/_shared/twin-edge.ts")).href);
      const other = name === "advance"
        ? obs.observeObjectiveAdvance(
          [{ id: "m-9", status: "running", created_at: ago(9000 * MIN), leased_at: ago(8445 * MIN) }],
          { nowMs: NOW + 5 * 24 * 60 * MIN },
        )
        : obs.observeObjectivePlanAdvance(
          PLAN,
          [{ id: "m-9", status: "running", created_at: ago(9000 * MIN), leased_at: ago(8445 * MIN) }],
          [],
          { nowMs: NOW + 5 * 24 * 60 * MIN },
        );
      assert.equal(other.action, "escalate", JSON.stringify(other));
      assert.equal(patternOf(d.question), patternOf(other.question),
        "two stall questions are one precedent class; a key that differs per question can never reach TWIN_MIN_SAMPLE");
    });

    it("carries silent_since, mission_started_at and raised_at on the item", () => {
      assert.equal(d.silent_since, ago(75 * MIN));
      assert.equal(d.mission_started_at, ago(3 * 60 * MIN));
      assert.equal(d.raised_at, new Date(NOW).toISOString());
    });

    it("stays inside the approvals.question column bound (1..1000)", () => {
      assert.ok(d.question.length >= 1 && d.question.length <= 1000, String(d.question.length));
    });
  });
}

describe("a mission nobody ever claimed: silence counts from created_at", () => {
  let d;
  before(async () => {
    obs = obs || await import(
      pathToFileURL(join(ROOT, "functions/_shared/super-agent-observe-edge.ts")).href
    );
    d = obs.observeObjectiveAdvance(
      [{ id: "m-2", status: "running", leased_at: null, created_at: ago(90 * MIN) }],
      { nowMs: NOW },
    );
  });
  it("silent_since equals mission_started_at", () => {
    assert.equal(d.action, "escalate", JSON.stringify(d));
    assert.equal(d.silent_since, ago(90 * MIN));
    assert.equal(d.mission_started_at, ago(90 * MIN));
  });
});
