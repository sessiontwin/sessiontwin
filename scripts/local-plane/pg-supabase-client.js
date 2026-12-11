/**
 * A `@supabase/supabase-js` service-role client whose rows come from a REAL
 * PostgreSQL cluster — the throwaway one `scripts/migrations-apply-check.sh`
 * stands up and applies all 44 migrations to.
 *
 * WHY THIS EXISTS, AND WHY IT IS NOT A THIRD FAKE.
 *
 * `test/harness/supabase-plane/supabase-fake.js` runs the same real handlers
 * with an in-memory store, and its own header names the price it pays: the six
 * RPC bodies are a HAND COPY of migration WHERE-clauses, and on 2026-08-30 two
 * of them had already gone stale without a single test going red. This module
 * pays no such price, because it does not reimplement anything:
 *
 *   · `.rpc("claim_mission_first", …)` runs `public.claim_mission_first(…)` in
 *     Postgres. The cap, the lease TTL and the kind list are whatever the
 *     applied migration says they are, today, with nobody maintaining a copy.
 *   · `.from("skills").insert({ version: 2, … })` reaches a table with real
 *     columns, so a write to a column the migration never added answers
 *     SQLSTATE 42703 instead of being silently accepted by a JS object. That
 *     is `skill_create`'s two-attempt retry path (`workspace/index.ts:1400`),
 *     and until this module it had never once executed against a database.
 *   · CHECK constraints, NOT NULLs, unique indexes and foreign keys are all
 *     enforced by the database rather than assumed.
 *
 * It is the SAME shape of composition the fake uses — `deno.json` remaps the
 * exact specifier `_shared/auth.ts` imports, so `createClient()` inside the
 * real `serviceClient()` returns the object below and NOTHING in the product
 * is edited — pointed at Postgres instead of at a Map.
 *
 * ── WHAT IS STILL NOT REAL, SAID HERE RATHER THAN DISCOVERED LATER ─────────
 *
 *   · PostgREST. The handlers speak the supabase-js builder; this translates
 *     that builder to SQL. A PostgREST behaviour this translation gets wrong
 *     is a difference between this rig and the deployed plane, and there is no
 *     mechanism here that would catch one. The translation is deliberately
 *     narrow and every unsupported operator THROWS rather than no-ops, so
 *     scope creep fails loudly — the same discipline supabase-fake.js states.
 *   · `auth.getUser`. There is no local GoTrue and no JWT issuer. A bearer
 *     that is a bare email is resolved against the real `auth.users` table.
 *     This is the one stand-in in this file, and the rig prints it as such.
 *   · The Edge runtime. These handlers run under `deno run`, not under
 *     supabase/edge-runtime — no Docker on this machine (measured
 *     2026-08-30), so `supabase functions serve` cannot be used at all.
 *
 * Connection comes from the environment the rig sets: ST_PG_SOCK (a unix
 * socket directory, never a TCP host), ST_PG_PORT, ST_PG_DB. There is no code
 * path here that can reach a hosted project: `psql -h <directory>` is a unix
 * socket connection and nothing else.
 */

import { arrayLiteral, columnRef, ident, lit, pageClause, q, rangePage, selectList, upsertStatement } from "./sql-text.js";

const SOCK = Deno.env.get("ST_PG_SOCK") || "";
const PORT = Deno.env.get("ST_PG_PORT") || "";
const DB = Deno.env.get("ST_PG_DB") || "";

if (!SOCK.startsWith("/")) {
  throw new Error(
    `pg-supabase-client: ST_PG_SOCK must be a unix socket DIRECTORY (got ${JSON.stringify(SOCK)}). `
      + "A hostname here would be a network connection, which this rig must never make.",
  );
}

/** Every statement this process ran — reported, so "it worked" has a number. */
export const stats = { queries: 0, rpcs: 0, errors: 0 };

const decoder = new TextDecoder();

/**
 * One statement, one psql. Slower than a pooled driver and deliberately
 * chosen: no npm dependency has to be downloaded, so the rig runs offline on
 * a machine that has only `psql`, which is the same machine
 * `migrations-apply-check.sh` already requires.
 *
 * VERBOSITY verbose is set so the SQLSTATE arrives in the message. Without it
 * `isMissingVersionColumn()` — which matches on code 42703 — could never see
 * the code, and the retry path this rig exists to execute would be graded by
 * message text alone.
 */
async function psql(sql) {
  stats.queries += 1;
  const cmd = new Deno.Command("psql", {
    args: ["-h", SOCK, "-p", PORT, "-U", "postgres", "-d", DB, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"],
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
    env: { LC_ALL: "C", PGCLIENTENCODING: "UTF8" },
  });
  const child = cmd.spawn();
  const w = child.stdin.getWriter();
  await w.write(new TextEncoder().encode(`\\set VERBOSITY verbose\n${sql}\n`));
  await w.close();
  const { code, stdout, stderr } = await child.output();
  const out = decoder.decode(stdout).trim();
  const err = decoder.decode(stderr).trim();
  if (code !== 0) {
    stats.errors += 1;
    // "ERROR:  42703: column \"version\" ... does not exist"
    const m = err.match(/^ERROR:\s+([0-9A-Za-z]{5}):\s*([\s\S]*?)(?:\nLOCATION:|\nCONTEXT:|$)/m);
    return {
      ok: false,
      error: {
        code: m ? m[1] : "XX000",
        message: (m ? m[2] : err).split("\n")[0],
        details: err,
      },
    };
  }
  return { ok: true, out };
}

async function selectJson(sql) {
  const r = await psql(sql);
  if (!r.ok) return { data: null, error: r.error };
  const text = r.out === "" ? "[]" : r.out;
  try {
    return { data: JSON.parse(text), error: null };
  } catch (e) {
    return { data: null, error: { code: "XXJSON", message: `unparseable psql output: ${String(e)}` } };
  }
}

/* ── literals ─────────────────────────────────────────────────────────────
 * Typed from `information_schema.columns`, not guessed from the JS value. A
 * guess would send `["a","b"]` as a Postgres array literal into a jsonb column
 * (or the reverse) and the failure would look like a handler bug rather than
 * like this file's bug. Unknown column -> no type -> plain literal, which is
 * what makes an unknown column fail with 42703 NAMING ITSELF, which is the
 * error `skill_create` retries on. The literal writers themselves live in
 * `./sql-text.js`, where `node --test` can reach them without a `Deno`.
 */
const typeCache = new Map();

async function columnTypes(table) {
  if (typeCache.has(table)) return typeCache.get(table);
  const { data, error } = await selectJson(
    `select coalesce(json_agg(t), '[]'::json)::text from (
       select column_name, data_type from information_schema.columns
       where table_schema = 'public' and table_name = ${q(table)}
     ) t`,
  );
  if (error) throw new Error(`pg-supabase-client: cannot read columns of ${table}: ${error.message}`);
  const map = new Map(data.map((r) => [r.column_name, r.data_type]));
  typeCache.set(table, map);
  return map;
}

/* An `.upsert()` with no `onConflict` conflicts on the PRIMARY KEY, as
 * PostgREST does. Read from the catalogue, in key order, never assumed to be
 * `id`: a table keyed on something else would otherwise get a conflict target
 * Postgres refuses (42P10) — or, worse, one that happens to exist. */
const pkCache = new Map();

async function primaryKey(table) {
  if (pkCache.has(table)) return pkCache.get(table);
  const { data, error } = await selectJson(
    `select coalesce(json_agg(t.attname order by t.pos), '[]'::json)::text from (
       select a.attname, array_position(i.indkey::int2[], a.attnum) as pos
         from pg_index i
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey::int2[])
        where i.indrelid = ${q(`public.${table}`)}::regclass and i.indisprimary
     ) t`,
  );
  if (error) throw new Error(`pg-supabase-client: cannot read the primary key of ${table}: ${error.message}`);
  pkCache.set(table, data);
  return data;
}

/**
 * `.or("leased_at.is.null,leased_at.lt.2026-…")` — PostgREST's own filter
 * grammar, which `failClaimCapExhausted` (report/index.ts:1179) writes by
 * hand. Only the four operators that appear in this repository are
 * translated; a fourth throws rather than being dropped, because an `.or()`
 * silently reduced to `true` would widen an UPDATE's WHERE clause.
 */
function orClause(spec, types) {
  const parts = String(spec).split(",").map((raw) => {
    const [col, op, ...rest] = raw.split(".");
    const val = rest.join(".");
    const c = ident(col);
    if (op === "is" && val === "null") return `${c} is null`;
    if (op === "lt") return `${c} < ${lit(val, types.get(col))}`;
    // advance's runs-exhausted read (workspace/index.ts): answered.eq.false,created_at.gte.<period start>
    if (op === "gte") return `${c} >= ${lit(val, types.get(col))}`;
    if (op === "eq") return `${c} = ${lit(val, types.get(col))}`;
    throw new Error(`pg-supabase-client: unsupported .or() operator "${op}" in ${JSON.stringify(spec)}`);
  });
  return `(${parts.join(" or ")})`;
}

/* ── the builder ─────────────────────────────────────────────────────────── */

function makeBuilder(table) {
  const filters = [];
  const orders = [];
  /* `.limit()` / `.range()` — see `pageClause` in ./sql-text.js. */
  const page = { limit: null, offset: null };
  let op = "select";
  let payload = null;
  let selectCols = null;
  let selectCalled = false;
  let upsertOpts = null;
  let executed = null;

  async function whereSql(types) {
    const parts = [];
    for (const f of filters) {
      /* A plain column, typed from the catalogue, or `col->>key` (text). */
      const c = f.col === undefined ? null : columnRef(f.col, types);
      if (f.type === "eq") {
        parts.push(f.val === null || f.val === undefined
          ? `${c.sql} is null`
          : `${c.sql} = ${lit(f.val, c.type)}`);
      } else if (f.type === "neq") {
        parts.push(`${c.sql} is distinct from ${lit(f.val, c.type)}`);
      } else if (f.type === "gte") {
        parts.push(`${c.sql} >= ${lit(f.val, c.type)}`);
      } else if (f.type === "lt") {
        parts.push(`${c.sql} < ${lit(f.val, c.type)}`);
      } else if (f.type === "is") {
        if (f.val !== null) throw new Error("pg-supabase-client: .is() supports null only");
        parts.push(`${c.sql} is null`);
      } else if (f.type === "in") {
        // An empty IN () is a syntax error in SQL and matches nothing in
        // PostgREST. Say the second thing explicitly.
        parts.push(f.arr.length
          ? `${c.sql} in (${f.arr.map((v) => lit(v, c.type)).join(",")})`
          : "false");
      } else if (f.type === "ilike") {
        // PostgREST `ilike` takes a LIKE pattern; supabase-js passes `%` through
        // as-is (report/index.ts builds one with claim.ts repoPrefilterPattern).
        parts.push(`${c.sql} ilike ${lit(String(f.pattern), "text")}`);
      } else if (f.type === "contains") {
        parts.push(`${c.sql} @> ${arrayLiteral(f.arr)}`);
      } else if (f.type === "or") {
        parts.push(orClause(f.spec, types));
      } else {
        throw new Error(`pg-supabase-client: unsupported filter "${f.type}" on ${table}`);
      }
    }
    return parts.length ? `where ${parts.join(" and ")}` : "";
  }

  function orderSql() {
    if (!orders.length) return "";
    return `order by ${orders.map((o) => `${ident(o.col)} ${o.ascending === false ? "desc" : "asc"}`).join(", ")}`;
  }

  /**
   * `.select("skills (slug, title, …)")` — the one embed this plane uses, on
   * `employee_skills`, resolved through the `<singular>_id` FK convention.
   * PostgREST returns a bare object for a to-one embed at runtime (the comment
   * at report/index.ts:451 says so and the handler flattens either shape);
   * this returns the same bare object.
   */
  function embedOf(cols) {
    // `rel!constraint (cols)` names which FK PostgREST should follow when two
    // exist (employee-grant.ts, since the 2026-10-02 PGRST201 fix); the column is
    // still `<singular>_id`, so the hint changes nothing here but the parse.
    const m = typeof cols === "string" && cols.match(/^\s*(\w+)(?:!\w+)?\s*\(([^)]*)\)\s*$/);
    if (!m) return null;
    const rel = m[1];
    const inner = m[2].split(",").map((c) => c.trim()).filter(Boolean);
    return { rel, fk: `${rel.replace(/s$/, "")}_id`, cols: inner };
  }

  function projection() {
    if (!selectCols || selectCols.trim() === "*") return "*";
    const embed = embedOf(selectCols);
    if (embed) {
      const inner = embed.cols.map(ident).join(", ");
      return `(select row_to_json(e) from (select ${inner} from public.${ident(embed.rel)} `
        + `where "id" = t.${ident(embed.fk)}) e) as ${ident(embed.rel)}`;
    }
    if (/[()]/.test(selectCols)) {
      throw new Error(`pg-supabase-client: unsupported select projection ${JSON.stringify(selectCols)}`);
    }
    // `col`, `alias:col`, `col->>key`, `alias:col->>key` — ./sql-text.js.
    return selectList(selectCols);
  }

  async function execute() {
    if (executed) return executed;
    const types = await columnTypes(table);
    let sql;
    if (op === "select") {
      sql = `select coalesce(json_agg(t), '[]'::json)::text from (
        select ${projection()} from public.${ident(table)} t ${await whereSql(types)} ${orderSql()}
        ${pageClause(page)}
      ) t`;
    } else if (page.limit != null || page.offset != null) {
      // A page on a write would be dropped by every statement below.
      throw new Error(`pg-supabase-client: .limit()/.range() on a ${op} of ${table} is not translated`);
    } else if (op === "insert") {
      const items = Array.isArray(payload) ? payload : [payload];
      if (!items.length) throw new Error("pg-supabase-client: empty insert");
      const cols = [...new Set(items.flatMap((i) => Object.keys(i)))];
      const values = items
        .map((i) => `(${cols.map((c) => (c in i ? lit(i[c], types.get(c)) : "default")).join(", ")})`)
        .join(", ");
      sql = `with ins as (
        insert into public.${ident(table)} (${cols.map(ident).join(", ")}) values ${values} returning *
      ) select coalesce(json_agg(ins), '[]'::json)::text from ins`;
    } else if (op === "upsert") {
      /* `.upsert()` ADDED 2026-09-30 — see `./sql-text.js` for what it
       * translates and why. The primary key is read only when the caller named
       * no conflict target, because that is the only time PostgREST uses it. */
      const pk = upsertOpts?.onConflict != null ? [] : await primaryKey(table);
      /* `.upsert(…).select("n")` returns `n` alone in PostgREST. insert and
       * update above still return `*` whatever was selected — a known,
       * separate difference, left as it was rather than changed under checks
       * that did not ask for it. */
      sql = upsertStatement(table, payload, upsertOpts, types, pk, selectCalled ? projection() : "*");
    } else if (op === "update") {
      const where = await whereSql(types);
      // A naked UPDATE would rewrite the whole table. Nothing in this plane
      // does that, and if something starts to, it stops here rather than in
      // the data.
      if (!where) throw new Error(`pg-supabase-client: refusing an unfiltered UPDATE on ${table}`);
      const sets = Object.keys(payload).map((c) => `${ident(c)} = ${lit(payload[c], types.get(c))}`).join(", ");
      sql = `with upd as (
        update public.${ident(table)} set ${sets} ${where} returning *
      ) select coalesce(json_agg(upd), '[]'::json)::text from upd`;
    } else {
      throw new Error(`pg-supabase-client: unsupported op "${op}" on ${table}`);
    }
    const { data, error } = await selectJson(sql);
    if (error) {
      executed = { data: null, error };
      return executed;
    }
    // A write with no `.select()` answers `data: null` in supabase-js v2.
    if (op !== "select" && !selectCalled) {
      executed = { data: null, error: null };
      return executed;
    }
    executed = { data, error: null };
    return executed;
  }

  const b = {
    select(cols) { selectCalled = true; if (op === "select" || cols) selectCols = cols ?? "*"; return b; },
    eq(col, val) { filters.push({ type: "eq", col, val }); return b; },
    neq(col, val) { filters.push({ type: "neq", col, val }); return b; },
    gte(col, val) { filters.push({ type: "gte", col, val }); return b; },
    lt(col, val) { filters.push({ type: "lt", col, val }); return b; },
    is(col, val) { filters.push({ type: "is", col, val }); return b; },
    in(col, arr) { filters.push({ type: "in", col, arr }); return b; },
    ilike(col, pattern) { filters.push({ type: "ilike", col, pattern }); return b; },
    contains(col, arr) { filters.push({ type: "contains", col, arr }); return b; },
    or(spec) { filters.push({ type: "or", spec }); return b; },
    order(col, opts) { orders.push({ col, ascending: opts?.ascending !== false }); return b; },
    limit(n) { page.limit = n; return b; },
    range(from, to) { Object.assign(page, rangePage(from, to)); return b; },
    insert(row) { op = "insert"; payload = row; selectCalled = false; return b; },
    upsert(rows, opts) { op = "upsert"; payload = rows; upsertOpts = opts ?? {}; selectCalled = false; return b; },
    update(patch) { op = "update"; payload = patch; selectCalled = false; return b; },
    async maybeSingle() {
      const { data, error } = await execute();
      if (error) return { data: null, error };
      const rows = Array.isArray(data) ? data : (data == null ? [] : [data]);
      if (rows.length > 1) {
        return { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple rows returned" } };
      }
      return { data: rows[0] ?? null, error: null };
    },
    async single() {
      const { data, error } = await execute();
      if (error) return { data: null, error };
      const rows = Array.isArray(data) ? data : (data == null ? [] : [data]);
      if (rows.length !== 1) {
        return { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } };
      }
      return { data: rows[0], error: null };
    },
    then(onFulfilled, onRejected) {
      return execute().then(onFulfilled, onRejected);
    },
  };
  return b;
}

/* ── rpc: the migration's own function, not a copy of it ──────────────────── */

async function rpc(name, params = {}) {
  stats.rpcs += 1;
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`pg-supabase-client: refusing rpc name ${name}`);
  const args = Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${ident(k)} => ${lit(v, undefined)}`)
    .join(", ");
  /* `to_json(v)`, NOT a null-collapsing wrapper. `claim_mission_first` is
   * declared `returns public.missions` and a plpgsql `returning … into` that
   * matched no row leaves an ALL-NULL record, which PostgREST hands back as a
   * truthy object — the exact 2026-08-17 defect report/index.ts:414 defends
   * against with `!claimed?.id`. Collapsing it to null here would hide the
   * shape that defence exists for. */
  const { data, error } = await selectJson(
    `select coalesce(to_json(v)::text, 'null') from (select public.${name}(${args}) as v) s`,
  );
  if (error) return { data: null, error };
  return { data, error: null };
}

/* ── auth: the one stand-in in this file ─────────────────────────────────── */

const auth = {
  /**
   * There is no GoTrue and no JWT issuer on this machine, so a bearer that is
   * a bare email IS the user_jwt principal — the same convention
   * `test/harness/supabase-plane/supabase-fake.js` uses. It is resolved
   * against the REAL `auth.users` row, so an email nobody seeded is refused
   * rather than invented; but a real JWT's signature, expiry and audience are
   * not checked here because there is nothing local to check them against.
   * The rig prints this as UNVERIFIED, never as part of a PASS.
   */
  async getUser(bearer) {
    const email = String(bearer || "").trim().toLowerCase();
    if (!email || !email.includes("@")) {
      return { data: { user: null }, error: { message: "invalid token" } };
    }
    const { data, error } = await selectJson(
      `select coalesce(json_agg(t), '[]'::json)::text from (
         select id::text as id, email from auth.users where lower(email) = ${q(email)} limit 1
       ) t`,
    );
    if (error) return { data: { user: null }, error };
    const u = data[0];
    if (!u) return { data: { user: null }, error: { message: "user not found" } };
    /* The gate's `auth.users` stub has no confirmation column, and every user
     * this rig seeds is one it created itself — as `bin/selfhost.mjs` creates
     * theirs, with `email_confirm: true`. So the session is a confirmed one
     * (`resolveAuth` refuses any other, D1 2026-10-29); an unconfirmed session
     * is asked about by `membership-is-an-account-probe.mjs`, not here. */
    return { data: { user: { id: u.id, email: u.email, email_confirmed_at: "2025-01-01T00:00:00.000Z" } }, error: null };
  },
};

const singleton = { from: (name) => makeBuilder(name), rpc, auth };

/** Signature-compatible with `createClient(url, key, opts)` — url/key ignored. */
export function createClient() { return singleton; }

/** Escape hatch for the rig's own fixtures and read-backs. Never for handlers. */
export async function raw(sql) { return await psql(sql); }
export async function rows(innerSelect) {
  const { data, error } = await selectJson(
    `select coalesce(json_agg(t), '[]'::json)::text from (${innerSelect}) t`,
  );
  if (error) throw new Error(`rig fixture query failed: ${error.message}\n${innerSelect}`);
  return data;
}
