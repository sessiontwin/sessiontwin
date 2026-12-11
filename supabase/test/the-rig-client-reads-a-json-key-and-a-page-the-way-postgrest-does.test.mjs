/**
 * THE LOCAL PLANE'S POSTGRES CLIENT READS A JSON KEY AND A PAGE THE WAY
 * POSTGREST DOES.
 *
 * Two shapes the real handlers send, each found by a run that went red:
 *
 *   · `report` (action `steps`, the audit-F164 dedupe) reads
 *     `.select("local_hash:payload->>local_hash").in("payload->>local_hash", …)`.
 *     `scripts/local-plane/pg-supabase-client.js` THREW on that projection, so
 *     the first REAL morning worker to speak to the local plane
 *     (`scripts/stranger-journey-check.sh`, 2026-10-07) had every step batch
 *     answered 500. The journey translated it in its own `plane-client.js`;
 *     the translation now lives in the client that owns translations
 *     (`scripts/local-plane/sql-text.js` `selectList` / `columnRef`).
 *   · `workspace` `objectives_to_plan` pages with `.range(from, to)` (audit
 *     F201). The client had no `.range`; `scripts/local-plane-plan.sh` died on
 *     "….order(...).range is not a function".
 *
 * Two layers, as `the-rig-client-upserts-the-way-postgrest-does.test.mjs`:
 * the statement text without a cluster, and the client through `deno` against
 * a throwaway PostgreSQL on a unix socket. Where initdb / pg_ctl / psql / deno
 * are missing, layer 2 SKIPS and says NOT_MEASURED — never a pass.
 */
import { it, before, after } from "node:test";
import { describe } from "../../test/loud-describe.js";
import { blankComments } from "../../test/tests-source-block.js";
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
const PLANE_CLIENT = join(ROOT, "test", "harness", "stranger-journey", "plane-client.js");
const REPORT = join(ROOT, "supabase", "functions", "report", "index.ts");
const WORKSPACE = join(ROOT, "supabase", "functions", "workspace", "index.ts");

const { columnRef, selectList, rangePage, pageClause } = await import(pathToFileURL(SQL_TEXT).href);

describe("the shapes are the handlers' own", () => {
  it("report still reads its stored hashes through a JSON projection and filter", () => {
    const src = readFileSync(REPORT, "utf8");
    assert.match(src, /\.select\("local_hash:payload->>local_hash"\)/);
    assert.match(src, /\.in\("payload->>local_hash"/);
  });

  it("objectives_to_plan still pages with .range()", () => {
    assert.match(readFileSync(WORKSPACE, "utf8"), /\.range\(page \* PLAN_SCAN_PAGE, \(page \+ 1\) \* PLAN_SCAN_PAGE - 1\)/);
  });

  it("the journey's client no longer translates a table read of its own — one owner", () => {
    const src = readFileSync(PLANE_CLIENT, "utf8");
    assert.ok(!/->>/.test(blankComments(src)), "plane-client.js translates a JSON path again, beside the client that owns it");
    assert.match(src, /from: \(name\) => inner\.from\(name\)/);
  });
});

describe("statement text — selectList, columnRef, rangePage", () => {
  it("`alias:col->>key` is the key's text under the alias", () => {
    assert.equal(selectList("local_hash:payload->>local_hash"), `"payload"->>'local_hash' as "local_hash"`);
  });

  it("`col->>key` is named after the key, as PostgREST names it; plain and aliased columns pass through", () => {
    assert.equal(selectList("id, payload->>source, who:actor"), `"id", "payload"->>'source' as "source", "actor" as "who"`);
  });

  for (const bad of ["payload->'a'->>b", "id::text", "count(*)", "a:b:c", "payload->>a b"]) {
    it(`THROWS, never drops: select ${JSON.stringify(bad)}`, () => {
      assert.throws(() => selectList(bad), /unsupported select projection|refusing identifier/);
    });
  }

  it("a filter on `col->>key` is a text comparison on the key; a plain column keeps its catalogue type", () => {
    const types = new Map([["n", "integer"]]);
    assert.deepEqual(columnRef("payload->>local_hash", types), { sql: `"payload"->>'local_hash'`, type: "text" });
    assert.deepEqual(columnRef("n", types), { sql: `"n"`, type: "integer" });
    assert.throws(() => columnRef("payload->>a;drop", types), /refusing identifier/);
  });

  it(".range(from, to) is both ends inclusive: limit to-from+1, offset from", () => {
    assert.deepEqual(rangePage(0, 49), { limit: 50, offset: 0 });
    assert.deepEqual(rangePage(50, 99), { limit: 50, offset: 50 });
    assert.deepEqual(rangePage(7, 7), { limit: 1, offset: 7 });
    assert.equal(pageClause({ limit: 50, offset: 50 }), "limit 50 offset 50");
    assert.equal(pageClause({ limit: null, offset: null }), "");
  });

  for (const [from, to] of [[-1, 3], [5, 4], [0.5, 3], ["0", 3], [0, undefined]]) {
    it(`THROWS, never reads the whole table: .range(${JSON.stringify(from)}, ${JSON.stringify(to)})`, () => {
      assert.throws(() => rangePage(from, to), /unsupported \.range/);
    });
  }
});

/* ── layer 2: the client, on a real cluster ────────────────────────────────── */

const haveTool = (name) => spawnSync("which", [name], { encoding: "utf8" }).status === 0;
const MISSING = ["initdb", "pg_ctl", "psql", "deno"].filter((t) => !haveTool(t));
const SKIP = MISSING.length ? `NOT_MEASURED — ${MISSING.join(", ")} not on PATH` : false;

describe("pg-supabase-client JSON keys and pages against a throwaway PostgreSQL", { skip: SKIP }, () => {
  let dir;
  let started = false;
  let result = null;
  const port = String(58000 + (process.pid % 900));

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "strg-"));
    const data = join(dir, "d");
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
      create table public.ev (
        seq int primary key,
        mission text not null,
        payload jsonb not null default '{}'::jsonb
      );
      insert into public.ev (seq, mission, payload)
        select g, case when g % 2 = 0 then 'm-even' else 'm-odd' end,
               jsonb_build_object('local_hash', 'h' || g, 'source', 'worker')
          from generate_series(1, 12) g;
      insert into public.ev (seq, mission, payload) values (13, 'm-odd', '{}');`], { encoding: "utf8" });
    assert.equal(ddl.status, 0, `schema failed: ${ddl.stderr}`);

    const script = join(dir, "drive.mjs");
    writeFileSync(script, `
      import { createClient } from ${JSON.stringify(pathToFileURL(CLIENT).href)};
      const sr = createClient();
      const out = {};
      const thrown = async (fn) => { try { await fn(); return null; } catch (e) { return String(e?.message || e); } };

      out.hashes = await sr.from("ev").select("local_hash:payload->>local_hash")
        .eq("mission", "m-even").in("payload->>local_hash", ["h2", "h4", "h5", "nope"]);
      out.byKey = await sr.from("ev").select("seq, payload->>source").eq("payload->>local_hash", "h7");
      out.missingKey = await sr.from("ev").select("seq").is("payload->>local_hash", null);
      out.page0 = await sr.from("ev").select("seq").order("seq", { ascending: true }).range(0, 4);
      out.page1 = await sr.from("ev").select("seq").order("seq", { ascending: true }).range(5, 9);
      out.page2 = await sr.from("ev").select("seq").order("seq", { ascending: true }).range(10, 14);
      out.limitAfterRange = await sr.from("ev").select("seq").order("seq").range(2, 9).limit(2);
      out.rangeOnWrite = await thrown(() => sr.from("ev").update({ mission: "x" }).eq("seq", 1).range(0, 1));
      out.stillOne = await sr.from("ev").select("mission").eq("seq", 1).maybeSingle();
      out.nestedThrows = await thrown(() => sr.from("ev").select("payload->'a'->>b"));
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

  it("report's dedupe read: the stored hashes come back under their alias, filtered on the JSON key", () => {
    assert.equal(result.hashes.error, null);
    assert.deepEqual(result.hashes.data.map((r) => r.local_hash).sort(), ["h2", "h4"],
      "h5 is the other mission's and `nope` is stored nowhere — neither may come back");
  });

  it("an unaliased key is named after the key; .eq and .is reach inside the JSON", () => {
    assert.deepEqual(result.byKey, { data: [{ seq: 7, source: "worker" }], error: null });
    assert.deepEqual(result.missingKey, { data: [{ seq: 13 }], error: null });
  });

  it(".range() pages the ordered rows, both ends inclusive, and a page past the end is short", () => {
    assert.deepEqual(result.page0.data.map((r) => r.seq), [1, 2, 3, 4, 5]);
    assert.deepEqual(result.page1.data.map((r) => r.seq), [6, 7, 8, 9, 10]);
    assert.deepEqual(result.page2.data.map((r) => r.seq), [11, 12, 13],
      "objectives_to_plan stops when a page is short — a full page here would scan forever");
  });

  it(".limit() after .range() keeps the offset and takes the last limit, as supabase-js's searchParams do", () => {
    assert.deepEqual(result.limitAfterRange.data.map((r) => r.seq), [3, 4]);
  });

  it("a page on a write THROWS rather than being dropped, and nothing was written", () => {
    assert.match(String(result.rangeOnWrite), /\.range\(\) on a update of ev is not translated/);
    assert.deepEqual(result.stillOne, { data: { mission: "m-odd" }, error: null });
  });

  it("a nested JSON path still THROWS — the translation is narrow on purpose", () => {
    assert.match(String(result.nestedThrows), /unsupported select projection/);
  });
});
