/**
 * A question longer than the cap was queued as a machine mission.
 *
 * The 2026-08-29 fix taught `shouldQueueClaudeWork` that an interrogative
 * OPENER marks a question in a language that rarely types "?" — but it only
 * consulted that opener when `q.length < 120`. A longer question fell past the
 * branch and returned `{ ok: true }`, and `EmployeeChatView.jsx` queues an
 * `ok` work order immediately: `startMachineMission({ goal: q })`. The goal was
 * the question. That is the same burn the file's own comment records, one size
 * up, and Hebrew questions run long.
 *
 * The Stage 6 routing lane (2026-09-04) does not reach this: it is only
 * consulted after `work.ok` is false, and it answers 503 when the model lane is
 * dark. A gate that stops working when a secret is unset is not a gate.
 *
 * The opposite failure — a long INSTRUCTION read as a question and never
 * queued — is what the cap was protecting, so it is asserted here too. Both
 * directions or neither.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { shouldQueueClaudeWork } from "../src/lib/employee-work-order.js";

const CLAUDE = { executor_uri: "cli://claude-code", agent_id: "a1" };

/* No "?" anywhere in these — punctuation is already handled, with no cap, one
 * branch above. The cap only ever governed messages typed without it. */
const LONG_HEBREW_QUESTION =
  "למה המשימה של הסוכן נכשלה אתמול בלילה כשהוא ניסה לפרוס את השינוי לסביבת הייצור ואף אחד לא קיבל שום התראה על זה עד הבוקר שאחרי";

const LONG_ENGLISH_QUESTION =
  "Why did the deployment mission that ran overnight stop without sending anyone an alert about it before the standup the next morning";

/* Begins with a modal — the polite imperative. This is real work, and it must
 * keep queueing. It is the failure the cap exists to prevent. */
const LONG_INSTRUCTION =
  "Can you refactor the billing module so invoices are generated from the ledger rows instead of the cached totals, and add tests for the proration path";

describe("a long question is not a machine mission", () => {
  it("the fixtures are actually longer than the 120-character cap", () => {
    // Guards the test itself: a fixture that drifts under the cap would pass
    // for the wrong reason and prove nothing about the branch under test.
    assert.ok(LONG_HEBREW_QUESTION.length > 120, `Hebrew fixture is ${LONG_HEBREW_QUESTION.length}`);
    assert.ok(LONG_ENGLISH_QUESTION.length > 120, `English fixture is ${LONG_ENGLISH_QUESTION.length}`);
    assert.ok(LONG_INSTRUCTION.length > 120, `Instruction fixture is ${LONG_INSTRUCTION.length}`);
    for (const s of [LONG_HEBREW_QUESTION, LONG_ENGLISH_QUESTION, LONG_INSTRUCTION]) {
      assert.ok(!s.includes("?"), "fixture must not rely on the punctuation branch");
    }
  });

  it("does not queue a long Hebrew question as work", () => {
    const res = shouldQueueClaudeWork(LONG_HEBREW_QUESTION, CLAUDE);
    assert.equal(res.ok, false, "a question must never become a mission goal");
    assert.equal(res.reason, "question");
  });

  it("does not queue a long English question as work", () => {
    const res = shouldQueueClaudeWork(LONG_ENGLISH_QUESTION, CLAUDE);
    assert.equal(res.ok, false);
    assert.equal(res.reason, "question");
  });

  it("still queues a long instruction that opens with a modal", () => {
    // The opposite failure, and the one the cap was there for. A fix that
    // buys the question case by losing this one has moved the defect, not
    // closed it.
    assert.equal(shouldQueueClaudeWork(LONG_INSTRUCTION, CLAUDE).ok, true);
  });

  it("every Hebrew opener marks a question at any length", () => {
    /* Behavioural, not textual: this cannot be satisfied by renaming a
     * constant or by moving a word between two regexes. Hebrew is the
     * language the 2026-08-29 scar was written in, and every one of its
     * openers is interrogative — none of them can open a work instruction —
     * so none of them may be governed by a length cap. */
    const tail =
      " הסוכן שהעלה את השינוי לסביבת הייצור אתמול בלילה ואף אחד מהצוות לא קיבל שום התראה או הודעה על זה עד מאוחר בבוקר שאחרי בכלל";
    for (const opener of ["למה", "מדוע", "מה", "מתי", "מי", "איך", "האם", "כמה"]) {
      const q = `${opener}${tail}`;
      assert.ok(q.length > 120, `${opener} fixture is only ${q.length} chars`);
      const res = shouldQueueClaudeWork(q, CLAUDE);
      assert.equal(res.ok, false, `"${opener}" opened a question that was queued as work`);
      assert.equal(res.reason, "question", `"${opener}" was not classified as a question`);
    }
  });

  it("leaves short-message behaviour exactly as it was", () => {
    // Downward-only: the change may not alter anything the cap already got
    // right, in either class.
    assert.equal(shouldQueueClaudeWork("What is the status", CLAUDE).reason, "question");
    assert.equal(shouldQueueClaudeWork("למה המשימה נכשלה", CLAUDE).reason, "question");
    assert.equal(shouldQueueClaudeWork("Can you fix the login bug", CLAUDE).reason, "question");
    assert.equal(shouldQueueClaudeWork("Ship the billing fix on main", CLAUDE).ok, true);
  });
});
