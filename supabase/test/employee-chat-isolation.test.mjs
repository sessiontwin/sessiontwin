/**
 * S9 leftover — employee-chat must not load-by-id then post-filter.
 *
 * Fail closed: every `.from(<tenant table>)` chain in `_shared/employee-chat.ts`
 * applies `.eq("workspace_id", …)` before it returns, and every insert names
 * `workspace_id` in the row it writes. Dropping either turns this file red.
 *
 * REWRITTEN 2026-09-06. The tables were a hand-written five and the scan was a
 * FIXED 800-CHARACTER window after each `.from(` — plus, for inserts, 500
 * characters BEFORE it. Both credit a neighbouring statement's filter to this
 * query. It now shares `lib/tenant-boundary-scan.mjs` with
 * `isolation-cross-workspace.test.mjs`: the table list is derived from
 * `supabase/migrations/` and the chain is parsed to its real end, so this file
 * also grows on its own when a new tenant table is queried here.
 *
 * NOTHING LEAKS TODAY — every filter is present. What this watches for is one
 * being removed.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = "functions/_shared/employee-chat.ts";
const src = readFileSync(join(ROOT, SRC), "utf8");

const iso = await import(
  pathToFileURL(join(ROOT, "functions/_shared/isolation-assert.ts")).href
);
const chat = await import(
  pathToFileURL(join(ROOT, SRC)).href
);

const {
  deriveTenantTables,
  resolveTableConstants,
  scanTenantBoundary,
} = await import("./lib/tenant-boundary-scan.mjs");

const WSA = "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const WSB = "ws-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

/**
 * Derived from the schema, not transcribed. `employee-chat.ts` queries five of
 * these today; if it ever queries a sixth, the scan picks it up with no edit
 * here — which is exactly what a hand-written list could not do.
 */
const { tenantTables: TENANT_TABLES } = deriveTenantTables(ROOT);

/** The five it queries today, asserted so the scan cannot go vacuous. */
const MUST_BE_QUERIED = [
  "agents",
  "employee_chat_messages",
  "missions",
  "objectives",
  "approvals",
];

function seed() {
  return {
    agents: [
      { id: "ag-a", workspace_id: WSA, display_name: "A", status: "active" },
      { id: "ag-b", workspace_id: WSB, display_name: "B", status: "active" },
    ],
    missions: [
      { id: "m-a", workspace_id: WSA, agent_id: "ag-a", status: "queued" },
      { id: "m-b", workspace_id: WSB, agent_id: "ag-b", status: "queued" },
    ],
    objectives: [
      { id: "o-a", workspace_id: WSA, statement: "A" },
      { id: "o-b", workspace_id: WSB, statement: "B" },
    ],
    approvals: [
      { id: "ap-a", workspace_id: WSA, answered: false },
      { id: "ap-b", workspace_id: WSB, answered: false },
    ],
    employee_chat_messages: [
      { id: "c-a", workspace_id: WSA, agent_id: "ag-a" },
      { id: "c-b", workspace_id: WSB, agent_id: "ag-b" },
    ],
  };
}

/** Records every filter. Rows match only the eqs that were actually applied. */
function mockSr(store) {
  const queries = [];
  return {
    queries,
    from(table) {
      const q = { table, filters: {}, op: "select", row: null };
      const finish = (single) => {
        queries.push(q);
        const rows = iso.selectTenant(store[table] || [], q.filters);
        if (single) return Promise.resolve({ data: rows[0] || null, error: null });
        return Promise.resolve({ data: rows, error: null });
      };
      const chain = {
        select() {
          q.op = q.op === "delete" ? "delete" : "select";
          return chain;
        },
        insert(row) {
          q.op = "insert";
          q.row = row;
          return chain;
        },
        delete() {
          q.op = "delete";
          return chain;
        },
        eq(col, val) {
          q.filters[col] = val;
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        maybeSingle() {
          return finish(true);
        },
        then(resolve, reject) {
          return finish(false).then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

describe("employee-chat lookups are workspace-scoped", () => {
  const scan = scanTenantBoundary({
    root: ROOT,
    files: [SRC],
    tenantTables: TENANT_TABLES,
    read: () => src,
    constants: resolveTableConstants(ROOT),
  });

  it("every tenant chain in employee-chat.ts carries its own workspace predicate", () => {
    /* The input that would make this stop being a check is an empty chain
     * list — a parser that found nothing reports nothing. Named tables first,
     * then a floor, then the misses. */
    const seen = new Set([...scan.cells.keys()].map((k) => k.split(" ")[1]));
    for (const table of MUST_BE_QUERIED) {
      assert.ok(seen.has(table), `HARNESS: ${table} is no longer queried here — the scan lost it`);
    }
    let counted = 0;
    for (const cell of scan.cells.values()) counted += cell.count;
    assert.ok(counted >= 9, `HARNESS: only ${counted} chains parsed`);

    const misses = scan.misses.map(
      (m) => `${m.file}:${m.line} ${m.table} ${m.op} [${m.how}]\n    ${m.text}`,
    );
    assert.deepEqual(misses, [], `\n${misses.join("\n")}\n`);
    assert.deepEqual(scan.deadExemptions, [], "no chain here needs an exemption");
    assert.deepEqual(scan.dynamic, [], "no table here is named by an expression");
  });

  it("does not load-by-id then post-filter workspace_id", () => {
    assert.doesNotMatch(
      src,
      /\.eq\(\s*["']id["'][\s\S]{0,120}maybeSingle\(\)[\s\S]{0,80}workspace_id\s*!==/,
    );
    assert.doesNotMatch(
      src,
      /\.eq\(\s*["']id["'][\s\S]{0,120}maybeSingle\(\)[\s\S]{0,120}String\(\w+\.workspace_id\)\s*!==/,
    );
  });
});

describe("two workspaces — chat cannot read B under A", () => {
  const store = seed();

  it("id lookup for B under A's workspace_id is empty", () => {
    assert.deepEqual(iso.selectTenant(store.agents, { id: "ag-b", workspace_id: WSA }), []);
    assert.deepEqual(iso.selectTenant(store.missions, { id: "m-b", workspace_id: WSA }), []);
    assert.deepEqual(iso.selectTenant(store.objectives, { id: "o-b", workspace_id: WSA }), []);
    assert.deepEqual(iso.selectTenant(store.approvals, { id: "ap-b", workspace_id: WSA }), []);
    assert.deepEqual(
      iso.selectTenant(store.employee_chat_messages, { id: "c-b", workspace_id: WSA }),
      [],
    );
  });

  it("dropping .eq(workspace_id) would leak B into A — this assertion can fail", () => {
    const leaked = iso.selectTenant(store.agents, { id: "ag-b" });
    assert.equal(leaked.length, 1, "unscoped select must be able to return B");
    assert.equal(leaked[0].workspace_id, WSB);
    const scoped = iso.selectTenant(store.agents, { id: "ag-b", workspace_id: WSA });
    assert.equal(scoped.length, 0);
  });

  it("resolveWorkspaceAgent 404s B's agent under A and applied workspace_id", async () => {
    const sr = mockSr(store);
    const out = await chat.resolveWorkspaceAgent(sr, WSA, "ag-b");
    assert.equal(out.ok, false);
    assert.equal(out.status, 404);
    const agentQ = sr.queries.find((q) => q.table === "agents");
    assert.ok(agentQ, "agents lookup must run");
    assert.equal(agentQ.filters.workspace_id, WSA);
    assert.equal(agentQ.filters.id, "ag-b");
  });

  it("verifyChatEffect 404s B's mission / objective / approval under A", async () => {
    for (const [effect, table, id] of [
      [{ mission_id: "m-b" }, "missions", "m-b"],
      [{ objective_id: "o-b" }, "objectives", "o-b"],
      [{ approval_id: "ap-b" }, "approvals", "ap-b"],
    ]) {
      const sr = mockSr(store);
      const out = await chat.verifyChatEffect(sr, WSA, "ag-a", effect);
      assert.equal(out.ok, false, table);
      assert.equal(out.status, 404, table);
      const q = sr.queries.find((row) => row.table === table);
      assert.ok(q, `${table} lookup must run`);
      assert.equal(q.filters.workspace_id, WSA, `${table} must eq workspace_id`);
      assert.equal(q.filters.id, id);
    }
  });

  it("own-workspace agent and mission still resolve", async () => {
    const sr = mockSr(store);
    const agent = await chat.resolveWorkspaceAgent(sr, WSA, "ag-a");
    assert.equal(agent.ok, true);
    assert.equal(agent.agent.id, "ag-a");

    const mission = await chat.verifyChatEffect(sr, WSA, "ag-a", { mission_id: "m-a" });
    assert.equal(mission.ok, true);
    assert.equal(mission.status, "queued");
  });
});
