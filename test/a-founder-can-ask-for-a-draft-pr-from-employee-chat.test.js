/**
 * A FOUNDER CAN ASK FOR A DRAFT PR FROM EMPLOYEE CHAT — AND IS TOLD WHAT IT DOES.
 *
 * `morning run --draft-pr` (wave 2) pushes a NEW branch named for the mission
 * to the repository's remote after a PASS and opens a DRAFT pull request with
 * the receipt as its body. From the cloud there was no way to ask: Employee
 * Chat sent `goal, agent_id, repo, title, done_when` and nothing else. This
 * file holds the screen's half of `missions.draft_pr`:
 *
 *   S1  the copy says what ticking does — it pushes a branch to their repo's
 *       remote, only after a PASS, and needs a remote and gh where it runs —
 *       and the reply after sending is read off the PLANE'S answer
 *       (`res.draft_pr`), so a plane that did not keep the ask says so;
 *   S2  the real `send` handler, sliced out of the view and driven over stubs
 *       (the harness `the-door-a-founder-types-into-can-state-the-bar.test.js`
 *       established): ticked + build work sends `draft_pr: true`; unticked
 *       sends no `draft_pr` key at all; ticked on a message that is not a
 *       machine mission is refused by name and sends nothing; a failed queue
 *       keeps their tick;
 *   S3  what the screen sends is exactly what the door accepts
 *       (`_shared/draft-pr.ts` `draftPrGate`), and nothing it would refuse;
 *   S4  the control: a checkbox, default off, cleared with the bar once a
 *       mission came back, offered only where the bar is, built from classes
 *       that already exist in the stylesheet and no inline style (/os is
 *       founder-locked).
 *
 * RED WITHOUT THE CHANGE: the os-api exports this imports do not exist, so the
 * file fails at import; with them present and the view unchanged, S2's
 * `draft_pr: true` and refusal cases and every S4 source check fail.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DRAFT_PR_EXPLAIN,
  DRAFT_PR_LABEL,
  DRAFT_PR_NOT_HERE,
  DRAFT_PR_PUSHES,
  draftPrQueuedLine,
  withDraftPr,
} from "../src/lib/os-api.js";
import { NO_BAR, composeDoneWhenBar } from "../src/lib/employee-chat-bar.js";
import { draftPrGate } from "../supabase/functions/_shared/draft-pr.ts";
import * as realHome from "../src/lib/founder-home.js";
import * as realOrder from "../src/lib/employee-work-order.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHAT = readFileSync(join(ROOT, "src/components/os/views/EmployeeChatView.jsx"), "utf8");
const CSS = ["os-cursor.css", "os-look-room.css"]
  .map((f) => readFileSync(join(ROOT, "src/styles", f), "utf8")).join("\n");

/** The `const <name> = useCallback(<fn>, [deps])` body, paren-balanced. */
function callbackSource(src, name) {
  const marker = `const ${name} = useCallback(`;
  const at = src.indexOf(marker);
  assert.ok(at > -1, `HARNESS: \`${marker}\` not found`);
  let depth = 0;
  let i = at + marker.length - 1;
  for (; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const inner = src.slice(at + marker.length, i);
  const depsAt = inner.lastIndexOf("[");
  return inner.slice(0, inner.lastIndexOf(",", depsAt)).trim();
}

const SEND = callbackSource(CHAT, "send");

describe("S1 the words say what ticking does, before and after", () => {
  it("the label names the push, not only the pull request", () => {
    assert.equal(DRAFT_PR_LABEL, "Open a draft pull request when it passes");
    assert.match(DRAFT_PR_PUSHES, /pushes a new branch/);
    assert.match(DRAFT_PR_PUSHES, /remote/);
  });

  it("the explanation says: only after a PASS, a remote and gh are needed, and a refusal pushes nothing", () => {
    assert.match(DRAFT_PR_EXPLAIN, /Only after a PASS/);
    assert.match(DRAFT_PR_EXPLAIN, /draft pull request/);
    assert.match(DRAFT_PR_EXPLAIN, /remote/);
    assert.match(DRAFT_PR_EXPLAIN, /gh signed in/);
    assert.match(DRAFT_PR_EXPLAIN, /pushes nothing/);
  });

  it("the reply after sending is the plane's answer, not the box's", () => {
    assert.match(draftPrQueuedLine({ draft_pr: true }), /asked for/);
    assert.match(draftPrQueuedLine({ draft_pr: true }), /only if this passes/);
    /* A plane whose functions predate the column answers 200 without the
     * field: the user ticked, and nothing was kept. That must not read as asked. */
    for (const res of [{}, { draft_pr: false }, { draft_pr: "true" }, null, undefined]) {
      assert.match(draftPrQueuedLine(res), /not recorded/, JSON.stringify(res));
    }
  });

  it("only true asks", () => {
    assert.equal(withDraftPr({ state: "none" }, true).draftPr, true);
    for (const v of [false, undefined, null, "true", 1]) {
      assert.equal(withDraftPr({ state: "none" }, v).draftPr, false, JSON.stringify(v));
    }
    assert.deepEqual(withDraftPr({ state: "ready", say: "x" }, true), { state: "ready", say: "x", draftPr: true },
      "the bar it carries must be passed through untouched");
  });
});

describe("S2 the real send handler", () => {
  const NAMES = [
    "selectedKey", "selected", "busy", "client", "workspaceId", "snapshot", "ctx", "team",
    "append", "restate", "persistFounder", "persistEffect",
    "setInput", "setBusy", "setAnalytics", "setWatch", "recordChatAnalytics", "onEffectComplete",
    "parseObjectiveFromChat", "parseJudgmentFromChat", "parseScheduleFromChat",
    "parseRetireScheduleCommand", "isRetireScheduleRequest", "isSoftConsentAttempt",
    "isWhatMattersQuery", "pendingApprovalIdFromSnapshot", "shouldQueueClaudeWork",
    "classifyEmployeeQuestion", "answerEmployeeQuestion", "routeQuestion",
    "employeeExecutorKind", "isFounderInstruct", "fetchFounderInstruct", "fetchFounderQuery",
    "formatCitations", "composeCommand", "createObjective", "approveDecision",
    "createSchedule", "listSchedules", "retireSchedule", "startMachineMission",
    "fetchMissionDetail", "resolveWorkRepo", "formatWorkQueuedReply", "missionHonestyLine",
    "bar", "clearBar", "SCHEDULE_PREFIX",
    // The names this lane added to the view's module scope.
    "DRAFT_PR_NOT_HERE", "draftPrQueuedLine",
  ];

  async function drive(text, bar, { queue = { mission_id: "ms-1", draft_pr: true } } = {}) {
    const said = [];
    const sent = [];
    let cleared = 0;
    const env = {
      selectedKey: "ag-1",
      selected: { name: "Sarah", agent_id: "ag-1", executor_uri: "claude-code://local" },
      busy: false,
      client: {},
      workspaceId: "ws-1",
      snapshot: { repositories: ["acme/site"] },
      ctx: { mission: null, missionId: null },
      team: [],
      append: (_id, ...msgs) => said.push(...msgs),
      restate: () => {},
      persistFounder: async () => ({ id: "m1", status: "recorded" }),
      persistEffect: async () => null,
      setInput: () => {},
      setBusy: () => {},
      setAnalytics: () => {},
      setWatch: () => {},
      recordChatAnalytics: () => ({}),
      onEffectComplete: () => {},
      parseObjectiveFromChat: realHome.parseObjectiveFromChat,
      parseJudgmentFromChat: realHome.parseJudgmentFromChat,
      parseScheduleFromChat: realHome.parseScheduleFromChat,
      parseRetireScheduleCommand: realHome.parseRetireScheduleCommand,
      isRetireScheduleRequest: realHome.isRetireScheduleRequest,
      isSoftConsentAttempt: realHome.isSoftConsentAttempt,
      isWhatMattersQuery: realHome.isWhatMattersQuery,
      pendingApprovalIdFromSnapshot: () => null,
      shouldQueueClaudeWork: realOrder.shouldQueueClaudeWork,
      classifyEmployeeQuestion: () => "status",
      answerEmployeeQuestion: async () => null,
      routeQuestion: async () => ({ ok: false }),
      employeeExecutorKind: realOrder.employeeExecutorKind,
      isFounderInstruct: () => false,
      fetchFounderInstruct: async () => ({}),
      fetchFounderQuery: async () => ({ answer: "Noted." }),
      formatCitations: () => "",
      composeCommand: async () => ({ ok: false }),
      createObjective: async () => ({ objective_id: "ob-1" }),
      approveDecision: async () => ({}),
      createSchedule: async () => ({ schedule: { label: "daily 09:00" } }),
      listSchedules: async () => ({ schedules: [{ id: "sc-123456789", active: true, label: "daily 09:00", goal: "g", agent_id: "ag-1" }] }),
      retireSchedule: async () => ({}),
      startMachineMission: async (_c, _w, body) => { sent.push(body); return queue; },
      fetchMissionDetail: async () => null,
      resolveWorkRepo: realOrder.resolveWorkRepo,
      formatWorkQueuedReply: () => "Queued.",
      missionHonestyLine: () => "",
      bar,
      clearBar: () => { cleared += 1; },
      SCHEDULE_PREFIX: /^(?:schedule|תזמון)\s*[:：]/i,
      DRAFT_PR_NOT_HERE,
      draftPrQueuedLine,
    };
    // eslint-disable-next-line no-new-func
    const send = new Function(...NAMES, `return (${SEND});`)(...NAMES.map((n) => env[n]));
    await send(text);
    return { said, sent, cleared };
  }

  const BUILD = "Add a /login page with an email field";
  const TICKED = Object.freeze(withDraftPr(composeDoneWhenBar({ kind: NO_BAR }), true));
  const UNTICKED = Object.freeze(withDraftPr(composeDoneWhenBar({ kind: NO_BAR }), false));
  /* The view before this lane: a bar object with no draftPr at all. */
  const LEGACY = Object.freeze(composeDoneWhenBar({ kind: NO_BAR }));

  it("ticked, on build work: start_machine_mission is sent draft_pr: true", async () => {
    const { sent, said, cleared } = await drive(BUILD, TICKED);
    assert.equal(sent.length, 1, "the machine mission was not queued");
    assert.equal(sent[0].draft_pr, true);
    assert.equal(cleared, 1, "their tick outlived the mission it was for");
    const reply = said.find((m) => m.status === "queued");
    assert.ok(reply, "no queued reply");
    assert.match(reply.text, /Draft pull request: asked for/);
  });

  it("ticked, and the plane did not keep it: the reply says none will be opened", async () => {
    const { said } = await drive(BUILD, TICKED, { queue: { mission_id: "ms-2" } });
    const reply = said.find((m) => m.status === "queued");
    assert.match(reply.text, /not recorded with this mission, so none will be opened/);
    assert.doesNotMatch(reply.text, /asked for/);
  });

  for (const [what, bar] of [["unticked", UNTICKED], ["a bar from before this control", LEGACY]]) {
    it(`${what}: no draft_pr key is sent, and the reply says nothing about a PR`, async () => {
      const { sent, said } = await drive(BUILD, bar);
      assert.equal(sent.length, 1);
      assert.equal(Object.prototype.hasOwnProperty.call(sent[0], "draft_pr"), false,
        "a founder who did not tick now sends the key — every other send must be byte for byte unchanged");
      assert.ok(!said.some((m) => /Draft pull request/.test(m.text || "")));
    });
  }

  it("ticked and with a typed bar, both travel", async () => {
    const both = withDraftPr(composeDoneWhenBar({ kind: "path-exists", path: "src/pages/Login.jsx" }), true);
    const { sent } = await drive(BUILD, both);
    assert.deepEqual(sent[0].done_when, { verifier: "path-exists", path: "src/pages/Login.jsx" });
    assert.equal(sent[0].draft_pr, true);
  });

  const EATEN_BY_ANOTHER_RUNG = [
    ["an objective", "Objective: double trial conversions by Q4"],
    ["a standing instruction", "Schedule: post the changelog / daily 09:00"],
    ["soft consent", "yes"],
    ["a question", "What are you working on?"],
  ];
  for (const [what, text] of EATEN_BY_ANOTHER_RUNG) {
    it(`ticked on ${what}: refused by name, nothing queued`, async () => {
      const { said, sent } = await drive(text, TICKED);
      assert.equal(sent.length, 0, `${what} queued a machine mission`);
      assert.ok(
        said.some((m) => m.status === "refused" && m.text === DRAFT_PR_NOT_HERE && /Draft PR · not sent/.test(m.cite || "")),
        `${what}: their tick was dropped in silence — ${JSON.stringify(said.map((m) => m.text))}`,
      );
    });
  }

  it("a queue that failed keeps their tick, to send again", async () => {
    const { sent, cleared } = await drive(BUILD, TICKED, { queue: { error: "no machine is linked to this workspace" } });
    assert.equal(sent.length, 1, "HARNESS: the mission rung was not reached");
    assert.equal(cleared, 0);
  });
});

describe("S3 the screen sends exactly what the door accepts", () => {
  it("the value sent when ticked passes draftPrGate as a yes; unticked sends nothing the gate reads as yes", () => {
    const g = draftPrGate(true);
    assert.equal(g.ok, true);
    assert.equal(g.value, true);
    assert.deepEqual(draftPrGate(undefined), { ok: true, value: false });
  });

  it("the call site spreads the key only when ticked, as the literal true", () => {
    const at = SEND.indexOf("startMachineMission(client, workspaceId, {");
    assert.ok(at > 0, "the chat no longer queues machine work here");
    const call = SEND.slice(at, SEND.indexOf("});", at));
    assert.match(call, /\.\.\.\(bar\.draftPr \? \{ draft_pr: true \} : \{\}\)/);
  });
});

describe("S4 the control", () => {
  it("is a checkbox bound to state that starts false", () => {
    assert.match(CHAT, /const \[draftPr, setDraftPr\] = useState\(false\);/);
    assert.match(CHAT, /type="checkbox"\s+checked=\{draftPr\}/);
    assert.match(CHAT, /onChange=\{\(e\) => setDraftPr\(e\.target\.checked\)\}/);
    assert.match(CHAT, /\{DRAFT_PR_LABEL\}/);
    assert.match(CHAT, /\{DRAFT_PR_PUSHES\}/, "the label does not say it pushes a branch");
  });

  it("travels inside the bar, and is cleared with it", () => {
    /* The bar also carries the employee's department since 2026-10-20 (the
     * `department` document bar, audit v2 F10); the draft-PR tick still wraps
     * the same composed bar, which is what this pins. */
    assert.match(CHAT, /withDraftPr\(composeDoneWhenBar\(\{\s*kind: barKind, path: barPath, pattern: barPattern, department: selected\?\.department_id \?\? "",\s*\}\), draftPr\)/);
    const clear = CHAT.slice(CHAT.indexOf("const clearBar = useCallback("), CHAT.indexOf("}, []);", CHAT.indexOf("const clearBar = useCallback(")));
    assert.match(clear, /setDraftPr\(false\)/, "a tick would outlive the mission it was for");
  });

  it("is offered only where the bar is", () => {
    const at = CHAT.indexOf("checked={draftPr}");
    const open = CHAT.lastIndexOf("{barOffered ? (", at);
    assert.ok(open > 0 && at - open < 900, "the checkbox is not inside a barOffered block");
  });

  it("uses only classes the stylesheet already has, and no inline style", () => {
    const at = CHAT.indexOf("checked={draftPr}");
    const block = CHAT.slice(CHAT.lastIndexOf("{barOffered ? (", at), CHAT.indexOf(") : null}\n\n", at));
    const classes = [...block.matchAll(/className="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/));
    assert.ok(classes.length >= 2, `HARNESS: found classes ${JSON.stringify(classes)}`);
    for (const c of classes) {
      assert.ok(CSS.includes(`.${c}`), `.${c} is not in the stylesheet — a new class on a founder-locked surface`);
    }
    assert.doesNotMatch(block, /style=\{/, "inline style on a founder-locked surface");
    /* Not inside `.employee-chat-bar`, whose `input` rule sizes a checkbox
     * like a text field (height 32px, flex-basis 180px). */
    assert.ok(!classes.includes("employee-chat-bar"));
  });
});
