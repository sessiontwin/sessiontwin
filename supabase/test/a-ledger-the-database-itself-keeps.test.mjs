/**
 * A LEDGER THE DATABASE ITSELF KEEPS.
 *
 * The node suites beside this one execute the Stripe modules with ledger
 * STUBS that answer what Postgres would — a row, no row, 23505, an error.
 * That proves the modules act correctly on those answers. It proves nothing
 * about whether the database GIVES those answers: that `session_id` is
 * unique, that the guard refuses UPDATE / DELETE / TRUNCATE, that a license
 * fingerprint is a primary key, that anon cannot read a ledger or call
 * `health_signals()`, and that the four signals are NULL-and-named rather
 * than 0 when there is nothing to measure.
 *
 * Same discipline as `a-live-cluster-proves-what-source-shape-cannot`: the
 * gate (`scripts/migrations-apply-check.sh`) must pass first and lend its
 * cluster through ST_KEEP_CLUSTER; then
 * `db-matrices/money-ledgers-and-health-signals.sql` runs against it and
 * every block must print its own `matrix(<name>): ok`. Without local
 * PostgreSQL on PATH this is NOT_MEASURED and says so — it is not a pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SESSIONTWIN_ROOT = join(HERE, "..", "..");
const MATRIX_SQL = join(HERE, "db-matrices", "money-ledgers-and-health-signals.sql");

function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}
const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const SKIP_REASON = MISSING_TOOLS.length === 0
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; scripts/migrations-apply-check.sh needs local `
    + "PostgreSQL 16. The seven matrices below are real SQL assertions this suite cannot run without it, "
    + "not a check this suite is choosing to skip.";

/* `cascade` became `spent` + `spent-stays-spent` on 2026-09-17 when
 * 20260917140000 reversed what a deletion does to the two money ledgers: the
 * receipt now SURVIVES the company, orphaned, so one payment cannot be spent
 * twice by deleting and re-creating a workspace. The blocks grew; none was
 * dropped. */
const LABELS = ["checkout_redemptions", "license_activations", "stripe_events", "health_signals", "roles", "spent", "spent-stays-spent"];

describe("checkout_redemptions / license_activations / stripe_events / health_signals, asked of a real database", () => {
  it("runs the seven hand-verified matrices against a real throwaway cluster", { skip: SKIP_REASON, timeout: 300000 }, () => {
    const handoffDir = mkdtempSync(join(tmpdir(), "st-money-handoff-"));
    const keepFile = join(handoffDir, "cluster.env");
    let env = null;
    try {
      const applied = spawnSync("npm", ["run", "check:migrations"], {
        cwd: SESSIONTWIN_ROOT,
        env: { ...process.env, ST_KEEP_CLUSTER: keepFile },
        encoding: "utf8",
        timeout: 240000,
      });
      assert.equal(applied.status, 0, `the gate did not pass — NOT_MEASURED for every matrix below:\n${applied.stdout || ""}\n${applied.stderr || ""}`);
      assert.ok(existsSync(keepFile), "the gate exited 0 but left no ST_KEEP_CLUSTER handoff file");
      env = Object.fromEntries(readFileSync(keepFile, "utf8").trim().split("\n").filter(Boolean).map((line) => {
        const idx = line.indexOf("=");
        return [line.slice(0, idx), line.slice(idx + 1)];
      }));
      const matrix = spawnSync("psql", ["-h", env.ST_PG_SOCK, "-p", env.ST_PG_PORT, "-U", "postgres", "-d", env.ST_PG_DB, "-v", "ON_ERROR_STOP=1", "-f", MATRIX_SQL], { encoding: "utf8" });
      const combined = `${matrix.stdout || ""}\n${matrix.stderr || ""}`;
      assert.equal(matrix.status, 0, `a matrix raised against the real cluster:\n${combined}`);
      for (const label of LABELS) {
        assert.match(combined, new RegExp(`matrix\\(${label}\\): ok`), `the ${label} matrix did not report ok — it may have run zero assertions`);
      }
    } finally {
      if (env?.ST_PG_DATA) spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"], { stdio: "ignore" });
      if (env?.ST_PG_TMP) rmSync(env.ST_PG_TMP, { recursive: true, force: true });
      rmSync(handoffDir, { recursive: true, force: true });
    }
  });

  it("the matrix file asserts every label this suite requires, so a label cannot pass by absence", () => {
    const sql = readFileSync(MATRIX_SQL, "utf8");
    for (const label of LABELS) assert.match(sql, new RegExp(`\\\\echo matrix\\(${label}\\): ok`));
    assert.match(sql, /raise exception 'matrix\(checkout_redemptions\): a SECOND redemption/);
    assert.match(sql, /raise exception 'matrix\(health_signals\): tick_age_s should be NULL before any tick/);
    assert.match(sql, /perform public\.health_signals\(\);\s*raise exception 'matrix\(roles\): anon CALLED/);
  });
});
