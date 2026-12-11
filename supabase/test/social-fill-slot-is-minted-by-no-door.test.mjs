/**
 * SOCIAL:FILL_SLOT IS MINTED BY NO DOOR — UNTIL A HUMAN APPROVES EACH POST.
 *
 * Legal audit 2026-11-13, L-16. `workspace/index.ts` already has a branch that
 * lets a machine carrying `social:fill_slot` put a post into an hour the
 * founder declared, and the publish clock sends it out under the customer's
 * brand with no per-post human review, no content screen and no AI marking.
 * It is unreachable today only because no mint path issues the scope
 * (`_shared/iam.ts`, KNOWN_SCOPES comment: "NOT MINTABLE TODAY"). That was an
 * accident of what had been built. This file makes it a rule.
 *
 * WHAT IS A MINT PATH, enumerated rather than listed by hand where possible:
 *   1. the fixed scope lists iam.ts owns — CLI_TOKEN_SCOPES and
 *      HOSTED_WORKER_SCOPES — executed, not read;
 *   2. every `.from("service_tokens").insert(…)` / `.upsert(…)` in
 *      supabase/functions/** — its `scopes` value must be one this file can
 *      evaluate (a literal array, or a spread of one of the two constants). A
 *      scope list it cannot evaluate — `body.scopes`, a parameter — FAILS:
 *      that is the "mint that takes a scope list" the iam.ts comment names as
 *      the missing piece, and it is exactly how this scope would arrive;
 *   3. every `insert into public.service_tokens` in supabase/migrations — its
 *      `array[…]`, and no migration's SQL (comments stripped) names the scope;
 *   4. supabase/scripts/cutover-morning.mjs, the operator's mint.
 *   5. any OTHER shipped file that names the scope at all, outside the tests
 *      and their harness: the set is pinned, so a new one must be looked at.
 *
 * THE CONDITION is `NOT_MINTABLE_SCOPES["social:fill_slot"]` in iam.ts, and
 * every failure message quotes it. iam.ts also refuses at module load if
 * either fixed list carries the scope (`assertMintableScopes`) — the runtime
 * half; this file is the half that sees the other doors.
 *
 * PLANTED DEFECTS (proved red, see the last describe): the scope planted in a
 * copy of CLI_TOKEN_SCOPES, in an insert payload, in a request-supplied scope
 * list, and in a migration; and iam.ts refuses to load with it planted.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import { blankComments } from "../../test/tests-source-block.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(SUPA, "..");
const SCOPE = "social:fill_slot";

const iam = await import(pathToFileURL(join(SUPA, "functions/_shared/iam.ts")).href);
const CONDITION = iam.NOT_MINTABLE_SCOPES?.[SCOPE];

/* The one comment blanker (test/tests-source-block.js): strings are not
 * blanked and comment markers inside them are not comments. */
function stripTsComments(src) {
  return blankComments(src);
}
/* SQL: block comments by the same blanker, then `--` to end of line. */
function stripSqlComments(sql) {
  return blankComments(sql).replace(/--[^\n]*/g, " ");
}
function walk(dir, keep, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git" || name === "dist" || name === "dist-app") continue;
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) walk(abs, keep, out);
    else if (keep(abs)) out.push(abs);
  }
  return out;
}
function balanced(src, open) {
  const pair = { "(": ")", "[": "]", "{": "}" };
  const close = pair[src[open]];
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      for (i += 1; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++;
      continue;
    }
    if (c === src[open]) depth++;
    else if (c === close && --depth === 0) return src.slice(open, i + 1);
  }
  return null;
}

/* ── evaluating a `scopes` expression, or saying it cannot be ─────────── */

const CONSTANTS = {
  CLI_TOKEN_SCOPES: [...iam.CLI_TOKEN_SCOPES],
  HOSTED_WORKER_SCOPES: [...iam.HOSTED_WORKER_SCOPES],
};

/** The scope list an expression denotes, or null when it cannot be known here. */
export function evaluateScopes(expr, constants = CONSTANTS) {
  const t = expr.trim();
  const spread = /^\[\s*\.\.\.\s*([A-Z_]+)\s*\]$/.exec(t);
  if (spread) return constants[spread[1]] ? [...constants[spread[1]]] : null;
  if (/^[A-Z_]+$/.test(t)) return constants[t] ? [...constants[t]] : null;
  if (/^\[[\s\S]*\]$/.test(t)) {
    const inner = t.slice(1, -1);
    const parts = inner.split(",").map((p) => p.trim()).filter(Boolean);
    const out = [];
    for (const p of parts) {
      const m = /^["']([^"']+)["']$/.exec(p);
      if (!m) return null;
      out.push(m[1]);
    }
    return out;
  }
  return null;
}

/** The `scopes` value of an insert payload: `scopes: X` or the shorthand `scopes`. */
function scopesExpression(payload, src, at) {
  const keyed = /(^|[{,\s])scopes\s*:\s*/.exec(payload);
  if (keyed) {
    const start = keyed.index + keyed[0].length;
    if (payload[start] === "[") return balanced(payload, start);
    const m = /^[^,}\n]+/.exec(payload.slice(start));
    return m ? m[0].trim() : null;
  }
  if (/(^|[{,\s])scopes\s*(,|\})/.test(payload)) {
    /* Shorthand: resolve `const scopes = …;` nearest above the chain. */
    const before = src.slice(0, at);
    const decls = [...before.matchAll(/\b(?:const|let)\s+scopes\s*(?::[^=]+)?=\s*/g)];
    const d = decls.at(-1);
    if (!d) return null;
    const start = d.index + d[0].length;
    if (before[start] === "[") return balanced(before, start);
    const m = /^[^;\n]+/.exec(before.slice(start));
    return m ? m[0].trim() : null;
  }
  return null;
}

/** Every service_tokens write in a TS/JS source: { at, payload, expr, scopes }. */
export function serviceTokenMints(src) {
  const code = stripTsComments(src);
  const out = [];
  const re = /\.from\(\s*["']service_tokens["']\s*\)/g;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const tail = code.slice(m.index, m.index + 400);
    const w = /\.(insert|upsert)\s*\(/.exec(tail);
    if (!w || /;/.test(tail.slice(0, w.index))) continue;
    const open = m.index + w.index + w[0].length - 1;
    const payload = balanced(code, open);
    if (!payload) continue;
    const expr = scopesExpression(payload.slice(1, -1), code, m.index);
    out.push({ at: m.index, payload, expr, scopes: expr == null ? null : evaluateScopes(expr) });
  }
  return out;
}

/** Every `insert into public.service_tokens` in one migration: the arrays its values carry. */
export function migrationMints(sql) {
  const code = stripSqlComments(sql);
  const out = [];
  const re = /insert\s+into\s+(?:public\.)?service_tokens\b[\s\S]*?;/gi;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const arrays = [...m[0].matchAll(/array\s*\[([^\]]*)\]/gi)].map((a) =>
      a[1].split(",").map((s) => s.trim().replace(/^'|'$/g, "")).filter(Boolean));
    out.push({ statement: m[0], arrays });
  }
  return out;
}

const failWith = (where) =>
  `${where} would issue ${SCOPE}. ${CONDITION ?? "(iam.ts NOT_MINTABLE_SCOPES no longer names the condition — see legal audit L-16)"}`;

/* ── the enumerations ────────────────────────────────────────────────── */

const FUNCTION_FILES = walk(join(SUPA, "functions"), (f) => /\.(ts|js|mjs)$/.test(f));
const MIGRATIONS = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();

describe("the condition is written down where a mint would meet it", () => {
  it("iam.ts names social:fill_slot as not mintable, with the condition", () => {
    assert.equal(typeof CONDITION, "string",
      "iam.ts NOT_MINTABLE_SCOPES does not name social:fill_slot. Removing it is allowed ONLY once the "
      + "social publish path requires a per-post human approval (legal audit L-16) — and then this "
      + "file must be changed in the same commit, with the test that proves the approval.");
    assert.match(CONDITION, /per-post human approval/);
    assert.ok(iam.KNOWN_SCOPES.includes(SCOPE),
      "HARNESS: social:fill_slot is no longer a known scope — this suite would be guarding nothing; re-derive it");
  });
});

describe("1 · the fixed lists iam.ts owns", () => {
  it("CLI_TOKEN_SCOPES and HOSTED_WORKER_SCOPES do not carry it", () => {
    assert.ok(iam.CLI_TOKEN_SCOPES.length >= 4, "HARNESS: CLI_TOKEN_SCOPES did not load");
    assert.ok(!iam.CLI_TOKEN_SCOPES.includes(SCOPE), failWith("CLI_TOKEN_SCOPES (every linked Mac)"));
    assert.ok(!iam.HOSTED_WORKER_SCOPES.includes(SCOPE), failWith("HOSTED_WORKER_SCOPES (mint_hosted_worker_token)"));
  });

  it("the runtime guard refuses it, by name", () => {
    assert.throws(() => iam.assertMintableScopes(["workspace:read", SCOPE], "a planted list"),
      (e) => e.message.includes(SCOPE) && e.message.includes("per-post human approval"));
    assert.doesNotThrow(() => iam.assertMintableScopes(iam.CLI_TOKEN_SCOPES, "CLI_TOKEN_SCOPES"));
  });
});

describe("2 · every service_tokens write in the edge functions", () => {
  const sites = FUNCTION_FILES.flatMap((abs) => {
    const src = readFileSync(abs, "utf8");
    return serviceTokenMints(src).map((s) => ({ ...s, file: relative(REPO, abs) }));
  });

  it("the scan finds the hosted worker mint, so a zero-site pass is impossible", () => {
    assert.ok(sites.some((s) => s.file.endsWith("workspace/index.ts")),
      "HARNESS: no service_tokens insert found in workspace/index.ts — mint_hosted_worker_token moved, and this scan no longer sees it");
  });

  it("each one issues a scope list this test can read, and none carries social:fill_slot", () => {
    for (const s of sites) {
      assert.ok(s.expr != null,
        `${s.file}: a service_tokens write with no readable \`scopes\` — ${s.payload.replace(/\s+/g, " ").slice(0, 160)}`);
      assert.ok(Array.isArray(s.scopes),
        `${s.file}: mints a scope list this test cannot evaluate (\`${s.expr}\`). A mint that takes its scopes `
        + `from a request or a parameter can carry ${SCOPE}; ${CONDITION}`);
      assert.ok(!s.scopes.includes(SCOPE), failWith(`${s.file} (service_tokens insert)`));
    }
  });
});

describe("3 · every migration", () => {
  const all = MIGRATIONS.map((f) => ({ file: f, sql: readFileSync(join(SUPA, "migrations", f), "utf8") }));

  it("the scan finds the clock mints, so a zero-statement pass is impossible", () => {
    const n = all.reduce((k, m) => k + migrationMints(m.sql).length, 0);
    assert.ok(n >= 4, `HARNESS: only ${n} service_tokens inserts found in supabase/migrations`);
  });

  it("no service_tokens insert carries it, and no migration's SQL names it", () => {
    for (const m of all) {
      for (const ins of migrationMints(m.sql)) {
        for (const arr of ins.arrays) assert.ok(!arr.includes(SCOPE), failWith(`${m.file} (insert into service_tokens)`));
      }
      assert.ok(!stripSqlComments(m.sql).includes(SCOPE), failWith(`${m.file} (outside a comment)`));
    }
  });
});

describe("4 · the operator's mint script", () => {
  it("cutover-morning.mjs mints a literal list without it", () => {
    const src = readFileSync(join(SUPA, "scripts/cutover-morning.mjs"), "utf8");
    const m = /scopes:\s*(\[[^\]]*\])/.exec(src);
    assert.ok(m, "HARNESS: cutover-morning.mjs no longer mints a literal scope list — read it again");
    const scopes = evaluateScopes(m[1]);
    assert.ok(Array.isArray(scopes) && scopes.length > 0, "HARNESS: cutover-morning's scope list did not evaluate");
    assert.ok(!scopes.includes(SCOPE), failWith("supabase/scripts/cutover-morning.mjs"));
  });
});

describe("5 · nothing else that ships names the scope", () => {
  /* The two places that may: the vocabulary (iam.ts) and the GATE on the
   * branch that would use it (workspace/index.ts `requireScope`). A gate is
   * not a mint. Anything else that ships and names the scope is a candidate
   * mint and has to be looked at by a person — this list is pinned, so a new
   * file turns this red rather than arriving unread. Tests, their harness and
   * prose are not shipped code. */
  const ALLOWED = new Set([
    "supabase/functions/_shared/iam.ts",
    "supabase/functions/workspace/index.ts",
  ]);
  const SHIPPED_ROOTS = ["supabase/functions", "supabase/scripts", "src", "web", "functions", "bin", "scripts", "mcp", "packages", "base44"];

  it("only the vocabulary and the gate name social:fill_slot in code", () => {
    const found = [];
    for (const root of SHIPPED_ROOTS) {
      const dir = join(REPO, root);
      if (!existsSync(dir)) continue;
      for (const abs of walk(dir, (f) => /\.(ts|js|mjs|cjs|jsx|tsx|sql|sh)$/.test(f))) {
        const rel = relative(REPO, abs).split("\\").join("/");
        if (/(^|\/)(test|tests|__tests__)\//.test(rel)) continue;
        const code = /\.sql$/.test(rel) ? stripSqlComments(readFileSync(abs, "utf8")) : stripTsComments(readFileSync(abs, "utf8"));
        if (code.includes(SCOPE)) found.push(rel);
      }
    }
    assert.ok(found.includes("supabase/functions/_shared/iam.ts"), "HARNESS: the scan did not even find the vocabulary");
    const unexpected = found.filter((f) => !ALLOWED.has(f));
    assert.deepEqual(unexpected, [], `these shipped files name ${SCOPE} and may mint it. ${CONDITION}`);
  });

  it("workspace/index.ts names it only in a requireScope gate", () => {
    const code = stripTsComments(readFileSync(join(SUPA, "functions/workspace/index.ts"), "utf8"));
    const uses = [...code.matchAll(/social:fill_slot/g)].map((m) => code.slice(Math.max(0, m.index - 60), m.index + 20));
    assert.ok(uses.length >= 1, "HARNESS: the gate on the fill branch is gone — re-derive this suite");
    for (const u of uses) {
      assert.match(u, /requireScope\(\s*auth\s*,\s*"social:fill_slot"\s*\)/, `workspace/index.ts names ${SCOPE} outside a requireScope gate: …${u}…`);
    }
  });
});

describe("PLANTED DEFECTS — each detector goes red on the defect it exists for", () => {
  it("a fixed list with the scope planted is refused at module load", async () => {
    const src = readFileSync(join(SUPA, "functions/_shared/iam.ts"), "utf8");
    const planted = src.replace(
      /export const CLI_TOKEN_SCOPES = Object\.freeze\(\[/,
      `export const CLI_TOKEN_SCOPES = Object.freeze([\n  "${SCOPE}",`,
    );
    assert.notEqual(planted, src, "HARNESS: could not plant the scope in CLI_TOKEN_SCOPES");
    /* A copy in a fresh temp directory this test creates and removes — never
     * in the tree (CLAUDE.md rule 8). Its one runtime import is inlined; the
     * type-only import is erased by node's own type stripping. */
    const inlined = planted
      .replace(/^import \{ HOSTED_WORKER_PURPOSE \} from "\.\/hosted-worker-token\.ts";$/m,
        'const HOSTED_WORKER_PURPOSE = "hosted_worker";')
      .replace(/^import type .*$/m, "");
    assert.notEqual(inlined, planted, "HARNESS: iam.ts imports changed — inline them here");
    const dir = mkdtempSync(join(tmpdir(), "fill-slot-planted-"));
    try {
      const file = join(dir, "iam-planted.ts");
      writeFileSync(file, inlined);
      await assert.rejects(() => import(pathToFileURL(file).href),
        (e) => e.message.includes(`CLI_TOKEN_SCOPES would mint ${SCOPE}`));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an insert payload carrying it is seen", () => {
    const src = `await sr.from("service_tokens").insert({ workspace_id: w, scopes: ["workspace:read", "${SCOPE}"], token_hash: h });`;
    const [site] = serviceTokenMints(src);
    assert.deepEqual(site.scopes, ["workspace:read", SCOPE]);
  });

  it("a mint that takes its scope list from the request cannot be evaluated, and so cannot pass", () => {
    const src = `await sr.from("service_tokens").insert({ workspace_id: w, scopes: body.scopes, token_hash: h });`;
    const [site] = serviceTokenMints(src);
    assert.equal(site.expr, "body.scopes");
    assert.equal(site.scopes, null);
    const shorthand = `const scopes = Array.isArray(body.scopes) ? body.scopes : [];\nawait sr.from("service_tokens").insert({ workspace_id: w, scopes });`;
    assert.equal(serviceTokenMints(shorthand)[0].scopes, null);
  });

  it("the hosted mint as written today evaluates to the fixed list", () => {
    const src = `const scopes = [...HOSTED_WORKER_SCOPES];\nawait sr.from("service_tokens").insert({ workspace_id: w, scopes, purpose: P });`;
    assert.deepEqual(serviceTokenMints(src)[0].scopes, [...iam.HOSTED_WORKER_SCOPES]);
  });

  it("a migration inserting it is seen, and a comment is not", () => {
    const sql = `-- ${SCOPE} in a comment\ninsert into public.service_tokens (workspace_id, scopes) values (ws.id, array['integration:use', '${SCOPE}']);`;
    const [ins] = migrationMints(sql);
    assert.ok(ins.arrays[0].includes(SCOPE));
    assert.ok(!stripSqlComments(`-- ${SCOPE}\nselect 1;`).includes(SCOPE));
  });
});
