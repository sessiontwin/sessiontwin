import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  FOUNDER_HOME,
  FORMATION_PATH,
  SETUP_PATH,
  FIRST_OBJECTIVE_PATH,
  companyIsStaffed,
  parseObjectiveFromChat,
  parseJudgmentFromChat,
  isWhatMattersQuery,
  resolveFounderHome,
  legacySurfaceRedirect,
  parseScheduleFromChat,
} from "../src/lib/founder-home.js";

describe("resolveFounderHome", () => {
  it("sends incomplete setup to setup, not Runtime", () => {
    assert.equal(resolveFounderHome({ setupIncomplete: true }), SETUP_PATH);
  });

  it("sends a connected unstaffed company to first Objective — not hire theater", () => {
    assert.equal(resolveFounderHome({ setupIncomplete: false, staffed: false }), FIRST_OBJECTIVE_PATH);
    assert.notEqual(FIRST_OBJECTIVE_PATH, FORMATION_PATH);
  });

  it("sends a staffed company to Company OS — never /app", () => {
    assert.equal(resolveFounderHome({ setupIncomplete: false, staffed: true }), FOUNDER_HOME);
    assert.equal(FOUNDER_HOME, "/os");
    assert.notEqual(FOUNDER_HOME, "/app");
  });
});

describe("founderAuthNext", () => {
  it("remaps legacy /dashboard and /app to Company OS", async () => {
    const { founderAuthNext } = await import("../src/lib/founder-home.js");
    const { safeNextPath } = await import("../base44/shared/safe-next.js");
    assert.equal(founderAuthNext("/dashboard", safeNextPath), "/os");
    assert.equal(founderAuthNext("/app", safeNextPath), "/os");
    assert.equal(founderAuthNext("/dashboard?x=1", safeNextPath), "/os");
    assert.equal(founderAuthNext(null, safeNextPath), "/os");
    assert.equal(founderAuthNext("/os?section=connections", safeNextPath), "/os?section=connections");
    assert.equal(founderAuthNext("/formation", safeNextPath), "/formation");
    assert.equal(founderAuthNext("/onboarding", safeNextPath), "/onboarding");
    assert.equal(founderAuthNext("/onboarding/setup", safeNextPath), "/onboarding/setup");
    assert.equal(founderAuthNext("/settings#cli", safeNextPath), "/settings#cli");
  });

  it("Login sends new sessions to onboarding, not a second home", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const { dirname, join } = await import("node:path");
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const login = readFileSync(join(root, "src/pages/Login.jsx"), "utf8");
    assert.match(login, /params\.get\("next"\) \|\| "\/onboarding"/);
    assert.equal(FOUNDER_HOME, "/os");
  });
});

describe("companyIsStaffed", () => {
  it("ignores empty and non-ready rows", () => {
    assert.equal(companyIsStaffed([]), false);
    assert.equal(companyIsStaffed([{ hire_phase: "hiring" }]), false);
    assert.equal(companyIsStaffed([{ hire_phase: "ready", id: "a1" }]), true);
    assert.equal(companyIsStaffed([{ id: "legacy-no-phase" }]), true);
  });
});

describe("parseObjectiveFromChat", () => {
  it("requires an explicit prefix — never invents from a question", () => {
    assert.equal(parseObjectiveFromChat("What needs me?"), null);
    assert.equal(parseObjectiveFromChat("Ship billing"), null);
    assert.equal(parseObjectiveFromChat("send the invoice"), null);
  });

  it("parses Objective: statement", () => {
    assert.deepEqual(parseObjectiveFromChat("Objective: Ship the billing fix"), {
      statement: "Ship the billing fix",
      target: null,
    });
  });

  it("parses a done-when / target clause", () => {
    assert.deepEqual(
      parseObjectiveFromChat("Objective: Ship billing / done when tests pass"),
      { statement: "Ship billing", target: "tests pass" },
    );
    assert.deepEqual(
      parseObjectiveFromChat("Achieve: Cut churn · target: under 2%"),
      { statement: "Cut churn", target: "under 2%" },
    );
  });

  it("accepts Hebrew יעד:", () => {
    assert.deepEqual(parseObjectiveFromChat("יעד: לסגור את הפער"), {
      statement: "לסגור את הפער",
      target: null,
    });
  });
});

describe("legacySurfaceRedirect", () => {
  it("hard-redirects /dashboard and /app to Company OS", () => {
    assert.equal(legacySurfaceRedirect("/dashboard"), "/os");
    assert.equal(legacySurfaceRedirect("/app"), "/os");
    assert.equal(legacySurfaceRedirect("/dashboard", "?sim=1"), "/os");
    assert.equal(legacySurfaceRedirect("/os"), null);
  });

  it("hard-redirects vision HQ and orphan HTML to Company OS", () => {
    assert.equal(legacySurfaceRedirect("/vision/company-os.html"), "/os");
    assert.equal(legacySurfaceRedirect("/vision/ultimate-vision-organized.html"), "/os");
    assert.equal(legacySurfaceRedirect("/company-os-cursor-grade.html"), "/os");
    assert.equal(legacySurfaceRedirect("/formation-v4.html"), "/os");
    assert.equal(legacySurfaceRedirect("/vision/runtime-bridge.js"), null);
  });

  it("preserves a Runtime mission bookmark as an OS deep link", () => {
    assert.equal(
      legacySurfaceRedirect("/app", "?mission=m-99"),
      "/os?view=missions&id=m-99",
    );
  });
});

describe("parseJudgmentFromChat", () => {
  it("requires an explicit Approve:/Deny: — never invents from yes", () => {
    assert.equal(parseJudgmentFromChat("yes"), null);
    assert.equal(parseJudgmentFromChat("ok"), null);
    assert.equal(parseJudgmentFromChat("approve this"), null);
  });

  it("parses Approve: and Deny: with an id", () => {
    assert.deepEqual(parseJudgmentFromChat("Approve: ap-123"), {
      approvalId: "ap-123",
      answer: "approve",
    });
    assert.deepEqual(parseJudgmentFromChat("Judgment: deny ap-123"), {
      approvalId: "ap-123",
      answer: "deny",
    });
  });
});

describe("isSoftConsentAttempt", () => {
  it("flags yes/ok/lgtm so chat can teach Judgment format", async () => {
    const { isSoftConsentAttempt, pendingApprovalIdFromSnapshot } = await import(
      "../src/lib/founder-home.js"
    );
    assert.equal(isSoftConsentAttempt("yes"), true);
    assert.equal(isSoftConsentAttempt("LGTM"), true);
    assert.equal(isSoftConsentAttempt("Approve: ap-1"), false);
    assert.equal(
      pendingApprovalIdFromSnapshot({
        judgment: { items: [{ kind: "approval", approval_id: "ap-9" }] },
      }),
      "ap-9",
    );
    assert.equal(pendingApprovalIdFromSnapshot({ judgment: { items: [] } }), null);
  });
});

describe("isWhatMattersQuery", () => {
  it("matches the operate-company phrase and nothing else", () => {
    assert.equal(isWhatMattersQuery("What matters?"), true);
    assert.equal(isWhatMattersQuery("what needs me"), true);
    assert.equal(isWhatMattersQuery("What happened overnight?"), false);
    // The ChatRail fallback chip's send text (2026-08-21) routes to the brief, not here.
    assert.equal(isWhatMattersQuery("What happened while I was away?"), false);
  });
});

describe("parseScheduleFromChat", () => {
  it("a typed Schedule: command is the declared intent — daily and weekly", () => {
    assert.deepEqual(
      parseScheduleFromChat("Schedule: run the suite and fix reds / daily 09:00"),
      { goal: "run the suite and fix reds", weekday: null, hour: 9, minute: 0 },
    );
    assert.deepEqual(
      parseScheduleFromChat("Schedule: check the PRs / monday 08:30"),
      { goal: "check the PRs", weekday: 0, hour: 8, minute: 30 },
    );
    assert.deepEqual(
      parseScheduleFromChat("תזמון: לבדוק את הריפו / כל יום 09:00"),
      { goal: "לבדוק את הריפו", weekday: null, hour: 9, minute: 0 },
    );
  });

  it("Hebrew 'כל יום <weekday>' is weekly, not daily (audit F31)", () => {
    /* 'כל יום שני' is how Hebrew says "every Monday". The daily test matched
     * the substring 'כל יום' before the weekday was looked at, so the
     * founder's weekly instruction ran seven times a week. */
    assert.deepEqual(
      parseScheduleFromChat("תזמון: לבדוק את ה-PRs / כל יום שני 08:30"),
      { goal: "לבדוק את ה-PRs", weekday: 0, hour: 8, minute: 30 },
    );
    assert.deepEqual(
      parseScheduleFromChat("תזמון: לבדוק את ה-PRs / כל יום ראשון 08:30"),
      { goal: "לבדוק את ה-PRs", weekday: 6, hour: 8, minute: 30 },
    );
  });

  it("never invents a schedule from prose, a missing time, or an unknown day", () => {
    assert.equal(parseScheduleFromChat("please check the PRs every morning"), null);
    assert.equal(parseScheduleFromChat("Schedule: no time here"), null);
    assert.equal(parseScheduleFromChat("Schedule: check PRs / someday 09:00"), null);
    assert.equal(parseScheduleFromChat("Schedule: check PRs / daily 09:00?"), null,
      "a declaration does not end in a question mark");
    assert.equal(parseScheduleFromChat("yes"), null);
    assert.equal(parseScheduleFromChat(""), null);
  });

  it("a malformed Schedule: is refused in chat, never queued as work", () => {
    // The view intercepts the prefix before the work-order gate; a schedule
    // that fails to parse must not silently become a Claude mission.
    const view = readFileSync(new URL("../src/components/os/views/EmployeeChatView.jsx", import.meta.url), "utf8");
    const prefix = view.indexOf("schedulePrefixed && !schedule");
    /* RE-ANCHORED 2026-09-17, same fact, better locator. This read
     * `indexOf("shouldQueueClaudeWork(q, selected)")` — the FIRST mention of
     * the gate anywhere in the handler. When the composer learnt to state a
     * typed done_when, a guard above the ladder began asking the same pure
     * function whether a stated bar has anywhere to travel, and this assertion
     * went red over a call that queues nothing. The fact it pins is unchanged
     * and is now pinned precisely: the rung that ENQUEUES machine work — the
     * `const work =` binding the mission rung reads — still sits after the
     * malformed-schedule refusal, so a schedule that failed to parse cannot
     * become a Claude mission. */
    const workGate = view.indexOf("const work = shouldQueueClaudeWork(q, selected)");
    if (workGate < 0) {
      throw new Error("the work-order gate binding is gone — find where machine work is enqueued now");
    }
    if (!(prefix > 0 && workGate > prefix)) {
      throw new Error("the malformed-schedule refusal must sit before the work-order gate");
    }
  });
});
