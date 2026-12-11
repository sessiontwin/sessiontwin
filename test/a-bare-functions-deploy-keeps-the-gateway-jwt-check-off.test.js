/**
 * A BARE `supabase functions deploy <name>` MUST NOT TURN THE GATEWAY JWT CHECK
 * BACK ON. (Production blocker P2-verify-jwt-in-config, 2026-10-28.)
 *
 * THE LANDMINE. Until this file, `verify_jwt = false` existed in exactly one
 * place: the `--no-verify-jwt` flag at the end of `npm run deploy:supabase`.
 * `supabase/config.toml` had no `[functions.*]` section at all. So the obvious
 * move for a hotfix or a rollback, deploying ONE function by hand —
 *
 *     supabase functions deploy stripe-webhook
 *
 * — deploys it with the platform's default, which is the gateway JWT check ON.
 * Nothing on this plane presents a Supabase JWT to that gate: Stripe signs its
 * deliveries with its own secret, and every machine token (`stwin_…`) and the
 * service bearer are resolved by `resolveAuth` inside the function, not by the
 * gateway. With the check on, stripe-webhook rejects every Stripe delivery
 * (billing events drop, and surface days later as retries in Stripe's
 * dashboard) and every hosted worker gets 401 before a byte of its handler
 * runs. The remedy reached for while already debugging would cause the outage.
 *
 * THE FIX is `[functions.<name>] verify_jwt = false` in `supabase/config.toml`
 * for every function, which `supabase functions deploy` reads when no flag is
 * given. The flag stays in `deploy:supabase` too: two statements of one fact.
 * Two statements drift, so this file pins them to each other — and to the
 * directories under `supabase/functions/` — in BOTH directions:
 *
 *   · a function deployed by `deploy:supabase` with no carve-out in config.toml
 *     is the landmine again, for that function;
 *   · a carve-out for a function `deploy:supabase` does not deploy is a ghost:
 *     it reads as coverage for something production does not serve.
 *
 * WHAT MAKES THIS STOP BEING A CHECK (CLAUDE.md rules 11 and 13), and the
 * answer to each:
 *   · empty lists agree vacuously — refused: both lists must be non-empty and
 *     must equal the function directories on disk;
 *   · a parser that misses a reformatted carve-out would read it as absent and
 *     go RED (the safe direction); a parser that reads `true`, `"false"` or a
 *     commented-out line as `false` would go GREEN wrongly — so the parser is
 *     tested below against reformatted restatements and against each of those;
 *   · a gate never watched refusing is not a gate — the comparison is run on
 *     fixtures that must each be refused, naming the function.
 *
 * WHAT IT CANNOT SEE: whether the Supabase CLI a person actually runs honours
 * `[functions.<name>] verify_jwt` (documented CLI behaviour; not measured by
 * this file), and what the hosted project is running right now (only
 * `supabase functions list` against it can say; this repository never asks).
 */

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOML = readFileSync(join(ROOT, "supabase/config.toml"), "utf8");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const DEPLOY = String(pkg.scripts?.["deploy:supabase"] || "");
const FUNCTIONS = join(ROOT, "supabase/functions");

/** Text before the first `#` that is not inside a quoted string. */
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === "\"" || c === "'") { quote = c; continue; }
    if (c === "#") return line.slice(0, i);
  }
  return line;
}

/** `functions . "stripe-webhook"` → ["functions", "stripe-webhook"]; null if unparseable. */
function keyPath(text) {
  const parts = [];
  let cur = "";
  let quote = null;
  for (const c of text) {
    if (quote) { if (c === quote) quote = null; else cur += c; continue; }
    if (c === "\"" || c === "'") { quote = c; continue; }
    if (c === ".") { parts.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (quote) return null;
  parts.push(cur.trim());
  return parts.some((p) => p === "") ? null : parts;
}

/**
 * Every `[functions.<name>]` table in a TOML text → Map(name → [raw verify_jwt
 * values, in order]). A table with no verify_jwt maps to []. Sub-tables
 * (`[functions.x.y]`) and arrays of tables are not function tables.
 */
export function functionTables(toml) {
  const out = new Map();
  let current = null;
  for (const raw of toml.split(/\r?\n/)) {
    const line = stripComment(raw).trim();
    if (!line) continue;
    if (line.startsWith("[[")) { current = null; continue; }
    const header = line.match(/^\[(.*)\]$/);
    if (header) {
      const path = keyPath(header[1]);
      current = path && path.length === 2 && path[0] === "functions" ? path[1] : null;
      if (current !== null && !out.has(current)) out.set(current, []);
      continue;
    }
    if (current === null) continue;
    const kv = line.match(/^(["']?)verify_jwt\1\s*=\s*(.*)$/);
    if (kv) out.get(current).push(kv[2].trim());
  }
  return out;
}

/** The function names `deploy:supabase` deploys, across every `functions deploy` command in it. */
export function deployedFunctions(script) {
  return script
    .split(/&&|\|\||;/)
    .flatMap((cmd) => {
      const m = cmd.match(/functions\s+deploy\s+([\s\S]*)$/);
      return m ? m[1].trim().split(/\s+/) : [];
    })
    .filter((a) => a && !a.startsWith("-"));
}

/** Every way the two lists disagree, as sentences naming the function. [] means they agree. */
export function disagreements({ tables, deployed }) {
  const problems = [];
  if (deployed.length === 0) problems.push("deploy:supabase deploys no function — agreement with nothing is not agreement");
  if (tables.size === 0) problems.push("config.toml has no [functions.<name>] table at all");
  for (const fn of deployed) {
    const values = tables.get(fn);
    if (!values) problems.push(`${fn}: deployed by deploy:supabase, but config.toml has no [functions.${fn}] — a bare \`supabase functions deploy ${fn}\` turns the gateway JWT check ON`);
    else if (values.length === 0) problems.push(`${fn}: [functions.${fn}] exists but sets no verify_jwt — the platform default (ON) applies`);
    else if (values.length > 1) problems.push(`${fn}: [functions.${fn}] sets verify_jwt ${values.length} times (${values.join(", ")})`);
    else if (values[0] !== "false") problems.push(`${fn}: [functions.${fn}] verify_jwt = ${values[0]}, not the boolean false`);
  }
  for (const fn of tables.keys()) {
    if (!deployed.includes(fn)) problems.push(`${fn}: config.toml carves out [functions.${fn}] but deploy:supabase does not deploy it — a ghost reads as coverage`);
  }
  return problems;
}

const onDisk = readdirSync(FUNCTIONS)
  .filter((name) => !name.startsWith("_"))
  .filter((name) => {
    try {
      return statSync(join(FUNCTIONS, name)).isDirectory() && statSync(join(FUNCTIONS, name, "index.ts")).isFile();
    } catch { return false; }
  })
  .sort();

describe("a bare `supabase functions deploy <name>` keeps the gateway JWT check off", () => {
  const tables = functionTables(TOML);
  const deployed = deployedFunctions(DEPLOY);

  test("the lists being compared are not empty, and deploy:supabase deploys exactly the functions on disk", () => {
    assert.ok(onDisk.length >= 8, `found only ${onDisk.length} functions under supabase/functions — is the path right?`);
    assert.deepEqual([...deployed].sort(), onDisk,
      "deploy:supabase and supabase/functions/ disagree — fix that first, or this comparison measures the wrong set");
  });

  test("config.toml's [functions.<name>] verify_jwt = false set IS the deploy:supabase function list", () => {
    assert.deepEqual(disagreements({ tables, deployed }), []);
    assert.deepEqual([...tables.keys()].sort(), [...deployed].sort());
  });

  test("the parser reads a carve-out however it is formatted (rule 9: a restatement, not the original layout)", () => {
    const t = functionTables([
      "[ functions . \"stripe-webhook\" ]   # Stripe sends no JWT",
      "verify_jwt=false#trailing",
      "",
      "[functions.'health']",
      "    \"verify_jwt\"   =   false",
      "[functions.notify]",
      "import_map = \"./x#y.json\"",
      "verify_jwt = false",
    ].join("\n"));
    assert.deepEqual([...t.entries()], [["stripe-webhook", ["false"]], ["health", ["false"]], ["notify", ["false"]]]);
  });

  test("the parser does not read ON, a string, a comment, or a sub-table as false", () => {
    const t = functionTables([
      "[functions.a]", "verify_jwt = true",
      "[functions.b]", "verify_jwt = \"false\"",
      "[functions.c]", "# verify_jwt = false",
      "# [functions.d]", "# verify_jwt = false",
      "[functions.e.extra]", "verify_jwt = false",
      "[auth]", "verify_jwt = false",
    ].join("\n"));
    assert.deepEqual([...t.entries()], [["a", ["true"]], ["b", ["\"false\""]], ["c", []]]);
  });

  test("the comparison REFUSES each way the lists can disagree, naming the function (rule 13)", () => {
    const ok = new Map([["x", ["false"]], ["y", ["false"]]]);
    assert.deepEqual(disagreements({ tables: ok, deployed: ["x", "y"] }), [], "the fixture that should agree must agree");
    const cases = [
      [{ tables: new Map([["x", ["false"]]]), deployed: ["x", "y"] }, /^y: deployed by deploy:supabase, but config\.toml has no \[functions\.y\]/],
      [{ tables: ok, deployed: ["x"] }, /^y: config\.toml carves out \[functions\.y\] but deploy:supabase does not deploy it/],
      [{ tables: new Map([["x", ["true"]], ["y", ["false"]]]), deployed: ["x", "y"] }, /^x: \[functions\.x\] verify_jwt = true/],
      [{ tables: new Map([["x", ["\"false\""]], ["y", ["false"]]]), deployed: ["x", "y"] }, /^x: \[functions\.x\] verify_jwt = "false", not the boolean false/],
      [{ tables: new Map([["x", []], ["y", ["false"]]]), deployed: ["x", "y"] }, /^x: \[functions\.x\] exists but sets no verify_jwt/],
      [{ tables: new Map([["x", ["false", "true"]], ["y", ["false"]]]), deployed: ["x", "y"] }, /^x: \[functions\.x\] sets verify_jwt 2 times/],
      [{ tables: new Map(), deployed: [] }, /deploys no function/],
    ];
    for (const [input, want] of cases) {
      const got = disagreements(input);
      assert.ok(got.some((p) => want.test(p)), `not refused as ${want}: ${JSON.stringify(got)}`);
    }
  });

  test("deployedFunctions reads every `functions deploy` command, and no flag as a name", () => {
    assert.deepEqual(deployedFunctions("supabase functions deploy a b --no-verify-jwt && npx supabase functions deploy c --no-verify-jwt"), ["a", "b", "c"]);
    assert.deepEqual(deployedFunctions("echo hi"), []);
  });
});
