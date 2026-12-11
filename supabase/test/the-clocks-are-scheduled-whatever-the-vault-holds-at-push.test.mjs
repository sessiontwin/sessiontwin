/**
 * THE CLOCKS ARE SCHEDULED WHATEVER THE VAULT HOLDS AT PUSH (K1, PROD-GATES B8).
 *
 * `sessiontwin-advance`, `-schedules` and `-social-publish` were scheduled by
 * their migrations only if the clock's token was ALREADY in the vault when
 * `supabase db push` ran. A deploy that set the secrets afterwards — the order
 * `docs/DEPLOY-CONFIG.md` otherwise allows — ended with three clocks missing
 * from cron.job and nothing red: the push printed a NOTICE and exited 0.
 *
 * `db-matrices/clock-schedule.sql` stands in for pg_cron, pg_net and the vault
 * inside a rolled-back transaction on the cluster `npm run check:migrations`
 * leaves behind, applies the real migration file twice with no token set, and
 * runs each scheduled job's own command before and after the tokens arrive.
 * What it cannot prove: that real pg_cron fires the jobs — NOT_MEASURED until
 * the migration is pushed to a project with pg_cron and cron.job is read.
 * With no local PostgreSQL 16 on PATH this is skipped as NOT_MEASURED, never passed.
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
const MATRIX_SQL = join(HERE, "db-matrices", "clock-schedule.sql");

function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}

const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const SKIP_REASON = MISSING_TOOLS.length === 0
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; `
    + "scripts/migrations-apply-check.sh needs local PostgreSQL 16. The matrix "
    + "below is a real SQL assertion this suite cannot run without it.";

describe("the three token clocks, pushed before their tokens exist, on a real cluster", () => {
  it(
    "are scheduled once each, refuse by name while a token is missing, and call the plane once it is set",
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
        for (const label of ["clocks_scheduled_without_tokens", "clocks_refuse_without_tokens", "clocks_arm_when_tokens_set_after_push"]) {
          assert.match(combined, new RegExp(`matrix\\(${label}\\): ok`),
            `the ${label} matrix did not report ok — it may have run zero assertions`);
        }
        // The refusal is by name: each disarmed run says which secret it lacks.
        for (const secret of ["sessiontwin_advance_token", "sessiontwin_schedules_token", "sessiontwin_social_token"]) {
          assert.match(combined, new RegExp(`WARNING:.*vault secret ${secret} missing`),
            `no WARNING named ${secret} while it was missing — the job ran silently, or never ran`);
        }
      } finally {
        if (env && env.ST_PG_DATA) spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"]);
        if (env && env.ST_PG_TMP) rmSync(env.ST_PG_TMP, { recursive: true, force: true });
        rmSync(handoffDir, { recursive: true, force: true });
      }
    },
  );
});
