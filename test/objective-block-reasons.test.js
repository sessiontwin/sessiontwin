/**
 * EVERY REASON AN OBJECTIVE CAN BE BLOCKED ON REACHES THE FOUNDER AS A SENTENCE.
 *
 * `super-agent.test.js` has always asserted this for the reasons the *manager*
 * raises — `escalate({reason})` must have a RECOVERY_POLICY rule and an
 * OBJECTIVE_BLOCK_TITLES entry. Its own comment says why that is not enough:
 * "`blocked_reason` is a different field."
 *
 * It is a different field written by a different file. `super-agent-tick.js`
 * sets `blocked_reason` when the world refuses a decision the manager made —
 * no repository, no plan row, no workspace, no runs left, a funnel that said
 * no. None of those five had a sentence, so the founder's judgment queue
 * rendered `Objective blocked — enqueue_refused` and offered the funnel's wire
 * text as the explanation: "repo is required for machine_queue missions
 * (owner/name)". That string was written for a caller, not for the person who
 * has to connect a repository.
 *
 * This file reads the tokens out of the source rather than a hand-kept list,
 * because a hand-kept list is a second place to forget.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { OBJECTIVE_BLOCK_TITLES } from "../base44/shared/os-brief.js";
import { manageObjective } from "../base44/shared/super-agent-tick.js";

const TICK_SRC = readFileSync(new URL("../base44/shared/super-agent-tick.js", import.meta.url), "utf8");

/**
 * Tokens the tick can write into `blocked_reason`, read from its own source:
 *
 *   · `blocked_reason: "token"` — written straight onto the Objective row.
 *   · `reason: "token"` inside a `delegate` refusal — `manageObjective` copies
 *     it to `blockedReason`, so it becomes a block reason one line later.
 *   · the `|| "token"` fallback on that same copy.
 */
function tokensTheTickCanBlockOn(src) {
  const found = new Set();
  for (const m of src.matchAll(/blocked_reason:\s*"([a-z_]+)"/g)) found.add(m[1]);
  for (const m of src.matchAll(/blockedReason\s*=\s*[^;]*?\|\|\s*"([a-z_]+)"/g)) found.add(m[1]);
  /* The delegate refusals. Each is `return { type: "delegate", ok: false, …
   * reason: "token" }`, so scope the scan to that shape rather than to every
   * `reason:` in the file — `changes.push({reason: "added"})` is plan-diff
   * vocabulary and never reaches the Objective row. */
  for (const block of src.matchAll(/type:\s*"delegate",\s*\n?\s*ok:\s*false,[\s\S]{0,240}?reason:\s*"([a-z_]+)"/g)) {
    found.add(block[1]);
  }
  return [...found];
}

describe("every block reason reaches the founder as a sentence", () => {
  it("the scan finds the tokens it is supposed to find", () => {
    const tokens = tokensTheTickCanBlockOn(TICK_SRC);
    // A regex that silently matches nothing would make this whole file vacuous.
    for (const expected of ["no_repo", "billing", "plan_missing", "workspace_missing"]) {
      assert.ok(tokens.includes(expected), `the scan missed "${expected}" — the regex has drifted`);
    }
    assert.ok(tokens.length >= 5, `expected several tokens, saw ${tokens.length}: ${tokens.join(", ")}`);
  });

  it("every one of them has a founder-facing title", () => {
    for (const token of tokensTheTickCanBlockOn(TICK_SRC)) {
      const title = OBJECTIVE_BLOCK_TITLES[token];
      assert.equal(
        typeof title, "string",
        `"${token}" would reach the judgment queue as a raw token — write its sentence in OBJECTIVE_BLOCK_TITLES`,
      );
      assert.ok(title.length > 0, `"${token}" has an empty title`);
      // A sentence for a human, not a wire string echoed back at them.
      assert.ok(
        !/[_{}]|owner\/name/.test(title),
        `"${token}" reads like machine output: ${title}`,
      );
    }
  });

  /* The other direction, deliberately looser. A token can reach `blocked_reason`
   * through a variable — `const reason = x ? "worker_decision" : "lease_expired"`
   * is how two of them do it — so requiring a syntactic `reason:` here would
   * fail on live code. The weaker question is the one worth asking: does the
   * token appear in either file AT ALL? A sentence for a word neither the
   * manager nor the tick can produce is dead copy the founder will never see. */
  it("and no title is stale — every entry names a token the code still carries", () => {
    const managerSrc = readFileSync(new URL("../base44/shared/super-agent.js", import.meta.url), "utf8");
    for (const token of Object.keys(OBJECTIVE_BLOCK_TITLES)) {
      assert.ok(
        managerSrc.includes(`"${token}"`) || TICK_SRC.includes(`"${token}"`),
        `"${token}" has a sentence but neither the manager nor the tick names it — delete it`,
      );
    }
  });
});

/* ── and the behaviour behind the newest token ─────────────────────────────── */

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
const PLAN = () => ({
  id: "plan-1", workspace_id: "ws-1", objective_id: "obj-1",
  owner_email: OWNER, steps: [], mission_ids: [],
});

function store(rows) {
  const list = (n) => (rows[n] ||= []);
  const match = (r, w) => Object.entries(w || {}).every(([k, v]) => r[k] === v);
  const coll = (name) => ({
    get: async (id) => list(name).find((r) => r.id === id) || null,
    filter: async (w, _sort, limit) => {
      const out = list(name).filter((r) => match(r, w));
      return typeof limit === "number" ? out.slice(0, limit) : out;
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
  return { entities: new Proxy({}, { get: (_t, n) => coll(String(n)) }), rows };
}

const world = (repos) => ({
  Workspace: [WS()],
  Objective: [OBJECTIVE()],
  Plan: [PLAN()],
  Agent: [AGENT],
  Repository: repos,
  Environment: [{ id: "env-1", workspace_id: "ws-1", status: "online", last_seen_at: new Date().toISOString() }],
  Mission: [], Step: [], Verdict: [], Approval: [], Contract: [],
});

describe("a company with nowhere to run the work says so, and charges nothing", () => {
  const appendStepFn = async () => null;

  it("no registered repository → no_repo, no mission, no run spent", async () => {
    const rows = world([]);
    const out = await manageObjective(store(rows), rows.Objective[0], { appendStepFn });

    assert.equal(out.status, "blocked");
    assert.equal(out.blocked_reason, "no_repo");
    assert.equal(rows.Mission.length, 0, "a mission was created with no repository to run in");
    assert.equal(
      Number(rows.Workspace[0].runs_this_month) || 0, 0,
      "the founder was charged a run for a delegation that could never be created",
    );
    // The founder reads a sentence, and it does not quote the funnel at them.
    assert.equal(OBJECTIVE_BLOCK_TITLES.no_repo, "Objective cannot start — NO REPOSITORY CONNECTED");
    const refusal = (out.applied || []).find((a) => a.type === "delegate");
    assert.equal(refusal.ok, false);
    assert.match(refusal.error, /Connect a repository/);
  });

  it("two registered repositories and nothing choosing → still no_repo, never a guess", async () => {
    const rows = world([
      { id: "r1", workspace_id: "ws-1", full_name: "acme/api", status: "active" },
      { id: "r2", workspace_id: "ws-1", full_name: "acme/web", status: "active" },
    ]);
    const out = await manageObjective(store(rows), rows.Objective[0], { appendStepFn });

    assert.equal(out.blocked_reason, "no_repo");
    assert.equal(rows.Mission.length, 0, "the manager picked one of two repositories on its own");
  });

  it("NEGATIVE CONTROL — one registered repository and the same objective delegates", async () => {
    const rows = world([{ id: "r1", workspace_id: "ws-1", full_name: "acme/api", status: "active" }]);
    const out = await manageObjective(store(rows), rows.Objective[0], { appendStepFn });

    const delegated = (out.applied || []).find((a) => a.type === "delegate");
    assert.equal(delegated?.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(rows.Mission.length, 1);
    assert.equal(rows.Mission[0].repo, "acme/api");
  });

  /* Two registered repositories is the case the workspace-default rule refuses
   * to guess at — so it is the case that proves the employee's own binding is
   * what breaks the tie, rather than the tie being broken by there only ever
   * having been one candidate. */
  it("the employee's own repository breaks a tie the workspace cannot", async () => {
    const rows = world([
      { id: "r1", workspace_id: "ws-1", full_name: "acme/api", status: "active" },
      { id: "r2", workspace_id: "ws-1", full_name: "acme/billing", status: "active" },
    ]);
    rows.Agent[0] = { ...AGENT, repo: "acme/billing" };
    const out = await manageObjective(store(rows), rows.Objective[0], { appendStepFn });

    assert.equal((out.applied || []).find((a) => a.type === "delegate")?.ok, true);
    assert.equal(rows.Mission[0].repo, "acme/billing");
  });

  /* And the binding is still subject to the funnel's own allowlist: an employee
   * pointed at a repository this workspace never registered is refused, not
   * trusted. `repo` on an Agent row is a preference, never a permission. */
  it("an employee pointed at an unregistered repository is refused, not obeyed", async () => {
    const rows = world([{ id: "r1", workspace_id: "ws-1", full_name: "acme/api", status: "active" }]);
    rows.Agent[0] = { ...AGENT, repo: "someone-else/private" };
    const out = await manageObjective(store(rows), rows.Objective[0], { appendStepFn });

    assert.equal(out.status, "blocked");
    assert.equal(rows.Mission.length, 0, "a mission was created against an unregistered repository");
    const refusal = (out.applied || []).find((a) => a.type === "delegate");
    assert.equal(refusal.ok, false);
  });
});
