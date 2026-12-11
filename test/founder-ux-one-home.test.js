/**
 * Session F / D2 CODE — one home /os, onboarding → first Objective, policy bind.
 *
 * Partner-day (stranger reaches verified work with ≤1 help session):
 * BLOCKED-ON-D1-LIVE. This file is CODE + harness, not LIVE-PROVEN.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  FOUNDER_HOME,
  FIRST_OBJECTIVE_PATH,
  FORMATION_PATH,
  legacySurfaceRedirect,
  parseJudgmentFromChat,
  isWhatMattersQuery,
  resolveFounderHome,
} from "../src/lib/founder-home.js";
import { applyPolicies, normalizePolicy } from "../base44/shared/policy.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("D2.2 — hard-redirect /app and /dashboard to /os", () => {
  it("legacySurfaceRedirect maps both surfaces to Company OS", () => {
    assert.equal(legacySurfaceRedirect("/app"), FOUNDER_HOME);
    assert.equal(legacySurfaceRedirect("/dashboard"), FOUNDER_HOME);
    assert.equal(legacySurfaceRedirect("/dashboard", "?sim=1&tab=company"), FOUNDER_HOME);
    assert.equal(
      legacySurfaceRedirect("/app", "?mission=ms-1"),
      "/os?view=missions&id=ms-1",
    );
  });

  it("App.jsx routes /app and /dashboard through LegacyToOs — not Dashboard/Runtime", () => {
    const app = read("src/App.jsx");
    assert.match(app, /path="\/app"/);
    assert.match(app, /path="\/dashboard"/);
    assert.match(app, /LegacyToOs/);
    assert.match(app, /legacySurfaceRedirect/);
    assert.match(app, /path="\/vision"/);
    assert.match(app, /path="\/vision\/\*"/);
    assert.doesNotMatch(app, /element=\{<Dashboard/);
    assert.doesNotMatch(app, /element=\{<Runtime/);
    assert.doesNotMatch(app, /from "\.\/pages\/Dashboard/);
    assert.doesNotMatch(app, /from "\.\/pages\/Runtime/);
  });

  it("primary nav does not offer a competing Runtime or legacy dashboard", () => {
    const header = read("src/components/ShellHeader.jsx");
    assert.doesNotMatch(header, /to="\/app"/);
    assert.doesNotMatch(header, /to="\/dashboard"/);
    const os = read("src/pages/OS.runtime.jsx");
    assert.doesNotMatch(os, /to="\/app"/);
    const office = read("src/components/os/EmployeeOffice.jsx");
    assert.match(office, /\/os\?view=missions&id=/);
    assert.doesNotMatch(office, /\/app\?mission=/);
  });
});

describe("D2.1 — onboarding connect → machine → first Objective", () => {
  it("setup climax is first Objective, not invented staffing", () => {
    const setup = read("src/pages/OnboardingSetup.jsx");
    assert.match(setup, /createObjective/);
    assert.match(setup, /FIRST_OBJECTIVE_PATH/);
    assert.match(setup, /Record objective → Company OS/);
    assert.match(setup, /This does not hire anyone/);
    assert.match(setup, /Connect, then state an Objective/);
    assert.match(setup, /State it now/);
    assert.match(setup, /Create link token/);
    assert.match(setup, /Machine commands \(optional detail\)/);
    assert.doesNotMatch(setup, /Design AI organization/);
    assert.doesNotMatch(setup, /After machine \+ repo/);
    assert.equal(FIRST_OBJECTIVE_PATH, "/os?view=objectives");
    assert.notEqual(FIRST_OBJECTIVE_PATH, FORMATION_PATH);
  });

  it("unstaffed connected company lands on Objectives, not Formation", () => {
    assert.equal(
      resolveFounderHome({ setupIncomplete: false, staffed: false }),
      FIRST_OBJECTIVE_PATH,
    );
  });
});

describe("D2.4 — chat: Objective / Judgment / what matters", () => {
  it("ChatRail can create an Objective, answer Judgment, and say what matters", () => {
    const src = read("src/components/os/ChatRail.jsx");
    assert.match(src, /parseObjectiveFromChat/);
    assert.match(src, /parseJudgmentFromChat/);
    assert.match(src, /approveDecision/);
    assert.match(src, /isWhatMattersQuery/);
    assert.match(src, /isSoftConsentAttempt/);
    assert.match(src, /What matters\?/);
    assert.match(src, /yes.*is never consent/i);
    assert.match(src, /\bSend\b/);
  });

  it("Judgment parse is explicit — yes is not consent", () => {
    assert.equal(parseJudgmentFromChat("yes"), null);
    assert.deepEqual(parseJudgmentFromChat("Approve: ap-9"), {
      approvalId: "ap-9",
      answer: "approve",
    });
    assert.equal(isWhatMattersQuery("What matters?"), true);
  });
});

describe("D2.3 — policy authoring v0 binds Runtime (not Memory regex)", () => {
  it("start_machine_mission consults applyPolicies before enqueue", () => {
    const entry = read("base44/functions/workspace/entry.js");
    const start = entry.indexOf('if (action === "start_machine_mission")');
    assert.ok(start > -1, "start_machine_mission missing");
    const next = entry.indexOf("if (action ===", start + 10);
    const block = entry.slice(start, next > start ? next : undefined);
    const consult = block.indexOf("applyPolicies(");
    const enqueue = block.indexOf("enqueueMachineMission(");
    assert.ok(consult > -1, "Runtime start does not consult applyPolicies");
    assert.ok(enqueue > -1, "Runtime start no longer enqueues");
    assert.ok(consult < enqueue, "policy bind after enqueue would start work the user asked to hold");
    assert.match(block, /status: 409/);
  });

  it("a repo policy holds a Runtime-shaped start and does not invent staff", () => {
    const n = normalizePolicy({
      kind: "ask_before_repo",
      params: { repo: "acme/api" },
      note: "Production deploys",
    });
    assert.equal(n.ok, true);
    const held = applyPolicies(
      [{ id: "p-runtime", status: "active", ...n.policy }],
      {
        objective: { statement: "Ship hotfix", target: "tests", department_id: "engineering" },
        repo: "acme/api",
      },
    );
    assert.equal(held.hold, true);
    assert.equal(held.reason, "policy");
    assert.equal(held.policy_id, "p-runtime");
    const clear = applyPolicies(
      [{ id: "p-runtime", status: "active", ...n.policy }],
      { objective: { statement: "Ship hotfix", target: "tests" }, repo: "acme/other" },
    );
    assert.equal(clear.hold, false);
  });

  it("PoliciesView is still a writer, not a memory regex screen", () => {
    const src = read("src/components/os/views/PoliciesView.jsx");
    assert.match(src, /onCreatePolicy/);
    assert.match(src, /No policies/);
    // "bind Runtime starts" in founder words: every start of work.
    assert.match(src, /bind every start of work/);
    assert.doesNotMatch(src, /snapshot\.memory.*filter.*policy/);
  });
});

describe("D2.2 leftover — post-auth next never parks on /dashboard", () => {
  it("safeNextPath remaps legacy homes before Login hands off", async () => {
    const { safeNextPath } = await import("../base44/shared/safe-next.js");
    assert.equal(safeNextPath("/dashboard"), FOUNDER_HOME);
    assert.equal(safeNextPath("/app"), FOUNDER_HOME);
    assert.equal(safeNextPath("dashboard"), FOUNDER_HOME);
    const prepare = read("bin/prepare.js");
    assert.match(prepare, /\?next=\/os/);
    assert.doesNotMatch(prepare, /\?next=\/dashboard/);
  });
});

describe("D2 partner-day", () => {
  it("is labelled BLOCKED-ON-D1-LIVE in this harness", () => {
    const self = read("test/founder-ux-one-home.test.js");
    assert.match(self, /BLOCKED-ON-D1-LIVE/);
  });
});
