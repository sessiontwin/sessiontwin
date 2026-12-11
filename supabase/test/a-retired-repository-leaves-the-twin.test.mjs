/**
 * A REPOSITORY THE USER RETIRED LEAVES THE TWIN, AND EVERY BRIEF BUILT FROM IT.
 *
 * The measured defect (audit F154, 2026-09-29). `retire_repo` answered
 * "retired … unrouted" and `list_repos` dropped the row, but the Twin's FOLD
 * read `repositories` with no status filter and no order. The snapshot's
 * `product.repositories` — TwinView's "Product · N repositories" and the
 * `product.repositories` of every worker brief's context pack — still named
 * the retired repository; and past the fold's row cap an unordered read let
 * retired rows crowd a live one out of the list entirely.
 *
 * Reproduced through the REAL `workspace/index.ts` by the probe beside the
 * harness. This suite asserts on BEHAVIOUR (the snapshot the tick wrote),
 * never on the source text.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(
  REPO_ROOT,
  "test",
  "harness",
  "supabase-plane",
  "workspace-handler-twin-retired-repo-probe.mjs",
);

let denoAvailable = true;
let results = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 180_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  results = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, not "the fold is right".
    throw err;
  }
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(
      denoAvailable,
      "deno is not installed — this file proved nothing. CI installs it via "
      + "denoland/setup-deno in the supabase-unit job.",
    );
  });

  it("the retire landed and every tick folded", () => {
    assert.equal(results.retired.retire_status, 200);
    assert.equal(results.retired.retired, true);
    assert.deepEqual(results.retired.active_list, ["acme/app"]);
    for (const s of [results.retired, results.crowded]) {
      assert.equal(s.advance_status, 200);
      assert.equal(s.twin_error, null, `the fold was skipped — ${s.twin_error}`);
    }
  });
});

describe("the Twin's product list is the active list", () => {
  it("a retired repository is not in the snapshot's product.repositories", () => {
    assert.deepEqual(results.retired.twin_product_repositories, ["acme/app"]);
  });

  it("retired rows filling the fold's cap do not crowd the live repository out", () => {
    assert.deepEqual(
      results.crowded.twin_product_repositories,
      ["acme/live"],
      `${results.cap} retired rows registered first; the Twin listed `
      + `${results.crowded.twin_product_repositories.length} repositories`,
    );
  });
});
