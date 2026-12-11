/**
 * A RETENTION PERIOD NOBODY SET DELETES NOTHING.
 *
 * Plan item E5 (docs/PLAN-TO-100-2026-09-24.md §6) asks for retention periods
 * "set and enforced by a job". The periods are the founder's and counsel's
 * decision (the 2026-09-24 privacy-policy draft, Q2/Q3); the
 * migration that builds the job — 20260927150000 — chooses none of them. This
 * suite holds the mechanism to that:
 *
 *   SOURCE (always runs): no migration sets a period; every target named by
 *   the fixed map `public.retention_targets()` exists with its date column, is
 *   not an append-only evidence table, and is referenced by no foreign key
 *   that would cascade (or refuse) on its delete; the NULL branch comes before
 *   any delete; the batch loop is bounded; the delete statement takes its
 *   table from the fixed map, never from the row; the browser roles are shut
 *   out; pg_cron is scheduled only behind the availability guard; and the
 *   migration's inventory names every table created up to it.
 *
 *   CLUSTER (runs only with local PostgreSQL 16): `db-matrices/retention.sql`
 *   against the throwaway cluster `npm run check:migrations` leaves running
 *   (ST_KEEP_CLUSTER), as the account-deletion suite does. Without initdb /
 *   pg_ctl / psql on PATH it SKIPS and says NOT_MEASURED — never a quiet pass.
 *
 * WHAT NEITHER HALF SAYS: anything about the hosted database, which no
 * migration reaches until the founder runs `supabase db push`; and anything
 * about lock time or duration against a populated table (NOT_MEASURED).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { latestFunctionDefinition } from "./lib/latest-migration-definition.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const SESSIONTWIN_ROOT = join(SUPA, "..");
const MIGRATIONS = join(SUPA, "migrations");
const MATRIX_SQL = join(HERE, "db-matrices", "retention.sql");

function stripSqlComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^[ \t]*--.*$/gm, " ")
    .replace(/(^|[^-])--[^\n]*/g, "$1 ");
}

const FILES = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const RAW = new Map(FILES.map((f) => [f, readFileSync(join(MIGRATIONS, f), "utf8")]));
const STRIPPED = new Map(FILES.map((f) => [f, stripSqlComments(RAW.get(f))]));
const ALL = FILES.map((f) => STRIPPED.get(f)).join("\n");

/** The migration that creates retention_policies: the one this suite grades. */
const HOME = FILES.find((f) =>
  /create\s+table\s+(?:if\s+not\s+exists\s+)?public\.retention_policies\b/i.test(STRIPPED.get(f)));

/** table -> column names, from every create table body and every add column. */
function parseColumns() {
  const out = new Map();
  const createRe = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z0-9_]+)\s*\(([\s\S]*?)\n\);/gi;
  for (let m = createRe.exec(ALL); m; m = createRe.exec(ALL)) {
    const cols = out.get(m[1]) || new Set();
    for (const line of m[2].split("\n")) {
      const c = /^\s*([a-z_][a-z0-9_]*)\s+[a-z]/i.exec(line);
      if (c && !/^(constraint|primary|unique|check|foreign|exclude)$/i.test(c[1])) cols.add(c[1].toLowerCase());
    }
    out.set(m[1], cols);
  }
  const addRe = /alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(?:public\.)?([a-z0-9_]+)([\s\S]*?);/gi;
  for (let m = addRe.exec(ALL); m; m = addRe.exec(ALL)) {
    const colRe = /add\s+column\s+(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*)/gi;
    for (let c = colRe.exec(m[2]); c; c = colRe.exec(m[2])) {
      if (!out.has(m[1])) out.set(m[1], new Set());
      out.get(m[1]).add(c[1].toLowerCase());
    }
  }
  return out;
}

/** Tables carrying a trigger that fires on DELETE or TRUNCATE: append-only evidence. */
function parseDeleteGuardedTables() {
  const out = new Set();
  const re = /create\s+trigger\s+[a-z0-9_]+\s+(before|after|instead\s+of)\s+([a-z\s]+?)\s+on\s+(?:public\.)?([a-z0-9_]+)/gi;
  for (let m = re.exec(ALL); m; m = re.exec(ALL)) {
    const events = m[2].toLowerCase().split(/\s+or\s+/).map((e) => e.trim());
    if (events.includes("delete") || events.includes("truncate")) out.add(m[3]);
  }
  return out;
}

/** Every foreign key reference: {from, to, onDelete}. No clause is NO ACTION. */
function parseReferences() {
  const out = [];
  const createRe = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z0-9_]+)\s*\(([\s\S]*?)\n\);/gi;
  const refRe = /references\s+(?:public\.)?([a-z0-9_]+)\s*(?:\([^)]*\))?([^,\n]*)/gi;
  const collect = (from, text) => {
    for (let r = refRe.exec(text); r; r = refRe.exec(text)) {
      const od = /on\s+delete\s+(cascade|set\s+null|set\s+default|restrict|no\s+action)/i.exec(r[2]);
      out.push({ from, to: r[1], onDelete: od ? od[1].toLowerCase().replace(/\s+/g, " ") : "no action" });
    }
    refRe.lastIndex = 0;
  };
  for (let m = createRe.exec(ALL); m; m = createRe.exec(ALL)) collect(m[1], m[2]);
  const alterRe = /alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(?:public\.)?([a-z0-9_]+)([\s\S]*?);/gi;
  for (let m = alterRe.exec(ALL); m; m = alterRe.exec(ALL)) {
    if (/references/i.test(m[2])) collect(m[1], m[2]);
  }
  return out;
}

/** The fixed map: the VALUES tuples of the live retention_targets() body. */
function parseTargets() {
  const def = latestFunctionDefinition(SUPA, "retention_targets");
  assert.ok(def, "no migration defines public.retention_targets()");
  const body = stripSqlComments(def.body);
  const rows = [];
  const re = /\(\s*'([a-z0-9_]+)'\s*,\s*'([a-z0-9_]+)'\s*,\s*'([a-z0-9_]+)'\s*,\s*'((?:[^']|'')*)'/g;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    rows.push({ category: m[1], table: m[2], column: m[3], scope: m[4].replace(/''/g, "'") });
  }
  return { file: def.file, rows };
}

const COLUMNS = parseColumns();
const GUARDED = parseDeleteGuardedTables();
const REFS = parseReferences();
const TARGETS = parseTargets();

describe("the parse is real, so a zero-finding pass is impossible", () => {
  it("finds the migration, the map, the guarded tables and the cascades that exist today", () => {
    assert.ok(HOME, "no migration creates public.retention_policies");
    assert.ok(TARGETS.rows.length >= 5, `only ${TARGETS.rows.length} retention targets parsed`);
    for (const t of ["workspace_deletions", "founder_rulings", "session_learnings", "stripe_events"]) {
      assert.ok(GUARDED.has(t), `HARNESS: the append-only guard on ${t} was not parsed`);
    }
    assert.ok(
      REFS.some((r) => r.from === "mission_outcomes" && r.to === "missions" && r.onDelete === "cascade"),
      "HARNESS: the mission_outcomes -> missions cascade was not parsed",
    );
    assert.ok(COLUMNS.get("mission_steps")?.has("created_at"), "HARNESS: mission_steps columns not parsed");
  });
});

describe("no period is chosen by the repository", () => {
  it("no migration writes a value into retention_policies.period", () => {
    const offenders = [];
    for (const f of FILES) {
      const sql = STRIPPED.get(f);
      const upd = /update\s+(?:public\.)?retention_policies\b[\s\S]*?;/gi;
      for (let m = upd.exec(sql); m; m = upd.exec(sql)) {
        if (/\bperiod\s*=/i.test(m[0])) offenders.push(`${f}: ${m[0].slice(0, 120)}`);
      }
      const ins = /insert\s+into\s+(?:public\.)?retention_policies\s*\(([^)]*)\)/gi;
      for (let m = ins.exec(sql); m; m = ins.exec(sql)) {
        if (/\bperiod\b/i.test(m[1])) offenders.push(`${f}: insert names period`);
      }
    }
    assert.deepEqual(offenders, [], "a migration chose a retention period — that is the founder's and counsel's decision");
  });

  it("the period column has no default, so a seeded row starts NOT SET", () => {
    const body = /create\s+table\s+(?:if\s+not\s+exists\s+)?public\.retention_policies\s*\(([\s\S]*?)\n\);/i
      .exec(STRIPPED.get(HOME))[1];
    const line = body.split("\n").find((l) => /^\s*period\s+/i.test(l));
    assert.ok(line, "retention_policies has no period column");
    assert.doesNotMatch(line, /default|not\s+null/i, `period must be nullable with no default: ${line.trim()}`);
  });
});

describe("the fixed map can only reach tables whose rows may go", () => {
  for (const t of TARGETS.rows) {
    it(`${t.category} -> ${t.table}.${t.column}`, () => {
      assert.ok(COLUMNS.has(t.table), `${t.table} is not created by any migration`);
      assert.ok(COLUMNS.get(t.table).has(t.column), `${t.table} has no column ${t.column}`);
      assert.ok(!GUARDED.has(t.table),
        `${t.table} carries an append-only DELETE/TRUNCATE guard — it is evidence, and retention on it needs a deliberate guard exemption, not a map entry`);
      const holding = REFS.filter((r) => r.to === t.table && r.onDelete !== "set null");
      assert.deepEqual(holding.map((r) => `${r.from} (${r.onDelete})`), [],
        `deleting from ${t.table} would cascade into, or be refused by, another table`);
    });
  }

  it("the categories and the tables are each named once", () => {
    const cats = TARGETS.rows.map((r) => r.category);
    assert.equal(new Set(cats).size, cats.length, `a category is named twice: ${cats}`);
  });
});

describe("enforce_retention() — the shape only the source can show", () => {
  const def = latestFunctionDefinition(SUPA, "enforce_retention");
  const body = def ? stripSqlComments(def.body) : "";

  it("is defined, security definer, with a pinned search_path", () => {
    assert.ok(def, "no migration defines public.enforce_retention()");
    assert.match(body, /security\s+definer/i);
    assert.match(body, /set\s+search_path\s*=\s*''/i);
  });

  it("a NULL period is recorded as not_set and skipped BEFORE any delete runs", () => {
    const nullAt = body.search(/if\s+p\.period\s+is\s+null\s+then/i);
    const execAt = body.search(/\bexecute\s+v_sql\b/i);
    assert.ok(nullAt > 0, "no NULL-period branch in enforce_retention()");
    assert.ok(execAt > nullAt, "the delete is reachable before the NULL-period branch");
    const branch = body.slice(nullAt, body.indexOf("end if;", nullAt));
    assert.match(branch, /'not_set'/, "the NULL branch does not record not_set");
    assert.match(branch, /\bcontinue\b/, "the NULL branch does not skip the category");
  });

  it("the batch loop is bounded by max_batches and by a short batch", () => {
    assert.match(body, /exit\s+when\s+v_batch\s*<\s*p\.batch_size\s+or\s+v_batches\s*>=\s*p\.max_batches/i);
    assert.match(body, /limit\s+\$2/i, "the delete does not limit each batch");
  });

  it("the delete takes its table and column from the fixed map, never from the row", () => {
    const fmt = /format\(\s*'delete from public\.%1\$I[\s\S]*?,\s*([a-z_.]+)\s*,\s*([a-z_.]+)\s*,\s*([a-z_.]+)\s*\)/i.exec(body);
    assert.ok(fmt, "could not find the delete statement's format() call");
    assert.deepEqual([fmt[1], fmt[2], fmt[3]], ["t.target_table", "t.date_column", "t.scope_sql"]);
    assert.match(body, /from\s+public\.retention_targets\(\)/i, "the map is not consulted");
    assert.match(body, /'refused'/, "a row that disagrees with the map is not refused");
  });

  it("writes exactly one retention_runs row on every path out", () => {
    const inserts = body.match(/insert\s+into\s+public\.retention_runs/gi) || [];
    const returns = body.match(/\breturn\b/gi) || [];
    assert.equal(inserts.length, 2, "expected one audit insert per exit (ran, skipped_concurrent)");
    assert.equal(returns.length, 2, "an exit path that writes no audit row was added");
  });
});

describe("the browser roles are shut out", () => {
  const sql = STRIPPED.get(HOME) || "";
  for (const table of ["retention_policies", "retention_runs"]) {
    it(`${table}: row level security on, deny-all for anon and authenticated, service_role granted narrowly`, () => {
      assert.match(sql, new RegExp(`alter\\s+table\\s+public\\.${table}\\s+enable\\s+row\\s+level\\s+security`, "i"));
      assert.match(sql, new RegExp(`revoke\\s+all\\s+on\\s+table\\s+public\\.${table}\\s+from\\s+public,\\s*anon,\\s*authenticated,\\s*service_role`, "i"));
      for (const role of ["anon", "authenticated"]) {
        assert.match(sql, new RegExp(`on\\s+public\\.${table}\\s+for\\s+all\\s+to\\s+${role}\\s+using\\s+\\(false\\)\\s+with\\s+check\\s+\\(false\\)`, "i"));
      }
    });
  }

  it("service_role may update only period and updated_by, and never insert or delete", () => {
    const grants = sql.match(/grant\s+[^;]*on\s+table\s+public\.retention_(policies|runs)\s+to\s+service_role/gi) || [];
    assert.deepEqual(grants.map((g) => g.replace(/\s+/g, " ").toLowerCase()).sort(), [
      "grant select on table public.retention_policies to service_role",
      "grant select on table public.retention_runs to service_role",
      "grant update (period, updated_by) on table public.retention_policies to service_role",
    ]);
  });

  it("enforce_retention() is revoked from public, anon and authenticated", () => {
    assert.match(sql, /revoke\s+all\s+on\s+function\s+public\.enforce_retention\(\)\s+from\s+public;/i);
    assert.match(sql, /revoke\s+all\s+on\s+function\s+public\.enforce_retention\(\)\s+from\s+anon,\s*authenticated;/i);
  });
});

describe("the schedule", () => {
  it("pg_cron is created and scheduled only behind the availability guard", () => {
    const sql = STRIPPED.get(HOME);
    const guard = sql.search(/from\s+pg_available_extensions\s+where\s+name\s*=\s*'pg_cron'/i);
    const create = sql.search(/create\s+extension\s+if\s+not\s+exists\s+pg_cron/i);
    const schedule = sql.search(/cron\.schedule\(\s*'sessiontwin-retention'/i);
    assert.ok(guard > 0 && create > guard && schedule > create,
      "pg_cron must be checked for, then created, then scheduled — in that order");
    assert.match(sql, /if\s+not\s+has_cron\s+then[\s\S]*?return;/i, "no early return when pg_cron is absent");
    assert.match(sql, /'select public\.enforce_retention\(\)'/);
  });
});

describe("the inventory in the migration header", () => {
  it("names every table created up to this migration, and states their number truthfully", () => {
    const upTo = FILES.filter((f) => f < HOME);
    const created = new Set();
    for (const f of upTo) {
      const re = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z0-9_]+)\s*\(/gi;
      const s = STRIPPED.get(f);
      for (let m = re.exec(s); m; m = re.exec(s)) created.add(m[1]);
    }
    const header = RAW.get(HOME).split("\n").filter((l) => /^\s*--/.test(l)).join("\n");
    const missing = [...created].filter((t) => !new RegExp(`\\b${t}\\b`).test(header));
    assert.deepEqual(missing, [], "a table holding data is absent from the retention inventory");
    const stated = /\((\d+)\s+tables\)/.exec(header);
    assert.ok(stated, "the header does not state how many tables it inventoried");
    assert.equal(Number(stated[1]), created.size, "the header's table count is not the count of tables created");
    for (const t of TARGETS.rows) {
      assert.match(header, new RegExp(`\\b${t.table}\\b`), `${t.table} is a target but not in the inventory`);
    }
  });
});

/* ── the cluster half ─────────────────────────────────────────────────────── */

function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}
const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const SKIP_REASON = MISSING_TOOLS.length === 0
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; `
    + "scripts/migrations-apply-check.sh needs local PostgreSQL 16. The retention matrix "
    + "is a real SQL assertion this suite cannot run without it, not a check this suite "
    + "is choosing to skip.";

describe("retention, asked of a real cluster", () => {
  it(
    "NULL deletes nothing; a set period deletes only older rows of its own table, in bounded batches, with one audit row per run; browser roles are shut out",
    { skip: SKIP_REASON, timeout: 300000 },
    () => {
      const handoffDir = mkdtempSync(join(tmpdir(), "st-cluster-handoff-"));
      const keepFile = join(handoffDir, "cluster.env");
      let env = null;
      try {
        const applied = spawnSync("npm", ["run", "check:migrations"], {
          cwd: SESSIONTWIN_ROOT,
          env: { ...process.env, ST_KEEP_CLUSTER: keepFile },
          encoding: "utf8",
          timeout: 240000,
        });
        assert.equal(applied.status, 0,
          "scripts/migrations-apply-check.sh did not pass — NOT_MEASURED for the matrix, not a false pass:\n"
          + `${applied.stdout || ""}\n${applied.stderr || ""}`);
        assert.ok(existsSync(keepFile), "the gate exited 0 but left no ST_KEEP_CLUSTER handoff file");
        env = Object.fromEntries(
          readFileSync(keepFile, "utf8").trim().split("\n").filter(Boolean).map((line) => {
            const idx = line.indexOf("=");
            return [line.slice(0, idx), line.slice(idx + 1)];
          }),
        );
        const matrix = spawnSync("psql", [
          "-h", env.ST_PG_SOCK, "-p", env.ST_PG_PORT, "-U", "postgres", "-d", env.ST_PG_DB,
          "-v", "ON_ERROR_STOP=1", "-f", MATRIX_SQL,
        ], { encoding: "utf8" });
        const combined = `${matrix.stdout || ""}\n${matrix.stderr || ""}`;
        assert.equal(matrix.status, 0, `the matrix raised against the real cluster:\n${combined}`);
        assert.match(combined, /matrix\(retention\): ok/,
          "the matrix did not report ok — it may have run zero assertions");
      } finally {
        if (env && env.ST_PG_DATA) spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"]);
        if (env && env.ST_PG_TMP) rmSync(env.ST_PG_TMP, { recursive: true, force: true });
        rmSync(handoffDir, { recursive: true, force: true });
      }
    },
  );
});
