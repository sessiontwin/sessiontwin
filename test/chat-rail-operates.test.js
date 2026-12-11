/**
 * ChatRail operates the company from typed chat — THE-COMPANY §14 §19.
 *
 * Objective, Hire, Approve. Hire opens the existing door (onOpenHire +
 * department_id). It must not invent a hired employee. Soft consent is never
 * Judgment. IAM refusal stays the error text — never a fake success.
 *
 * These tests fail if typed "Hire: engineering" does not route to hire, if
 * "yes"/"ok" become Judgment, if Objective: or Approve:/Deny: stop working,
 * or if a thrown IAM error is swallowed as success.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseObjectiveFromChat,
  parseHireFromChat,
  parseJudgmentFromChat,
  isSoftConsentAttempt,
  isWhatMattersQuery,
  pendingApprovalIdFromSnapshot,
  railScheduleRefusal,
} from "../src/lib/founder-home.js";
import { answerDidNotDo, formatCitations } from "../src/lib/os-ui.js";
import { UNKNOWN } from "../src/lib/honest-display.js";
import { isFounderInstruct } from "../base44/shared/founder-orchestrator.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RAIL = readFileSync(join(ROOT, "src/components/os/ChatRail.jsx"), "utf8");

function sendBody(src) {
  const start = src.indexOf("const send = useCallback");
  const end = src.indexOf("const onSuggestion");
  assert.ok(start >= 0 && end > start, "ChatRail send() must exist");
  return src.slice(start, end);
}

/** The `const send = useCallback(<fn>, [deps])` arrow, paren-balanced — the
 *  technique spa-the-founders-own-words-are-not-reported-as-saved uses for
 *  EmployeeChatView — so the REAL send() runs, not a copy of it. */
function sendArrow(src) {
  const marker = "const send = useCallback(";
  const at = src.indexOf(marker);
  assert.ok(at > -1, "HARNESS: ChatRail send() not found");
  let i = at + marker.length - 1;
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const inner = src.slice(at + marker.length, i);
  return inner.slice(0, inner.lastIndexOf(",", inner.lastIndexOf("["))).trim();
}

/** Run the real send() once with the plane stubbed by `api`; return every
 *  message it rendered. */
async function runSend(text, api) {
  let messages = [];
  const deps = {
    setMessages: (next) => { messages = typeof next === "function" ? next(messages) : next; },
    setInput: () => {},
    setBusy: () => {},
    setPhoneOpen: () => {},
    client: {},
    workspaceId: "w1",
    snapshot: null,
    suggestions: [],
    onInstructComplete: () => {},
    onObjectiveCreated: () => {},
    onJudgmentAnswered: () => {},
    onOpenHire: () => {},
    parseObjectiveFromChat,
    parseHireFromChat,
    parseJudgmentFromChat,
    isSoftConsentAttempt,
    isWhatMattersQuery,
    pendingApprovalIdFromSnapshot,
    railScheduleRefusal,
    isFounderInstruct,
    answerDidNotDo,
    formatCitations,
    UNKNOWN,
    createObjective: async () => ({}),
    approveDecision: async () => ({}),
    fetchFounderInstruct: async () => ({}),
    fetchFounderQuery: async () => ({}),
    ...api,
  };
  const keys = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  const send = new Function(...keys, `return (${sendArrow(RAIL)});`)(...keys.map((k) => deps[k]));
  await send(text);
  return messages;
}

function catchBody(src) {
  const m = src.match(/\n    \} catch \(e\) \{([\s\S]*?)\n    \} finally/);
  assert.ok(m, "ChatRail send() must catch errors");
  return m[1];
}

describe("typed chat operates the company", () => {
  it("Hire: engineering routes to hire with a department_id — never an employee", () => {
    const hire = parseHireFromChat("Hire: engineering");
    assert.deepEqual(hire, { department_id: "engineering" });
    assert.equal("display_name" in hire, false);
    assert.equal("agent_id" in hire, false);
    assert.equal("hired" in hire, false);

    assert.deepEqual(parseHireFromChat("hire engineering"), { department_id: "engineering" });
    assert.deepEqual(parseHireFromChat("Hire: product"), { department_id: "product" });
    assert.deepEqual(parseHireFromChat("Hire: Customer Operations"), { department_id: "cs" });
    assert.equal(parseHireFromChat("Hire:"), null);
    assert.equal(parseHireFromChat("Hire: not-a-department"), null);
    assert.equal(parseHireFromChat("yes"), null);
    assert.equal(parseHireFromChat("Objective: ship billing"), null);

    const send = sendBody(RAIL);
    assert.match(send, /parseHireFromChat\(q\)/);
    assert.match(send, /onOpenHire\?\.\(hire\.department_id\)/);
    assert.ok(
      send.indexOf("parseHireFromChat") < send.indexOf("isFounderInstruct"),
      "typed Hire must not fall through to instruct",
    );
    assert.ok(
      send.indexOf("parseHireFromChat") < send.indexOf("fetchFounderQuery"),
      "typed Hire must not fall through to query",
    );
    assert.doesNotMatch(RAIL, /hireAgent/);
    assert.doesNotMatch(send, /Hired ·|hire complete|joined the team/i);
    assert.match(send, /Nothing has been hired/);
  });

  it("yes / ok still cannot be Judgment — isSoftConsentAttempt stays", () => {
    assert.equal(isSoftConsentAttempt("yes"), true);
    assert.equal(isSoftConsentAttempt("ok"), true);
    assert.equal(parseJudgmentFromChat("yes"), null);
    assert.equal(parseJudgmentFromChat("ok"), null);
    assert.equal(parseHireFromChat("yes"), null);
    assert.equal(parseObjectiveFromChat("yes"), null);

    const send = sendBody(RAIL);
    assert.match(send, /isSoftConsentAttempt\(q\)/);
    assert.match(send, /is not Judgment/);
    assert.ok(
      send.indexOf("parseJudgmentFromChat") < send.indexOf("isSoftConsentAttempt"),
      "explicit Approve:/Deny: must be tried before teaching the format",
    );
  });

  it("Objective: still creates an objective", () => {
    assert.deepEqual(parseObjectiveFromChat("Objective: ship the billing fix"), {
      statement: "ship the billing fix",
      target: null,
    });
    assert.equal(parseHireFromChat("Objective: ship the billing fix"), null);
    assert.equal(parseJudgmentFromChat("Objective: ship the billing fix"), null);

    const send = sendBody(RAIL);
    assert.match(send, /parseObjectiveFromChat\(q\)/);
    assert.match(send, /createObjective\(/);
    assert.match(send, /onObjectiveCreated/);
  });

  it("Approve: / Deny: still records Judgment", () => {
    assert.deepEqual(parseJudgmentFromChat("Approve: ap-123"), {
      approvalId: "ap-123",
      answer: "approve",
    });
    assert.deepEqual(parseJudgmentFromChat("Deny: ap-123"), {
      approvalId: "ap-123",
      answer: "deny",
    });
    assert.equal(parseHireFromChat("Approve: ap-123"), null);
    assert.equal(isSoftConsentAttempt("Approve: ap-123"), false);

    const send = sendBody(RAIL);
    assert.match(send, /parseJudgmentFromChat\(q\)/);
    assert.match(send, /approveDecision\(/);
    assert.match(send, /onJudgmentAnswered/);
  });

  it("a thrown IAM error is shown, not swallowed as success", async () => {
    const send = sendBody(RAIL);
    const throws = send.match(/if \(res\?\.error\) throw new Error\(res\.error\)/g) || [];
    assert.equal(
      throws.length,
      2,
      "createObjective and approveDecision must throw the IAM error text",
    );
    assert.ok(
      send.indexOf("createObjective") < send.indexOf("if (res?.error) throw new Error(res.error)"),
      "createObjective refusal must throw before any success line",
    );

    const caught = catchBody(RAIL);
    assert.match(caught, /e\.message/);
    assert.doesNotMatch(
      caught,
      /Objective recorded|Judgment recorded|Nothing has been hired|joined the team|hire complete/i,
    );

    /* EXECUTED, not simulated (audit F129). This used to throw and catch
     * its own Error, which could never fail: moving `if (res?.error) throw`
     * below the success line passed every ChatRail suite. The real send()
     * now runs against a plane that refuses. */
    const said = (msgs) => msgs.filter((m) => m.role === "os").map((m) => m.text);

    const approve = await runSend("Approve: ap-12345678", {
      approveDecision: async () => ({ error: "forbidden" }),
    });
    assert.ok(said(approve).includes("forbidden"), `the refusal is not shown: ${JSON.stringify(said(approve))}`);
    assert.ok(!said(approve).some((t) => /Judgment recorded/.test(t)),
      `an IAM-refused approval printed a recorded Judgment: ${JSON.stringify(said(approve))}`);

    const thrown = Object.assign(new Error("forbidden"), { status: 403 });
    const deny = await runSend("Deny: ap-12345678", {
      approveDecision: async () => { throw thrown; },
    });
    assert.deepEqual(said(deny), ["forbidden"]);

    const objective = await runSend("Objective: ship the billing fix", {
      createObjective: async () => ({ error: "forbidden" }),
    });
    assert.ok(said(objective).includes("forbidden"));
    assert.ok(!said(objective).some((t) => /Objective recorded/.test(t)),
      `an IAM-refused objective printed a recorded Objective: ${JSON.stringify(said(objective))}`);

    // The harness is not blind: an answered approval does print its line.
    const ok = await runSend("Approve: ap-12345678", { approveDecision: async () => ({ ok: true }) });
    assert.ok(said(ok).some((t) => /Judgment recorded: approve/.test(t)), `HARNESS: ${JSON.stringify(said(ok))}`);
  });
});
