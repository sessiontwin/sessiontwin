/**
 * THE TENANT BOUNDARY SCANNER.
 *
 * WHAT THIS IS FOR. Every table in this plane is RLS deny-all — each policy is
 * `using (false) with check (false)` for anon and authenticated, and the Edge
 * functions hold the service role. So the `.eq("workspace_id", …)` written at
 * the query IS the tenant boundary; there is no database backstop underneath
 * it. A dropped filter would not be refused by Postgres, it would be answered.
 *
 * NOTHING LEAKS TODAY. Every filter this scanner looks for is present in the
 * source as it stands. What this file exists to supply is the thing that was
 * missing: something that would NOTICE a filter being removed. The predecessor
 * of this scan watched six hand-written tables across three of the eight
 * handlers, and thirteen distinct filters were deleted one at a time without
 * the suite moving off 1848/1848.
 *
 * THREE RULES, and each one is here because its absence was measured:
 *
 *  1. THE TABLE LIST IS DERIVED, NEVER TRANSCRIBED. `deriveTenantTables()`
 *     reads `supabase/migrations/` and returns every table that actually has a
 *     `workspace_id` column. A hand-written list is a guard that stops growing
 *     the day it is written: the next migration adds a tenant table and no
 *     test anywhere notices it is unwatched.
 *
 *  2. THE CHAIN IS PARSED, NOT WINDOWED. The predecessor sliced a FIXED 800
 *     characters after each `.from("t")` and asked whether an
 *     `.eq("workspace_id"` appeared anywhere inside. That credits a NEIGHBOUR's
 *     filter to this query: removing the filter from the missions dedupe lookup
 *     in `workspace/index.ts` stayed green because a `scheduled_instructions`
 *     update fifteen lines below carried an `eq` of its own. `parseChains()`
 *     walks the actual `.method(...)` chain — balanced parens, strings,
 *     template literals and comments — and stops at the end of the expression.
 *     A filter that belongs to the next statement can no longer be borrowed.
 *
 *  3. AN EXEMPTION IS PINNED TO THE TEXT IT EXEMPTS. A handful of chains are
 *     scoped by something other than their own `.eq("workspace_id")` — an
 *     ownership pre-check, a helper that refuses to build a row without one.
 *     Those live in EXEMPTIONS with a written reason and the normalised text
 *     of the exact chain. Edit the chain and the exemption stops matching and
 *     the scan goes red; delete the chain and the exemption is reported as
 *     dead. An exemption cannot widen to cover a query it was not written for.
 *
 * This module reads source. It asserts nothing on its own — the suites in
 * `supabase/test/*.test.mjs` do the asserting.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/* ── 1. the schema, derived ────────────────────────────────────────────── */

/**
 * Every table declared in `supabase/migrations/` and, of those, the ones
 * carrying a `workspace_id` column. Handles `create table … ( … )` bodies and
 * `alter table … add column [if not exists] workspace_id …`.
 *
 * @param {string} supaRoot absolute path to `sessiontwin/supabase`
 * @returns {{tables: string[], tenantTables: string[], sources: Record<string,string>}}
 */
export function deriveTenantTables(supaRoot) {
  const dir = join(supaRoot, "migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const tables = new Set();
  const tenant = new Set();
  /** table -> migration filename that first proved it tenant-scoped */
  const sources = {};

  for (const file of files) {
    const sql = stripSqlComments(readFileSync(join(dir, file), "utf8"));

    // create table [if not exists] public.<name> ( <body> )
    const createRe = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z0-9_]+)\s*\(/gi;
    for (let m = createRe.exec(sql); m; m = createRe.exec(sql)) {
      const name = m[1];
      tables.add(name);
      const body = balanced(sql, m.index + m[0].length - 1, "(", ")");
      if (body != null && /(^|,)\s*workspace_id\s+[a-z]/i.test(body)) {
        if (!tenant.has(name)) sources[name] = file;
        tenant.add(name);
      }
    }

    // alter table [only] public.<name> ... add column [if not exists] workspace_id
    const alterRe =
      /alter\s+table\s+(?:only\s+)?(?:public\.)?([a-z0-9_]+)([\s\S]*?);/gi;
    for (let m = alterRe.exec(sql); m; m = alterRe.exec(sql)) {
      if (/add\s+column\s+(?:if\s+not\s+exists\s+)?workspace_id\b/i.test(m[2])) {
        const name = m[1];
        tables.add(name);
        if (!tenant.has(name)) sources[name] = file;
        tenant.add(name);
      }
    }
  }

  return {
    tables: [...tables].sort(),
    tenantTables: [...tenant].sort(),
    sources,
  };
}

/** The tenant ROOT. It has an `id`, not a `workspace_id`; it is scoped by identity. */
export const ROOT_TABLE = "workspaces";

/**
 * EVERY file the tenant boundary is written in — DISCOVERED, never listed.
 *
 * Until 2026-09-30 this was a hand-written list of nineteen files, and it had
 * stopped growing the way rule 1 above says a hand list always does:
 * `_shared/model-lane-allowance.ts` (the free-plan allowance read on
 * `model_lane_calls`), `_shared/mission-outcome-write.ts` (reads `approvals`,
 * writes and reads `mission_outcomes`), `_shared/context-pack-load.ts` (eight
 * tenant reads that feed the model's context) and `_shared/deletion.ts` were
 * all querying tenant tables with the service role and were watched by nothing
 * (TECH-DEBT T9). A filter deleted from any of them stayed green.
 *
 * So the list is now every `supabase/functions/**\/*.ts` that holds at least
 * one query chain — a `.from(` the scan itself would read, i.e. not
 * `sr.storage.from(bucket)` (object storage) and not `Array.from(…)` (a
 * capitalised receiver is a class) — minus SCAN_EXCLUDED, where every entry
 * carries its reason. The eight deployed entry points are among them by
 * construction; `tenant-boundary-matrix.test.mjs` checks that and a floor.
 */
export const SCAN_EXCLUDED = {
  "functions/_shared/employee-chat.ts":
    "Scanned by employee-chat-isolation.test.mjs instead, with the same scanner "
    + "and the same zero-miss rule, beside the runtime behaviour that file also "
    + "needs. Scanning it twice would put one query in two verdicts.",
};

/** Is `rel` a file this scan must read — does it hold a query chain? */
function holdsQueryChain(src) {
  return parseChains(src).some((c) => c.receiver !== "storage" && !/^[A-Z]/.test(c.receiver));
}

/**
 * @param {string} supaRoot absolute path to `sessiontwin/supabase`
 * @returns {string[]} paths relative to supaRoot: entry points first, then the
 *   rest, each group sorted — deterministic, so the committed matrix is too.
 */
export function deriveScannedFiles(supaRoot) {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === "node_modules") continue;
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else if (name.endsWith(".ts")) {
        const rel = relative(supaRoot, abs).split(sep).join("/");
        if (!(rel in SCAN_EXCLUDED) && holdsQueryChain(readFileSync(abs, "utf8"))) found.push(rel);
      }
    }
  };
  walk(join(supaRoot, "functions"));
  const entry = (f) => /^functions\/[^/]+\/index\.ts$/.test(f) && !f.startsWith("functions/_shared/");
  return [...found.filter(entry).sort(), ...found.filter((f) => !entry(f)).sort()];
}

/* SCANNED_FILES itself is computed at the END of this module: deriving it
 * runs parseChains, whose constants are declared below this point. */

function stripSqlComments(sql) {
  // Only line comments — block comments are not used in these migrations and
  // stripping them naively would eat `/*` inside a dollar-quoted body.
  return sql.replace(/^\s*--.*$/gm, "");
}

/** Slice the balanced region starting at `open` (which must be the open char). */
function balanced(text, open, openCh, closeCh) {
  if (text[open] !== openCh) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "'" ) { i = skipSqlString(text, i); continue; }
    if (c === openCh) depth++;
    else if (c === closeCh) {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

function skipSqlString(text, i) {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "'") {
      if (text[j + 1] === "'") { j++; continue; }
      return j;
    }
  }
  return text.length;
}

/* ── 2. the chain parse ────────────────────────────────────────────────── */

const WRITE_OPS = new Set(["insert", "upsert"]);
const FILTER_OPS = new Set(["select", "update", "delete"]);

/**
 * Every `.from(…)` query chain in a TypeScript source, sliced at its real end.
 *
 * A chain is `.from(<arg>)` followed by as many `.name(…)` links as the
 * expression actually continues for. The walk skips whitespace, `//` and
 * `/* *\/` comments, and tolerates `?.`; it stops the moment the next
 * non-trivial character is not a `.` beginning another call. Nothing after
 * that point can be credited to this query.
 *
 * @param {string} src
 * @returns {Array<{table:string,dynamic:boolean,op:string,methods:Array<{name:string,arg:string}>,
 *   index:number,line:number,text:string}>}
 */
export function parseChains(src) {
  const out = [];
  const needle = ".from(";
  // Comments and string bodies are blanked before the search. `.from(` quoted
  // inside a doc comment is prose, and treating it as a query once made this
  // scanner walk 3,000 characters of English looking for a closing paren.
  const mask = maskSource(src);
  let at = 0;
  while (true) {
    const i = mask.indexOf(needle, at);
    if (i < 0) break;
    at = i + needle.length;

    const openParen = i + needle.length - 1;
    const closeParen = matchParen(src, openParen);
    const arg = src.slice(openParen + 1, closeParen).trim();
    const lit = /^(["'])([a-zA-Z0-9_]+)\1$/.exec(arg);
    const table = lit ? lit[2] : arg;
    const dynamic = !lit;

    const { methods, end } = walkChain(src, closeParen + 1);
    const all = [{ name: "from", arg }, ...methods];
    const op = all.find((m) => WRITE_OPS.has(m.name) || FILTER_OPS.has(m.name))?.name
      || "unknown";
    // `sr.storage.from(bucket)` is object storage, not a table.
    const receiver = (/([A-Za-z0-9_$]+)\s*$/.exec(mask.slice(Math.max(0, i - 80), i)) || [])[1] || "";

    out.push({
      table,
      dynamic,
      receiver,
      op,
      methods: all,
      index: i,
      line: src.slice(0, i).split("\n").length,
      text: src.slice(i, end),
    });
  }
  return out;
}

/**
 * Same-length copy of `src` with the BODY of every comment and string literal
 * replaced by spaces (newlines kept so line numbers survive). Quotes and
 * comment delimiters are kept so the parser can still see structure.
 */
export function maskSource(src) {
  const out = src.split("");
  const blank = (a, b) => {
    for (let k = a; k < b && k < out.length; k++) {
      if (out[k] !== "\n") out[k] = " ";
    }
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      const end = nl < 0 ? src.length : nl;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? src.length : end + 2;
      blank(i, stop);
      i = stop - 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const close = skipString(src, i);
      // Keep the quotes; blank what is between them.
      blank(i + 1, close);
      i = close;
      continue;
    }
  }
  return out.join("");
}

/** Index of the `)` matching the `(` at `open`, honouring strings and comments. */
function matchParen(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const j = skipComment(src, i);
    if (j !== i) { i = j - 1; continue; }
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") { i = skipString(src, i); continue; }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return src.length - 1;
}

/** If `i` starts a comment, the index just past it; otherwise `i`. */
function skipComment(src, i) {
  if (src[i] !== "/") return i;
  if (src[i + 1] === "/") {
    const nl = src.indexOf("\n", i);
    return nl < 0 ? src.length : nl + 1;
  }
  if (src[i + 1] === "*") {
    const end = src.indexOf("*/", i + 2);
    return end < 0 ? src.length : end + 2;
  }
  return i;
}

/** Walk `.name(...)` links from `i` until the expression stops continuing. */
function walkChain(src, i) {
  const methods = [];
  let cursor = i;
  for (;;) {
    let j = cursor;
    for (;;) {
      const k = skipTrivia(src, j);
      if (k === j) break;
      j = k;
    }
    // optional chaining and plain member access both continue the chain
    if (src[j] === "?" && src[j + 1] === ".") j += 1;
    if (src[j] !== ".") return { methods, end: cursor };
    const nameMatch = /^\.\s*([A-Za-z_$][A-Za-z0-9_$]*)/.exec(src.slice(j));
    if (!nameMatch) return { methods, end: cursor };
    let k = j + nameMatch[0].length;
    for (;;) {
      const n = skipTrivia(src, k);
      if (n === k) break;
      k = n;
    }
    if (src[k] !== "(") return { methods, end: cursor };
    const close = matchParen(src, k);
    methods.push({ name: nameMatch[1], arg: src.slice(k + 1, close) });
    cursor = close + 1;
  }
}

/** If `i` starts whitespace or a comment, return the index just past it. */
function skipTrivia(src, i) {
  const c = src[i];
  if (c === " " || c === "\t" || c === "\n" || c === "\r") return i + 1;
  if (c === "/" && src[i + 1] === "/") {
    const nl = src.indexOf("\n", i);
    return nl < 0 ? src.length : nl + 1;
  }
  if (c === "/" && src[i + 1] === "*") {
    const end = src.indexOf("*/", i + 2);
    return end < 0 ? src.length : end + 2;
  }
  return i;
}

/** Index of the closing quote of the string starting at `i`. */
function skipString(src, i) {
  const quote = src[i];
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === "\\") { j++; continue; }
    if (quote === "`" && c === "$" && src[j + 1] === "{") {
      j = matchBrace(src, j + 1);
      continue;
    }
    if (c === quote) return j;
  }
  return src.length - 1;
}

function matchBrace(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") { i = skipString(src, i); continue; }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return i; }
  }
  return src.length - 1;
}

/* ── 3. is this chain scoped? ──────────────────────────────────────────── */

const SCOPE_COLUMN = "workspace_id";

/**
 * The columns of `workspaces` that IDENTIFY a tenant. A read of the root table
 * keyed on one of these is the step that decides who the caller is; a read
 * keyed on nothing at all is a wildcard over every company on the plane.
 */
export const ROOT_IDENTITY_KEYS = [
  "id",
  "owner_email",
  "member_emails",
  "cli_token_hash",
  "stripe_customer_id",
  "stripe_subscription_id",
];

/**
 * A chain whose table is an expression this scanner cannot resolve. It still
 * has to carry a `workspace_id` predicate — a query whose table is decided at
 * runtime is the LAST place to relax a tenant filter.
 */
export function classifyDynamicChain(chain) {
  for (const m of chain.methods) {
    if ((m.name === "eq" || m.name === "in" || m.name === "filter")
      && /^\s*["']workspace_id["']/.test(m.arg)) {
      return { scoped: true, how: `.${m.name}("workspace_id") [dynamic table]` };
    }
  }
  if (WRITE_OPS.has(chain.op)) {
    const payload = chain.methods.find((m) => WRITE_OPS.has(m.name))?.arg ?? "";
    if (payloadNamesColumn(payload, SCOPE_COLUMN)) {
      return { scoped: true, how: "payload:inline [dynamic table]" };
    }
  }
  return { scoped: false, how: "dynamic_table_without_workspace_id" };
}

/**
 * `const NAME = "literal"` across `functions/_shared/`, so
 * `.from(SKILL_CARRIES_TABLE)` resolves to `skill_carries` instead of being
 * written off as unreadable. A name defined twice with different values is
 * dropped rather than guessed.
 */
export function resolveTableConstants(supaRoot, extraFiles = []) {
  const sharedDir = join(supaRoot, "functions", "_shared");
  const files = readdirSync(sharedDir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join(sharedDir, f))
    .concat(extraFiles.map((f) => join(supaRoot, f)));
  const map = {};
  for (const abs of files) {
    const src = readFileSync(abs, "utf8");
    const re =
      /\b(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*(?::\s*[^=]+?)?=\s*["']([a-z0-9_-]+)["']/g;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      if (m[1] in map && map[m[1]] !== m[2]) map[m[1]] = null; // ambiguous — refuse
      else if (!(m[1] in map)) map[m[1]] = m[2];
    }
  }
  for (const k of Object.keys(map)) if (!map[k]) delete map[k];
  return map;
}

/**
 * Does a chain carry its own tenant predicate?
 *
 * FILTER chains (select/update/delete) need a filter naming `workspace_id`:
 * `.eq`, `.in`, `.filter`, `.match({workspace_id})`, `.is`, `.neq` is refused.
 * WRITE chains (insert/upsert) need `workspace_id` in the payload they hand
 * over — either written inline, or in a `const` object literal in this same
 * file that the payload identifier names.
 *
 * The ROOT table (`workspaces`) has no `workspace_id`; it is scoped by
 * `.eq("id", …)` or by a unique tenant key.
 *
 * @returns {{scoped:boolean, how:string}}
 */
export function classifyChain(chain, src, { rootTable = ROOT_TABLE } = {}) {
  const isRoot = chain.table === rootTable;
  const column = isRoot ? "id" : SCOPE_COLUMN;

  if (isRoot && !WRITE_OPS.has(chain.op)) {
    /* THE ROOT IS RESOLVED, NOT FILTERED. `workspaces` has no workspace_id;
     * a read of it is either "this workspace, by id" or the step that DECIDES
     * which workspace the caller is — a CLI token hash, an owner email, a
     * membership array, a Stripe customer id. Those are the credentials the
     * tenant is derived from, so they cannot themselves be tenant-filtered.
     * The set is closed and written out: a new identity key added to the
     * schema turns this red until someone decides it belongs here. */
    for (const m of chain.methods) {
      const key = /^\s*["']([a-z_]+)["']/.exec(m.arg)?.[1];
      if (!key) continue;
      if ((m.name === "eq" || m.name === "in" || m.name === "filter" || m.name === "contains")
        && ROOT_IDENTITY_KEYS.includes(key)) {
        return { scoped: true, how: `.${m.name}("${key}") [root identity]` };
      }
    }
  }

  if (WRITE_OPS.has(chain.op)) {
    if (isRoot) return { scoped: true, how: "root_insert" };
    const payload = chain.methods.find((m) => WRITE_OPS.has(m.name))?.arg ?? "";
    const inline = payloadNamesColumn(payload, SCOPE_COLUMN);
    if (inline) return { scoped: true, how: `payload:${inline}` };
    const resolved = resolvePayloadIdentifier(payload, src);
    if (resolved) return { scoped: true, how: `payload_const:${resolved}` };
    return { scoped: false, how: "write_without_workspace_id" };
  }

  for (const m of chain.methods) {
    if ((m.name === "eq" || m.name === "in" || m.name === "filter")
      && new RegExp(`^\\s*["']${column}["']`).test(m.arg)) {
      return { scoped: true, how: `.${m.name}("${column}")` };
    }
    if (m.name === "match" && new RegExp(`[{,\\s]${column}\\s*:`).test(m.arg)) {
      return { scoped: true, how: `.match({${column}})` };
    }
  }
  return { scoped: false, how: `no_${column}_filter` };
}

/**
 * `workspace_id` as a TOP-LEVEL key of the object (or of every object in the
 * array) being written. Depth matters: a `params: { workspace_id }` nested
 * inside a jsonb column is not the row's tenant, and counting it would be the
 * same mistake as counting a neighbour's filter.
 */
function payloadNamesColumn(payload, column) {
  const t = payload.trim();
  if (t.startsWith("{")) {
    return objectHasTopLevelKey(t, matchBrace(t, 0), column) ? "inline" : null;
  }
  if (t.startsWith("[")) {
    const objs = topLevelObjects(t);
    if (!objs.length) return null;
    return objs.every(([a, b]) => objectHasTopLevelKey(t, b, column, a))
      ? "inline_array"
      : null;
  }
  return null;
}

/** Is `column` a key at depth 1 of the object literal spanning [open, close]? */
function objectHasTopLevelKey(text, close, column, open = 0) {
  let depth = 0;
  for (let i = open; i <= close && i < text.length; i++) {
    const j = skipComment(text, i);
    if (j !== i) { i = j - 1; continue; }
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") { i = skipString(text, i); continue; }
    if (c === "{" || c === "[" || c === "(") { depth++; continue; }
    if (c === "}" || c === "]" || c === ")") { depth--; continue; }
    if (depth !== 1) continue;
    const m = new RegExp(`^${column}\\s*:`).exec(text.slice(i));
    if (m && !/[A-Za-z0-9_$.]/.test(text[i - 1] || "")) return true;
  }
  return false;
}

/** `[ {…}, {…} ]` → the [open, close] index pairs of each element object. */
function topLevelObjects(text) {
  const out = [];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const j = skipComment(text, i);
    if (j !== i) { i = j - 1; continue; }
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") { i = skipString(text, i); continue; }
    if (c === "[" || c === "(") { depth++; continue; }
    if (c === "]" || c === ")") { depth--; continue; }
    if (c === "{" && depth === 1) {
      const close = matchBrace(text, i);
      out.push([i, close]);
      i = close;
    }
  }
  return out;
}

/**
 * `insert(row)` where `row` is a `const`/`let` object literal in this file.
 * Resolves ONE hop and only to a literal — no chains of aliases, no imports,
 * no spread (a spread means the key may or may not be there, and "may" is not
 * a boundary). Returns the identifier if it resolves, else null.
 */
function resolvePayloadIdentifier(payload, src) {
  const id = /^[A-Za-z_$][A-Za-z0-9_$]*$/.exec(payload.trim());
  if (!id) return null;
  const name = id[0];
  const decl = new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*(?::[^=]+)?=\\s*\\{`);
  const m = decl.exec(src);
  if (!m) return null;
  const open = src.indexOf("{", m.index + m[0].length - 1);
  const close = matchBrace(src, open);
  const body = src.slice(open, close + 1);
  if (body.includes("...")) return null;
  return objectHasTopLevelKey(body, body.length - 1, SCOPE_COLUMN) ? name : null;
}

/* ── 4. exemptions, pinned to their own text ───────────────────────────── */

/** Whitespace-collapsed chain text — the key an exemption is pinned to. */
export function normalise(text) {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Chains that are tenant-scoped by something OTHER than their own filter.
 *
 * Each entry names the file, the table, and the EXACT chain text (whitespace
 * collapsed). A change to the chain unpins the exemption and the scan goes
 * red; a removal of the chain leaves the exemption dead, which the suite also
 * reports. There is deliberately no wildcard and no per-table blanket.
 */
export const EXEMPTIONS = [
  {
    file: "functions/health/index.ts",
    table: "workspaces",
    chain: '.from("workspaces").select("id").limit(1)',
    why:
      "The liveness probe. It has no caller tenant to scope to — the point is "
      + "'can this deployment reach the control plane at all', and it reads one "
      + "id it never returns. Nothing from the row reaches the response body.",
  },
  {
    file: "functions/report/index.ts",
    table: "company_maps",
    chain:
      '.from("company_maps").select("id, scanned_at") .eq("repository_id", repoRow.id).eq("mission_id", missionId).maybeSingle()',
    why:
      "The duplicate-insert answer. `repoRow` was loaded three statements above "
      + 'with .eq("workspace_id", workspaceId) and `missionId` came from the '
      + "claim lease, so both keys are already this workspace's. Only the row "
      + "id and scanned_at are returned.",
  },
  {
    file: "functions/report/index.ts",
    table: "session_learnings",
    chain: '.from("session_learnings").insert(row).select("id").maybeSingle()',
    why:
      "`row` comes from validateSessionLearnings(posted, { workspace_id: "
      + "workspaceId, … }) — _shared/session-learnings.ts stamps workspace_id "
      + "on every row it emits from that context, and the posted body cannot "
      + "supply one.",
  },
  {
    file: "functions/_shared/model-lane-meter.ts",
    table: "model_lane_calls",
    chain: '.from(MODEL_LANE_CALLS_TABLE).insert(row)',
    why:
      "`row` comes from `modelLaneCallRow(input)`, a PURE function two hundred "
      + "lines above that RETURNS NULL rather than a partial row when it cannot "
      + "establish a workspace — `const workspaceId = String(input.workspaceId "
      + "|| '').trim(); if (!workspaceId) return null;` is its first branch, and "
      + "the caller turns that null into `meter_no_workspace` without touching "
      + "the table. So a row that reaches this insert carries a workspace_id by "
      + "construction, exactly as `decideVerdictRow` and `validateSessionLearnings` "
      + "do for the two exemptions below and above. The workspace itself is "
      + "resolved by the Edge from the credential and is never read off a request "
      + "body. This chain became visible to the scan on 2026-09-06 when "
      + "model_lane_calls joined TENANT_TABLES — the write has always been "
      + "scoped; nothing was watching it until then.",
  },
  {
    file: "functions/_shared/mission-outcome-write.ts",
    table: "mission_outcomes",
    chain: '.from(MISSION_OUTCOMES_TABLE).insert(row)',
    why:
      "`row` comes from `missionOutcomeRow(...)` in the same file, a PURE "
      + "function whose first branch is `if (!workspaceId || !missionId) return "
      + "null;` and whose only return of a row sets `workspace_id: workspaceId`; "
      + "the caller answers `outcome_bad_input` on null without touching the "
      + "table. So a row that reaches this insert carries a workspace_id by "
      + "construction — the `modelLaneCallRow` shape above. The workspace is "
      + "resolved by the Edge from the credential. This chain became visible to "
      + "the scan on 2026-09-30 when the file list stopped being hand-written "
      + "(TECH-DEBT T9).",
  },
  {
    file: "functions/verify/index.ts",
    table: "verdicts",
    chain: '.from("verdicts").insert(decision.row).select("*").maybeSingle()',
    why:
      "decideVerdictRow refuses to BUILD a row without a workspace_id — held "
      + "by verdict-write.test.mjs and by the 'decideVerdictRow refuses missing "
      + "workspace_id' case in isolation-cross-workspace.test.mjs. The row is "
      + "not composed here.",
  },
  {
    file: "functions/billing/index.ts",
    table: "license_activations",
    chain:
      '.from("license_activations") .select("key_fingerprint, workspace_id") .eq("key_fingerprint", fingerprint) .maybeSingle()',
    why:
      "DELIBERATELY cross-workspace, like push_subscriptions below. One license "
      + "key activates one company (20260917100000, DECISIONS-2026-09-06 #6: one "
      + "key upgraded three); this asks whether ANY workspace already holds the "
      + "key's SHA-256 and answers 409 when it is not the caller's. It reads the "
      + "fingerprint it already has and the workspace_id it compares, and "
      + "runLicenseActivation returns neither — the caller learns only "
      + "`license_already_activated`. The matching INSERT is scoped inline.",
  },
  {
    file: "functions/stripe-webhook/index.ts",
    table: "checkout_redemptions",
    chain:
      '.from("checkout_redemptions") .select("workspace_id") .eq("stripe_customer_id", customerId) .order("redeemed_at", { ascending: false }) .limit(1)',
    why:
      "DELIBERATELY cross-workspace: this is the step that DECIDES the tenant "
      + "for a subscription event that names only a Stripe customer — the "
      + "payment-link cancellation that used to resolve to nobody and leave "
      + "permanent Pro (DECISIONS-2026-09-06 #6, hole 4). It is the same shape "
      + "as `.eq(\"stripe_customer_id\")` on the root table, which the scan "
      + "already accepts as a root identity key; the ledger row is asked "
      + "first because the payment-link path never stamps the workspace. It "
      + "reads one column — the id it is resolving — and returns that id and "
      + "nothing else.",
  },
  {
    file: "functions/workspace/index.ts",
    table: "push_subscriptions",
    chain:
      '.from("push_subscriptions") .select("id, workspace_id") .eq("endpoint", endpoint) .maybeSingle()',
    why:
      "DELIBERATELY cross-workspace, and the only one in this list that is. One "
      + "browser push endpoint belongs to one workspace; this asks whether some "
      + "OTHER workspace already holds it, and answers 409 rather than moving "
      + "it. It discloses existence, never content — the two columns it reads "
      + "are the id and the workspace_id it is comparing.",
  },
  {
    file: "functions/workspace/index.ts",
    table: "push_subscriptions",
    chain:
      '.from("push_subscriptions").update(row) .eq("id", held.id).select("id, created_at, last_seen_at").maybeSingle()',
    why:
      "`held` is the row the lookup above returned, and the branch between them "
      + "returns 409 when held.workspace_id is not the caller's — so held.id is "
      + "already this workspace's row. `row` carries workspace_id too, so the "
      + "update cannot move the subscription to another company.",
  },
  {
    file: "functions/workspace/index.ts",
    table: "fleet_streams",
    chain:
      '.from("fleet_streams") .insert(fleetStreamRows(workspaceId, String(fleetMission.id), streams))',
    why:
      "fleetStreamRows(workspaceId, …) stamps workspace_id on every row it "
      + "returns (_shared/fleet-streams.ts) and takes it as its first argument, "
      + "so a caller cannot omit it.",
  },
  {
    file: "functions/workspace/index.ts",
    table: "repositories",
    chain:
      '.from("repositories").update({ understanding: { code_context_lines: lines, source: "postcard" }, }).eq("id", row.id as string).select("*").maybeSingle()',
    why:
      "register_repo's backfill. `row` is only ever the `existing` row loaded "
      + 'with .eq("workspace_id", workspaceId).eq("full_name", fullName), or '
      + "the `revived` row that update returned, so the id is already this "
      + "workspace's.",
  },
  {
    file: "functions/workspace/index.ts",
    table: "repositories",
    chain:
      '.from("repositories").update({ status: "active", default_branch: defaultBranch, }).eq("id", existing.id).select("*").maybeSingle()',
    why:
      "Reviving an archived registration. `existing` was loaded with "
      + '.eq("workspace_id", workspaceId) immediately above.',
  },
  {
    file: "functions/_shared/auth.ts",
    table: "service_tokens",
    chain: '.from("service_tokens") .select("*") .eq("token_hash", digest) .limit(1)',
    why:
      "Identity resolution, like the `workspaces` lookups beside it. The token "
      + "hash IS the credential; the workspace is read OUT of the row that "
      + "matches (`tok.workspace_id` feeds the workspaces lookup on the next "
      + "line). There is no workspace to filter by until this read returns.",
  },
  {
    file: "functions/_shared/signup-gate.ts",
    table: "workspaces",
    chain: '.from("workspaces").select("id").limit(1)',
    why:
      "The first-founder bootstrap. It asks whether ANY workspace exists on "
      + "this deployment, and is reached only when no signup admin is "
      + "configured. It reads one id and returns a boolean.",
  },
  {
    file: "functions/_shared/web-push.ts",
    table: "push_subscriptions",
    chain: '.from("push_subscriptions").delete().in("id", deadIds)',
    why:
      "`deadIds` are ids from `rows`, which were read forty lines above with "
      + '.eq("workspace_id", workspaceId) — the ids of subscriptions THIS '
      + "workspace owns that the push service answered 404/410 for. No id can "
      + "enter that list from anywhere else.",
  },
  {
    file: "functions/_shared/employee-grant.ts",
    table: "skill_carries",
    chain:
      '.from(SKILL_CARRIES_TABLE).upsert(carries, { onConflict: SKILL_CARRIES_CONFLICT, ignoreDuplicates: true, })',
    why:
      "`carries` comes from skillCarryRows(…, { workspace_id: opts.workspaceId, "
      + "mission_id: opts.missionId }), which returns [] unless BOTH are valid "
      + "uuids and stamps workspace_id on every row (_shared/skill-carriage.ts). "
      + "An unstamped row cannot be produced.",
  },
];

/* ── 5. the scan ───────────────────────────────────────────────────────── */

/**
 * Scan a set of files for tenant chains and report misses, the coverage
 * matrix, dynamic `.from(<expr>)` calls, and which exemptions fired.
 *
 * @param {{root:string, files:string[], tenantTables:string[], rootTable?:string,
 *   read:(rel:string)=>string}} opts
 */
export function scanTenantBoundary({
  root,
  files,
  tenantTables,
  rootTable = ROOT_TABLE,
  read,
  constants = {},
}) {
  const watched = new Set([...tenantTables, rootTable]);
  const misses = [];
  const dynamic = [];
  const cells = new Map(); // `${file} ${table}` -> {ops:Set, count, scoped, exempt}
  const usedExemptions = new Set();

  for (const rel of files) {
    const src = read(rel);
    for (const raw of parseChains(src)) {
      // Object storage is a different plane; `sr.storage.from(bucket)` is not
      // a table query and has no workspace_id to filter on.
      if (raw.receiver === "storage") continue;
      // `Array.from(s)`, `Buffer.from(…)` — a capitalised receiver is a class,
      // not a Postgrest client. Named so this exclusion cannot quietly widen.
      if (/^[A-Z]/.test(raw.receiver)) continue;

      const chain = { ...raw };
      if (chain.dynamic && constants[chain.table]) {
        chain.resolvedFrom = chain.table;
        chain.table = constants[chain.table];
        chain.dynamic = false;
      }
      /* A table named by an expression this scanner cannot resolve
       * (`op.table`, `subject.table`) is NOT waved through — it is held to the
       * same predicate as a named one, because "we could not tell which table"
       * is the weakest possible reason to stop checking. It is reported too,
       * so the blind spot stays visible rather than becoming a silent pass. */
      if (chain.dynamic) {
        dynamic.push({ file: rel, line: chain.line, expr: chain.table, op: chain.op });
      } else if (!watched.has(chain.table)) {
        if (chain.resolvedFrom) {
          dynamic.push({
            file: rel,
            line: chain.line,
            expr: `${chain.resolvedFrom} -> ${chain.table} (no workspace_id column in migrations)`,
            op: chain.op,
          });
        }
        continue;
      }

      const verdict = chain.dynamic
        ? classifyDynamicChain(chain)
        : classifyChain(chain, src, { rootTable });
      let scoped = verdict.scoped;
      let how = verdict.how;
      if (!scoped) {
        const key = normalise(chain.text);
        const hit = EXEMPTIONS.findIndex(
          (e) => e.file === rel && e.table === chain.table && e.chain === key,
        );
        if (hit >= 0) {
          usedExemptions.add(hit);
          scoped = true;
          how = "exempt";
        }
      }
      if (!scoped) {
        misses.push({
          file: rel,
          line: chain.line,
          table: chain.table,
          op: chain.op,
          how,
          text: normalise(chain.text).slice(0, 200),
        });
      }

      const key = `${rel} ${chain.table}`;
      const cell = cells.get(key) || { ops: new Set(), count: 0, unscoped: 0, exempt: 0 };
      cell.ops.add(chain.op);
      cell.count += 1;
      if (how === "exempt") cell.exempt += 1;
      if (!scoped) cell.unscoped += 1;
      cells.set(key, cell);
    }
  }

  /* Dead only within the files actually scanned — an exemption for a file this
   * call did not open is not evidence of anything. */
  const deadExemptions = EXEMPTIONS
    .map((e, i) => ({ ...e, i }))
    .filter((e) => files.includes(e.file) && !usedExemptions.has(e.i))
    .map((e) => `${e.file} ${e.table} ${e.chain}`);

  return { misses, dynamic, cells, deadExemptions, root, files, tenantTables, rootTable };
}

/* ── 6. the artifact ───────────────────────────────────────────────────── */

const OP_LETTER = { select: "S", insert: "I", update: "U", upsert: "P", delete: "D", unknown: "?" };

/**
 * Render the table × handler matrix. Deterministic: same source, same bytes.
 * A cell is `n·OPS` for n watched chains, `—` for a table this file never
 * touches. `!` marks a cell holding an unscoped chain, `*` an exempt one.
 */
export function renderMatrix(scan) {
  const { cells, files, tenantTables, rootTable } = scan;
  const rows = [rootTable, ...tenantTables];
  const touched = rows.filter((t) => files.some((f) => cells.has(`${f} ${t}`)));
  const untouched = rows.filter((t) => !touched.includes(t));

  const shortName = (f) => f.replace(/^functions\//, "").replace(/\/index\.ts$/, "").replace(/\.ts$/, "");
  const head = ["table", ...files.map(shortName)];
  const body = touched.map((t) => [
    t,
    ...files.map((f) => {
      const c = cells.get(`${f} ${t}`);
      if (!c) return "—";
      const ops = [...c.ops].map((o) => OP_LETTER[o] || "?").sort().join("");
      return `${c.count}${ops}${c.exempt ? "*" : ""}${c.unscoped ? "!" : ""}`;
    }),
  ]);

  const widths = head.map((h, i) =>
    Math.max(h.length, ...body.map((r) => r[i].length)));
  const line = (cs) => "| " + cs.map((c, i) => c.padEnd(widths[i])).join(" | ") + " |";
  const rule = "|" + widths.map((w) => "-".repeat(w + 2)).join("|") + "|";

  const out = [];
  out.push("# Tenant boundary — table x handler matrix");
  out.push("");
  out.push("GENERATED. Do not hand-edit; regenerate with");
  out.push("`UPDATE_TENANT_MATRIX=1 node --test supabase/test/tenant-boundary-matrix.test.mjs`.");
  out.push("");
  out.push("Every table below has a `workspace_id` column in `supabase/migrations/`");
  out.push("(`workspaces` is the tenant root and is scoped by `id`). Every cell counts");
  out.push("the `.from(\"table\")` chains that file contains, and the scan requires each");
  out.push("one to carry its own tenant predicate.");
  out.push("");
  out.push("Cell: `<chains><ops>` — S select, I insert, U update, P upsert, D delete.");
  out.push("`*` a chain scoped by a pinned exemption, `!` a chain with no predicate.");
  out.push("`—` this file never queries that table.");
  out.push("");
  out.push("NOTE ON WHAT THIS MEASURES. It is a source scan. It proves the filter is");
  out.push("written, not that the plane refuses a cross-tenant read at runtime. The");
  out.push("runtime half is two FAKE-PLANE probes, two companies seeded on the in-memory");
  out.push("supabase-fake: `test/harness/supabase-plane/every-action-across-two-tenants-probe.mjs`");
  out.push("(held by `test/two-companies-cannot-reach-each-other-over-any-action.test.js`)");
  out.push("calls every `workspace` action as one company against the other's ids, and");
  out.push("`test/harness/supabase-plane/every-function-across-two-tenants-probe.mjs` (held by");
  out.push("`test/two-companies-cannot-reach-each-other-through-any-other-function.test.js`)");
  out.push("does the same for every other function directory, sends a non-owner member at");
  out.push("every owner-gated door, and compares replies for real and nonexistent ids. The");
  out.push("real handlers, but no Postgres and RLS not simulated; a `_shared/` file is reached");
  out.push("only through the handlers that call it. No hosted second tenant has been tested against.");
  out.push("");
  out.push(line(head));
  out.push(rule);
  for (const r of body) out.push(line(r));
  out.push("");
  out.push(`Tables with a workspace_id column and no query in any scanned file (${untouched.length}):`);
  out.push("");
  for (const t of untouched) out.push(`- ${t}`);
  out.push("");
  out.push(`Scanned files (${files.length}):`);
  out.push("");
  for (const f of files) out.push(`- ${f}`);
  out.push("");
  return out.join("\n");
}

/* ── 7. the scanned file list, derived (see deriveScannedFiles above) ───── */

const SUPA_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Every file the scan reads. Derived at import; see deriveScannedFiles. */
export const SCANNED_FILES = deriveScannedFiles(SUPA_ROOT);
