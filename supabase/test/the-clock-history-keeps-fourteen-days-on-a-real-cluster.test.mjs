/**
 * THE CLOCK HISTORY KEEPS FOURTEEN DAYS, ON A REAL CLUSTER (prod CRON-1).
 *
 * pg_cron never deletes a cron.job_run_details row; the live table held 12,917
 * of them on 2026-09-29, growing by 576 a day. Migration 20260930160100 adds
 * `public.purge_cron_run_details()` and schedules it daily where pg_cron exists.
 * This file runs `db-matrices/cron-history.sql` on the cluster
 * `npm run check:migrations` leaves behind: the purge deletes what is older
 * than fourteen days and nothing younger, refuses a keep under a day, and no
 * browser role can run it. Stock PostgreSQL has no pg_cron, so the SCHEDULE is
 * asked of the migration's text below and is NOT_MEASURED here until the push
 * and a read of cron.job. With no local PostgreSQL 16 on PATH the cluster half
 * is skipped as NOT_MEASURED, never passed.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SESSIONTWIN_ROOT = join(HERE, "..", "..");
const MATRIX_SQL = join(HERE, "db-matrices", "cron-history.sql");

function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}

const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const HAVE_PG = MISSING_TOOLS.length === 0;
const SKIP_REASON = HAVE_PG
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; `
    + "scripts/migrations-apply-check.sh needs local PostgreSQL 16. The "
    + "matrix below is real SQL this suite cannot run without it, not a check "
    + "this suite is choosing to skip.";

describe("the clock history, asked of a real cluster", () => {
  it(
    "the purge keeps fourteen days, refuses less than one, and no browser role can run it",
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
        assert.equal(matrix.status, 0, `a matrix raised against the real cluster:\n${combined}`);
        for (const label of ["cron_history_purge", "cron_history_grants", "cron_history_no_cron"]) {
          assert.match(combined, new RegExp(`matrix\\(${label}\\): ok`),
            `the ${label} matrix did not report ok — it may have run zero assertions`);
        }
      } finally {
        if (env && env.ST_PG_DATA) spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"]);
        if (env && env.ST_PG_TMP) rmSync(env.ST_PG_TMP, { recursive: true, force: true });
        rmSync(handoffDir, { recursive: true, force: true });
      }
    },
  );
});

describe("the clock history, asked of the migration that schedules it", () => {
  it("schedules the purge daily, only where pg_cron exists, by a command that names the function", () => {
    const dir = join(HERE, "..", "migrations");
    const name = readdirSync(dir).find((f) => f.startsWith("20260930160100_"));
    assert.ok(name, "migration 20260930160100 is missing");
    const sql = readFileSync(join(dir, name), "utf8");
    assert.match(sql, /create or replace function public\.purge_cron_run_details\(p_keep interval default interval '14 days'\)/,
      "the purge function's default keep is not fourteen days");
    assert.match(sql, /where name = 'pg_cron'\) into has_cron;\s*if not has_cron then[\s\S]*?return;/,
      "the schedule is not guarded on pg_cron being available — the migration would fail on a plane without it");
    assert.match(sql, /perform cron\.schedule\(\s*'sessiontwin-cron-history',\s*'47 3 \* \* \*',\s*'select public\.purge_cron_run_details\(\)'\s*\)/,
      "the job is not scheduled daily as sessiontwin-cron-history calling public.purge_cron_run_details()");
    assert.match(sql, /if exists \(select 1 from cron\.job where jobname = 'sessiontwin-cron-history'\) then\s*perform cron\.unschedule\('sessiontwin-cron-history'\);/,
      "a re-run would schedule the job twice");
  });
});
