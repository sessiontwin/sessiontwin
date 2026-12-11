/**
 * The management layer, made visible.
 *
 * A Customer Operations Super Agent existed, worked, and was integration-tested
 * end to end — and the founder could not see it. §14 puts Super Agents on the
 * list of what the user should be able to see about their own company; there was no
 * surface for them, and the Plan entity's revisions and the missions a plan
 * actually created had nowhere to appear either.
 *
 * These tests hold the surfaces that closed that gap to the laws they obey:
 *
 *   §9   an AI Employee owns WORK; a Super Agent owns an OUTCOME
 *   §12  no fabricated staffing — an unstaffed department says NOT STAFFED
 *   §15  cognitive load is a product requirement
 *   §17  ONE canonical source for "things that require the founder"
 *   §36  the software disappears into the operating model
 *   §38  Unknown means UNKNOWN; nothing reads complete without a Verdict
 *
 * — and, as with the objective surface before it, to being REACHABLE. A view
 * nobody can navigate to is the same product gap in a new file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  COMPANY_WIDE,
  NOT_MANAGING,
  buildSuperAgents,
  findSuperAgent,
  superAgentDoing,
  superAgentInFlight,
  superAgentProgress,
  superAgentState,
  superAgentStateLabel,
  unmanagedObjectives,
} from "../src/lib/super-agent-presentation.js";
import {
  NOT_STARTED,
  superAgentId,
  superAgentLabel,
  superAgentNameFromUri,
} from "../src/lib/objective-presentation.js";
import { NOT_STAFFED, UNKNOWN } from "../src/lib/honest-display.js";
import { publicObjective, publicPlan } from "../base44/shared/public-sanitize.js";
import { superAgentUri } from "../base44/shared/super-agent.js";
import { DEPARTMENT_REGISTRY } from "../base44/shared/departments.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const SUPER_AGENTS_VIEW = join(SRC, "components/os/views/SuperAgentsView.jsx");
const SUPER_AGENT_DETAIL_VIEW = join(SRC, "components/os/views/SuperAgentDetailView.jsx");
const PLAN_PANEL = join(SRC, "components/os/PlanPanel.jsx");
const OBJECTIVE_DETAIL_VIEW = join(SRC, "components/os/views/ObjectiveDetailView.jsx");
const SHELL = join(SRC, "pages/OS.runtime.jsx");
const HONEST_DISPLAY = join(SRC, "lib/honest-display.js");

const read = (p) => readFileSync(p, "utf8");

const CS = superAgentUri("cs");
const ENG = superAgentUri("engineering");

/** A snapshot-shaped objective, built through the REAL sanitiser. */
function objective(row, plan = null) {
  return publicObjective({ id: "o1", statement: "Do the thing", ...row }, plan);
}

/* ── §9 an employee owns work; a Super Agent owns an outcome ───────────────── */

describe("§9 a Super Agent is a manager of outcomes, not a worker", () => {
  it("a manager exists on this surface because a real objective names it", () => {
    const cards = buildSuperAgents({
      objectives: [
        objective({ id: "o1", owner_super_agent: CS, department_id: "cs" }),
        objective({ id: "o2", owner_super_agent: CS, department_id: "cs" }),
        objective({ id: "o3", owner_super_agent: ENG, department_id: "engineering" }),
      ],
      judgment: { items: [] },
      team: [],
    });
    assert.equal(cards.length, 2);
    assert.deepEqual(cards.map((c) => c.uri).sort(), [CS, ENG].sort());
    const cs = findSuperAgent(cards, CS);
    assert.equal(cs.owned, 2, "a manager owns the objectives that name it");
    assert.equal(cs.name, "Customer Operations Super Agent");
    assert.equal(cs.departmentLabel, "Customer Operations");
  });

  it("the department registry alone staffs nobody", () => {
    // Eighteen departments exist as declarative identity; `superAgentUri` will
    // mint a manager for every one. With no objective there is no manager, and
    // the surface must not turn a registry into a management team (§12/§38).
    assert.ok(DEPARTMENT_REGISTRY.length > 10);
    assert.deepEqual(buildSuperAgents({ objectives: [], judgment: null, team: [] }), []);
  });

  it("a manager URI never reaches the founder as a URI", () => {
    assert.equal(superAgentId(ENG), "engineering");
    assert.equal(superAgentNameFromUri(ENG), "Engineering Super Agent");
    assert.equal(superAgentNameFromUri("super-agent://company"), "Company Super Agent");
    assert.equal(superAgentNameFromUri(""), UNKNOWN);
    assert.equal(superAgentLabel({ owner_super_agent: CS }), "Customer Operations Super Agent");
    const [card] = buildSuperAgents({
      objectives: [objective({ owner_super_agent: "super-agent://company" })],
      judgment: null,
      team: [],
    });
    assert.equal(card.departmentLabel, COMPANY_WIDE);
    assert.doesNotMatch(card.name, /:\/\//);
  });

  it("the people on a manager are the employees its plan steps name, and nobody else", () => {
    const plan = {
      steps: [
        { order: 1, goal: "triage", status: "delegated", agent_id: "a-1", mission_id: "m-1" },
        { order: 2, goal: "reply", status: "pending" },
      ],
      mission_ids: ["m-1"],
    };
    const team = [
      { agent_id: "a-1", hired: true, name: "Dana", role: "Support Engineer" },
      // Hired, real, and on nothing this manager owns. A manager does not
      // acquire the whole workforce by existing.
      { agent_id: "a-2", hired: true, name: "Ari", role: "Backend Engineer" },
      // Executor-derived: a mission ran, so a name appeared. Not staff.
      { executor_id: "cli://claude-code", name: "Claude" },
    ];
    const [card] = buildSuperAgents({
      objectives: [objective({ owner_super_agent: CS }, plan)],
      judgment: null,
      team,
    });
    assert.deepEqual(card.employees.map((e) => e.name), ["Dana"]);
    assert.equal(card.staffed, true);
  });
});

/* ── §12 / §38 honest absence, never an empty-looking staffed pane ─────────── */

describe("§38 a workspace with no Super Agent says so", () => {
  it("no manager means an empty list and the words NOT STAFFED on the surface", () => {
    assert.deepEqual(buildSuperAgents({ objectives: [], judgment: null, team: [] }), []);
    const source = read(SUPER_AGENTS_VIEW);
    assert.match(
      source,
      /Not staffed\. No Super Agent is managing anything/,
      "the empty state must say NOT STAFFED, not render a blank pane",
    );
    // And it must not fill the pane with a roster of departments instead.
    assert.doesNotMatch(source, /DEPARTMENT_REGISTRY/);
  });

  it("a manager with people on nothing still reports NOT STAFFED for its own work", () => {
    const [card] = buildSuperAgents({
      objectives: [objective({ owner_super_agent: CS }, { steps: [{ order: 1, goal: "g", status: "pending" }], mission_ids: [] })],
      judgment: null,
      team: [{ agent_id: "a-9", hired: true, name: "Someone else" }],
    });
    assert.equal(card.staffed, false);
    assert.equal(card.staffingLabel, NOT_STAFFED);
    assert.match(read(SUPER_AGENT_DETAIL_VIEW), /NOT_STAFFED/);
  });

  it("an agent id the snapshot cannot resolve is UNKNOWN, not NOT STAFFED", () => {
    // Saying nobody is on work somebody is on is the opposite fabrication.
    const [card] = buildSuperAgents({
      objectives: [objective({ owner_super_agent: CS }, {
        steps: [{ order: 1, goal: "g", status: "delegated", agent_id: "ghost", mission_id: "m-1" }],
        mission_ids: ["m-1"],
      })],
      judgment: null,
      team: [],
    });
    assert.equal(card.employees.length, 0);
    assert.equal(card.unresolvedAssignees, 1);
    assert.match(read(SUPER_AGENT_DETAIL_VIEW), /UNKNOWN/);
  });

  it("an outcome with no manager on record is reported, never given one", () => {
    const rows = [
      objective({ id: "o1", owner_super_agent: CS }),
      objective({ id: "o2", owner_super_agent: null }),
    ];
    assert.deepEqual(unmanagedObjectives(rows).map((o) => o.id), ["o2"]);
    assert.deepEqual(buildSuperAgents({ objectives: rows, judgment: null, team: [] }).map((c) => c.uri), [CS]);
  });
});

/* ── §38 nothing reads complete that no Verdict produced ───────────────────── */

describe("§38 the Super Agent surface never claims a completion nobody verified", () => {
  it("a plan the snapshot did not carry is UNKNOWN, never zero of zero", () => {
    const card = buildSuperAgents({
      objectives: [objective({ owner_super_agent: CS, status: "executing" }, null)],
      judgment: null,
      team: [],
    })[0];
    assert.equal(card.progress.known, false);
    assert.equal(card.progress.text, UNKNOWN);
    assert.equal(card.progress.verified, null);
    assert.doesNotMatch(card.progress.text, /\b0\b/);
  });

  it("a plan that produced no mission is NOT STARTED, not progress", () => {
    const card = buildSuperAgents({
      objectives: [objective({ owner_super_agent: CS }, {
        steps: [{ order: 1, goal: "g", status: "pending" }],
        mission_ids: [],
      })],
      judgment: null,
      team: [],
    })[0];
    assert.equal(card.progress.text, NOT_STARTED);
    assert.equal(card.progress.started, false);
  });

  it("only a step an independent Verdict closed counts as verified — and never as a percentage", () => {
    const card = buildSuperAgents({
      objectives: [objective({ owner_super_agent: CS, status: "executing" }, {
        steps: [
          // The worker said it finished. Nobody verified it.
          { order: 1, goal: "a", status: "delegated", mission_id: "m-1" },
          { order: 2, goal: "b", status: "verified", mission_id: "m-2" },
          { order: 3, goal: "c", status: "failed", mission_id: "m-3" },
        ],
        mission_ids: ["m-1", "m-2", "m-3"],
      })],
      judgment: null,
      team: [],
    })[0];
    assert.equal(card.progress.text, "1 of 3 verified");
    assert.equal(card.progress.verified, 1);
    assert.doesNotMatch(card.progress.text, /%/);
  });

  it("no state word on this surface ever reads complete, done or finished", () => {
    const words = /\b(complete|completed|done|finished|success)\b/i;
    const cases = [
      { needsYou: 1, owned: 1, open: 1 },
      { needsYou: 0, owned: 0, open: 0 },
      { needsYou: 0, owned: 2, open: 0 },
      { needsYou: 0, owned: 1, open: 1, inFlight: { title: "Answer the backlog" } },
      { needsYou: 0, owned: 1, open: 1, lastPassAt: null },
      { needsYou: 0, owned: 1, open: 1, lastPassAt: new Date().toISOString() },
    ];
    for (const card of cases) {
      assert.doesNotMatch(superAgentDoing(card), words, JSON.stringify(card));
      assert.doesNotMatch(superAgentStateLabel(card), words);
    }
    assert.equal(superAgentDoing({ needsYou: 0, owned: 0, open: 0 }), NOT_MANAGING);
  });

  it("Work in flight is claimed only with a real mission behind it", () => {
    const claimed = { plan: [{ order: 1, goal: "g", status: "delegated", mission_id: null }] };
    const real = { id: "o1", plan: [{ order: 1, goal: "g", status: "delegated", mission_id: "m-1" }] };
    assert.equal(superAgentInFlight([claimed]), null, "a status is a claim, a mission id is a fact");
    assert.equal(superAgentInFlight([real]).missionId, "m-1");
    assert.equal(superAgentState({ needsYou: 0, open: 1, inFlight: null }), "waiting");
    assert.equal(superAgentState({ needsYou: 0, open: 1, inFlight: { title: "x" } }), "working");
    assert.equal(superAgentState({ needsYou: 0, open: 0 }), "offline");
  });

  it("a manager that has never run says so instead of looking idle", () => {
    const card = buildSuperAgents({
      objectives: [objective({ owner_super_agent: CS, target: "all closed", plan_id: "p1" }, {
        steps: [{ order: 1, goal: "g", status: "pending" }],
        mission_ids: [],
      })],
      judgment: null,
      team: [],
    })[0];
    assert.equal(card.lastPassAt, null);
    assert.match(card.doing, /has not run yet/i);
    // And the state word agrees with the sentence. "Between passes" would claim
    // it had been round at least once.
    assert.equal(card.stateLabel, NOT_STARTED);
    assert.equal(
      superAgentStateLabel({ needsYou: 0, open: 1, lastPassAt: new Date().toISOString() }),
      "Between passes",
    );
  });
});

/* ── §17 ONE needs-you queue ───────────────────────────────────────────────── */

describe("§17 the management surface reads the one queue and never recounts", () => {
  it("needs-you comes from buildJudgmentQueue, not from a blocked status", () => {
    const rows = [
      // Blocked, and deliberately NOT in the queue — its block already produced
      // an Approval, so counting it here would put the founder in front of it
      // twice. That is exactly the parallel count §17 forbids.
      objective({ id: "o1", owner_super_agent: CS, status: "blocked", blocked_reason: "not_staffed" }),
      objective({ id: "o2", owner_super_agent: CS, status: "executing" }),
    ];
    const card = buildSuperAgents({ objectives: rows, judgment: { items: [] }, team: [] })[0];
    assert.equal(card.needsYou, 0, "the surface must not count blocked rows for itself");

    const withQueue = buildSuperAgents({
      objectives: rows,
      judgment: { items: [{ kind: "objective", objective_id: "o1" }] },
      team: [],
    })[0];
    assert.equal(withQueue.needsYou, 1);
    assert.ok(withQueue.needsYouIds.has("o1"));
    assert.equal(withQueue.state, "blocked");
  });

  it("no surface file derives its own blocked state", () => {
    for (const file of [SUPER_AGENTS_VIEW, SUPER_AGENT_DETAIL_VIEW, PLAN_PANEL]) {
      assert.doesNotMatch(read(file), /"blocked"/, `${file} derives blocked state itself`);
    }
    assert.match(read(SUPER_AGENTS_VIEW), /objectiveState/);
  });

  it("managers that need their sort to the top", () => {
    const cards = buildSuperAgents({
      objectives: [
        objective({ id: "o1", owner_super_agent: ENG, status: "executing" }),
        objective({ id: "o2", owner_super_agent: ENG, status: "executing" }),
        objective({ id: "o3", owner_super_agent: CS, status: "blocked", blocked_reason: "no_target" }),
      ],
      judgment: { items: [{ kind: "objective", objective_id: "o3" }] },
      team: [],
    });
    assert.equal(cards[0].uri, CS, "the manager that needs their comes first, even owning less");
  });
});

/* ── the Plan surface ──────────────────────────────────────────────────────── */

describe("a plan shows what it produced, and nothing when it produced nothing", () => {
  it("a plan with no missions renders the honest absence, not an empty list", () => {
    const source = read(PLAN_PANEL);
    assert.match(source, /Work it created/);
    assert.match(source, /No work has been created from this plan/);
    assert.match(source, /a written plan/i);
  });

  it("it renders the real missions the plan created, including ones no step carries", () => {
    const source = read(PLAN_PANEL);
    assert.match(source, /objective\?\.mission_ids/, "the missions must come from the plan row");
    assert.match(source, /No current step carries this work/);
  });

  it("an unread plan reports UNKNOWN for what it created — never [] , which claims none", () => {
    // `[]` is a claim: "this plan created no work". A plan row nobody read is
    // not entitled to make it, so every plan-derived field says null instead.
    const unread = publicObjective({ id: "o1", statement: "s", plan_id: "p1" }, null);
    assert.equal(unread.plan, null);
    assert.equal(unread.mission_ids, null, "unknown must not be flattened into none");
    assert.equal(unread.steps_total, null, "…exactly as the counts already did");
    assert.equal(unread.plan_revisions, null);
    // The array now carries the distinction itself, so the panel reads it
    // directly rather than cross-checking the steps to find out if [] is real.
    assert.match(read(PLAN_PANEL), /Array\.isArray\(objective\?\.mission_ids\) \? objective\.mission_ids : null/);
    assert.doesNotMatch(read(PLAN_PANEL), /planKnown && Array\.isArray/,
      "the compensating guard is no longer needed and must not be left behind");
  });

  it("a plan that was read and created nothing says none, because none is known", () => {
    const empty = publicObjective(
      { id: "o1", statement: "s", plan_id: "p1" },
      { id: "p1", steps: [], revision: 0, mission_ids: [], revisions: [] },
    );
    assert.deepEqual(empty.mission_ids, [], "a read plan may say it created nothing");
    assert.deepEqual(empty.plan_revisions, []);
    assert.equal(empty.steps_total, 0);
  });

  it("an embedded step carries what proves it, where it came from and what it waited on", () => {
    // publicPlan has always carried these three; the objective embed dropped
    // them, and the dashboard reads the OBJECTIVE — so the surface that shows
    // "Verified" was the one surface that could not say measured against what.
    const step = {
      order: 4,
      goal: "ship it",
      status: "verified",
      done_when: "npm-test",
      backlog_id: "b-4",
      depends_on: ["b-1", "b-2"],
    };
    const pub = publicObjective({ id: "o1", statement: "s" }, {
      id: "p1", steps: [step], revision: 0, mission_ids: [], revisions: [],
    });
    assert.equal(pub.plan[0].done_when, "npm-test");
    assert.equal(pub.plan[0].backlog_id, "b-4");
    assert.deepEqual(pub.plan[0].depends_on, ["b-1", "b-2"]);

    // Field for field, the objective embed and the plan agree — one plan, not
    // two shapes of it, so a reader cannot pick the surface that says more.
    const fromPlan = publicPlan({ id: "p1", steps: [step], revision: 0, mission_ids: [] }).steps[0];
    for (const key of Object.keys(pub.plan[0])) {
      assert.deepEqual(pub.plan[0][key], fromPlan[key], `${key} disagrees with publicPlan`);
    }
  });

  it("a step that names none of the three says so with null and [], not with invention", () => {
    // customer-ops leaves done_when null on purpose: the claiming machine picks
    // the verifier, because a case subject must never become a command.
    const pub = publicObjective({ id: "o1", statement: "s" }, {
      id: "p1", steps: [{ order: 1, goal: "g", status: "pending" }], revision: 0, mission_ids: [],
    });
    assert.equal(pub.plan[0].done_when, null);
    assert.equal(pub.plan[0].backlog_id, null);
    assert.deepEqual(pub.plan[0].depends_on, []);
  });

  it("the panel renders the provenance rather than leaving it dead in the payload", () => {
    const source = read(PLAN_PANEL);
    assert.match(source, /StepProvenance/, "the fields must reach the founder, not just the wire");
    assert.match(source, /Proved when/, "a verified step must say what verified it");
    assert.match(source, /Waited on/, "depends_on is stored so a wait can be explained");
    assert.match(source, /No verifier named/, "a step with no verifier says so rather than implying one");
  });

  it("revision history renders when the entity carries one, and says so when it does not", () => {
    const source = read(PLAN_PANEL);
    assert.match(source, /plan_revisions/, "the panel must render a real revision record");
    assert.match(source, /Never revised/, "revision 0 is not an unknown history");
    assert.match(source, /not in this\s*\n?\s*snapshot/, "an absent history must say so");
  });

  it("the objective carries WHY the plan changed, not only how many times", () => {
    // publicPlan has always exposed `revisions`; the objective embed carried
    // only the count, so the founder could see THAT it changed and never why.
    const pub = publicObjective({ id: "o1", statement: "s", plan_id: "p1" }, {
      id: "p1",
      steps: [{ order: 1, goal: "g", status: "pending" }],
      revision: 2,
      mission_ids: ["m-1"],
      revisions: [
        { revision: 1, reason: "delegate", detail: "step 1: mission m-1" },
        { revision: 2, reason: "retry", detail: "step 1: attempt 2" },
      ],
    });
    assert.equal(pub.plan_revision, 2);
    assert.deepEqual(pub.plan_revisions.map((r) => r.reason), ["delegate", "retry"]);
  });

  it("the embedded history is bounded the same way the plan's own is", () => {
    // Two different windows would be two different answers to "what changed".
    const revisions = Array.from({ length: 60 }, (_, i) => ({ revision: i, reason: `r${i}` }));
    const pub = publicObjective({ id: "o1", statement: "s" }, {
      id: "p1", steps: [], revision: 60, mission_ids: [], revisions,
    });
    assert.equal(pub.plan_revisions.length, 40);
    assert.equal(pub.plan_revisions.at(-1).reason, "r59", "newest last, as publicPlan sends it");
    assert.deepEqual(pub.plan_revisions, publicPlan({
      id: "p1", steps: [], revision: 60, mission_ids: [], revisions,
    }).revisions);
  });

  it("the plan surface is what the objective renders — one plan surface, not two", () => {
    const detail = read(OBJECTIVE_DETAIL_VIEW);
    assert.match(detail, /PlanPanel/);
    assert.doesNotMatch(detail, /prog-step/, "the objective must not keep a second copy of the plan");
  });
});

/* ── §14 / §15 reachable, and quiet ────────────────────────────────────────── */

describe("§14 the founder can actually get to their management layer", () => {
  it("the shell renders and routes both Super Agent surfaces", () => {
    const shell = read(SHELL);
    assert.match(shell, /SuperAgentsView/);
    assert.match(shell, /SuperAgentDetailView/);
    assert.match(shell, /section === "superagents"/);
    assert.match(shell, /section === "superagent"/);
    assert.match(shell, /id: "superagents"/, "Super Agents must appear in the primary nav");
    assert.match(shell, /buildSuperAgents/);
  });

  it("the shell derives managers from the one snapshot it already loads", () => {
    const shell = read(SHELL);
    assert.doesNotMatch(shell, /snapshot\.super_agents|snapshot\?\.super_agents/,
      "there is no super_agents key in the payload — do not pretend there is");
    assert.match(shell, /objectives: snapshot\?\.objectives/);
  });

  it("deep links and Escape behave like every other detail surface", () => {
    const shell = read(SHELL);
    assert.match(shell, /"superagents", "superagent"/, "both sections must be valid deep links");
    assert.match(shell, /section === "superagent"\) \{\s*\n\s*e\.preventDefault\(\);\s*\n\s*goSection\("superagents"\)/);
  });

  it("§15 the card answers three questions and stops", () => {
    const source = read(SUPER_AGENTS_VIEW);
    // Which manager, which department, what is it doing — then a click.
    assert.match(source, /a\.departmentLabel/);
    assert.match(source, /a\.doing/);
    // It must not iterate plan steps or missions inline; that is what opening
    // the manager, and then the outcome, is for.
    assert.doesNotMatch(source, /\.plan\.map|plan\?\.map/);
    assert.doesNotMatch(source, /mission_ids/);
  });

  it("§9's distinction is stated on the surface, not left to be inferred", () => {
    assert.match(read(SUPER_AGENTS_VIEW), /owns\s*<strong>work<\/strong>/);
    assert.match(read(SUPER_AGENTS_VIEW), /owns an\{" "\}\s*<strong>outcome<\/strong>/);
    assert.match(read(SUPER_AGENT_DETAIL_VIEW), /The manager does no work/);
  });
});

/* ── §36 the machinery never reaches them ───────────────────────────────────── */

describe("§36 the management surface renders no machinery", () => {
  /** Words that mean the founder is being asked to run the agents again. */
  const MACHINERY = [
    /\bterminal/i,
    /session_id|sessionId/,
    /\blease/i,
    /claim_token/,
    /\bstdout\b|\bstderr\b/,
    /\btranscript/i,
    /\bworktree/i,
    /\bprocess\b/i,
    /\bpid\b/i,
    /\bretry\b/i,
    /executor_uri|executor_id/,
  ];

  it("neither Super Agent surface, nor the plan, exposes a terminal or a process", () => {
    for (const file of [SUPER_AGENTS_VIEW, SUPER_AGENT_DETAIL_VIEW, PLAN_PANEL]) {
      const source = read(file);
      for (const pattern of MACHINERY) {
        assert.doesNotMatch(source, pattern, `${file} exposes ${pattern} to the founder`);
      }
    }
  });
});

/* ── the honest-display docstrings tell the truth about the producers ──────── */

describe("§38 the honest-display gate describes the producers as they are now", () => {
  it("it no longer claims the producers are still emitting fabrications", () => {
    const source = read(HONEST_DISPLAY);
    assert.doesNotMatch(source, /They\s*\n?\s*\*?\s*currently emit status→number lookups/);
    assert.doesNotMatch(source, /while the producers are fixed/);
    assert.doesNotMatch(source, /the fix list for the\s*\n?\s*\*?\s*backend lane/);
  });

  it("and it still states the rule the gate exists to enforce", () => {
    const source = read(HONEST_DISPLAY);
    assert.match(source, /A `<field>_derived: true` flag is NOT a source/);
    assert.match(source, /No source, no number/);
  });
});
