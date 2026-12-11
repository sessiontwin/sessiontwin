/**
 * An embed across a pair of tables joined by MORE THAN ONE foreign key must
 * name the key it means, or PostgREST refuses it.
 *
 * THE SCAR (measured 2026-10-01 against the hosted plane, read-only GET):
 * `20260901140000_a_grant_cannot_hand_one_companys_skill_to_anothers_employee.sql`
 * added the composite `employee_skills_skill_in_same_workspace` and kept the
 * single-column `employee_skills_skill_id_fkey` on purpose. From that day on
 *
 *   GET /rest/v1/employee_skills?select=skills(slug)
 *     -> 300 {"code":"PGRST201", ... "more than one relationship was found"}
 *   GET /rest/v1/employee_skills?select=skills!employee_skills_skill_in_same_workspace(slug)
 *     -> 200 [{"skills":{"slug":"graphify-first"}}]
 *
 * and `_shared/employee-grant.ts` asked the first way. The read failed, the
 * claim recorded `skills_granted: null`, and no hosted employee's granted
 * skill reached its worker for a month — while every suite stayed green,
 * because the Supabase fake resolved any embed by name and never refused one.
 *
 * So this file holds three things together:
 *   1. which table pairs are ambiguous, DERIVED from the migrations (never a
 *      hand list), with a floor so the parser cannot silently find nothing;
 *   2. that no select in the Edge functions or the MCP server embeds across
 *      one of those pairs without a `!hint`;
 *   3. that the fake's own copy of the ambiguous set equals the derived one,
 *      so the fake refuses exactly what the real plane refuses.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const MIGRATIONS = join(REPO, "supabase", "migrations");
const FAKE = join(REPO, "test", "harness", "supabase-plane", "supabase-fake.js");

/* Comments and string literals out first: a `comment on ... is '...'` text
 * that mentions "references public.agents" is prose, not a key. */
export function stripSql(sql) {
  /* One pass, so a `--` inside a string or a quote inside a comment is read
   * the way PostgreSQL reads it. Strings collapse to '' (their text is prose,
   * e.g. a `comment on ... is '...'`), comments to nothing. */
  let out = "";
  for (let i = 0; i < sql.length; ) {
    const two = sql.slice(i, i + 2);
    if (two === "--") { const nl = sql.indexOf("\n", i); i = nl === -1 ? sql.length : nl; continue; }
    if (two === "/" + "*") { const end = sql.indexOf("*" + "/", i + 2); i = end === -1 ? sql.length : end + 2; continue; }
    if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length) { if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; } if (sql[j] === "'") break; j++; }
      out += "''"; i = j + 1; continue;
    }
    out += sql[i++];
  }
  return out;
}

function closeParen(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0) return i;
  }
  return s.length;
}

/* Split on commas that sit at paren depth 0. */
function topLevelItems(body) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of body) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

const REF = /\breferences\s+(?:"?(\w+)"?\.)?"?(\w+)"?/i;
const parentOf = (m) => (m[1] && m[1].toLowerCase() !== "public" ? `${m[1]}.${m[2]}` : m[2]).toLowerCase();

/**
 * child>parent -> number of foreign keys that EXIST after every migration ran,
 * tracked by constraint name so a later `drop constraint` removes one. An
 * unnamed key gets PostgreSQL's own default name, `<table>_<column>_fkey`.
 */
export function foreignKeyCounts(sqlTexts) {
  const keys = new Map(); // child -> Map(constraintName -> parent)
  const of = (t) => { t = t.toLowerCase(); if (!keys.has(t)) keys.set(t, new Map()); return keys.get(t); };
  const addItem = (table, item) => {
    const ref = item.match(REF);
    const named = item.match(/^(?:add\s+)?constraint\s+"?(\w+)"?\s+foreign\s+key\s*\(\s*"?(\w+)"?/i);
    const unnamedFk = item.match(/^(?:add\s+)?foreign\s+key\s*\(\s*"?(\w+)"?/i);
    const drop = item.match(/^drop\s+constraint\s+(?:if\s+exists\s+)?"?(\w+)"?/i);
    if (drop) { of(table).delete(drop[1].toLowerCase()); return; }
    if (!ref) return;
    if (named) { of(table).set(named[1].toLowerCase(), parentOf(ref)); return; }
    if (unnamedFk) { of(table).set(`${table}_${unnamedFk[1]}_fkey`.toLowerCase(), parentOf(ref)); return; }
    const col = item.match(/^(?:add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?)?"?(\w+)"?\s/i);
    if (col) of(table).set(`${table}_${col[1]}_fkey`.toLowerCase(), parentOf(ref));
  };
  for (const raw of sqlTexts) {
    const sql = stripSql(raw);
    const stmts = [];
    for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?(\w+)"?\s*\(/gi)) {
      const open = m.index + m[0].length - 1;
      stmts.push({ at: m.index, table: m[1], items: topLevelItems(sql.slice(open + 1, closeParen(sql, open))) });
    }
    for (const m of sql.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:public\.)?"?(\w+)"?([^;]*);/gi)) {
      stmts.push({ at: m.index, table: m[1], items: topLevelItems(m[2]) });
    }
    for (const m of sql.matchAll(/drop\s+table\s+(?:if\s+exists\s+)?(?:public\.)?"?(\w+)"?/gi)) {
      stmts.push({ at: m.index, table: m[1], drop: true });
    }
    stmts.sort((a, b) => a.at - b.at);
    for (const st of stmts) {
      if (st.drop) { keys.delete(st.table.toLowerCase()); continue; }
      for (const item of st.items) addItem(st.table.toLowerCase(), item);
    }
  }
  const counts = new Map();
  for (const [child, m] of keys) {
    for (const parent of m.values()) {
      const k = `${child}>${parent}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }
  return counts;
}

export function ambiguousPairs(counts) {
  return new Set([...counts].filter(([, n]) => n > 1).map(([k]) => k));
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "test") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|js|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

/** Every `.from("t") ... .select("<cols>")` in one chain, with its line. */
export function selectsByTable(src) {
  const found = [];
  for (const m of src.matchAll(/\.from\(\s*(?:["'`](\w+)["'`]|([A-Z_]+))\s*\)/g)) {
    const rest = src.slice(m.index + m[0].length, m.index + m[0].length + 400);
    const next = rest.search(/\.from\(/);
    const chain = next === -1 ? rest : rest.slice(0, next);
    const sel = chain.match(/^\s*\.select\(\s*(["'`])([^"'`]*)\1/);
    if (!sel) continue;
    found.push({
      table: m[1] || m[2],
      cols: sel[2],
      line: src.slice(0, m.index).split("\n").length,
    });
  }
  return found;
}

/** Top-level embeds in a select string: name, hint (or null). */
export function embedsOf(cols) {
  return [...cols.matchAll(/(\w+)\s*(?:!\s*(\w+))?\s*\(/g)].map((m) => ({ name: m[1], hint: m[2] || null }));
}

/** `const SKILL_CARRIES_TABLE = "skill_carries"` → resolve the constant. */
function constantsOf(src) {
  const map = new Map();
  for (const m of src.matchAll(/const\s+([A-Z_]+)\s*=\s*["'`](\w+)["'`]/g)) map.set(m[1], m[2]);
  return map;
}

const migrationTexts = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()
  .map((f) => readFileSync(join(MIGRATIONS, f), "utf8"));
const AMBIGUOUS = ambiguousPairs(foreignKeyCounts(migrationTexts));

test("the migrations are read: employee_skills has two keys to skills and two to agents", () => {
  /* The floor. If the parser broke, AMBIGUOUS would be empty and every test
   * below would pass by having nothing to check. */
  assert.ok(AMBIGUOUS.has("employee_skills>skills"), [...AMBIGUOUS].join(", "));
  assert.ok(AMBIGUOUS.has("employee_skills>agents"), [...AMBIGUOUS].join(", "));
});

test("a comment that mentions a key is not a key", () => {
  const counts = foreignKeyCounts([
    "create table public.a (id uuid primary key, b_id uuid references public.b (id));\n" +
      "comment on column public.a.b_id is 'also references public.b (id) in prose';\n" +
      "-- references public.b again, in a comment\n",
  ]);
  assert.equal(counts.get("a>b"), 1);
  assert.equal(ambiguousPairs(counts).size, 0);
});

test("a quote inside a comment and a dash inside a string are read as PostgreSQL reads them", () => {
  const counts = foreignKeyCounts([
    "-- it's a comment, references public.b\n" +
      "create table public.a (id uuid, note text default 'a -- b', b_id uuid references public.b (id));\n" +
      "/* references public.b */ comment on table public.a is 'it''s references public.b';\n",
  ]);
  assert.equal(counts.get("a>b"), 1);
});

test("a key dropped and re-added is one key, not two", () => {
  const counts = foreignKeyCounts([
    "create table public.a (id uuid primary key, w_id uuid references public.w (id) on delete cascade);\n" +
      "alter table public.a drop constraint if exists a_w_id_fkey;\n" +
      "alter table public.a add constraint a_w_id_fkey foreign key (w_id) references public.w (id) on delete set null;\n",
  ]);
  assert.equal(counts.get("a>w"), 1);
});

test("a key into another schema is not a key into a public table of that name", () => {
  const counts = foreignKeyCounts(["create table public.r (id uuid, u uuid references auth.users (id), m uuid references public.users (id));"]);
  assert.equal(counts.get("r>auth.users"), 1);
  assert.equal(counts.get("r>users"), 1);
});

test("a composite key added beside a single one makes the pair ambiguous", () => {
  const counts = foreignKeyCounts([
    "create table public.a (id uuid primary key, w uuid, b_id uuid references public.b (id));\n" +
      "do $$ begin alter table public.a add constraint a_b_same foreign key (b_id, w) references public.b (id, w); end $$;\n",
  ]);
  assert.deepEqual([...ambiguousPairs(counts)], ["a>b"]);
});

test("no select embeds across an ambiguous pair without naming the key", () => {
  const files = [
    ...walk(join(REPO, "supabase", "functions")),
    ...walk(join(REPO, "mcp", "src")),
  ];
  const offenders = [];
  let seenEmployeeSkills = 0;
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const consts = constantsOf(src);
    for (const s of selectsByTable(src)) {
      const table = (consts.get(s.table) || s.table).toLowerCase();
      if (table === "employee_skills") seenEmployeeSkills++;
      /* A select built from a template cannot be read here, so on a table in an
       * ambiguous pair it is refused rather than passed unseen. */
      const touchesAmbiguous = [...AMBIGUOUS].some((k) => k.split(">").includes(table));
      if (s.cols.includes("${") && touchesAmbiguous) offenders.push(`${relative(REPO, f)}:${s.line} ${table}: select built from a template — write the embed as a literal`);
      for (const e of embedsOf(s.cols)) {
        const name = e.name.toLowerCase();
        const pair = AMBIGUOUS.has(`${table}>${name}`) || AMBIGUOUS.has(`${name}>${table}`);
        if (pair && !e.hint) offenders.push(`${relative(REPO, f)}:${s.line} ${table} -> ${e.name} ("${s.cols}")`);
      }
    }
  }
  /* Non-vacuous: the scanner must actually see the reads this file is about. */
  assert.ok(seenEmployeeSkills >= 1, "scanner found no select on employee_skills — the scan itself is broken");
  assert.deepEqual(offenders, [], "unhinted embeds PostgREST answers with 300 PGRST201:\n" + offenders.join("\n"));
});

test("the fake refuses exactly the pairs the plane refuses", () => {
  const src = readFileSync(FAKE, "utf8");
  const m = src.match(/AMBIGUOUS_EMBEDS\s*=\s*new Set\(\[([^\]]*)\]\)/);
  assert.ok(m, "supabase-fake.js declares no AMBIGUOUS_EMBEDS");
  const inFake = new Set([...m[1].matchAll(/["'`]([\w>]+)["'`]/g)].map((x) => x[1]));
  assert.deepEqual([...inFake].sort(), [...AMBIGUOUS].sort());
});
