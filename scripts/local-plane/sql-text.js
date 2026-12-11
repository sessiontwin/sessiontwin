/**
 * The SQL text `pg-supabase-client.js` sends, with no `Deno` in it — so the
 * statement shapes can be graded by `node --test` without a cluster
 * (`supabase/test/the-rig-client-upserts-the-way-postgrest-does.test.mjs`).
 *
 * The literal helpers were moved here from `pg-supabase-client.js` unchanged.
 * `upsertStatement` is new (2026-09-30), and the reason it exists is a
 * measurement: `employee-grant.ts` writes `skill_carries` with
 * `.upsert(rows, { onConflict, ignoreDuplicates: true })`, the client had no
 * `.upsert`, and every claim on the local plane threw
 * "sr.from(...).upsert is not a function" into the helper's catch. The claim
 * answered `recorded.carriage: false` and nothing in the rig read it, so the
 * one chain built to execute the real handlers against real Postgres wrote
 * ZERO carriage rows and stayed green — the exact 2026-08-31 scar
 * `test/harness/supabase-plane/supabase-fake.js` records about itself.
 */

export const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

export function arrayLiteral(v) {
  const inner = v
    .map((x) => (x === null || x === undefined
      ? "NULL"
      : `"${String(x).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`))
    .join(",");
  return q(`{${inner}}`);
}

export function lit(value, dataType) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (dataType === "ARRAY") return arrayLiteral(Array.isArray(value) ? value : [value]);
  if (dataType === "json" || dataType === "jsonb") return q(JSON.stringify(value));
  if (Array.isArray(value) || (typeof value === "object")) return q(JSON.stringify(value));
  return q(String(value));
}

export const ident = (name) => {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(String(name))) {
    throw new Error(`pg-supabase-client: refusing identifier ${JSON.stringify(name)}`);
  }
  return `"${name}"`;
};

/* ── a JSON key, and a page — ADDED 2026-10-07 ────────────────────────────
 *
 * Two shapes the real handlers send that this rig refused, each found by a
 * run that went red rather than by reading:
 *
 *   · `report` (action `steps`, the audit-F164 dedupe) reads stored hashes
 *     with `.select("local_hash:payload->>local_hash")
 *     .in("payload->>local_hash", …)`. The client THREW on that projection, so
 *     `steps` answered 500 to every batch a REAL morning worker sent
 *     (`scripts/stranger-journey-check.sh`, the first time one spoke to this
 *     plane). chain.js never met it: its steps carry no `local_hash`. The
 *     journey patched it in its own `plane-client.js`; it lives here now, the
 *     one place the translation is owned.
 *   · `workspace` `objectives_to_plan` pages with `.range(from, to)` (audit
 *     F201). The client had no `.range`, so `scripts/local-plane-plan.sh`
 *     died on "….order(...).range is not a function".
 *
 * Both stay narrow and THROW outside what they translate.
 */

/** `col->>key`: PostgREST's one-level JSON text extraction. */
const JSON_PATH = /^([a-zA-Z_][a-zA-Z0-9_]*)->>([a-zA-Z_][a-zA-Z0-9_]*)$/;

/**
 * A filter's column: a plain column (typed from the column map) or
 * `col->>key`, which is text — `->>` always answers text in Postgres.
 *
 * @returns {{ sql: string, type: string | undefined }}
 */
export function columnRef(col, types) {
  const m = String(col).match(JSON_PATH);
  if (m) return { sql: `${ident(m[1])}->>${q(m[2])}`, type: "text" };
  return { sql: ident(col), type: types?.get?.(col) };
}

/**
 * A `.select()` column list with no embed: `col`, `alias:col`, `col->>key`
 * (named `key`, as PostgREST names it) and `alias:col->>key`. Anything else —
 * a cast, a nested path, a function — THROWS naming the whole projection.
 */
export function selectList(spec) {
  const refuse = () => new Error(`pg-supabase-client: unsupported select projection ${JSON.stringify(spec)}`);
  return String(spec).split(",").map((raw) => {
    const part = raw.trim();
    const aliased = part.match(/^([a-zA-Z_][a-zA-Z0-9_]*):(.+)$/);
    const alias = aliased ? aliased[1] : null;
    const body = aliased ? aliased[2].trim() : part;
    const m = body.match(JSON_PATH);
    if (m) return `${ident(m[1])}->>${q(m[2])} as ${ident(alias ?? m[2])}`;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(body)) throw refuse();
    return alias ? `${ident(body)} as ${ident(alias)}` : ident(body);
  }).join(", ");
}

/**
 * `.limit(n)` and `.range(from, to)` as supabase-js sends them: `range` sets
 * offset AND limit (`to - from + 1`, both ends inclusive), `limit` sets only
 * the limit — whichever was called last decides the limit, as the
 * searchParams it writes do. A range that is not two whole numbers with
 * `0 <= from <= to` THROWS: PostgREST refuses those too, and a dropped page
 * would read the whole table.
 *
 * @param {{ limit: number | null, offset: number | null }} page
 */
export function pageClause(page) {
  const parts = [];
  if (page?.limit != null) parts.push(`limit ${Number(page.limit)}`);
  if (page?.offset != null) parts.push(`offset ${Number(page.offset)}`);
  return parts.join(" ");
}

export function rangePage(from, to) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) {
    throw new Error(`pg-supabase-client: unsupported .range(${JSON.stringify(from)}, ${JSON.stringify(to)})`);
  }
  return { limit: to - from + 1, offset: from };
}

/** The options supabase-js v2 `.upsert()` takes. `count` is not translated. */
const UPSERT_OPTIONS = new Set(["onConflict", "ignoreDuplicates", "defaultToNull"]);

/**
 * `.from(table).upsert(values, opts)` as PostgREST executes it:
 *
 *   · the conflict target is `onConflict` ("a,b"), or the table's PRIMARY KEY
 *     when it is absent — PostgREST's own default;
 *   · `ignoreDuplicates: true` is `ON CONFLICT … DO NOTHING`, and a row it
 *     skips is NOT in `returning` — the caller that `.select()`s sees only the
 *     rows that were written, exactly as PostgREST answers;
 *   · otherwise `DO UPDATE SET c = EXCLUDED.c` for every column the payload
 *     names (Prefer: resolution=merge-duplicates);
 *   · an ARRAY payload is written over the union of its keys, and a key one
 *     row lacks is NULL (`defaultToNull`, default true) or the column DEFAULT
 *     (`defaultToNull: false`, Prefer: missing=default). A single object names
 *     only its own columns, so nothing is missing.
 *
 *   · `returning` is shaped by the caller's `.select(cols)` — `projection` is
 *     that column list already rendered, `*` when none was asked for.
 *
 * Anything else THROWS — an option this file does not translate, an empty
 * payload, a row that is not an object, a table with no key to conflict on.
 * A dropped option would change what the statement means and still return a
 * result; that is the silent kind of wrong this rig exists to rule out.
 */
export function upsertStatement(table, payload, opts, types, primaryKey, projection = "*") {
  const o = opts ?? {};
  for (const k of Object.keys(o)) {
    if (!UPSERT_OPTIONS.has(k)) {
      throw new Error(`pg-supabase-client: unsupported upsert option "${k}" on ${table}`);
    }
  }
  const isArray = Array.isArray(payload);
  const items = isArray ? payload : [payload];
  if (!items.length) throw new Error(`pg-supabase-client: empty upsert on ${table}`);
  for (const i of items) {
    if (i === null || typeof i !== "object" || Array.isArray(i)) {
      throw new Error(`pg-supabase-client: upsert row on ${table} is not an object: ${JSON.stringify(i)}`);
    }
  }
  const cols = [...new Set(items.flatMap((i) => Object.keys(i)))];
  if (!cols.length) throw new Error(`pg-supabase-client: upsert on ${table} names no column`);

  const missing = isArray && o.defaultToNull === false ? "default" : "null";
  const values = items
    .map((i) => `(${cols.map((c) => (c in i ? lit(i[c], types.get(c)) : missing)).join(", ")})`)
    .join(", ");

  const target = o.onConflict != null
    ? String(o.onConflict).split(",").map((c) => c.trim()).filter(Boolean)
    : [...(primaryKey ?? [])];
  if (!target.length) {
    throw new Error(`pg-supabase-client: upsert on ${table} has no conflict target (no onConflict and no primary key)`);
  }
  const action = o.ignoreDuplicates === true
    ? "do nothing"
    : `do update set ${cols.map((c) => `${ident(c)} = excluded.${ident(c)}`).join(", ")}`;

  return `with ups as (
        insert into public.${ident(table)} (${cols.map(ident).join(", ")}) values ${values}
        on conflict (${target.map(ident).join(", ")}) ${action}
        returning *
      ) select coalesce(json_agg(p), '[]'::json)::text from (select ${projection} from ups t) p`;
}
