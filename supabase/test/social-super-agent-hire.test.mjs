/**
 * S0 — the Social Super Agent is a real person on the plane the founder hires
 * from. docs/SOCIAL-SUPER-AGENT.md §2 · §11.
 *
 * Before this file, HirePanel had been sending `outcome_owner` to an edge that
 * dropped it and a table without the column: the founder ticked "Lead" and
 * nothing was written. These tests fail against that code.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const social = await import(
  pathToFileURL(join(ROOT, "functions/_shared/social-lead-edge.ts")).href
);
const ws = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
const migration = readFileSync(
  join(ROOT, "migrations/20260822093000_social_lead_ownership.sql"),
  "utf8",
);

describe("hiring Social hires the lead", () => {
  it("stamps ownership without being asked", () => {
    const fields = social.normalizeLeadFields({ department_id: "social" });
    assert.deepEqual(fields, { outcome_owner: true, leads_department_id: "social" });
  });

  it("ignores a client that still sends outcome_owner:false for Social", () => {
    // §2: no "as lead?" checkbox for this role. A stale client must not be
    // able to produce a Social department with no outcome owner.
    const fields = social.normalizeLeadFields({
      department_id: "social",
      outcome_owner: false,
    });
    assert.equal(fields.outcome_owner, true);
    assert.equal(fields.leads_department_id, "social");
  });

  it("does not promote every hire — engineering still needs the founder to say so", () => {
    assert.deepEqual(
      social.normalizeLeadFields({ department_id: "engineering" }),
      { outcome_owner: false, leads_department_id: null },
    );
    assert.deepEqual(
      social.normalizeLeadFields({ department_id: "engineering", outcome_owner: true }),
      { outcome_owner: true, leads_department_id: "engineering" },
    );
  });

  it("keeps the Model C invariant: a specialist leads nothing", () => {
    const fields = social.normalizeLeadFields({ department_id: "growth", outcome_owner: "no" });
    assert.equal(fields.outcome_owner, false);
    assert.equal(fields.leads_department_id, null);
  });

  it("runs Social in the cloud, not on the founder's Mac", () => {
    assert.equal(social.defaultExecutorForDepartment("social"), "social://publisher");
    assert.equal(social.defaultExecutorForDepartment("engineering"), "cli://claude-code");
  });
});

describe("a second Social lead is refused", () => {
  const held = {
    id: "agent-1",
    display_name: "Noa",
    status: "active",
    hire_phase: "ready",
    outcome_owner: true,
    leads_department_id: "social",
  };

  it("finds the sitting lead", () => {
    assert.equal(social.existingDepartmentLead([held], "social")?.id, "agent-1");
  });

  it("names who holds the seat and how to free it", () => {
    const refusal = social.refuseSecondLead(
      social.existingDepartmentLead([held], "social"),
      "social",
    );
    assert.ok(refusal, "a second Social lead must be refused");
    assert.match(refusal.error, /Noa/);
    assert.equal(refusal.reason, "department_lead_taken");
    assert.equal(refusal.blocked.held_by_agent_id, "agent-1");
    assert.match(refusal.blocked.do, /Archive/);
  });

  it("frees the seat when the lead is archived or the hire failed", () => {
    assert.equal(social.existingDepartmentLead([{ ...held, status: "archived" }], "social"), null);
    assert.equal(social.existingDepartmentLead([{ ...held, hire_phase: "failed" }], "social"), null);
  });

  it("does not block a different department, or the same person re-saved", () => {
    assert.equal(social.existingDepartmentLead([held], "growth"), null);
    assert.equal(social.existingDepartmentLead([held], "social", "agent-1"), null);
  });

  it("never invents a lead out of an empty roster", () => {
    assert.equal(social.existingDepartmentLead([], "social"), null);
    assert.equal(social.existingDepartmentLead(null, "social"), null);
    assert.equal(social.refuseSecondLead(null, "social"), null);
  });
});

describe("hire_agent writes what the founder pressed", () => {
  it("stamps both ownership columns on insert", () => {
    assert.match(ws, /outcome_owner: leadFields\.outcome_owner/);
    assert.match(ws, /leads_department_id: leadFields\.leads_department_id/);
  });

  it("checks the seat before inserting, and refuses with 409", () => {
    assert.match(ws, /refuseSecondLead\(/);
    assert.match(ws, /if \(taken\) return json\(taken, 409\);/);
  });

  it("accepts the cloud publisher executor instead of 400-ing it", () => {
    assert.match(ws, /SOCIAL_PUBLISHER_EXECUTOR,\n\s*\]\);/);
  });

  it("does not gate a Social hire on a registered repository", () => {
    // The repo gate is reached only when the founder typed one.
    assert.match(ws, /if \(repo\) \{/);
    assert.doesNotMatch(ws, /department_id === "social"[\s\S]{0,200}register_repo/);
  });
});

describe("the table enforces it, not only the handler", () => {
  it("adds both columns", () => {
    assert.match(migration, /add column if not exists outcome_owner boolean/);
    assert.match(migration, /add column if not exists leads_department_id text/);
  });

  it("refuses a specialist that leads a department", () => {
    assert.match(migration, /check \(outcome_owner or leads_department_id is null\)/);
  });

  it("allows exactly one ready lead per department per workspace", () => {
    assert.match(migration, /create unique index[\s\S]*on public\.agents \(workspace_id, leads_department_id\)/);
    assert.match(migration, /where outcome_owner/);
    assert.match(migration, /status <> 'archived'/);
    assert.match(migration, /coalesce\(hire_phase, 'ready'\) = 'ready'/);
  });
});
