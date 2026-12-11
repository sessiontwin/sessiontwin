/**
 * AN ACCOUNT CAN BE DELETED, ASKED OF A REAL DATABASE.
 *
 * `deletion.ts.test.mjs` proves `prepareAccountDeletion` / `finishAccountDeletion`
 * against hand-built duck-typed fakes — they never touch a foreign key. This
 * file runs `db-matrices/account-deletion.sql` against a real throwaway
 * PostgreSQL cluster with every migration applied, the way
 * `a-tenant-deletion-is-total-on-a-real-cluster.test.mjs` does for
 * `delete_workspace`: `npm run check:migrations` with `ST_KEEP_CLUSTER` first,
 * so the gate's own assertions pass, then the matrix.
 *
 * WHAT ONLY POSTGRES CAN SHOW: 20260830120000 declared
 * `founder_rulings.ruled_by uuid not null references auth.users (id) on
 * delete no action` — the one foreign key in this repository able to refuse
 * deleting a person outright. 20260924100000 changes it to `on delete set
 * null` and gives the append-only guard trigger exactly one exemption for the
 * UPDATE that carries out. Whether the constraint, the trigger and the
 * exemption's narrowness actually agree is not something any fake can answer;
 * only the database enforces a foreign key and fires a trigger on the
 * `on delete` action it names.
 *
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
const MATRIX_SQL = join(HERE, "db-matrices", "account-deletion.sql");

function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}

const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const HAVE_PG = MISSING_TOOLS.length === 0;
const SKIP_REASON = HAVE_PG
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; `
    + "scripts/migrations-apply-check.sh needs local PostgreSQL 16. The matrix "
    + "below is a real SQL assertion this suite cannot run without it, not a "
    + "check this suite is choosing to skip.";

describe("deleting the account, asked of a real cluster", () => {
  it(
    "the ruling survives the account, detached and unedited, and the exemption is narrow",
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
        assert.equal(matrix.status, 0, `the matrix raised against the real cluster:\n${combined}`);
        assert.match(combined, /matrix\(account_deletion\): ok/,
          "the matrix did not report ok — it may have run zero assertions");
      } finally {
        if (env && env.ST_PG_DATA) spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"]);
        if (env && env.ST_PG_TMP) rmSync(env.ST_PG_TMP, { recursive: true, force: true });
        rmSync(handoffDir, { recursive: true, force: true });
      }
    },
  );
});
