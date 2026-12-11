/**
 * TWO PROPERTIES THIS SCHEMA HELD BY HABIT AND NOT BY CONSTRUCTION.
 *
 * WHY THIS SUITE EXISTS. An audit on 2026-09-18 enumerated every table in
 * `public` from the catalogue of the throwaway cluster
 * `scripts/migrations-apply-check.sh` builds, and asked four questions of each:
 * is row level security on, is there a deny-all policy, does it cascade
 * correctly when a workspace is deleted, and is it append-only where it holds
 * money or evidence. The first two came back clean for all 39 tables — every
 * one has RLS on and exactly two deny-all policies, and `pg_policies` holds no
 * policy anywhere in `public` whose USING or WITH CHECK is anything but
 * `false`. The last two did not.
 *
 *   1. `model_lane_calls` and `session_learnings` — the model-spend meter and
 *      the record of what a mission learned — had NO append-only guard, while
 *      the eight comparable tables (mission_outcomes, twin_snapshots,
 *      founder_rulings, skill_carries, workspace_deletions, and the three money
 *      ledgers) all did. Nothing was writing them wrongly: every writer in the
 *      tree inserts and does nothing else. That is the problem. A property that
 *      holds because each current caller agrees to hold it is not enforced, it
 *      is merely unbroken, and this repository's own migration gate exists
 *      because those are different words.
 *
 *   2. Ten tables had an `on delete cascade` foreign key to `workspaces` with
 *      no index the cascade could use. `workspace/index.ts:1069` deletes a
 *      company in ONE statement; PostgreSQL does not index a foreign key's
 *      referencing column for you, so that statement could only scan.
 *
 * WHAT THIS SUITE MEASURES, AND WHAT IT DOES NOT. It parses the real
 * `supabase/migrations/` directory — every file, in order, comments stripped —
 * and asserts over the schema that text declares. It is a STRUCTURAL check: it
 * says the trigger is declared and the index is declared. It does not execute
 * SQL, so it does not say the guard refuses a real UPDATE; that is
 * `scripts/migrations-apply-check.sh`, which applies all of it to a live
 * cluster. Neither this file nor that one says anything about the hosted
 * project, which no migration reaches until the founder runs `supabase db
 * push`. And no timing claim is made anywhere: the value of an index against a
 * populated database is NOT_MEASURED, by anything here.
 *
 * THE RULES ARE GENERAL, NOT A LIST OF TWO NAMES. Both checks derive their
 * subject set from the migrations, so a table added tomorrow is covered without
 * anyone remembering to extend this file.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deriveTenantTables } from "./lib/tenant-boundary-scan.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = join(ROOT, "migrations");

/** Comment stripping, so a table named only inside a `--` banner is not schema. */
function stripSqlComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^[ \t]*--.*$/gm, " ")
    .replace(/(^|[^-])--[^\n]*/g, "$1 ");
}

const FILES = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const SQL = FILES.map((f) => ({
  file: f,
  sql: stripSqlComments(readFileSync(join(MIGRATIONS, f), "utf8")),
}));
const ALL = SQL.map((s) => s.sql).join("\n");

const derived = deriveTenantTables(ROOT);

/* ── parsers ──────────────────────────────────────────────────────────────── */

/** table -> Set of trigger events declared on it ("update","delete","truncate") */
function parseTriggers() {
  const out = new Map();
  const re =
    /create\s+trigger\s+[a-z0-9_]+\s+(before|after|instead\s+of)\s+([a-z\s or]+?)\s+on\s+(?:public\.)?([a-z0-9_]+)/gi;
  for (let m = re.exec(ALL); m; m = re.exec(ALL)) {
    const events = m[2].toLowerCase().split(/\s+or\s+/).map((e) => e.trim()).filter(Boolean);
    const table = m[3];
    if (!out.has(table)) out.set(table, new Set());
    for (const e of events) out.get(table).add(e);
  }
  return out;
}

/** table -> [{ name, cols: [..], partial: bool }] */
function parseIndexes() {
  const out = new Map();
  const re =
    /create\s+(unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?([a-z0-9_]+)\s+on\s+(?:public\.)?([a-z0-9_]+)\s*\(([\s\S]*?)\)\s*(where[\s\S]*?)?;/gi;
  for (let m = re.exec(ALL); m; m = re.exec(ALL)) {
    const table = m[3];
    // Top-level comma split, so `coalesce(a, b)` counts as one column.
    const body = m[4];
    const cols = [];
    let depth = 0;
    let cur = "";
    for (const ch of body) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) { cols.push(cur.trim()); cur = ""; continue; }
      cur += ch;
    }
    if (cur.trim()) cols.push(cur.trim());
    if (!out.has(table)) out.set(table, []);
    out.get(table).push({
      name: m[2],
      cols: cols.map((c) => c.replace(/\s+(asc|desc)\b.*$/i, "").trim().toLowerCase()),
      partial: Boolean(m[5] && m[5].trim()),
    });
  }
  /* A table-level PRIMARY KEY or UNIQUE constraint creates an index too, and
   * it is invisible to the `create index` regex above. This mattered: the first
   * run of this suite reported environments, repositories and skills as
   * unindexed for the cascade, and all three are in fact covered — by
   * `unique (workspace_id, machine_fingerprint)`,
   * `unique (workspace_id, full_name)` and
   * `constraint skills_workspace_slug_uidx unique (workspace_id, slug)`,
   * declared inside their CREATE TABLE. The catalogue of the applied cluster
   * says so (`pg_indexes` lists all three); a parser that cannot see them
   * invents work and would have had three pointless indexes written. */
  const tableRe =
    /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z0-9_]+)\s*\(([\s\S]*?)\n\);/gi;
  for (let m = tableRe.exec(ALL); m; m = tableRe.exec(ALL)) {
    const table = m[1];
    const body = m[2];
    const consRe =
      /(?:constraint\s+([a-z0-9_]+)\s+)?(primary\s+key|unique)\s*\(([^)]*)\)/gi;
    for (let c = consRe.exec(body); c; c = consRe.exec(body)) {
      // `references public.x (id)` is not a constraint declaration of its own.
      const cols = c[3].split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (!cols.length) continue;
      if (!out.has(table)) out.set(table, []);
      out.get(table).push({
        name: c[1] || `${table}_${/primary/i.test(c[2]) ? "pkey" : cols.join("_") + "_key"}`,
        cols,
        partial: false,
      });
    }
  }
  return out;
}

/** Tables whose workspace_id column declares `references ... workspaces`. */
function parseWorkspaceFkTables() {
  const found = new Set();
  const createRe =
    /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z0-9_]+)\s*\(([\s\S]*?)\n\);/gi;
  for (let m = createRe.exec(ALL); m; m = createRe.exec(ALL)) {
    for (const line of m[2].split("\n")) {
      if (/^\s*workspace_id\b/i.test(line) && /references\s+(?:public\.)?workspaces/i.test(line)) {
        found.add(m[1]);
      }
    }
  }
  const alterRe = /alter\s+table\s+(?:only\s+)?(?:public\.)?([a-z0-9_]+)([\s\S]*?);/gi;
  for (let m = alterRe.exec(ALL); m; m = alterRe.exec(ALL)) {
    if (/foreign\s+key\s*\(\s*workspace_id\s*\)[\s\S]*?references\s+(?:public\.)?workspaces/i.test(m[2])
      || (/add\s+column\s+(?:if\s+not\s+exists\s+)?workspace_id\b/i.test(m[2])
          && /references\s+(?:public\.)?workspaces/i.test(m[2]))) {
      found.add(m[1]);
    }
  }
  return found;
}

const TRIGGERS = parseTriggers();
const INDEXES = parseIndexes();
const WS_FK = parseWorkspaceFkTables();

/* ── the harness must not pass by parsing nothing ─────────────────────────── */

describe("the parse is real", () => {
  it("reads the whole migration directory", () => {
    assert.ok(FILES.length >= 60, `only ${FILES.length} migration files parsed`);
    assert.ok(derived.tables.length >= 35, `only ${derived.tables.length} tables parsed`);
  });

  it("finds the guards that were already there, so a zero-finding pass is impossible", () => {
    // If the trigger parser broke, these would silently vanish and every
    // assertion below would pass by finding nothing to check.
    for (const t of ["mission_outcomes", "twin_snapshots", "stripe_events"]) {
      const ev = TRIGGERS.get(t);
      assert.ok(ev, `HARNESS: no trigger parsed for ${t} — the parser is broken`);
      assert.ok(ev.has("truncate"), `HARNESS: ${t} truncate guard not parsed`);
    }
  });

  it("finds the workspace foreign keys and the indexes that were already there", () => {
    assert.ok(WS_FK.size >= 30, `only ${WS_FK.size} workspace_id foreign keys parsed`);
    assert.ok(WS_FK.has("missions"));
    const missions = (INDEXES.get("missions") || []).map((i) => i.name);
    assert.ok(missions.includes("missions_queue_idx"), `HARNESS: index parser missed missions_queue_idx (${missions})`);
  });
});

/* ── 1. APPEND-ONLY WHERE THE TABLE HOLDS MONEY OR EVIDENCE ───────────────── */

/**
 * The tables whose rows are a RECORD OF SOMETHING THAT HAPPENED rather than
 * state that moves on. Each is named with the reason it is on this list, so
 * adding a name here is an argument and not a line.
 */
const IMMUTABLE = ["update", "delete", "truncate"];
const NEVER_REMOVED = ["delete", "truncate"];

const EVIDENCE_TABLES = {
  mission_outcomes: [IMMUTABLE, "what a finished mission cost, in money and in human time"],
  twin_snapshots: [IMMUTABLE, "the company's own history, one row per change"],
  workspace_deletions: [IMMUTABLE, "the one row that says a company was deleted"],
  checkout_redemptions: [IMMUTABLE, "a Stripe session that moved a plan"],
  license_activations: [IMMUTABLE, "a license key that was spent"],
  stripe_events: [IMMUTABLE, "a verified webhook that reached a decision"],
  model_lane_calls: [
    IMMUTABLE,
    "the model-spend meter — input_tokens/output_tokens are the whole of what "
    + "this repository knows about vendor spend, because 20260906120000 "
    + "deliberately has no cost_usd column",
  ],
  session_learnings: [
    IMMUTABLE,
    "what a mission found out, which is the thing the founder paid the mission for",
  ],
  founder_rulings: [
    IMMUTABLE,
    "a decision the founder made themselves — 20260830120000's guard already "
    + "refuses UPDATE, and 20260918090000 added the DELETE and TRUNCATE it "
    + "never fired on",
  ],
  /* The one table on this list that is NOT immutable, and the reason is a live
   * call site rather than an omission. `report/index.ts:1577` updates a carry
   * row when the worker reports what the skill actually did — one fact being
   * COMPLETED, not rewritten. Refusing that UPDATE would break a working
   * handler to make this list look uniform, which is the wrong trade and is
   * exactly the kind of change a green test can talk someone into. What is
   * enforced is the part the code already obeys: the row is never removed. */
  skill_carries: [
    NEVER_REMOVED,
    "which skill a mission actually carried — never removed; UPDATE stays open "
    + "because report/index.ts:1577 fills the row in",
  ],
};

describe("an evidence table nothing guards is a draft", () => {
  for (const [table, [ops, why]] of Object.entries(EVIDENCE_TABLES)) {
    it(`${table} refuses ${ops.map((o) => o.toUpperCase()).join(", ")} — ${why}`, () => {
      assert.ok(
        derived.tables.includes(table),
        `${table} is on the evidence list but no migration creates it`,
      );
      const ev = TRIGGERS.get(table);
      assert.ok(ev, `${table} holds evidence and has no trigger on it at all`);
      for (const op of ops) {
        assert.ok(
          ev.has(op),
          `${table} has no ${op.toUpperCase()} guard. ${why}. `
            + `TRUNCATE in particular fires no row-level trigger, so a `
            + `\`before update or delete ... for each row\` guard watches it go `
            + `past without a word — that is why 20260901113000 exists. `
            + `Guards parsed for ${table}: ${[...ev].join(", ") || "none"}`,
        );
      }
    });
  }

  it("skill_carries keeps its UPDATE path, so the rule did not break a handler", () => {
    /* Asserted in the POSITIVE direction on purpose. The tempting tidy-up is to
     * add an UPDATE clause to skill_carries_append_only() and have every row of
     * the list above read the same; this is the line that says no, with the
     * file and line of the write it would break. */
    const body = /function\s+public\.skill_carries_append_only[\s\S]*?\$\$;/i.exec(ALL);
    assert.ok(body, "skill_carries_append_only is not defined");
    assert.doesNotMatch(
      body[0],
      /tg_op\s*=\s*'UPDATE'/i,
      "skill_carries_append_only must not refuse UPDATE — report/index.ts:1577 "
        + "`.from(SKILL_CARRIES_TABLE).update(entry.patch)` fills a carry row in "
        + "when the worker reports what the skill did",
    );
    const trg = /create\s+trigger\s+skill_carries_append_only_trg[\s\S]*?;/i.exec(ALL);
    assert.ok(trg, "skill_carries_append_only_trg is not declared");
    assert.doesNotMatch(trg[0], /\bupdate\b/i, "the trigger must not fire on UPDATE");
  });

  it("each guard is a security definer function with a pinned search_path", () => {
    // A `security definer` function with no `set search_path` runs the CALLER's
    // search_path with the OWNER's privileges. The migration gate enforces this
    // for every function in public; stated here too so the guards this suite
    // added cannot be the ones that break it.
    for (const fn of [
      "model_lane_calls_guard",
      "session_learnings_guard",
      "founder_rulings_append_only",
      "skill_carries_append_only",
    ]) {
      const re = new RegExp(
        `create\\s+or\\s+replace\\s+function\\s+public\\.${fn}\\s*\\(\\s*\\)[\\s\\S]*?as\\s+\\$\\$`,
        "i",
      );
      const m = re.exec(ALL);
      assert.ok(m, `${fn} is not defined by any migration`);
      assert.match(m[0], /security\s+definer/i, `${fn} is not security definer`);
      assert.match(m[0], /set\s+search_path\s*=/i, `${fn} does not pin its search_path`);
    }
  });

  it("the guards still let the workspace cascade through, so tenant deletion stays total", () => {
    /* A guard that refused the cascade would turn "this company's data is gone"
     * into "gone except the two tables that say what it cost" — worse than
     * either answer alone. Both guards recognise a cascade the way
     * mission_outcomes_guard does: the parent row is already gone. */
    for (const fn of [
      "model_lane_calls_guard",
      "session_learnings_guard",
      "founder_rulings_append_only",
      "skill_carries_append_only",
    ]) {
      const body = new RegExp(`function\\s+public\\.${fn}[\\s\\S]*?\\$\\$;`, "i").exec(ALL);
      assert.ok(body, `${fn} body not found`);
      /* The DELETE decision must be made by ASKING WHETHER THE PARENT IS STILL
       * THERE — the one signal that actually distinguishes a referential
       * cascade. Two spellings are in use and both are correct:
       * `parent_gone := not exists (...)` then `if not parent_gone then raise`,
       * and the inverted `if exists (...) then raise`. This is a structural
       * check on which question is asked; that the answer is acted on the right
       * way round is settled by scripts/migrations-apply-check.sh, which
       * applies these files to a cluster and deletes a workspace for real. */
      assert.match(
        body[0],
        /exists\s*\(\s*select\s+1\s+from\s+public\.workspaces\s+w\s+where\s+w\.id\s*=\s*old\.workspace_id/i,
        `${fn} must decide DELETE by asking whether the parent workspace is `
          + `already gone, which is the only thing that distinguishes a cascade`,
      );
      assert.doesNotMatch(
        body[0],
        /pg_trigger_depth/i,
        `${fn} must not use pg_trigger_depth() — 20260901113000 removed it `
          + `because it means "reached from inside a trigger", which ANY DELETE `
          + `issued from ANY trigger body satisfies`,
      );
    }
  });
});

/* ── 2. THE ONE STATEMENT THAT DELETES A COMPANY ──────────────────────────── */

/**
 * A partial index can serve `workspace_id = $1` only if its predicate is
 * IMPLIED by that qualifier. `x = $1` uses a strict operator, so it implies
 * `x is not null` and nothing else. `where answered = false` and
 * `where status = 'active'` are not implied and cannot serve the cascade.
 */
const IMPLIED_BY_EQUALITY = /^where\s+workspace_id\s+is\s+not\s+null\s*$/i;

function usableForCascade(table) {
  const idx = INDEXES.get(table) || [];
  return idx.some((i) => {
    if (i.cols[0] !== "workspace_id") return false;
    if (!i.partial) return true;
    const pred = /where[\s\S]*$/i.exec(
      (ALL.match(new RegExp(`create\\s+(?:unique\\s+)?index[^;]*?\\b${i.name}\\b[^;]*?;`, "i")) || [""])[0],
    );
    return Boolean(pred && IMPLIED_BY_EQUALITY.test(pred[0].replace(/;\s*$/, "").trim()));
  });
}

describe("the one statement that deletes a company can use an index on every table it reaches", () => {
  it("every on-delete-cascade key to workspaces has an index the cascade can use", () => {
    /* supabase/functions/workspace/index.ts:1069-1073 is ONE statement:
     *   .from("workspaces").delete().eq("id", workspaceId).select("id")
     * The server turns it into `delete from <child> where workspace_id = $1`
     * for every child. PostgreSQL indexes the REFERENCED side of a foreign key,
     * never the referencing side — so an unindexed child is a sequential scan
     * of every company's rows to find one company's. */
    const unindexed = [...WS_FK].filter((t) => !usableForCascade(t)).sort();
    assert.deepEqual(
      unindexed,
      [],
      `workspace_id foreign key with no index the cascade can use: ${unindexed.join(", ")}\n`
        + `  Each of these is a sequential scan inside the single DELETE at\n`
        + `  supabase/functions/workspace/index.ts:1069. A PARTIAL index does not\n`
        + `  count unless its predicate is implied by \`workspace_id = $1\` — only\n`
        + `  \`where workspace_id is not null\` is.`,
    );
  });

  it("the two query shapes the partial indexes cannot serve are covered", () => {
    /* These are not cascade indexes. Each answers a select that exists today
     * and that the table's EXISTING partial index provably excludes. */
    const cases = [
      {
        table: "approvals",
        index: "approvals_workspace_answered_idx",
        callSite: "workspace/index.ts:7578 — .eq(workspace_id).eq(answered,true).order(answered_at desc nulls last)",
        excludedBy: "approvals_workspace_open_idx, which is `where answered = false` — the exact complement",
      },
      {
        table: "policies",
        index: "policies_workspace_created_idx",
        callSite: "workspace/index.ts:7795 — .eq(workspace_id).order(created_at desc) with NO status filter",
        excludedBy: "policies_workspace_active_idx, which is `where status = 'active'`",
      },
      {
        table: "employee_skills",
        index: "employee_skills_workspace_idx",
        callSite: "workspace/index.ts:2002 — .eq(workspace_id).limit(500)",
        excludedBy: "nothing — workspace_id led no index on this table at all",
      },
    ];
    for (const c of cases) {
      const names = (INDEXES.get(c.table) || []).map((i) => i.name);
      assert.ok(
        names.includes(c.index),
        `${c.index} is missing. Call site: ${c.callSite}. Not served by ${c.excludedBy}.`,
      );
    }
  });

  it("approvals_workspace_answered_idx orders nulls last, or it cannot serve the sort", () => {
    /* `nullsFirst: false` on a descending order is `desc nulls last`, and
     * PostgreSQL's default for `desc` is NULLS FIRST. An index in the other
     * null order buys the filter and leaves the sort node in place. */
    const m = /create\s+index[^;]*?approvals_workspace_answered_idx[^;]*?;/i.exec(ALL);
    assert.ok(m, "approvals_workspace_answered_idx is not declared");
    assert.match(
      m[0],
      /answered_at\s+desc\s+nulls\s+last/i,
      "the index must be `answered_at desc nulls last` to match "
        + "workspace/index.ts:7582 `.order(\"answered_at\", { ascending: false, nullsFirst: false })`",
    );
  });

  it("no index is added on stripe_events, whose partial index the cascade can already use", () => {
    /* Stated as an assertion because the tempting fix is a second index, paid
     * for on every webhook insert and used by nothing. */
    const names = (INDEXES.get("stripe_events") || []).map((i) => i.name);
    assert.ok(
      names.includes("stripe_events_workspace_idx"),
      "stripe_events_workspace_idx went missing",
    );
    assert.equal(
      names.filter((n) => n.startsWith("stripe_events_workspace")).length,
      1,
      "stripe_events has more than one workspace index — its existing partial "
        + "index is `where workspace_id is not null`, which IS implied by "
        + "`workspace_id = $1`, so a second one is dead weight on every insert",
    );
  });
});

/* ── 3. THE AUDIT INVARIANT THE OTHER 37 TABLES ALREADY HOLD ──────────────── */

describe("every tenant table is fail-closed to the browser", () => {
  it("each table carrying workspace_id enables RLS and denies both browser roles", () => {
    const missingRls = [];
    const missingPolicy = [];
    for (const t of derived.tenantTables) {
      const rls = new RegExp(
        `alter\\s+table\\s+(?:only\\s+)?(?:public\\.)?${t}\\s+enable\\s+row\\s+level\\s+security`,
        "i",
      );
      if (!rls.test(ALL)) missingRls.push(t);
      for (const role of ["anon", "authenticated"]) {
        const pol = new RegExp(
          `create\\s+policy\\s+[a-z0-9_]+\\s+on\\s+(?:public\\.)?${t}[\\s\\S]{0,200}?to\\s+${role}\\b[\\s\\S]{0,120}?using\\s*\\(\\s*false\\s*\\)`,
          "i",
        );
        if (!pol.test(ALL)) missingPolicy.push(`${t}/${role}`);
      }
    }
    assert.deepEqual(
      { missingRls, missingPolicy },
      { missingRls: [], missingPolicy: [] },
      "a tenant table that is not fail-closed is a data leak between paying "
        + "companies — 20260813023000_rls_fail_closed.sql is the pattern",
    );
  });
});
