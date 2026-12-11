/**
 * THEIR MESSAGE SAID "RECORDED" BEFORE ANYTHING HAD LOOKED AT THE WRITE.
 *
 * `send()` used to do:
 *
 *     const userMsg = { role: "user", text: q, status: "recorded" };
 *     append(selectedKey, userMsg);
 *     void persistFounder(selectedKey, userMsg);
 *
 * `persistFounder` swallows every failure it can have — `if (res?.error) return
 * null;` and `catch { return null; }` — and the `void` threw away even that
 * null. `statusCite` prints no qualifier for `"recorded"`, so the bubble
 * rendered as an ordinary saved turn. The thread is reloaded from the server on
 * the next mount, so the user could instruct an employee, watch their instruction land
 * in the conversation, close the tab, and reopen to find the user never said it.
 *
 * The asymmetry is what makes it a defect rather than a style choice: the
 * EMPLOYEE's reply on the next lines is awaited and graded on what the server
 * answered. Only the founder's own words were exempt.
 *
 * One line above, the no-workspace branch appended their message as `"recorded"`
 * too — directly above its own refusal sentence. Nothing was recorded there and
 * nothing ever would be. Same fiction, and it is fixed here as well.
 *
 * §38: a write we did not see land is not a write we may report. The two words
 * are chosen to be true of what is actually known —
 *   "not confirmed"  the request was made and no confirmation came back
 *   "not recorded"   there was no workspace to write to; it definitely did not
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · put `void persistFounder(selectedKey, userMsg);` back
 *   · drop the `await founderWrite` so the promise goes unobserved again
 *   · have `restate` build a new array instead of matching the bubble by
 *     identity (it would relabel the wrong copy of a repeated message)
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHAT = readFileSync(join(ROOT, "src/components/os/views/EmployeeChatView.jsx"), "utf8");

/** The `const <name> = useCallback(<fn>, [deps])` body, paren-balanced. */
function callbackSource(src, name) {
  const marker = `const ${name} = useCallback(`;
  const at = src.indexOf(marker);
  assert.ok(at > -1, `HARNESS: \`${marker}\` not found`);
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
  const depsAt = inner.lastIndexOf("[");
  return { text: inner.slice(0, inner.lastIndexOf(",", depsAt)).trim(), start: at, end: i };
}

const SEND = callbackSource(CHAT, "send").text;
const STATUS_CITE = (() => {
  const at = CHAT.indexOf("function statusCite(");
  assert.ok(at > -1, "HARNESS: statusCite not found");
  const open = CHAT.indexOf("{", at);
  let depth = 0;
  let i = open;
  for (; i < CHAT.length; i += 1) {
    if (CHAT[i] === "{") depth += 1;
    else if (CHAT[i] === "}") { depth -= 1; if (depth === 0) break; }
  }
  // eslint-disable-next-line no-new-func
  return new Function(`${CHAT.slice(at, i + 1)}; return statusCite;`)();
})();

describe("PREMISE — what the founder is shown for each status word", () => {
  it("\"recorded\" prints no qualifier at all: it reads as an ordinary saved turn", () => {
    assert.equal(STATUS_CITE("", "recorded"), "");
    assert.equal(STATUS_CITE("Chat · founder", "recorded"), "Chat · founder");
  });

  it("a status the code has not seen before is printed verbatim, so an honest word reaches them", () => {
    assert.equal(STATUS_CITE("", "not confirmed"), "not confirmed");
    assert.equal(STATUS_CITE("", "not recorded"), "not recorded");
  });

  it("persistFounder really does swallow every failure into a bare null", () => {
    const persist = callbackSource(CHAT, "persistFounder").text;
    assert.match(persist, /if \(res\?\.error\) return null;/);
    assert.match(persist, /catch \{\s*return null;\s*\}/);
  });

  it("the employee's reply IS graded on the server's answer — the asymmetry this fixes", () => {
    /* Text alone: this passed while a reply whose write came back null still
     * read as an ordinary saved turn (audit F133). The behaviour is graded in
     * "a reply whose own line was not seen written" below. */
    assert.match(SEND, /const saved = await persistEffect\(selectedKey, msg\);/);
  });
});

describe("the founder's own turn is settled before send() returns", () => {
  it("THE DEFECT: the write is not fired and forgotten", () => {
    assert.doesNotMatch(SEND, /void persistFounder\(/,
      "an unobserved promise is how \"recorded\" became a claim nobody had checked");
    assert.match(SEND, /persistFounder\(selectedKey, userMsg\)\.then\(/);
  });

  it("and the promise is actually observed, not merely created", () => {
    assert.match(SEND, /const founderWrite = /);
    assert.match(SEND, /await founderWrite;/,
      "send() must not resolve while the founder's own turn is still unsettled");
  });

  it("a null result relabels the bubble", () => {
    assert.match(SEND, /if \(!saved\) restate\(selectedKey, userMsg, "not confirmed"\);/);
  });

  it("the no-workspace branch no longer calls an unwritten message recorded", () => {
    const at = SEND.indexOf("if (!client || !workspaceId) {");
    assert.ok(at > -1, "HARNESS: the no-workspace branch is gone");
    const branch = SEND.slice(at, SEND.indexOf("\n    }", at));
    assert.match(branch, /role: "user", text: q, status: "not recorded"/);
    assert.doesNotMatch(branch, /role: "user", text: q, status: "recorded"/);
    assert.match(branch, /Workspace not ready/, "HARNESS: wrong branch");
  });
});

describe("restate relabels the bubble it is about and no other", () => {
  const restateSrc = callbackSource(CHAT, "restate").text;

  /** The real `restate`, over a threads map this test owns. */
  const build = (seed) => {
    let threads = seed;
    // eslint-disable-next-line no-new-func
    const restate = new Function("setThreads", `return (${restateSrc});`)(
      (next) => { threads = typeof next === "function" ? next(threads) : next; },
    );
    return { restate, read: () => threads };
  };

  it("the same text sent twice: only the copy whose write failed is relabelled", () => {
    const first = { role: "user", text: "ship it", status: "recorded" };
    const reply = { role: "employee", text: "on it", status: "recorded" };
    const second = { role: "user", text: "ship it", status: "recorded" };
    const { restate, read } = build({ "ag-1": [first, reply, second] });
    restate("ag-1", second, "not confirmed");
    assert.deepEqual(read()["ag-1"].map((m) => m.status),
      ["recorded", "recorded", "not confirmed"],
      "identity, not text: a repeated message had the wrong copy relabelled");
  });

  it("other people's threads are untouched", () => {
    const mine = { role: "user", text: "ship it", status: "recorded" };
    const theirs = { role: "user", text: "ship it", status: "recorded" };
    const { restate, read } = build({ "ag-1": [mine], "ag-2": [theirs] });
    restate("ag-1", mine, "not confirmed");
    assert.equal(read()["ag-2"][0].status, "recorded");
  });

  it("an unknown thread is left empty rather than invented", () => {
    const { restate, read } = build({});
    restate("ag-missing", { role: "user", text: "hi" }, "not confirmed");
    assert.deepEqual(read()["ag-missing"], []);
  });
});

/**
 * ── AND IT SAID "RECORDED" WHILE THE WRITE WAS STILL IN FLIGHT ───────────────
 *
 * Relabelling on failure closed the back half of the hole and left the front
 * half open. `send` still appends their turn as `status: "recorded"` the instant
 * the user presses Send, and `statusCite` prints NOTHING for `"recorded"` — so for
 * the whole in-flight window, now up to 60 seconds against a slow plane, the user
 * reads an ordinary saved turn for a row nothing has looked at.
 *
 * The file's own rule at `restate` says it: a row we did not see written is not
 * a row we may show as written. That is a rule about what is KNOWN, and nothing
 * is known yet while the request is in the air. "not confirmed" is exactly true
 * of that window — the request was made and no confirmation came back — and it
 * is the word already in this file's vocabulary for it. It is quiet: a
 * qualifier in the cite line, not an error.
 *
 * This block does not read the source. It slices the real `send`, `append` and
 * `restate` out of the component and runs them, and asks what the founder's own
 * bubble says at each moment.
 *
 * MUTATIONS THAT MUST TURN THIS BLOCK RED:
 *   · append the founder's turn as `status: "recorded"` again
 *   · drop the `restate(selectedKey, userMsg, "recorded")` on the saved branch
 *     (a landed write would stay marked unsettled forever)
 */
describe("the founder's own bubble is unsettled until the write is observed", () => {
  const APPEND_SRC = callbackSource(CHAT, "append").text;
  const RESTATE_SRC = callbackSource(CHAT, "restate").text;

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
    /* HARNESS ONLY (2026-09-17): `send` grew two free identifiers when the
     * composer learnt to state a typed done_when — `bar` (the stated bar,
     * already graded by `composeDoneWhenBar`) and `clearBar` (consumed after a
     * mission row comes back). They are stubbed to "the user stated no bar", which
     * is the path every assertion in this file already walked, so nothing this
     * file pins about the founder's own bubble changes. */
    "bar", "clearBar", "SCHEDULE_PREFIX",
    /* HARNESS ONLY (audit F133): the Needs You rung reads `answerDidNotDo`.
     * No earlier assertion walked that rung, so it was never listed. */
    "answerDidNotDo",
  ];

  /**
   * The real `send`, over the real `append` and `restate`, with the founder's
   * write held open so the in-flight window can be inspected. Every collaborator
   * that would reach the network is a stub; the message routes to the plain
   * company-query rung, which is the shortest path through the ladder.
   */
  function drive(overrides = {}) {
    let threads = {};
    const setThreads = (next) => { threads = typeof next === "function" ? next(threads) : next; };
    // eslint-disable-next-line no-new-func
    const append = new Function("setThreads", `return (${APPEND_SRC});`)(setThreads);
    // eslint-disable-next-line no-new-func
    const restate = new Function("setThreads", `return (${RESTATE_SRC});`)(setThreads);

    let landWrite;
    const env = {
      selectedKey: "ag-1",
      selected: { name: "Sarah", agent_id: "ag-1" },
      busy: false,
      client: {},
      workspaceId: "ws-1",
      snapshot: {},
      ctx: { mission: null, missionId: null },
      team: [],
      append,
      restate,
      persistFounder: () => new Promise((resolve) => { landWrite = resolve; }),
      persistEffect: async () => null,
      setInput: () => {},
      setBusy: () => {},
      setAnalytics: () => {},
      setWatch: () => {},
      recordChatAnalytics: () => ({}),
      onEffectComplete: () => {},
      parseObjectiveFromChat: () => null,
      parseJudgmentFromChat: () => null,
      parseScheduleFromChat: () => null,
      parseRetireScheduleCommand: () => null,
      isRetireScheduleRequest: () => false,
      isSoftConsentAttempt: () => false,
      isWhatMattersQuery: () => false,
      pendingApprovalIdFromSnapshot: () => null,
      shouldQueueClaudeWork: () => ({ ok: false, reason: "other" }),
      classifyEmployeeQuestion: () => "status",
      answerEmployeeQuestion: async () => null,
      routeQuestion: async () => ({ ok: false }),
      employeeExecutorKind: () => "claude",
      isFounderInstruct: () => false,
      fetchFounderInstruct: async () => ({}),
      fetchFounderQuery: async () => ({ answer: "Noted." }),
      formatCitations: () => "",
      composeCommand: async () => ({ ok: false }),
      createObjective: async () => ({}),
      approveDecision: async () => ({}),
      createSchedule: async () => ({}),
      listSchedules: async () => ({}),
      retireSchedule: async () => ({}),
      startMachineMission: async () => ({}),
      fetchMissionDetail: async () => null,
      resolveWorkRepo: () => null,
      formatWorkQueuedReply: () => "",
      missionHonestyLine: () => "",
      bar: { state: "none", typed: null, say: "", reason: null },
      clearBar: () => {},
      SCHEDULE_PREFIX: /^(?:schedule|תזמון)\s*[:：]/i,
      answerDidNotDo: () => [],
      ...overrides,
    };
    // eslint-disable-next-line no-new-func
    const send = new Function(...NAMES, `return (${SEND});`)(...NAMES.map((n) => env[n]));
    return {
      send,
      /** Let the founder's write come back — a row, or the null persistFounder gives for every failure. */
      land: (saved) => landWrite(saved),
      theirs: () => (threads["ag-1"] || []).find((m) => m.role === "user"),
      /** The reply bubble(s) — everything in the thread that is not their turn. */
      replies: () => (threads["ag-1"] || []).filter((m) => m.role !== "user"),
    };
  }

  it("THE DEFECT: their turn does not read as saved while nothing has looked at the write", async () => {
    const d = drive();
    const done = d.send("ship it");

    const inFlight = d.theirs();
    assert.ok(inFlight, "HARNESS: their turn was never appended");
    assert.equal(inFlight.text, "ship it", "HARNESS: wrong bubble");
    assert.notEqual(inFlight.status, "recorded",
      "nothing had looked at the write yet. \"recorded\" is the one status that prints no "
      + "qualifier at all, so the user read an ordinary saved turn for a row that may never land");
    assert.notEqual(STATUS_CITE("Chat · founder", inFlight.status), "Chat · founder",
      "an unsettled turn must be visibly unsettled — statusCite must print something");

    d.land({ id: "m1", status: "recorded" });
    await done;
    assert.equal(d.theirs().status, "recorded",
      "once the write is observed the qualifier must go, or a landed row stays marked unsettled");
    assert.equal(STATUS_CITE("Chat · founder", d.theirs().status), "Chat · founder");
  });

  it("a write that came back with nothing stays not confirmed", async () => {
    const d = drive();
    const done = d.send("ship it");
    d.land(null);
    await done;
    assert.equal(d.theirs().status, "not confirmed",
      "persistFounder resolves null for every failure it swallows; null is the only signal there is");
  });

  /**
   * ── THE REPLY'S OWN LINE, AND THE EFFECT IT REPORTS, ARE TWO FACTS ───────────
   *
   * `reply()` appends the employee's (or the system's) bubble and awaits
   * `persistEffect`, which resolves null for every failure it swallows — and the
   * null was read only for analytics. The bubble kept `"recorded"`, which
   * `statusCite` prints as an ordinary saved turn, and the line was gone on the
   * next reload (audit F133).
   *
   * The first fix restated the reply's STATUS to "not confirmed" on every null.
   * That was rejected, correctly: `reply()` also carries effect words the server
   * has already confirmed — "applied" for a judgment `approveDecision` answered
   * or an instruct chain the server completed, "queued" for a queued chain or a
   * payment approval, "refused" for a refusal, and "recorded" for a standing
   * instruction `createSchedule` created. When only the chat line's write fails,
   * those became "not confirmed" — false by this file's own definition of the
   * word ("the request was made and no confirmation came back"), and an
   * invitation to send again and duplicate an instruction, a schedule or a
   * payment approval.
   *
   * So the effect word stays, and the line's own fate is a second qualifier:
   * `line: "not confirmed"`, printed by `statusCite` after the status.
   *
   * MUTATIONS THAT MUST TURN THIS BLOCK RED:
   *   · drop the `if (!saved)` relabel in `reply()` (the line reads as saved)
   *   · relabel the reply's `status` instead of its `line` (an applied effect
   *     reads "not confirmed")
   *   · have `statusCite` ignore its third argument
   *   · relabel on every reply, saved or not (a saved line reads unsettled)
   */
  describe("a reply whose own line was not seen written", () => {
    const shown = (m) => STATUS_CITE(m.cite, m.status, m.line);

    /** Send `q` through the real ladder with their own write landing, and return the reply bubble. */
    async function replyTo(q, overrides) {
      const d = drive(overrides);
      const done = d.send(q);
      d.land({ id: "m1", status: "recorded" });
      await done;
      const said = d.replies();
      assert.equal(said.length, 1, `HARNESS: expected one reply, got ${JSON.stringify(said)}`);
      return said[0];
    }

    it("THE FINDING: a plain \"recorded\" reply whose write came back null does not read as saved", async () => {
      const reply = await replyTo("ship it");
      assert.equal(reply.cite, "Query · company", "HARNESS: wrong rung");
      assert.notEqual(shown(reply), "Query · company",
        "persistEffect returned null (the write failed) yet the reply reads as an ordinary saved turn");
      assert.match(shown(reply), /not confirmed/);
    });

    it("CONTROL: a reply whose line came back written reads as an ordinary turn", async () => {
      const reply = await replyTo("ship it", { persistEffect: async () => ({ id: "e1", status: "recorded" }) });
      assert.equal(reply.line, undefined);
      assert.equal(shown(reply), "Query · company",
        "a line the server wrote must not be marked unsettled");
    });

    const CONFIRMED = [
      {
        name: "an instruct chain the server completed stays \"applied\"",
        q: "Instruct: send the invoices",
        overrides: {
          employeeExecutorKind: () => "cursor",
          isFounderInstruct: () => true,
          fetchFounderInstruct: async () => ({ answer: "Done.", completed: true, chain: [1, 2] }),
        },
        status: "applied",
        cite: "Instruct · chain complete · Sarah",
      },
      {
        name: "a payment approval the server queued stays \"queued\"",
        q: "Instruct: pay the supplier",
        overrides: {
          employeeExecutorKind: () => "cursor",
          isFounderInstruct: () => true,
          fetchFounderInstruct: async () => ({ answer: "Needs your approval.", payment_approval_id: "pay-12345678abcdef" }),
        },
        status: "queued",
        cite: "Instruct · approve → pay-1234… · Sarah",
      },
      {
        name: "a Needs You judgment approveDecision answered stays \"applied\"",
        q: "Approve: appr-12345678",
        overrides: {
          parseJudgmentFromChat: () => ({ approvalId: "appr-12345678", answer: "approve" }),
          approveDecision: async () => ({ ok: true }),
        },
        status: "applied",
        cite: "Needs You · appr-123…",
      },
      {
        name: "a refusal stays \"refused\"",
        q: "fix the build",
        overrides: {
          shouldQueueClaudeWork: () => ({ ok: false, reason: "not_claude", detail: "Sarah is not a Claude employee." }),
        },
        status: "refused",
        cite: "Chat · blocked",
      },
      {
        name: "a standing instruction createSchedule created stays \"recorded\" — not \"not confirmed\"",
        q: "Schedule: post the changelog / daily 09:00",
        overrides: {
          parseScheduleFromChat: () => ({ goal: "post the changelog", weekday: null, hour: 9, minute: 0 }),
          createSchedule: async () => ({ schedule: { label: "daily 09:00" } }),
        },
        status: "recorded",
        cite: "Schedule · daily 09:00",
      },
    ];

    for (const c of CONFIRMED) {
      it(`THE REVIEWER'S CASE: ${c.name} when only the chat line's write fails`, async () => {
        const reply = await replyTo(c.q, c.overrides);
        assert.equal(reply.cite, c.cite, "HARNESS: wrong rung");
        assert.equal(reply.status, c.status,
          "the server confirmed this effect; only the chat line failed. \"not confirmed\" here is false "
          + "and invites a re-send that duplicates it");
        assert.ok(shown(reply).startsWith(c.status === "recorded" ? c.cite : `${c.cite} · ${c.status}`),
          `the effect word must still be what the user reads first: ${shown(reply)}`);
        assert.match(shown(reply), /line not confirmed$/,
          "the line itself was not seen written, and that is said separately");
      });
    }
  });
});
