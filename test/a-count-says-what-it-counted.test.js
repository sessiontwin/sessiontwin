/**
 * A COUNT SAYS WHAT IT COUNTED — THE-COMPANY.md §38.
 *
 * Measured in production on 2026-08-11, in ONE payload:
 *
 *     "policies": []
 *     "memory":   []
 *     "brain": { "knowledge": { "fact": 4, "observation": 2, "objective": 1, "policy": 1 } }
 *
 * The Policies screen said the company had no rules. The Brain, in the same
 * response, counted one policy. Every previous instance of this shape was one
 * reader drifting from another — a brief that said "Organization is idle." while
 * `stats.running` disagreed, an employee card reading a status column while the
 * mission card read the lease, hours graded by whichever row came back last.
 *
 * THIS ONE WAS NOT A DISAGREEMENT, AND THAT IS WHY IT IS WORTH A FILE.
 *
 * Both numbers were correct about different things:
 *
 *   `policies` counted `Policy` ROWS the founder wrote. The user has never written
 *     one, so `[]` was true.
 *   `brain.knowledge.policy` counted typed beliefs of KIND `policy`, of which
 *     there was exactly one: `RECOVERY_POLICY`, a constant in `super-agent.js`.
 *     It is a rule the company genuinely operates by. It is in no table, and no
 *     founder typed it. `1` was true.
 *   `memory` counted rows folded from ANSWERED APPROVALS. None were answered,
 *     so `[]` was true — while `brain.knowledge.fact: 4` counted beliefs DERIVED
 *     from live rows and stored nowhere (`DERIVED_KINDS`). "The company has
 *     learned nothing" and "the Brain knows four facts" are both true at once.
 *
 * Two numbers with the same name and different meanings is the defect, whichever
 * number is right. So the fix is that the payload SAYS SO: `knowledge_counted`
 * states, per kind, what was counted and where each belief came from.
 *
 * AND UNDERNEATH IT, A REAL ONE. `readCompanyModel` never read `Policy` rows at
 * all. `brain.knowledge.policy` was pinned at 1 for every workspace forever —
 * measured before the fix: a workspace with THREE founder rules on the Policies
 * screen still reported `policy: 1`. The Brain was not disagreeing with the
 * Policies screen, it was blind to it, and blind and disagrees print the same
 * digit. `the brain reads the founder's rules` below is that fix.
 *
 * The third place, checked because the audit asked: `brain.attention` reports
 * `founder_decisions: 0` beside a `brain.decisions` array of length 1. Same
 * shape, same answer — Approval rows a human answered versus Deliberation rows
 * the Brain wrote. Not a contradiction; a collision of nouns.
 *
 * NEGATIVE CONTROLS, RUN RATHER THAN ASSERTED. Recorded in the lane report.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";

import { buildOSSnapshot } from "../base44/shared/os-brief.js";
import {
  readCompanyModel,
  brainView,
  belief,
  BELIEF_ORIGINS,
} from "../base44/shared/company-brain.js";

const WORKSPACE = { id: "ws1", name: "SessionTwin", owner_email: "f@x.com", cli_token_hash: "h" };

/** The founder's live workspace, as measured: no policies, no beliefs, nothing answered. */
function snapshotOf({ policies = [], beliefs = [], approvals = [], objectives = [], deliberations = [] } = {}) {
  return buildOSSnapshot({
    workspace: WORKSPACE,
    missions: [],
    approvals,
    verdicts: [],
    stepsByMission: {},
    agents: [],
    environments: [],
    objectives,
    plans: [],
    beliefs,
    policies,
    deliberations,
  });
}

const OPEN_OBJECTIVE = { id: "o1", statement: "Ship the thing", status: "active", target: "it ships", workspace_id: "ws1" };

describe("the payload the audit measured", () => {
  it("still reports both numbers, because both were true", () => {
    const s = snapshotOf({ objectives: [OPEN_OBJECTIVE] });
    assert.deepEqual(s.policies, [], "the founder has written no rules");
    assert.deepEqual(s.memory, [], "no approval has been answered");
    assert.equal(s.brain.knowledge.policy, 1, "one rule that is code, not data");
    assert.ok(s.brain.knowledge.fact >= 4, "facts derived from live rows, stored nowhere");
  });

  it("and now says which is which, in the same payload", () => {
    const s = snapshotOf({ objectives: [OPEN_OBJECTIVE] });
    const p = s.brain.knowledge_counted.policy;

    // The distinguishing observable: the one policy is a constant, not a row.
    assert.equal(p.count, 1);
    assert.equal(p.builtin, 1, "it is code");
    assert.equal(p.live_rows, 0, "no founder row produced it");
    assert.equal(p.founder_policy_rows, 0, "and the founder's list is empty, as the screen says");
    assert.match(p.counts_not, /snapshot\.policies/, "it names the list it must not be confused with");
  });

  it("the facts the Brain knows are derived, which is why memory can be empty", () => {
    const s = snapshotOf({ objectives: [OPEN_OBJECTIVE] });
    const f = s.brain.knowledge_counted.fact;
    assert.equal(f.belief_row, 0, "nothing was persisted");
    assert.equal(f.count, f.live_rows, "every fact was read off a live row this load");
  });
});

describe("the brain reads the founder's rules", () => {
  it("counts them — it could not, before", () => {
    const s = snapshotOf({
      policies: [
        { id: "p1", kind: "spend_cap", status: "active" },
        { id: "p2", kind: "require_approval", status: "active" },
      ],
    });
    // Before the fix this was 1 for any number of policies, forever.
    assert.equal(s.brain.knowledge_counted.policy.live_rows, 2, "the founder's two rules are read");
    assert.equal(s.brain.knowledge_counted.policy.founder_policy_rows, 2);
  });

  it("cites the actual row, so a caller can ask which rule", () => {
    const model = readCompanyModel({
      snapshot: { objectives: [], agents: [], environments: [], missions: [], judgment: { items: [] }, memory: [] },
      workspace: WORKSPACE,
      policies: [{ id: "p1", kind: "spend_cap", status: "active" }],
    });
    const fromRow = model.by_kind.policy.filter((b) => b.origin === "live_rows");
    assert.equal(fromRow.length, 1);
    assert.deepEqual(fromRow[0].citations, [{ type: "policy", id: "p1", kind: "spend_cap" }]);
  });

  it("does not count a retired rule as one the company operates by", () => {
    const s = snapshotOf({
      policies: [
        { id: "p1", kind: "spend_cap", status: "active" },
        { id: "p2", kind: "spend_cap", status: "retired" },
      ],
    });
    const p = s.brain.knowledge_counted.policy;
    assert.equal(p.live_rows, 1, "the retired rule governs nothing");
    assert.equal(p.founder_policy_rows, 2, "but the payload still admits both rows exist");
    assert.equal(p.founder_policy_rows_active, 1);
  });

  it("CONTROL: with no rules at all the count is the constant alone", () => {
    // A test that only ever sees the same number cannot tell a reader that works
    // from one that is still hardcoded.
    const none = snapshotOf().brain.knowledge_counted.policy;
    const three = snapshotOf({
      policies: [
        { id: "a", status: "active" }, { id: "b", status: "active" }, { id: "c", status: "active" },
      ],
    }).brain.knowledge_counted.policy;
    assert.equal(none.count, 1);
    assert.equal(three.count, 4, "the number moves with the rows — it did not, before");
  });
});

describe("the brain's decisions are not the founder's", () => {
  it("names both, so one row beside zero decisions reads as what it is", () => {
    const s = snapshotOf({
      objectives: [OPEN_OBJECTIVE],
      deliberations: [{ objective_id: "o1", decision: "proceed", why: "because" }],
    });
    assert.equal(s.brain.decisions.length, 1, "the Brain reasoned once");
    assert.equal(s.brain.attention.founder_decisions, 0, "the founder answered nothing");
    assert.equal(s.brain.decisions_counted.count, 1);
    assert.match(s.brain.decisions_counted.counts_not, /attention\.founder_decisions/);
    assert.match(s.brain.attention.counts.counts_not, /decisions_counted/);
  });

  it("and attention stays UNKNOWN rather than inventing a ratio", () => {
    const s = snapshotOf({ objectives: [OPEN_OBJECTIVE] });
    assert.equal(s.brain.attention.known, false);
    assert.equal(s.brain.attention.value, null, "no denominator, no number");
    assert.equal(s.brain.attention.objectives_achieved, 0);
  });
});

describe("every belief says where it came from", () => {
  it("a persisted row is not a live row", () => {
    const s = snapshotOf({
      beliefs: [{ id: "b1", kind: "learning", statement: "Retries help", citations: [{ type: "mission", id: "m1" }] }],
    });
    const l = s.brain.knowledge_counted.learning;
    assert.equal(l.belief_row, 1);
    assert.equal(l.live_rows, 0);
  });

  it("the origin buckets account for every belief, with none silently dropped", () => {
    const s = snapshotOf({
      objectives: [OPEN_OBJECTIVE],
      policies: [{ id: "p1", kind: "spend_cap", status: "active" }],
      beliefs: [{ id: "b1", kind: "learning", statement: "x", citations: [{ type: "mission", id: "m1" }] }],
    });
    for (const [kind, c] of Object.entries(s.brain.knowledge_counted)) {
      assert.equal(
        c.live_rows + c.belief_row + c.builtin + c.unknown,
        c.count,
        `${kind}: the buckets must sum to the count they explain`,
      );
      assert.equal(c.count, s.brain.knowledge[kind], `${kind}: the two blocks must agree`);
      assert.equal(typeof c.counts, "string");
      assert.ok(c.counts.length > 0, `${kind}: a count with an empty description names nothing`);
    }
  });

  it("an unstated origin is UNKNOWN, never folded into the largest bucket", () => {
    const b = belief("fact", "x", [{ type: "workspace", id: "w" }], { origin: "invented" });
    assert.equal(b.origin, null, "an unrecognised origin must not pass itself off as a real one");
  });

  /**
   * THE GUARD ON THE FIX ITSELF. `readCompanyModel` fills in `live_rows` for
   * every belief that did not declare an origin, which is true of all fourteen
   * push sites today and would be FALSE the moment someone adds a fifteenth
   * built from a constant — recreating the exact defect this file documents.
   *
   * A belief derived from code cites the file it came from (`source`), as
   * RECOVERY_POLICY does. That marker is the thing this asserts on.
   */
  it("a belief citing a source file must declare itself builtin", () => {
    const model = readCompanyModel({
      snapshot: { objectives: [], agents: [], environments: [], missions: [], judgment: { items: [] }, memory: [] },
      workspace: WORKSPACE,
      policies: [{ id: "p1", kind: "spend_cap", status: "active" }],
    });
    const mislabelled = model.beliefs
      .filter((b) => (b.citations || []).some((c) => c?.source))
      .filter((b) => b.origin !== "builtin")
      .map((b) => b.statement.slice(0, 60));
    assert.deepEqual(mislabelled, [], "a rule that is code must not be counted as a row");
  });

  it("and every belief carries one of the stated origins", () => {
    const model = readCompanyModel({
      snapshot: { objectives: [], agents: [], environments: [], missions: [], judgment: { items: [] }, memory: [] },
      workspace: WORKSPACE,
      policies: [{ id: "p1", status: "active" }],
      persisted: [{ id: "b1", kind: "learning", statement: "x", citations: [{ type: "mission", id: "m" }] }],
    });
    for (const b of model.beliefs) {
      assert.ok(BELIEF_ORIGINS.includes(b.origin), `${b.kind}: origin "${b.origin}" is not a stated origin`);
    }
  });
});

/**
 * THE STRUCTURAL RULE, applied to the whole payload rather than to the three
 * places the audit happened to look.
 *
 * NO TWO BLOCKS OF ONE SNAPSHOT MAY REPORT DIFFERENT COUNTS OF THE SAME THING
 * WITHOUT EACH NAMING WHAT IT COUNTED.
 *
 * The walk deliberately skips two things. Array ELEMENTS, because a per-row
 * field (`citations` on each of eighteen departments) is not a company-level
 * claim and collides with itself by construction. And any object carrying a
 * `counts` key, because that object is a descriptor: it has already said what it
 * counted, and its internal numbers are the explanation, not a competing claim.
 *
 * What is left is the set of company-level counts a founder reads as facts about
 * their company. When two of them share a noun and disagree, one of them must name
 * the other — so a reader landing on either can find the other and see why.
 */
describe("no two blocks count the same noun without saying what they counted", () => {
  const singular = (n) => (n.endsWith("ies") ? `${n.slice(0, -3)}y` : n.endsWith("s") ? n.slice(0, -1) : n);

  /**
   * Per-block provenance, not a company-level count.
   *
   * `citations` is "the rows THIS claim rests on" — it is scoped to its own
   * block by definition, so `vuh.regret.citations` and `brain.bottleneck.
   * citations` holding different numbers is not two readings of one fact. The
   * rule below is about nouns a founder reads as facts about their company.
   */
  const PER_BLOCK_FIELDS = new Set(["citations"]);

  function companyLevelCounts(payload) {
    const found = new Map();
    const add = (noun, path, n) => found.set(noun, [...(found.get(noun) || []), { path, n }]);
    (function walk(node, path) {
      if (!node || typeof node !== "object" || Array.isArray(node)) return;
      if ("counts" in node) return; // a descriptor: it already names what it counted
      for (const [k, v] of Object.entries(node)) {
        const p = path ? `${path}.${k}` : k;
        if (PER_BLOCK_FIELDS.has(k)) continue;
        if (Array.isArray(v)) add(singular(k), p, v.length);
        else if (Number.isInteger(v)) add(singular(k), p, v);
        else walk(v, p);
      }
    })(payload, "");
    return found;
  }

  const at = (root, path) => path.split(".").reduce((n, k) => (n == null ? n : n[k]), root);

  /**
   * The descriptor that BELONGS to a count, found by position rather than by
   * reading prose.
   *
   * The first draft of this test scanned every object carrying a `counts` key
   * and asked whether the noun appeared anywhere in the joined text. It passed
   * against a payload with the descriptors deleted: eighteen department cards
   * each carry a `counts` OBJECT, and the Legal department's prose contains the
   * word "policy". The rule was satisfied by a coincidence in an unrelated card
   * — green against unfixed source, which is worth more as a comment than the
   * test was as a test.
   *
   * So a descriptor is now the `_counted` sibling of the count it explains
   * (`brain.knowledge.policy` → `brain.knowledge_counted.policy`) and must carry
   * a STRING `counts`. Position cannot be satisfied by coincidence.
   */
  function descriptorFor(payload, path) {
    const parts = path.split(".");
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const probe = [...parts.slice(0, i), `${parts[i]}_counted`, ...parts.slice(i + 1)].join(".");
      const node = at(payload, probe);
      if (node && typeof node.counts === "string") return { path: probe, node };
    }
    return null;
  }

  const rich = () => snapshotOf({
    objectives: [OPEN_OBJECTIVE],
    policies: [{ id: "p1", kind: "spend_cap", status: "active" }],
    deliberations: [{ objective_id: "o1", decision: "proceed", why: "because" }],
    beliefs: [{ id: "b1", kind: "learning", statement: "x", citations: [{ type: "mission", id: "m1" }] }],
  });

  it("the walk finds the collision the audit found — it is not looking at nothing", () => {
    // If this goes quiet the rule below is vacuous and proves nothing.
    const sites = companyLevelCounts(rich()).get("policy") || [];
    const paths = sites.map((s) => s.path);
    assert.ok(paths.includes("policies"), `expected the Policies list among ${paths.join(", ")}`);
    assert.ok(paths.includes("brain.knowledge.policy"), `expected the Brain's count among ${paths.join(", ")}`);
    assert.ok(new Set(sites.map((s) => s.n)).size > 1, "the two numbers still differ, as in production");
  });

  it("and every colliding noun is named by the descriptor that belongs to it", () => {
    const payload = rich();
    const unexplained = [];

    for (const [noun, sites] of companyLevelCounts(payload)) {
      if (sites.length < 2) continue;
      if (new Set(sites.map((s) => s.n)).size === 1) continue; // same number: no confusion to answer

      // At least one side must carry its own descriptor, and that descriptor
      // must name the OTHER side — so a reader landing on either can find it.
      const explained = sites.some((site) => {
        const d = descriptorFor(payload, site.path);
        if (!d || !d.node.counts.trim()) return false;
        const others = sites.filter((o) => o.path !== site.path);
        return others.every((o) => String(d.node.counts_not || "").includes(o.path.split(".").pop()));
      });

      if (!explained) unexplained.push(`${noun}: ${sites.map((s) => `${s.path}=${s.n}`).join(" vs ")}`);
    }
    assert.deepEqual(unexplained, [], "a count that shares a noun with another must say what it counted");
  });

  it("the two policy readings each name their own rows", () => {
    const payload = rich();
    const p = payload.brain.knowledge_counted.policy;
    // The Brain's side names the founder's list and its own extra.
    assert.equal(p.founder_policy_rows, payload.policies.length, "it read the same array the screen renders");
    assert.equal(p.count, p.founder_policy_rows_active + p.builtin, "and accounts for the difference");
  });
});
