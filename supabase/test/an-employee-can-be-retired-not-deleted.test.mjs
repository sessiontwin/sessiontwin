/**
 * An employee can be RETIRED — the counterpart `hire_agent` never had.
 *
 * MEASURED 2026-09-28: live-smoke hires a "Smoke Hire" on every run and had
 * no way to let one go; 44 had accumulated on the live workspace, each a live
 * employee to every reader and each one of the 80 rows the OS brief's agents
 * read is capped at.
 *
 * The rules this holds the plane to:
 *   1. owner-only, under its OWN name, and in neither machine-token list;
 *   2. retire is NOT delete — one workspace-scoped update to archived/retired;
 *   3. a retired employee drops out of every list the OS reads as staff
 *      (`teamFromAgents` → hired:false, `hiredEmployees` excludes it);
 *   4. an employee still being created is refused, not half-retired;
 *   5. a standing instruction pointing at a retired employee does not run them.
 *
 * The handler is asserted on its source (no network); the transition, the IAM
 * gate and the readers are executed for real.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const NOW = "2026-09-28T12:00:00.000Z";
const ID = "11111111-2222-4333-8444-555555555555";

let retire;
let iam;
let snap;
let brief;
let BLOCK;
let SCHEDULE_BLOCK;
before(async () => {
  retire = await load("functions/_shared/agent-retire.ts");
  iam = await load("functions/_shared/iam.ts");
  snap = await load("functions/_shared/os-snapshot.ts");
  brief = await load("functions/_shared/os-brief-edge.ts");
  const code = stripComments(read("functions/workspace/index.ts"));
  const at = code.indexOf('action === "retire_agent"');
  assert.ok(at > 0, "workspace has no retire_agent action");
  const next = code.indexOf("if (action === ", at + 30);
  assert.ok(next > at, "retire_agent block has an end");
  BLOCK = code.slice(at, next);
  const sd = code.indexOf('action === "schedules_due"');
  SCHEDULE_BLOCK = code.slice(sd, code.indexOf("if (action === ", sd + 30));
});

describe("retireAgentDecision — the transition", () => {
  it("a live employee is retired by one patch to archived/retired", () => {
    const d = retire.retireAgentDecision({ id: ID, status: "active", hire_phase: "ready" }, NOW);
    assert.equal(d.kind, "retire");
    assert.deepEqual(d.patch, { status: "archived", hire_phase: "retired", updated_at: NOW });
  });

  it("a row with no status is live (the column default) and is retired", () => {
    assert.equal(retire.retireAgentDecision({ id: ID }, NOW).kind, "retire");
  });

  it("an already-retired employee is not written twice", () => {
    const d = retire.retireAgentDecision({ id: ID, status: "archived", hire_phase: "retired" }, NOW);
    assert.equal(d.kind, "already_retired");
    assert.equal("patch" in d, false);
  });

  it("an employee being created right now is refused, not half-retired", () => {
    const d = retire.retireAgentDecision({ id: ID, status: "archived", hire_phase: "provisioning" }, NOW);
    assert.equal(d.kind, "refuse_provisioning");
  });

  it("a failed hire is already not an employee — nothing written", () => {
    const d = retire.retireAgentDecision({ id: ID, status: "archived", hire_phase: "failed" }, NOW);
    assert.equal(d.kind, "not_live");
    assert.equal(d.phase, "failed");
  });

  it("no row is not_found", () => {
    assert.equal(retire.retireAgentDecision(null, NOW).kind, "not_found");
  });

  it("the id must be a uuid", () => {
    assert.equal(retire.retireAgentId(ID), ID);
    assert.equal(retire.retireAgentId(` ${ID} `), ID);
    assert.equal(retire.retireAgentId("Smoke Hire"), null);
    assert.equal(retire.retireAgentId(undefined), null);
    assert.equal(retire.retireAgentId(42), null);
  });
});

describe("a retired employee drops out of the lists the OS reads as staff", () => {
  it("teamFromAgents marks the retired row hired:false and keeps the live one hired", () => {
    const d = retire.retireAgentDecision({ id: ID, status: "active", hire_phase: "ready" }, NOW);
    const retiredRow = { id: ID, display_name: "Smoke Hire", ...d.patch };
    const live = { id: "live-1", display_name: "Ada", status: "active", hire_phase: "ready" };
    const team = snap.teamFromAgents([retiredRow, live], []);
    assert.equal(team.find((t) => t.id === ID).hired, false);
    assert.equal(team.find((t) => t.id === "live-1").hired, true);
    const hired = brief.hiredEmployees(team).map((e) => e.agent_id);
    assert.deepEqual(hired, ["live-1"], "the headcount the Employees view prints must not count them");
  });
});

describe("retire_agent is owner-only, under its own name", () => {
  it("is in OWNER_ONLY_WORKSPACE_ACTIONS", () => {
    assert.equal(iam.isOwnerOnlyAction("retire_agent"), true);
  });

  it("is in neither machine-token list", () => {
    assert.equal(iam.SERVICE_TOKEN_OWNER_ACTIONS.includes("retire_agent"), false);
    assert.equal(iam.CLI_TOKEN_OWNER_ACTIONS.includes("retire_agent"), false);
  });

  it("a member, a CLI token and a service token are refused; the owner passes", () => {
    const ws = { id: "w1", owner_email: "owner@example.com" };
    const member = iam.requireOwnerMutation({ mode: "user_jwt", email: "member@example.com", workspace: ws }, "retire_agent", ws);
    const cli = iam.requireOwnerMutation({ mode: "cli_token", workspace: ws }, "retire_agent", ws);
    const svc = iam.requireOwnerMutation({ mode: "service_token", scopes: ["mission:enqueue"], workspace: ws }, "retire_agent", ws);
    const owner = iam.requireOwnerMutation({ mode: "user_jwt", email: "owner@example.com", workspace: ws }, "retire_agent", ws);
    assert.equal(member.ok, false);
    assert.equal(member.reason, "owner_only");
    assert.equal(cli.ok, false);
    assert.equal(svc.ok, false);
    assert.equal(owner.ok, true);
  });

  it("the handler reaches the gate before any read or write", () => {
    const gate = BLOCK.indexOf("requireOwnerMutation(auth, action, workspace)");
    assert.ok(gate > 0, "retire_agent does not call the owner gate");
    const firstFrom = BLOCK.indexOf('.from("agents")');
    assert.ok(firstFrom > gate, "a read or write happens before the gate");
  });
});

describe("retire_agent writes one workspace-scoped update and never deletes", () => {
  it("the read and the write are both scoped to the workspace", () => {
    const scoped = BLOCK.match(/\.eq\("workspace_id", workspaceId\)/g) || [];
    assert.ok(scoped.length >= 2, `expected the read and the write scoped, saw ${scoped.length}`);
  });

  it("writes with update, guarded against a second write, and has no delete", () => {
    assert.match(BLOCK, /\.from\("agents"\)\.update\(retire\.patch\)/);
    assert.match(BLOCK, /\.neq\("status", "archived"\)/);
    assert.doesNotMatch(BLOCK, /\.delete\(/);
  });

  it("names each refusal it can emit", () => {
    for (const reason of ["agent_id_required", "agent_not_found", "agent_still_provisioning", "agent_retire_write_failed"]) {
      assert.match(BLOCK, new RegExp(`reason: "${reason}"`), reason);
    }
  });
});

describe("a standing instruction does not run a retired employee", () => {
  it("schedules_due skips an archived agent by name", () => {
    assert.match(SCHEDULE_BLOCK, /=== "archived"\) \{\s*await skip\("schedule_agent_retired"\);/);
  });
});
