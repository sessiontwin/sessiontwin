/**
 * Wave 1 hub trust — connector honesty, PAT gate, Cursor blocked, navigation.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  githubConnectorStatus,
  machineToolStatusPill,
} from "../base44/shared/github-connector-status.js";
import {
  githubOAuthConfigured,
  githubPatHarnessAllowed,
} from "../base44/shared/github-oauth.js";
import { FOUNDER_HOME, founderAuthNext } from "../src/lib/founder-home.js";
import { buildJudgmentQueue } from "../base44/shared/os-brief.js";
import { assertExecutorHireable } from "../base44/shared/hire-agent.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("H1 — PAT is harness-only", () => {
  it("githubPatHarnessAllowed is false in production-like env", () => {
    const prev = {
      ALLOW_GITHUB_PAT: process.env.ALLOW_GITHUB_PAT,
      NODE_ENV: process.env.NODE_ENV,
    };
    delete process.env.ALLOW_GITHUB_PAT;
    process.env.NODE_ENV = "production";
    assert.equal(githubPatHarnessAllowed(), false);
    process.env.ALLOW_GITHUB_PAT = "1";
    assert.equal(githubPatHarnessAllowed(), true);
    delete process.env.ALLOW_GITHUB_PAT;
    process.env.NODE_ENV = "test";
    assert.equal(githubPatHarnessAllowed(), true);
    if (prev.ALLOW_GITHUB_PAT === undefined) delete process.env.ALLOW_GITHUB_PAT;
    else process.env.ALLOW_GITHUB_PAT = prev.ALLOW_GITHUB_PAT;
    if (prev.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev.NODE_ENV;
  });

  it("OnboardingSetup + Settings gate PAT behind devBypassEnabled", () => {
    const onboard = readFileSync(join(root, "src/pages/OnboardingSetup.jsx"), "utf8");
    const settings = readFileSync(join(root, "src/pages/Settings.jsx"), "utf8");
    assert.match(onboard, /devBypassEnabled\(\)/);
    assert.match(onboard, /Connect with PAT/);
    assert.match(settings, /devBypassEnabled\(\)/);
    assert.match(settings, /Dev harness PAT/);
    // Product primary CTA is OAuth, not PAT.
    assert.match(onboard, /github-oauth/);
    assert.match(settings, /Connect with GitHub/);
  });
});

describe("H2 — missing OAuth secrets never say Connected", () => {
  it("githubOAuthConfigured reflects env", () => {
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;
    assert.equal(githubOAuthConfigured(), false);
  });

  it("NOT CONFIGURED when secrets absent and no connection", () => {
    const s = githubConnectorStatus({
      github_connected: false,
      operator: { github_oauth: false },
    });
    assert.equal(s.key, "not_configured");
    assert.equal(s.label, "NOT CONFIGURED");
    assert.equal(s.connected, false);
  });

  it("BROKEN when secrets absent but a token is on file", () => {
    const s = githubConnectorStatus({
      github_connected: true,
      github_login: "acme",
      operator: { github_oauth: false },
    });
    assert.equal(s.key, "broken");
    assert.equal(s.label, "BROKEN");
    assert.equal(s.connected, false);
  });

  it("Connected only when oauth configured and linked", () => {
    const s = githubConnectorStatus({
      github_connected: true,
      github_login: "acme",
      repos_registered: 2,
      operator: { github_oauth: true },
    });
    assert.equal(s.key, "connected");
    assert.equal(s.label, "Connected");
    assert.equal(s.connected, true);
  });
});

describe("H3 — Cursor blocked when unproven", () => {
  it("machineToolStatusPill labels Cursor Blocked even when a worker advertises it", () => {
    const offline = machineToolStatusPill({ id: "cursor", connected: false });
    assert.equal(offline.label, "Blocked");
    assert.equal(offline.blocked, true);
    const advertised = machineToolStatusPill({ id: "cursor", connected: true, online: true });
    assert.equal(advertised.label, "Blocked");
    assert.equal(advertised.blocked, true);
  });

  it("assertExecutorHireable refuses Cursor without LIVE-PROVEN even when advertised", () => {
    const gate = assertExecutorHireable("cli://cursor", {
      machine_tools: [{ id: "cursor", uri: "cli://cursor", connected: true, online: true }],
    });
    assert.equal(gate.ok, false);
    assert.match(gate.error, /Blocked until LIVE-PROVEN/i);
  });

  it("product UI never contains the slogan Runs on Cursor", () => {
    const files = [
      "src/components/os/views/ConnectionsView.jsx",
      "src/components/os/views/EmployeesView.jsx",
      "src/components/os/views/EmployeeDetailView.jsx",
      "src/components/os/HirePanel.jsx",
      "src/components/os/EmployeeOffice.jsx",
      "base44/shared/machine-tools.js",
    ];
    for (const rel of files) {
      const src = readFileSync(join(root, rel), "utf8");
      assert.doesNotMatch(src, /["'`]Runs on Cursor["'`]/, rel);
      assert.doesNotMatch(src, />Runs on Cursor</, rel);
    }
    const conn = readFileSync(join(root, "src/components/os/views/ConnectionsView.jsx"), "utf8");
    // The Setup door says it in founder words; the lib still says LIVE-PROVEN.
    assert.match(conn, /Cursor Blocked until proven live/);
    const tools = readFileSync(join(root, "base44/shared/machine-tools.js"), "utf8");
    assert.match(tools, /BLOCKED in product until Cursor is LIVE-PROVEN/);
    assert.match(tools, /CURSOR_LIVE_PROVEN = false/);
  });
});

describe("R5 — Codex/Gemini are not founder-available", () => {
  it("assertExecutorHireable refuses Codex even when advertised online", () => {
    const gate = assertExecutorHireable("cli://codex", {
      machine_tools: [{ id: "codex", uri: "cli://codex", connected: true, online: true }],
    });
    assert.equal(gate.ok, false);
    assert.match(gate.error, /ungoverned/i);
  });

  it("product UI never contains Runs on Codex or Connect with Gemini", () => {
    const files = [
      "src/components/os/HirePanel.jsx",
      "src/components/MachineToolConnectors.jsx",
      "src/components/ConnectionChecklist.jsx",
      "base44/shared/machine-tools.js",
    ];
    for (const rel of files) {
      const src = readFileSync(join(root, rel), "utf8");
      assert.doesNotMatch(src, /Runs on Codex/, rel);
      assert.doesNotMatch(src, /Connect with Gemini/, rel);
    }
  });
});

describe("H4 — tool_unavailable lands in Needs You", () => {
  it("Cursor-pinned mission with only Claude online escalates", () => {
    const queue = buildJudgmentQueue({
      missions: [{
        id: "mq-cursor",
        goal: "UI polish",
        status: "running",
        source: "cli",
        kind: "machine_queue",
        executor: "cli://cursor",
        repo: "acme/app",
        lease_holder: null,
        created_date: new Date().toISOString(),
      }],
      approvals: [],
      stepsByMission: {},
      environments: [{
        id: "env-a",
        tools: ["cli://claude-code"],
        last_seen_at: new Date().toISOString(),
      }],
    });
    const item = queue.items.find((i) => i.mission_id === "mq-cursor");
    assert.ok(item);
    assert.equal(item.kind, "stuck_worker");
    assert.equal(item.evidence.stuck_reason, "tool_unavailable");
  });
});

describe("H5 — HirePanel does not claim Queued before enqueue", () => {
  it("HirePanel copy avoids Queued for Claude fiction", () => {
    const src = readFileSync(join(root, "src/components/os/HirePanel.jsx"), "utf8");
    assert.doesNotMatch(src, /Queued for your linked worker \(Claude Code\)/);
    assert.match(src, /Nothing is queued yet/);
  });
});

describe("H6 — /os is the hub", () => {
  it("post-auth remaps /dashboard and /app to /os", async () => {
    const { safeNextPath } = await import("../base44/shared/safe-next.js");
    assert.equal(FOUNDER_HOME, "/os");
    assert.equal(founderAuthNext("/dashboard", safeNextPath), "/os");
    assert.equal(founderAuthNext("/app", safeNextPath), "/os");
  });

  it("BillingSuccess and GmailCallback brand to /os", () => {
    const billing = readFileSync(join(root, "src/pages/BillingSuccess.jsx"), "utf8");
    const gmail = readFileSync(join(root, "src/pages/GmailCallback.jsx"), "utf8");
    assert.match(billing, /to="\/os"/);
    assert.doesNotMatch(billing, /to="\/dashboard"/);
    assert.match(gmail, /to="\/os"/);
    assert.doesNotMatch(gmail, /to="\/dashboard"/);
  });
});

describe("H7 — fixture disclosure surfaces exist", () => {
  it("formation / dashboard / runtime import FixtureDisclosureBanner", () => {
    for (const rel of [
      "src/pages/Formation.jsx",
      "src/pages/Dashboard.jsx",
      "src/pages/Runtime.jsx",
    ]) {
      const src = readFileSync(join(root, rel), "utf8");
      assert.match(src, /FixtureDisclosureBanner/, rel);
    }
  });
});

describe("Wave 4 C5 / D5.5 — Company tab theater is not product", () => {
  it("Dashboard has no Company / vision HQ tab", () => {
    const src = readFileSync(join(root, "src/pages/Dashboard.jsx"), "utf8");
    assert.doesNotMatch(src, /Company \(SIMULATED\)/);
    assert.doesNotMatch(src, /CompanyVisionOverlay/);
    assert.doesNotMatch(src, /tabParam === "company"/);
    assert.match(src, /FICTION/);
  });
});
