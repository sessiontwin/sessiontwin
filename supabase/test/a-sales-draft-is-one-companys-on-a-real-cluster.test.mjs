/**
 * A SALES DRAFT WAITS FOR THEM, ONE CARD AT A TIME, AND IS ONE COMPANY'S — ON A
 * REAL CLUSTER, AFTER EVERY MIGRATION.
 *
 * `20261021090000_a_sales_draft_waits_for_her_and_nothing_here_sends_it.sql`
 * creates `sales_offers`, `sales_leads`, `sales_batches` and `sales_drafts`,
 * the relations `sales_draft_work` / `sales_draft_submit` read and write
 * (supabase/functions/_shared/sales-draft-edge.ts). Two of the handler's
 * promises rest on the DATABASE, not on the handler, so they are asked of a
 * database: one card in Needs You at a time (a racing second submit's batch
 * is 23505, which the handler answers 409 and takes its card back), and no
 * row that names another company's objective, employee, card, batch or lead.
 * The fake plane the handler tests run on models the first and cannot model
 * the second.
 *
 * HOW. Exactly as a-customer-case-is-one-companys-on-a-real-cluster.test.mjs:
 * it spawns `npm run check:migrations` with ST_KEEP_CLUSTER — every migration
 * on disk applied to a throwaway PostgreSQL 16 cluster, the script's own
 * tenancy, definer and cascade-index sweeps passed — and runs
 * supabase/test/db-matrices/sales-drafts.sql there. Each block of the matrix
 * raises unless its refusal came back with the SQLSTATE asked for, and prints
 * its own ok line only on success; this file requires every one by name.
 * `after` owns the shutdown.
 *
 * AND THE WORDS. The batch status the table accepts is read back with
 * pg_get_constraintdef and compared with the handler's SALES_BATCH_STATUSES.
 *
 * WHAT THIS DOES NOT CLAIM. The hosted plane: NOT_MEASURED — nothing here was
 * pushed. initdb refuses to run as root; where it cannot run, or
 * initdb/pg_ctl/psql are missing, every case fails or SKIPS with that reason —
 * NOT_MEASURED, never a pass.
 */
import { after, before, it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SESSIONTWIN_ROOT = join(HERE, "..", "..");
const MATRIX_SQL = join(HERE, "db-matrices", "sales-drafts.sql");

function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}

const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const SKIP_REASON = MISSING_TOOLS.length === 0
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; scripts/migrations-apply-check.sh needs local PostgreSQL 16. `
    + "The matrix below is real SQL this suite cannot run without it.";

const cluster = { env: null, error: null, handoffDir: null };

function bringUpCluster() {
  cluster.handoffDir = mkdtempSync(join(tmpdir(), "st-cluster-handoff-"));
  const keepFile = join(cluster.handoffDir, "cluster.env");
  const applied = spawnSync("npm", ["run", "check:migrations"], {
    cwd: SESSIONTWIN_ROOT,
    env: { ...process.env, ST_KEEP_CLUSTER: keepFile },
    encoding: "utf8",
    timeout: 240000,
  });
  assert.equal(
    applied.status,
    0,
    "scripts/migrations-apply-check.sh did not pass — NOT_MEASURED for every case below, not a false pass:\n"
      + `${applied.stdout || ""}\n${applied.stderr || ""}`,
  );
  assert.ok(existsSync(keepFile), "the script exited 0 but left no ST_KEEP_CLUSTER handoff file");
  cluster.env = Object.fromEntries(
    readFileSync(keepFile, "utf8").trim().split("\n").filter(Boolean).map((line) => {
      const idx = line.indexOf("=");
      return [line.slice(0, idx), line.slice(idx + 1)];
    }),
  );
}

function clusterEnv() {
  if (cluster.error) throw cluster.error;
  assert.ok(cluster.env, "HARNESS: before() handed over no cluster and recorded no reason");
  return cluster.env;
}

function psqlArgs(env, extra) {
  return ["-h", env.ST_PG_SOCK, "-p", env.ST_PG_PORT, "-U", "postgres", "-d", env.ST_PG_DB, "-v", "ON_ERROR_STOP=1", ...extra];
}

const LABELS = [
  "sd_one_card_at_a_time",
  "sd_decided_iff",
  "sd_vocabulary",
  "sd_one_company",
  "sd_draft_bounds",
  "sd_one_draft_per_lead",
  "sd_lead_consent",
  "sd_browser_roles",
  "sd_company_deletion",
];

describe("sales_offers, sales_leads, sales_batches and sales_drafts, asked of a real database after every migration", () => {
  before(() => {
    if (SKIP_REASON) return;
    try {
      bringUpCluster();
    } catch (err) {
      cluster.error = err;
    }
  }, { timeout: 300000 });

  after(() => {
    const env = cluster.env;
    if (env && env.ST_PG_DATA) spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"]);
    if (env && env.ST_PG_TMP) rmSync(env.ST_PG_TMP, { recursive: true, force: true });
    if (cluster.handoffDir) rmSync(cluster.handoffDir, { recursive: true, force: true });
  });

  it(
    "every refusal by SQLSTATE: one waiting card per company, decided iff not waiting, the handler's words, one company, the draft bounds, one draft per lead, the consent columns, the browser roles, and deletion",
    { skip: SKIP_REASON, timeout: 300000 },
    () => {
      const env = clusterEnv();
      const matrix = spawnSync("psql", psqlArgs(env, ["-f", MATRIX_SQL]), { encoding: "utf8" });
      const combined = `${matrix.stdout || ""}\n${matrix.stderr || ""}`;
      assert.equal(matrix.status, 0, `the sales-drafts matrix raised against the real cluster:\n${combined}`);
      for (const label of LABELS) {
        assert.match(combined, new RegExp(`matrix\\(${label}\\): ok`), `the ${label} block did not report ok — it may have run zero assertions`);
      }
    },
  );

  it("the batch words the table accepts are exactly the handler's", { skip: SKIP_REASON, timeout: 60000 }, async () => {
    const env = clusterEnv();
    const r = spawnSync("psql", psqlArgs(env, ["-At", "-c",
      "select pg_get_constraintdef(oid) from pg_constraint where conname = 'sales_batches_status_check' and conrelid = 'public.sales_batches'::regclass"]),
    { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const db = [...r.stdout.matchAll(/'([^']*)'::text/g)].map((m) => m[1]).sort();
    const edge = await import(pathToFileURL(join(SESSIONTWIN_ROOT, "supabase/functions/_shared/sales-draft-edge.ts")).href);
    assert.deepEqual(db, [...edge.SALES_BATCH_STATUSES].sort());
  });
});
