/**
 * NO BROWSER ROLE CAN CALL A GUARD, ON A REAL CLUSTER (prod ADV-SEC-2).
 *
 * The Supabase advisor (0028/0029) found nine SECURITY DEFINER trigger guards
 * that anon and authenticated could execute through /rest/v1/rpc. This file
 * runs `db-matrices/definer-guards.sql` on the cluster
 * `npm run check:migrations` leaves behind — a gate that now reproduces the
 * hosted default function grant, so the cluster starts where production did.
 * It asks that neither browser role holds EXECUTE, that a direct call is
 * refused for want of it, and that every guard still fires for a role that
 * holds EXECUTE on none of them. With no local PostgreSQL 16 on PATH it is
 * skipped as NOT_MEASURED, never passed.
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
const MATRIX_SQL = join(HERE, "db-matrices", "definer-guards.sql");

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

describe("the nine security definer guards, asked of a real cluster", () => {
  it(
    "no browser role can execute or call a guard, and every guard still fires without EXECUTE",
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
        for (const label of ["definer_guards_grants", "definer_guards_anon_call", "definer_guards_still_fire"]) {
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
