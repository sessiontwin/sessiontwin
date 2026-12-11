/**
 * `github_oauth_states` IS BOUNDED BY CONSTRUCTION, AS ITS RETENTION ENTRY SAYS.
 *
 * The measured defect (audit F223, 2026-09-29). The retention migration
 * (20260927150000) excludes this table from age-based deletion because it is
 * "Bounded by construction — at most 5 open per company, expired rows reused
 * rather than deleted". But `github_oauth_start`'s cap counted only
 * UNCONSUMED rows, and the callback consumes the state before GitHub is
 * asked — so any signed-in owner could loop start → callback with a junk code
 * and never meet the cap: 40 cycles left 40 rows and spent 40 code exchanges
 * made with the platform's client_id and client_secret.
 *
 * And the cap was read-then-insert (audit F225): starts fired together all
 * read the count before any of them wrote, so twelve concurrent starts by one
 * owner answered 200 twelve times and left twelve live states against a cap
 * of five. A sequential start after them was refused — the cap existed, and
 * did not hold under concurrency.
 *
 * Reproduced through the REAL `workspace/index.ts` by the probe beside the
 * harness. This suite asserts on BEHAVIOUR (rows and GitHub calls), never on
 * the source text.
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
  "workspace-handler-github-oauth-bound-probe.mjs",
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
    // A throw inside the probe is a HARNESS defect, not "the table is bounded".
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

  it("the first cycles run end to end: a started sign-in, a code GitHub refused", () => {
    assert.ok(results.cycles.started >= 1);
    assert.ok(results.cycles.distinct.includes("200/400:github_oauth_code_rejected"), JSON.stringify(results.cycles.distinct));
  });
});

describe("start → callback cycles cannot grow the table or spend GitHub exchanges without bound", () => {
  it("one company holds at most GITHUB_OAUTH_MAX_LIVE_STATES state rows after 40 cycles", () => {
    assert.ok(
      results.cycles.rows <= results.cap,
      `${results.cycles.attempts} start->callback cycles left ${results.cycles.rows} rows (cap ${results.cap})`,
    );
  });

  it("and at most that many GitHub code exchanges were spent", () => {
    assert.ok(
      results.cycles.github_exchanges <= results.cap,
      `${results.cycles.github_exchanges} GitHub code exchanges in ten minutes (cap ${results.cap})`,
    );
  });

  it("the starts past the cap are refused by name, github_oauth_busy", () => {
    assert.equal(results.cycles.started, results.cap);
    assert.equal(results.cycles.refused.length, results.cycles.attempts - results.cap);
    assert.ok(results.cycles.refused.every((r) => r === "github_oauth_busy"), JSON.stringify(results.cycles.refused));
  });
});

describe("concurrent starts cannot open more than the cap", () => {
  it("twelve starts fired together leave at most GITHUB_OAUTH_MAX_LIVE_STATES live states", () => {
    assert.ok(
      results.concurrent.live_rows <= results.cap,
      `${results.concurrent.live_rows} live states for one company, cap is ${results.cap}`,
    );
  });

  it("and no more than that many were answered with a state to use", () => {
    assert.ok(results.concurrent.ok <= results.cap, JSON.stringify(results.concurrent.statuses));
  });

  it("every start that was not given a state was refused by name, github_oauth_busy", () => {
    for (const s of results.concurrent.statuses) assert.ok(s === 200 || s === 429, `status ${s}`);
    assert.ok(results.concurrent.reasons.every((r) => r === "github_oauth_busy"), JSON.stringify(results.concurrent.reasons));
  });

  it("a burst does not jam the company: a later start still gets a state", () => {
    const expected = results.concurrent.ok >= results.cap ? 429 : 200;
    assert.equal(results.concurrent.next_sequential, expected);
  });
});
