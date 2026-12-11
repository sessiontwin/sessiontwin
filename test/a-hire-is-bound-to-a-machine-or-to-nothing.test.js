/**
 * ONE EMPLOYEE, BOUND TO NO MACHINE, WHILE TWO MACHINES SAT ONLINE.
 *
 * Measured in production: `team` held a single card — "Proof Engineer",
 * `run_state: "ready"`, `environment_label: null`, `department_id:
 * "engineering"` — beside two Environments seen seconds earlier, each
 * advertising two CLI tools. The company was not connected to itself.
 *
 * The binding it was missing already exists, end to end:
 *
 *   Agent.environment_id (entity)
 *     → validateHireInput / buildAgentRecord      (set at hire)
 *     → workspace action `assign_agent_environment` (set after hire, owner-only,
 *       and the ONLY writer that checks the id names a row in this workspace)
 *     → start_machine_mission reads agent.environment_id
 *     → Mission.environment_id
 *     → environmentClaimAllowed  (the pin is enforced at claim time)
 *     → mergeAgentsIntoTeam      (the card the founder reads)
 *
 * Nothing in `src/` calls `assign_agent_environment` or `list_environments`;
 * the only callers are the e2e harnesses. So the binding is not missing — it is
 * unreached. These tests hold the two facts that make "unreached" safe to
 * report: an UNPINNED hire is a working configuration and must not be dressed
 * up as a fault, and a hire pinned to a machine that is not there must never
 * read as working.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  mergeAgentsIntoTeam,
  mergeAgentsIntoDepartments,
  DEFAULT_EXECUTOR_BY_DEPT,
  validateHireInput,
  buildAgentRecord,
} from "../base44/shared/hire-agent.js";
import { buildDepartments, DEPARTMENT_REGISTRY } from "../base44/shared/departments.js";
import { selectEmployee } from "../base44/shared/super-agent.js";
import { environmentClaimAllowed } from "../base44/shared/execution-environment.js";
import { RUN_STATE } from "../base44/shared/machine-claim.js";

const ws = { id: "ws-live", owner_email: "elena@example.test", acl_epoch: 3 };
const ago = (ms) => new Date(Date.now() - ms).toISOString();

/** A machine mission actually held by a worker, with ledger evidence — WORKING. */
const heldMission = (over = {}) => ({
  id: "m-held",
  workspace_id: ws.id,
  goal: "Ship the proof harness",
  status: "running",
  source: "cli",
  kind: "machine_queue",
  executor: "cli://claude-code",
  agent_id: "agent-proof",
  created_date: ago(3600000),
  lease_holder: "claimdig:abc",
  leased_at: ago(30 * 1000),
  ...over,
});
const evidence = { "m-held": [{ seq: 0, kind: "command", title: "npm test" }] };

/** The production employee card's Agent row. */
const proofEngineer = (environmentId) => ({
  id: "agent-proof",
  workspace_id: ws.id,
  display_name: "Proof Engineer",
  role_title: "Proof Engineer",
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  status: "active",
  hire_phase: "ready",
  ...(environmentId ? { environment_id: environmentId } : {}),
});

const onlineMac = { id: "env-mac", workspace_id: ws.id, label: "Elena's MacBook", last_seen_at: ago(20 * 1000) };

const cardFor = (agent, environmentsById = {}) => mergeAgentsIntoTeam(
  [agent], [], [heldMission()], { items: [], count: 0 }, environmentsById, evidence,
).find((c) => c.agent_id === "agent-proof");

describe("a hire names a machine, or names nothing — and the two are not the same silence", () => {
  it("UNPINNED is a working configuration, not a fault", () => {
    const card = cardFor(proofEngineer(null), { "env-mac": onlineMac });

    assert.equal(card.environment_binding, "none");
    assert.equal(card.environment_id, null);
    assert.equal(card.environment_label, null, "Not assigned stays the honest output");
    assert.equal(card.environment_binding_source, "agent.environment_id:absent");
    // No machine named means nothing to be offline: §13 does not downgrade a
    // mission a worker is demonstrably holding just because no pin exists.
    assert.equal(card.run_state, RUN_STATE.WORKING);
  });

  it("…and an unpinned mission really is claimable by any linked worker — the pin is optional", () => {
    assert.equal(environmentClaimAllowed(heldMission({ environment_id: undefined }), null).ok, true);
    assert.equal(environmentClaimAllowed(heldMission({ environment_id: undefined }), "env-mac").ok, true);
    // Whereas a pinned mission is enforced against the claimant.
    assert.equal(environmentClaimAllowed(heldMission({ environment_id: "env-mac" }), "env-other").ok, false);
  });

  it("BOUND to an online machine reads as bound, with the row as its source", () => {
    const card = cardFor(proofEngineer("env-mac"), { "env-mac": onlineMac });

    assert.equal(card.environment_binding, "bound");
    assert.equal(card.environment_label, "Elena's MacBook");
    assert.equal(card.environment_status, "online");
    assert.equal(card.environment_presence_source, "environment:env-mac");
    assert.equal(card.run_state, RUN_STATE.WORKING);
  });

  /**
   * THE DEFECT. `validateHireInput` takes `environment_id` as a string and
   * never checks it names a row — only `assign_agent_environment` does that.
   * So a typo, a machine that was removed, or another tenant's id all produce
   * an Agent whose `environment_id` resolves to nothing, and until now the
   * lookup miss was indistinguishable from having named no machine at all:
   * `env` was undefined either way, so `envStatus` was null either way, so the
   * §13 guard took the "nothing to be offline" branch and the card kept saying
   * Working.
   */
  it("THE PAIR: pinned-to-nothing and pinned-to-an-offline-machine must read the same — neither is present", () => {
    const dangling = cardFor(proofEngineer("env-deleted"), { "env-mac": onlineMac });
    const offline = cardFor(proofEngineer("env-mac"), {
      "env-mac": { ...onlineMac, last_seen_at: ago(3 * 3600000) },
    });

    assert.equal(dangling.environment_binding, "unresolved");
    assert.equal(dangling.run_state, RUN_STATE.STALLED);
    assert.equal(dangling.eta, "No worker");

    assert.equal(offline.environment_binding, "bound");
    assert.equal(offline.run_state, RUN_STATE.STALLED);

    // The card asserts a binding, so it must say which row it read it from —
    // and it must NOT invent a presence for a row it never loaded.
    assert.equal(dangling.environment_binding_source, "agent.environment_id:env-deleted");
    assert.equal(dangling.environment_presence_source, null);
    assert.equal(dangling.environment_label, null);
    assert.equal(dangling.environment_status, null);
  });

  it("hire input still accepts environment_id and buildAgentRecord still persists it — the path is reachable", () => {
    const v = validateHireInput({
      display_name: "Proof Engineer",
      department_id: "engineering",
      executor_uri: "cli://claude-code",
      environment_id: "env-mac",
    });
    assert.equal(v.ok, true);
    assert.equal(v.data.environment_id, "env-mac");
    const row = buildAgentRecord({ workspace: ws, ownerEmail: ws.owner_email, hire: v.data });
    assert.equal(row.environment_id, "env-mac");

    // …and it is accepted UNVALIDATED, which is the hole the card now names
    // rather than hides. If this ever starts refusing an unknown id, the
    // `unresolved` branch above becomes unreachable through hire — and that is
    // an improvement, not a break.
    const bad = validateHireInput({
      display_name: "Ghost", department_id: "engineering", environment_id: "no-such-env",
    });
    assert.equal(bad.ok, true);
    assert.equal(bad.data.environment_id, "no-such-env");
  });
});

/* ────────────────────────────────────────────────────────────────────────── *
 * CAN A SECOND DEPARTMENT BE STAFFED?
 *
 * Yes — and for eleven of the eighteen, not all the way. `staffed: true` is
 * honest about hiring and says nothing about work reaching the hire, and the
 * two halves were being shown side by side without either naming the gap.
 * ────────────────────────────────────────────────────────────────────────── */

const hireInto = (deptId, id) => ({
  id,
  workspace_id: ws.id,
  display_name: `${deptId} hire`,
  role_title: "Specialist",
  department_id: deptId,
  executor_uri: DEFAULT_EXECUTOR_BY_DEPT[deptId],
  status: "active",
  hire_phase: "ready",
});

const rollupWith = (agents) => mergeAgentsIntoDepartments(
  buildDepartments({ missions: [], judgment: null, agents }),
  agents,
);

describe("a second department can be staffed — and whether an objective can land there", () => {
  it("hiring into a second department staffs it: engineering AND marketing, from zero missions", () => {
    const rollup = rollupWith([hireInto("engineering", "a1"), hireInto("marketing", "a2")]);
    const byId = new Map(rollup.departments.map((d) => [d.id, d]));

    assert.equal(byId.get("engineering").staffed, true);
    assert.equal(byId.get("marketing").staffed, true);
    assert.equal(rollup.totals.staffed, 2);
    assert.equal(rollup.totals.hired, 2);
    // Nothing was invented for the other sixteen.
    assert.equal(byId.get("legal").staffed, false);
    assert.equal(byId.get("legal").health, null);
  });

  /**
   * THE CONTRADICTION, held in one assertion. `super-agent.js selectEmployee`
   * filters to `cli://` executors — `enqueueMachineMission` refuses any route
   * that does not resolve to a local CLI — so an objective aimed at Design
   * escalates NOT STAFFED while the Design card reads Staffed.
   *
   * Marketing no longer *defaults* to Cursor (hub MVP). This pair still uses an
   * explicit cli://cursor hire — the shape the manager can delegate to — against
   * social's agent://worker (design moved to cli:// on 2026-10-01; see
   * test/hub-mvp-employee-tool-trust.test.js).
   */
  it("THE PAIR: a cli:// marketing hire can receive a delegation; social (agent://worker) is staffed and cannot", () => {
    const marketing = { ...hireInto("marketing", "a-mkt"), executor_uri: "cli://cursor" };
    const design = hireInto("social", "a-dsn");
    const rollup = rollupWith([marketing, design]);
    const byId = new Map(rollup.departments.map((d) => [d.id, d]));

    // Both are staffed. That claim is unchanged and still true.
    assert.equal(byId.get("marketing").staffed, true);
    assert.equal(byId.get("social").staffed, true);

    // Only one of them can be delegated to, and the card now says which.
    assert.equal(byId.get("marketing").can_receive_delegation, true);
    assert.equal(byId.get("social").can_receive_delegation, false);
    assert.equal(byId.get("social").delegation_source, "agent.executor_uri:agent://worker");

    // And that is exactly what the manager does when asked.
    const toMarketing = selectEmployee({
      step: { department_id: "marketing" }, objective: {}, agents: [marketing, design],
    });
    const toDesign = selectEmployee({
      step: { department_id: "social" }, objective: {}, agents: [marketing, design],
    });
    assert.equal(toMarketing.ok, true);
    assert.equal(toMarketing.agent.id, "a-mkt");
    assert.equal(toDesign.ok, false);
    assert.equal(toDesign.reason, "not_staffed");
    assert.match(toDesign.why, /NOT STAFFED/);
  });

  it("an unpinned cli:// hire IS delegable — no machine assigned is not a blocker", () => {
    const eng = hireInto("engineering", "a-eng");
    assert.equal(eng.environment_id, undefined);
    const pick = selectEmployee({ step: { department_id: "engineering" }, objective: {}, agents: [eng] });

    assert.equal(pick.ok, true);
    assert.equal(pick.environment, null);
    assert.match(pick.why, /no Execution Worker assigned/);
    assert.equal(rollupWith([eng]).departments.find((d) => d.id === "engineering").can_receive_delegation, true);
  });

  it("a department with no hire says so, rather than leaving the field absent", () => {
    const rollup = rollupWith([]);
    for (const d of rollup.departments) {
      assert.equal(d.can_receive_delegation, false, d.id);
      assert.equal(d.delegation_source, "no_ready_hire", d.id);
      assert.equal(d.delegable_hire_count, 0, d.id);
    }
    assert.equal(rollup.totals.delegable, 0);
  });

  /**
   * THE SHAPE OF THE GAP, measured off the registry rather than asserted from
   * memory. Most departments hand a new hire an `agent://` executor by default
   * (hub MVP: Cursor/Gemini are not defaults until the worker advertises them),
   * so the founder hits this on their second hire, not on some edge case.
   */
  it("the registry itself explains why: most departments default to a tool the manager cannot delegate to", () => {
    const ids = DEPARTMENT_REGISTRY.map((d) => d.id);
    const cli = ids.filter((id) => String(DEFAULT_EXECUTOR_BY_DEPT[id]).startsWith("cli://"));
    const cloud = ids.filter((id) => String(DEFAULT_EXECUTOR_BY_DEPT[id]).startsWith("agent://"));

    assert.equal(ids.length, 18);
    assert.equal(cli.length + cloud.length, 18, "every department has a default executor");
    // marketing joined this list 2026-09-04, on a closed governed mission, not
    // by analogy to engineering/product/security — see the full citation in
    // test/hub-mvp-employee-tool-trust.test.js. Any department added here
    // again needs its own citation there, not a copy of this comment.
    // Nine more joined 2026-10-01, each on its own closed mission — citation in
    // test/hub-mvp-employee-tool-trust.test.js.
    assert.equal(cloud.length, 5);
    assert.deepEqual(cli.sort(), [
      "analytics", "content", "design", "engineering", "founder-brand", "growth", "legal",
      "marketing", "people", "product", "research", "sales", "security",
    ]);

    // Hire one into every department: staffed 18, delegable 13 (Claude Code path).
    const everywhere = ids.map((id, i) => hireInto(id, `a${i}`));
    const rollup = rollupWith(everywhere);
    assert.equal(rollup.totals.staffed, 18);
    assert.equal(rollup.totals.delegable, 13);
  });
});
