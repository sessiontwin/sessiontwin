import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  employeeState,
  missionState,
  isUrgentDecision,
  overviewEmployeeGlance,
  environmentLabel,
  NO_RUNNER_LABEL,
} from "../src/lib/os-presentation.js";
import { NOT_STAFFED } from "../src/lib/honest-display.js";

describe("os-presentation truthful state mapping", () => {
  it("maps looking-founder / needs_founder to blocked", () => {
    assert.equal(employeeState({ needs_founder: true, activity: "idle", status: "running" }), "blocked");
    assert.equal(employeeState({ activity: "looking-founder", status: "running" }), "blocked");
  });

  it("does not invent Working for focused/typing without evidence", () => {
    assert.equal(employeeState({ activity: "typing", status: "running" }), "waiting");
    assert.equal(employeeState({ activity: "focused", status: "running" }), "waiting");
  });

  it("allows Working when evidence exists", () => {
    assert.equal(employeeState({
      activity: "typing",
      status: "running",
      step_count: 2,
      last_step: { title: "cmd" },
    }), "working");
  });

  it("maps reading to reviewing", () => {
    assert.equal(employeeState({ activity: "reading", status: "verifying" }), "reviewing");
  });

  it("does not invent working for idle hire without mission", () => {
    assert.equal(employeeState({ hired: true, activity: "idle", status: "" }), "offline");
  });

  it("missionState does not call running Working without evidence", () => {
    assert.equal(missionState({ status: "running", source: "cloud" }), "waiting");
    assert.equal(missionState({ status: "failed" }), "blocked");
  });

  /* WAS: `missionState({ status: "verifying", source: "cloud" })` had to equal
   * "reviewing". That expectation was wrong, and it was the mission card's own
   * copy of the bug this lane exists to remove.
   *
   * "Reviewing" is a claim that a review is under way. The only thing that row
   * offered in evidence was the word `verifying` in a status column — no lease,
   * no ledger step, nothing anybody wrote. It is the same sentence as the brief's
   * "Organization is idle." and the employee card's `running`: a database column
   * read as a fact about the world, and the mapping that produced it was a second
   * implementation of a judgment `missionRunState` already makes.
   *
   * The nuance is kept where it is true — WORKING plus `verifying` still reads
   * "Reviewing", because then something demonstrably is in flight and the word
   * only says which kind. */
  it("verifying is a status column, not a review anybody is doing", () => {
    assert.equal(
      missionState({ status: "verifying", source: "cloud" }),
      "waiting",
      "nothing in the ledger — the column alone does not make a review happen",
    );
    assert.equal(
      missionState({ status: "verifying", source: "cloud", step_count: 2 }),
      "reviewing",
      "steps written: work IS in flight, and `verifying` names which kind",
    );
  });

  /* WAS: "CLI mission respects status_label Working" — a card whose
   * `status_label` string said "Working" read as working, no lease consulted.
   * That was the parallel implementation in its purest form: a founder-facing
   * WORD was the input to the judgment about whether work was happening, so
   * whoever wrote the label decided the truth. `missionRunState` is now the only
   * thing that may say it, and for `cli://` work it wants a held lease. */
  it("a CLI mission labelled Working with no lease is not working", () => {
    assert.equal(
      missionState({ status: "running", source: "cli", status_label: "Working" }),
      "offline",
      "no lease, no linked machine — the label cannot make a worker exist",
    );
    assert.equal(
      missionState({
        status: "running",
        source: "cli",
        status_label: "Ready",
        kind: "machine_queue",
        repo: "elena/billing",
      }),
      "waiting",
      "genuinely claimable queue work is waiting for a machine",
    );
  });

  it("the same CLI mission with a held lease and steps DOES read as working", () => {
    // The lease is the only thing added. It is what moves the word.
    assert.equal(
      missionState({
        status: "running",
        source: "cli",
        lease_holder: "claimdig:abc",
        leased_at: new Date().toISOString(),
        step_count: 1,
      }),
      "working",
    );
  });

  /* The stamp is what the view reads; when it is absent the SAME function is
   * asked rather than a status ladder, and an underivable state says so. */
  it("missionState reads the stamped derivation, and says unknown when it cannot derive", () => {
    assert.equal(
      missionState({ status: "running", source: "cloud", run_state: "stalled" }),
      "offline",
      "the producer's stamp decides — not the status column beside it",
    );
    assert.equal(missionState(null), "unknown");
  });

  it("customer cases are urgent", () => {
    assert.equal(isUrgentDecision({ kind: "customer_case" }), true);
  });

  /* 2026-09-28 · 7 of 7 Needs You items read "Urgent · Risk · Medium":
   * `medium` is the default `_shared/judgment.ts` writes for a row with no
   * risk, and the literal every escalation producer inserts. A word on every
   * row distinguishes none — urgency must be earned by a real signal. */
  it("the medium default is not urgent; a raised risk is", () => {
    assert.equal(
      isUrgentDecision({ kind: "approval", risk: "medium" }),
      false,
      "risk medium is the column default every escalation writes — it is not an urgency signal",
    );
    assert.equal(isUrgentDecision({ kind: "approval" }), false, "no risk named is not urgent");
    assert.equal(isUrgentDecision({ kind: "approval", risk: "low" }), false);
    assert.equal(isUrgentDecision({ kind: "approval", risk: "high" }), true);
    assert.equal(isUrgentDecision({ kind: "approval", risk: "HIGH" }), true);
    assert.equal(isUrgentDecision({ kind: "approval", risk: "critical" }), true);
    assert.equal(isUrgentDecision({ kind: "stuck_worker", risk: "medium" }), true);
  });

  it("a queue of seven medium escalations is not seven urgent items", () => {
    const queue = Array.from({ length: 7 }, (_, i) => ({ id: `approval:${i}`, kind: "approval", risk: "medium" }));
    assert.equal(queue.filter(isUrgentDecision).length, 0);
  });
});

describe("overview employee glance does not invent headcount", () => {
  it("zero hired rows is Not staffed — executor cards do not count", () => {
    const glance = overviewEmployeeGlance([
      { name: "Claude", role: "Lead Engineer", hired: false, executor_id: "claude-code" },
      { name: "Secretary", hired: false },
    ]);
    assert.equal(glance.count, 0);
    assert.equal(glance.numberText, NOT_STAFFED);
    assert.equal(glance.detail, NOT_STAFFED);
  });

  it("counts only hired Agent rows", () => {
    const glance = overviewEmployeeGlance([
      { name: "Riley", hired: true, agent_id: "a1", activity: "idle" },
      { name: "Claude", hired: false, executor_id: "claude-code" },
    ]);
    assert.equal(glance.count, 1);
    assert.equal(glance.numberText, "1");
    assert.match(glance.detail, /working|waiting|offline/);
  });
});

/**
 * LANE C — `environmentLabel` must never claim SessionTwin runs an `agent://`
 * role. Nothing does (`base44/shared/hire-agent.js`'s own
 * `DEFAULT_EXECUTOR_BY_DEPT` comment: "Nothing runs them"). The old label said
 * "SessionTwin" for every `agent://` executor — a §38 fabrication on the
 * founder's own employee card (EmployeeOffice.jsx, EmployeeDetailView.jsx) and
 * on the Formation proposal card (via `formation-recommend.js`'s `env_label`,
 * which now imports this same constant rather than keeping its own copy of
 * the same word).
 */
describe("environmentLabel never claims SessionTwin runs an agent:// role", () => {
  it("a bare agent:// executor gets the honest refusal, not SessionTwin", () => {
    assert.equal(environmentLabel({ executor_uri: "agent://secretary" }), NO_RUNNER_LABEL);
    assert.equal(environmentLabel({ tool_uri: "agent://email" }), NO_RUNNER_LABEL);
    assert.equal(environmentLabel({ executor: "agent://worker" }), NO_RUNNER_LABEL);
  });

  it("the refusal names the one real next step, not a bare dead end", () => {
    // A refusal with nowhere to go is a dead end on the founder's own card —
    // this one points at the Setup Connect-a-Mac flow (ConnectWorkspacePreview.jsx).
    assert.match(NO_RUNNER_LABEL, /connect a mac/i);
    assert.doesNotMatch(NO_RUNNER_LABEL, /^SessionTwin$/);
  });

  it("never says the disarmed social publisher runs on SessionTwin either", () => {
    // supabase/migrations/20260822120000_pg_cron_social_publish.sql: "NOT
    // APPLIED. DISARMED BY DEFAULT." — social:// must not fall into the same
    // agent:// bucket by accident of a broader prefix check.
    assert.equal(environmentLabel({ executor_uri: "social://publisher" }), "Not assigned");
  });

  it("a linked machine or an explicit label still wins over the agent:// case", () => {
    assert.equal(
      environmentLabel({ executor_uri: "agent://secretary", environment_id: "env1" }),
      "Linked machine",
    );
    assert.equal(
      environmentLabel({ executor_uri: "agent://secretary", environment_label: "Founder's Mac" }),
      "Founder's Mac",
    );
  });

  it("no card, no executor, or a cli:// role with nothing linked stays Not assigned", () => {
    assert.equal(environmentLabel(null), "Not assigned");
    assert.equal(environmentLabel({}), "Not assigned");
    assert.equal(environmentLabel({ executor_uri: "cli://claude-code" }), "Not assigned");
  });
});
