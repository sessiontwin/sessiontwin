/**
 * THE BASE44 PLANE CANNOT TELL WHO WROTE A VERDICT, SO IT MAY NOT CALL ONE
 * INDEPENDENT (audit v2 2026-10-20, F4 — the verifier's points on 2495f05).
 *
 * The supabase plane now stores who vouched for each PASS
 * (`verdicts.attestation`) and says "independently verified" only for a
 * distinct credential. The base44 plane has no such column. Its Verdicts come
 * from two writers: the cloud `verify` function, which runs the contract
 * itself, and the CLI close (`report/entry.js`), which records
 * `verifier: "cli://local"` — a verdict the worker's own machine reported. An
 * Objective's evidence cites a Verdict by id and nothing more, so nothing that
 * folds it can tell the two apart.
 *
 * Yet three sentences built from that evidence said the strongest thing:
 *   · os-brief.js memory: `"…" was achieved and independently verified`, and,
 *     with no outcome summary, `N independent verdicts confirmed the work, not
 *     the worker's own report.`
 *   · company-brain.js belief: `"…" was achieved and independently verified.`
 *   · company-brain.js founderAttentionMetric: `… across N independently
 *     verified objective(s)` — over a count of status=achieved rows that never
 *     looked at a Verdict at all.
 *
 * THE OBSERVABLE: the generated text. Before: each matches FORBIDDEN. After:
 * none does, the memory says who wrote the Verdicts is "not recorded", and
 * every row still forms (the harness checks below), so a silence cannot pass.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { buildOrganizationMemory } from "../base44/shared/os-brief.js";
import { deliberate, founderAttentionMetric, learningsFrom, readCompanyModel } from "../base44/shared/company-brain.js";
import { decideNext, missionOutcome } from "../base44/shared/super-agent.js";
import { objectiveWaitingOn } from "../src/lib/objective-presentation.js";
import { separateCheckerClaim } from "./claims-a-separate-checker.js";

/* The memory row with no summary, exactly. M29 on 2c4e7ac reworded the title
 * past FORBIDDEN ("…was achieved and checked by a separate verifier"). */
const MEMORY_TITLE = "\"Ship the rounding fix\" was achieved, citing 1 Verdict";
const MEMORY_DESCRIPTION = "1 Verdict cited. Whether it was written by the worker's own machine or by the cloud verifier "
  + "is not recorded on this plane.";

/* The claim, in any of the forms it has been written in on this plane. */
const FORBIDDEN = /independen|confirmed\s+the\s+work|not\s+the\s+worker'?s\s+own/i;

const objective = (over = {}) => ({
  id: "obj-1",
  workspace_id: "ws-1",
  statement: "Ship the rounding fix",
  target: "npm test passes",
  status: "achieved",
  plan: [],
  evidence: [{ type: "verdict", id: "verdict-1", mission_id: "mission-1" }],
  ...over,
});

describe("RULE 13: the guard refuses the sentences it exists to refuse", () => {
  it("each old sentence, and a re-spaced, re-cased restatement, is caught", () => {
    for (const s of [
      "\"Ship the rounding fix\" was achieved and independently verified",
      "1 independent verdict confirmed the work, not the worker's own report.",
      "1 founder decision(s) across 1 independently verified objective(s)",
      "was achieved and\nINDEPENDENTLY   verified",
      "two verdicts confirmed\n the work",
      "not the workers own report",
    ]) assert.match(s, FORBIDDEN, s);
    assert.doesNotMatch("\"Ship the rounding fix\" was achieved", FORBIDDEN, "control");
  });
});

describe("the base44 organization memory does not call a cited Verdict independent", () => {
  it("an achieved objective with a Verdict and no summary: the row forms, and says who wrote it is not recorded", () => {
    const outcomes = buildOrganizationMemory([], [objective()]).filter((m) => m.source_type !== "approval"
      && Array.isArray(m.citations) && m.citations.some((c) => c.type === "verdict"));
    assert.equal(outcomes.length, 1, "HARNESS: the achieved objective formed no memory row");
    const [m] = outcomes;
    assert.match(m.title, /Ship the rounding fix/);
    assert.doesNotMatch(m.title, FORBIDDEN, m.title);
    assert.doesNotMatch(m.description, FORBIDDEN, m.description);
    assert.match(m.description, /not recorded/, m.description);
    assert.doesNotMatch(String(m.stat), FORBIDDEN, m.stat);
    for (const t of [m.title, m.description, m.stat]) assert.equal(separateCheckerClaim(t), null, t);
    assert.equal(m.title, MEMORY_TITLE);
    assert.equal(m.description, MEMORY_DESCRIPTION);
  });

  it("with a summary the row carries the summary, and its title still claims nothing", () => {
    const [m] = buildOrganizationMemory([], [objective({ outcome_summary: "one mission passed" })])
      .filter((r) => Array.isArray(r.citations) && r.citations.some((c) => c.type === "verdict"));
    assert.ok(m, "HARNESS: no memory row");
    assert.equal(m.description, "one mission passed");
    assert.doesNotMatch(m.title, FORBIDDEN, m.title);
  });
});

describe("the base44 Company Brain does not call an achieved objective independently verified", () => {
  it("the result belief for an achieved objective with a Verdict", () => {
    const model = readCompanyModel({
      snapshot: { agents: [], environments: [], missions: [], memory: [], judgment: { items: [] }, objectives: [objective()] },
      workspace: { id: "ws-1", owner_email: "founder@example.com" },
    });
    const results = (model.beliefs || []).filter((b) => b.kind === "result");
    assert.equal(results.length, 1, `HARNESS: no result belief: ${JSON.stringify((model.beliefs || []).map((b) => b.kind))}`);
    assert.match(results[0].statement, /Ship the rounding fix/);
    assert.doesNotMatch(results[0].statement, FORBIDDEN, results[0].statement);
    assert.equal(separateCheckerClaim(results[0].statement), null, results[0].statement);
  });

  it("founder attention per achieved objective, known and unknown", () => {
    const approvals = [{ id: "a1", answered: true, answered_by: "human" }];
    const known = founderAttentionMetric({ approvals, objectives: [objective()] });
    const unknown = founderAttentionMetric({ approvals, objectives: [objective({ status: "executing" })] });
    assert.equal(known.known, true, "HARNESS: the known branch was not reached");
    assert.equal(unknown.known, false, "HARNESS: the unknown branch was not reached");
    assert.doesNotMatch(known.why, FORBIDDEN, known.why);
    assert.doesNotMatch(unknown.why, FORBIDDEN, unknown.why);
    assert.equal(separateCheckerClaim(known.why), null, known.why);
    assert.equal(separateCheckerClaim(unknown.why), null, unknown.why);
  });
});

/* ── the close path the memory row is actually built from ───────────────────
 *
 * The verifier on 2c4e7ac: the row above was guarded only with a toy summary.
 * On the real close `decideNext` writes the summary, `super-agent-tick.js`
 * stores it as `outcome_summary`, and `buildOrganizationMemory` uses it as the
 * row's description — measured: "Objective achieved: 1 step(s), each closed
 * on an independent verdict." over a Verdict whose verifier is `cli://local`,
 * the worker's own machine. The sentences that fed it, and their siblings on
 * this plane, are asked here, each through the function that writes it. */
const ENGINEER = {
  id: "agent-1", display_name: "Claude", department_id: "engineering", executor_uri: "cli://claude-code",
  environment_id: "env-1", status: "active", hire_phase: "ready",
};
const WORKER_VERDICT = Object.freeze({ id: "v1", passed: true, verifier: "cli://local", executor: "cli://claude-code" });
const delegated = () => objective({
  status: "executing",
  department_id: "engineering",
  evidence: [],
  plan: [{
    order: 1, goal: "Ship the rounding fix", status: "delegated", mission_id: "m1", agent_id: "agent-1",
    attempts: 1, reassignments: 0,
  }],
});
const close = (verdict = WORKER_VERDICT) => decideNext({
  objective: delegated(),
  snapshot: { agents: [ENGINEER], environments: [{ id: "env-1", label: "mac", status: "online" }], missions: [], judgment: { count: 0, items: [] } },
  missionViews: { m1: { mission: { id: "m1", status: "completed" }, verdict, steps: [] } },
});

describe("the base44 close does not call a Verdict the worker's machine wrote independent", () => {
  it("the achieved summary, and the memory row built from it, on a cli://local Verdict", () => {
    const d = close();
    assert.equal(d.status, "achieved", "HARNESS: the Verdict did not close the objective");
    const outcome = d.decisions.find((x) => x.type === "report_outcome");
    assert.ok(outcome, "HARNESS: the close reported no outcome");
    assert.equal(separateCheckerClaim(outcome.summary), null, outcome.summary);
    assert.equal(outcome.summary,
      "Objective achieved: 1 step(s), each closed on a passing Verdict or a verified runtime snapshot. Missions: m1.");
    const achieved = d.observations.find((o) => o.kind === "achieved");
    assert.ok(achieved, "HARNESS: no achieved observation");
    assert.equal(separateCheckerClaim(achieved.detail), null, achieved.detail);

    /* As `super-agent-tick.js` stores it, and as `os` folds it. */
    const [m] = buildOrganizationMemory([], [objective({ outcome_summary: outcome.summary, evidence: d.evidence })])
      .filter((r) => Array.isArray(r.citations) && r.citations.some((c) => c.type === "verdict"));
    assert.ok(m, "HARNESS: the close formed no memory row");
    for (const t of [m.title, m.description, m.stat]) assert.equal(separateCheckerClaim(t), null, t);
    assert.equal(m.description, outcome.summary);
  });

  it("a mission's outcome names the Verdict and its verifier, and calls neither independent", () => {
    const pass = missionOutcome({ mission: { id: "m1", status: "completed" }, verdict: WORKER_VERDICT });
    const fail = missionOutcome({ mission: { id: "m1", status: "completed" }, verdict: { ...WORKER_VERDICT, passed: false } });
    assert.equal(pass.state, "VERIFIED", "HARNESS");
    assert.equal(fail.state, "FAILED", "HARNESS");
    assert.equal(pass.why, "Verdict v1 passed (verifier cli://local, executor cli://claude-code).");
    assert.equal(fail.why, "Verdict v1 failed (verifier cli://local, executor cli://claude-code).");
    for (const t of [pass.why, fail.why]) assert.equal(separateCheckerClaim(t), null, t);
  });

  it("the Company Brain's plan evidence and its learning, from verified steps", () => {
    const o = objective({ status: "executing", evidence: [] });
    const model = readCompanyModel({
      snapshot: { agents: [], environments: [], missions: [], memory: [], judgment: { items: [] }, objectives: [o] },
      workspace: { id: "ws-1", owner_email: "founder@example.com" },
    });
    const d = deliberate({ objective: o, model, planRow: { id: "plan-1", steps: [{ order: 1, status: "verified" }] } });
    const line = (d.evidence || []).find((e) => /^Plan plan-1:/.test(String(e)));
    assert.ok(line, `HARNESS: no plan evidence line: ${JSON.stringify(d.evidence)}`);
    assert.equal(separateCheckerClaim(line), null, line);
    assert.equal(line, "Plan plan-1: 1 of 1 step(s) closed on a passing Verdict or a verified runtime snapshot.");

    const learning = learningsFrom({
      objective: objective(),
      planRow: { steps: [{ order: 1, status: "verified", done_when: "npm-test", mission_id: "mission-1" }] },
    }).find((b) => b.kind === "learning");
    assert.ok(learning, "HARNESS: an achieved objective with a Verdict taught nothing");
    assert.equal(separateCheckerClaim(learning.statement), null, learning.statement);
    assert.equal(learning.statement,
      "This company can deliver \"Ship the rounding fix\" — 1 step(s), closed on 1 cited Verdict measured by npm-test.");
  });

  it("an achieved objective with no summary claims nothing on the objective page", () => {
    const said = objectiveWaitingOn({ ...objective(), outcome_summary: null }, {});
    assert.equal(separateCheckerClaim(said), null, said);
    assert.equal(said, "Achieved — no outcome summary was recorded.");
    assert.equal(objectiveWaitingOn(objective({ outcome_summary: "one mission passed" }), {}), "one mission passed", "CONTROL");
  });
});
