/**
 * S9 / D4 CODE — two workspaces, no cross-read. Not a live second company.
 *
 * THE LOAD-BEARING ASSERTION (criterion 3) is the last describe in this file:
 * every `.from(<tenant table>)` chain in ALL EIGHT edge handlers, plus
 * `_shared/employee-grant.ts`, must carry its own tenant predicate —
 * `.eq("workspace_id", …)` for a read/update/delete, `workspace_id` in the
 * payload for a write, `.eq("id", …)` on the `workspaces` root.
 *
 * WHAT CHANGED 2026-09-06, and why. The previous version of that assertion
 * watched six hand-written tables in three of the eight handlers, and matched
 * `.eq("workspace_id"` anywhere inside a FIXED 800-CHARACTER window after each
 * `.from(`. Measured against it: thirteen distinct workspace filters were
 * deleted one at a time and the suite stayed 1884/1884 every time. Worse, even
 * a watched table could be vacuous — dropping the filter from the missions
 * dedupe lookup in `workspace/index.ts` stayed green because a neighbouring
 * `scheduled_instructions` update carried an `eq` inside the same window.
 *
 * It now derives the table list from `supabase/migrations/` and parses the
 * actual method chain. See `lib/tenant-boundary-scan.mjs` for both.
 *
 * NOTHING LEAKS TODAY. Every filter is present. What was missing was anything
 * that would notice one being removed.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

import {
  deriveTenantTables,
  resolveTableConstants,
  scanTenantBoundary,
  SCANNED_FILES,
  EXEMPTIONS,
} from "./lib/tenant-boundary-scan.mjs";

const iso = await import(
  pathToFileURL(join(ROOT, "functions/_shared/isolation-assert.ts")).href
);
const vw = await import(
  pathToFileURL(join(ROOT, "functions/_shared/verdict-write.ts")).href
);
const brief = await import(
  pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href
);

const WSA = "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const WSB = "ws-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

/** Derived from the schema, never transcribed here. */
const { tenantTables: TENANT_TABLES } = deriveTenantTables(ROOT);
/** Every file under supabase/functions that holds a tenant query — the eight
 * deployed entry points and the _shared modules — DISCOVERED by
 * lib/tenant-boundary-scan.mjs, not listed (TECH-DEBT T9). */
const HANDLERS = SCANNED_FILES;

/** Attested, not signed — the cloud holds no key. See verdict-write.test.mjs. */
function attestedHead() {
  return {
    schema: "stwin.ledger.head.v1",
    hash: "3f".repeat(32),
    seq: 4,
    chain_length: 4,
    chain_ok: true,
    keyed: true,
    head_hmac: "ab".repeat(32), // unverifiable filler
  };
}

function verifyStep() {
  return {
    seq: 2,
    kind: "verify",
    // `verifier` is required for a step to count as independent evidence.
    // These cases are about workspace scoping, so they use a valid step.
    payload: {
      stwin_type: "VerificationVerdict",
      passed: true,
      verdict: "PASS",
      verifier: "fn://verify",
    },
  };
}

function seed() {
  return {
    missions: [
      { id: "m-a", workspace_id: WSA, goal: "ship A", status: "completed" },
      { id: "m-b", workspace_id: WSB, goal: "ship B", status: "completed" },
    ],
    verdicts: [
      { id: "v-a", workspace_id: WSA, mission_id: "m-a", attempt: 1, passed: true, unbound: false },
      { id: "v-b", workspace_id: WSB, mission_id: "m-b", attempt: 1, passed: true, unbound: false },
    ],
    objectives: [
      { id: "o-a", workspace_id: WSA, statement: "A target", status: "executing" },
      { id: "o-b", workspace_id: WSB, statement: "B target", status: "executing" },
    ],
    policies: [
      { id: "p-a", workspace_id: WSA, kind: "require_target", status: "active", params: {} },
      { id: "p-b", workspace_id: WSB, kind: "require_target", status: "active", params: {} },
    ],
    mission_steps: [
      { id: "s-a", workspace_id: WSA, mission_id: "m-a", seq: 1, kind: "verify" },
      { id: "s-b", workspace_id: WSB, mission_id: "m-b", seq: 1, kind: "verify" },
    ],
    deliberations: [
      { id: "d-a", workspace_id: WSA, decision: "proceed", options: [] },
      { id: "d-b", workspace_id: WSB, decision: "proceed", options: [] },
    ],
  };
}

/** Mirror of workspace os/brief + verify mission lookup. */
function readAs(store, workspaceId) {
  const gate = iso.requireWorkspaceId(workspaceId);
  if (!gate.ok) {
    return { ok: false, ...gate, missions: [], verdicts: [], objectives: [], policies: [], mission_steps: [] };
  }
  const eq = { workspace_id: gate.workspaceId };
  return {
    ok: true,
    workspaceId: gate.workspaceId,
    missions: iso.selectTenant(store.missions, eq),
    verdicts: iso.selectTenant(store.verdicts, eq),
    objectives: iso.selectTenant(store.objectives, eq),
    policies: iso.selectTenant(store.policies, eq),
    mission_steps: iso.selectTenant(store.mission_steps, eq),
    deliberations: iso.selectTenant(store.deliberations, eq),
  };
}

function ids(rows) {
  return rows.map((r) => r.id).sort();
}

describe("isolation-assert — fail closed", () => {
  it("missing workspace_id is denied, never a wildcard", () => {
    for (const empty of [null, undefined, "", "   "]) {
      const gate = iso.requireWorkspaceId(empty);
      assert.equal(gate.ok, false, JSON.stringify(empty));
      assert.equal(gate.reason, "missing_workspace_id");
      assert.equal(gate.status, 400);
      assert.deepEqual(iso.scopedRows([{ id: "x", workspace_id: WSA }], empty), []);
    }
  });

  it("body workspace_id cannot switch the token workspace", () => {
    const cross = iso.rejectCrossWorkspaceBody(WSA, WSB);
    assert.equal(cross.ok, false);
    assert.equal(cross.status, 403);
    assert.equal(cross.reason, "cross_workspace");
    assert.match(cross.error, /does not match token/);

    const same = iso.rejectCrossWorkspaceBody(WSA, WSA);
    assert.equal(same.ok, true);
    assert.equal(same.workspaceId, WSA);

    const omitted = iso.rejectCrossWorkspaceBody(WSA, undefined);
    assert.equal(omitted.ok, true);
  });
});

describe("two workspaces — A cannot read B", () => {
  const store = seed();

  it("workspace A os-read never includes B missions, verdicts, objectives, policies", () => {
    const a = readAs(store, WSA);
    assert.equal(a.ok, true);
    assert.deepEqual(ids(a.missions), ["m-a"]);
    assert.deepEqual(ids(a.verdicts), ["v-a"]);
    assert.deepEqual(ids(a.objectives), ["o-a"]);
    assert.deepEqual(ids(a.policies), ["p-a"]);
    assert.equal(a.missions.some((r) => r.workspace_id === WSB), false);
    assert.equal(iso.rowBelongsToWorkspace(store.missions[1], WSA), false);
    assert.equal(iso.rowBelongsToWorkspace(store.verdicts[1], WSA), false);
    assert.equal(iso.rowBelongsToWorkspace(store.objectives[1], WSA), false);
    assert.equal(iso.rowBelongsToWorkspace(store.policies[1], WSA), false);

    const snap = brief.buildOsBriefSnapshot({
      missions: a.missions,
      verdicts: a.verdicts,
      objectives: a.objectives,
      policies: a.policies,
    });
    const missionIds = (snap.mission_cards || snap.missions || a.missions).map((m) => m.id);
    assert.ok(missionIds.includes("m-a"));
    assert.equal(missionIds.includes("m-b"), false);
    if (Array.isArray(snap.policies)) {
      assert.equal(snap.policies.some((p) => p.id === "p-b"), false);
    }
  });

  it("id lookup for B's mission under A's workspace_id is empty (404 path)", () => {
    const hit = iso.selectTenant(store.missions, { id: "m-b", workspace_id: WSA });
    assert.deepEqual(hit, []);
    const own = iso.selectTenant(store.missions, { id: "m-a", workspace_id: WSA });
    assert.equal(own.length, 1);
    const steps = iso.selectTenant(store.mission_steps, { mission_id: "m-b", workspace_id: WSA });
    assert.deepEqual(steps, []);
    const policy = iso.selectTenant(store.policies, { id: "p-b", workspace_id: WSA });
    assert.deepEqual(policy, []);
    const objective = iso.selectTenant(store.objectives, { id: "o-b", workspace_id: WSA });
    assert.deepEqual(objective, []);
    const verdict = iso.selectTenant(store.verdicts, { mission_id: "m-b", workspace_id: WSA });
    assert.deepEqual(verdict, []);
  });

  it("dropping .eq(workspace_id) would leak B into A — this assertion can fail", () => {
    // Unscoped id lookup (the mutation the source scan forbids).
    const leaked = iso.selectTenant(store.missions, { id: "m-b" });
    assert.equal(leaked.length, 1, "unscoped select must be able to return B");
    assert.equal(leaked[0].workspace_id, WSB);
    const scoped = iso.selectTenant(store.missions, { id: "m-b", workspace_id: WSA });
    assert.equal(scoped.length, 0);
  });
});

describe("verify INSERT is workspace-scoped", () => {
  it("decideVerdictRow refuses missing workspace_id (fail closed)", () => {
    const none = vw.decideVerdictRow({
      workspaceId: "",
      missionId: "m-a",
      attempt: 1,
      head: attestedHead(),
      steps: [verifyStep()],
    });
    assert.equal(none.ok, false);
    assert.equal(none.reason, "missing_ids");
    assert.match(none.error, /workspace_id/);
  });

  it("the written row carries the auth workspace, not a foreign one", () => {
    const out = vw.decideVerdictRow({
      workspaceId: WSA,
      missionId: "m-b",
      attempt: 1,
      head: attestedHead(),
      steps: [verifyStep()],
    });
    assert.equal(out.ok, true);
    assert.equal(out.row.workspace_id, WSA);
    assert.notEqual(out.row.workspace_id, WSB);
  });

  it("verify Edge takes workspace_id from the token, never body.workspace_id", () => {
    const src = read("functions/verify/index.ts");
    assert.match(src, /const workspaceId = String\(workspace\.id \|\| ""\)/);
    assert.match(src, /if \(!workspaceId\) return json\(\{ error: "workspace required" \}, 400\)/);
    assert.doesNotMatch(src, /body\.workspace_id/);
    assert.match(src, /insert\(decision\.row\)/);
    assert.match(
      src,
      /\.from\("missions"\)[\s\S]{0,220}\.eq\("workspace_id", workspaceId\)/,
    );
    assert.match(
      src,
      /\.from\("verdicts"\)[\s\S]{0,220}\.eq\("workspace_id", workspaceId\)/,
    );
  });
});

describe("tenant queries across the whole edge surface are workspace-scoped", () => {
  const scan = scanTenantBoundary({
    root: ROOT,
    files: HANDLERS,
    tenantTables: TENANT_TABLES,
    read,
    constants: resolveTableConstants(ROOT),
  });

  it("every tenant chain in all eight handlers carries its own workspace predicate", () => {
    /* The single input that makes this stop being a check would be an empty
     * chain list, so it is asserted first and by a floor that is far below
     * today's count but far above zero. Measured 2026-09-06: 252 chains. */
    let counted = 0;
    for (const cell of scan.cells.values()) counted += cell.count;
    assert.ok(
      counted >= 200,
      `HARNESS: the scan found only ${counted} tenant chains — it has stopped parsing, not started passing`,
    );

    const misses = scan.misses.map(
      (m) => `${m.file}:${m.line} ${m.table} ${m.op} [${m.how}]\n    ${m.text}`,
    );
    assert.deepEqual(misses, [], `\n${misses.join("\n")}\n`);
  });

  it("a table named by an expression is held to the same predicate", () => {
    /* `sr.from(op.table)` and `sr.from(subject.table)` decide their table at
     * runtime. They are not waved through — classifyDynamicChain requires the
     * workspace filter anyway — and they are listed here so the blind spot
     * stays visible instead of becoming a silent pass. */
    const unresolved = scan.dynamic.filter((d) => !d.expr.includes("->"));
    for (const d of unresolved) {
      assert.ok(d.file && d.line, `${d.file}:${d.line}`);
    }
    // Every one of them is already covered by the misses assertion above; this
    // records what they are.
    assert.ok(unresolved.length <= 4, unresolved.map((d) => `${d.file}:${d.line} ${d.expr}`).join("\n"));
  });

  it("no exemption is dead, and none is a wildcard", () => {
    /* An exemption that matches nothing is a hole waiting for a query to fall
     * into it, and an exemption nobody can see the reason for is worse than
     * the missing filter. Both are refused here. */
    assert.deepEqual(scan.deadExemptions, [], scan.deadExemptions.join("\n"));
    for (const e of EXEMPTIONS) {
      assert.ok(e.chain.includes(".from("), `${e.file} ${e.table}: chain must be a real chain`);
      assert.ok(
        read(e.file).replace(/\s+/g, " ").includes(e.chain),
        `${e.file} ${e.table}: the exempted chain is not in that file verbatim`,
      );
      assert.ok(e.why.length > 60, `${e.file} ${e.table}: an exemption needs a written reason`);
    }
  });

  it("stripe-webhook — the one endpoint with no user auth — is in the scan", () => {
    /* It writes `workspaces.plan` on a request authenticated only by a Stripe
     * signature, and it appeared in no isolation enumeration before today. */
    assert.ok(HANDLERS.includes("functions/stripe-webhook/index.ts"));
    const src = read("functions/stripe-webhook/index.ts");
    assert.ok(scan.cells.has("functions/stripe-webhook/index.ts workspaces"));
    assert.match(src, /\.from\("workspaces"\)\s*\.select\("\*"\)\s*\.eq\("id", workspaceId\)/);
    assert.match(src, /\.from\("workspaces"\)\s*\.update\(patch\)\s*\.eq\("id", workspaceId\)/);
  });

  it("workspace os/brief loads the four collections with workspace_id eq", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /body\.workspace_id && String\(body\.workspace_id\) !== workspaceId/);
    assert.match(src, /workspace_id does not match token/);
    for (const table of ["missions", "verdicts", "objectives", "policies"]) {
      const os = [...src.matchAll(new RegExp(`from\\("${table}"\\)[\\s\\S]{0,280}eq\\("workspace_id", workspaceId\\)`, "g"))];
      assert.ok(os.length >= 1, `${table} os/brief lookup must .eq workspace_id`);
    }
  });

  it("retire_policy cannot load or update another workspace's policy", () => {
    const src = read("functions/workspace/index.ts");
    const retire = src.slice(src.indexOf('action === "retire_policy"'));
    assert.match(retire, /\.from\("policies"\)[\s\S]{0,200}\.eq\("id", policyId\)[\s\S]{0,80}\.eq\("workspace_id", workspaceId\)/);
    assert.match(retire, /\.eq\("id", policyId\)\.eq\("workspace_id", workspaceId\)\.select/);
  });
});
