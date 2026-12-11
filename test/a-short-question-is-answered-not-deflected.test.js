/**
 * Stage 1 — a short question to an employee is answered from the ledger.
 *
 * Before 2026-08-29, `shouldQueueClaudeWork` returned `reason: "question"` and
 * NOTHING consumed it: the chat ladder fell through to founder_query, whose
 * fallback names five company topics — a deflection labelled `recorded`, aimed
 * at a founder asking about the one employee the user is talking to. The facts to
 * answer were already fetched by the same file's own watch loop.
 *
 * Two smaller defects rode along and are pinned here too:
 *   · the watch dedupe compared text alone, swallowing the `seq` that
 *     formatMissionReport returns precisely so equal titles still advance;
 *   · the poll cadence was a hardcoded 5000 beside a module whose header says
 *     it owns that number.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  answerEmployeeQuestion,
  answerFromMissionDetail,
  cardForMission,
  classifyEmployeeQuestion,
} from "../src/lib/employee-chat-facts.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const view = readFileSync(join(root, "src/components/os/views/EmployeeChatView.jsx"), "utf8");

describe("a question is a question without the punctuation", () => {
  it("Hebrew and opener-led questions do not become missions (review 2026-08-29)", async () => {
    const { shouldQueueClaudeWork } = await import("../src/lib/employee-work-order.js");
    const agent = { executor_uri: "cli://claude-code" };
    assert.equal(shouldQueueClaudeWork("למה המשימה נכשלה", agent).reason, "question");
    assert.equal(shouldQueueClaudeWork("What is happening with the deploy", agent).reason, "question");
    assert.equal(shouldQueueClaudeWork("Did the tests pass this morning", agent).reason, "question");
    // Request-forms stay work on purpose — "can you" is an instruction.
    assert.equal(shouldQueueClaudeWork("Ship the billing fix on main", agent).ok, true);
  });
});

describe("classifyEmployeeQuestion", () => {
  it("routes failure, progress, steps and cost — and nothing else", () => {
    assert.equal(classifyEmployeeQuestion("Why did the auth mission fail?"), "why_failed");
    assert.equal(classifyEmployeeQuestion("למה זה נכשל?"), "why_failed");
    assert.equal(classifyEmployeeQuestion("What are you working on?"), "working_on");
    assert.equal(classifyEmployeeQuestion("מה קורה עם המשימה?"), "working_on");
    assert.equal(classifyEmployeeQuestion("What did you do today?"), "steps");
    assert.equal(classifyEmployeeQuestion("How much did that cost?"), "cost");
    assert.equal(classifyEmployeeQuestion("Do you like your job?"), null);
    assert.equal(classifyEmployeeQuestion(""), null);
  });
});

describe("answerFromMissionDetail — §38 wording", () => {
  const base = { mission: { id: "m-12345678", goal: "fix the auth tests", status: "failed", last_error: "2 assertions failed" } };

  it("a failed mission is explained from the row, and completed is never PASS", () => {
    const out = answerFromMissionDetail("why_failed", base, { name: "Sarah" });
    assert.match(out.text, /stopped as failed/);
    assert.match(out.text, /2 assertions failed/);
    assert.match(out.text, /No Verdict row/);
    assert.match(out.cite, /Mission m-12345/);
  });

  it("a FAIL Verdict outranks the worker's story", () => {
    const detail = {
      mission: { id: "m-1", goal: "ship it", status: "completed" },
      verdict: { passed: false, summary: "suite red on clean checkout" },
    };
    const out = answerFromMissionDetail("why_failed", detail, {});
    assert.match(out.text, /did not pass its Verdict/);
    assert.match(out.text, /independent grade/);
  });

  it("asking why a passing mission failed corrects the premise", () => {
    const detail = { mission: { id: "m-1", goal: "ship it", status: "completed" }, verdict: { passed: true } };
    const out = answerFromMissionDetail("why_failed", detail, {});
    assert.match(out.text, /did not fail/);
  });

  it("working_on distinguishes a held lease from an unclaimed queue", () => {
    const held = answerFromMissionDetail("working_on", {
      mission: { id: "m-1", goal: "ship it", status: "running", lease_holder: "mac-1" },
      steps: [{ title: "running the suite" }],
    }, { name: "Sarah" });
    assert.match(held.text, /holds the lease/);
    assert.match(held.text, /running the suite/);
    const queued = answerFromMissionDetail("working_on", {
      mission: { id: "m-1", goal: "ship it", status: "running" },
    }, {});
    assert.match(queued.text, /nothing has claimed it/);
  });
});

describe("answerEmployeeQuestion", () => {
  it("a non-question returns null so the ladder falls through unchanged", async () => {
    const out = await answerEmployeeQuestion({ question: "hello there friend?", ctx: { missionId: "m-1" }, snapshot: {} });
    assert.equal(out, null);
  });

  it("no linked mission is an honest nothing, not a company menu", async () => {
    const out = await answerEmployeeQuestion({ question: "why did it fail?", ctx: { name: "Sarah", missionId: null }, snapshot: {} });
    assert.match(out.text, /no mission linked/);
    assert.doesNotMatch(out.text, /Judgment|headcount|departments/);
  });

  it("an unreachable detail says so instead of guessing", async () => {
    const out = await answerEmployeeQuestion({
      question: "why did it fail?",
      ctx: { missionId: "m-x" },
      snapshot: { mission_cards: [] },
      fetchDetail: async () => null,
    });
    assert.match(out.text, /could not be read/);
    assert.match(out.text, /guessing is not an answer/);
  });

  it("cost answers from the card without a detail fetch", async () => {
    const snapshot = { mission_cards: [{ id: "m-c", goal: "billing", cost_usd: 0.08, cost_source: "meter" }] };
    const out = await answerEmployeeQuestion({ question: "how much did it cost?", ctx: { missionId: "m-c" }, snapshot });
    assert.match(out.text, /\$0\.08/);
    assert.match(out.text, /meter/);
  });

  it("cardForMission matches by id or mission_id", () => {
    const snap = { mission_cards: [{ id: "a", mission_id: "a" }, { id: "b", mission_id: "b" }] };
    assert.equal(cardForMission(snap, "b").id, "b");
    assert.equal(cardForMission(snap, "zzz"), null);
    assert.equal(cardForMission({}, "a"), null);
  });
});

describe("the chat ladder consumes reason:question (structural)", () => {
  const send = view.slice(view.indexOf("const send = useCallback"), view.indexOf("const onSuggestion"));

  it("the question rung sits after the work order and before the blocked reasons", () => {
    const rung = send.indexOf('work.reason === "question"');
    const blocked = send.indexOf('work.reason === "cursor_blocked"');
    assert.ok(rung > 0, "the question rung exists inside send()");
    assert.ok(blocked > rung, "question is consumed before the blocked-reason replies");
    assert.match(send, /answerEmployeeQuestion\(/);
  });

  it("the watch loop advances on seq, not text alone, and owns no private cadence", () => {
    assert.match(view, /report\.seq/);
    assert.match(view, /MISSION_POLL_MS/);
    assert.doesNotMatch(view, /setInterval\(tick, 5000\)/);
  });
});
