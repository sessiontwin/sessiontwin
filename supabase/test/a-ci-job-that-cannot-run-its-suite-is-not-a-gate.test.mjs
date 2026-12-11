/**
 * A JOB THAT HAS NEVER BEEN GREEN GATES NOTHING.
 *
 * `ci.yml`'s `supabase-unit` job ran `node --test supabase/test/*.test.mjs` on a
 * runner with checkout and setup-node and no Deno toolchain. Several suites in
 * that very glob spawn `deno`:
 *
 *   the-edge-functions-type-check.test.mjs      — deno check over every function
 *   a-cited-head-that-disagrees-is-not-a-verdict.test.mjs
 *   lib/employee-binding-probe.mjs              — drives the real handlers
 *
 * They do not skip when the binary is missing. They fail, loudly and on
 * purpose — "deno is present, or this file proves nothing and says so" — which
 * is the correct design and also meant the job was red on every push from the
 * day it was written. Verified locally by running both suites with `deno`
 * genuinely absent from PATH (a directory of symlinks to node/npm/git only):
 * both red; with the binary present, the whole glob is 0 fail.
 *
 * The e2e job has had `denoland/setup-deno@v2` all along. This job was missed.
 *
 * This file is the guard for the class, not the instance: if a suite that needs
 * a toolchain is added to a job that does not install it, the count below moves
 * and this goes red.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const CI = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");

/** Suites under supabase/test/ that shell out to the Deno toolchain. */
function denoDependentSuites() {
  const dir = join(ROOT, "test");
  const names = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".mjs")) continue;
    const src = readFileSync(join(dir, f), "utf8");
    if (/["'`]deno["'`]|spawnSync\(\s*["']deno|execFileSync\(\s*["']deno/.test(src)) names.push(f);
  }
  return names;
}

/** One job's YAML block, bounded by the next top-level job key. */
function job(name) {
  const at = CI.indexOf(`\n  ${name}:`);
  assert.ok(at > 0, `no ${name} job in ci.yml`);
  const next = CI.slice(at + 1).search(/\n {2}[a-z][a-z0-9_-]*:\n/);
  return next < 0 ? CI.slice(at) : CI.slice(at, at + 1 + next);
}

describe("the scan sees something to protect", () => {
  it("suites under supabase/test/ really do need Deno", () => {
    const needy = denoDependentSuites();
    assert.ok(
      needy.length >= 2,
      `only ${needy.length} Deno-dependent suites found — the detector is broken, `
      + "and every assertion below would pass vacuously",
    );
  });
});

describe("every job that runs those suites installs the toolchain", () => {
  it("supabase-unit sets up Deno", () => {
    const j = job("supabase-unit");
    assert.match(j, /node --test supabase\/test\/\*\.test\.mjs/, "the job no longer runs the glob");
    assert.match(
      j,
      /denoland\/setup-deno/,
      "supabase-unit runs suites that spawn `deno` on a runner without it — the job is red on "
      + "every push and gates nothing",
    );
  });

  it("and so does e2e, which already did", () => {
    assert.match(job("e2e"), /denoland\/setup-deno/);
  });
});
