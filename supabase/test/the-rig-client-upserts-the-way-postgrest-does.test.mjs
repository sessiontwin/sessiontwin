/**
 * THE LOCAL PLANE'S POSTGRES CLIENT UPSERTS THE WAY POSTGREST DOES.
 *
 * Measured 2026-09-30 on `scripts/local-plane-check.sh`: every claim logged
 * {"where":"employee-grant.skill_carries.threw","message":"sr.from(...).upsert
 * is not a function"}. `employee-grant.ts` writes `skill_carries` with
 * `.upsert(rows, { onConflict: "mission_id,skill_id", ignoreDuplicates: true })`
 * and `scripts/local-plane/pg-supabase-client.js` — the supabase-js stand-in
 * the rig runs the REAL handlers on — had no `.upsert` at all. The helper
 * caught the TypeError and answered `recorded.carriage: false`, which no check
 * read, so the one rig built to execute the handlers against real Postgres
 * wrote zero carriage rows and exited green before the audit landed. The
 * in-memory fake carried the identical scar on 2026-08-31
 * (`test/harness/supabase-plane/supabase-fake.js`, its `.upsert()` header).
 *
 * Two layers:
 *
 *   1. The statement text (`scripts/local-plane/sql-text.js`), graded without a
 *      cluster: DO NOTHING vs DO UPDATE, the conflict target, NULL vs DEFAULT
 *      for a key an array row lacks, and every option it does not translate
 *      THROWING rather than being dropped.
 *   2. The client itself, through `deno`, against a throwaway PostgreSQL on a
 *      unix socket in a temp directory (no TCP listener): what a caller
 *      actually gets back — `data: null` without `.select()`, only the WRITTEN
 *      rows with it, a skipped duplicate left untouched, a real database
 *      refusal RETURNED as `{ error }` and not thrown. Where initdb / pg_ctl /
 *      psql / deno are missing this layer SKIPS and says so: NOT_MEASURED,
 *      never a pass.
 */
import { it, before, after } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const SQL_TEXT = join(ROOT, "scripts", "local-plane", "sql-text.js");
const CLIENT = join(ROOT, "scripts", "local-plane", "pg-supabase-client.js");

const { upsertStatement } = await import(pathToFileURL(SQL_TEXT).href);

const TYPES = new Map([["a", "text"], ["b", "text"], ["n", "integer"], ["tags", "ARRAY"], ["doc", "jsonb"]]);
const flat = (s) => s.replace(/\s+/g, " ").trim();

describe("upsertStatement — the SQL the rig sends for .upsert()", () => {
  it("ignoreDuplicates is ON CONFLICT (target) DO NOTHING, and returns only what it wrote", () => {
    const sql = flat(upsertStatement("t", [{ a: "x", b: "y" }], { onConflict: "a,b", ignoreDuplicates: true }, TYPES, []));
    assert.match(sql, /insert into public\."t" \("a", "b"\) values \('x', 'y'\) on conflict \("a", "b"\) do nothing returning \*/);
  });

  it("without ignoreDuplicates it merges: DO UPDATE SET every payload column = EXCLUDED", () => {
    const sql = flat(upsertStatement("t", { a: "x", b: "y", n: 3 }, { onConflict: "a, b" }, TYPES, []));
    assert.match(sql, /on conflict \("a", "b"\) do update set "a" = excluded\."a", "b" = excluded\."b", "n" = excluded\."n"/);
    assert.ok(!/do nothing/.test(sql));
  });

  it("ignoreDuplicates: false is a merge, not a skip", () => {
    const sql = flat(upsertStatement("t", { a: "x" }, { onConflict: "a", ignoreDuplicates: false }, TYPES, []));
    assert.match(sql, /do update set "a" = excluded\."a"/);
  });

  it("no onConflict conflicts on the PRIMARY KEY it is handed, in key order", () => {
    const sql = flat(upsertStatement("t", { a: "x" }, {}, TYPES, ["tenant", "id"]));
    assert.match(sql, /on conflict \("tenant", "id"\)/);
  });

  it("a key one array row lacks is NULL by default (defaultToNull), DEFAULT with defaultToNull: false", () => {
    const rows = [{ a: "x", n: 1 }, { a: "y" }];
    assert.match(flat(upsertStatement("t", rows, { onConflict: "a" }, TYPES, [])), /values \('x', 1\), \('y', null\)/);
    assert.match(flat(upsertStatement("t", rows, { onConflict: "a", defaultToNull: false }, TYPES, [])), /values \('x', 1\), \('y', default\)/);
  });

  it("values are typed from the column map: arrays as array literals, jsonb as JSON", () => {
    const sql = flat(upsertStatement("t", { a: "o'k", tags: ["p", "q"], doc: { k: 1 } }, { onConflict: "a" }, TYPES, []));
    assert.match(sql, /values \('o''k', '\{"p","q"\}', '\{"k":1\}'\)/);
  });

  for (const [label, run, pattern] of [
    ["an option it does not translate (count)", () => upsertStatement("t", { a: 1 }, { onConflict: "a", count: "exact" }, TYPES, []), /unsupported upsert option "count"/],
    ["an empty payload", () => upsertStatement("t", [], { onConflict: "a" }, TYPES, []), /empty upsert/],
    ["a row that is not an object", () => upsertStatement("t", [null], { onConflict: "a" }, TYPES, []), /not an object/],
    ["a payload that names no column", () => upsertStatement("t", [{}], { onConflict: "a" }, TYPES, []), /names no column/],
    ["no onConflict on a table with no primary key", () => upsertStatement("t", { a: 1 }, {}, TYPES, []), /no conflict target/],
    ["a conflict column that is not an identifier", () => upsertStatement("t", { a: 1 }, { onConflict: "a;drop table t" }, TYPES, []), /refusing identifier/],
  ]) {
    it(`THROWS, never drops: ${label}`, () => assert.throws(run, pattern));
  }
});

/* ── layer 2: the client, on a real cluster ────────────────────────────────── */

const haveTool = (name) => spawnSync("which", [name], { encoding: "utf8" }).status === 0;
const MISSING = ["initdb", "pg_ctl", "psql", "deno"].filter((t) => !haveTool(t));
const SKIP = MISSING.length ? `NOT_MEASURED — ${MISSING.join(", ")} not on PATH` : false;

describe("pg-supabase-client .upsert() against a throwaway PostgreSQL", { skip: SKIP }, () => {
  let dir;
  let started = false;
  let result = null;
  /* A short, per-run socket port so two runs of this file cannot meet. There
   * is no TCP listener (listen_addresses=''), so this only names the socket. */
  const port = String(57000 + (process.pid % 900));

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "stup-"));
    const data = join(dir, "d");
    /* The same flags `scripts/migrations-apply-check.sh` builds its cluster
     * with, LC_ALL=C included — this machine's own locale is not English. */
    const env = { ...process.env, LC_ALL: "C" };
    const init = spawnSync("initdb", ["-D", data, "-U", "postgres", "--auth=trust", "--encoding=UTF8", "--locale=C"], { encoding: "utf8", env });
    assert.equal(init.status, 0, `initdb failed: ${init.stderr}`);
    const log = join(dir, "log");
    const start = spawnSync("pg_ctl", ["-D", data, "-w", "-l", log, "-o", `-p ${port} -k ${dir} -c listen_addresses=''`, "start"], { encoding: "utf8", env });
    let logText = "";
    try { logText = readFileSync(log, "utf8"); } catch { /* no log is itself the answer */ }
    assert.equal(start.status, 0, `pg_ctl start failed: ${start.stderr}\n${logText}`);
    started = true;
    const ddl = spawnSync("psql", ["-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", `
      create table public.t (
        id uuid primary key default gen_random_uuid(),
        a text not null, b text not null,
        n int default 7,
        unique (a, b)
      );`], { encoding: "utf8" });
    assert.equal(ddl.status, 0, `schema failed: ${ddl.stderr}`);

    const script = join(dir, "drive.mjs");
    writeFileSync(script, `
      import { createClient, rows } from ${JSON.stringify(pathToFileURL(CLIENT).href)};
      const sr = createClient();
      const out = {};
      const n = async () => rows("select a, b, n from public.t order by a, b");

      out.first = await sr.from("t").upsert([{ a: "x", b: "y", n: 1 }], { onConflict: "a,b", ignoreDuplicates: true });
      out.afterFirst = await n();
      out.dupSkipped = await sr.from("t").upsert([{ a: "x", b: "y", n: 2 }], { onConflict: "a,b", ignoreDuplicates: true }).select("*");
      out.afterDup = await n();
      out.merged = await sr.from("t").upsert({ a: "x", b: "y", n: 3 }, { onConflict: "a,b" }).select("*").maybeSingle();
      out.afterMerge = await n();
      out.nullFill = await sr.from("t").upsert([{ a: "p", b: "q", n: 5 }, { a: "r", b: "s" }], { onConflict: "a,b" });
      out.defaultFill = await sr.from("t").upsert([{ a: "u", b: "v", n: 5 }, { a: "w", b: "z" }], { onConflict: "a,b", defaultToNull: false });
      out.afterFills = await n();
      const id = (await rows("select id::text as id from public.t where a = 'x'"))[0].id;
      out.byPk = await sr.from("t").upsert({ id, a: "x", b: "y", n: 9 }).select("n");
      out.refused = await sr.from("t").upsert({ a: "k", nope: 1 }, { onConflict: "a,b" });
      out.afterAll = await n();
      console.log(JSON.stringify(out));
    `);
    const drive = spawnSync("deno", ["run", "-A", "--no-check", script], {
      encoding: "utf8",
      env: { ...process.env, ST_PG_SOCK: dir, ST_PG_PORT: port, ST_PG_DB: "postgres" },
      timeout: 120_000,
    });
    assert.equal(drive.status, 0, `the deno driver failed: ${drive.stderr}`);
    result = JSON.parse(drive.stdout.trim().split("\n").pop());
  });

  after(() => {
    if (started) spawnSync("pg_ctl", ["-D", join(dir, "d"), "-m", "immediate", "stop"], { encoding: "utf8" });
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("CONTROL — the call no longer throws, and without .select() it answers data: null, error: null", () => {
    assert.deepEqual(result.first, { data: null, error: null });
    assert.deepEqual(result.afterFirst, [{ a: "x", b: "y", n: 1 }]);
  });

  it("ignoreDuplicates leaves the standing row untouched and returns nothing it did not write", () => {
    assert.deepEqual(result.dupSkipped, { data: [], error: null });
    assert.deepEqual(result.afterDup, [{ a: "x", b: "y", n: 1 }]);
  });

  it("a merge rewrites the standing row and returns it", () => {
    assert.equal(result.merged.error, null);
    assert.equal(result.merged.data?.n, 3);
    assert.deepEqual(result.afterMerge, [{ a: "x", b: "y", n: 3 }]);
  });

  it("an array row's missing key is NULL by default, the column DEFAULT with defaultToNull: false", () => {
    assert.equal(result.nullFill.error, null);
    assert.equal(result.defaultFill.error, null);
    const byA = Object.fromEntries(result.afterFills.map((r) => [r.a, r.n]));
    assert.equal(byA.r, null, "defaultToNull (the supabase-js default) writes NULL");
    assert.equal(byA.w, 7, "defaultToNull: false writes the column default");
  });

  it("no onConflict conflicts on the primary key", () => {
    assert.equal(result.byPk.error, null);
    assert.deepEqual(result.byPk.data, [{ n: 9 }]);
  });

  it("a database refusal comes back as { error } with its SQLSTATE — never thrown, never data", () => {
    assert.equal(result.refused.data, null);
    assert.equal(result.refused.error?.code, "42703");
    assert.ok(!result.afterAll.some((r) => r.a === "k"), "and nothing was written");
  });
});
