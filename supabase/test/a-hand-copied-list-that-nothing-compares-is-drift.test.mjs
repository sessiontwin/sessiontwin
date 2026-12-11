/**
 * THE THREE HAND COPIES THIS CHANGE CREATED, AND THE COMPARISONS THAT MAKE
 * THEM SAFE.
 *
 * Deno Edge cannot import from `src/`, and PostgreSQL cannot import from
 * either. So three lists now exist in two places each:
 *
 *   GRADED_DEPARTMENTS      (Edge)  ↔  KNOWN_DEPARTMENTS      (src/lib)
 *   TWIN_DELTA_KINDS        (Edge)  ↔  on_delta CHECK         (migration)
 *   modelLaneCallRow keys   (Edge)  ↔  model_lane_calls columns (migration)
 *
 * A copy nothing compares is drift waiting to happen — and the failure mode is
 * not noisy. A department that gained a grader but not a line in the Edge copy
 * simply never gets proposed work, silently, for as long as nobody looks. A
 * meter column the writer produces and the table lacks fails EVERY insert with
 * 42703, which the writer's relation-missing branch does not match, so the
 * meter reports `meter_write_failed` for ever and it reads like a network
 * problem rather than a schema one.
 *
 * `isolation-assert.ts` already carries this shape for tenant tables and says
 * so in its own header. These are the same bridge for the three new lists.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");            // sessiontwin/supabase
const APP = join(ROOT, "..");             // sessiontwin

const subs = await import(pathToFileURL(join(ROOT, "functions/_shared/department-subscriptions.ts")).href);
const fold = await import(pathToFileURL(join(ROOT, "functions/_shared/twin-fold.ts")).href);
const meter = await import(pathToFileURL(join(ROOT, "functions/_shared/model-lane-meter.ts")).href);
const standard = await import(pathToFileURL(join(APP, "src/lib/department-standard.js")).href);

const migration = (name) => readFileSync(join(ROOT, "migrations", name), "utf8");

describe("graded departments ↔ the grader that grades them", () => {
  it("the Edge copy equals src/lib/department-standard.js KNOWN_DEPARTMENTS", () => {
    const edge = [...subs.GRADED_DEPARTMENTS].sort();
    const client = [...standard.KNOWN_DEPARTMENTS].sort();
    assert.deepEqual(
      edge,
      client,
      `the Edge would ${edge.length > client.length ? "propose work nothing can grade" : "refuse work a grader exists for"}`,
    );
  });

  it("every graded department really has ROLES knowledge behind it", () => {
    for (const d of subs.GRADED_DEPARTMENTS) {
      assert.doesNotThrow(() => standard.roleFor?.(d) ?? standard.ROLES?.[d], `${d} has no role knowledge`);
      assert.ok(standard.ROLES?.[d], `${d} names no ROLES entry — a graded department with no grader`);
    }
  });
});

describe("delta kinds ↔ the CHECK that stores them", () => {
  const sql = migration("20260906122000_a_follow_up_nobody_approved_is_not_a_mission.sql");

  it("every delta the fold can emit is accepted by the on_delta CHECK", () => {
    for (const kind of fold.TWIN_DELTA_KINDS) {
      assert.ok(
        sql.includes(`'${kind}'`),
        `${kind} is emitted by diffTwin and refused by the database — the row could never be written`,
      );
    }
  });

  it("the CHECK accepts nothing the fold cannot emit", () => {
    const block = sql.slice(sql.indexOf("check (on_delta in ("), sql.indexOf("-- Which department is asked"));
    const listed = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    assert.ok(listed.length > 0, "the CHECK list must be findable");
    for (const word of listed) {
      assert.ok(
        fold.TWIN_DELTA_KINDS.includes(word),
        `the database accepts '${word}' and diffTwin never emits it — a subscription on it could never fire and would never say why`,
      );
    }
    assert.deepEqual([...listed].sort(), [...fold.TWIN_DELTA_KINDS].sort());
  });
});

describe("the meter's row ↔ the table it is inserted into", () => {
  const sql = migration("20260906120000_the_meter_that_was_written_before_it_had_a_table.sql");

  /* The writer is PURE, so the exact key set can be read by executing it. */
  const row = meter.modelLaneCallRow({
    workspaceId: "w1",
    use: "routing",
    decision: "accepted",
    meter: {
      outcome: "ok",
      model_requested: "claude-haiku-4-5",
      model_served: "claude-haiku-4-5",
      max_tokens: 8,
      http_status: 200,
      input_tokens: 10,
      output_tokens: 2,
      stop_reason: "end_turn",
      wall_ms: 120,
    },
  });

  it("the writer produces a row at all — if this is null the rest measures nothing", () => {
    assert.ok(row, "modelLaneCallRow returned null; the fixture no longer matches the writer's contract");
  });

  it("EVERY COLUMN THE WRITER PRODUCES EXISTS IN THE TABLE", () => {
    for (const key of Object.keys(row)) {
      assert.ok(
        new RegExp(`^\\s*${key}\\s`, "m").test(sql),
        `the writer sends '${key}' and the table has no such column — every insert would fail 42703, `
          + "which the writer's relation-missing branch does not match",
      );
    }
  });

  it("the table declares no column the writer never fills", () => {
    const body = sql.slice(sql.indexOf("create table if not exists public.model_lane_calls ("), sql.indexOf("create index"));
    const columns = [...body.matchAll(/^\s{2}([a-z_]+)\s+(uuid|text|integer|timestamptz)/gm)].map((m) => m[1]);
    const written = new Set([...Object.keys(row), "id", "created_at"]);
    for (const c of columns) {
      assert.ok(written.has(c), `the table has '${c}' and nothing writes it — a column that is always null measures nothing`);
    }
  });

  it("THERE IS NO cost_usd COLUMN — tokens x a list price nobody looked up is §38 fiction", () => {
    /* The TABLE BODY, not the file: the header explains at length why this
     * column is absent, and a naive grep for the name finds that explanation
     * and calls it a column. A check that its own documentation can defeat is
     * a check that ceases to exist the day someone writes it down. */
    const body = sql.slice(
      sql.indexOf("create table if not exists public.model_lane_calls ("),
      sql.indexOf("create index"),
    );
    assert.ok(body.length > 0, "the table body must be findable");
    assert.ok(!/^\s{2}cost_usd\s/m.test(body), "no cost_usd column");
    assert.ok(!("cost_usd" in row), "and the writer produces no such field");
  });

  it("the two closed vocabularies are checked in SQL as well as in TypeScript", () => {
    for (const use of meter.MODEL_LANE_USES) assert.ok(sql.includes(`'${use}'`), `lane_use '${use}' is not in the CHECK`);
  });
});

describe("Number(null) is 0, and no Twin module may forget it", () => {
  /* THE DEFECT, MEASURED ON THE LIVE PLANE 2026-09-06, minutes after the first
   * deploy. `model_lane_calls` held no rows, the caller correctly passed
   * `input_tokens: null` meaning NOT_MEASURED, and the stored snapshot read
   *
   *     "inference": { "calls": 0, "input_tokens": 0, "output_tokens": 0 }
   *
   * — a number on the founder's screen saying their model calls were free, in the
   * module whose whole header promises the opposite.
   *
   * The cause is one JavaScript fact: `Number(null)` is `0`, not NaN. So
   * `Number.isFinite(Number(v)) ? Number(v) : null` passes null straight
   * through as a measured zero, while `Number(undefined)` (NaN) is caught. And
   * `null` is precisely what every "we did not measure this" path produces.
   *
   * This is a SOURCE-SHAPE assertion on purpose. The behavioural tests beside
   * it cover the call sites that exist today; this one covers the call site
   * someone adds next month, in the file where the rule has already been
   * broken once. */
  const files = [
    "functions/_shared/twin-fold.ts",
    "functions/_shared/context-pack.ts",
    "functions/_shared/context-pack-load.ts",
    "functions/_shared/mission-outcome-write.ts",
  ];

  it("no Twin module coerces with Number() before checking for absence", () => {
    for (const rel of files) {
      const src = readFileSync(join(ROOT, "functions", rel.replace("functions/", "")), "utf8");
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      const bad = [...code.matchAll(/Number\.isFinite\(Number\([^)]*\)\)\s*\?/g)];
      assert.deepEqual(
        bad.map((m) => m[0]), [],
        `${rel} coerces with Number() and then tests finiteness — null becomes a measured 0. `
        + "Check for null/undefined/\"\" FIRST.",
      );
    }
  });

  it("and every one of them that converts a count checks the absent case first", () => {
    for (const rel of files) {
      const src = readFileSync(join(ROOT, "functions", rel.replace("functions/", "")), "utf8");
      if (!/function (countOrNull|num)\(/.test(src)) continue;
      const fn = src.slice(src.search(/function (countOrNull|num)\(/));
      const body = fn.slice(0, fn.indexOf("\n}") + 2);
      assert.match(
        body,
        /v === null \|\| v === undefined \|\| v === ""/,
        `${rel}'s count converter must refuse null, undefined and "" before coercing`,
      );
    }
  });

  it("the client presenter guards it too", () => {
    const src = readFileSync(join(APP, "src/lib/twin-presentation.js"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.ok(
      !/Number\.isFinite\(Number\([^)]*\)\)\s*\?/.test(code),
      "twin-presentation.js coerces before checking for absence — the same slip, one layer out",
    );
  });
});

describe("the three new tenant tables are in the isolation enumeration", () => {
  it("a tenant table absent from TENANT_TABLES is a table nothing watches", async () => {
    const iso = await import(pathToFileURL(join(ROOT, "functions/_shared/isolation-assert.ts")).href);
    for (const t of ["twin_snapshots", "department_subscriptions", "model_lane_calls"]) {
      assert.ok(iso.TENANT_TABLES.includes(t), `${t} carries workspace_id and is not in TENANT_TABLES`);
    }
  });

  it("each of the three is RLS deny-all, like every other table on this plane", () => {
    const files = {
      twin_snapshots: "20260906121000_a_company_that_cannot_say_what_changed_is_not_a_twin.sql",
      department_subscriptions: "20260906122000_a_follow_up_nobody_approved_is_not_a_mission.sql",
      model_lane_calls: "20260906120000_the_meter_that_was_written_before_it_had_a_table.sql",
    };
    for (const [table, file] of Object.entries(files)) {
      const sql = migration(file);
      assert.ok(sql.includes(`alter table public.${table} enable row level security`), `${table} has no RLS`);
      assert.ok(sql.includes(`${table}_anon_deny`), `${table} has no anon deny policy`);
      assert.ok(sql.includes(`${table}_authenticated_deny`), `${table} has no authenticated deny policy`);
      assert.ok(sql.includes("using (false) with check (false)"), `${table}'s policies are not deny-all`);
    }
  });

  it("twin_snapshots is append-only against UPDATE, direct DELETE and TRUNCATE", () => {
    const sql = migration("20260906121000_a_company_that_cannot_say_what_changed_is_not_a_twin.sql");
    assert.match(sql, /before update or delete on public\.twin_snapshots/);
    assert.match(sql, /before truncate on public\.twin_snapshots/, "TRUNCATE fires no row trigger — without this the append-only claim is one keyword deep");
    assert.match(sql, /security definer/);
    assert.match(sql, /set search_path = ''/);
  });
});
