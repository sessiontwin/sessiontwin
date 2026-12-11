/**
 * AN EMPLOYEE'S ROSTER SLUG IS A SHAPE THE DATABASE TAKES — ON A REAL
 * CLUSTER, AFTER EVERY MIGRATION.
 *
 * `20261021120000_an_employee_names_the_roster_role_she_runs_as.sql` adds
 * `agents.roster_slug`, `roster_slug_source`, `roster_fit` and `roster_gap`
 * (docs/launch/integration/ROSTER-WIRING.md §6 Step 2). The handler
 * (_shared/roster-map.ts) checks that a slug is one of the roster's 64; the
 * DATABASE is what keeps every writer — a handler, a backfill, a browser
 * session's own update, a hand in the SQL editor — from storing a slug that
 * could become a flag or a path on the machine (`--agent`, `../x`), a word the
 * handler never writes, a gap that carries a slug, or a slug nobody is
 * recorded as having chosen. supabase-fake.js models none of those CHECKs, so
 * they are asked of a database.
 *
 * HOW. Exactly as a-sales-draft-is-one-companys-on-a-real-cluster.test.mjs:
 * `npm run check:migrations` with ST_KEEP_CLUSTER, then
 * supabase/test/db-matrices/agent-roster.sql. Each block raises unless its
 * refusal came back as 23514 and prints its ok line only on success; this
 * file requires every one by name. `after` owns the shutdown.
 *
 * AND THE WORDS. The fit and source words the table accepts are read back
 * with pg_get_constraintdef and compared with ROSTER_FITS / ROSTER_SOURCES.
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
const MATRIX_SQL = join(HERE, "db-matrices", "agent-roster.sql");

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
  "ar_accepted",
  "ar_slug_shape",
  "ar_vocabulary",
  "ar_fit_agrees",
  "ar_decided",
  "ar_gap_length",
];

function constraintWords(env, name) {
  const r = spawnSync("psql", psqlArgs(env, ["-At", "-c",
    `select pg_get_constraintdef(oid) from pg_constraint where conname = '${name}' and conrelid = 'public.agents'::regclass`]),
  { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const words = [...r.stdout.matchAll(/'([^']*)'::text/g)].map((m) => m[1]).sort();
  assert.ok(words.length > 0, `HARNESS: ${name} was not found, or names no words:\n${r.stdout}`);
  return words;
}

describe("agents' roster columns, asked of a real database after every migration", () => {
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
    "every refusal by SQLSTATE: the slug's shape, the words, a fit that disagrees with its slug, a choice nobody made, and the gap's length",
    { skip: SKIP_REASON, timeout: 300000 },
    () => {
      const env = clusterEnv();
      const matrix = spawnSync("psql", psqlArgs(env, ["-f", MATRIX_SQL]), { encoding: "utf8" });
      const combined = `${matrix.stdout || ""}\n${matrix.stderr || ""}`;
      assert.equal(matrix.status, 0, `the agent-roster matrix raised against the real cluster:\n${combined}`);
      for (const label of LABELS) {
        assert.match(combined, new RegExp(`matrix\\(${label}\\): ok`), `the ${label} block did not report ok — it may have run zero assertions`);
      }
    },
  );

  it("the fit and source words the table accepts are exactly the handler's", { skip: SKIP_REASON, timeout: 60000 }, async () => {
    const env = clusterEnv();
    const map = await import(pathToFileURL(join(SESSIONTWIN_ROOT, "supabase/functions/_shared/roster-map.ts")).href);
    assert.deepEqual(constraintWords(env, "agents_roster_fit_known"), [...map.ROSTER_FITS].sort());
    assert.deepEqual(constraintWords(env, "agents_roster_slug_source_known"), [...map.ROSTER_SOURCES].sort());
  });
});
