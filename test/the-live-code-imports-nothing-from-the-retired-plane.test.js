/**
 * THE LIVE CODE IMPORTS NOTHING FROM THE RETIRED PLANE.
 *
 * The product moved from Base44 to Supabase on 2026-08-21. What is left of the
 * retired plane in this repository is `base44/functions/`, `base44/entities/`,
 * `base44/agents/`, `base44/auth/` and `base44/config.jsonc`. It is kept
 * because about eighty test files still execute or read it as the
 * specification of behaviour the live plane ported (test/harness/run.js runs
 * the real functions under Deno with `npm:@base44/sdk` mapped to a fake), and
 * because the guarded legacy deploy job in deploy.yml reads its config. It is
 * NOT live: nothing the product ships may import it. Until this file that was
 * true by accident, and nothing would have noticed the day it stopped.
 *
 * `base44/shared/` is NOT the retired plane — it is the live shared module
 * (src/, supabase/functions/, bin/ and mcp/ import it), named after the plane
 * it was first written for. It is allowed here.
 *
 * WHAT IS LIVE, for this file: src/ and web/ (the SPA and the static pages
 * dist/ ships), supabase/functions/ (the edge functions), and the root
 * package.json's runtime dependencies. mcp/src/client.js still constructs the
 * Base44 SDK for an operator who sets an explicit base44 base; that path is
 * graded by mcp/test/the-default-plane-is-not-a-corpse.test.js and is named
 * here as the one known exception, not hidden.
 *
 * The observable is the list of offending import specifiers, per file. The
 * scanner is proven to see a planted import before its verdict over the tree
 * is trusted, and the tree walk must read a plausible number of files: a walk
 * that reads nothing would report a clean tree.
 *
 * 2026-10-24, when the repository was prepared for release: base44/legacy/
 * (two automation files the platform refused and nothing referenced) was
 * deleted, and `@base44/sdk` was removed from the root dependencies — the SPA
 * never imported it; only a JSDoc type name remains.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LIVE_DIRS = ["src", "web", "supabase/functions"];
const CODE = /\.(?:js|jsx|mjs|cjs|ts|tsx)$/;
const RETIRED = /(?:^|\/)base44\/(?:functions|entities|agents|legacy|auth|config\.jsonc)(?:\/|$)/;
const RETIRED_SDK = /^(?:npm:)?@base44\/sdk(?:@[^/]*)?(?:\/|$)/;

/** Every import / dynamic import / require specifier in `src`, with comments removed. */
export function specifiers(src) {
  const code = blankComments(src);
  const out = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g;
  for (const m of code.matchAll(re)) out.push(m[1]);
  return out;
}

export function offending(src) {
  return specifiers(src).filter((s) => RETIRED.test(s.split("?")[0]) || RETIRED_SDK.test(s));
}

function walk(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, found);
    else if (CODE.test(e.name)) found.push(p);
  }
  return found;
}

test("the scanner sees a planted import of each retired path — or its clean verdict means nothing", () => {
  const planted = [
    'import x from "../../base44/functions/workspace/entry.js";',
    'const m = await import("../base44/entities/Mission.json", { with: { type: "json" } });',
    'import { createClient } from "@base44/sdk";',
    'import { createClientFromRequest } from "npm:@base44/sdk@0.8.40";',
    'const a = require("../base44/agents/worker.jsonc");',
    'import cfg from "../base44/config.jsonc?raw";',
  ];
  for (const line of planted) assert.equal(offending(line).length, 1, `the scanner missed: ${line}`);
  assert.deepEqual(offending('import { x } from "../../base44/shared/verify.js";'), [], "base44/shared is live code, not the retired plane");
  assert.deepEqual(offending('// see base44/functions/workspace/entry.js\n/* import "@base44/sdk" */'), [], "a comment is not an import");
});

test("no file the product ships imports the retired plane", () => {
  const files = LIVE_DIRS.flatMap((d) => walk(join(ROOT, d)));
  assert.ok(files.length > 150, `harness failure: only ${files.length} live source files were read`);
  const hits = [];
  for (const f of files) {
    const bad = offending(readFileSync(f, "utf8"));
    if (bad.length) hits.push(`${relative(ROOT, f).split(sep).join("/")}: ${bad.join(", ")}`);
  }
  assert.deepEqual(hits, [], `live code imports the retired plane:\n  ${hits.join("\n  ")}`);
});

test("the root package does not depend on the retired plane's SDK", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const all = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
  assert.ok(Object.keys(all).length >= 5, "harness failure: package.json declares almost nothing");
  assert.ok(!("@base44/sdk" in all), "@base44/sdk is a dependency of the product again");
  const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
  assert.ok(!lock.packages?.["node_modules/@base44/sdk"], "package-lock.json still installs @base44/sdk");
});

test("base44/legacy/ stays deleted — the automations it held were refused by the platform and read by nothing", () => {
  assert.ok(!existsSync(join(ROOT, "base44", "legacy")));
});
