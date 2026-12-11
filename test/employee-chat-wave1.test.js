/**
 * People · Chat — Wave 1 pins: deep link, nav, view, CTAs.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseOsDeepLink,
  buildOsDeepLinkQuery,
  normalizeOsSection,
  viewForSection,
  deepLinkIdKind,
} from "../src/lib/os-deep-link.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("Employee Chat deep links", () => {
  it("normalizes chat view and treats id as employee", () => {
    assert.equal(normalizeOsSection("chat"), "chat");
    assert.equal(viewForSection("chat"), "chat");
    assert.equal(deepLinkIdKind("chat"), "employee");
  });

  it("parses /os?view=chat&id=", () => {
    const parsed = parseOsDeepLink(new URLSearchParams("view=chat&id=agent-sarah"));
    assert.equal(parsed.section, "chat");
    assert.equal(parsed.id, "agent-sarah");
    assert.equal(parsed.view, "chat");
  });

  it("builds chat deep link query", () => {
    const q = buildOsDeepLinkQuery({ section: "chat", id: "agent-1" });
    assert.equal(q, "view=chat&id=agent-1");
  });
});

describe("Employee Chat product surface", () => {
  it("OS nav includes Chat under People without removing Employees", () => {
    const os = read("src/pages/OS.runtime.jsx");
    assert.match(os, /id: "employees"/);
    assert.match(os, /id: "chat"/);
    assert.match(os, /EmployeeChatView/);
    assert.match(os, /openEmployeeChat/);
    assert.match(os, /VALID_SECTIONS[\s\S]*"chat"/);
  });

  it("EmployeeChatView exists and does not invent Runtime completions", () => {
    const src = read("src/components/os/views/EmployeeChatView.jsx");
    assert.match(src, /Instruct this employee|Instruct \$\{/);
    assert.match(src, /fetchFounderInstruct/);
    assert.match(src, /createObjective/);
    assert.doesNotMatch(src, /25 drafts ready/);
    assert.doesNotMatch(src, /simulated:\s*true/);
  });

  it("Employees and detail expose Chat CTAs", () => {
    assert.match(read("src/components/os/views/EmployeesView.jsx"), /onChatEmployee/);
    assert.match(read("src/components/os/views/EmployeeDetailView.jsx"), /onChat/);
    assert.match(read("src/components/os/views/DecisionsView.jsx"), /Talk to/);
    assert.match(read("src/components/os/views/MissionDetailView.jsx"), /onChatEmployee/);
    assert.match(read("src/components/os/views/MissionsView.jsx"), /onChatEmployee/);
    assert.match(read("src/components/os/views/ObjectiveDetailView.jsx"), /Chat with/);
    assert.match(read("src/components/os/views/SuperAgentsView.jsx"), /onChatEmployee/);
    assert.match(read("src/components/os/views/DailyBriefView.jsx"), /Talk to/);
    assert.match(read("src/components/os/views/MemoryView.jsx"), /Chat with/);
    assert.match(
      read("src/components/os/views/ObjectivesView.jsx"),
      /Chat CTA skipped on this dense list/,
    );
  });

  it("openEmployeeChat never invents a person via team\\[0\\] fallback", () => {
    const os = read("src/pages/OS.runtime.jsx");
    assert.match(os, /Never invents a person/);
    assert.doesNotMatch(os, /team\[0\]\.agent_id \|\| team\[0\]\.id/);
    assert.match(os, /Do not invent a person/);
  });
});