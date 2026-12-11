/**
 * THE-COMPANY.md §38 — No Fiction.
 *
 * Unknown means UNKNOWN. Unstaffed means NOT STAFFED.
 * These tests assert the product would rather say nothing than say a number
 * nobody measured.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  NOT_MEASURED,
  NOT_STAFFED,
  UNASSIGNED,
  UNKNOWN,
  PLACEHOLDER_TEXT,
  realText,
  measuredPercent,
  measuredCount,
  hiredEmployees,
  staffing,
  caseAssignee,
  usageDisplay,
  memoryProvenanceLine,
} from "../src/lib/honest-display.js";
import { missionConfidence, missionProgress } from "../base44/shared/os-brief.js";
import { CUSTOMER_OPS_ROLES, buildCustomerOpsView } from "../base44/shared/customer-ops.js";

describe("§38 a mission with no real signal shows no percentage", () => {
  it("the producer no longer maps a status onto a confidence at all", () => {
    // The fabrication this test was written to reproduce — 98 / 72 / 45 / 94 /
    // 95 / 78 / 60 keyed off mission.status — is gone from the producer. A
    // status is not a measurement, so there is now nothing to send.
    for (const status of ["running", "failed", "refused", "completed", "verifying", "anything-else"]) {
      assert.equal(missionConfidence({ status }, null, null), null, status);
    }

    // And a card built from that answer still renders "Not measured".
    for (const status of ["running", "failed", "refused", "completed", "verifying"]) {
      const sourced = missionConfidence({ status }, null, null);
      const card = {
        confidence: sourced?.confidence ?? null,
        confidence_source: sourced?.confidence_source ?? null,
      };
      const shown = measuredPercent(card, "confidence");
      assert.equal(shown.measured, false, `${status} must not render measured`);
      assert.equal(shown.text, NOT_MEASURED);
      assert.equal(shown.value, null);
    }
  });

  it("the two things that DO measure confidence still send a number, with its source", () => {
    // An independent verifier — the only authority that decides whether a
    // mission worked (§19). It decides in booleans, so it says 100 or 0.
    assert.deepEqual(
      missionConfidence({ status: "running" }, { passed: true }, null),
      { confidence: 100, confidence_source: "verdict" },
    );
    assert.deepEqual(
      missionConfidence({ status: "completed" }, { passed: false }, null),
      { confidence: 0, confidence_source: "verdict" },
    );

    // Precedent — a real tally of the founder's own prior answers.
    assert.deepEqual(
      missionConfidence({ status: "awaiting_approval" }, null, { twin_confidence: { agreed: 3, opposed: 0 } }),
      { confidence: 100, confidence_source: "precedent:3-of-3" },
    );
    assert.deepEqual(
      missionConfidence({ status: "awaiting_approval" }, null, { twin_confidence: { agreed: 3, opposed: 1 } }),
      { confidence: 75, confidence_source: "precedent:3-of-4" },
    );
    // No sample is not a small sample.
    assert.equal(
      missionConfidence({ status: "awaiting_approval" }, null, { twin_confidence: {} }),
      null,
    );

    const measured = measuredPercent({ confidence: 100, confidence_source: "verdict" });
    assert.equal(measured.measured, true);
    assert.equal(measured.source, "verdict");
  });

  it("the producer sends progress only for a mission that actually finished", () => {
    // 72 / 48 / 58 / 38 and `cursor * 12 + steps * 3` are gone: this system has
    // no denominator for a mission in flight, so it reports no percentage.
    for (const status of ["refused", "failed", "running", "verifying", "awaiting_approval"]) {
      assert.equal(missionProgress({ status, cursor: 4 }), null, status);
    }
    assert.deepEqual(
      missionProgress({ status: "completed" }),
      { progress: 100, progress_source: "mission_status:completed" },
    );

    const card = { progress: null, progress_source: null };
    assert.equal(measuredPercent(card, "progress").measured, false);
    assert.equal(measuredPercent(card, "progress").text, NOT_MEASURED);
  });

  it("a _derived flag is not a source — only a named source renders", () => {
    assert.equal(measuredPercent({ confidence: 98, confidence_derived: true }).measured, false);
    const measured = measuredPercent({ confidence: 98, confidence_source: "verdict" });
    assert.equal(measured.measured, true);
    assert.equal(measured.text, "98%");
    assert.equal(measured.source, "verdict");
  });

  it("a named source with no number is still not a measurement", () => {
    assert.equal(measuredPercent({ confidence_source: "verdict" }).measured, false);
    assert.equal(measuredPercent({ confidence: null, confidence_source: "verdict" }).text, NOT_MEASURED);
    assert.equal(measuredPercent({ confidence: NaN, confidence_source: "verdict" }).measured, false);
    assert.equal(measuredPercent({ confidence: 90, confidence_source: "   " }).measured, false);
  });

  it("survives a missing card", () => {
    assert.equal(measuredPercent(null).text, NOT_MEASURED);
    assert.equal(measuredPercent(undefined, "progress").measured, false);
  });
});

describe("§38 no placeholder string reaches a rendered surface", () => {
  it("drops the producer's filler blurbs", () => {
    for (const filler of PLACEHOLDER_TEXT) {
      assert.equal(realText(filler), null, `"${filler}" must not render`);
    }
    assert.equal(realText("Mission"), null);
    assert.equal(realText("No action needed"), null);
    assert.equal(realText("Review summary and merge if applicable"), null);
  });

  it("falls through filler to the first real candidate", () => {
    assert.equal(realText("Mission", "Fix the tax rounding"), "Fix the tax rounding");
    assert.equal(realText("", "   ", null, undefined, 7, "real"), "real");
    assert.equal(realText("Mission", "No action needed"), null);
  });

  it("keeps a real blurb that merely contains a placeholder word", () => {
    assert.equal(realText("Mission control rewrite"), "Mission control rewrite");
  });
});

describe("§38 a workspace with zero hired employees is NOT STAFFED", () => {
  const roles = Object.values(CUSTOMER_OPS_ROLES).map((r) => ({ ...r, active_cases: 0 }));

  it("the producer hands the UI no team at all when nobody was hired", () => {
    // It used to return the seven-role constant as `team`, each role stamped
    // `status: "active"` or `"idle"` — a staffed department in a workspace
    // where nobody had ever been hired.
    const view = buildCustomerOpsView([], [], []);
    assert.deepEqual(view.team, []);
    assert.equal(view.staffed, false);
    assert.equal(view.headcount, 0);
    assert.equal(view.citations.hired_agent_count, 0);

    // The constant survives as what it is: a catalogue of routing buckets.
    assert.equal(view.role_catalogue.length, 7);
    assert.ok(view.role_catalogue.every((r) => r.staffed_by === null));
    assert.ok(view.role_catalogue.every((r) => !("status" in r)));
  });

  it("a real hired Agent row — and only that — becomes the team", () => {
    const view = buildCustomerOpsView([], [], [
      { id: "a1", department_id: "cs", status: "active", hire_phase: "ready", display_name: "Rosa", role_title: "Support Manager" },
      // An engineer is not Customer Operations staff.
      { id: "a2", department_id: "engineering", status: "active", hire_phase: "ready", display_name: "Ada", role_title: "Backend Engineer" },
      // A half-finished hire is not a person yet.
      { id: "a3", department_id: "cs", status: "active", hire_phase: "provisioning", display_name: "Ghost", role_title: "Billing Specialist" },
      // Neither is an archived one.
      { id: "a4", department_id: "cs", status: "archived", hire_phase: "ready", display_name: "Gone", role_title: "Knowledge Manager" },
    ]);
    assert.deepEqual(view.team.map((e) => e.name), ["Rosa"]);
    assert.equal(view.headcount, 1);
    assert.equal(view.staffed, true);
    assert.equal(view.team[0].agent_id, "a1");
    assert.equal(view.team[0].role_id, "support_manager");
    const manager = view.role_catalogue.find((r) => r.id === "support_manager");
    assert.deepEqual(manager.staffed_by, { agent_id: "a1", name: "Rosa" });
    assert.equal(view.role_catalogue.find((r) => r.id === "billing_specialist").staffed_by, null);
  });

  it("a case is routed to a role, and named after a person only if one holds it", () => {
    const row = {
      id: "c1", case_number: "CS-1", customer_email: "d@x.test", subject: "Invoice",
      status: "open", channel: "email", assigned_role: "billing_specialist",
      last_message_at: new Date().toISOString(),
    };
    const unstaffed = buildCustomerOpsView([row], [], []).cases[0];
    assert.equal(unstaffed.assigned_name, null, "a job title is not a person");
    assert.equal(unstaffed.assigned_agent_id, null);
    assert.equal(unstaffed.assigned_role, "billing_specialist");
    assert.equal(unstaffed.assigned_role_label, "Billing Specialist");

    const staffed = buildCustomerOpsView([row], [], [
      { id: "a9", department_id: "cs", status: "active", hire_phase: "ready", display_name: "Nadia", role_title: "Billing Specialist" },
    ]).cases[0];
    assert.equal(staffed.assigned_name, "Nadia");
    assert.equal(staffed.assigned_agent_id, "a9");
  });

  it("a case routed nowhere is not quietly given a bucket", () => {
    const orphan = buildCustomerOpsView([{
      id: "c2", case_number: "CS-2", customer_email: "d@x.test", subject: "Hello",
      status: "open", channel: "email", last_message_at: new Date().toISOString(),
    }], [], []).cases[0];
    assert.equal(orphan.assigned_role, null, "no route was recorded, so none is shown");
    assert.equal(orphan.assigned_role_label, null);
    assert.equal(orphan.assigned_title, null);
    assert.equal(orphan.assigned_name, null);
  });

  it("shows nobody as staff when nobody was hired", () => {
    const s = staffing(roles, []);
    assert.equal(s.anyStaffed, false);
    assert.equal(s.headcount, 0);
    assert.equal(s.staffed.length, 0);
    assert.equal(s.openRoles.length, 7, "every catalogue role is an open role");
  });

  it("ignores executor-derived cards — only a hired Agent row is a person", () => {
    const executorCard = { name: "Claude", role: "Support Manager", department_id: "cs" };
    assert.equal(hiredEmployees([executorCard], "cs").length, 0);
    assert.equal(staffing(roles, [executorCard]).anyStaffed, false);
  });

  it("ignores a hire in a different department", () => {
    const engineer = { hired: true, agent_id: "a1", name: "Ada", role: "Backend Engineer", department_id: "engineering" };
    assert.equal(staffing(roles, [engineer]).anyStaffed, false);
  });

  it("counts a real Customer Operations hire and marks the rest open", () => {
    const hire = {
      hired: true,
      agent_id: "a2",
      name: "Rosa",
      role: "Support Manager",
      department_id: "cs",
    };
    const s = staffing(roles, [hire]);
    assert.equal(s.anyStaffed, true);
    assert.equal(s.headcount, 1);
    assert.equal(s.staffed[0].employee.name, "Rosa");
    assert.equal(s.staffed[0].role.id, "support_manager");
    assert.equal(s.openRoles.length, 6);
    assert.ok(!s.openRoles.some((r) => r.id === "support_manager"));
  });
});

describe("§38 a case is not owned by a role title", () => {
  const caseRow = {
    assigned_role: "billing_specialist",
    assigned_name: "Billing Specialist",
    assigned_title: "Invoices & refunds",
  };

  it("says Unassigned when nobody holds the role", () => {
    const who = caseAssignee(caseRow, []);
    assert.equal(who.assigned, false);
    assert.equal(who.name, UNASSIGNED);
    assert.equal(who.routedTo, "Invoices & refunds");
  });

  it("names the real employee when one holds the role", () => {
    const hire = {
      hired: true,
      agent_id: "a3",
      name: "Nadia",
      role: "Billing Specialist",
      department_id: "cs",
    };
    const who = caseAssignee(caseRow, [hire]);
    assert.equal(who.assigned, true);
    assert.equal(who.name, "Nadia");
  });

  it("does not borrow a hire from another department", () => {
    const hire = {
      hired: true,
      agent_id: "a4",
      name: "Nadia",
      role: "Billing Specialist",
      department_id: "finance",
    };
    assert.equal(caseAssignee(caseRow, [hire]).assigned, false);
  });
});

describe("§38 billing shows nothing rather than an invented plan", () => {
  it("returns nothing before the API answers", () => {
    assert.equal(usageDisplay(null), null);
    assert.equal(usageDisplay(undefined), null);
    assert.equal(usageDisplay({}), null);
    assert.equal(usageDisplay({ error: "forbidden" }), null);
    assert.equal(usageDisplay({ plan: "free" }), null, "a plan with no usage is not usage");
  });

  it("reads a real free-plan answer", () => {
    const u = usageDisplay({
      plan: "free",
      usage: { plan: "free", used: 1, limit: 3, remaining: 2 },
      price_label: "$29/mo",
    });
    assert.equal(u.plan, "free");
    assert.equal(u.summary, "1 / 3 started runs");
    assert.equal(u.barWidth, "33%");
    assert.equal(u.priceLabel, "$29/mo");
  });

  it("reads a real pro answer without inventing a limit", () => {
    const u = usageDisplay({ plan: "pro", usage: { plan: "pro", used: 12, limit: null, remaining: null } });
    assert.equal(u.unlimited, true);
    assert.equal(u.summary, "12 started runs · unlimited");
    assert.equal(u.limit, null);
    assert.equal(u.priceLabel, null, "no price is shown when the API did not send one");
  });

  it("says Unknown rather than 0 when the count is missing", () => {
    const u = usageDisplay({ plan: "free", usage: { plan: "free" } });
    assert.equal(u.summary, `free · ${UNKNOWN}`);
    assert.equal(u.barWidth, null, "no bar without a real numerator and denominator");
  });
});

describe("§38 the vocabulary is the founder's, verbatim", () => {
  it("uses the words the founder asked for", () => {
    assert.equal(UNKNOWN, "Unknown");
    assert.equal(NOT_STAFFED, "Not staffed");
    assert.equal(NOT_MEASURED, "Not measured");
  });
});

describe("a number the founder reads was measured, or says it was not", () => {

/**
 * A PERCENTAGE MUST NOT ROUND ITSELF INTO A CLAIM THE SOURCE DID NOT MAKE.
 *
 * `Math.round` printed "0%" for 0.4 and "100%" for 99.6. Those two are not
 * renderings, they are verdicts: "0%" reads as nothing happened and "100%"
 * reads as it is done, and neither was measured. Everything between rounds as
 * before — at 43.2 nobody reads 43% as a promise.
 *
 * The pair is the proof: the extremes must be refused AND the exact values must
 * still be printed, or "honest" would just mean "never says a round number".
 */
  it("a fraction of a percent is not zero, and a shade under a hundred is not a hundred", () => {
  const card = (v) => ({ confidence: v, confidence_source: "measured" });

  assert.equal(measuredPercent(card(0.4), "confidence").text, "<1%");
  assert.equal(measuredPercent(card(0.9), "confidence").text, "<1%");
  assert.equal(measuredPercent(card(99.6), "confidence").text, ">99%");
  assert.equal(measuredPercent(card(99.04), "confidence").text, ">99%");
  });

  it("…and a measured 0 or 100 still says so — refusing those would be the opposite fiction", () => {
  const card = (v) => ({ confidence: v, confidence_source: "measured" });

  assert.equal(measuredPercent(card(0), "confidence").text, "0%");
  assert.equal(measuredPercent(card(100), "confidence").text, "100%");
  assert.equal(measuredPercent(card(43.2), "confidence").text, "43%");
  assert.equal(measuredPercent(card(99), "confidence").text, "99%");
  });

/**
 * ABSENT IS NOT ZERO. `missions_active` / `missions_total` come from the Base44
 * plane and from nothing in `supabase/functions/_shared`, so on the live plane
 * they are not there at all — and `?? 0` rendered that as a measured idleness.
 */
  it("a count that was never answered is NOT_MEASURED, and a real zero is zero", () => {
  assert.equal(measuredCount({}, "missions_total").text, NOT_MEASURED);
  assert.equal(measuredCount({ missions_total: null }, "missions_total").text, NOT_MEASURED);
  assert.equal(measuredCount({ missions_total: "3" }, "missions_total").text, NOT_MEASURED);
  assert.equal(measuredCount({ missions_total: NaN }, "missions_total").text, NOT_MEASURED);
  assert.equal(measuredCount({ missions_total: -1 }, "missions_total").text, NOT_MEASURED);

  assert.equal(measuredCount({ missions_total: 0 }, "missions_total").text, "0");
  assert.equal(measuredCount({ missions_total: 7 }, "missions_total").text, "7");
  assert.equal(measuredCount({ missions_total: 0 }, "missions_total").measured, true);
  assert.equal(measuredCount({}, "missions_total").measured, false);
  });
});

/*
 * QA-36: honest-display mutation survivors. Each is a place the display could
 * claim something nobody measured with every honest-display suite green.
 * Observable: the value a surface would render.
 */
describe("§38 QA-36 — the honest answer, where a looser comparison would invent one", () => {
  it("a provenance line is complete only when ALL three parts are known", () => {
    const onlyDate = memoryProvenanceLine({ provenance: { formed_at: "2026-11-01T10:00:00Z" } });
    assert.equal(onlyDate.complete, false, "one known part out of three was reported complete");
    const all = memoryProvenanceLine({ provenance: { formed_at: "2026-11-01T10:00:00Z", decided_by: "Alice", source_id: "m-1", source_type: "mission" } });
    assert.equal(all.complete, true, "CONTROL: a full record is complete");
  });

  it("a hire is a hire only when `hired` is the boolean true and the agent id is real", () => {
    const base = { department_id: "cs", agent_id: "ag-1", name: "Ada" };
    for (const e of [{ ...base, hired: "false" }, { ...base, hired: 1 }, { ...base, hired: "yes" }, { ...base, hired: true, agent_id: "" }]) {
      assert.equal(hiredEmployees([e], "cs").length, 0, `${JSON.stringify(e)} was counted as a hire`);
    }
    assert.equal(hiredEmployees([{ ...base, hired: true }], "cs").length, 1, "CONTROL");
  });

  it("an employee with no declared role does not fill a role the catalogue left unnamed", () => {
    const hire = { hired: true, agent_id: "ag-1", department_id: "cs", name: "Ada" };
    const s = staffing([{ name: "Support lead" }], [hire]);
    assert.equal(s.staffed[0].role, null, "two empty role ids matched");
  });

  it("an unrouted case is not owned by whichever hire also has no role", () => {
    const hire = { hired: true, agent_id: "ag-1", department_id: "cs", name: "Ada" };
    const a = caseAssignee({}, [hire]);
    assert.equal(a.assigned, false, "an empty assigned_role matched an empty employee role");
    assert.equal(a.name, UNASSIGNED);
  });

  it("usage over the limit fills the bar, never past it", () => {
    const u = usageDisplay({ usage: { plan: "free", used: 15, limit: 10, remaining: 0 } });
    assert.equal(u.barWidth, "100%");
    assert.equal(u.summary, "15 / 10 started runs", "CONTROL: the count itself is not capped");
  });

  it("a blank price label is no price label", () => {
    const u = usageDisplay({ usage: { plan: "pro", used: 3 }, price_label: "   " });
    assert.equal(u.priceLabel, null);
  });
});
