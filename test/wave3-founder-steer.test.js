/**
 * Wave 3 — Founder can steer the company from /os (F1–F8).
 *
 * Exit gate pins: policy bind path, deep links, chat actions, a11y markers,
 * management liveness copy, and narrow machine `advance` allowlist.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyPolicies,
  normalizePolicy,
  POLICY_KIND_NAMES,
} from "../base44/shared/policy.js";
import {
  MACHINE_ALLOWED_ACTIONS,
  machineAdvanceGate,
  machineHeartbeatGate,
  machineMayRequestAction,
} from "../base44/shared/service-token.js";
import {
  parseOsDeepLink,
  buildOsDeepLinkQuery,
  normalizeOsSection,
  viewForSection,
  deepLinkIdKind,
} from "../src/lib/os-deep-link.js";
import { managementLine } from "../src/lib/super-agent-presentation.js";
import { parseObjectiveFromChat } from "../src/lib/founder-home.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("F1 — policy authoring binds (not Memory regex)", () => {
  it("PoliciesView is a Policy writer, not a memory regex screen", () => {
    const src = read("src/components/os/views/PoliciesView.jsx");
    assert.match(src, /onCreatePolicy/);
    assert.match(src, /No policies/);
    assert.match(src, /Your rules/);
    assert.match(src, /What the company has learned/);
    assert.doesNotMatch(
      src,
      /snapshot\.memory.*filter.*policy/,
      "must not be the old memory-only surface",
    );
  });

  it("create → normalize → apply binds ask_before_department", () => {
    const n = normalizePolicy({
      kind: "ask_before_department",
      params: { department_id: "engineering" },
      note: "Ship carefully",
    });
    assert.equal(n.ok, true);
    const held = applyPolicies(
      [{ id: "p1", status: "active", ...n.policy }],
      { objective: { id: "o1", department_id: "engineering", statement: "Ship", target: "tests" } },
    );
    assert.equal(held.hold, true);
    assert.equal(held.policy_id, "p1");
  });

  it("empty policy set changes nothing — honest empty", () => {
    assert.deepEqual(
      applyPolicies([], { objective: { department_id: "engineering" } }),
      { hold: false, reason: null, question: null, policy_id: null },
    );
  });

  it("tick consults applyPolicies", () => {
    const tick = read("base44/shared/super-agent-tick.js");
    assert.match(tick, /applyPolicies/);
    assert.ok(POLICY_KIND_NAMES.length >= 4);
  });
});

describe("F2 / F3 — onboarding honesty + Objectives climax", () => {
  it("OnboardingSetup does not require PAT on the product path", () => {
    const src = read("src/pages/OnboardingSetup.jsx");
    assert.match(src, /devBypassEnabled/);
    assert.match(src, /Skip is honest shadow mode/);
    assert.match(src, /Connect, then state an Objective/);
    assert.match(src, /creating a token alone is not enough/);
    assert.match(src, /Continue to Company OS · first Objective/);
    assert.match(src, /Dev harness/);
    assert.match(src, /ghp_…/);
  });

  it("Formation and hire climax route to Objectives", () => {
    const formation = read("src/pages/Formation.jsx");
    assert.match(formation, /\/os\?view=objectives/);
    const os = read("src/pages/OS.runtime.jsx");
    assert.match(os, /state an objective/);
    assert.match(os, /goSection\("objectives"\)/);
    const setup = read("src/pages/OnboardingSetup.jsx");
    assert.match(setup, /FIRST_OBJECTIVE_PATH/);
    assert.match(setup, /Record objective → Company OS/);
    assert.doesNotMatch(setup, /Design AI organization/);
  });
});

describe("F4 — Chat can create Objective / open Needs You", () => {
  it("parseObjectiveFromChat accepts Objective: prefix", () => {
    assert.deepEqual(parseObjectiveFromChat("Objective: ship billing"), {
      statement: "ship billing",
      target: null,
    });
  });

  it("ChatRail exposes create-objective and Needs You actions", () => {
    const src = read("src/components/os/ChatRail.jsx");
    assert.match(src, /createObjective/);
    assert.match(src, /Open Needs You/);
    assert.match(src, /State an objective/);
    assert.match(src, /onGoSection\?\.\("decisions"\)/);
    assert.match(src, /parseJudgmentFromChat/);
    assert.match(src, /approveDecision/);
    assert.match(src, /What matters\?/);
  });
});

describe("F5 — /os?view=&id= deep links", () => {
  it("needs-you maps to decisions and writes view=", () => {
    assert.equal(normalizeOsSection("needs-you"), "decisions");
    assert.equal(viewForSection("decisions"), "needs-you");
    assert.equal(buildOsDeepLinkQuery({ section: "decisions" }), "view=needs-you");
    assert.equal(
      buildOsDeepLinkQuery({ section: "objective", id: "obj-1" }),
      "view=objective&id=obj-1",
    );
  });

  it("parseOsDeepLink reads view and legacy section", () => {
    const a = parseOsDeepLink(new URLSearchParams("view=missions&id=m1"));
    assert.equal(a.section, "missions");
    assert.equal(a.id, "m1");
    assert.equal(deepLinkIdKind(a.section), "mission");
    const b = parseOsDeepLink(new URLSearchParams("section=brief"));
    assert.equal(b.section, "brief");
    assert.equal(b.view, "brief");
  });

  it("OS.runtime writes view= on navigation", () => {
    const src = read("src/pages/OS.runtime.jsx");
    assert.match(src, /writeDeepLink/);
    assert.match(src, /parseOsDeepLink/);
    assert.match(src, /buildOsDeepLinkQuery/);
  });
});

describe("F6 — a11y pack", () => {
  it("toasts are aria-live; Hire is a real modal; Brief Open contrast", () => {
    const os = read("src/pages/OS.runtime.jsx");
    assert.match(os, /aria-live="polite"/);
    const hire = read("src/components/os/HirePanel.jsx");
    assert.match(hire, /aria-modal="true"/);
    assert.match(hire, /role="dialog"/);
    assert.match(hire, /focusables/);
    const css = read("src/styles/os-cursor.css");
    assert.match(css, /brief-open-affordance/);
    assert.match(css, /--ink-2/);
  });
});

describe("F7 — management liveness at company level", () => {
  it("dead ≠ patient in managementLine", () => {
    assert.equal(managementLine({ state: "never", live_objectives: 2, last_tick_at: null, age_ms: null }).tone, "warn");
    assert.equal(managementLine({ state: "stale", live_objectives: 1, last_tick_at: "x", age_ms: 40 * 60_000 }).tone, "warn");
    assert.equal(managementLine({ state: "live", live_objectives: 1, last_tick_at: "x", age_ms: 60_000 }).tone, "ok");
    assert.equal(managementLine(null).tone, "unknown");
  });

  it("Overview surfaces company-level management and a visible stale tick", () => {
    const src = read("src/components/os/views/OverviewView.jsx");
    assert.match(src, /managementLine/);
    assert.match(src, /management-liveness/);
    assert.match(src, /data-stale/);
    assert.match(src, /data-blocked-on-ops/);
  });
});

describe("F8 — narrow advance on MACHINE_ALLOWED_ACTIONS", () => {
  it("advance is allowlisted and implemented", () => {
    assert.ok(MACHINE_ALLOWED_ACTIONS.includes("advance"));
    assert.equal(machineMayRequestAction("advance"), true);
    const entry = read("base44/functions/workspace/entry.js");
    assert.match(entry, /action === "advance"/);
    assert.match(entry, /machineAdvanceGate/);
    assert.match(entry, /machineHeartbeatGate/);
    assert.match(entry, /runMachineHeartbeat/);
  });

  it("cross-tenant advance refuses without confirming the other tenant", () => {
    const gate = machineAdvanceGate({
      workspace_id: "ws-a",
      mission: { id: "m1", workspace_id: "ws-b" },
      scopes: ["mission:enqueue"],
    });
    assert.equal(gate.ok, false);
    assert.equal(gate.status, 404);
    assert.equal(gate.reason, "cross_tenant");
  });

  it("missing mission:enqueue is forbidden", () => {
    const gate = machineAdvanceGate({
      workspace_id: "ws-a",
      mission: { id: "m1", workspace_id: "ws-a" },
      scopes: ["workspace:read"],
    });
    assert.equal(gate.ok, false);
    assert.equal(gate.status, 403);
  });

  it("same-tenant with enqueue is allowed", () => {
    const gate = machineAdvanceGate({
      workspace_id: "ws-a",
      mission: { id: "m1", workspace_id: "ws-a" },
      scopes: ["mission:enqueue"],
    });
    assert.deepEqual(gate, { ok: true, mission_id: "m1" });
  });

  it("machine heartbeat (no mission_id) is tenant-scoped and needs enqueue", () => {
    const ok = machineHeartbeatGate({ workspace_id: "ws-a", scopes: ["mission:enqueue"] });
    assert.deepEqual(ok, { ok: true, workspace_id: "ws-a", heartbeat: true });
    const noScope = machineHeartbeatGate({ workspace_id: "ws-a", scopes: ["workspace:read"] });
    assert.equal(noScope.ok, false);
    assert.equal(noScope.status, 403);
  });
});

describe("T4 residual — Settings does not sell verified runs", () => {
  it("Plan copy says started runs, not verified runs", () => {
    const src = read("src/pages/Settings.jsx");
    assert.doesNotMatch(src, /verified runs/i);
    assert.match(src, /started runs/i);
  });
});
