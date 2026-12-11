/**
 * A REPOSITORY REGISTERED TWICE AT ONCE IS REGISTERED — BOTH ANSWERS SAY SO.
 *
 * The measured defect (audit F160, 2026-09-29). `register_repo` reads the
 * registry, then observes the repository on GitHub (seconds), then inserts.
 * Two requests in flight — a double submit, two tabs — both pass the read;
 * `unique (workspace_id, full_name)` keeps one row and the loser's insert
 * fails 23505, which the handler answered 500 "register_repo failed"
 * (internal_error). Settings then told their registration failed for a
 * repository that was registered, while the handler already had an
 * "already registered" answer for exactly this case.
 *
 * Reproduced through the REAL `workspace/index.ts` by the probe beside the
 * harness (the UNIQUE constraint modelled with Postgres's 23505 shape; a real
 * cluster's interleaving is NOT_MEASURED here). This suite asserts on
 * BEHAVIOUR (the two answers and the rows), never on the source text.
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
  "workspace-handler-register-repo-race-probe.mjs",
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
    // A throw inside the probe is a HARNESS defect, not "registration works".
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

  it("the constraint held: one row for the repository", () => {
    assert.equal(results.rows.length, 1);
    assert.equal(results.rows[0].full_name, "acme/billing");
    assert.equal(results.rows[0].status, "active");
  });
});

describe("the request that lost the insert race is told the truth", () => {
  it("both answers are 200 ok", () => {
    for (const r of [results.a, results.b]) {
      assert.equal(r.status, 200, `a registered repository was answered ${r.status} ${r.error} (${r.code})`);
      assert.equal(r.ok, true);
    }
  });

  it("the loser says already_registered, naming the row that exists", () => {
    const loser = [results.a, results.b].find((r) => r.already_registered === true);
    assert.ok(loser, JSON.stringify([results.a, results.b]));
    assert.equal(loser.repository, "acme/billing");
    assert.equal(loser.repository_id, results.rows[0].id);
  });
});
