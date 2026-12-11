/**
 * TEXT THE PRODUCT WRITES INTO THE COMPOSER IS NOT A WORK ORDER.
 *
 * Audit F15 (2026-09-29). The employee chat queues anything that reads like
 * an instruction as a machine mission: `shouldQueueClaudeWork` returns ok and
 * `send()` calls `start_machine_mission` with `goal` = the literal sentence,
 * which reserves a run and asks Claude Code on their Mac to do it. Five
 * sentences the founder never wrote passed that gate:
 *
 *   · the suggestion chips under every thread — "Show me blockers",
 *     "Explain what you need from me", and "Queue only — don't send", whose
 *     label promised the opposite of what Send then did;
 *   · `draftHireHello`, the composer pre-fill after a hire;
 *   · `draftFromMission`, the mission page's "Chat with owner" pre-fill;
 *   · `draftFromDecision` with a summary — "About “Pay vendor”: Approve $40",
 *     the Needs You / Daily Brief "Talk to …" pre-fill — the same class, found
 *     while fixing the other four.
 *
 * A chip or a draft is the product asking on their behalf, so each one is now a
 * question — the gate's own "question" rung, answered from the ledger — and a
 * work order stays something only the user types.
 *
 * HOW THIS FILE MEASURES. The chips are read from the RENDERED view (compiled
 * with vite's transformWithOxc and rendered through react-dom/server, the
 * recipe `a-founder-ruling-is-a-human-act-with-a-subject.test.js` uses), so a
 * chip added to the JSX later is graded without anyone editing this file. The
 * drafts are the exported functions the SPA calls. Every one is put through
 * the same ladder `send()` walks before `startMachineMission`.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { shouldQueueClaudeWork } from "../src/lib/employee-work-order.js";
import {
  draftFromCase,
  draftFromDecision,
  draftFromMission,
  draftHireHello,
} from "../src/lib/employee-chat-context.js";
import {
  parseJudgmentFromChat,
  parseObjectiveFromChat,
  parseScheduleFromChat,
} from "../src/lib/founder-home.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = join(ROOT, "src/components/os/views/EmployeeChatView.jsx");

async function renderChat(props) {
  const { transformWithOxc } = await import("vite");
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const out = await transformWithOxc(readFileSync(VIEW, "utf8"), "EmployeeChatView.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(VIEW);
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => {
    if (spec.startsWith(".")) return `from "${pathToFileURL(join(dir, spec)).href}"`;
    return `from "${pathToFileURL(require.resolve(spec)).href}"`;
  });
  const mod = await import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );
  return renderToStaticMarkup(createElement(mod.default, props));
}

/** The labels inside the "Suggested prompts" group, as the user reads them. */
function chipsIn(html) {
  const at = html.indexOf('aria-label="Suggested prompts"');
  assert.ok(at > -1, "HARNESS: the suggested-prompts group did not render");
  const group = html.slice(at, html.indexOf("</div>", at));
  const decode = (s) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  return [...group.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => decode(m[1]));
}

function claudeEmployee(extra = {}) {
  return {
    name: "Sarah Chen", agent_id: "ag-1", id: "ag-1", hired: true,
    executor_uri: "cli://claude-code", repo: "acme/web", ...extra,
  };
}

/** Every rung of `send()` that could turn the sentence into a write. */
function becomesWork(text, agent) {
  const out = [];
  if (shouldQueueClaudeWork(text, agent).ok) out.push("start_machine_mission");
  if (parseObjectiveFromChat(text)) out.push("objective");
  if (parseJudgmentFromChat(text)) out.push("judgment");
  if (parseScheduleFromChat(text)) out.push("schedule");
  return out;
}

describe("product-written composer text never queues a machine mission", () => {
  for (const needsFounder of [false, true]) {
    it(`every suggestion chip is a question (needs_founder: ${needsFounder})`, async () => {
      const agent = claudeEmployee({ needs_founder: needsFounder });
      const html = await renderChat({
        team: [agent], client: null, workspaceId: "ws-1", snapshot: null,
        selectedAgentId: "ag-1",
      });
      const chips = chipsIn(html);
      assert.ok(chips.length >= 2, `HARNESS: found chips ${JSON.stringify(chips)}`);
      const queued = chips.filter((c) => becomesWork(c, agent).length);
      assert.deepEqual(queued, [],
        `chips that Send would turn into work: ${JSON.stringify(queued.map((c) => [c, becomesWork(c, agent)]))}`);
    });
  }

  it("every draft the SPA pre-fills is a question", () => {
    const agent = claudeEmployee();
    const drafts = [
      draftFromDecision({ title: "Pay vendor", summary: "Approve $40 for the domain renewal." }),
      draftFromDecision({ title: "Pick a staging host", decision: { why: "Choose between Fly and Render" } }),
      draftFromDecision({ title: "Pay vendor" }),
      draftFromCase({ case_number: "C-12", subject: "Refund the March invoice", customer_name: "Acme" }),
      draftHireHello({ display_name: "Jordan Lee" }),
      draftHireHello({}),
      draftFromMission({ goal: "Add a /login page" }, agent),
      draftFromMission(null, null),
    ];
    const queued = drafts.filter((d) => becomesWork(d, agent).length);
    assert.deepEqual(queued, [],
      `drafts that Send would turn into work: ${JSON.stringify(queued.map((d) => [d, becomesWork(d, agent)]))}`);
  });

  /* The ORDER matters as much as the gate: a draft is a pre-fill, so it must be
   * what the user reads in the composer before the user edits it — these pin that the
   * subject still reaches them in the sentence. */
  it("the drafts still name what they are about", () => {
    assert.match(draftFromDecision({ title: "Pay vendor", summary: "Approve $40" }), /Pay vendor.*Approve \$40/);
    assert.match(draftFromMission({ goal: "Ship auth" }, { name: "Sarah Chen" }), /Ship auth.*Sarah\?$/);
    assert.match(draftHireHello({ display_name: "Blake" }), /^Welcome Blake\b.*\?$/);
  });

  it("no chip promises that Send does something it does not", async () => {
    const html = await renderChat({
      team: [claudeEmployee()], client: null, workspaceId: "ws-1", snapshot: null,
      selectedAgentId: "ag-1",
    });
    for (const chip of chipsIn(html)) {
      assert.doesNotMatch(chip, /don.t send|queue only/i, `chip "${chip}"`);
    }
  });
});
