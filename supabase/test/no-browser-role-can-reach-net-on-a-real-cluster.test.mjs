/**
 * NO BROWSER ROLE CAN REACH net.*, ON A REAL CLUSTER (prod NET-REVOKE).
 *
 * On the live project (read-only select, 2026-09-30) every routine in pg_net's
 * `net` schema is executable by PUBLIC and the schema grants USAGE to PUBLIC,
 * anon and authenticated. Migration 20260930170000 revokes both from PUBLIC,
 * anon and authenticated, and grants them explicitly to postgres and
 * service_role. This file runs `db-matrices/net-revoke.sql` on the cluster
 * `npm run check:migrations` leaves behind, against a stand-in net schema with
 * the live grants (stock PostgreSQL has no pg_net):
 *
 *   A. applied by a runner that owns net — anon and authenticated are refused
 *      net.http_post, service_role is not, and the four real clocks still post
 *      when run as a NON-superuser holding only postgres's grants, the way
 *      pg_cron runs them on the hosted project;
 *   B. applied by a runner shaped like the hosted postgres — not the owner, no
 *      grant option — it revokes nothing, breaks nothing, and says NOT APPLIED.
 *
 * Without the migration the matrix is applied from an empty file and fails on
 * its first assertion. With no local PostgreSQL 16 on PATH the cluster half is
 * skipped as NOT_MEASURED, never passed.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SESSIONTWIN_ROOT = join(HERE, "..", "..");
const MIGRATIONS = join(HERE, "..", "migrations");
const MATRIX_SQL = join(HERE, "db-matrices", "net-revoke.sql");
const PREFIX = "20260930170000_";

function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}

function migrationPath() {
  const name = readdirSync(MIGRATIONS).find((f) => f.startsWith(PREFIX));
  return name ? join(MIGRATIONS, name) : null;
}

const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const HAVE_PG = MISSING_TOOLS.length === 0;
const SKIP_REASON = HAVE_PG
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; `
    + "scripts/migrations-apply-check.sh needs local PostgreSQL 16. The "
    + "matrix below is real SQL this suite cannot run without it, not a check "
    + "this suite is choosing to skip.";

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

describe("net.*, asked of a real cluster", () => {
  it(
    "browser roles are refused, service_role and the clocks are not, and a non-owner runner says NOT APPLIED",
    { skip: SKIP_REASON, timeout: 300000 },
    () => {
      const handoffDir = mkdtempSync(join(tmpdir(), "st-cluster-handoff-"));
      const keepFile = join(handoffDir, "cluster.env");
      // psql's \i takes the path unquoted, and this repository lives under a
      // path with spaces in it, so the matrix reads a copy. With the migration
      // absent the copy is empty and the matrix still runs, so the red names
      // the grant still standing rather than a missing file.
      const mig = join(handoffDir, "migration.sql");
      const source = migrationPath();
      writeFileSync(mig, source ? readFileSync(source, "utf8") : "");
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
          "-v", "ON_ERROR_STOP=1", "-v", `MIG=${mig}`, "-f", MATRIX_SQL,
        ], { encoding: "utf8" });
        const combined = `${matrix.stdout || ""}\n${matrix.stderr || ""}`;
        assert.equal(matrix.status, 0, `a matrix raised against the real cluster:\n${combined}`);
        for (const label of [
          "net_baseline_is_live",
          "net_grants",
          "net_anon_refused",
          "net_anon_cannot_read_responses",
          "net_anon_cannot_queue_directly",
          "net_authenticated_refused",
          "net_service_role_posts",
          "net_clocks_need_a_project",
          "net_clocks_still_post",
          "net_non_owner_runner_changes_nothing",
        ]) {
          assert.match(combined, new RegExp(`matrix\\(${label}\\): ok`),
            `the ${label} matrix did not report ok — it may have run zero assertions`);
        }
        // Scenario A applied it; scenario B must say it did not, in its own words.
        assert.equal(count(combined, "net_revoke: APPLIED"), 1,
          `expected exactly one APPLIED (the owner's run):\n${combined}`);
        assert.equal(count(combined, "net_revoke: NOT APPLIED"), 1,
          `expected exactly one NOT APPLIED (the non-owner's run), never silence:\n${combined}`);
        assert.match(combined, /net_revoke: NOT APPLIED — \d+ grant\(s\) still reach a browser role[\s\S]*?owner: supabase_admin/,
          "the non-owner run did not name the grants still standing and the owner who can remove them");
      } finally {
        if (env && env.ST_PG_DATA) spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"]);
        if (env && env.ST_PG_TMP) rmSync(env.ST_PG_TMP, { recursive: true, force: true });
        rmSync(handoffDir, { recursive: true, force: true });
      }
    },
  );
});

describe("net.*, asked of the migration that revokes it", () => {
  it("exists once, grants before it revokes, and is a no-op where there is no net schema", () => {
    const path = migrationPath();
    assert.ok(path, `migration ${PREFIX}* is missing`);
    const names = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
    assert.equal(names.filter((f) => f.startsWith(PREFIX)).length, 1, `two migrations share the version ${PREFIX}`);
    const sql = readFileSync(path, "utf8");
    assert.match(sql, /if pg_catalog\.to_regnamespace\('net'\) is null then\s*raise notice '[^']*';\s*return;/,
      "the migration is not guarded on the net schema existing — it would fail on a plane without pg_net");
    assert.ok(sql.indexOf("grant usage on schema net to postgres, service_role")
      < sql.indexOf("revoke usage on schema net from public, anon, authenticated"),
      "the grants to postgres and service_role must come before the revokes");
  });
});
