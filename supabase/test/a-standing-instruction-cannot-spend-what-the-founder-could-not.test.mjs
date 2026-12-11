/**
 * Stage 2 — standing instructions. A schedule is a rhythm, not a permission:
 * each due tick enqueues through the same gates a chat work order passes, and
 * the clock's door takes a machine credential with the enqueue scope, nothing
 * less and nothing else.
 *
 * Pinned here, in the house style (source-text + pure-function, no Postgres):
 *   · the table migration carries the closed vocabularies and the deny-all RLS;
 *   · the pg_cron migration and the handler agree on the action name;
 *   · in schedules_due, every refusal precedes reserve_mission_run, and the
 *     credential gates precede every read;
 *   · schedule_create / schedule_retire are owner-only; schedules_due is
 *     deliberately in NEITHER iam list (inline machine gates, like
 *     social_publish_due);
 *   · the recurrence math answers daily and weekly honestly and returns null
 *     for a zone it does not know.
 *
 * Refusal codes named (the enumerator's ratchet): schedule_exists,
 * goal_too_short, goal_too_long, done_when_not_a_name, schedule_agent_missing,
 * schedule_repo_unregistered, schedule_executor_blocked,
 * schedule_done_when_invalid, schedule_run_cap, schedule_enqueue_failed.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const si = await import(
  pathToFileURL(join(ROOT, "functions/_shared/scheduled-instructions.ts")).href
);

const migrations = readdirSync(join(ROOT, "migrations"));
const tableMigration = migrations.find((f) => f.includes("a_standing_instruction_is_a_row"));
const clockMigration = migrations.find((f) => f.includes("pg_cron_schedules_clock"));
const workspace = read("functions/workspace/index.ts");
const iam = read("functions/_shared/iam.ts");

describe("the table migration", () => {
  const sql = read(join("migrations", tableMigration));

  it("exists, with the closed vocabularies inline", () => {
    assert.match(sql, /create table if not exists public\.scheduled_instructions/);
    assert.match(sql, /weekday smallint check \(weekday between 0 and 6\)/);
    assert.match(sql, /hour smallint not null check \(hour between 0 and 23\)/);
    assert.match(sql, /char_length\(goal\) between 8 and 500/);
    assert.match(sql, /char_length\(done_when\) <= 64/);
  });

  it("retires, never deletes, and the clock's read shape is indexed", () => {
    assert.match(sql, /active boolean not null default true/);
    assert.doesNotMatch(sql, /on delete cascade[^]*agent_id uuid references public\.agents \(id\) on delete cascade/);
    assert.match(sql, /scheduled_instructions_due_idx[^;]*where active/);
  });

  it("RLS fails closed for anon and authenticated", () => {
    assert.match(sql, /scheduled_instructions_anon_deny[^;]*using \(false\) with check \(false\)/);
    assert.match(sql, /scheduled_instructions_authenticated_deny[^;]*using \(false\) with check \(false\)/);
  });

  it("daily NULL cannot dodge the duplicate guard", () => {
    assert.match(sql, /coalesce\(weekday, -1\)/);
  });
});

describe("the clock migration and the handler agree", () => {
  const sql = read(join("migrations", clockMigration));

  it("job name, cadence, secret and action are the ones the handler answers", () => {
    assert.match(sql, /sessiontwin-schedules/);
    assert.match(sql, /\*\/5 \* \* \* \*/);
    assert.match(sql, /sessiontwin_schedules_token/);
    assert.match(sql, /"action":"schedules_due"/);
    assert.match(workspace, /action === "schedules_due"/);
  });

  it("is disarmed without the vault secret, NOTICE not ERROR", () => {
    assert.match(sql, /raise notice 'pg_cron_schedules: NOT SCHEDULED/);
    assert.match(sql, /raise warning 'sessiontwin_schedules_clock: vault secret/);
  });
});

describe("schedules_due spends nothing before its gates", () => {
  const block = workspace.slice(
    workspace.indexOf('action === "schedules_due"'),
    workspace.indexOf('/* ── media ─'),
  );

  it("machine credential and mission:enqueue come before any read", () => {
    const cred = block.indexOf("requireMachineCredential");
    const scope = block.indexOf('requireScope(auth, "mission:enqueue")');
    const firstRead = block.indexOf('from("scheduled_instructions")');
    assert.ok(cred > 0 && scope > cred && firstRead > scope,
      "gates precede the first table read");
  });

  it("repo, executor and done_when refusals precede reserve_mission_run", () => {
    const reserve = block.indexOf("reserve_mission_run");
    for (const gate of ["schedule_repo_unregistered", "schedule_executor_blocked", "schedule_done_when_invalid", "schedule_agent_missing"]) {
      const at = block.indexOf(gate);
      assert.ok(at > 0 && at < reserve, `${gate} refusal sits before the billing reserve`);
    }
  });

  it("a refused reserve is schedule_run_cap and a failed insert releases it", () => {
    assert.match(block, /schedule_run_cap/);
    assert.match(block, /schedule_enqueue_failed/);
    const failIdx = block.indexOf("schedule_enqueue_failed");
    const releaseBefore = block.lastIndexOf("release_mission_run", failIdx);
    assert.ok(releaseBefore > 0, "the reserve is released on the failed-insert path");
  });

  it("the row decides due-ness, not the query filter, and the occurrence is spent either way", () => {
    assert.match(block, /isScheduleDue\(row, nowIso\)/);
    assert.match(block, /nextDueAtIso\(row, nowIso\)/);
  });

  it("dedupe is schedule:<id>:<due> so a re-delivered tick is a no-op", () => {
    assert.match(block, /scheduleDedupeKey\(row\.id, dueIso\)/);
    const mod = read("functions/_shared/scheduled-instructions.ts");
    assert.match(mod, /`schedule:\$\{String\(scheduleId\)\}:\$\{String\(dueIso\)\}`/);
  });
});

describe("iam placement", () => {
  it("create and retire are owner-only; the clock door is in neither list", () => {
    // Slice on the DECLARATIONS: the owner array's comments mention the
    // service list by name long before it is declared.
    const ownerBlock = iam.slice(
      iam.indexOf("export const OWNER_ONLY_WORKSPACE_ACTIONS"),
      iam.indexOf("export const SERVICE_TOKEN_OWNER_ACTIONS"),
    );
    const serviceBlock = iam.slice(iam.indexOf("export const SERVICE_TOKEN_OWNER_ACTIONS"));
    assert.match(ownerBlock, /"schedule_create"/);
    assert.match(ownerBlock, /"schedule_retire"/);
    assert.doesNotMatch(ownerBlock, /"schedules_due"/);
    assert.doesNotMatch(serviceBlock, /"schedules_due"/);
  });

  it("a typo'd done_when is refused at CREATE time, not spent forever at tick time", () => {
    // Review finding 2026-08-29: tick-time-only validation made a schedule
    // whose every occurrence was consumed as blocked, with nothing surfacing
    // it. The same doneWhenGate the tick runs now runs in schedule_create.
    const block = workspace.slice(
      workspace.indexOf('action === "schedule_create"'),
      workspace.indexOf('action === "schedule_retire"'),
    );
    const compose = block.indexOf("composeScheduleRow");
    const gate = block.indexOf("doneWhenGate");
    const insert = block.indexOf('from("scheduled_instructions").insert');
    if (!(compose > 0 && gate > compose && insert > gate)) {
      throw new Error("doneWhenGate must sit between validation and the insert");
    }
  });

  it("create refuses duplicates as schedule_exists and validates as composeScheduleRow says", () => {
    assert.match(workspace, /schedule_exists/);
    const short = si.composeScheduleRow({ goal: "hi", hour: 9, minute: 0, timezone: "UTC" });
    assert.equal(short.ok, false);
    assert.equal(short.reason, "goal_too_short");
    const long = si.composeScheduleRow({ goal: "x".repeat(501), hour: 9, minute: 0, timezone: "UTC" });
    assert.equal(long.reason, "goal_too_long");
    const cmd = si.composeScheduleRow({ goal: "run the suite", hour: 9, minute: 0, timezone: "UTC", done_when: "y".repeat(65) });
    assert.equal(cmd.reason, "done_when_not_a_name");
  });
});

describe("the recurrence math", () => {
  it("daily: the next 09:00 after 10:00 is tomorrow's", () => {
    const row = { weekday: null, hour: 9, minute: 0, timezone: "UTC" };
    const next = si.nextDueAtIso(row, "2026-08-29T10:00:00.000Z");
    assert.equal(next, "2026-08-30T09:00:00.000Z");
  });

  it("weekly: Monday 08:30 lands on a Monday in the row's zone", () => {
    const row = { weekday: 0, hour: 8, minute: 30, timezone: "UTC" };
    // 2026-08-29 is a Saturday; next Monday is 2026-08-31.
    const next = si.nextDueAtIso(row, "2026-08-29T10:00:00.000Z");
    assert.equal(next, "2026-08-31T08:30:00.000Z");
  });

  it("an unknown zone is null, never a silent UTC", () => {
    const row = { weekday: null, hour: 9, minute: 0, timezone: "Nowhere/Imaginary" };
    assert.equal(si.nextDueAtIso(row, "2026-08-29T10:00:00.000Z"), null);
    const composed = si.composeScheduleRow({ goal: "run the suite", hour: 9, minute: 0, timezone: "Nowhere/Imaginary" });
    assert.equal(composed.reason, "unknown_timezone");
  });

  it("isScheduleDue reads the row, and an inactive row is never due", () => {
    const due = { active: true, next_due_at: "2026-08-29T09:00:00.000Z" };
    assert.equal(si.isScheduleDue(due, "2026-08-29T09:01:00.000Z"), true);
    assert.equal(si.isScheduleDue({ ...due, active: false }, "2026-08-29T09:01:00.000Z"), false);
    assert.equal(si.isScheduleDue({ active: true, next_due_at: null }, "2026-08-29T09:01:00.000Z"), false);
  });

  it("labels read back as the founder wrote them", () => {
    assert.equal(si.scheduleLabel({ weekday: null, hour: 9, minute: 0, timezone: "UTC" }), "daily 09:00 UTC");
    assert.equal(si.scheduleLabel({ weekday: 1, hour: 8, minute: 30, timezone: "Asia/Jerusalem" }), "Tue 08:30 Asia/Jerusalem");
  });
});
