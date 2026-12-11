/**
 * S0 — the hired Social Super Agent is visible as a person, with no repo, no
 * objective, and no mission. docs/SOCIAL-SUPER-AGENT.md §2 · §11.
 *
 * Before this change `buildSuperAgents` grouped strictly by Objective, so a
 * founder who hired someone to run Social was shown a company with nobody
 * running Social until the user also stated an objective. That is the mirror image
 * of the fabricated roster the module was written to prevent, and these tests
 * fail against that code.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  buildSuperAgents,
  leadPersonFromTeam,
  NOT_MANAGING,
} from "../src/lib/super-agent-presentation.js";
import { teamFromAgents } from "../supabase/functions/_shared/os-snapshot.ts";

const EMPTY_JUDGMENT = { items: [], count: 0 };

/** What `hire_agent` writes for a Social hire, as the snapshot reads it back. */
const SOCIAL_ROW = {
  id: "agent-social",
  display_name: "Noa",
  role_title: "Social Super Agent",
  department_id: "social",
  executor_uri: "social://publisher",
  status: "active",
  hire_phase: "ready",
  outcome_owner: true,
  leads_department_id: "social",
  repo: null,
};

describe("the snapshot carries ownership to the surface", () => {
  it("keeps outcome_owner and the led department on the team card", () => {
    const [card] = teamFromAgents([SOCIAL_ROW]);
    assert.equal(card.outcome_owner, true);
    assert.equal(card.leads_department_id, "social");
    assert.equal(card.hired, true);
    assert.equal(card.repo, null, "Social is hired with no repository");
  });

  it("refuses to report a led department for a specialist", () => {
    // Defence in depth for the table's own CHECK: a row that somehow carries
    // leads_department_id without the flag must not read as a lead.
    const [card] = teamFromAgents([
      { ...SOCIAL_ROW, outcome_owner: false },
    ]);
    assert.equal(card.outcome_owner, false);
    assert.equal(card.leads_department_id, null);
  });
});

describe("Super Agents names the hired lead before any objective exists", () => {
  const team = teamFromAgents([SOCIAL_ROW]);

  it("finds them on the roster, not only on an objective", () => {
    const lead = leadPersonFromTeam(team, "social");
    assert.equal(lead?.agent_id, "agent-social");
    assert.equal(lead?.display_name, "Noa");
    assert.equal(lead?.role_title, "Social Super Agent");
  });

  it("gives them a card with zero objectives in the workspace", () => {
    const cards = buildSuperAgents({ objectives: [], judgment: EMPTY_JUDGMENT, team });
    assert.equal(cards.length, 1);
    assert.equal(cards[0].uri, "super-agent://social");
    assert.equal(cards[0].leadStaffed, true);
    assert.match(cards[0].name, /^Noa · /);
  });

  it("says the user owns nothing rather than implying work", () => {
    const [card] = buildSuperAgents({ objectives: [], judgment: EMPTY_JUDGMENT, team });
    assert.equal(card.owned, 0);
    assert.equal(card.open, 0);
    assert.equal(card.needsYou, 0);
    assert.equal(card.doing, NOT_MANAGING);
    assert.equal(card.lastPassAt, null);
  });

  it("does not mint a card for a department nobody leads", () => {
    // The eighteen-department roster must not come back through this door.
    const specialist = teamFromAgents([
      { ...SOCIAL_ROW, id: "a2", outcome_owner: false, leads_department_id: null },
    ]);
    assert.deepEqual(
      buildSuperAgents({ objectives: [], judgment: EMPTY_JUDGMENT, team: specialist }),
      [],
    );
    assert.deepEqual(buildSuperAgents({ objectives: [], judgment: EMPTY_JUDGMENT, team: [] }), []);
  });

  it("does not mint a card for an unhired row", () => {
    const archived = teamFromAgents([{ ...SOCIAL_ROW, status: "archived" }]);
    assert.deepEqual(
      buildSuperAgents({ objectives: [], judgment: EMPTY_JUDGMENT, team: archived }),
      [],
    );
  });
});

describe("one lead, one card", () => {
  const team = teamFromAgents([SOCIAL_ROW]);

  it("does not duplicate the department once an objective exists", () => {
    const objectives = [{
      id: "o1",
      status: "executing",
      owner_super_agent: "super-agent://social",
      plan: [],
    }];
    const cards = buildSuperAgents({ objectives, judgment: EMPTY_JUDGMENT, team });
    assert.equal(cards.length, 1);
    assert.equal(cards[0].owned, 1);
    assert.equal(cards[0].lead?.agent_id, "agent-social");
  });

  it("names them on an objective created before the user was hired", () => {
    // owner_agent_id was never stamped on this row; the roster still knows.
    const objectives = [{
      id: "o1",
      status: "executing",
      owner_super_agent: "super-agent://social",
      owner_agent_id: null,
      plan: [],
    }];
    const [card] = buildSuperAgents({ objectives, judgment: EMPTY_JUDGMENT, team });
    assert.equal(card.leadStaffed, true);
    assert.equal(card.lead?.display_name, "Noa");
  });

  it("leaves another department's objectives to that department", () => {
    const objectives = [{
      id: "o1",
      status: "executing",
      owner_super_agent: "super-agent://engineering",
      plan: [],
    }];
    const cards = buildSuperAgents({ objectives, judgment: EMPTY_JUDGMENT, team });
    const social = cards.find((c) => c.uri === "super-agent://social");
    const eng = cards.find((c) => c.uri === "super-agent://engineering");
    assert.equal(social.owned, 0, "the lead must not borrow engineering's outcome");
    assert.equal(eng.owned, 1);
    assert.equal(eng.leadStaffed, false);
  });
});
