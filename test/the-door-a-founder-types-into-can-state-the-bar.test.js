/**
 * THE DOOR A FOUNDER TYPES INTO CAN STATE THE BAR.
 *
 * THE DEFECT, MEASURED (2026-09-17). `EmployeeChatView.jsx`'s send handler
 * called `startMachineMission({ goal, agent_id, repo, title })` — four keys,
 * no `done_when`. `start_machine_mission` stores what it is given, so every
 * mission a founder typed into Employee Chat reached the machine with
 * `done_when: null` and the worker fell back to the repository's whole suite.
 * The audit recorded the cost against a HEALTHY sessiontwin repo: "Add a
 * /login page" used to be unable to start at all, and today it starts under a
 * bar that grades something unrelated to the work. The plane learnt typed,
 * parameterised bars the same morning — `TYPED_DONE_WHEN_VERIFIERS`,
 * `missions.done_when_typed`, every claim response carrying both — and the one
 * surface a founder actually uses could not say a word of it.
 *
 * WHAT THIS FILE PROVES, by running the real modules and reading the real send
 * handler:
 *   · the control offers a founder word for every typed verifier the plane
 *     knows — a verifier the user cannot reach is a verifier that does not exist
 *     for them;
 *   · what the user reads before sending is `describeTypedDoneWhen`'s sentence, not
 *     a second copy of it that can drift;
 *   · nothing reaches `startMachineMission` that `doneWhenGate` would refuse,
 *     and nothing is refused at the keyboard that the plane would have taken —
 *     the screen is neither laxer nor stricter than the gate it feeds;
 *   · an objective with no bar sends no `done_when` key at all, exactly as
 *     every message sent before today;
 *   · a bar the user stated is never silently dropped: the handler refuses rather
 *     than sending a message that has nowhere to keep it.
 *
 * WHAT IT DOES NOT PROVE: that the verifier's verdict is right, or that the
 * machine ran it. That is `morning/lib/typed-verifier.js`'s, graded there, and
 * `supabase/test/a-bar-a-founder-can-state-reaches-the-machine.test.mjs` owns
 * the column and the claim in between.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED (each was run; counts in the commit):
 *   · drop `...(bar.typed ? { done_when: bar.typed } : {})` from the
 *     `startMachineMission` call — the defect itself, restored;
 *   · make `composeDoneWhenBar` return `state: "ready"` without calling
 *     `validateTypedDoneWhen`;
 *   · hand-write the preview sentence instead of calling
 *     `describeTypedDoneWhen`;
 *   · delete the "a bar only attaches to build work" rung from `send`.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BAR_CHOICES,
  NO_BAR,
  barChoice,
  composeDoneWhenBar,
} from "../src/lib/employee-chat-bar.js";
import {
  TYPED_DONE_WHEN_VERIFIERS,
  TYPED_PATH_CAP,
  TYPED_PATTERN_CAP,
  describeTypedDoneWhen,
  doneWhenGate,
  validateTypedDoneWhen,
} from "../supabase/functions/_shared/done-when.ts";

import * as realHome from "../src/lib/founder-home.js";
import * as realOrder from "../src/lib/employee-work-order.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHAT = readFileSync(join(ROOT, "src/components/os/views/EmployeeChatView.jsx"), "utf8");
const BAR_LIB = readFileSync(join(ROOT, "src/lib/employee-chat-bar.js"), "utf8");
const OS_API = readFileSync(join(ROOT, "src/lib/os-api.js"), "utf8");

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

const BELL = String.fromCharCode(7);
const NEWLINE = String.fromCharCode(10);

/* Every shape a founder can produce AT THIS CONTROL. The user cannot type a
 * verifier name, an extra key or an array — the select owns the verifier and
 * the two inputs own the parameters — so this corpus is paths and patterns,
 * which is exactly the surface the user can get wrong. */
const SHE_CAN_TYPE = [
  ["a plain path", { kind: "path-exists", path: "src/pages/Login.jsx" }, "ready"],
  ["a nested path", { kind: "path-exists", path: "docs/a/b/c.md" }, "ready"],
  ["a path with surrounding spaces", { kind: "path-exists", path: "  src/login.jsx  " }, "ready"],
  ["a path and a pattern", { kind: "grep-q", path: "README.md", pattern: "Sign in" }, "ready"],
  ["a pattern that is only a space", { kind: "grep-q", path: "a.md", pattern: " " }, "ready"],
  ["nothing typed yet", { kind: "path-exists", path: "" }, "incomplete"],
  ["only spaces typed", { kind: "path-exists", path: "   " }, "incomplete"],
  ["a file named, no text yet", { kind: "grep-q", path: "a.md", pattern: "" }, "incomplete"],
  ["an absolute path", { kind: "path-exists", path: "/etc/passwd" }, "refused"],
  ["a windows absolute path", { kind: "path-exists", path: "C:\\secrets" }, "refused"],
  ["a climb out", { kind: "path-exists", path: "../../etc/passwd" }, "refused"],
  ["a climb in the middle", { kind: "path-exists", path: "src/../../etc" }, "refused"],
  ["a home path", { kind: "path-exists", path: "~/.ssh/id_rsa" }, "refused"],
  ["a control character", { kind: "path-exists", path: `src/${BELL}x` }, "refused"],
  ["a path over the cap", { kind: "path-exists", path: `src/${"a".repeat(TYPED_PATH_CAP)}` }, "refused"],
  ["a newline in the text", { kind: "grep-q", path: "a.md", pattern: `a${NEWLINE}b` }, "refused"],
  ["text over the cap", { kind: "grep-q", path: "a.md", pattern: "x".repeat(TYPED_PATTERN_CAP + 1) }, "refused"],
  /* The document bar (audit v2 F10): the user types the path; the department is
   * the employee's own, handed in by the screen. */
  ["a document of the employee's department", { kind: "department", department: "finance", path: "docs/finance/FINANCE-MODEL.md" }, "ready"],
  ["no document named yet", { kind: "department", department: "finance", path: "" }, "incomplete"],
  ["a document outside the repository", { kind: "department", department: "finance", path: "../books.md" }, "refused"],
];

describe("PREMISE — the corpus really does cover all four states", () => {
  /* Rule 11: every assertion below is quantified over SHE_CAN_TYPE, and a
   * corpus that had drifted to one state would satisfy most of them while
   * measuring almost nothing. */
  for (const state of ["ready", "incomplete", "refused"]) {
    it(`has at least two ${state} cases`, () => {
      const n = SHE_CAN_TYPE.filter(([, , want]) => want === state).length;
      assert.ok(n >= 2, `only ${n} ${state} cases — this corpus stopped measuring ${state}`);
    });
  }
});

describe("the control speaks the plane's typed vocabulary, completely", () => {
  it("every typed verifier the plane knows has a founder word", () => {
    for (const verifier of Object.keys(TYPED_DONE_WHEN_VERIFIERS)) {
      const choice = barChoice(verifier);
      assert.ok(
        choice,
        `the plane knows ${JSON.stringify(verifier)} and this control offers no way to say it — `
        + "a bar a founder cannot reach is a bar the user does not have",
      );
      assert.ok(choice.label.length > 3, `${verifier} has no founder wording`);
      /* Was `assert.ok(choice.askPath)` for every verifier — true while every
       * typed verifier took a path. `repo-tests` (2026-10-07) takes none, so
       * the rule is now derived from the plane's own table, in BOTH
       * directions: a verifier that takes a path asks for one, and one that
       * takes none does not show them a box whose answer goes nowhere. */
      const takes = TYPED_DONE_WHEN_VERIFIERS[verifier].params;
      if (takes.includes("path")) assert.ok(choice.askPath, `${verifier} never asks which file`);
      else assert.equal(choice.askPath, undefined, `${verifier} takes no path but asks for one`);
      if (takes.includes("pattern")) assert.ok(choice.askPattern, `${verifier} never asks which text`);
      else assert.equal(choice.askPattern, undefined, `${verifier} takes no text but asks for some`);
    }
  });

  it("and offers nothing the plane does not know", () => {
    for (const choice of BAR_CHOICES) {
      if (choice.value === NO_BAR) continue;
      assert.ok(
        Object.prototype.hasOwnProperty.call(TYPED_DONE_WHEN_VERIFIERS, choice.value),
        `the control offers ${JSON.stringify(choice.value)}, which the plane would refuse at the gate`,
      );
    }
  });

  it("the default is no bar — an objective with no bar keeps working exactly as it did", () => {
    assert.equal(BAR_CHOICES[0].value, NO_BAR, "the first choice is not the one that sends nothing");
    const none = composeDoneWhenBar({ kind: NO_BAR });
    assert.equal(none.state, "none");
    assert.equal(none.typed, null);
    assert.equal(none.say, "", "a founder who stated no bar is told nothing about one");
  });

  it("an untouched control (no arguments at all) is no bar", () => {
    assert.equal(composeDoneWhenBar().state, "none");
    assert.equal(composeDoneWhenBar({}).state, "none");
  });
});

describe("what the user reads before the user sends", () => {
  for (const [what, typed, want] of SHE_CAN_TYPE) {
    it(`${what} → ${want}`, () => {
      const out = composeDoneWhenBar(typed);
      assert.equal(out.state, want, `${JSON.stringify(typed)} → ${out.state}: ${out.say}`);
      assert.ok(out.say.length > 10, `${what} says nothing a founder could act on`);
    });
  }

  it("the preview sentence IS describeTypedDoneWhen's, not a second copy of it", () => {
    /* A hand-written "the file X exists" would read identically today and
     * drift the first time the plane rewords itself. Bound to the function
     * rather than to the words. */
    for (const [what, input, want] of SHE_CAN_TYPE) {
      if (want !== "ready") continue;
      const out = composeDoneWhenBar(input);
      assert.ok(
        out.say.includes(describeTypedDoneWhen(out.typed)),
        `${what}: the preview ${JSON.stringify(out.say)} does not contain the plane's own sentence `
        + JSON.stringify(describeTypedDoneWhen(out.typed)),
      );
    }
  });

  it("a refusal carries the plane's exact reason beside the founder's sentence", () => {
    for (const [what, input, want] of SHE_CAN_TYPE) {
      if (want !== "refused") continue;
      const out = composeDoneWhenBar(input);
      assert.ok(out.reason, `${what} was refused with no machine reason to inspect`);
      assert.notEqual(
        out.say,
        out.reason,
        `${what} shows the validator's own words as the founder's sentence`,
      );
    }
  });

  it("the refusal the user reads is THEIRS, never the validator's sentence with a prefix on it", () => {
    /* The point of requirement 3: `"path" is absolute ("/etc/passwd") — a typed
     * done_when names a path inside the repository` is true, precise, and not
     * a thing a founder can act on. It belongs in `title`; the paragraph the user
     * reads must tell them what to type instead. Quoting the validator into the
     * visible sentence is the failure mode, so it is what this asserts
     * against. */
    for (const [what, input, want] of SHE_CAN_TYPE) {
      if (want !== "refused") continue;
      const out = composeDoneWhenBar(input);
      assert.ok(
        !out.say.includes(out.reason),
        `${what}: the founder is shown the validator's own words — ${JSON.stringify(out.say)}`,
      );
      assert.ok(
        /Login\.jsx|one line/.test(out.say),
        `${what}: the refusal ${JSON.stringify(out.say)} does not say what to type instead`,
      );
    }
  });

  it("the unanticipated-case fallback never fires for anything the user can type here", () => {
    /* `composeDoneWhenBar` quotes the plane verbatim when the plane refuses
     * something the field checks did not anticipate — the honest answer for a
     * case nobody measured. If it fires for an ORDINARY typo, the founder
     * sentences have a hole in them and this says which input found it. */
    for (const [what, input, want] of SHE_CAN_TYPE) {
      if (want !== "refused") continue;
      assert.ok(
        !composeDoneWhenBar(input).say.startsWith("Claude will not accept this bar:"),
        `${what} fell through to the verbatim-plane fallback — it needs a founder sentence`,
      );
    }
  });

  it("an incomplete bar is not called a refusal — nothing is wrong yet", () => {
    const out = composeDoneWhenBar({ kind: "grep-q", path: "a.md", pattern: "" });
    assert.equal(out.state, "incomplete");
    assert.equal(out.reason, null, "a field the user has not filled in was reported as a rule the user broke");
  });

  it("the path is trimmed and the user is shown the trimmed path, not told about it later", () => {
    const out = composeDoneWhenBar({ kind: "path-exists", path: "  src/login.jsx  " });
    assert.equal(out.typed.path, "src/login.jsx");
    assert.ok(out.say.includes("src/login.jsx"));
  });

  it("the text is NOT trimmed — a leading space can be part of what the file must contain", () => {
    const out = composeDoneWhenBar({ kind: "grep-q", path: "a.md", pattern: " Sign in" });
    assert.equal(out.typed.pattern, " Sign in", "the bar graded something the user did not type");
  });
});

describe("the screen is neither laxer nor stricter than the gate it feeds", () => {
  it("every READY bar is accepted by doneWhenGate — the same gate start_machine_mission runs", () => {
    let ready = 0;
    for (const [what, input, want] of SHE_CAN_TYPE) {
      if (want !== "ready") continue;
      const out = composeDoneWhenBar(input);
      const gated = doneWhenGate(out.typed);
      assert.equal(
        gated.error,
        undefined,
        `${what} was shown as ready and the plane would have refused it after the message was out`,
      );
      assert.deepEqual(gated.typed, out.typed, `${what}: the gate stored something else`);
      ready += 1;
    }
    assert.ok(ready >= 3, `only ${ready} ready bars were gated — the loop measured almost nothing`);
  });

  it("every REFUSED bar really would have been refused by the plane", () => {
    /* The other direction, and the one a keyboard check gets wrong: refusing
     * at the door something the machine would happily have graded is a bar
     * taken away from them for no reason. */
    let refused = 0;
    for (const [what, input, want] of SHE_CAN_TYPE) {
      if (want !== "refused") continue;
      const asTyped = { verifier: input.kind, path: String(input.path).trim() };
      if (input.pattern !== undefined) asTyped.pattern = input.pattern;
      if (input.department !== undefined) asTyped.department = input.department;
      const verdict = validateTypedDoneWhen(asTyped);
      assert.equal(
        verdict.ok,
        false,
        `${what} is refused at the keyboard but the plane would have accepted it`,
      );
      refused += 1;
    }
    assert.ok(refused >= 5, `only ${refused} refusals were cross-checked`);
  });

  it("the library calls the plane's validator rather than deciding for itself", () => {
    assert.match(
      BAR_LIB,
      /validateTypedDoneWhen\(candidate\)/,
      "the screen decides acceptance on its own — a second parser is one drift from promising "
      + "a founder a bar the machine will refuse on a headless worker at 3am",
    );
    assert.match(BAR_LIB, /from "\.\.\/\.\.\/supabase\/functions\/_shared\/done-when\.ts"/,
      "the rules are no longer imported from the one place that owns them");
  });
});

describe("the send handler carries it to start_machine_mission", () => {
  it("THE DEFECT: the call now sends done_when", () => {
    const at = SEND.indexOf("startMachineMission(client, workspaceId, {");
    assert.ok(at > 0, "the chat no longer queues machine work here — find where it went");
    const call = SEND.slice(at, SEND.indexOf("});", at));
    assert.match(
      call,
      /done_when: bar\.typed/,
      "the chat queues a machine mission with no done_when, so the contract defaults to the "
      + "repository's whole suite — the defect this lane closes",
    );
  });

  it("and omits the key entirely when the user stated no bar", () => {
    const at = SEND.indexOf("startMachineMission(client, workspaceId, {");
    const call = SEND.slice(at, SEND.indexOf("});", at));
    assert.match(
      call,
      /\.\.\.\(bar\.typed \? \{ done_when: bar\.typed \} : \{\}\)/,
      "a null done_when is not the same as an absent one at the gate; an objective with no bar "
      + "must send exactly what it sent before today",
    );
  });

  it("startMachineMission passes the body through to the action that gates it", () => {
    const at = OS_API.indexOf("export async function startMachineMission");
    assert.ok(at > 0, "startMachineMission is gone");
    const fn = OS_API.slice(at, at + 400);
    assert.match(fn, /action: "start_machine_mission"/);
    assert.match(fn, /\.\.\.body/, "the client drops keys it was not told about — done_when among them");
  });

  it("a half-typed or refused bar is refused at the keyboard, before anything is sent", () => {
    const at = SEND.indexOf('bar.state === "incomplete"');
    assert.ok(at > 0, "the send handler no longer checks the bar it was given");
    assert.ok(
      at < SEND.indexOf("parseObjectiveFromChat(q)"),
      "the bar check runs after the first rung that writes something — the user would be told no "
      + "after the effect the user did not want had already landed",
    );
    assert.match(SEND.slice(at, at + 400), /text: bar\.say/,
      "the refusal invents its own sentence instead of showing the one under the composer");
  });

  it("a bar stated on a message that cannot keep one is refused, not dropped", () => {
    /* `missions.done_when_typed` is the only column in this product that holds
     * a typed bar. An objective row, a schedule row and an approval have
     * nowhere to put it, so sending would grade nothing while the user believed the user
     * had set a bar. */
    const at = SEND.indexOf('bar.state !== "none" && !barTravels');
    assert.ok(at > 0, "a bar stated on a non-machine message is silently dropped again");
    assert.ok(at < SEND.indexOf("parseObjectiveFromChat(q)"), "the rung sits below a writer");
    /* Every consumer above the machine-mission rung must be named, or it eats
     * the message and the bar with it. The DRIVEN suite below proves this
     * behaviourally, one message per rung; this only pins that the list is
     * built from the ladder's own predicates rather than from a guess. */
    const travels = SEND.slice(SEND.indexOf("const barTravels"), at);
    for (const rung of [
      "shouldQueueClaudeWork", "SCHEDULE_PREFIX", "parseScheduleFromChat",
      "parseRetireScheduleCommand", "isRetireScheduleRequest", "isSoftConsentAttempt",
      "isWhatMattersQuery",
    ]) {
      assert.ok(travels.includes(rung), `barTravels does not consider ${rung}, which consumes messages above the mission rung`);
    }
  });

  it("Enter cannot outrun the disabled Send button", () => {
    assert.match(
      CHAT,
      /disabled=\{busy \|\| !input\.trim\(\) \|\| bar\.state === "incomplete" \|\| bar\.state === "refused"\}/,
      "the Send button accepts a bar the handler refuses",
    );
    assert.ok(
      SEND.includes('bar.state === "incomplete" || bar.state === "refused"'),
      "only the button enforces it, and Enter submits the form whether or not the button is disabled",
    );
  });

  it("the bar is consumed by the mission it was stated for, only once a row came back", () => {
    const at = SEND.indexOf("clearBar()");
    assert.ok(at > 0, "a stated bar survives the mission it was stated for and attaches to the next message");
    const before = SEND.slice(0, at);
    assert.ok(
      before.lastIndexOf("res?.error") < before.lastIndexOf("res.mission_id"),
      "the bar is cleared on a path that did not queue anything, so a failed queue costs them what the user typed",
    );
  });

  it("the queued reply records the bar in the thread, in the plane's own sentence", () => {
    assert.match(
      SEND,
      /\$\{formatWorkQueuedReply\(res\)\} \$\{bar\.say\}/,
      "the conversation does not record what the mission is being graded on",
    );
  });
});

describe("DRIVEN: the real send handler, one message per rung of the ladder", () => {
  /* Source assertions can prove a rung EXISTS. They cannot prove the ladder
   * routes a message the way its author thought. This runs the real `send` —
   * sliced out of the view and closed over stubs, the harness
   * `spa-the-founders-own-words-are-not-reported-as-saved.test.js` established
   * — over one message per consumer above the machine-mission rung, with a bar
   * stated. A rung added above that one without being named in `barTravels`
   * eats the message and drops the bar; this file goes red on it, which is the
   * only guard that does not need to be remembered. */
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
  ];

  /* The real parsers and the real work-order gate — the point is the ROUTING,
   * so stubbing them would grade this file's own opinion of the ladder. Only
   * the network and React are stubbed. */
  async function drive(text, bar, { queue = { mission_id: "ms-1" } } = {}) {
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
    };
    // eslint-disable-next-line no-new-func
    const send = new Function(...NAMES, `return (${SEND});`)(...NAMES.map((n) => env[n]));
    await send(text);
    return { said, sent, cleared };
  }

  const READY = Object.freeze(composeDoneWhenBar({ kind: "path-exists", path: "src/pages/Login.jsx" }));
  const NONE = Object.freeze(composeDoneWhenBar({ kind: NO_BAR }));

  it("PREMISE — the bar under test really is a ready one", () => {
    assert.equal(READY.state, "ready");
    assert.deepEqual(READY.typed, { verifier: "path-exists", path: "src/pages/Login.jsx" });
  });

  it("THE FIX: a build instruction carries the bar to start_machine_mission", async () => {
    const { sent, cleared } = await drive("Add a /login page with an email field", READY);
    assert.equal(sent.length, 1, "the machine mission was not queued at all");
    assert.deepEqual(sent[0].done_when, READY.typed, "the bar did not reach the action");
    assert.equal(cleared, 1, "the bar was not consumed by the mission it was stated for");
  });

  it("and the same instruction with NO bar sends no done_when key at all", async () => {
    const { sent, cleared } = await drive("Add a /login page with an email field", NONE);
    assert.equal(sent.length, 1);
    assert.equal(
      Object.prototype.hasOwnProperty.call(sent[0], "done_when"),
      false,
      "a founder who stated no bar now sends one — every message sent before today must be byte for byte unchanged",
    );
    assert.equal(cleared, 1);
  });

  /* One message per consumer that sits ABOVE the machine-mission rung. Each is
   * a real thing a founder types, and none of them has a column to keep a
   * typed bar in. */
  const EATEN_BY_ANOTHER_RUNG = [
    ["an objective", "Objective: double trial conversions by Q4"],
    ["a judgment", "Approve: 7f3c9a11"],
    ["a standing instruction", "Schedule: post the changelog / daily 09:00"],
    ["a malformed standing instruction", "Schedule: post the changelog"],
    ["retiring one by id", "Retire: 7f3c9a11"],
    ["listing them", "schedules"],
    ["soft consent", "yes"],
    ["what matters", "what matters most right now?"],
    ["a question", "What are you working on?"],
  ];

  for (const [what, text] of EATEN_BY_ANOTHER_RUNG) {
    it(`a bar stated on ${what} is refused, never silently dropped`, async () => {
      const { said, sent } = await drive(text, READY);
      assert.equal(
        sent.length,
        0,
        `${what} queued a machine mission — the ladder changed under this guard`,
      );
      const system = said.filter((m) => m.role === "system");
      assert.ok(
        system.some((m) => m.status === "refused" && /bar/i.test(m.text) && /Bar · not sent/.test(m.cite || "")),
        `${what} consumed the message and said nothing about the bar the user stated, so it was graded `
        + `by nothing at all. What the user was told: ${JSON.stringify(said.map((m) => m.text))}`,
      );
    });

    it(`and the same ${what} with no bar is untouched`, async () => {
      const { said } = await drive(text, NONE);
      assert.ok(
        !said.some((m) => /Bar · not sent/.test(m.cite || "")),
        `${what} was refused for a bar nobody stated`,
      );
    });
  }

  it("a half-typed bar stops the message at the keyboard, with their own sentence", async () => {
    const half = composeDoneWhenBar({ kind: "path-exists", path: "" });
    assert.equal(half.state, "incomplete");
    const { said, sent } = await drive("Add a /login page with an email field", half);
    assert.equal(sent.length, 0, "a mission was queued with the bar the user was still typing dropped");
    assert.ok(said.some((m) => m.text === half.say && m.status === "refused"));
  });

  it("a refused bar stops the message at the keyboard rather than at the gate", async () => {
    const bad = composeDoneWhenBar({ kind: "path-exists", path: "../../etc/passwd" });
    assert.equal(bad.state, "refused");
    const { said, sent } = await drive("Add a /login page with an email field", bad);
    assert.equal(sent.length, 0, "the plane was asked to refuse what the screen already knew it would");
    assert.ok(said.some((m) => m.text === bad.say && m.status === "refused"));
  });

  it("a queue that failed leaves them the bar the user typed, to send again", async () => {
    const { sent, cleared, said } = await drive(
      "Add a /login page with an email field",
      READY,
      { queue: { error: "no machine is linked to this workspace" } },
    );
    assert.equal(sent.length, 1, "HARNESS: the mission rung was not reached");
    assert.equal(cleared, 0, "the bar was consumed by a mission that was never created");
    assert.ok(
      said.some((m) => m.status === "refused" && /no machine is linked/.test(m.text)),
      "the failure was not reported either",
    );
  });
});

describe("THE ARTIFACT IS WHAT SHIPS, SO THE ARTIFACT IS WHAT IS CHECKED", () => {
  /* Every other assertion in this file reads source. Source is not what a
   * founder opens. `test/a-built-bundle-carries-no-demo-cast.test.js` is the
   * precedent and the scar: a structural fix held in src/ for weeks while the
   * built bundle carried what it was supposed to have removed, and nothing
   * opened dist/assets/*.js. The control lives in a LAZY chunk (OS.runtime.jsx
   * splits the four heaviest /os views), which is one more way for it to be
   * right in the tree and absent from the download. */
  const ASSETS = join(ROOT, "dist", "assets");

  /** Every built chunk, or a failure that names the build. Never a skip. */
  function chunks() {
    assert.ok(
      existsSync(ASSETS),
      "NOT_MEASURED — dist/assets does not exist, so nothing about the shipped app was read. "
      + "Run `node bin/prepare.js` (npm run test:ci does) and run this file again.",
    );
    const files = readdirSync(ASSETS).filter((f) => f.endsWith(".js"));
    assert.ok(files.length > 0, "dist/assets holds no JavaScript — the build produced nothing to check");
    return files.map((f) => readFileSync(join(ASSETS, f), "utf8"));
  }

  it("the founder's question ships", () => {
    const built = chunks();
    assert.ok(
      built.some((c) => c.includes("How will we know it is done?")),
      "the control is in the source and not in the download — a lazy chunk that never got built, "
      + "or an import Rollup dropped",
    );
  });

  it("and the plane's own typed verifiers ship with it, not a copy of their names", () => {
    /* `path-exists` and `grep-q` reach the bundle only through
     * `supabase/functions/_shared/done-when.ts`. Their presence is how we know
     * the screen is validating against the plane's module rather than against
     * something Rollup tree-shook down to a hard-coded string. */
    const built = chunks();
    for (const verifier of Object.keys(TYPED_DONE_WHEN_VERIFIERS)) {
      assert.ok(
        built.some((c) => c.includes(verifier)),
        `${verifier} never reached the bundle — the founder cannot state a bar the download does not know`,
      );
    }
    assert.ok(
      built.some((c) => c.includes("climbs out of the repository")),
      "the path rules did not reach the bundle, so the screen can only find out from the server "
      + "what it promised to say at the keyboard",
    );
  });
});

describe("the control is on the screen, not only in the handler", () => {
  it("it asks the founder's question", () => {
    assert.match(CHAT, /How will we know it is done\?/,
      "the control asks in the validator's language, or not at all");
  });

  it("every choice is rendered from BAR_CHOICES, so a new verifier cannot ship invisible", () => {
    assert.match(CHAT, /BAR_CHOICES\.map\(/,
      "the options are hand-listed in the JSX and will drift from the plane's table");
  });

  it("the preview and the refusal are rendered from bar, never re-derived in the view", () => {
    assert.match(CHAT, /\{bar\.say\}/, "the sentence under the composer is written twice");
    assert.match(CHAT, /title=\{bar\.reason \|\| undefined\}/,
      "the plane's own reason is thrown away instead of being available to read");
  });

  it("the fields are labelled for a screen reader", () => {
    assert.match(CHAT, /aria-label=\{barSpec\.askPath\}/);
    assert.match(CHAT, /aria-label=\{barSpec\.askPattern\}/);
  });
});
