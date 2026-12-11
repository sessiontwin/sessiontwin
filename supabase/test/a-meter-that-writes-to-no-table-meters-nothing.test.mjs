/**
 * A METER THAT WRITES TO NO TABLE METERS NOTHING.
 *
 * `_shared/model-lane-meter.ts` is the writer for every LLM call this plane
 * makes and `workspace/index.ts`'s `model_lane_usage` is its reader. The
 * writer's header claimed "the migration is written and NOT applied".
 * Measured 2026-09-17 on HEAD 4835e35 (and, independently, 2026-09-06 by the
 * migration that ends it):
 *
 *     grep -rl model_lane_calls supabase/migrations/   → (nothing)
 *
 * No migration had ever named the table. Every `recordModelLaneCall` on every
 * deployment resolved to `meter_relation_missing`, and the founder's one
 * spend question had no number behind it. The meter was honest about failing;
 * nothing was red about the failure being permanent.
 *
 * This file is the grade for the migration that ends it
 * (`20260906120000_the_meter_that_was_written_before_it_had_a_table.sql`). A
 * second migration for the same table was written on 2026-09-17 on a branch
 * cut before that one landed, and was deleted in the merge — same twelve
 * columns, and the one that stays carries the CHECK ranges. This file does
 * not read the writer's row shape off the migration and call that agreement
 * — it EXECUTES `modelLaneCallRow` and `recordModelLaneCall` against a client
 * whose only knowledge of the schema is the column list parsed out of the
 * migration text, and it refuses in both directions:
 *
 *   · a key the writer emits that the migration has no column for is a 42703
 *     on every insert (the meter would say `meter_write_failed`);
 *   · a column the migration declares that the writer never fills is a NULL
 *     nobody can distinguish from NOT_MEASURED.
 *
 * MUTATION PROOF (done while writing this): delete the migration file and
 * `the writer's row lands — recorded, not meter_relation_missing` goes red
 * because the schema-aware client answers 42P01 for a table no migration
 * creates, exactly as the live database did until this migration is pushed.
 *
 * The deny-all policies are asserted here by TEXT only — they are executed
 * for real by `scripts/migrations-apply-check.sh`, which applies this file to
 * a throwaway cluster and proves tenancy by asking the database. This file's
 * job is the writer/schema agreement, which no SQL can prove because the
 * writer is TypeScript. (The 2026-09-17 migration also carried the
 * 20260901113000 append-only trigger; the 2026-09-06 one that stays does
 * not, and its header says what it deliberately leaves out. Whether the
 * meter should be append-only is that migration's author's decision, not
 * this test's — so nothing here asserts a trigger.)
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = join(SUPA, "migrations");

const meter = await import(
  pathToFileURL(join(SUPA, "functions/_shared/model-lane-meter.ts")).href
);
const lane = await import(
  pathToFileURL(join(SUPA, "functions/_shared/model-lane.ts")).href
);
const iso = await import(
  pathToFileURL(join(SUPA, "functions/_shared/isolation-assert.ts")).href
);

const TABLE = meter.MODEL_LANE_CALLS_TABLE;

/**
 * Every `create table … public.<name> (` block across every migration, in
 * filename order, with the column names declared inside it. A column is a
 * line inside the parentheses that starts with an identifier and is not a
 * table constraint. Comments and CHECK bodies are stripped first so a
 * `check (…)` spanning lines cannot masquerade as a column.
 */
function tablesFromMigrations() {
  const tables = new Map();
  for (const name of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    const src = readFileSync(join(MIGRATIONS, name), "utf8").replace(/--[^\n]*/g, "");
    const re = /create table(?: if not exists)? public\.([a-z_]+)\s*\(/g;
    let m;
    while ((m = re.exec(src))) {
      // Walk to the matching close paren of the column list.
      let depth = 1;
      let i = re.lastIndex;
      for (; i < src.length && depth > 0; i++) {
        if (src[i] === "(") depth++;
        else if (src[i] === ")") depth--;
      }
      const body = src.slice(re.lastIndex, i - 1);
      // Split on top-level commas only.
      const cols = [];
      let level = 0;
      let cur = "";
      for (const ch of body) {
        if (ch === "(") level++;
        if (ch === ")") level--;
        if (ch === "," && level === 0) { cols.push(cur); cur = ""; } else cur += ch;
      }
      cols.push(cur);
      const names = cols
        .map((c) => c.trim().match(/^([a-z_]+)\b/)?.[1])
        .filter((n) => n && !["constraint", "primary", "unique", "check", "foreign"].includes(n));
      tables.set(m[1], { migration: name, columns: new Set(names) });
    }
  }
  return tables;
}

const TABLES = tablesFromMigrations();

/**
 * A client that knows ONLY what the migrations declare. A table no migration
 * creates answers 42P01 — the same SQLSTATE the live database returned for
 * `model_lane_calls` until 2026-09-17. A key with no column answers 42703.
 * Nothing else is simulated.
 */
function schemaAwareClient() {
  const inserted = [];
  return {
    inserted,
    from(table) {
      return {
        insert(row) {
          const t = TABLES.get(table);
          if (!t) {
            return Promise.resolve({
              data: null,
              error: { code: "42P01", message: `relation "public.${table}" does not exist` },
            });
          }
          for (const key of Object.keys(row)) {
            if (!t.columns.has(key)) {
              return Promise.resolve({
                data: null,
                error: { code: "42703", message: `column "${key}" of relation "${table}" does not exist` },
              });
            }
          }
          inserted.push({ table, row });
          return Promise.resolve({ data: [row], error: null });
        },
      };
    },
  };
}

const WS = "8a8a8a8a-0000-4000-8000-000000000001";

function okMeter() {
  return {
    outcome: "ok",
    model_requested: "claude-haiku-4-5",
    model_served: "claude-haiku-4-5-20251001",
    max_tokens: 8,
    http_status: 200,
    input_tokens: 412,
    output_tokens: 3,
    stop_reason: "end_turn",
    wall_ms: 913,
  };
}

describe("the migration exists and names the table the writer names", () => {
  it("some migration creates public.model_lane_calls — until 2026-09-17 none did", () => {
    const t = TABLES.get(TABLE);
    assert.ok(t, `no migration in supabase/migrations/ creates public.${TABLE}; the meter reports `
      + "meter_relation_missing on every call and the founder's spend question has no number");
  });

  it("the harness can tell a created table from an uncreated one", () => {
    assert.ok(TABLES.has("missions"), "HARNESS: the parser found no `missions` table");
    assert.equal(TABLES.has(["no", "such", "relation"].join("_")), false);
  });
});

describe("the writer's row and the migration's columns agree, executed not read", () => {
  it("every key modelLaneCallRow emits is a column, and every non-key column is id/created_at", () => {
    const row = meter.modelLaneCallRow({ workspaceId: WS, use: "routing", meter: okMeter(), decision: "accepted" });
    assert.ok(row, "HARNESS: modelLaneCallRow refused a well-formed meter");
    const t = TABLES.get(TABLE);
    assert.ok(t);
    const missing = Object.keys(row).filter((k) => !t.columns.has(k));
    assert.deepEqual(missing, [], `the writer emits keys the migration has no column for: ${missing.join(", ")}`);
    const unfilled = [...t.columns].filter((c) => !(c in row) && !["id", "created_at"].includes(c));
    assert.deepEqual(unfilled, [], `the migration declares columns the writer never fills: ${unfilled.join(", ")}`);
  });

  it("the writer's row lands — recorded, not meter_relation_missing", async () => {
    const sr = schemaAwareClient();
    const out = await meter.recordModelLaneCall(sr, {
      workspaceId: WS, use: "routing", meter: okMeter(), decision: "accepted",
    });
    assert.deepEqual(out, { metered: true, meter_status: "recorded" });
    assert.equal(sr.inserted.length, 1);
    assert.equal(sr.inserted[0].table, TABLE);
    assert.equal(sr.inserted[0].row.workspace_id, WS, "the tenant key is on the row");
  });

  it("a call that spent and carried no usage lands with NULL tokens, never 0", async () => {
    const sr = schemaAwareClient();
    const m = { ...okMeter(), outcome: "timed_out", http_status: null, input_tokens: null, output_tokens: null, model_served: null, stop_reason: null };
    const out = await meter.recordModelLaneCall(sr, { workspaceId: WS, use: "language", meter: m });
    assert.equal(out.meter_status, "recorded");
    const row = sr.inserted[0].row;
    assert.equal(row.input_tokens, null);
    assert.equal(row.output_tokens, null);
    assert.equal(row.decision, null);
    assert.notEqual(row.input_tokens, 0);
  });

  it("and the harness still refuses a table nobody created (so the pass above is a pass)", async () => {
    const sr = schemaAwareClient();
    const { error } = await sr.from("a_table_no_migration_creates").insert({ workspace_id: WS });
    assert.equal(error?.code, "42P01");
    assert.equal(meter.isMissingModelLaneCallsRelation(error), true);
  });
});

describe("the CHECK vocabularies are the writer's, not a hand copy", () => {
  const src = readFileSync(join(MIGRATIONS, TABLES.get(TABLE)?.migration || ""), "utf8");

  it("lane_use is closed over exactly MODEL_LANE_USES", () => {
    const m = src.match(/lane_use text not null\s*check \(lane_use in \(([^)]*)\)\)/);
    assert.ok(m, "lane_use has no CHECK");
    const words = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    assert.deepEqual(words, [...meter.MODEL_LANE_USES].sort());
  });

  it("outcome is closed over exactly MODEL_LANE_OUTCOMES", () => {
    const m = src.match(/outcome text not null\s*check \(outcome in \(([^)]*)\)\)/);
    assert.ok(m, "outcome has no CHECK");
    const words = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    assert.deepEqual(words, [...lane.MODEL_LANE_OUTCOMES].sort());
  });

  it("decision is closed over exactly MODEL_LANE_DECISIONS and admits NULL", () => {
    const m = src.match(/decision text\s*check \(decision is null or decision in \(([^)]*)\)\)/);
    assert.ok(m, "decision has no nullable CHECK");
    const words = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    assert.deepEqual(words, [...meter.MODEL_LANE_DECISIONS].sort());
  });

  it("there is no dollar column — cost_usd stays NOT_MEASURED by name", () => {
    assert.doesNotMatch(src.replace(/--[^\n]*/g, ""), /cost_usd\s+numeric/);
    const summary = meter.summarizeModelLaneCalls([]);
    assert.ok(summary.not_measured.includes("cost_usd"));
  });
});

describe("deny-all, and on the tenant list", () => {
  const src = readFileSync(join(MIGRATIONS, TABLES.get(TABLE)?.migration || ""), "utf8");

  it("RLS is enabled and both browser roles are denied using (false) with check (false)", () => {
    assert.match(src, /alter table public\.model_lane_calls enable row level security/);
    assert.match(src, /create policy model_lane_calls_anon_deny on public\.model_lane_calls\s+for all to anon using \(false\) with check \(false\)/);
    assert.match(src, /create policy model_lane_calls_authenticated_deny on public\.model_lane_calls\s+for all to authenticated using \(false\) with check \(false\)/);
  });

  it("is on TENANT_TABLES, so the workspace-scoping scan looks at it", () => {
    assert.ok(iso.TENANT_TABLES.includes(TABLE), `${TABLE} is not in isolation-assert.ts TENANT_TABLES`);
  });

  it("the reader in workspace scopes by workspace_id (the tenant boundary is TypeScript)", () => {
    const ws = readFileSync(join(SUPA, "functions/workspace/index.ts"), "utf8");
    assert.match(ws, /\.from\(MODEL_LANE_CALLS_TABLE\)[\s\S]{0,200}\.eq\("workspace_id", workspaceId\)/);
  });

  it("until the migration is pushed, the reader says measured:false under model_lane_meter_absent — never zeros", () => {
    /* The refusal this file's migration ends. Named here so the enumerator
     * (`every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs`) has a
     * test asserting the shape: `ok: true` (the call worked), `measured:
     * false` (there is no number), a reason a caller can act on. A caller
     * handed `{ calls: 0 }` here would render "0 calls" for a lane that has
     * been armed all week. */
    const ws = readFileSync(join(SUPA, "functions/workspace/index.ts"), "utf8");
    const at = ws.indexOf('reason: "model_lane_meter_absent"');
    assert.ok(at > 0, "the reader no longer names its absent-table refusal");
    const window = ws.slice(at - 300, at + 200);
    assert.match(window, /isMissingModelLaneCallsRelation\(usageErr\)/);
    assert.match(window, /measured:\s*false/);
    assert.doesNotMatch(window, /calls:\s*0/);
    assert.match(window, /has not been created on this deployment yet/);
  });
});
