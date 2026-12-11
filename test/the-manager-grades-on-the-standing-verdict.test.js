/**
 * THE FOURTH CALL SITE — and the one where the row is not displayed, it is ACTED ON.
 *
 * `the-grader-sees-the-rows-that-exist.test.js` consolidated three reads of
 * `Verdict.filter({mission_id}, "-created_date", 1)`: the OS snapshot, the
 * mission detail card, and the worker brief. It could not consolidate the
 * fourth, in `super-agent-tick.js`, because nobody had audited what that one
 * DID with the row. The honest options were opposite:
 *
 *   · an existence probe — "did any verdict get written" — for which limit one
 *     is the correct query, and the right outcome is to leave it and pin the
 *     exemption, exactly as `ops_snapshot` is pinned;
 *   · a SELECTION — one row taken to stand for the mission's grade — for which
 *     limit one is the defect, because the query had already chosen before the
 *     selector could.
 *
 * IT IS A SELECTION, AND IT IS THE MOST CONSEQUENTIAL ONE OF THE FOUR.
 * `missionOutcome` in `super-agent.js` reads `verdict.passed === true` and
 * returns VERIFIED. That is what closes a plan step, what gets written to
 * `Objective.evidence` as a citation, and what `carryForwardContext` hands to
 * the next worker as the company's memory of the outcome. The other three
 * change what a founder SEES. This one changes what the company DOES next.
 *
 * So the rows are read as a series and `selectVerdicts` picks by attempt, and
 * this file is the executed proof that the two rules pick different rows.
 *
 * ── the second defect, which was the more dangerous one ────────────────────
 *
 * The read was `.catch(() => [])`. Every optional entity around it degrades to
 * an empty list, so it read as the house idiom. It is not, and the disjunction
 * in `missionOutcome` is why:
 *
 *     verdict?.passed === true || snapshot?.verified === true
 *
 * An empty verdict list is not "no grade" — it hands the grade to the mission's
 * OWN runtime snapshot. Swallow the read and the row that says FAIL vanishes,
 * the agent's self-report stands unopposed, and the step closes VERIFIED. That
 * is §19 inverted by a `catch`, and it is executed below rather than argued.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { manageObjective, tickSuperAgents } from "../base44/shared/super-agent-tick.js";
import { VERDICT_CAP } from "../base44/shared/os-snapshot.js";
import { BILLING_LOAD_CAPS } from "../base44/shared/billing.js";

const src = (p) => readFileSync(new URL(`../base44/${p}`, import.meta.url), "utf8");
const TICK_SRC = src("shared/super-agent-tick.js");
const BILLING_SRC = src("shared/billing.js");

/* ── a company, and a store that honours the ordering the defect turns on ──── */

const OWNER = "founder@example.com";

const WS = () => ({
  id: "ws-1",
  owner_email: OWNER,
  member_emails: [OWNER],
  cli_token_hash: "hash",
  acl_epoch: 0,
  plan: "free",
  runs_this_month: 0,
  runs_month_key: null,
});

const AGENT = {
  id: "agent-1",
  workspace_id: "ws-1",
  display_name: "Claude",
  department_id: "engineering",
  executor_uri: "cli://claude-code",
  environment_id: "env-1",
  status: "active",
  hire_phase: "ready",
  acl_epoch: 0,
};

const OBJECTIVE = () => ({
  id: "obj-1",
  workspace_id: "ws-1",
  owner_email: OWNER,
  department_id: "engineering",
  statement: "Ship the tax rounding fix",
  target: "npm test passes on main",
  status: "executing",
  plan_id: "plan-1",
});

/** Two steps: one already delegated to mission m1, one waiting on its verdict. */
const PLAN = () => ({
  id: "plan-1",
  workspace_id: "ws-1",
  objective_id: "obj-1",
  owner_email: OWNER,
  mission_ids: ["m1"],
  steps: [
    { order: 1, goal: "Write the failing test", status: "delegated", mission_id: "m1", agent_id: "agent-1", attempts: 1 },
    { order: 2, goal: "Fix the rounding", status: "pending" },
  ],
});

const MISSION = () => ({
  id: "m1",
  workspace_id: "ws-1",
  owner_email: OWNER,
  status: "completed",
  repo: "acme/api",
  summary: "done",
});

/**
 * One verdict row. `created_date` and `attempt` are set INDEPENDENTLY, which is
 * the whole point: a backfill, or `report/entry.js`'s repair path minting a
 * Verdict after the fact, is exactly the case where write order and attempt
 * order come apart.
 */
const verdict = (id, { attempt, passed, written }) => ({
  id,
  mission_id: "m1",
  workspace_id: "ws-1",
  owner_email: OWNER,
  attempt,
  passed,
  verifier: "ci://github",
  executor: "cli://claude-code",
  created_date: written,
});

/**
 * ONE TICK MAKES TWO PER-MISSION VERDICT READS, AND THEY ARE BYTE-IDENTICAL.
 *
 * `manageObjective` calls `loadWorkspaceOSData` first — the same single load the
 * founder's dashboard makes — and that reads this mission's verdicts through the
 * shared loader. The tick's OWN read, the one that builds `missionViews` and
 * therefore grades the step, is the second. Both are
 * `Verdict.filter({mission_id: "m1"}, "-created_date", 20)`.
 *
 * That matters more than it looks. `os-snapshot.js`'s read was fixed in wave 5
 * and already throws rather than catching, so a fake that broke EVERY verdict
 * read would see `manageObjective` reject for the upstream loader's reasons and
 * report a pass while this lane's line was still swallowing. The first draft of
 * this file did exactly that: it went green against the unfixed source. So the
 * fakes below are aimed at a CALL ORDINAL, and the ordinal is asserted rather
 * than assumed.
 */
const TICKS_OWN_VERDICT_READ = 2;

/**
 * A store that SORTS. The defect lives in the difference between two orderings,
 * so a fake that ignored `-created_date` would make every assertion here
 * vacuous — the rows would come back in insertion order and "newest first"
 * would be whatever the test happened to push last.
 */
function store(rows, { at = TICKS_OWN_VERDICT_READ, throws = false, empty = false, limit: capTo = null } = {}) {
  const list = (n) => (rows[n] ||= []);
  const match = (r, w) => Object.entries(w || {}).every(([k, v]) => r[k] === v);
  const sorted = (out, sort) => {
    if (typeof sort !== "string" || !sort) return out;
    const desc = sort.startsWith("-");
    const key = desc ? sort.slice(1) : sort;
    return [...out].sort((a, b) => {
      const x = a?.[key], y = b?.[key];
      if (x === y) return 0;
      return (x > y ? 1 : -1) * (desc ? -1 : 1);
    });
  };
  const seen = { verdict_reads: 0 };
  const coll = (name) => ({
    get: async (id) => list(name).find((r) => r.id === id) || null,
    filter: async (w, sort, limit) => {
      let cap = limit;
      if (name === "Verdict" && /mission_id/.test(Object.keys(w || {}).join(","))) {
        seen.verdict_reads += 1;
        if (seen.verdict_reads >= at) {
          if (throws) throw new Error("verdict read failed");
          if (empty) return [];
          if (capTo !== null) cap = capTo;
        }
      }
      const out = sorted(list(name).filter((r) => match(r, w)), sort);
      return typeof cap === "number" ? out.slice(0, cap) : out;
    },
    create: async (d) => {
      const row = { id: `${name.toLowerCase()}-${list(name).length + 1}`, ...d };
      list(name).push(row);
      return row;
    },
    update: async (id, patch) => {
      const row = list(name).find((r) => r.id === id);
      if (row) Object.assign(row, patch);
      return row;
    },
  });
  return { entities: new Proxy({}, { get: (_t, n) => coll(String(n)) }), rows, seen };
}

const world = (verdicts, steps = []) => ({
  Workspace: [WS()],
  Objective: [OBJECTIVE()],
  Plan: [PLAN()],
  Agent: [AGENT],
  Mission: [MISSION()],
  Repository: [{ id: "r1", workspace_id: "ws-1", full_name: "acme/api", status: "active" }],
  Environment: [{ id: "env-1", workspace_id: "ws-1", status: "online", last_seen_at: new Date().toISOString() }],
  Verdict: verdicts,
  Step: steps,
  Approval: [], Contract: [],
});

const appendStepFn = async () => null;

/** Runs one tick and hands back both the result and what the store was asked. */
async function manage(rows, opts) {
  const sr = store(rows, opts);
  const out = await manageObjective(sr, rows.Objective[0], { appendStepFn });
  return { out, seen: sr.seen };
}

/**
 * THE ROWS THE TWO RULES DISAGREE ON.
 *
 * Attempt 2 FAILED and was written first. Attempt 1 PASSED and was written
 * second — a backfill of the earlier round, which is the ordinary shape of the
 * repair path. So:
 *
 *   newest by `created_date`  → v-old, attempt 1, passed  → step closes VERIFIED
 *   highest `attempt`         → v-new, attempt 2, failed  → step does not close
 *
 * One set of rows, two answers, and only one of them is the grade the founder's
 * own dashboard shows.
 */
const OUT_OF_ORDER = () => [
  verdict("v-new", { attempt: 2, passed: false, written: "2026-08-11T09:00:00.000Z" }),
  verdict("v-old", { attempt: 1, passed: true, written: "2026-08-11T10:00:00.000Z" }),
];

describe("the manager grades on the standing verdict, not the newest-written one", () => {
  it("the tick's own verdict read is the second one, which is what the fakes aim at", async () => {
    /* Asserted, not assumed. If `manageObjective` ever grows or drops a
     * per-mission verdict read, every control below would quietly start aiming
     * at the wrong call and the file would go green for nothing. */
    const { seen } = await manage(world(OUT_OF_ORDER()));
    assert.equal(
      seen.verdict_reads, TICKS_OWN_VERDICT_READ,
      "the number of per-mission verdict reads in one tick changed — re-aim the controls",
    );
  });

  it("a superseded PASS written last does not close the step", async () => {
    const { out } = await manage(world(OUT_OF_ORDER()));

    assert.equal(
      out.steps_verified, 0,
      "attempt 2 failed — the step closed on a superseded attempt 1",
    );
  });

  it("CONTROL — the query that shipped, over the very same rows, closes it", async () => {
    /* `Verdict.filter({mission_id}, "-created_date", 1)`, reproduced by capping
     * the tick's own read rather than by describing it. Without this the
     * assertion above would also pass against a manager that never read a
     * verdict at all. */
    const { out } = await manage(world(OUT_OF_ORDER()), { limit: 1 });

    assert.equal(
      out.steps_verified, 1,
      "the limit-one control failed to reproduce the defect — the observable is not distinguishing",
    );
  });

  it("NEGATIVE CONTROL — written in attempt order, the same manager verifies", async () => {
    /* Otherwise "does not close the step" would be satisfied by a manager that
     * had simply stopped closing steps. */
    const { out } = await manage(world([
      verdict("v1", { attempt: 1, passed: false, written: "2026-08-11T09:00:00.000Z" }),
      verdict("v2", { attempt: 2, passed: true, written: "2026-08-11T10:00:00.000Z" }),
    ]));

    assert.equal(out.steps_verified, 1, "a genuine passing latest attempt must still close the step");
  });

  it("and the citation names the row that actually stands", async () => {
    const rows = world([
      verdict("v1", { attempt: 1, passed: false, written: "2026-08-11T09:00:00.000Z" }),
      verdict("v2", { attempt: 2, passed: true, written: "2026-08-11T10:00:00.000Z" }),
    ]);
    await manage(rows);

    const cited = (rows.Objective[0].evidence || []).filter((e) => e?.type === "verdict").map((e) => e.id);
    assert.deepEqual(cited, ["v2"], `the objective cited ${JSON.stringify(cited)} — it must cite the standing verdict`);
  });
});

/* ── the catch that would have been the safe-looking thing to write ────────── */

describe("a verdict read that fails is reported, never swallowed into a pass", () => {
  /* The mission's own runtime snapshot, claiming success. This is the row that
   * takes over the grade the moment a Verdict list comes back empty. */
  const BOASTFUL = [{
    id: "s1",
    mission_id: "m1",
    seq: 1,
    payload: { runtime_snapshot: { schema: "stwin.report.v1", verified: true, unattended_hours: 6.5 } },
  }];

  const FAILED = () => [verdict("v1", { attempt: 1, passed: false, written: "2026-08-11T09:00:00.000Z" })];

  it("the tick throws rather than grading the mission on its own self-report", async () => {
    /* Aimed at the TICK's read: the OS load one call earlier succeeds, so this
     * cannot pass on the strength of a fix another lane already made. */
    await assert.rejects(() => manage(world(FAILED(), BOASTFUL), { throws: true }), /verdict read failed/);
  });

  it("CONTROL — swallow it, and a FAILED mission closes the step as verified", async () => {
    /* Exactly what `.catch(() => [])` produced: the failing Verdict row still
     * exists in the store, the OS load one call earlier still reads it, and the
     * manager never sees it. 6.5 unattended hours become a closed step and a
     * citation, on the agent's word. */
    const { out } = await manage(world(FAILED(), BOASTFUL), { empty: true });

    assert.equal(
      out.steps_verified, 1,
      "the swallow control did not reproduce the flattering default — the test above proves nothing",
    );
  });

  it("and the failure reaches the caller as an error on the tick, not as silence", async () => {
    /* `tickSuperAgents` already wraps each objective, so throwing costs the
     * founder a named failure and not a stopped manager. */
    const rows = world(FAILED(), BOASTFUL);
    const tick = await tickSuperAgents(store(rows, { throws: true }), {
      objectiveId: "obj-1",
      appendStepFn,
    });

    assert.equal(tick.managed.length, 1);
    assert.equal(tick.managed[0].objective, "obj-1");
    assert.match(tick.managed[0].error, /verdict read failed/);
    assert.equal(tick.managed[0].status, undefined, "a failed read must not also report a status");
  });
});

/* ── the ceiling, said out loud ────────────────────────────────────────────── */

describe("the manager says which missions it could not see all the verdicts of", () => {
  const series = (n) => Array.from({ length: n }, (_, i) => verdict(`v${i + 1}`, {
    attempt: i + 1,
    passed: true,
    written: `2026-08-11T${String(i % 24).padStart(2, "0")}:00:00.000Z`,
  }));

  it("a mission at the ceiling is NAMED, not counted", async () => {
    const rows = world(series(VERDICT_CAP + 3));
    const { out } = await manage(rows);

    assert.deepEqual(
      out.verdicts_truncated_missions, ["m1"],
      "a step was managed off a truncated series and the result did not say so",
    );
  });

  it("NEGATIVE CONTROL — one under the ceiling and the admission is empty", async () => {
    const rows = world(series(VERDICT_CAP - 1));
    const { out } = await manage(rows);

    assert.deepEqual(out.verdicts_truncated_missions, []);
  });

  it("empty is a CLAIM — the field is present on every managed result", async () => {
    /* An admission that is `undefined` when there is nothing to admit cannot be
     * distinguished from a caller that never asked. */
    const rows = world([verdict("v1", { attempt: 1, passed: true, written: "2026-08-11T09:00:00.000Z" })]);
    const { out } = await manage(rows);

    assert.ok(
      Array.isArray(out.verdicts_truncated_missions),
      "the tick result must always carry the admission, empty or not",
    );
  });
});

/* ── and the query cannot come back ────────────────────────────────────────── */

describe("super-agent-tick.js cannot narrow by a rule the selector does not use", () => {
  /* The same stripper and the same scanner as
   * `the-grader-sees-the-rows-that-exist.test.js`, on purpose: a second shape
   * for the same question is a second thing to keep in step. The file quotes
   * the query it removed in its prose, so a scan over raw text would find the
   * fix's own explanation and report it as the defect. */
  const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const verdictReads = (source) => [...code(source).matchAll(/entities\.Verdict\??\.filter\(([^;]*?)\)\s*[,;)\n]/gs)]
    .map((m) => m[1].replace(/\s+/g, " ").trim());
  const perMissionReads = (source) => verdictReads(source).filter((r) => /mission_id/.test(r));

  it("it reads no mission's verdicts itself — it has a loader to call", () => {
    const reads = perMissionReads(TICK_SRC);
    assert.deepEqual(reads, [], `super-agent-tick.js still reads Verdict directly: ${reads.join(" | ")}`);
    assert.match(code(TICK_SRC), /loadVerdictsForMissions\(sr, \[/, "it must call the shared loader");
    assert.match(code(TICK_SRC), /selectVerdicts\(/, "it must select by the shared rule");
  });

  it("and it does not swallow that read", () => {
    assert.equal(
      /loadVerdictsForMissions\([^;]*\)\s*\.catch/.test(code(TICK_SRC)), false,
      "a caught verdict read hands the grade to the mission's own snapshot — see the control above",
    );
  });

  it("NEGATIVE CONTROL — the scanner finds the exact expression that shipped", () => {
    assert.equal(
      perMissionReads('sr.entities.Verdict.filter({ mission_id: step.mission_id }, "-created_date", 1).catch(() => []);').length,
      1,
      "the scanner would not have caught the line this lane removed",
    );
  });

  it("NEGATIVE CONTROL — the stripper strips, and the file still EXPLAINS the query", () => {
    const shipped = /Verdict\.filter\(\{mission_id\}, "-created_date", 1\)/;
    assert.match(TICK_SRC, shipped, "super-agent-tick.js should still name the query it removed");
    assert.equal(shipped.test(code(TICK_SRC)), false, "it still runs it");
  });
});

/* ── the last locally-declared cap ─────────────────────────────────────────── */

describe("billing borrows the verdict ceiling instead of declaring it", () => {
  it("the two numbers are equal BY CONSTRUCTION, not by two authors agreeing", () => {
    /* `the-grader-sees-the-rows-that-exist.test.js` asserts the equality. That
     * assertion is now trivially true, which is the point — it is kept because
     * it still fails the day somebody re-declares the number here. What it can
     * no longer prove on its own is WHY it holds, so this does. */
    assert.equal(BILLING_LOAD_CAPS.VERDICT_CAP, VERDICT_CAP);
    assert.match(
      BILLING_SRC,
      /import \{ VERDICT_CAP as OS_VERDICT_CAP \} from "\.\/os-snapshot\.js";/,
      "billing.js must import the shared ceiling",
    );
    assert.match(BILLING_SRC, /VERDICT_CAP: OS_VERDICT_CAP,/);
  });

  it("no cap in BILLING_LOAD_CAPS is a bare literal any more", () => {
    const block = BILLING_SRC.match(/BILLING_LOAD_CAPS = Object\.freeze\(\{([\s\S]*?)\}\)/)?.[1];
    assert.ok(block, "BILLING_LOAD_CAPS moved — this test has to be re-pointed");
    const literals = [...block.matchAll(/^\s*[A-Z_]+:\s*(\d+)\s*,/gm)].map((m) => m[1]);
    assert.deepEqual(literals, [], `a cap is declared locally again: ${literals.join(", ")}`);
  });

  it("NEGATIVE CONTROL — the scan finds a locally-declared cap when there is one", () => {
    const block = "\n  MISSION_CAP: OS_LOAD_CAPS.MISSION_CAP,\n  VERDICT_CAP: 20,\n";
    assert.deepEqual([...block.matchAll(/^\s*[A-Z_]+:\s*(\d+)\s*,/gm)].map((m) => m[1]), ["20"]);
  });
});
