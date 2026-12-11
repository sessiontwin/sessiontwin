/**
 * SECTION D4 — A CLAIM ABOUT THE MACHINE READS THE MACHINE.
 * THE-COMPANY.md §38 (No Fiction): health is on the list of things the system
 * must never fabricate.
 *
 * OverviewView printed the heading "No linked worker" whenever
 * `working === 0 && waiting === 0` — a condition derived ENTIRELY from employee
 * cards, and never once from `health`. A workspace with a genuinely online
 * worker and zero hires was therefore told, in a heading, that it had no worker.
 * A workspace whose connection_health had never answered got the same sentence
 * as one that had answered "not connected".
 *
 * `company-mac-state.js` is the module that reads connection_health, and it
 * already owns the whole vocabulary — including `id: "unknown"` for "this Mac
 * has not been measured". A machine claim now comes from the machine layer; when
 * the machine is fine, the heading says a STAFFING fact, which is the thing the
 * employee cards can actually support.
 *
 * Mutation: derive the heading from working/waiting alone, or print "No linked
 * worker" for an unmeasured or an operational machine → this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UNKNOWN, NOT_STAFFED } from "../src/lib/honest-display.js";
import { companyMacState } from "../src/lib/company-mac-state.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(ROOT, "src/components/os/views/OverviewView.jsx");
const src = readFileSync(VIEW, "utf8");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/([^:'"`\\])\/\/[^\n"'`]*$/gm, "$1");
}

function loadFn(source, name, deps = {}) {
  const start = source.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} is not exported from OverviewView.jsx`);
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} has no top-level close brace`);
  const body = source.slice(start, end + 2).replace(/^export /, "");
  const keys = Object.keys(deps);
  return new Function(...keys, `${body}\nreturn ${name};`)(...keys.map((k) => deps[k]));
}

const activityHeadline = loadFn(src, "activityHeadline", {
  UNKNOWN,
  NOT_STAFFED,
  companyMacState,
});

const ONLINE = {
  workspace: {
    cli_linked: true,
    worker_online: true,
    claude_code_connected: true,
    repos_registered: 1,
    watched_repos: ["acme/app"],
    work_claimable: true,
  },
};

describe("the heading over the activity list matches its evidence", () => {
  /* The heading's words changed 2026-09-17 ("No linked worker" → "No
   * connected Mac", AUDIT.md §8); the property — a machine claim only from
   * the machine layer — is what every case here still pins. */
  it("THE BUG: an online worker with zero hires is not told it has no worker", () => {
    assert.equal(companyMacState(ONLINE).id, "operational");
    const heading = activityHeadline({
      working: 0, waiting: 0, health: ONLINE, hiredCount: 0,
    });
    assert.notEqual(heading, "No connected machine");
    assert.equal(heading, NOT_STAFFED);
  });

  it("an online worker with hires but nothing running says so about the people", () => {
    const heading = activityHeadline({
      working: 0, waiting: 0, health: ONLINE, hiredCount: 3,
    });
    assert.notEqual(heading, "No connected machine");
    assert.equal(heading, "Nobody is working right now");
  });

  it("an unmeasured machine is Unknown, not an all-clear and not a denial", () => {
    for (const health of [null, undefined, {}]) {
      assert.equal(companyMacState(health).id, "unknown");
      const heading = activityHeadline({ working: 0, waiting: 0, health, hiredCount: 0 });
      assert.match(heading, new RegExp(UNKNOWN));
      assert.notEqual(heading, "No connected machine");
      assert.notEqual(heading, "Your company is working");
    }
  });

  it("'No connected machine' survives — but only where the machine layer says it", () => {
    const heading = activityHeadline({
      working: 0,
      waiting: 0,
      health: { workspace: { cli_linked: false } },
      hiredCount: 4,
    });
    assert.equal(companyMacState({ workspace: { cli_linked: false } }).id, "not_connected");
    assert.equal(heading, "No connected machine");
  });

  it("a linked but offline Mac is off shift, not unlinked", () => {
    const health = { workspace: { cli_linked: true, worker_online: false } };
    assert.equal(companyMacState(health).id, "paused");
    assert.equal(
      activityHeadline({ working: 0, waiting: 0, health, hiredCount: 1 }),
      "Worker off shift",
    );
  });

  it("a degraded Mac says degraded", () => {
    const health = {
      workspace: { cli_linked: true, worker_online: true, repos_registered: 1 },
    };
    assert.equal(companyMacState(health).id, "degraded");
    assert.equal(
      activityHeadline({ working: 0, waiting: 0, health, hiredCount: 1 }),
      "Worker degraded",
    );
  });

  it("real work still wins over every machine sentence", () => {
    assert.equal(
      activityHeadline({ working: 2, waiting: 0, health: null, hiredCount: 2 }),
      "Your company is working",
    );
    assert.equal(
      activityHeadline({
        working: 0, waiting: 0, organizationRunning: true, health: null,
      }),
      "Your company is working",
    );
    assert.equal(
      activityHeadline({ working: 0, waiting: 1, health: ONLINE, hiredCount: 1 }),
      "Waiting for machine",
    );
  });

  it("called with nothing at all it still refuses to assert", () => {
    const heading = activityHeadline();
    assert.match(heading, new RegExp(UNKNOWN));
  });
});

describe("the view uses the helper and reads health", () => {
  it("the heading is no longer derived from employee cards alone", () => {
    const code = stripComments(src);
    assert.doesNotMatch(
      code,
      /working === 0 && waiting > 0/,
      "the heading is back to a cards-only derivation",
    );
    assert.doesNotMatch(
      code,
      /:\s*"No (linked worker|connected Mac)"/,
      "OverviewView still prints a machine claim from a non-machine condition",
    );
    assert.match(code, /import \{ companyMacState \}/);
    assert.match(code, /activityHeadline\(\{/);
    assert.match(code, /health,/);
    assert.match(code, /hiredCount: emps\.length/);
    assert.match(code, /watchingSentence|mac\.detail/);
  });
});
