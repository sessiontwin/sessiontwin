/**
 * THE DEFECT CLASS THIS FILE EXISTS FOR, FOUND BY EXECUTION ON 2026-09-05.
 *
 * `const { data } = await sr.from(...)` discards `error`. A failed SELECT and
 * an empty table then produce the identical value — `null`, coerced by
 * `data || []` into an empty collection — and the handler answers 200 ok:true
 * with a confident, measured-looking zero.
 *
 * It was not theoretical. An audit stubbed the Supabase client, imported this
 * handler unmodified, and failed individual tables. The results:
 *
 *   connection_health, with only `environments` and `repositories` failing
 *     → 200 ok:true, worker_online:false, worker_stale:false,
 *       claude_code_connected:false, repos_registered:0,
 *       ready_for_git_routing:false
 *     Seven measured-looking facts from two reads that never happened — on the
 *     most-consumed read in the product. `src/lib/founder-next.js` branches on
 *     `!(repos_registered > 0)` and `src/lib/formation-recommend.js` prints
 *     "Missing: registered repos", so a transient database error steers the
 *     founder to re-register repositories and re-link a Mac that are both fine.
 *
 *   schedules_due and social_publish_due, with only the due-row read failing
 *     → 200 {"ok":true,"checked":0,"results":[]}
 *     The clock reports a clean tick over a table it could not read. No mission
 *     is enqueued, no post is published, nothing retries, nothing alerts, and
 *     no row records that the work was skipped. `checked: 0` is §38's
 *     prohibition exactly — Absent rendered as a measured zero, on the one
 *     number that would have revealed the outage.
 *
 * The rule was never absent from this file; it was applied unevenly. The
 * `missions` read inside connection_health carries the comment "A failed read
 * must not read as an empty queue — pass null, not []" while the two reads
 * three lines above it dropped `error` entirely. `social_post_list` returns
 * 500 on a failed read; `social_slots` beside it returned `{ok:true,slots:[]}`.
 *
 * WHY THIS IS A SOURCE-SHAPE TEST AND WHAT THAT COSTS. The handler is a Deno
 * edge function that constructs a live Supabase client at module scope, so it
 * cannot be imported here; the audit's execution harness needed an import map
 * and a patched `Deno.serve`. What follows therefore asserts on the source, and
 * a source-shape assertion is weaker than an executed one: it proves the guard
 * is written, not that it fires. It is bounded to each action's own block so it
 * cannot pass on a neighbour's code, and every assertion names the behaviour it
 * is standing in for.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");

/** One action's handler body, bounded by the next action's `if`. */
function block(action) {
  const at = SRC.indexOf(`action === "${action}"`);
  assert.ok(at > 0, `action ${action} is gone`);
  const end = SRC.indexOf('if (action === "', at + 10);
  assert.ok(end > at, `HARNESS: could not bound the ${action} block`);
  return SRC.slice(at, end);
}

describe("the two clock doors refuse instead of reporting a clean zero", () => {
  for (const [action, code] of [
    ["schedules_due", "schedules_due_read_failed"],
    ["social_publish_due", "social_publish_due_read_failed"],
  ]) {
    it(`${action} returns 500 when its due-row read fails`, () => {
      const b = block(action);
      assert.match(b, /error: (dueRowsErr|duePostsErr)/,
        "the due-row read must destructure its error");
      assert.match(b, new RegExp(`reason: "${code}"`),
        "a failed read must be named, so the cron caller can retry");
      assert.match(b, /\}, 500\)/, "a tick that read nothing is not a successful tick");
    });

    it(`${action} still reports \`checked\` from rows it actually read`, () => {
      // The count is only honest on the path where the read succeeded. If the
      // guard above is ever removed, `checked: 0` becomes a claim again.
      const b = block(action);
      assert.match(b, /checked: \((dueRows|duePosts) \|\| \[\]\)\.length/);
    });
  }
});

describe("connection_health refuses rather than inventing seven facts", () => {
  const b = block("connection_health");

  it("every read that feeds the answer destructures its error", () => {
    for (const name of ["liveWsErr", "envsErr", "reposErr", "healthMissionsErr"]) {
      assert.match(b, new RegExp(`error: ${name}`), `${name} is not checked`);
    }
  });

  it("and an unreadable health is a refusal with a name", () => {
    assert.match(b, /reason: "connection_health_unreadable"/);
    assert.match(b, /\}, 500\)/);
  });

  it("which is the answer the SPA already renders as Unknown", () => {
    // `use-workspace-health.js` catches a failed call and stores null;
    // `companyMacState(null)` returns id "unknown" / "This Mac has not been
    // measured." Refusing is therefore not a new burden on the caller — it is
    // the path that was already correct and was being bypassed.
    const hook = readFileSync(join(ROOT, "../src/lib/use-workspace-health.js"), "utf8");
    assert.match(hook, /catch\s*\{\s*return \[w\.id, null\];?\s*\}/,
      "the SPA no longer degrades a failed health read to null");
    const mac = readFileSync(join(ROOT, "../src/lib/company-mac-state.js"), "utf8");
    assert.match(mac, /id: "unknown"/);
  });
});

describe("founder-facing list reads say so when they could not read", () => {
  for (const [action, code] of [
    ["schedules", "schedules_read_failed"],
    ["social_slots", "social_slots_read_failed"],
    ["list_signup_invites", "signup_invites_read_failed"],
    ["skills", "employee_skills_read_failed"],
  ]) {
    it(`${action} refuses with ${code}`, () => {
      assert.match(block(action), new RegExp(`reason: "${code}"`));
    });
  }

  it("and the enumerator that caught this class still sees every new code", () => {
    // Each code above must also be reachable by
    // `every-refusal-this-plane-can-emit-is-named-somewhere`, whose whole
    // purpose is that a refusal cannot ship un-graded. If that scan stops
    // finding them, this file has stopped protecting anything.
    for (const code of [
      "schedules_due_read_failed", "social_publish_due_read_failed",
      "connection_health_unreadable", "schedules_read_failed",
      "social_slots_read_failed", "signup_invites_read_failed",
      "employee_skills_read_failed",
    ]) {
      assert.ok(SRC.includes(`"${code}"`), `${code} is no longer emitted`);
    }
  });
});
