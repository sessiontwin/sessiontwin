/**
 * THE SOCIAL CLOCK PUBLISHES FOR EVERY COMPANY, ON A REAL CLUSTER.
 *
 * `sessiontwin_social_publish_clock()` (20260822120000) posted
 * {"action":"social_publish_due"} with ONE token from the vault — the
 * founder's. resolveAuth binds a service token to its own workspace and the
 * handler reads only that workspace's posts, so every other company's
 * scheduled post stayed Scheduled for ever while their calendar showed the
 * account Connected. Audit F42.
 *
 * `db-matrices/social-clock.sql` runs the live function body on the cluster
 * `npm run check:migrations` leaves behind (ST_KEEP_CLUSTER), with pg_net and
 * the vault stood in for, and asks which companies it calls and with what.
 * With no local PostgreSQL 16 on PATH the cluster half is skipped as
 * NOT_MEASURED, never passed. The source half pins the one thing the cluster
 * cannot see: that the SQL mint hashes the way _shared/service-token.ts reads.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { latestFunctionDefinition } from "./lib/latest-migration-definition.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const SESSIONTWIN_ROOT = join(SUPA, "..");
const MATRIX_SQL = join(HERE, "db-matrices", "social-clock.sql");

function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}

const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const SKIP_REASON = MISSING_TOOLS.length === 0
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; `
    + "scripts/migrations-apply-check.sh needs local PostgreSQL 16. The matrix "
    + "below is a real SQL assertion this suite cannot run without it.";

describe("the social clock's mint and the TypeScript reader agree", () => {
  it("same hash domain, same prefix, only the social clock's grant, short-lived", async () => {
    const def = latestFunctionDefinition(SUPA, "sessiontwin_social_publish_clock");
    assert.ok(def, "no migration defines public.sessiontwin_social_publish_clock()");
    const ts = readFileSync(join(SUPA, "functions/_shared/service-token.ts"), "utf8");
    const { SERVICE_TOKEN_PREFIX } = await import(pathToFileURL(join(SUPA, "functions/_shared/service-token.ts")).href);
    const domain = ts.match(/SERVICE_TOKEN_HASH_DOMAIN = "([^"]+)"/)[1];
    assert.ok(def.body.includes(`convert_to('${domain}' || tok`), `${def.file} does not hash with ${domain}`);
    assert.match(def.body, new RegExp(`'${SERVICE_TOKEN_PREFIX}clock_'`), `${def.file} mints no ${SERVICE_TOKEN_PREFIX}clock_ token`);
    assert.match(def.body, /array\['integration:use'\]/, `${def.file} mints a token wider than integration:use`);
    assert.match(def.body, /now\(\) \+ interval '10 minutes'/);
  });
});

describe("the social clock, asked of a real cluster", () => {
  it(
    "calls every company with a due or stranded post once, the vault company with its own token, nobody else, and nothing when disarmed",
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
        for (const label of ["social_clock_every_company", "social_clock_disarmed", "social_clock_needs_a_project", "social_clock_grants", "social_clock_serving_index"]) {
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
