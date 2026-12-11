/**
 * G0b — N1/N2/N3 wired into Edge; isolation on id lookups; close is not PASS.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("G0b workspace wiring", () => {
  it("advance records tickCompanyBrainEdge without inventing completion", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /tickCompanyBrainEdge/);
    assert.match(src, /COMPANY_BRAIN_SCHEMA/);
    assert.match(src, /brain:\s*\{/);
    assert.match(src, /Brain records order only/);
    assert.doesNotMatch(src, /status:\s*["']completed["']/);
    assert.doesNotMatch(src, /decision:\s*["']PASS["']/);
    assert.match(src, /no auto-close of empty objectives/);
    assert.match(src, /brainDeliberationRow/);
    assert.match(src, /from\("deliberations"\)/);
    assert.match(src, /brain_persisted/);
    assert.match(src, /eq\("kind", MACHINE_QUEUE_KIND\)/);
    /* leased_at/created_at joined this read on 2026-08-22: they are the
     * mission's pulse, and without them the stall check that keeps a dead
     * mission from parking an objective forever has nothing to measure. */
    assert.match(
      src,
      // Anchored on the pulse columns, not the tail: the literal grew on
      // 2026-09-17 (kind, source, claim_count, lease_holder for the claim-cap sweep).
      // 2026-09-30 (TECH-DEBT E5): the list is named once, LINKED_MISSION_COLUMNS,
      // because the read is issued with and without `founder_stopped_at`.
      /LINKED_MISSION_COLUMNS = "id, status, done_when, goal, summary, leased_at, created_at[^"]*"/,
    );
    assert.match(src, /\.select\(withMarker \? `\$\{LINKED_MISSION_COLUMNS\}, [^`]*` : LINKED_MISSION_COLUMNS\)/);
    assert.doesNotMatch(src, /from\("company_brain"\)/);
    assert.doesNotMatch(src, /from\("deliberations"\)[\s\S]{0,240}\.catch\(\(\) => null\)/);
  });

  it("os/brief merges buildOsBriefSnapshot and omits missing collections", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /buildOsBriefSnapshot/);
    assert.match(src, /OS_BRIEF_CAPS/);
    assert.match(src, /headcount_source/);
    assert.match(src, /snap\.memory/);
    assert.match(src, /from\("policies"\)/);
    assert.match(src, /from\("verdicts"\)/);
    assert.match(src, /if \(!policiesErr\)/);
    assert.match(src, /if \(!verdictsErr\)/);
    assert.match(src, /if \(!approvalsErr\) snapRows\.approvals/);
    assert.match(src, /latestDeliberation/);
    assert.match(src, /latestDeliberation \? \{ brain: latestDeliberation \}/);
  });

  it("id lookups for agents and environments are workspace-scoped", () => {
    const src = read("functions/workspace/index.ts");
    assert.doesNotMatch(
      src,
      /from\("environments"\)\.select\("id"\)\.eq\("id", environmentId\)\.maybeSingle/,
    );
    const envLookups = [...src.matchAll(/from\("environments"\)[\s\S]{0,220}maybeSingle/g)];
    assert.ok(envLookups.length >= 2, "expected environment lookups");
    for (const m of envLookups) {
      assert.match(m[0], /workspace_id/, m[0]);
    }
    const agentById = [...src.matchAll(/from\("agents"\)\.select\("\*"\)[\s\S]{0,180}maybeSingle/g)];
    assert.ok(agentById.length >= 2, "expected agent-by-id lookups");
    for (const m of agentById) {
      assert.match(m[0], /workspace_id/, m[0]);
    }
  });
});

describe("G0b report wiring", () => {
  it("close uses closeClaimGate and never returns verified true", () => {
    const src = read("functions/report/index.ts");
    assert.match(src, /closeClaimGate/);
    assert.match(src, /verify-gate/);
    assert.match(src, /verified: false/);
    assert.match(src, /PASS requires a Verdict row/);
    assert.doesNotMatch(src, /verified:\s*true/);
    assert.doesNotMatch(src, /from\("verdicts"\)/);
    assert.match(src, /Do NOT insert public\.verdicts/);
  });

  it("claim and step load missions inside the authed workspace", () => {
    const src = read("functions/report/index.ts");
    assert.match(src, /eq\("id", String\(body\.mission_id\)\)\.eq\("workspace_id", workspaceId\)/);
    assert.match(src, /eq\("id", missionId\)\.eq\("workspace_id", workspaceId\)/);
  });
});

describe("G0b verify writer", () => {
  it("is a separate isolate that workspace-scopes lookups and ignores body.passed", () => {
    const src = read("functions/verify/index.ts");
    assert.match(src, /from\("verdicts"\)/);
    assert.match(src, /eq\("id", missionId\)[\s\S]{0,80}eq\("workspace_id", workspaceId\)/);
    assert.match(src, /eq\("mission_id", missionId\)[\s\S]{0,80}eq\("workspace_id", workspaceId\)/);
    assert.match(src, /bodyPassed: body\.passed/);
    assert.match(src, /requireMachineCredential/);
    assert.match(src, /isVerdictUniqueConflict/);
    assert.doesNotMatch(src, /verified:\s*true/);
  });
});

describe("G0b answer isolation", () => {
  it("loads and CAS-updates approvals inside the authed workspace", () => {
    const src = read("functions/answer/index.ts");
    assert.match(src, /eq\("id", approvalId\)[\s\S]{0,80}eq\("workspace_id", workspaceId\)/);
    assert.match(src, /eq\("workspace_id", workspaceId\)[\s\S]{0,40}eq\("answered", false\)/);
  });
});
