/**
 * Formation recommend — honest org proposals from connection health.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  recommendFormationOrg,
  approvedHires,
  runLabel,
} from "../base44/shared/formation-recommend.js";
import { validateHireInput } from "../base44/shared/hire-agent.js";

describe("formation-recommend", () => {
  it("always proposes operations judgment layer as can-run", () => {
    const rec = recommendFormationOrg({ workspace: {} }, [], { companyName: "Acme" });
    assert.match(rec.headline, /Acme/);
    assert.match(rec.headline, /not a live org/);
    assert.match(rec.lead, /Not staffed/);
    const chief = rec.proposals.find((p) => p.id === "ops-chief-of-staff");
    assert.ok(chief);
    /* Measured 2026-09-04: this pinned `run` and `approved: true` for a role
     * whose executor `morning/lib/run.js:1435` refuses outright — the test
     * certified the claim by restating it, which is the inverted-verifier
     * shape this repository has scarred over before. The Chief of Staff runs
     * on `agent://secretary`; nothing accepts that URI. */
    assert.equal(chief.executor_uri, "agent://secretary");
    /* "off", not "block", since 2026-09-05. The gate is unchanged — this role
     * still cannot be approved and still cannot run — but the two labels are
     * not synonyms. `runLabel` renders "block" as "Blocked in product", which
     * this module reserves for `product_blocked`, and the Chief of Staff's is
     * false. The founder was reading a product refusal on a card whose Approve
     * button was live. An executor nothing accepts is "Not connected".
     *
     * What must not weaken is `approved`, and it is asserted below: a role the
     * runtime would refuse may never arrive pre-approved, whichever word the
     * card shows. */
    assert.equal(chief.run_status, "off");
    assert.equal(chief.approved, false);
    assert.equal(chief.department_id, "ceo");
    assert.equal(chief.display_name, "Chief of Staff");
    assert.equal(chief.proposal, true);
  });

  it("does not invent first names as if they were hired", () => {
    const rec = recommendFormationOrg({
      workspace: { cli_linked: true, github_connected: true, repos_registered: 1, gmail_connected: true },
    });
    for (const p of rec.proposals) {
      assert.doesNotMatch(p.display_name, /Elena|Alex|Sam|Jordan/i, p.id);
      assert.doesNotMatch(p.why, /Elena/i, p.id);
    }
  });

  it("marks engineering can-run only when CLI + repos/github exist", () => {
    const cold = recommendFormationOrg({ workspace: { cli_linked: true } });
    const engCold = cold.proposals.find((p) => p.id === "eng-software-engineer");
    assert.ok(engCold);
    assert.equal(engCold.run_status, "off");

    const hot = recommendFormationOrg({
      workspace: { cli_linked: true, github_connected: true, repos_registered: 2 },
    }, [], { defaultRepo: "acme/app" });
    const eng = hot.proposals.find((p) => p.id === "eng-software-engineer");
    assert.equal(eng.run_status, "run");
    assert.equal(eng.approved, true);
    assert.equal(eng.repo, "acme/app");
    assert.match(eng.tool, /Claude|claude|Worker|worker/i);
  });

  it("keeps growth blocked in product and out of approved hires", () => {
    const rec = recommendFormationOrg({
      workspace: { cli_linked: true, github_connected: true, repos_registered: 1, gmail_connected: true },
    });
    const growth = rec.proposals.find((p) => p.id === "growth-operator");
    assert.equal(growth.run_status, "block");
    assert.equal(growth.approved, false);
    assert.equal(runLabel("block"), "Blocked in product");

    const hires = approvedHires(rec.proposals);
    assert.ok(!hires.some((h) => h.department_id === "growth"));

    /* The positive control has to be a role that can actually be hired. It was
     * `formation:ops-chief-of-staff` until 2026-09-04, which made this test
     * assert the same falsehood as the one above it: that a role running on
     * `agent://secretary` reaches an approved hire. Engineering is the only
     * department whose default executor is a `cli://` URI, so it is the only
     * one `morning` will accept — and therefore the only honest control here. */
    assert.ok(hires.some((h) => h.department_id === "engineering"));
    assert.ok(!hires.some((h) => h.hire_request_id === "formation:ops-chief-of-staff"));
  });

  it("approved hire payloads pass validateHireInput", () => {
    const rec = recommendFormationOrg({
      workspace: {
        cli_linked: true,
        github_connected: true,
        repos_registered: 1,
        gmail_connected: true,
      },
    }, [], { defaultRepo: "acme/app" });
    for (const hire of approvedHires(rec.proposals)) {
      const v = validateHireInput(hire);
      assert.equal(v.ok, true, v.error || hire.display_name);
    }
  });

  it("skips already-hired matching role/department", () => {
    const rec = recommendFormationOrg(
      { workspace: { cli_linked: true, github_connected: true, repos_registered: 1 } },
      [{ department_id: "ceo", role_title: "Chief of Staff", hire_phase: "ready" }],
    );
    const chief = rec.proposals.find((p) => p.id === "ops-chief-of-staff");
    assert.equal(chief.already_hired, true);
    assert.equal(approvedHires(rec.proposals).some((h) => h.hire_request_id === "formation:ops-chief-of-staff"), false);
  });

  it("sorts can-run before blocked", () => {
    const rec = recommendFormationOrg({
      workspace: { cli_linked: true, github_connected: true, repos_registered: 1 },
    });
    const statuses = rec.proposals.map((p) => p.run_status);
    const firstBlock = statuses.indexOf("block");
    const lastRun = statuses.lastIndexOf("run");
    if (firstBlock >= 0 && lastRun >= 0) assert.ok(lastRun < firstBlock);
  });
});
