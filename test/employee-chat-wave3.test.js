/**
 * People · Chat — Wave 3: context strip, prefills, honest rail context.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  employeeContextFacts,
  draftFromDecision,
  draftFromMission,
  draftFromCase,
  draftHireHello,
} from "../src/lib/employee-chat-context.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("Employee Chat Wave 3 context helpers", () => {
  it("builds facts only from live card fields", () => {
    const ctx = employeeContextFacts({
      name: "Sarah",
      department_id: "engineering",
      mission: "Auth migration",
      mission_id: "m-1",
      needs_founder: true,
      executor_uri: "cli://claude-code",
      run_state: "working",
    });
    assert.equal(ctx.needsYou, true);
    assert.equal(ctx.missionId, "m-1");
    assert.ok(ctx.facts.some((f) => f.label === "Mission"));
    assert.ok(ctx.facts.some((f) => f.label === "Needs you"));
    assert.doesNotMatch(JSON.stringify(ctx), /routine|Salesforce|LinkedIn/i);
  });

  it("drafts stay honest and bounded", () => {
    assert.match(draftFromDecision({ title: "Pay vendor", summary: "Approve $40" }), /Pay vendor/);
    assert.match(draftFromMission({ goal: "Ship auth" }, { name: "Sarah Chen" }), /Ship auth/);
    assert.match(draftFromCase({ case_number: "C-12", subject: "Login loop", customer_name: "Ada" }), /C-12/);
    assert.match(draftHireHello({ display_name: "Blake" }), /Blake/);
  });
});

describe("Employee Chat Wave 3 product surface", () => {
  it("EmployeeChatView renders a context strip", () => {
    const src = read("src/components/os/views/EmployeeChatView.jsx");
    assert.match(src, /employee-chat-context/);
    assert.match(src, /employeeContextFacts/);
    assert.match(src, /draftFrom/);
    assert.match(src, /onOpenMission/);
  });

  it("ChatRail shows EmployeeContextPanel when focusEmployee is set", () => {
    const src = read("src/components/os/ChatRail.jsx");
    assert.match(src, /EmployeeContextPanel/);
    assert.match(src, /focusEmployee/);
  });

  it("company surfaces prefill Chat with from labels", () => {
    assert.match(read("src/components/os/views/DecisionsView.jsx"), /from: "Needs You"/);
    assert.match(read("src/components/os/views/MissionDetailView.jsx"), /from: "Mission"/);
    assert.match(read("src/components/os/views/OverviewView.jsx"), /from: "Overview"/);
    assert.match(read("src/components/CustomerOpsPanel.jsx"), /from: "Case"/);
    assert.match(read("src/pages/OS.runtime.jsx"), /from: "Hire"/);
    assert.match(read("src/pages/OS.runtime.jsx"), /draftHireHello/);
  });

  it("does not invent fiction screen or routines in product chat CSS/UI", () => {
    const css = read("src/styles/os-cursor.css");
    assert.match(css, /employee-chat-context/);
    assert.match(css, /employee-context-panel/);
    assert.doesNotMatch(css, /salesforce-screen|linkedin-routine/i);
    const panel = read("src/components/os/EmployeeContextPanel.jsx");
    assert.doesNotMatch(panel, /className=.*(?:screen-preview|routines)/i);
    assert.doesNotMatch(panel, /Salesforce|LinkedIn/);
  });
});
