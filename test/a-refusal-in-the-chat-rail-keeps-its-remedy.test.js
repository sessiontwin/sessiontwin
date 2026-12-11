/**
 * A REFUSAL IN THE CHAT RAIL KEEPS ITS REMEDY — §38.
 *
 * `workspace/index.ts` refuses `founder_instruct` with a non-2xx status, and
 * four of those refusals carry a `blocked.do` that names the way out:
 *
 *   400 "repository required — …"                       do "Register owner/name, then instruct again"
 *   403 "repository not registered for this workspace"  do "Register the repo before instruct"
 *   409 held by a rule (policyStartRefusal)             do "Change or retire the rule in Setup · Policies, …"
 *   409 more active rules than a start reads            do POLICIES_TRUNCATED_BLOCK.do
 *
 * `ChatRail` appended `blocked.do` only when `fetchFounderInstruct` RESOLVED
 * with an error body. It never does on the Supabase plane: every non-2xx is
 * THROWN by `supabase-os-client.js` (`err.response = { data, status }`), and
 * `web/api.js invokeError` rethrows it with the body at `e.data`. The outer
 * catch rendered `e.message` alone, so the founder read what stopped them and
 * never what to do.
 *
 * The bodies below are not invented: the HARNESS test reads each `do` and
 * `error` literal out of `workspace/index.ts` and fails if the server stops
 * sending it, so this file cannot drift into grading a shape nobody sends.
 *
 * NOT COVERED, AND WHY: the run-cap 402 from this action is
 * `{ error: runCapRefusal(plan), upgrade: true }` with no `blocked`, so the
 * free founder at their cap still reads only "Started-run limit reached on the
 * free plan". `runCapRemedy` reaches their only once that server branch sends
 * `blocked.do` (edge territory). The last test pins that the rail tells that
 * refusal in the server's words and invents nothing.
 *
 * These tests run the REAL `send()` out of ChatRail.jsx (the paren-balanced
 * extraction `chat-rail-operates.test.js` uses), against the REAL
 * `fetchFounderInstruct` → `invoke` → `invokeError` chain, with only the
 * network stubbed in the exact shape `supabase-os-client.js` throws. The
 * assertion is on the message a founder would read.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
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
import { fetchFounderInstruct } from "../src/lib/os-api.js";
import { isFounderInstruct } from "../base44/shared/founder-orchestrator.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RAIL = readFileSync(join(ROOT, "src/components/os/ChatRail.jsx"), "utf8");

const INSTRUCTION = "Check the failing build on acme/api and handle it";
const EDGE = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");

/* The refusal bodies `founder_instruct` sends today, copied from index.ts and
 * checked against it below. */
const NOT_REGISTERED = {
  status: 403,
  body: {
    error: "repository not registered for this workspace",
    blocked: {
      missing: "registered repo",
      why: "repository not registered for this workspace",
      do: "Register the repo before instruct",
    },
  },
};
const REPO_REQUIRED = {
  status: 400,
  body: {
    error: "repository required — register a repo and bind it to this employee",
    blocked: {
      missing: "registered repo",
      why: "machine work needs one owner/name repo",
      do: "Register owner/name, then instruct again",
    },
  },
};
const HELD_BY_RULE = {
  status: 409,
  body: {
    error: "Held by your rule — the company is asking you first.",
    reason: "policy",
    policy_id: "p1",
    blocked: {
      missing: "founder judgment",
      why: "A rule you wrote asks you before this work starts.",
      do: "Change or retire the rule in Setup · Policies, then start the work again.",
    },
  },
};
const RUN_CAP_TODAY = {
  status: 402,
  body: { error: "Started-run limit reached on the free plan", upgrade: true },
};

/** The `const send = useCallback(<fn>, [deps])` arrow, paren-balanced. */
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

/** Run the real send() once; return every message it rendered and whether
 *  the shell was told work completed. */
async function runSend(text, { client = {}, fetchFounderInstruct: fi }) {
  let messages = [];
  let completed = 0;
  const deps = {
    setMessages: (next) => { messages = typeof next === "function" ? next(messages) : next; },
    setInput: () => {},
    setBusy: () => {},
    setPhoneOpen: () => {},
    client,
    workspaceId: "w1",
    snapshot: null,
    suggestions: [],
    onInstructComplete: () => { completed += 1; },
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
    createObjective: async () => { throw new Error("HARNESS: wrong branch (objective)"); },
    approveDecision: async () => { throw new Error("HARNESS: wrong branch (judgment)"); },
    fetchFounderInstruct: fi,
    fetchFounderQuery: async () => { throw new Error("HARNESS: wrong branch (query)"); },
  };
  const keys = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  const send = new Function(...keys, `return (${sendArrow(RAIL)});`)(...keys.map((k) => deps[k]));
  await send(text);
  return { messages, completed };
}

/** A client whose `functions.invoke` throws exactly as
 *  `supabase-os-client.js` does on a non-2xx: `new Error(json.error)` with
 *  `err.response = { data: json, status }`. */
function refusingClient(body, status) {
  const calls = [];
  return {
    calls,
    functions: {
      async invoke(name, data) {
        calls.push({ name, data });
        const err = new Error(body?.error || `Supabase ${name} failed (${status})`);
        err.response = { data: body, status };
        throw err;
      },
    },
  };
}

const osText = (messages) => messages.filter((m) => m.role === "os").map((m) => m.text).join("\n");

describe("a refused founder_instruct keeps the remedy the server sent", () => {
  it("HARNESS: the instruction reaches founder_instruct, and every body here is one index.ts sends", () => {
    assert.equal(isFounderInstruct(INSTRUCTION), true);
    for (const { body } of [NOT_REGISTERED, REPO_REQUIRED, HELD_BY_RULE]) {
      assert.ok(EDGE.includes(`do: ${JSON.stringify(body.blocked.do)}`),
        `HARNESS: index.ts no longer sends do ${JSON.stringify(body.blocked.do)} — this test would grade an invented body`);
      assert.ok(EDGE.includes(JSON.stringify(body.error)),
        `HARNESS: index.ts no longer sends error ${JSON.stringify(body.error)}`);
    }
    assert.ok(EDGE.includes("if (instructRun.status === \"capped\")"), "HARNESS: founder_instruct's run-cap branch moved");
    assert.ok(EDGE.includes("runCapRefusal(workspace?.plan)"), "HARNESS: the run-cap sentence is no longer runCapRefusal");
  });

  for (const [name, refusal] of [
    ["403 repository not registered", NOT_REGISTERED],
    ["400 repository required", REPO_REQUIRED],
    ["409 held by the founder's own rule", HELD_BY_RULE],
  ]) {
    it(`${name}, through the real invoke chain: the founder reads the remedy`, async () => {
      const client = refusingClient(refusal.body, refusal.status);
      const { messages, completed } = await runSend(INSTRUCTION, { client, fetchFounderInstruct });
      assert.equal(client.calls.length, 1, "HARNESS: the plane was not asked — this would measure nothing");
      assert.equal(client.calls[0].data.action, "founder_instruct");
      const said = osText(messages);
      assert.ok(said.startsWith(refusal.body.error), `the server's own sentence must lead; read: ${JSON.stringify(said)}`);
      assert.ok(
        said.includes(refusal.body.blocked.do),
        `the remedy was dropped; the founder read only: ${JSON.stringify(said)}`,
      );
      assert.equal(said.split(refusal.body.blocked.do).length - 1, 1, "the remedy is said once, not twice");
      assert.equal(completed, 0, "a refusal must not refresh the shell as though work was queued");
    });
  }

  it("the remedy is read field by field: e.data without blocked, e.response.data with it", async () => {
    const { body } = NOT_REGISTERED;
    for (const err of [
      Object.assign(new Error(body.error), { data: body, response: { data: body, status: 403 } }),
      Object.assign(new Error(body.error), { response: { data: body, status: 403 } }),
      Object.assign(new Error(body.error), { data: { error: body.error }, response: { data: body, status: 403 } }),
    ]) {
      const { messages } = await runSend(INSTRUCTION, { fetchFounderInstruct: async () => { throw err; } });
      const said = osText(messages);
      assert.ok(said.includes(body.blocked.do), `remedy dropped for ${JSON.stringify(err.data ?? null)}: ${said}`);
      assert.equal(said.split(body.blocked.do).length - 1, 1, "the remedy is said once, not twice");
    }
  });

  it("a refusal with no remedy is told in its own words and nothing is invented", async () => {
    const client = refusingClient({ error: "agent not found" }, 404);
    const { messages } = await runSend(INSTRUCTION, { client, fetchFounderInstruct });
    assert.equal(osText(messages), "agent not found");
  });

  it("the run-cap 402 as index.ts sends it today: their sentence reaches them, and nothing claims work started", async () => {
    const client = refusingClient(RUN_CAP_TODAY.body, RUN_CAP_TODAY.status);
    const { messages, completed } = await runSend(INSTRUCTION, { client, fetchFounderInstruct });
    assert.ok(osText(messages).startsWith(RUN_CAP_TODAY.body.error));
    assert.equal(completed, 0);
  });

  it("the resolved error body still carries its remedy (the branch beside it)", async () => {
    const { messages, completed } = await runSend(INSTRUCTION, {
      fetchFounderInstruct: async () => ({ ...NOT_REGISTERED.body }),
    });
    assert.ok(osText(messages).includes(NOT_REGISTERED.body.blocked.do));
    assert.equal(completed, 0);
  });
});
