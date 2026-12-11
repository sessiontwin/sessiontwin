/**
 * Wave 1 spine — advance cold-start, judgmentFromApprovals, answer CAS.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/**
 * Comments are not code.
 *
 * A negative source assertion ("this shape must not appear") is tripped by a
 * comment that QUOTES the shape in order to say it was the defect. That
 * happened here on 2026-09-17: the advance tick's error handling grew a
 * comment reading "the clock answered `{ok:true, advanced:[], blocked:[]}` —
 * a clean tick over a table it could not read", and `doesNotMatch(/advanced:
 * \s*\[\]/)` went red over a sentence explaining why that answer was wrong.
 * Deleting the sentence would have been the wrong repair: the record of a
 * defect is worth more than the convenience of a regex.
 *
 * Used for the NEGATIVE assertions only. Positive ones keep reading the raw
 * file, so a token that exists solely inside a comment can never satisfy them.
 * (Same lesson as bin/judge-check.js's `yamlCode()`: strip the commentary,
 * then look for the thing.)
 */
const codeOnly = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^[ \t]*\/\/.*$/gm, "");

const judgment = await import(pathToFileURL(join(ROOT, "functions/_shared/judgment.ts")).href);
const snap = await import(pathToFileURL(join(ROOT, "functions/_shared/os-snapshot.ts")).href);

describe("judgmentFromApprovals (unit)", () => {
  it("maps unanswered approvals and ignores answered", () => {
    const out = judgment.judgmentFromApprovals(
      [
        {
          id: "a-open",
          answered: false,
          question: "Ship it?",
          options: ["approve", "deny"],
          risk: "high",
          mission_id: "m-1",
          objective_id: "o-1",
        },
        {
          id: "a-done",
          answered: true,
          answer: "deny",
          question: "Already decided",
          risk: "low",
        },
      ],
      [{ id: "m-1", goal: "Advance objective: ship" }],
    );
    assert.equal(out.count, 1);
    assert.equal(out.primary.id, "approval:a-open");
    assert.equal(out.items[0].approval_id, "a-open");
    assert.equal(out.items[0].summary, "Advance objective: ship");
    assert.equal(out.items[0].objective_id, "o-1");
    assert.deepEqual(out.items[0].options, ["approve", "deny"]);
  });

  it("sorts high risk before medium/low", () => {
    const out = judgment.judgmentFromApprovals([
      { id: "low", answered: false, question: "low", risk: "low" },
      { id: "high", answered: false, question: "high", risk: "high" },
      { id: "med", answered: false, question: "med", risk: "medium" },
    ]);
    assert.deepEqual(out.items.map((i) => i.approval_id), ["high", "med", "low"]);
  });

  it("empty input is empty judgment, not fiction", () => {
    const out = judgment.judgmentFromApprovals([]);
    assert.equal(out.count, 0);
    assert.equal(out.primary, null);
    assert.deepEqual(out.items, []);
  });
});

describe("validateApprovalAnswer (unit)", () => {
  it("404 when missing, 409 when answered, 400 when option mismatch", () => {
    assert.equal(judgment.validateApprovalAnswer(null, "approve").status, 404);
    const answered = judgment.validateApprovalAnswer(
      { answered: true, answer: "approve", options: ["approve", "deny"] },
      "deny",
    );
    assert.equal(answered.ok, false);
    assert.equal(answered.status, 409);
    assert.equal(answered.answer, "approve");
    const bad = judgment.validateApprovalAnswer(
      { answered: false, options: ["approve", "deny"] },
      "maybe",
    );
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.options, ["approve", "deny"]);
  });

  it("allows a listed option on an unanswered row", () => {
    assert.equal(
      judgment.validateApprovalAnswer(
        { answered: false, options: ["approve", "deny"] },
        "deny",
      ).ok,
      true,
    );
  });
});

describe("isMissingApprovalsRelation (unit)", () => {
  it("detects PostgREST missing-table errors", () => {
    assert.equal(judgment.isMissingApprovalsRelation(null), false);
    assert.equal(judgment.isMissingApprovalsRelation({ code: "PGRST205" }), true);
    assert.equal(judgment.isMissingApprovalsRelation({ code: "42P01" }), true);
    assert.equal(
      judgment.isMissingApprovalsRelation({
        message: "Could not find the table 'public.approvals' in the schema cache",
      }),
      true,
    );
    assert.equal(judgment.isMissingApprovalsRelation({ message: "permission denied" }), false);
  });
});

describe("advance cold-start decision (unit)", () => {
  it("enqueues when no linked mission exists", () => {
    assert.deepEqual(snap.decideObjectiveAdvance([]), { action: "enqueue" });
    assert.deepEqual(snap.decideObjectiveAdvance(null), { action: "enqueue" });
  });

  it("skips active or historical machine_queue honestly", () => {
    const active = snap.decideObjectiveAdvance([{ status: "running" }]);
    assert.equal(active.action, "skip");
    assert.match(active.why, /active machine_queue/);
    const done = snap.decideObjectiveAdvance([{ status: "completed" }]);
    assert.equal(done.action, "skip");
    assert.match(done.why, /already exists/);
    assert.match(done.why, /completed/);
  });
});

describe("pickAgentForObjective (unit)", () => {
  it("prefers owner_agent_id then department / hire path", () => {
    const agents = [
      { id: "a1", display_name: "Eng", department_id: "engineering", status: "active", role_title: "Backend" },
      { id: "a2", display_name: "Ops", department_id: "ops", status: "active", primary_mission_goal: "ship billing" },
    ];
    const owned = snap.pickAgentForObjective(
      { owner_agent_id: "a2", department_id: "engineering", statement: "Ship engineering work" },
      agents,
    );
    assert.equal(owned.agent.id, "a2");
    assert.equal(owned.match, "owner_agent_id");

    const byDept = snap.pickAgentForObjective(
      { department_id: "engineering", statement: "Ship engineering work" },
      agents,
    );
    assert.equal(byDept.agent.id, "a1");
    assert.ok(["department_id", "department_hire_path", "hire_path"].includes(byDept.match));

    const byPath = snap.pickAgentForObjective(
      { statement: "Ship billing checkout" },
      agents,
    );
    assert.equal(byPath.agent.id, "a2");
    assert.equal(byPath.match, "hire_path");
  });

  it("returns unmatched rather than inventing staff", () => {
    const out = snap.pickAgentForObjective(
      { statement: "Unrelated goal xyz" },
      [
        { id: "a1", display_name: "A", department_id: "engineering", status: "active" },
        { id: "a2", display_name: "B", department_id: "ops", status: "active" },
      ],
    );
    assert.equal(out.agent, null);
    assert.equal(out.match, "unmatched");
  });
});

describe("normalizeRepoFullName (unit)", () => {
  it("accepts owner/name and strips github URLs", () => {
    assert.equal(snap.normalizeRepoFullName("acme/demo"), "acme/demo");
    assert.equal(snap.normalizeRepoFullName("https://github.com/acme/demo.git"), "acme/demo");
    assert.equal(snap.normalizeRepoFullName("not a repo"), null);
  });
});

describe("brief stats (unit)", () => {
  it("counts completed from missions and withholds unverified hours", () => {
    const stats = snap.briefStatsFromMissions([
      { status: "completed" },
      { status: "completed" },
      { status: "running" },
      { status: "failed" },
    ]);
    assert.equal(stats.completed, 2);
    assert.equal(stats.running, 1);
    assert.equal(stats.verified_hours, null);
    assert.equal(stats.verified_hours_source, null);
  });
});

describe("Wave 1 source wiring", () => {
  it("approvals migration creates table, objective_id, and fail-closed RLS", () => {
    const sql = read("migrations/20260813020000_approvals.sql");
    assert.match(sql, /create table if not exists public\.approvals/);
    assert.match(sql, /answered boolean not null default false/);
    assert.match(sql, /add column if not exists objective_id/);
    assert.match(sql, /approvals_anon_deny/);
    assert.match(sql, /approvals_authenticated_deny/);
  });

  it("workspace advance enqueues via objective_id or returns blocked/skipped", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /action === "advance"/);
    assert.match(src, /decideObjectiveAdvance/);
    assert.match(src, /observeObjectiveAdvance/);
    assert.match(src, /pickAgentForObjective/);
    assert.match(src, /ADVANCE_ENQUEUE_CAP/);
    assert.match(src, /objective_id: objectiveId/);
    assert.match(src, /Queued by advance cold-start/);
    assert.match(src, /blocked/);
    assert.match(src, /skipped/);
    // Negative: a hardcoded empty result would mean advance never enqueues.
    // Read past the comments — see `codeOnly` above.
    assert.doesNotMatch(codeOnly(src), /advanced:\s*\[\]/);
    assert.match(src, /requireOwnerMutation\(auth, action, workspace\)/);
    assert.match(src, /doneWhenGate/);
    assert.doesNotMatch(src, /requireOwnerMutation\(auth, "advance"/);
  });

  it("workspace register_repo + list_connections are wired without OAuth tokens", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /action === "list_repositories" \|\| action === "list_repos"/);
    assert.match(src, /action === "register_repo"/);
    assert.match(src, /action === "list_connections"/);
    assert.match(src, /normalizeRepoFullName/);
    assert.match(src, /CONNECTION_PROVIDERS/);
    assert.match(src, /not_configured/);
    assert.doesNotMatch(src, /ghp_/);
    assert.doesNotMatch(src, /githubPat/);
    const sql = read("migrations/20260813040000_connections_stub.sql");
    assert.match(sql, /create table if not exists public\.connections/);
    assert.match(sql, /provider in \('github', 'gmail', 'stripe'\)/);
    assert.match(sql, /not_configured/);
  });

  it("os/brief uses judgmentFromApprovals and does not hardcode empty forever", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /judgmentFromApprovals/);
    assert.match(src, /isMissingApprovalsRelation/);
    assert.match(src, /briefStatsFromMissions/);
    assert.doesNotMatch(src, /judgment:\s*\{\s*items:\s*\[\]\s*\}/);
    assert.doesNotMatch(src, /completed:\s*0/);
  });

  it("answer Edge CAS-updates answered=false and requires mission:answer", () => {
    const src = read("functions/answer/index.ts");
    assert.match(src, /requireScope\(auth, "mission:answer"\)/);
    assert.match(src, /validateApprovalAnswer/);
    assert.match(src, /\.eq\("answered", false\)/);
    assert.match(src, /already answered/);
    assert.match(src, /approveDecision/);
  });

  it("Wave 0 owner mutations remain gated in workspace", () => {
    const src = read("functions/workspace/index.ts");
    for (const action of [
      "hire_agent",
      "create_objective",
      "founder_instruct",
      "employee_chat_append",
      "start_machine_mission",
      "register_repo",
    ]) {
      assert.match(src, new RegExp(`action === "${action}"`));
    }
    assert.match(src, /const iam = requireOwnerMutation\(auth, action, workspace\)/);
    assert.match(src, /const doneWhen = doneWhenGate\(body\.done_when\)/);
  });
});
