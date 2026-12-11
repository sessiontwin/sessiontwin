/**
 * A mission that stops breathing must not park the objective forever.
 *
 * The measured defect: `observeObjectiveAdvance` and
 * `observeObjectivePlanAdvance` both opened with the same three lines — if any
 * mission is "running" or "verifying", skip. Unconditionally. Forever. That is
 * correct while a worker is working and catastrophic the moment one is not.
 * The founder's Mac sleeps, or loses its token, or is closed mid-mission: the
 * row stays "running", every later tick finds it inflight and skips, no close
 * fires because close also refuses while inflight, no escalation fires because
 * the escalate branch is downstream of the skip — and the workspace reports a
 * mission in progress that nothing on earth is progressing.
 *
 * Nobody notices, because the entire promise of the product is that the user stopped
 * watching terminals.
 *
 * The pulse is `leased_at`: `claim_mission_heartbeat` refreshes it on every
 * worker check-in. `claim_next_mission` already treats a lease older than 900s
 * as expired and hands the row to another worker, so the threshold has to sit
 * well above that or it would page their mid-handover.
 *
 * What this must NOT do is decide the mission failed. Silence is UNKNOWN, and
 * auto-failing a quiet worker is the same forbidden auto-verdict as
 * auto-passing a loud one. It asks their once, and only their answer stops it.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const obs = await import(
  pathToFileURL(join(ROOT, "functions/_shared/super-agent-observe-edge.ts")).href
);
const ws = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");

const NOW = Date.parse("2026-08-22T12:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const MIN = 60 * 1000;
const running = (over) => ({ id: "m-1", status: "running", ...over });
const PLAN = [{ title: "Step one", goal: "do it", done_when: "npm-test" }];

const advance = (missions, opts) => obs.observeObjectiveAdvance(missions, opts);
const planAdvance = (missions, opts) =>
  obs.observeObjectivePlanAdvance(PLAN, missions, [], opts);

describe("a mission that went silent does not park the objective forever", () => {
  for (const [name, run] of [["advance", advance], ["plan advance", planAdvance]]) {
    describe(name, () => {
      it("leaves a mission that checked in recently alone", () => {
        const d = run([running({ leased_at: ago(5 * MIN) })], { nowMs: NOW });
        assert.equal(d.action, "skip", JSON.stringify(d));
      });

      it("still waits out a lease handover", () => {
        // claim_next_mission gives another worker the row at 15 minutes. Paging
        // them at 20 would be paging them about the system working.
        const d = run([running({ leased_at: ago(20 * MIN) })], { nowMs: NOW });
        assert.equal(d.action, "skip", "20 minutes of silence is a handover, not a stall");
      });

      it("asks the founder once after an hour of total silence", () => {
        const d = run([running({ leased_at: ago(75 * MIN) })], { nowMs: NOW });
        assert.equal(d.action, "escalate", JSON.stringify(d));
        assert.equal(d.reason, obs.MISSION_STALLED);
        assert.equal(d.mission_id, "m-1");
        assert.equal(d.kind, "judgment");
        assert.match(d.question, /75 minutes/, "the question must carry the measured silence");
      });

      it("never says the mission failed", () => {
        const d = run([running({ leased_at: ago(75 * MIN) })], { nowMs: NOW });
        assert.notEqual(d.action, "reap", "an unanswered stall must not stop anything");
        assert.ok(!("to" in d), "advance may not decide an objective's outcome");
      });

      it("counts from created_at when nothing ever claimed it", () => {
        // A mission enqueued and never picked up parks the objective just as
        // completely as one dropped mid-flight.
        const d = run([running({ leased_at: null, created_at: ago(90 * MIN) })], { nowMs: NOW });
        assert.equal(d.action, "escalate", JSON.stringify(d));
      });

      it("prefers the heartbeat over the birth certificate", () => {
        // Old mission, checking in fine. This is the long-running success case
        // and it must never be interrupted.
        const d = run(
          [running({ created_at: ago(8 * 60 * MIN), leased_at: ago(2 * MIN) })],
          { nowMs: NOW },
        );
        assert.equal(d.action, "skip", "a mission with a live pulse is not stale because it is old");
      });

      it("does not ask twice while the user has not answered", () => {
        const missions = [running({ leased_at: ago(75 * MIN) })];
        const first = run(missions, { nowMs: NOW });
        const again = run(missions, {
          nowMs: NOW,
          openEscalations: [{ id: "a-1", answered: false, pattern: first.pattern }],
        });
        assert.equal(again.action, "skip", JSON.stringify(again));
      });

      it("treats an unreadable clock as unknown, not as a stall", () => {
        const d = run([running({ leased_at: "not a date" })], { nowMs: NOW });
        assert.equal(d.action, "skip", "a parse bug must never page the founder");
      });

      it("treats a missing clock as unknown", () => {
        const d = run([running({})], { nowMs: NOW });
        assert.equal(d.action, "skip");
      });

      it("never pages them about clock skew", () => {
        // A worker host running ahead writes a lease in this plane's future.
        // Further ahead than the stall threshold, deliberately: a check that
        // measured the SIZE of the gap instead of its sign would call this a
        // 90-minute silence and page them about a wristwatch.
        const d = run([running({ leased_at: new Date(NOW + 90 * MIN).toISOString() })], {
          nowMs: NOW,
        });
        assert.equal(d.action, "skip", "negative silence is not silence");
      });

      it("judges nothing when the caller passes no clock", () => {
        const d = run([running({ leased_at: ago(600 * MIN) })], {});
        assert.equal(d.action, "skip", "without a clock there is no measurement to act on");
      });
    });
  }

  describe("their answer does something", () => {
    const stalled = [running({ leased_at: ago(75 * MIN) })];
    const pattern = obs.stalledPattern("m-1");

    it("approve stops that mission, by id, and nothing else", () => {
      const d = advance(stalled, {
        nowMs: NOW,
        answeredEscalations: [{ pattern, answer: "approve" }],
      });
      assert.equal(d.action, "reap", JSON.stringify(d));
      assert.equal(d.mission_id, "m-1");
      assert.match(d.summary, /without a check-in/);
    });

    it("deny leaves it running and ends the questioning", () => {
      const d = advance(stalled, {
        nowMs: NOW,
        answeredEscalations: [{ pattern, answer: "deny" }],
      });
      assert.equal(d.action, "skip", JSON.stringify(d));
      assert.match(d.why, /leave the stalled mission running/);
    });

    it("an answer about a different mission does not silence this one", () => {
      // Per-mission patterns exist for exactly this: one answer, one row.
      const d = advance(stalled, {
        nowMs: NOW,
        answeredEscalations: [{ pattern: obs.stalledPattern("m-other"), answer: "deny" }],
      });
      assert.equal(d.action, "escalate", "the user has never been asked about m-1");
    });
  });

  describe("the caller can actually see the pulse", () => {
    it("advance reads leased_at and created_at off the missions row", () => {
      // Without these columns in the select the observer receives undefined
      // timestamps, returns skip on every branch above, and this whole file
      // passes while the product is unchanged.
      // The literal grew on 2026-09-17 (kind, source, claim_count, lease_holder
      // — the claim-cap sweep's columns); the two pulse columns are what this
      // assertion is about, so it anchors on them and not on the tail.
      // 2026-09-30 (TECH-DEBT E5): the list is named once, as
      // LINKED_MISSION_COLUMNS, because the read is issued with and without
      // `founder_stopped_at`; both issues select the constant.
      assert.match(
        ws,
        /LINKED_MISSION_COLUMNS = "id, status, done_when, goal, summary, leased_at, created_at[^"]*"/,
        "the advance mission read does not fetch the heartbeat",
      );
      assert.match(ws, /\.select\(withMarker \? `\$\{LINKED_MISSION_COLUMNS\}, [^`]*` : LINKED_MISSION_COLUMNS\)/,
        "the advance mission read does not select the column list that carries the heartbeat");
    });

    it("advance hands the observer a clock", () => {
      assert.match(ws, /nowMs: nowMs/, "the observer is called without the tick's clock");
    });

    it("stopping a mission cannot overwrite one that finished on its own", () => {
      // The status guard is the race resolution: an approval answered an hour
      // ago must not clobber a real completion with "stopped".
      const reap = ws.slice(ws.indexOf('decision.action === "reap"'));
      assert.match(
        reap.slice(0, 900),
        /\.in\("status", \["running", "verifying"\]\)/,
        "the stop is not guarded by the mission still being open",
      );
    });
  });
});
