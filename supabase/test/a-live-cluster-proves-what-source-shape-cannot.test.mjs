/**
 * ASSESSED, BEFORE ANYTHING WAS BUILT: can a test suite in this territory
 * drive `scripts/migrations-apply-check.sh`'s throwaway cluster? Yes — it
 * already exists for exactly this. Its header says so: "`scripts/
 * local-plane-check.sh` needs a cluster ... this script keeps the only copy
 * and lends the result", and `ST_KEEP_CLUSTER` is the lending mechanism —
 * honoured ONLY after `PASSED=1`, i.e. only after every assertion that script
 * makes has already run and passed, so a caller can never receive a cluster
 * whose base migrations or built-in guarantees are broken.
 *
 * This file is that caller. It does not stand up a second cluster (that would
 * be a second copy of the twenty scaffolding lines the script's own header
 * warns against duplicating) and it does not touch
 * `scripts/migrations-apply-check.sh` itself — that file is
 * `gate-warden`/`migration-hand` territory. It spawns the existing npm script,
 * asks it to hand the cluster on, runs four SQL matrices against it that
 * script does not run, and owns the shutdown exactly as its header requires.
 *
 * WHY THESE FOUR MATRICES COULD NOT BE WRITTEN AS `*.test.mjs` UNIT TESTS.
 * `verdicts_a_measured_verdict_cites_evidence`, `mission_outcomes_guard`,
 * `employee_definitions_agent_in_same_workspace` and `close_mission` are all
 * enforced by the DATABASE — a CHECK constraint, a trigger, a composite
 * foreign key, a `security definer` function. Every existing migration test in
 * this directory (`isolation-cross-workspace.test.mjs` among them) greps the
 * `.sql` text; none of them can observe whether Postgres actually refuses the
 * row, because none of them runs Postgres. That is the audit this file exists
 * to close: until now, every one of these guards was `NOT_MEASURED` in the
 * strongest sense there is no harness in which the mutation could be
 * observed, and its first live refusal would have been against the founder's
 * production plane on `db push` day.
 *
 * WHAT THIS FILE DOES NOT CLAIM. It says nothing about the hosted database —
 * same limit `migrations-apply-check.sh` states about itself. And it is
 * expensive: `initdb`, applying 55 migrations, and this file's own matrices
 * take real seconds and need local PostgreSQL 16
 * (`brew install postgresql@16`). Where that is missing, this suite reports
 * exactly that and SKIPS rather than fabricating a pass — see `HAVE_PG`,
 * below. A skip is a true `NOT_MEASURED`; a green tick with nothing behind it
 * would be worse than either.
 *
 * THE FIFTH MATRIX, ADDED 2026-10-10: THE FREE PLAN'S ONE SEAT.
 * `agents_free_plan_one_live` is a trigger, and the free plan's one-employee
 * limit is a revenue guarantee nothing but that trigger enforces when two
 * hires arrive together. Before this, the only suites that named it read its
 * migration text or drove supabase-fake.js's JS copy of it; a scratch
 * migration replacing its body with `return new;` left all of them green
 * (28/28, measured 2026-10-10). `db-matrices/free-plan-one-live.sql` asks the
 * same cluster (a)-(d) — second hire, restore beside a live one, a failed hire
 * holds no seat, pro admits two — and the race (e) is driven below with two
 * real psql sessions, because one connection cannot race itself. The cluster
 * is now stood up once in `before` and shared by every case; `after` owns the
 * shutdown the script's header hands the caller.
 */
import { after, before, it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SESSIONTWIN_ROOT = join(HERE, "..", "..");
const MATRIX_SQL = join(HERE, "db-matrices", "verdicts-outcomes-employees-close.sql");
const FREE_PLAN_SQL = join(HERE, "db-matrices", "free-plan-one-live.sql");

/** `which <tool>` — a check for a check: is the tool this suite needs even on PATH. */
function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}

const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const HAVE_PG = MISSING_TOOLS.length === 0;
const SKIP_REASON = HAVE_PG
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; `
    + "scripts/migrations-apply-check.sh needs local PostgreSQL 16 "
    + "(brew install postgresql@16). The matrices below are real SQL "
    + "assertions this suite cannot run without it, not a check this suite "
    + "is choosing to skip.";

/* One cluster for every case in this file. `before` records either the
 * handed-over connection or the reason there is none; each case asserts on
 * that record first, so a gate that did not pass fails every case by name
 * rather than letting a later one run against nothing. */
const cluster = { env: null, error: null, handoffDir: null };

function bringUpCluster() {
  cluster.handoffDir = mkdtempSync(join(tmpdir(), "st-cluster-handoff-"));
  const keepFile = join(cluster.handoffDir, "cluster.env");
  // Go through the npm script — same discipline as the e2e harnesses:
  // this is the caller of a script this territory does not own, and the
  // script's own gate (55 migrations + its own claim-cap / dedupe /
  // tenancy / search_path assertions) must pass BEFORE this file's
  // matrices are trusted at all.
  const applied = spawnSync("npm", ["run", "check:migrations"], {
    cwd: SESSIONTWIN_ROOT,
    env: { ...process.env, ST_KEEP_CLUSTER: keepFile },
    encoding: "utf8",
    timeout: 240000,
  });
  assert.equal(
    applied.status,
    0,
    "scripts/migrations-apply-check.sh did not pass — NOT_MEASURED for "
      + "every matrix below, not a false pass:\n"
      + `${applied.stdout || ""}\n${applied.stderr || ""}`,
  );
  assert.ok(
    existsSync(keepFile),
    "the script exited 0 but left no ST_KEEP_CLUSTER handoff file — "
      + "PASSED must have been 1 for cleanup() to have written it "
      + "(see the script's own header), so a missing file here means "
      + "this test's environment, not the gate, is the defect",
  );

  cluster.env = Object.fromEntries(
    readFileSync(keepFile, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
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

/** One scalar from the cluster, on its own short connection. */
function scalar(env, sql) {
  const r = spawnSync("psql", psqlArgs(env, ["-At", "-c", sql]), { encoding: "utf8" });
  assert.equal(r.status, 0, `HARNESS: probe query failed: ${sql}\n${r.stdout}\n${r.stderr}`);
  return r.stdout.trim();
}

/** A psql session that stays open while the test watches it: script on stdin. */
function session(env, appName, script) {
  const child = spawn("psql", psqlArgs(env, ["-f", "-"]), {
    env: { ...process.env, PGAPPNAME: appName },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const out = { stdout: "", stderr: "", status: undefined };
  child.stdout.on("data", (d) => { out.stdout += d; });
  child.stderr.on("data", (d) => { out.stderr += d; });
  out.done = new Promise((resolve) => child.on("close", (code) => { out.status = code; resolve(out); }));
  child.stdin.end(script);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe("verdicts / mission_outcomes / employee_definitions / close_mission, asked of a real database", () => {
  before(() => {
    if (!HAVE_PG) return;
    try {
      bringUpCluster();
    } catch (err) {
      cluster.error = err;
    }
  }, { timeout: 300000 });

  after(() => {
    // ST_KEEP_CLUSTER's contract: "the caller of ST_KEEP_CLUSTER owns the
    // shutdown." This is that shutdown, whether the matrices passed or not.
    const env = cluster.env;
    if (env && env.ST_PG_DATA) {
      spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"]);
    }
    if (env && env.ST_PG_TMP) {
      rmSync(env.ST_PG_TMP, { recursive: true, force: true });
    }
    if (cluster.handoffDir) rmSync(cluster.handoffDir, { recursive: true, force: true });
  });

  it(
    "runs the four hand-verified matrices against a real throwaway cluster",
    { skip: SKIP_REASON, timeout: 300000 },
    () => {
      const env = clusterEnv();
      const matrix = spawnSync("psql", psqlArgs(env, ["-f", MATRIX_SQL]), { encoding: "utf8" });
      const combined = `${matrix.stdout || ""}\n${matrix.stderr || ""}`;
      assert.equal(matrix.status, 0, `a matrix raised against the real cluster:\n${combined}`);

      // A matrix that ran and asserted nothing is not a matrix. Require
      // each of the four to have printed its own "ok" line by name — the
      // same discipline `must_pass`/`must_refuse` use one file over: it has
      // to have been LOOKED AT, not merely not-failed.
      for (const label of ["verdicts", "mission_outcomes", "employee_definitions", "close_mission"]) {
        assert.match(
          combined,
          new RegExp(`matrix\\(${label}\\): ok`),
          `the ${label} matrix did not report ok — it may have run zero assertions`,
        );
      }
    },
  );

  it(
    "the free plan's one seat (a)-(d): second hire refused, restore beside a live one refused, a failed hire holds no seat, pro admits two",
    { skip: SKIP_REASON, timeout: 120000 },
    () => {
      const env = clusterEnv();
      const matrix = spawnSync("psql", psqlArgs(env, ["-f", FREE_PLAN_SQL]), { encoding: "utf8" });
      const combined = `${matrix.stdout || ""}\n${matrix.stderr || ""}`;
      assert.equal(matrix.status, 0, `the free-plan matrix raised against the real cluster:\n${combined}`);
      for (const label of ["free_plan_attached", "free_plan_second_hire", "free_plan_restore", "free_plan_failed_hire", "pro_plan_two"]) {
        assert.match(
          combined,
          new RegExp(`matrix\\(${label}\\): ok`),
          `the ${label} case did not report ok — it may have run zero assertions`,
        );
      }
    },
  );

  /* (e) The race the trigger exists for. Session A hires and holds its
   * transaction open (pg_sleep); session B hires for the same free company
   * while A is still open. The trigger's `for update` on the company row
   * makes B wait for A; once A commits, B counts A's employee and is refused.
   * Without the trigger B neither waits nor is refused — two live employees,
   * which is exactly what the handlers' read-then-write let through (F7). */
  it(
    "the free plan's one seat (e): two sessions hiring at once — B waits for A's commit and is refused",
    { skip: SKIP_REASON, timeout: 120000 },
    async () => {
      const env = clusterEnv();
      const ws = "f7f7f7f7-0000-0000-0000-00000000000e";
      const idA = "f7f7f7f7-0000-0000-0000-0000000000e1";
      const idB = "f7f7f7f7-0000-0000-0000-0000000000e2";
      scalar(env, `insert into public.workspaces (id, name, owner_email, plan) values ('${ws}', 'matrix-free-race', 'fe@example.com', 'free') returning id`);

      const a = session(env, "f7_race_a", [
        "begin;",
        `insert into public.agents (id, workspace_id, display_name) values ('${idA}', '${ws}', 'A');`,
        "select pg_sleep(3);",
        "commit;",
        "",
      ].join("\n"));

      // Wait until A has inserted and is holding its transaction open.
      let aHolding = false;
      for (let i = 0; i < 100 && a.status === undefined; i += 1) {
        if (scalar(env, "select count(*) from pg_stat_activity where application_name = 'f7_race_a' and state = 'active' and query like '%pg_sleep%'") === "1") {
          aHolding = true;
          break;
        }
        await sleep(50);
      }
      assert.ok(aHolding, `HARNESS: session A never reached its pg_sleep with the hire uncommitted:\n${a.stdout}\n${a.stderr}`);

      const b = session(env, "f7_race_b", `insert into public.agents (id, workspace_id, display_name) values ('${idB}', '${ws}', 'B');\n`);

      // Watch B while A is still open: is it waiting on a lock?
      let bWaited = false;
      while (b.status === undefined && a.status === undefined) {
        if (scalar(env, "select count(*) from pg_stat_activity where application_name = 'f7_race_b' and wait_event_type = 'Lock'") === "1") {
          bWaited = true;
          break;
        }
        await sleep(50);
      }

      await Promise.all([a.done, b.done]);
      assert.equal(a.status, 0, `session A's hire did not commit:\n${a.stdout}\n${a.stderr}`);
      assert.notEqual(b.status, 0, `session B's hire was ACCEPTED while A's was in flight — two live employees on a free plan:\n${b.stdout}\n${b.stderr}`);
      assert.match(b.stderr, /free_agent_cap/, `session B failed, but not with the plan's own refusal:\n${b.stderr}`);
      assert.ok(bWaited, "session B was refused without ever waiting on A's lock — the refusal did not come from the serialised count");

      const live = scalar(env, `select string_agg(id::text, ',' order by id) from public.agents where workspace_id = '${ws}' and coalesce(status, 'active') <> 'archived' and coalesce(hire_phase, 'ready') <> 'failed'`);
      assert.equal(live, idA, `exactly A's employee should be live after the race, found: ${live}`);
    },
  );
});
