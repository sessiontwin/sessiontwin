/**
 * A FREE COMPANY HAS ONE EMPLOYEE, HOWEVER MANY HIRES ARRIVE AT ONCE (F7).
 *
 * The free plan sells one employee. `hire_agent`, `employee_create` and
 * `restore_agent` each enforced it by reading the team and then, several
 * awaits later, writing — so two hires sent together both read an empty seat
 * and both wrote a live employee; ten gave ten. Sent one at a time the cap
 * held, which is why every sequential test was green.
 *
 * The cap now lives where two requests cannot race it: a trigger on `agents`
 * (20260929150000) that locks the company's row and counts before any row
 * becomes live. The handlers keep their read as the fast, readable refusal
 * and map the trigger's refusal to the same 402 `free_agent_cap`.
 *
 * The probe drives the real handler; the fake copies the trigger, and this
 * file pins that copy against the migration. `denoAvailable: false` is
 * NOT_MEASURED, never a pass.
 *
 * WHICH MIGRATION. Until 2026-10-10 the shape below was read out of the one
 * file that first defined the trigger (20260929150000), by name. That text is
 * true of itself forever: a later migration replacing the body with
 * `return new;` left this file green (measured 2026-10-10). It now reads the
 * LATEST `create or replace function public.agents_free_plan_one_live(` in
 * migration order (`latestFunctionDefinition`, the one shared scan), and it
 * fails if the last migration to touch the trigger itself dropped or disabled
 * it rather than creating it. Whether the body actually refuses is asked of a
 * real cluster in a-live-cluster-proves-what-source-shape-cannot.test.mjs
 * (`db-matrices/free-plan-one-live.sql` plus a two-session race).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { latestFunctionDefinition } from "./lib/latest-migration-definition.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SUPA = join(REPO_ROOT, "supabase");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "free-plan-one-seat-race-probe.mjs");
const TRIGGER = "agents_free_plan_one_live";

/**
 * Every statement, across every migration in file (== chronological) order,
 * that creates, drops or disables the trigger `agents_free_plan_one_live` —
 * including a `drop function ... cascade` or `drop table public.agents`, which
 * take the trigger with them, and `disable trigger all` on agents. The last
 * one is the trigger's state on a plane that applied every migration.
 */
function triggerEvents() {
  const dir = join(SUPA, "migrations");
  const kinds = [
    ["create", /create\s+(?:or\s+replace\s+)?trigger\s+agents_free_plan_one_live\b[^;]*;/gi],
    ["drop", /drop\s+trigger\s+(?:if\s+exists\s+)?agents_free_plan_one_live\b[^;]*;/gi],
    ["drop", /drop\s+function\s+(?:if\s+exists\s+)?public\.agents_free_plan_one_live\b[^;]*;/gi],
    ["drop", /drop\s+table\s+(?:if\s+exists\s+)?public\.agents\b[^;]*;/gi],
    ["disable", /alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?public\.agents\s+disable\s+trigger\s+(?:agents_free_plan_one_live|all|user)\b[^;]*;/gi],
  ];
  const events = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    // Comments are prose, not statements: a migration that only MENTIONS
    // the trigger must not count as touching it.
    const sql = readFileSync(join(dir, file), "utf8").replace(/--[^\n]*/g, "");
    for (const [kind, re] of kinds) {
      for (const m of sql.matchAll(re)) events.push({ file, at: m.index, kind, text: m[0] });
    }
  }
  return events.sort((x, y) => (x.file === y.file ? x.at - y.at : x.file < y.file ? -1 : 1));
}

let cached = null;
function probe() {
  if (cached) return cached;
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO_ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    cached = { denoAvailable: true, results: JSON.parse(out.trim().split("\n").pop()) };
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) cached = { denoAvailable: false, results: null };
    else throw err;
  }
  return cached;
}

/* `employee_create` answers a refused commit through its rollback, as its own
 * read-side refusal (`free_plan_slot_taken_while_provisioning`) always has:
 * 402, reason `employee_create_rolled_back`. */
const oneSeat = (name, refusedReason = "free_agent_cap") => {
  const p = probe();
  if (!p.denoAvailable) return;
  const r = p.results[name];
  assert.equal(r.live_after, 1, `${name}: ${r.live_after} live employees on a free plan: ${JSON.stringify(r)}`);
  assert.equal(r.statuses.filter((s) => s === 200).length, 1, `${name}: ${JSON.stringify(r)}`);
  for (let i = 0; i < r.statuses.length; i += 1) {
    if (r.statuses[i] !== 200) {
      assert.equal(r.statuses[i], 402, `${name}: a refused hire is the plan's 402, not a server error: ${JSON.stringify(r)}`);
      assert.equal(r.reasons[i], refusedReason, JSON.stringify(r));
    }
  }
};

describe("the free plan's one seat — the real handlers, hires sent together", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe().denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  it("the control: two hires one after the other — 200 then 402 free_agent_cap", () => {
    const p = probe();
    if (!p.denoAvailable) return;
    assert.deepEqual(p.results.hire_sequential.statuses, [200, 402]);
    assert.equal(p.results.hire_sequential.live_after, 1);
  });

  it("hire_agent: two at once leave one live employee", () => oneSeat("hire_two_at_once"));
  it("hire_agent: ten at once leave one live employee", () => oneSeat("hire_ten_at_once"));
  it("employee_create: two at once leave one live employee", () => oneSeat("employee_create_two_at_once", "employee_create_rolled_back"));
  it("restore_agent: two retired brought back at once leave one live employee", () => oneSeat("restore_two_at_once"));

  it("three doors at once — hire_agent, employee_create, restore_agent — leave one live employee", () => {
    const p = probe();
    if (!p.denoAvailable) return;
    const r = p.results.three_doors_at_once;
    assert.equal(r.live_after, 1, `${r.live_after} live employees on a free plan: ${JSON.stringify(r)}`);
    assert.equal(r.statuses.filter((s) => s === 200).length, 1, JSON.stringify(r));
    assert.deepEqual(r.statuses.filter((s) => s !== 200), [402, 402], `a refused door is the plan's 402: ${JSON.stringify(r)}`);
  });

  it("the cap is the free plan's: a paying company hires both", () => {
    const p = probe();
    if (!p.denoAvailable) return;
    assert.deepEqual(p.results.pro_two_at_once.statuses, [200, 200]);
    assert.equal(p.results.pro_two_at_once.live_after, 2);
  });
});

describe("the trigger the fake copies is the one in the schema", () => {
  it("locks the company row, then counts the OTHER live employees, on the free plan only", () => {
    const latest = latestFunctionDefinition(SUPA, TRIGGER);
    assert.ok(latest, `no migration defines public.${TRIGGER} — the free plan's one seat has nothing behind it`);
    const sql = latest.body;
    const where = `(latest definition: ${latest.file})`;
    assert.match(sql, /select w\.plan into v_plan\s+from public\.workspaces w\s+where w\.id = new\.workspace_id\s+for update;/, where);
    assert.match(sql, /if v_plan is distinct from 'free' then\s+return new;/, where);
    assert.match(sql, /coalesce\(a\.status, 'active'\) <> 'archived'\s+and coalesce\(a\.hire_phase, 'ready'\) <> 'failed'\s+and a\.id <> new\.id/, where);
    assert.match(sql, /raise exception 'free_agent_cap'/, where);
  });

  it("the last migration to touch the trigger creates it, before insert or update of status, hire_phase, on that function", () => {
    const events = triggerEvents();
    assert.ok(events.length > 0, `HARNESS: no migration creates trigger ${TRIGGER} at all`);
    const last = events[events.length - 1];
    assert.equal(
      last.kind,
      "create",
      `${last.file} ${last.kind}s trigger ${TRIGGER} and no later migration creates it again — `
        + `the free plan's one seat is unguarded on a plane that applied every migration:\n${last.text}`,
    );
    assert.match(last.text, /before insert or update of status, hire_phase on public\.agents/, `${last.file}: ${last.text}`);
    assert.match(last.text, /for each row execute (?:function|procedure) public\.agents_free_plan_one_live\(\)/, `${last.file}: ${last.text}`);
  });

  /* Register W3: this was a count of `isFreeSeatTaken(` in the handler's text
   * (>= 4). A call deleted at one door and added twice at another passed it.
   * It is now executed: each door runs alone with its own read-side check
   * blinded, so its write can only be refused by the trigger, and the door
   * must answer that as the plan's 402. With the mapping removed at all three
   * doors (planted, 2026-09-29) every arm answered 500. */
  it("every door maps the trigger's refusal to the plan's 402", () => {
    const p = probe();
    assert.ok(p.denoAvailable, "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
    for (const [door, reason] of [
      ["hire_agent", "free_agent_cap"],
      ["employee_create", "employee_create_rolled_back"],
      ["restore_agent", "free_agent_cap"],
    ]) {
      const r = p.results[`trigger_only_${door}`];
      assert.ok(r, `the probe did not drive ${door} alone against the trigger`);
      assert.deepEqual(r.statuses, [402], `${door} answered the trigger's refusal as ${r.statuses}: ${JSON.stringify(r)}`);
      assert.equal(r.reasons[0], reason, JSON.stringify(r));
      assert.equal(r.live_after, 1, `${door} put a second employee on a free plan: ${JSON.stringify(r)}`);
    }
  });
});
