/**
 * TENANT DELETION IS TOTAL — ASKED OF A REAL DATABASE.
 *
 * `a-deleted-company-leaves-one-row-saying-so.test.mjs` proves the HANDLER
 * against `supabase-fake.js`, and that fake COPIES the cascade every tenant
 * table declares. A copy proves the handler counted and measured; it cannot
 * prove PostgreSQL walks `on delete cascade` through the append-only guards
 * on mission_outcomes and twin_snapshots (which refuse a direct delete and
 * permit exactly the cascaded one), nor that `workspace_deletions` refuses
 * UPDATE, DELETE and TRUNCATE and hands a browser role nothing.
 *
 * This file does, the way a-live-cluster-proves-what-source-shape-cannot does:
 * it runs `npm run check:migrations` with ST_KEEP_CLUSTER so the gate's own
 * assertions pass first, then runs `db-matrices/workspace-deletion.sql`
 * against that cluster and requires both matrices to print their own `ok`.
 * Without local PostgreSQL on PATH it SKIPS and says NOT_MEASURED — never a
 * quiet pass.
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
const MATRIX_SQL = join(HERE, "db-matrices", "workspace-deletion.sql");

function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}

const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const HAVE_PG = MISSING_TOOLS.length === 0;
const SKIP_REASON = HAVE_PG
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; `
    + "scripts/migrations-apply-check.sh needs local PostgreSQL 16. The two "
    + "matrices below are real SQL assertions this suite cannot run without it, "
    + "not a check this suite is choosing to skip.";

describe("one delete on the root row, asked of a real cluster", () => {
  it(
    "walks every workspace_id table through the guards, and the audit row survives everything",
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
          "scripts/migrations-apply-check.sh did not pass — NOT_MEASURED for both matrices, not a false pass:\n"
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
        for (const label of ["workspace_cascade", "workspace_deletions"]) {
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
