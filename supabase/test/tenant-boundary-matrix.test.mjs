/**
 * THE COMMITTED TABLE x HANDLER MATRIX.
 *
 * WHY A FILE AND NOT JUST AN ASSERTION. "The isolation scan is green" was true
 * on 2026-09-05 and meant six tables in three of the eight edge functions. It
 * read exactly like a statement about the tenant boundary, and there was
 * nothing in the repository a reader could open to find out that it was not.
 * `tenant-boundary-matrix.md` is that thing: it names every table with a
 * `workspace_id` column, every file scanned, how many chains each cell holds,
 * and — in its own section — the tenant tables NO scanned file queries at all.
 *
 * It is generated, and this suite holds it byte-for-byte against a fresh scan.
 * Regenerate deliberately:
 *
 *     UPDATE_TENANT_MATRIX=1 node --test supabase/test/tenant-boundary-matrix.test.mjs
 *
 * A stale matrix is red, and the fix is to look at what changed before you
 * regenerate. That is the whole point of committing it.
 *
 * WHAT IT DOES NOT SAY. It is a source scan. It says the filter is written,
 * not that the plane refuses a cross-tenant read at runtime. Since 2026-10-07
 * the runtime half exists on a FAKE plane —
 * `test/harness/supabase-plane/every-action-across-two-tenants-probe.mjs`,
 * every `workspace` action, two companies on the supabase-fake, RLS not
 * simulated — and the matrix's own note says so. No hosted second tenant has
 * been tested against, so `BUYER_PACK_CLAIMS.isolation_live` stays false.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as scanLib from "./lib/tenant-boundary-scan.mjs";

const {
  deriveTenantTables,
  parseChains,
  renderMatrix,
  resolveTableConstants,
  scanTenantBoundary,
  ROOT_TABLE,
  SCANNED_FILES,
} = scanLib;
/* Read off the namespace so this suite still loads, and fails by name, against
 * a scan module that has no exclusion map. */
const SCAN_EXCLUDED = scanLib.SCAN_EXCLUDED ?? {};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ARTIFACT = join(ROOT, "test", "tenant-boundary-matrix.md");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const iso = await import(
  pathToFileURL(join(ROOT, "functions/_shared/isolation-assert.ts")).href
);

const derived = deriveTenantTables(ROOT);
const scan = scanTenantBoundary({
  root: ROOT,
  files: SCANNED_FILES,
  tenantTables: derived.tenantTables,
  read,
  constants: resolveTableConstants(ROOT),
});
const rendered = renderMatrix(scan);

describe("the tenant table list is derived, not transcribed", () => {
  it("the schema has tenant tables at all (the scan is not reading an empty directory)", () => {
    assert.ok(
      derived.tables.length >= 30,
      `HARNESS: only ${derived.tables.length} tables parsed out of supabase/migrations/`,
    );
    assert.ok(derived.tenantTables.length >= 25);
    assert.ok(derived.tenantTables.includes("missions"));
    assert.ok(derived.tenantTables.includes("skill_carries"));
  });

  it("workspaces is the root and is NOT in the tenant list", () => {
    // It carries `id`, not `workspace_id`; scoping it by a workspace_id filter
    // is not possible and pretending otherwise would make the rule untrue.
    assert.equal(ROOT_TABLE, "workspaces");
    assert.ok(derived.tables.includes("workspaces"));
    assert.equal(derived.tenantTables.includes("workspaces"), false);
  });

  it("isolation-assert.ts TENANT_TABLES equals what the migrations declare", () => {
    /* The Edge runtime cannot read migrations, so that constant is transcribed
     * — and this is what stops it falling behind. A migration that adds a
     * tenant table turns this red with the table's name in the message, which
     * is the only reason the constant is allowed to be a literal at all. */
    const declared = [...iso.TENANT_TABLES].sort();
    const schema = derived.tenantTables;
    const missing = schema.filter((t) => !declared.includes(t));
    const extra = declared.filter((t) => !schema.includes(t));
    assert.deepEqual(
      { missing, extra },
      { missing: [], extra: [] },
      `TENANT_TABLES is out of step with supabase/migrations/\n`
        + `  in the schema, not in the constant: ${missing.join(", ") || "none"}\n`
        + `  in the constant, not in the schema: ${extra.join(", ") || "none"}`,
    );
  });
});

describe("the matrix artifact is committed and current", () => {
  it("covers all eight deployed functions", () => {
    /* `npm run deploy:supabase` deploys exactly these eight. If that list and
     * this one drift apart, a live handler is unscanned. */
    /* Every `supabase functions deploy` segment, not only the first: the
     * script deploys stripe-webhook in its own `&& …` segment, because it alone
     * needs --no-verify-jwt (the-webhook-is-deployed-with-the-flag-it-needs).
     * Flags are not function names. */
    const deployed = JSON.parse(read("../package.json"))
      .scripts["deploy:supabase"]
      .split(/&&|\|\|/)
      .filter((seg) => seg.includes("supabase functions deploy"))
      .flatMap((seg) => seg.replace(/^.*supabase functions deploy/, "").trim().split(/\s+/))
      .filter((w) => w && !w.startsWith("-"))
      .sort();
    const scanned = SCANNED_FILES
      .filter((f) => f.startsWith("functions/") && f.endsWith("/index.ts"))
      .map((f) => f.split("/")[1])
      .sort();
    assert.deepEqual(scanned, deployed, "every deployed function must be scanned");

    /* The _shared modules are not covered by that equality, so they are named.
     * Dropping one from SCANNED_FILES would otherwise shrink the boundary
     * silently — the exact failure mode this whole file exists to end. */
    for (const shared of [
      "functions/_shared/auth.ts",
      /* Holds the UPDATE on `missions` that report/index.ts used to hold. */
      "functions/_shared/claim-cap-terminal.ts",
      "functions/_shared/employee-grant.ts",
      /* Reads `environments` by id for five doors (register W5). */
      "functions/_shared/environment-archive.ts",
      /* Reads `policies` for every start of work (register W1). */
      "functions/_shared/policy-edge.ts",
      "functions/_shared/signup-gate.ts",
      "functions/_shared/web-push.ts",
      "functions/_shared/workspace-lookup.ts",
    ]) {
      assert.ok(SCANNED_FILES.includes(shared), `${shared} queries tenant tables and must stay scanned`);
    }
    /* `_shared/employee-chat.ts` is the one module deliberately NOT here: it is
     * scanned by `employee-chat-isolation.test.mjs`, which needs its runtime
     * behaviour too. Named so the gap is a decision, not an oversight. */
    assert.equal(SCANNED_FILES.includes("functions/_shared/employee-chat.ts"), false);
  });

  it("the committed matrix matches a fresh scan", () => {
    if (process.env.UPDATE_TENANT_MATRIX === "1") {
      writeFileSync(ARTIFACT, rendered, "utf8");
    }
    assert.ok(
      existsSync(ARTIFACT),
      "supabase/test/tenant-boundary-matrix.md is missing — regenerate with UPDATE_TENANT_MATRIX=1",
    );
    const onDisk = readFileSync(ARTIFACT, "utf8");
    assert.equal(
      onDisk,
      rendered,
      "the committed matrix is stale. Read what changed, then regenerate:\n"
        + "  UPDATE_TENANT_MATRIX=1 node --test supabase/test/tenant-boundary-matrix.test.mjs",
    );
  });

  it("the matrix names every tenant table, queried or not", () => {
    /* The unqueried ones matter most: a table with a workspace_id column that
     * no scanned file touches is either dead or reached from somewhere this
     * scan does not look, and both are worth a reader's eye. */
    for (const table of [ROOT_TABLE, ...derived.tenantTables]) {
      assert.ok(
        rendered.includes(table),
        `${table} has a workspace_id column and does not appear in the matrix`,
      );
    }
  });

  it("the matrix marks no cell as unscoped", () => {
    // `!` is the render's mark for a chain with no tenant predicate. Its
    // presence here would mean the same thing the misses assertion means.
    const marked = rendered.split("\n").filter((l) => /\d+[SIUPD]+\*?!/.test(l));
    assert.deepEqual(marked, [], marked.join("\n"));
  });
});

/* ── THE FILE LIST IS DISCOVERED, NOT LISTED (TECH-DEBT T9) ────────────────
 *
 * SCANNED_FILES was a hand list of nineteen files, and it missed
 * `_shared/model-lane-allowance.ts` and the approvals reads in
 * `_shared/mission-outcome-write.ts` — and two more nobody had named — while
 * two of its entries held no query at all. The walk below is written HERE, not
 * imported, so it is a second reading of the tree rather than the scan module
 * grading itself: every `.ts` under supabase/functions that holds a chain on a
 * tenant table (or on the root, or on a table named by an expression) must be
 * scanned, or excluded with a written reason. */
function everyTsUnderFunctions() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === "node_modules") continue;
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else if (name.endsWith(".ts")) out.push(relative(ROOT, abs).split(sep).join("/"));
    }
  };
  walk(join(ROOT, "functions"));
  return out;
}

describe("the scanned files are discovered, not transcribed", () => {
  it("every functions/**/*.ts that queries a tenant table is scanned or excluded with a reason", () => {
    const all = everyTsUnderFunctions();
    assert.ok(all.length >= 60, `HARNESS: only ${all.length} .ts files under supabase/functions`);
    const constants = resolveTableConstants(ROOT);
    const watched = new Set([ROOT_TABLE, ...derived.tenantTables]);
    const querying = all.filter((rel) => parseChains(read(rel)).some((c) => {
      if (c.receiver === "storage" || /^[A-Z]/.test(c.receiver)) return false;
      const table = c.dynamic ? (constants[c.table] || null) : c.table;
      return table === null || watched.has(table);
    }));
    assert.ok(querying.length >= 20, `HARNESS: only ${querying.length} files query a tenant table — the walk is reading nothing`);
    const unwatched = querying.filter((f) => !SCANNED_FILES.includes(f) && !(f in SCAN_EXCLUDED));
    assert.deepEqual(unwatched, [], `these query tenant tables and no scan reads them:\n  ${unwatched.join("\n  ")}`);
  });

  it("the two files the audit found unwatched are scanned", () => {
    for (const f of ["functions/_shared/model-lane-allowance.ts", "functions/_shared/mission-outcome-write.ts"]) {
      assert.ok(SCANNED_FILES.includes(f), `${f} queries tenant tables and is not scanned`);
    }
  });

  it("every exclusion names a real file that really queries, and says why", () => {
    for (const [f, why] of Object.entries(SCAN_EXCLUDED)) {
      assert.ok(existsSync(join(ROOT, f)), `${f} is excluded from the scan and does not exist — a dead exclusion`);
      assert.ok(parseChains(read(f)).length > 0, `${f} is excluded but holds no query — a dead exclusion`);
      assert.ok(String(why).length > 60, `${f}: an exclusion needs a written reason`);
      assert.equal(SCANNED_FILES.includes(f), false, `${f} is both excluded and scanned`);
    }
  });

  it("the floor: the scan reads at least as many files as it did the day it was derived", () => {
    /* Measured 2026-09-30: 21 files (8 entry points + 13 _shared). A drop below
     * that is a walk that stopped finding files, not a boundary that shrank. */
    assert.ok(SCANNED_FILES.length >= 21, `HARNESS: only ${SCANNED_FILES.length} files scanned`);
  });
});
