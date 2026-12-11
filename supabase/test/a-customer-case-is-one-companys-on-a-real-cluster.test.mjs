/**
 * A CUSTOMER CASE IS ONE COMPANY'S, AND ITS REPLY LEAVES ONCE — ON A REAL
 * CLUSTER, AFTER EVERY MIGRATION.
 *
 * `20261012130000_a_customer_case_is_one_companys_and_its_reply_leaves_once.sql`
 * creates `customer_cases`, `case_drafts` and `case_messages`, the relations the
 * five `case_*` actions on main write (supabase/functions/_shared/support-cases-
 * edge.ts). What it promises — row security on all three and exactly six
 * deny-all policies, one outbound message per draft, one live draft per case,
 * a closed case iff it has a verdict and a close time, a vocabulary of exactly
 * the words the handler writes, and no row that names another company's case,
 * agent, approval or draft — is enforced by the DATABASE. So it is asked of a
 * database. "No other company's case" rests on two things together: the
 * composite keys, and the NOT NULL on workspace_id that they need (they are
 * MATCH SIMPLE, so a NULL workspace_id skips them). The matrix asks for both:
 * the keys by definition, the NOT NULLs from pg_attribute, and the row a
 * dropped NOT NULL once let in, by its 23502.
 *
 * WHY NOT A SCAN OF THE MIGRATION TEXT. Twice a source scan of later migrations
 * let a real drop of the exactly-once index through (BACKLOG #136, #144): a
 * `split(";")` cut `drop index if exists "a;b", public.case_messages_one_
 * outbound_per_draft;` in two, and nothing decoded `U&"case\005fdrafts_one_
 * live_per_case"`. On a real PG16 cluster both removed the index. Every new
 * spelling of a drop is a new hole in a text scan; none is a hole in
 * `pg_index`. So this file reads no migration text at all.
 *
 * HOW. It spawns `npm run check:migrations` with ST_KEEP_CLUSTER, exactly as
 * a-live-cluster-proves-what-source-shape-cannot.test.mjs does: that script
 * applies EVERY migration on disk (this one and any later one) to its
 * throwaway cluster, passes its own sweeps, and only then hands the cluster on.
 * This file stands up no second cluster and never edits that script. It runs
 * supabase/test/db-matrices/customer-cases.sql there, which asks the catalog
 * (relrowsecurity, pg_policies, relowner, pg_index with predicates, every named
 * constraint by its exact definition) and asks for each refusal by SQLSTATE in
 * a DO block that raises if the statement succeeds. `after` owns the shutdown.
 *
 * AND THE WORDS. The second case reads the vocabulary constraints back with
 * pg_get_constraintdef and compares them with the literals the handler writes
 * (CHANNELS, DRAFT_STATUSES, CASE_VERDICTS, REPLY_VERDICTS, every `status:`
 * it sets) and with what `replyStageFor` (src/lib/support-cases-api.js) reads,
 * so the table, the handler and the panel cannot drift apart unseen. Source
 * is read only through `blankComments` (test/tests-source-block.js).
 *
 * WHAT THIS DOES NOT CLAIM. The hosted plane: NOT_MEASURED — nothing here was
 * pushed. A later trigger, rule or column default that rewrites rows is
 * caught only where a behaviour block exercises it, and grants to roles other
 * than anon and authenticated are not asked. Where initdb/pg_ctl/psql are
 * missing, every case SKIPS with that reason; a skip is NOT_MEASURED, never a
 * pass.
 */
import { after, before, it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SESSIONTWIN_ROOT = join(HERE, "..", "..");
const MATRIX_SQL = join(HERE, "db-matrices", "customer-cases.sql");
const EDGE = join(SESSIONTWIN_ROOT, "supabase", "functions", "_shared", "support-cases-edge.ts");
const PANEL = join(SESSIONTWIN_ROOT, "src", "lib", "support-cases-api.js");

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
    + "(brew install postgresql@16). The matrix below is real SQL "
    + "this suite cannot run without it, not a check this suite "
    + "is choosing to skip.";

/* One cluster for every case in this file. `before` records either the
 * handed-over connection or the reason there is none; each case asserts on
 * that record first, so a gate that did not pass fails every case by name
 * rather than letting a later one run against nothing. */
const cluster = { env: null, error: null, handoffDir: null };

function bringUpCluster() {
  cluster.handoffDir = mkdtempSync(join(tmpdir(), "st-cluster-handoff-"));
  const keepFile = join(cluster.handoffDir, "cluster.env");
  // Through the npm script: its own gate (every migration plus its own
  // tenancy, definer and cascade-index sweeps) must pass BEFORE this file's
  // matrix is trusted at all.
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
      + "every case below, not a false pass:\n"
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

/** Rows from the cluster, on their own short connection, fields split on a unit separator. */
function rows(env, sql) {
  const r = spawnSync("psql", psqlArgs(env, ["-At", "-F", "\u001f", "-c", sql]), { encoding: "utf8" });
  assert.equal(r.status, 0, `HARNESS: probe query failed: ${sql}\n${r.stdout}\n${r.stderr}`);
  return r.stdout.split("\n").filter((l) => l.length > 0).map((l) => l.split("\u001f"));
}

/* ── the words, read from source through blankComments ────────────────────── */

/** The string literals between `opener` and the first `]` after it. */
function literalsAfter(code, opener, what) {
  const at = code.indexOf(opener);
  assert.ok(at >= 0, `${what}: \`${opener}\` is not in the source any more — this comparison grades nothing`);
  const close = code.indexOf("]", at + opener.length);
  assert.ok(close > at, `${what}: no closing ] after \`${opener}\``);
  const out = [...code.slice(at + opener.length, close).matchAll(/"([^"\\]*)"/g)].map((m) => m[1]);
  assert.ok(out.length > 0, `${what}: the list after \`${opener}\` holds no string literal`);
  return out;
}

/** The body of `function <name>(` up to its matching brace. */
function functionBody(code, name) {
  const at = code.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `function ${name} is not in the source any more`);
  const open = code.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(open, i + 1);
    }
  }
  assert.fail(`function ${name}: no matching brace`);
}

/** The quoted words in a CHECK (x = ANY (ARRAY['a'::text, ...])) definition. */
function wordsOf(def) {
  return [...String(def).matchAll(/'([^']*)'::text/g)].map((m) => m[1]);
}

const sorted = (xs) => [...new Set(xs)].sort();

const LABELS = [
  "cc_rls_and_owner",
  "cc_policies",
  "cc_unique_indexes",
  "cc_constraints",
  "cc_not_null",
  "cc_one_outbound_per_draft",
  "cc_one_live_draft_per_case",
  "cc_closed_iff",
  "cc_vocabulary",
  "cc_one_company",
  "cc_no_company_no_row",
  "cc_send_record_kept",
  "cc_external_id_once",
  "cc_browser_roles_control",
  "cc_browser_roles_anon",
  "cc_browser_roles_authenticated",
  "cc_company_deletion",
];

describe("customer_cases, case_drafts and case_messages, asked of a real database after every migration", () => {
  before(() => {
    if (!HAVE_PG) return;
    try {
      bringUpCluster();
    } catch (err) {
      cluster.error = err;
    }
  }, { timeout: 300000 });

  after(() => {
    // ST_KEEP_CLUSTER's contract: the caller owns the shutdown, pass or fail.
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
    "the catalog and every refusal, by SQLSTATE: RLS, six deny-all policies, the owner, both exactly-once indexes, every named constraint, every NOT NULL, one company, one send",
    { skip: SKIP_REASON, timeout: 300000 },
    () => {
      const env = clusterEnv();
      const matrix = spawnSync("psql", psqlArgs(env, ["-f", MATRIX_SQL]), { encoding: "utf8" });
      const combined = `${matrix.stdout || ""}\n${matrix.stderr || ""}`;
      assert.equal(matrix.status, 0, `the customer-cases matrix raised against the real cluster:\n${combined}`);
      // A block that ran and asserted nothing is not a block: each must have
      // printed its own ok line by name.
      for (const label of LABELS) {
        assert.match(
          combined,
          new RegExp(`matrix\\(${label}\\): ok`),
          `the ${label} block did not report ok — it may have run zero assertions`,
        );
      }
    },
  );

  it(
    "the table's words are the handler's words and the panel's: channel, case status, verdict, draft status, check verdict",
    { skip: SKIP_REASON, timeout: 60000 },
    async () => {
      const env = clusterEnv();
      const defs = Object.fromEntries(rows(env, `
        select c.conname, pg_get_constraintdef(c.oid)
          from pg_constraint c
         where c.conrelid in ('public.customer_cases'::regclass, 'public.case_drafts'::regclass)
           and c.conname in ('customer_cases_channel_check', 'customer_cases_status_check',
                             'customer_cases_verdict_check', 'case_drafts_status_check',
                             'case_drafts_check_verdict_check')`));
      for (const name of ["customer_cases_channel_check", "customer_cases_status_check", "customer_cases_verdict_check", "case_drafts_status_check", "case_drafts_check_verdict_check"]) {
        assert.ok(defs[name], `${name} is not on the cluster`);
      }
      const db = {
        channel: sorted(wordsOf(defs.customer_cases_channel_check)),
        caseStatus: sorted(wordsOf(defs.customer_cases_status_check)),
        caseVerdict: sorted(wordsOf(defs.customer_cases_verdict_check)),
        draftStatus: sorted(wordsOf(defs.case_drafts_status_check)),
        checkVerdict: sorted(wordsOf(defs.case_drafts_check_verdict_check)),
      };

      const edge = blankComments(readFileSync(EDGE, "utf8"));
      assert.deepEqual(db.channel, sorted(literalsAfter(edge, "const CHANNELS = [", "CHANNELS")), "customer_cases.channel is not CHANNELS");
      assert.deepEqual(db.draftStatus, sorted(literalsAfter(edge, "export const DRAFT_STATUSES = Object.freeze([", "DRAFT_STATUSES")), "case_drafts.status is not DRAFT_STATUSES");
      assert.deepEqual(db.caseVerdict, sorted(literalsAfter(edge, "export const CASE_VERDICTS = Object.freeze([", "CASE_VERDICTS")), "customer_cases.verdict is not CASE_VERDICTS");
      assert.deepEqual(db.checkVerdict, sorted(literalsAfter(edge, "const REPLY_VERDICTS: readonly string[] = [", "REPLY_VERDICTS")), "case_drafts.check_verdict is not the verdicts the handler reads from the check");
      // Every `status: "<word>"` the handler writes, cases and drafts together,
      // is exactly the union the two tables hold: no word the table refuses,
      // and no word the table holds that nothing writes.
      const written = sorted([...edge.matchAll(/\bstatus:\s*(?:[^,}]*?\?\s*)?"([^"]+)"(?:\s*:\s*"([^"]+)")?/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean));
      assert.deepEqual(written, sorted([...db.caseStatus, ...db.draftStatus]), "the statuses the handler writes are not the statuses the tables hold");
      assert.deepEqual(db.caseStatus, ["closed", "open"]);

      // The panel. Every draft status the table holds has a branch in
      // replyStageFor, except the one that is its default (awaiting_approval,
      // which waits in Needs You), and the one passing check word is the word
      // replyStageFor compares against.
      const panelSrc = blankComments(readFileSync(PANEL, "utf8"));
      const stageBody = functionBody(panelSrc, "replyStageFor");
      const panelStatuses = sorted([...stageBody.matchAll(/status\s*===\s*"([^"]+)"/g)].map((m) => m[1]));
      const unknownToPanel = db.draftStatus.filter((s) => s !== "awaiting_approval" && !panelStatuses.includes(s));
      assert.deepEqual(unknownToPanel, [], `draft statuses the table holds and replyStageFor names no branch for: ${unknownToPanel.join(", ")}`);
      const panelCheck = sorted([...stageBody.matchAll(/check\s*(?:!==|===)\s*"([^"]+)"/g)].map((m) => m[1]));
      assert.deepEqual(panelCheck, ["PASS"]);
      assert.ok(db.checkVerdict.includes("PASS"), "the table holds no PASS for replyStageFor to compare with");

      // And by behaviour: each status the table holds is its own stage, so a
      // word replyStageFor did not know (it falls to the default) would
      // collide with awaiting_approval here.
      const { replyStageFor, REPLY_STAGES } = await import(PANEL);
      const stages = db.draftStatus.map((s) => replyStageFor({ status: s, check_verdict: s === "refused" ? "FAIL" : "PASS" }));
      for (const [i, st] of stages.entries()) {
        assert.ok(REPLY_STAGES.includes(st) && st !== "none", `${db.draftStatus[i]} → ${st}, not a stage the panel renders`);
      }
      assert.equal(new Set(stages).size, db.draftStatus.length, `two draft statuses render as one stage: ${db.draftStatus.map((s, i) => `${s}→${stages[i]}`).join(", ")}`);
    },
  );
});
