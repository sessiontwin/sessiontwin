/**
 * A blank success field is not promised a question.
 *
 * The composer on Objectives told them: "Leave this blank and the company will
 * ask you before it starts." On the Supabase plane nothing does that by
 * default — `advance` (workspace/index.ts) starts a target-less objective, and
 * the only thing that holds it and raises a card is their own policy,
 * `require_target` in `supabase/functions/_shared/policy-edge.ts`. The dev
 * twin's pure manager blocks `no_target` for itself; the plane has no port of
 * that block.
 *
 * Then every surface said "Waiting on you — no definition of success yet." —
 * waiting on a question no queue held. Two false sentences in them first hour:
 * a promise that never comes, and a wait on a card that does not exist.
 *
 * What this file holds:
 *   · the hint says what the plane does, and names the policy by its exact
 *     title (read from policy-edge.ts AND base44/shared/policy.js, so a rename
 *     of either breaks this rather than the sentence);
 *   · `objectiveWaitingOn` says "Waiting on you" only when a clarify card for
 *     THAT objective is in what it is given — the plane's real card, minted by
 *     the real `applyPolicies` and shaped by the real `judgmentFromApprovals`;
 *   · otherwise it says no definition of success is recorded.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { objectiveWaitingOn } from "../src/lib/objective-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

/** THE REAL PRODUCERS — the plane's policy engine and its Needs You builder. */
const policyEdge = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/policy-edge.ts")).href);
const judgmentEdge = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/judgment.ts")).href);

/** Exactly the plane's select-* columns (see an-objective-row-from-the-plane-is-not-unmanaged). */
const PLANE_ROW = Object.freeze({
  id: "0b6f1c1e-0000-4000-8000-000000000002",
  workspace_id: "0b6f1c1e-0000-4000-8000-0000000000aa",
  statement: "Grow the newsletter",
  target: null,
  horizon: null,
  department_id: null,
  owner_agent_id: null,
  status: "open",
  created_at: "2026-10-08T09:00:00.000Z",
  updated_at: "2026-10-08T09:00:00.000Z",
  plan: null,
  outcome_summary: null,
  outcome_evidence: null,
  proposed_plan: null,
  plan_proposed_at: null,
  plan_decision: null,
  plan_decided_at: null,
});

const EVIDENCE = { missions: [], missionCards: null, truncated: false };
const FALSE_WAIT = "Waiting on you — no definition of success yet.";
const FALSE_PROMISE = /will ask you before it starts/;
const NOT_RECORDED = /No definition of success is recorded/;

/** The exact policy title, as the plane names it. */
function policyTitle(src) {
  const m = src.match(/require_target:\s*\{\s*label:\s*"([^"]+)"/);
  assert.ok(m, "require_target's label could not be found — the policy this hint names has moved");
  return m[1];
}
const EDGE_TITLE = policyTitle(readFileSync(join(ROOT, "supabase/functions/_shared/policy-edge.ts"), "utf8"));
const SHARED_TITLE = policyTitle(readFileSync(join(ROOT, "base44/shared/policy.js"), "utf8"));

/** The card the plane raises when their require_target rule holds this objective. */
function planeClarifyJudgment(objective) {
  const held = policyEdge.applyPolicies(
    [{ id: "pol-require-target", kind: "require_target", status: "active", params: {} }],
    { objective },
  );
  assert.equal(held.hold, true, "the require_target rule must hold a target-less objective");
  return judgmentEdge.judgmentFromApprovals([{
    id: "appr-1",
    workspace_id: objective.workspace_id,
    mission_id: null,
    objective_id: objective.id,
    question: held.question,
    options: ["approve", "deny"],
    kind: "judgment",
    pattern: `policy:${held.policy_id}:dedupe`,
    raised_by: "policy",
    answered: false,
  }], [], new Set());
}

/** A card for the same objective from a DIFFERENT rule — not a question about success. */
function planeOtherRuleJudgment(objective) {
  return judgmentEdge.judgmentFromApprovals([{
    id: "appr-2",
    mission_id: null,
    objective_id: objective.id,
    question: "Your policy asks before any work in Engineering. Start it?",
    options: ["approve", "deny"],
    kind: "judgment",
    pattern: "policy:pol-dept:dedupe",
    raised_by: "policy",
    answered: false,
  }], [], new Set());
}

/* ── render a real view (same technique as a-failed-read-is-not-a-measured-zero) ── */

const dataUrlCache = new Map();

async function jsxDataUrl(file) {
  if (dataUrlCache.has(file)) return dataUrlCache.get(file);
  const { transformWithOxc } = await import(pathToFileURL(require.resolve("vite")).href);
  const out = await transformWithOxc(readFileSync(file, "utf8"), "View.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  const specs = [...out.code.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  const resolved = new Map();
  for (const spec of specs) {
    if (resolved.has(spec)) continue;
    if (!spec.startsWith(".")) {
      resolved.set(spec, pathToFileURL(require.resolve(spec)).href);
      continue;
    }
    const abs = join(dir, spec);
    resolved.set(spec, abs.endsWith(".jsx") ? await jsxDataUrl(abs) : pathToFileURL(abs).href);
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => `from "${resolved.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  dataUrlCache.set(file, url);
  return url;
}

async function renderView(rel, props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = await import(await jsxDataUrl(join(ROOT, rel)));
  return renderToStaticMarkup(createElement(mod.default, props));
}

const OBJECTIVES_VIEW = "src/components/os/views/ObjectivesView.jsx";
const OBJECTIVE_DETAIL_VIEW = "src/components/os/views/ObjectiveDetailView.jsx";
const SUPER_AGENTS_VIEW = "src/components/os/views/SuperAgentsView.jsx";

/** React escapes quotes in text; compare against the text the founder reads. */
const unescape = (html) => html
  .replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">");

describe("the hint under 'What does success mean?' says what the plane does", () => {
  it("the two copies of the policy agree on its title", () => {
    assert.equal(EDGE_TITLE, SHARED_TITLE);
  });

  it("no promise of a question, and the policy named by its exact title", async () => {
    const html = unescape(await renderView(OBJECTIVES_VIEW, {
      objectives: [],
      judgment: { items: [] },
      missionEvidence: EVIDENCE,
      dataLimits: null,
    }));
    assert.doesNotMatch(html, FALSE_PROMISE);
    assert.match(html, /without a definition of success/);
    assert.ok(html.includes(EDGE_TITLE), `the hint must quote the policy title exactly: ${EDGE_TITLE}`);
  });
});

describe("'Waiting on you' needs a card that is actually waiting", () => {
  it("a plane row with no target and no card is not waiting on them", () => {
    const said = objectiveWaitingOn(PLANE_ROW, EVIDENCE);
    assert.notEqual(said, FALSE_WAIT);
    assert.doesNotMatch(said, /Waiting on you/);
    assert.match(said, NOT_RECORDED);
  });

  it("an empty queue is not a card either", () => {
    const said = objectiveWaitingOn(PLANE_ROW, EVIDENCE, { items: [] });
    assert.doesNotMatch(said, /Waiting on you/);
    assert.match(said, NOT_RECORDED);
  });

  it("CONTROL — the plane's own require_target card for THIS objective makes it waiting on them", () => {
    const judgment = planeClarifyJudgment(PLANE_ROW);
    assert.equal(objectiveWaitingOn(PLANE_ROW, EVIDENCE, judgment), FALSE_WAIT);
    // …and the same card carried inside the evidence object reads the same.
    assert.equal(objectiveWaitingOn(PLANE_ROW, { ...EVIDENCE, judgment }), FALSE_WAIT);
  });

  it("a clarify card for ANOTHER objective does not make this one wait on them", () => {
    const other = { ...PLANE_ROW, id: "someone-else" };
    const said = objectiveWaitingOn(PLANE_ROW, EVIDENCE, planeClarifyJudgment(other));
    assert.doesNotMatch(said, /Waiting on you/);
  });

  it("a card from a different rule on this objective is not a question about success", () => {
    const said = objectiveWaitingOn(PLANE_ROW, EVIDENCE, planeOtherRuleJudgment(PLANE_ROW));
    assert.doesNotMatch(said, /Waiting on you/);
    assert.match(said, NOT_RECORDED);
  });

  it("CONTROL — the dev twin's blocked no_target objective still names the block", () => {
    const said = objectiveWaitingOn({ ...PLANE_ROW, status: "blocked", blocked_reason: "no_target" }, EVIDENCE);
    assert.match(said, /no definition of success/i);
  });
});

describe("the surfaces, rendered with a plane row", () => {
  it("Objectives does not print the false wait when the queue holds no card for it", async () => {
    const html = unescape(await renderView(OBJECTIVES_VIEW, {
      objectives: [PLANE_ROW],
      judgment: { items: [] },
      missionEvidence: EVIDENCE,
      dataLimits: null,
    }));
    assert.ok(!html.includes(FALSE_WAIT));
    assert.match(html, NOT_RECORDED);
  });

  it("CONTROL — Objectives prints the wait when the plane's clarify card is in its judgment", async () => {
    const html = unescape(await renderView(OBJECTIVES_VIEW, {
      objectives: [PLANE_ROW],
      judgment: planeClarifyJudgment(PLANE_ROW),
      missionEvidence: EVIDENCE,
      dataLimits: null,
    }));
    assert.ok(html.includes(FALSE_WAIT));
  });

  it("the objective's own page does not print the false wait", async () => {
    const html = unescape(await renderView(OBJECTIVE_DETAIL_VIEW, {
      objective: PLANE_ROW,
      team: [],
      missionEvidence: EVIDENCE,
      needsYou: false,
    }));
    assert.ok(!html.includes(FALSE_WAIT));
    assert.match(html, NOT_RECORDED);
  });

  it("the Super Agents page does not print the false wait for a row it is handed", async () => {
    const html = unescape(await renderView(SUPER_AGENTS_VIEW, {
      superAgents: [],
      unmanaged: [{ ...PLANE_ROW, owner_super_agent: null }],
      missionEvidence: EVIDENCE,
      management: null,
      dataLimits: null,
    }));
    assert.ok(!html.includes(FALSE_WAIT));
  });
});
