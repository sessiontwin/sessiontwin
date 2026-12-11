/**
 * Wave S4 — CI tip wiring (source assertions).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("S4 CI tip", () => {
  it("ci.yml always runs supabase unit tests", () => {
    const src = read(".github/workflows/ci.yml");
    assert.match(src, /supabase-unit:/);
    assert.match(src, /node --test supabase\/test\/\*\.test\.mjs/);
    assert.match(src, /supabase-live-smoke:/);
    assert.match(src, /workflow_dispatch/);
  });

  it("package.json exposes supabase test + smoke scripts", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.scripts["test:supabase"], "node --test supabase/test/*.test.mjs");
    assert.equal(pkg.scripts["live-smoke:supabase"], "node supabase/scripts/live-smoke.mjs");
    assert.equal(pkg.scripts["auth-jwt-smoke:supabase"], "node supabase/scripts/auth-jwt-smoke.mjs");
  });
});
