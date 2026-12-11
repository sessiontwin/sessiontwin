/**
 * NO BROWSER ROLE HOLDS A TABLE PRIVILEGE (SEC-29).
 *
 * Every policy in `public` is `using (false)` for anon and authenticated; the
 * browser roles need no table privilege. Supabase's default grants them ALL,
 * TRUNCATE included, and RLS does not govern TRUNCATE: as anon it succeeded on
 * 24 tables in the audit's local cluster.
 *
 * The EXECUTED half is `npm run check:migrations`
 * (scripts/migrations-apply-check.sh), which stubs the hosted default grant,
 * applies every migration, and then asks the catalog (0 table/sequence
 * privileges for anon/authenticated) and the database (TRUNCATE as each role
 * is refused 42501). Measured 2026-11-13 on PostgreSQL 16.15: without
 * 20261113120000 the gate exits 3 with "browser roles still hold 672 table
 * privilege(s)"; with it, it passes. That needs a local PostgreSQL and a
 * non-root user, so it is not part of `npm run test:supabase`.
 *
 * This file is the source half, so the suite goes red if the migration, the
 * default-privilege change, or the gate's check disappears, or if a later
 * migration hands a table privilege back.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const MIG_DIR = join(REPO, "supabase", "migrations");
const ALL = readdirSync(MIG_DIR).filter((f) => f.endsWith(".sql")).sort();
const sql = (f) => readFileSync(join(MIG_DIR, f), "utf8").replace(/--[^\n]*/g, "").replace(/\s+/g, " ").toLowerCase();

const REVOKE_TABLES = /revoke all on all tables in schema public from anon, authenticated;/;
const REVOKE_SEQS = /revoke all on all sequences in schema public from anon, authenticated;/;
const DEFAULT_TABLES = /alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;/;
const DEFAULT_SEQS = /alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;/;

const revoker = ALL.filter((f) => REVOKE_TABLES.test(sql(f))).pop();

describe("a migration takes every table privilege in public from the browser roles", () => {
  it("revokes all on every table and sequence, and changes the defaults for tables created later", () => {
    assert.ok(revoker, "no migration revokes all table privileges in public from anon and authenticated (SEC-29)");
    const body = sql(revoker);
    assert.match(body, REVOKE_SEQS, `${revoker} leaves sequence privileges with the browser roles`);
    assert.match(body, DEFAULT_TABLES, `${revoker} leaves the default grant, so the next table is open again`);
    assert.match(body, DEFAULT_SEQS, `${revoker} leaves the default sequence grant`);
  });

  it("no migration after it hands a table or sequence privilege back to a browser role", () => {
    assert.ok(revoker);
    const later = ALL.filter((f) => f > revoker);
    const giveBack = /\bgrant\b[^;]*\bon\b(?! function| all functions| schema)[^;]*\bto\b[^;]*\b(anon|authenticated|public)\b/;
    const defaultsBack = /alter default privileges[^;]*\bgrant\b[^;]*\bon (tables|sequences)\b[^;]*\b(anon|authenticated|public)\b/;
    const offenders = later.filter((f) => giveBack.test(sql(f)) || defaultsBack.test(sql(f)));
    assert.deepEqual(offenders, [], "a later migration grants a browser role a table privilege again");
  });

  it("CONTROL — the give-back pattern catches a re-grant", () => {
    const giveBack = /\bgrant\b[^;]*\bon\b(?! function| all functions| schema)[^;]*\bto\b[^;]*\b(anon|authenticated|public)\b/;
    assert.ok(giveBack.test("grant select on table public.missions to anon;"));
    assert.ok(giveBack.test("grant all on all tables in schema public to authenticated;"));
    assert.ok(!giveBack.test("grant execute on function public.f() to service_role;"));
  });
});

describe("the migration gate measures it, against the hosted default", () => {
  const gate = readFileSync(join(REPO, "scripts", "migrations-apply-check.sh"), "utf8");

  it("the stub carries the platform's default ALL-on-tables grant (or the check could not fail)", () => {
    assert.match(gate, /alter default privileges for role postgres in schema public\s+grant all on tables to anon, authenticated, service_role;/);
  });

  it("asks the catalog and tries TRUNCATE as each browser role, BEFORE the tenancy re-grant", () => {
    const check = gate.indexOf("proving no browser role holds a table privilege");
    const regrant = gate.indexOf("grant select, insert, update, delete on all tables in schema public to anon, authenticated;");
    assert.ok(check > 0, "the gate no longer checks SEC-29");
    assert.ok(regrant > 0 && check < regrant, "the SEC-29 check runs after the gate re-grants — it would measure the scaffolding");
    const block = gate.slice(check, regrant);
    assert.match(block, /information_schema\.role_table_grants/);
    assert.match(block, /truncate public\.\w+/);
    assert.match(block, /exception when insufficient_privilege/);
  });
});
