/**
 * A ROW OF NULLS IS NOT A YES.
 *
 * Measured live 2026-08-17 and recorded in
 * `20260817040000_claim_knows_the_fleet_kind.sql`: a plpgsql function declared
 * `returns public.<table>` whose `returning … into` matches NO ROW leaves the
 * record as a COMPOSITE OF NULLS, not NULL. PostgREST hands that back as an
 * object, and an object is truthy — so an Edge guard shaped
 * `if (error || !data)` reads "nothing happened" as "it worked". That day the
 * claim path was fixed on both sides: the function answers NULL, and the caller
 * requires an id.
 *
 * FIVE MORE FUNCTIONS HAD THE IDENTICAL SHAPE AND NONE WERE GUARDED. The one
 * that mattered is `reserve_mission_run`, whose WHERE clause IS the free-plan
 * cap:
 *
 *     plan = 'founder' or runs_limit is null or runs_used < runs_limit
 *
 * Every non-admin signup is created `plan: "free"`, `runs_limit: 3`
 * (workspace/index.ts). A workspace that had used its three runs matched
 * nothing — so `runs_used` was not incremented, the function returned a row of
 * nulls, `!reserved` was false, and the 402 never fired. The cap did not cap.
 * The empty composite was even visible in the success payload, which reports
 * `plan: reserved.plan` and `usage: { used: reserved.runs_used, … }` — all null.
 *
 * WHICH HALF IS THE GUARD (audit F112, measured 2026-09-29). The function-side
 * `if m.id is null then return null` does NOT make PostgREST answer null.
 * PostgREST calls a composite-returning function in FROM position, and
 * `select * from f()` over a NULL composite is still ONE row whose every
 * column is null — measured on PostgreSQL 16: `row_to_json(x) from f() x`
 * gives {"id":null,"v":null}. So the database guard is defence in depth only,
 * and the Edge caller reading `?.id` is the guard that decides. That is why the
 * Edge half below is not a list of known guard spellings: it finds every call
 * of every such function and asks what its NEAREST guard reads. The list it
 * replaced matched only `if (hbErr || !hb…)` and never saw the three
 * `if (hbErr) …; if (!hb)` heartbeat guards in report/index.ts, which read
 * truthiness (until audit F111), while it reported "every
 * claim_mission_heartbeat guard requires an id (1)". It also never looked at
 * redeem_device_pair, whose `!won` guard read truthiness too.
 *
 * This test is a source-level guard because the defect is structural: no
 * fixture can be written for it without a live Postgres, and the property that
 * has to hold is "every function of this shape, and every caller of it", not
 * "this one call". Both halves are asserted, and the first block asserts the
 * arithmetic of the trap itself against the two guard shapes so that the reason
 * is executable rather than only described.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const MIGRATIONS = readdirSync(join(ROOT, "migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort();

/**
 * Every `create or replace function public.X(...) returns public.<table>` that
 * a migrated database still HAS, in migration order, latest definition winning.
 *
 * A later `drop function` removes it again. Without that step this scan reported
 * `claim_mission` (control_plane.sql) as an unguarded function — and that one is
 * dropped twice by `harden_cas.sql`, so it exists in no migrated database. It
 * would have been a finding about a function that is not there, which is the
 * shape of report this repository has paid for before.
 */
function liveTableReturningFunctions() {
  const byName = new Map();
  for (const file of MIGRATIONS) {
    const sql = read(join("migrations", file));
    const events = [];
    // The parameter list may not run into the next definition: `[\s\S]*?`
    // alone let `device_pairing_poll(...) returns jsonb` swallow the
    // `redeem_device_pair(...) returns public.workspaces` after it in the same
    // file and report the poll as a table-returning function.
    const create = /create or replace function public\.(\w+)\s*\(((?:(?!create or replace function)[\s\S])*?)\)\s*\nreturns public\.(\w+)/g;
    let m;
    while ((m = create.exec(sql)) !== null) {
      const start = m.index;
      const end = sql.indexOf("\n$$;", start);
      assert.ok(end > start, `HARNESS: ${file}: ${m[1]} has no body terminator`);
      events.push({ at: start, kind: "create", name: m[1], table: m[3], body: sql.slice(start, end), file });
    }
    const drop = /drop function if exists public\.(\w+)\s*\(/g;
    while ((m = drop.exec(sql)) !== null) {
      events.push({ at: m.index, kind: "drop", name: m[1] });
    }
    events.sort((a, b) => a.at - b.at);
    for (const e of events) {
      if (e.kind === "create") byName.set(e.name, e);
      else byName.delete(e.name);
    }
  }
  return [...byName.values()];
}

/**
 * EVERY FILE THAT CALLS ONE, DISCOVERED. Until 2026-09-30 the callers were a
 * hand list — workspace, report, verify — and `verify/index.ts` calls no
 * table-returning function at all, so its test walked an EMPTY list of sites
 * and passed: a check that could not fail. The list is now every
 * `.ts` file under `supabase/functions/` whose text calls `.rpc("<fn>"` on any
 * receiver for a live table-returning function, and each file in it must
 * yield at least one site. Computed here, at module level, never in a
 * describe body — a throw here fails the file.
 */
const TABLE_FNS = liveTableReturningFunctions().map((f) => f.name);
const rpcCallOf = (fn) => new RegExp(String.raw`\.rpc\(\s*["'\x60]` + fn + String.raw`["'\x60]`, "g");
function rpcCallerFiles(fnNames) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === "node_modules") continue;
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else if (name.endsWith(".ts")) {
        const src = readFileSync(abs, "utf8");
        if (fnNames.some((fn) => rpcCallOf(fn).test(src))) out.push(relative(ROOT, abs).split(sep).join("/"));
      }
    }
  };
  walk(join(ROOT, "functions"));
  return out;
}
const SOURCES = rpcCallerFiles(TABLE_FNS);

describe("PREMISE — the two guard shapes, on the value the trap actually produces", () => {
  // What PostgREST hands back for a `returns public.missions` that matched
  // nothing: every column present, every value null. Truthy.
  const rowOfNulls = { id: null, status: null, goal: null, lease_holder: null };
  const realRow = { id: "1af99a8e-1d77-4b6a-95bf-398f0b377b0e", status: "running" };

  it("truthiness cannot tell them apart — this is the whole defect", () => {
    assert.equal(Boolean(rowOfNulls), true, "the empty composite is truthy");
    assert.equal(!rowOfNulls, false, "so `!data` answers 'it worked'");
    assert.equal(!realRow, false);
  });

  it("the identity can", () => {
    assert.equal(!rowOfNulls?.id, true, "`!data?.id` refuses the empty composite");
    assert.equal(!realRow?.id, false, "and still accepts a real row");
    assert.equal(!undefined?.id, true, "and a genuinely absent answer");
    assert.equal(!null?.id, true);
  });
});

describe("every function that returns a table row answers NULL when it changed nothing — defence in depth; the Edge id guard below is the one that decides", () => {
  const fns = liveTableReturningFunctions();

  it("HARNESS — the migration scan found the functions at all", () => {
    const names = fns.map((f) => f.name).sort();
    for (const expected of [
      "claim_mission_first",
      "claim_mission_heartbeat",
      "close_mission",
      "redeem_device_pair",
      "release_mission_lease",
      "release_mission_run",
      "reserve_mission_run",
    ]) {
      assert.ok(names.includes(expected), `${expected} was not found by the scan`);
    }
    assert.equal(
      names.includes("claim_mission"),
      false,
      "the scan is reporting a function harden_cas.sql drops — it does not exist in a migrated database",
    );
  });

  for (const fn of liveTableReturningFunctions()) {
    it(`${fn.name} (${fn.file}) refuses to return a row of nulls`, () => {
      assert.match(
        fn.body,
        /if\s+\w+\.id\s+is\s+null\s+then\s+return\s+null;/,
        `${fn.name} returns public.${fn.table} with no id guard — a no-op reaches the Edge as an object`,
      );
    });
  }
});

describe("and every Edge caller asks for the identity, not for truthiness", () => {
  /** Every `sr.rpc("<fn>"` of a table-returning function, and the guard that
   * judges its answer: the first `if (` after the call that negates the
   * destructured data variable, looked for only up to the next `sr.rpc(`.
   * A call whose answer is discarded (`await sr.rpc(...)` as a statement) has
   * nothing to guard. Any other call shape is reported, never skipped. */
  function rpcAnswerGuards(src, fnNames) {
    const sites = [];
    const unscanned = [];
    for (const fn of fnNames) {
      /* Counted on ANY receiver and quote, so a call this scan cannot read
       * (`client.rpc(`, a single-quoted name) is reported as unscanned, never skipped. */
      const every = (src.match(rpcCallOf(fn)) || []).length;
      const discarded = (src.match(new RegExp(`^\\s*await sr\\.rpc\\("${fn}"`, "gm")) || []).length;
      const destructure = new RegExp(`const \\{ data(?:: (\\w+))?, error(?:: \\w+)? \\} = await sr\\.rpc\\("${fn}"`, "g");
      let m;
      let found = 0;
      while ((m = destructure.exec(src)) !== null) {
        found += 1;
        const v = m[1] || "data";
        const line = src.slice(0, m.index).split("\n").length;
        const after = src.slice(m.index + m[0].length);
        const next = after.indexOf("sr.rpc(");
        const window = next >= 0 ? after.slice(0, next) : after;
        const guard = window.match(new RegExp(`if \\([^\\n]*?!${v}(\\?\\.id)?\\b[^\\n]*`));
        sites.push({ fn, line, v, guard: guard ? guard[0] : null, readsId: Boolean(guard && guard[1] === "?.id") });
      }
      if (found + discarded !== every) unscanned.push(`${fn}: ${every - found - discarded} call(s) in a shape this scan cannot read`);
    }
    return { sites, unscanned };
  }

  it("HARNESS — the caller files are discovered, and include the two known callers", () => {
    assert.ok(TABLE_FNS.length >= 7, `HARNESS: only ${TABLE_FNS.length} table-returning functions found`);
    for (const known of ["functions/workspace/index.ts", "functions/report/index.ts"]) {
      assert.ok(SOURCES.includes(known), `HARNESS: ${known} calls table-returning functions and was not discovered`);
    }
  });

  it("HARNESS — the call scan sees the heartbeat calls the old guard list could not", () => {
    const fnNames = liveTableReturningFunctions().map((f) => f.name);
    const { sites } = rpcAnswerGuards(read("functions/report/index.ts"), fnNames);
    const heartbeats = sites.filter((s) => s.fn === "claim_mission_heartbeat");
    assert.ok(heartbeats.length >= 4, `expected every heartbeat call in report/index.ts, found ${heartbeats.length}`);
    assert.ok(sites.some((s) => s.fn === "claim_mission_first"), "the fresh claim was not found");
    assert.ok(sites.some((s) => s.fn === "close_mission"), "close was not found");
  });

  for (const rel of SOURCES) {
    it(`${rel}: every answer of a table-returning function is judged by its id`, () => {
      const fnNames = liveTableReturningFunctions().map((f) => f.name);
      const { sites, unscanned } = rpcAnswerGuards(read(rel), fnNames);
      assert.deepEqual(unscanned, [], `${rel}: a call escapes the scan`);
      assert.ok(sites.length > 0,
        `${rel}: the scan found NO call site of a table-returning function — it has stopped reading, not started passing`);
      for (const s of sites) {
        assert.ok(s.guard, `${rel}:${s.line} ${s.fn} — no guard reads \`${s.v}\` before the next RPC`);
        assert.ok(s.readsId, `${rel}:${s.line} ${s.fn} — \`${s.guard.trim()}\` reads truthiness; a row of nulls passes it`);
      }
    });
  }

  it("report close and release refuse a no-op RPC answer", () => {
    const src = read("functions/report/index.ts");
    assert.match(src, /if \(error \|\| !data\?\.id\) return json\(\{ error: "close refused/);
    assert.match(src, /if \(error \|\| !data\?\.id\) return json\(\{ error: "release refused/);
    assert.doesNotMatch(
      src,
      /if \(error \|\| !data\) return json\(\{ error: "(close|release) refused/,
      "a close that touched no row is still reported as a close",
    );
  });

  it("the free-plan cap is a cap: no reserve guard anywhere reads truthiness", () => {
    for (const rel of SOURCES) {
      const src = read(rel);
      assert.doesNotMatch(
        src,
        /!(reserved|fleetReserved)\)/,
        `${rel} still gates billing on a truthy row — the 402 cannot fire`,
      );
    }
  });
});
