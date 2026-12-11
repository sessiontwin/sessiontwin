/**
 * A RETIRED EMPLOYEE CAN COME BACK — retire was a door with no way back.
 *
 * `retire_agent` (3374aed) answered every retire with "no restore action
 * exists yet". A founder who retired the wrong row had no control that undid
 * it; the only way back was a service-role write. `restore_agent` is that
 * control, held to the rules retire is held to, plus the one retire does not
 * need — coming back takes a seat:
 *
 *   1. owner-only, under its OWN name, in neither machine-token list;
 *   2. it reverses exactly what retire wrote: archived/retired → active/ready,
 *      and refuses every other archived row (a failed hire, a row mid-create);
 *   3. it runs the free-plan cap `hire_agent` runs — same read, same filter,
 *      same words, same codes — so a restore at the cap is refused;
 *   4. a returning department lead meets the one-lead refusal a new hire would;
 *   5. never a delete, workspace-scoped on every read and on the write.
 *
 * The transition and the gate are executed in Node; the handler is EXECUTED
 * under Deno through the real `workspace/index.ts`
 * (test/harness/supabase-plane/undo-probe.mjs), and its source is read only
 * for the properties a run cannot show (a delete that never fires, the cap
 * filter being `hire_agent`'s own).
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { undoProbeResults } from "./lib/undo-probe.mjs";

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
let CODE;
let BLOCK;
let HIRE_BLOCK;
let RETIRE_BLOCK;
before(async () => {
  retire = await load("functions/_shared/agent-retire.ts");
  iam = await load("functions/_shared/iam.ts");
  CODE = stripComments(read("functions/workspace/index.ts"));
  const slice = (action) => {
    const at = CODE.indexOf(`action === "${action}"`);
    assert.ok(at > 0, `workspace has no ${action} action`);
    const next = CODE.indexOf("if (action === ", at + 30);
    assert.ok(next > at, `${action} block has an end`);
    return CODE.slice(at, next);
  };
  BLOCK = slice("restore_agent");
  HIRE_BLOCK = slice("hire_agent");
  RETIRE_BLOCK = slice("retire_agent");
});

describe("restoreAgentDecision — retire, run backwards", () => {
  it("a retired employee is restored by one patch to active/ready", () => {
    const d = retire.restoreAgentDecision({ id: ID, status: "archived", hire_phase: "retired" }, NOW);
    assert.equal(d.kind, "restore");
    assert.deepEqual(d.patch, { status: "active", hire_phase: "ready", updated_at: NOW });
  });

  it("the restore patch undoes exactly the columns the retire patch wrote", () => {
    const r = retire.retireAgentDecision({ id: ID, status: "active", hire_phase: "ready" }, NOW);
    const back = retire.restoreAgentDecision({ id: ID, ...r.patch }, NOW);
    assert.deepEqual(Object.keys(back.patch).sort(), Object.keys(r.patch).sort());
    assert.deepEqual({ status: back.patch.status, hire_phase: back.patch.hire_phase }, { status: "active", hire_phase: "ready" });
  });

  it("an employee on the team is not written", () => {
    const d = retire.restoreAgentDecision({ id: ID, status: "active", hire_phase: "ready" }, NOW);
    assert.equal(d.kind, "not_retired");
    assert.equal("patch" in d, false);
    assert.equal(retire.restoreAgentDecision({ id: ID }, NOW).kind, "not_retired", "no status is the column default, active");
  });

  it("a failed hire and a row mid-create are not restorable — neither was ever an employee", () => {
    for (const phase of ["failed", "provisioning"]) {
      const d = retire.restoreAgentDecision({ id: ID, status: "archived", hire_phase: phase }, NOW);
      assert.equal(d.kind, "not_restorable", phase);
      assert.equal(d.phase, phase);
    }
  });

  it("no row is not_found", () => {
    assert.equal(retire.restoreAgentDecision(null, NOW).kind, "not_found");
  });
});

describe("restore_agent is owner-only, under its own name", () => {
  it("is in OWNER_ONLY_WORKSPACE_ACTIONS and in neither machine-token list", () => {
    assert.equal(iam.isOwnerOnlyAction("restore_agent"), true);
    assert.equal(iam.SERVICE_TOKEN_OWNER_ACTIONS.includes("restore_agent"), false);
    assert.equal(iam.CLI_TOKEN_OWNER_ACTIONS.includes("restore_agent"), false);
  });

  it("a member, a CLI token and a service token are refused; the owner passes", () => {
    const ws = { id: "w1", owner_email: "owner@example.com" };
    const member = iam.requireOwnerMutation({ mode: "user_jwt", email: "member@example.com", workspace: ws }, "restore_agent", ws);
    const cli = iam.requireOwnerMutation({ mode: "cli_token", workspace: ws }, "restore_agent", ws);
    const svc = iam.requireOwnerMutation({ mode: "service_token", scopes: ["mission:enqueue"], workspace: ws }, "restore_agent", ws);
    const owner = iam.requireOwnerMutation({ mode: "user_jwt", email: "owner@example.com", workspace: ws }, "restore_agent", ws);
    assert.equal(member.ok, false);
    assert.equal(member.reason, "owner_only");
    assert.equal(cli.ok, false);
    assert.equal(svc.ok, false);
    assert.equal(owner.ok, true);
  });
});

describe("the handler, on the properties a run cannot show", () => {
  it("reaches the owner gate before any read or write", () => {
    const gate = BLOCK.indexOf("requireOwnerMutation(auth, action, workspace)");
    assert.ok(gate > 0, "restore_agent does not call the owner gate");
    assert.ok(BLOCK.indexOf('.from("agents")') > gate, "a read or write happens before the gate");
  });

  it("every agents chain is workspace-scoped, the write is guarded on both retired columns, and nothing is deleted", () => {
    const chains = BLOCK.split('.from("agents")').length - 1;
    const scoped = (BLOCK.match(/\.eq\("workspace_id", workspaceId\)/g) || []).length;
    assert.ok(chains >= 3, `expected the read, the cap read and the write, saw ${chains}`);
    assert.ok(scoped >= chains, `${chains} agents chains, ${scoped} scoped`);
    assert.match(BLOCK, /\.from\("agents"\)\.update\(restore\.patch\)[\s\S]{0,160}\.eq\("status", "archived"\)\.eq\("hire_phase", "retired"\)/);
    assert.doesNotMatch(BLOCK, /\.delete\(/);
  });

  /* Register W3: this compared two pasted copies of the filter and the
   * sentence. Both doors now refuse through the one `freeSeatRefusal`, so the
   * check is that each calls it on its own cap read and answers 402. */
  it("the free-plan cap is hire_agent's own: the same filter, word for word, and the same refusal", () => {
    const refusal = (b, read) => b.match(new RegExp(
      `const seatTaken = freeSeatRefusal\\(${read}\\.rows\\);\\s*if \\(seatTaken\\) return json\\(seatTaken, 402\\);`,
    ));
    assert.ok(refusal(HIRE_BLOCK, "capRead"), "hire_agent's refusal moved — re-anchor this test on it");
    assert.ok(refusal(BLOCK, "restoreCapRead"), "restore_agent does not refuse through hire_agent's own seat check");
    assert.match(BLOCK, /if \(restoreCapRead\.error\) \{[\s\S]{0,120}reason: "free_plan_check_unreadable"/);
  });

  it("names each refusal it can emit", () => {
    for (const reason of [
      "agent_id_required", "agent_read_failed", "agent_not_found", "agent_not_retired",
      "free_plan_check_unreadable", "free_agent_cap", "agents_read_failed", "agent_restore_write_failed",
    ]) {
      assert.match(BLOCK, new RegExp(`reason: "${reason}"`), reason);
    }
  });

  it("retire no longer tells the founder there is no way back", () => {
    assert.doesNotMatch(RETIRE_BLOCK, /no restore action exists yet/);
    assert.match(RETIRE_BLOCK, /restore_agent brings them back/);
  });
});

describe("executed: the real workspace handler", () => {
  let probe;
  before(() => { probe = undoProbeResults(); });

  it("deno is installed, or this block proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "deno is not installed — every assertion in this block is NOT_MEASURED, not passing");
  });

  it("a restore at the free plan's cap is refused in hire_agent's words, and nothing is written", () => {
    const r = probe.results.restore_at_cap;
    assert.equal(r.status, 402, JSON.stringify(r));
    assert.equal(r.reason, "free_agent_cap");
    assert.match(r.error, /^Free plan: 1 employee\./);
    assert.deepEqual(r.row_after, { status: "archived", hire_phase: "retired" }, "the user was brought back past the cap");
    assert.deepEqual(r.live_after, { status: "active", hire_phase: "ready" });
  });

  it("retire → restore → retire → restore, each step the size of the last", () => {
    const r = probe.results.round_trip;
    assert.equal(r.retire1.status, 200);
    assert.deepEqual(r.after_retire, { status: "archived", hire_phase: "retired" });
    assert.equal(r.restore1.status, 200, JSON.stringify(r.restore1));
    assert.equal(r.restore1.restored, true);
    assert.deepEqual(r.after_restore, { status: "active", hire_phase: "ready" });
    assert.equal(r.restore1.agent.status, "active");
    assert.equal(r.again.status, 200);
    assert.equal(r.again.restored, false, "a second restore wrote again");
    assert.equal(r.again.already_on_team, true);
    assert.equal(r.retire2.status, 200);
    assert.equal(r.restore2.restored, true);
    assert.deepEqual(r.final, { status: "active", hire_phase: "ready" });
  });

  it("a member and a CLI token are refused and nothing is written", () => {
    const r = probe.results.restore_principals;
    assert.equal(r.member.status, 403);
    assert.equal(r.member.reason, "owner_only");
    assert.equal(r.cli.status, 403);
    assert.equal(r.cli.reason, "owner_only");
    assert.deepEqual(r.row_after, { status: "archived", hire_phase: "retired" });
  });

  it("a failed hire and a row mid-create are refused 409; an unknown id is 404; a name is 400", () => {
    const r = probe.results.restore_refusals;
    assert.equal(r.failed.status, 409);
    assert.equal(r.failed.reason, "agent_not_retired");
    assert.deepEqual(r.failed.row_after, { status: "archived", hire_phase: "failed" });
    assert.equal(r.provisioning.status, 409);
    assert.deepEqual(r.provisioning.row_after, { status: "archived", hire_phase: "provisioning" });
    assert.equal(r.unknown.status, 404);
    assert.equal(r.unknown.reason, "agent_not_found");
    assert.equal(r.not_uuid.status, 400);
    assert.equal(r.not_uuid.reason, "agent_id_required");
  });

  it("a returning lead whose seat was filled is told who holds it, and stays retired", () => {
    const r = probe.results.restore_lead_taken;
    assert.equal(r.status, 409, JSON.stringify(r));
    assert.equal(r.reason, "department_lead_taken");
    assert.match(r.error, /New lead already leads social/);
    assert.deepEqual(r.row_after, { status: "archived", hire_phase: "retired" });
  });
});
