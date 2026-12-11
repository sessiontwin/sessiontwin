/**
 * D4 named substitute: D4-ISOLATION-REPLAY
 *
 * Repeatable two-workspace isolation replay. Not a 4-hour night. Not D4 LIVE.
 * Not the B3 qualifying night. Buyer-pack isolation_live stays false.
 *
 * Each tick appends a pair of tenant rows (A and B) and re-reads through
 * isolation-assert helpers. The file goes red if any query returns a row
 * from the other workspace — the same failure a dropped .eq("workspace_id")
 * would produce. No live JWT tenants.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BUYER_PACK_CLAIMS } from "../scripts/export-buyer-pack.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const iso = await import(
  pathToFileURL(join(ROOT, "functions/_shared/isolation-assert.ts")).href
);

export const SUBSTITUTE_NAME = "D4-ISOLATION-REPLAY";
export const REPLAY_N = 32;

const WSA = "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const WSB = "ws-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

function emptyStore() {
  return {
    missions: [],
    verdicts: [],
    objectives: [],
    policies: [],
    mission_steps: [],
    deliberations: [],
  };
}

function appendTick(store, i) {
  store.missions.push(
    { id: `m-a-${i}`, workspace_id: WSA, goal: `A ${i}`, status: "completed" },
    { id: `m-b-${i}`, workspace_id: WSB, goal: `B ${i}`, status: "completed" },
  );
  store.verdicts.push(
    { id: `v-a-${i}`, workspace_id: WSA, mission_id: `m-a-${i}`, attempt: 1 },
    { id: `v-b-${i}`, workspace_id: WSB, mission_id: `m-b-${i}`, attempt: 1 },
  );
  store.objectives.push(
    { id: `o-a-${i}`, workspace_id: WSA, statement: `A target ${i}`, status: "executing" },
    { id: `o-b-${i}`, workspace_id: WSB, statement: `B target ${i}`, status: "executing" },
  );
  store.policies.push(
    { id: `p-a-${i}`, workspace_id: WSA, kind: "require_target", status: "active" },
    { id: `p-b-${i}`, workspace_id: WSB, kind: "require_target", status: "active" },
  );
  store.mission_steps.push(
    { id: `s-a-${i}`, workspace_id: WSA, mission_id: `m-a-${i}`, seq: i },
    { id: `s-b-${i}`, workspace_id: WSB, mission_id: `m-b-${i}`, seq: i },
  );
  store.deliberations.push(
    { id: `d-a-${i}`, workspace_id: WSA, decision: "proceed", options: [] },
    { id: `d-b-${i}`, workspace_id: WSB, decision: "proceed", options: [] },
  );
}

/** Any returned row whose workspace_id is not the reader is a cross-read. */
function crossReads(store, readerWs, otherWs) {
  const leaks = [];
  for (const table of iso.TENANT_TABLES) {
    const rows = iso.scopedRows(store[table], readerWs);
    for (const row of rows) {
      const foreign =
        String(row.workspace_id ?? "") === otherWs ||
        !iso.rowBelongsToWorkspace(row, readerWs);
      if (foreign) {
        leaks.push({
          table,
          reader: readerWs,
          id: row.id,
          workspace_id: row.workspace_id,
        });
      }
    }
  }
  return leaks;
}

function foreignIdLookups(store, tick) {
  const leaks = [];
  const probes = [
    ["missions", { id: `m-b-${tick}` }],
    ["verdicts", { id: `v-b-${tick}` }],
    ["objectives", { id: `o-b-${tick}` }],
    ["policies", { id: `p-b-${tick}` }],
    ["mission_steps", { mission_id: `m-b-${tick}` }],
  ];
  for (const [table, filter] of probes) {
    const hit = iso.selectTenant(store[table], { ...filter, workspace_id: WSA });
    if (hit.length > 0) {
      leaks.push({ table, filter, got: hit.map((r) => r.id) });
    }
  }
  return leaks;
}

describe(`${SUBSTITUTE_NAME} — named substitute, not a 4h night`, () => {
  it("buyer pack isolation_live stays false (this substitute does not flip it)", () => {
    assert.equal(BUYER_PACK_CLAIMS.isolation_live, false);
  });

  it(`${REPLAY_N} ticks: A never reads B, B never reads A`, () => {
    const store = emptyStore();
    const leaks = [];

    for (let i = 0; i < REPLAY_N; i++) {
      appendTick(store, i);

      leaks.push(...crossReads(store, WSA, WSB));
      leaks.push(...crossReads(store, WSB, WSA));
      leaks.push(...foreignIdLookups(store, i));

      const aMissions = iso.scopedRows(store.missions, WSA);
      const bMissions = iso.scopedRows(store.missions, WSB);
      assert.equal(aMissions.length, i + 1, `tick ${i}: A mission count`);
      assert.equal(bMissions.length, i + 1, `tick ${i}: B mission count`);
      assert.equal(
        aMissions.some((r) => r.workspace_id === WSB),
        false,
        `tick ${i}: A scopedRows leaked B`,
      );
      assert.equal(
        bMissions.some((r) => r.workspace_id === WSA),
        false,
        `tick ${i}: B scopedRows leaked A`,
      );
    }

    assert.deepEqual(leaks, [], JSON.stringify(leaks));
    assert.equal(iso.scopedRows(store.missions, "").length, 0);
    assert.equal(iso.requireWorkspaceId("").ok, false);
  });

  it("would fail if workspace_id filters dropped — unscoped select returns the other workspace", () => {
    const store = emptyStore();
    appendTick(store, 0);

    const leaked = iso.selectTenant(store.missions, { id: "m-b-0" });
    assert.equal(leaked.length, 1, "unscoped id lookup must be able to return B");
    assert.equal(leaked[0].workspace_id, WSB);

    const scoped = iso.selectTenant(store.missions, { id: "m-b-0", workspace_id: WSA });
    assert.equal(scoped.length, 0, "scoped id lookup must not return B to A");

    const unscopedAll = iso.selectTenant(store.verdicts, {});
    assert.ok(
      unscopedAll.some((r) => r.workspace_id === WSB),
      "dropped filter on verdicts would pass a cross-read",
    );
    const scopedVerdicts = iso.selectTenant(store.verdicts, { workspace_id: WSA });
    assert.equal(scopedVerdicts.some((r) => r.workspace_id === WSB), false);
  });
});
