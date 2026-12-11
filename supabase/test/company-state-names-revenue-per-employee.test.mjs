/**
 * THE COMPANY STATE NAMES THE REVENUE, PER EMPLOYEE, AND SAYS "unknown" WHERE
 * IT DID NOT READ.
 *
 * The founder's goal (docs/loop/PROMPT.md §0.5) is employees who bring in
 * money and report it to them. `company_state` is the one object the Brief
 * reads, so this is where what the Sales employee did — contacted, replied,
 * won, revenue — and the progress toward their objective appear.
 *
 * `composeCompanyState` builds `revenue` from `os.sales`, the Brief's view of
 * the sales tables. The `os.sales` bodies below are written in the shape
 * `salesSummaryForOs` returns on sessiontwin branch `rev/sales-w2-w2-sales-edge`
 * (`_shared/sales-edge.ts`, "the Brief's view: os.sales"), which is not on
 * `main`: so they are hand-typed, and that is said here rather than hidden.
 * The team cards are not hand-typed: they come from `buildOsBriefSnapshot`,
 * the way workspace/index.ts builds them.
 *
 * §38: an unread or malformed `os.sales` is `{state: "unknown", reason:
 * "sales_unreadable"}` — never zeros, never []. `objective_progress: null`
 * means no sales objective exists; it is never how "unknown" is spelled.
 *
 * What this does NOT prove: that the handler reads the right rows, that the
 * edge attributes a win to the right employee, or that the Brief renders this.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHARED = join(HERE, "..", "functions", "_shared");
const MODULE = join(SHARED, "company-state.ts");
const load = (name) => import(pathToFileURL(join(SHARED, name)).href);

const NOW = Date.parse("2026-10-13T09:00:00.000Z");
const ago = (s) => new Date(NOW - s * 1000).toISOString();

const UNREADABLE = Object.freeze({ state: "unknown", reason: "sales_unreadable" });

function agentsOf(prefix) {
  return [
    { id: `${prefix}-sales`, display_name: "Maya", status: "active", hire_phase: "ready", created_at: ago(86400), updated_at: ago(86400) },
    { id: `${prefix}-eng`, display_name: "Omer", status: "active", hire_phase: "ready", created_at: ago(86400), updated_at: ago(86400) },
  ];
}

/** A known `os.sales`, in salesSummaryForOs's shape. */
function salesKnown(prefix, over = {}) {
  return {
    state: "known",
    objective: {
      id: `${prefix}-obj`,
      statement: "Get 5 paying customers",
      status: "active",
      owner_agent_id: `${prefix}-sales`,
      target_count: 5,
      won: 2,
      progress: "2 of 5",
    },
    employees: [
      {
        agent_id: `${prefix}-sales`,
        display_name: "Maya",
        contacted: 7,
        replied: 3,
        won: 2,
        revenue: [{ currency: "ILS", amount_cents: 120000 }],
      },
    ],
    unattributed: { contacted: 0, won: 0, revenue: [] },
    totals: { leads: 9, contacted: 7, replied: 3, won: 2, unsubscribed: 1, revenue: [{ currency: "ILS", amount_cents: 120000 }] },
    awaiting_approval: 0,
    ...over,
  };
}

/** The `os` body's team half, as workspace/index.ts builds it, plus `sales`. */
async function osBody(prefix, sales, { omitSales = false, dataLimits = null } = {}) {
  const { buildOsBriefSnapshot, OS_BRIEF_CAPS } = await load("os-brief-edge.ts");
  const agents = agentsOf(prefix);
  const snap = buildOsBriefSnapshot({ caps: { ...OS_BRIEF_CAPS }, agents, missions: [], probes: { agents: agents.length, missions: 0 } });
  return JSON.parse(JSON.stringify({
    ok: true,
    workspace_id: `ws-${prefix}`,
    team: snap.team,
    agents,
    missions: [],
    headcount: snap.headcount,
    headcount_source: snap.headcount_source,
    objectives: [],
    judgment: { items: [] },
    environments: [],
    data_limits: dataLimits ?? snap.data_limits ?? {},
    ...(omitSales ? {} : { sales }),
  }));
}

async function compose(os, prefix = "a") {
  const m = await import(pathToFileURL(MODULE).href);
  return m.composeCompanyState({
    workspace: { id: `ws-${prefix}`, plan: "free", runs_used: 0, runs_limit: 3, runs_month_key: "2026-10" },
    os,
    health: null,
    nowMs: NOW,
    since: null,
    seatArming: null,
  });
}

function leaves(v, path = "", out = []) {
  if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) leaves(x, path ? `${path}.${k}` : k, out);
  } else out.push([path, v]);
  return out;
}

const cardOf = (c, id) => c.people.employees.find((e) => e.id === id);

/* ── the tests ──────────────────────────────────────────────────────────── */

describe("a known sales body composes the exact numbers", () => {
  it("revenue is per employee, with the objective's progress, from os.sales", async () => {
    const c = await compose(await osBody("a", salesKnown("a")));
    assert.deepEqual(c.revenue, {
      per_employee: [
        { agent_id: "a-sales", display_name: "Maya", contacted: 7, replied: 3, won: 2, revenue: [{ currency: "ILS", amount_cents: 120000 }] },
      ],
      objective_progress: { objective_id: "a-obj", statement: "Get 5 paying customers", target_count: 5, won: 2, remaining: 3 },
      truncated: false,
      source: "sales",
    });
  });

  it("each employee's card carries its sales counts, matched by agent_id", async () => {
    const c = await compose(await osBody("a", salesKnown("a")));
    assert.deepEqual(cardOf(c, "a-sales").sales, { contacted: 7, replied: 3, won: 2, revenue: [{ currency: "ILS", amount_cents: 120000 }] });
    /* The read was complete and named no row for them: that is a measured nothing. */
    assert.deepEqual(cardOf(c, "a-eng").sales, { contacted: 0, replied: 0, won: 0, revenue: [] });
  });

  it("an objective with no target reads unknown progress, not 0 of 0", async () => {
    const sales = salesKnown("a");
    sales.objective.target_count = null;
    sales.objective.progress = null;
    const c = await compose(await osBody("a", sales));
    assert.equal(c.revenue.objective_progress.state, "unknown");
    assert.equal(typeof c.revenue.objective_progress.reason, "string");
    assert.ok(!("won" in c.revenue.objective_progress));
  });

  it("no sales objective is null — none exists — and never unknown", async () => {
    const c = await compose(await osBody("a", salesKnown("a", { objective: null })));
    assert.equal(c.revenue.objective_progress, null);
    assert.equal(c.revenue.per_employee.length, 1);
  });

  it("an objective nobody read is unknown, not null", async () => {
    const sales = salesKnown("a");
    delete sales.objective;
    const c = await compose(await osBody("a", sales));
    assert.equal(c.revenue.objective_progress.state, "unknown");
  });

  it("a cut read says truncated, its progress is unknown, and an unlisted card is unknown", async () => {
    const c = await compose(await osBody("a", salesKnown("a", { truncated: true })));
    assert.equal(c.revenue.truncated, true);
    assert.equal(c.revenue.objective_progress.state, "unknown");
    assert.equal(cardOf(c, "a-eng").sales.state, "unknown");
    assert.equal(cardOf(c, "a-sales").sales.won, 2);
  });
});

describe("every unreadable form is unknown", () => {
  const bad = [
    ["os.sales absent", null, { omitSales: true }],
    ["null", null],
    ["the string 'unknown'", "unknown"],
    ["a number", 0],
    ["an array", []],
    ["true", true],
    ["the edge's own unknown", { state: "unknown", reason: "leads_read_failed", error: "The leads could not be read." }],
    ["a state that is not 'known'", { ...salesKnown("a"), state: "partial" }],
    ["known with no employees list", (() => { const s = salesKnown("a"); delete s.employees; return s; })()],
    ["employees that is not a list", salesKnown("a", { employees: { "a-sales": 1 } })],
    ["a row with no agent_id", salesKnown("a", { employees: [{ ...salesKnown("a").employees[0], agent_id: "" }] })],
    ["a row with a count that is not a count", salesKnown("a", { employees: [{ ...salesKnown("a").employees[0], contacted: "7" }] })],
    ["a negative count", salesKnown("a", { employees: [{ ...salesKnown("a").employees[0], replied: -1 }] })],
    ["a fractional count", salesKnown("a", { employees: [{ ...salesKnown("a").employees[0], won: 1.5 }] })],
    ["revenue that is not a list", salesKnown("a", { employees: [{ ...salesKnown("a").employees[0], revenue: 120000 }] })],
    ["a currency that is not a code", salesKnown("a", { employees: [{ ...salesKnown("a").employees[0], revenue: [{ currency: "shekel", amount_cents: 1 }] }] })],
    ["an amount that is not whole cents", salesKnown("a", { employees: [{ ...salesKnown("a").employees[0], revenue: [{ currency: "ILS", amount_cents: 12.5 }] }] })],
    ["the same employee twice", salesKnown("a", { employees: [salesKnown("a").employees[0], salesKnown("a").employees[0]] })],
  ];
  for (const [label, sales, opts] of bad) {
    it(`${label} → {state: unknown, reason: sales_unreadable}`, async () => {
      const c = await compose(await osBody("a", sales, opts || {}));
      assert.deepEqual(c.revenue, UNREADABLE);
      const zeros = leaves(c.revenue).filter(([, v]) => v === 0);
      assert.deepEqual(zeros, [], "an unread sales body composes no 0");
      /* No card claims a count nobody read. */
      for (const e of c.people.employees) assert.ok(!("sales" in e), `card ${e.id} carries sales from an unread body`);
    });
  }
});

describe("two currencies stay separate", () => {
  it("ILS and USD are two entries, never one total", async () => {
    const row = {
      agent_id: "a-sales", display_name: "Maya", contacted: 4, replied: 2, won: 2,
      revenue: [{ currency: "USD", amount_cents: 9900 }, { currency: "ILS", amount_cents: 50000 }],
    };
    const c = await compose(await osBody("a", salesKnown("a", { employees: [row] })));
    assert.deepEqual(c.revenue.per_employee[0].revenue, [
      { currency: "ILS", amount_cents: 50000 },
      { currency: "USD", amount_cents: 9900 },
    ]);
    assert.ok(!leaves(c.revenue).some(([, v]) => v === 59900), "two currencies were added together");
    assert.deepEqual(cardOf(c, "a-sales").sales.revenue, c.revenue.per_employee[0].revenue);
  });

  it("the same currency, listed twice, is one entry", async () => {
    const row = {
      agent_id: "a-sales", display_name: "Maya", contacted: 4, replied: 2, won: 2,
      revenue: [{ currency: "ILS", amount_cents: 100 }, { currency: "ILS", amount_cents: 250 }],
    };
    const c = await compose(await osBody("a", salesKnown("a", { employees: [row] })));
    assert.deepEqual(c.revenue.per_employee[0].revenue, [{ currency: "ILS", amount_cents: 350 }]);
  });
});

describe("progress toward the objective", () => {
  it("2 won against a target of 5 reads remaining 3", async () => {
    const c = await compose(await osBody("a", salesKnown("a")));
    assert.equal(c.revenue.objective_progress.won, 2);
    assert.equal(c.revenue.objective_progress.target_count, 5);
    assert.equal(c.revenue.objective_progress.remaining, 3);
  });

  it("past the target, remaining is 0 — never negative", async () => {
    const sales = salesKnown("a");
    sales.employees[0] = { ...sales.employees[0], contacted: 9, won: 6 };
    sales.objective.won = 6;
    const c = await compose(await osBody("a", sales));
    assert.equal(c.revenue.objective_progress.won, 6);
    assert.equal(c.revenue.objective_progress.remaining, 0);
  });

  it("only the objective's owner's wins count toward it", async () => {
    const sales = salesKnown("a");
    sales.employees.push({ agent_id: "a-eng", display_name: "Omer", contacted: 3, replied: 1, won: 1, revenue: [{ currency: "ILS", amount_cents: 500 }] });
    const c = await compose(await osBody("a", sales));
    assert.equal(c.revenue.objective_progress.won, 2);
    assert.equal(c.revenue.objective_progress.remaining, 3);
  });
});

describe("'won' cannot exceed the rows given", () => {
  it("an objective claiming more wins than its rows hold is unknown, never the claimed number", async () => {
    const sales = salesKnown("a");
    sales.objective.won = 9;
    sales.objective.progress = "9 of 5";
    const c = await compose(await osBody("a", sales));
    assert.equal(c.revenue.objective_progress.state, "unknown");
    assert.ok(!leaves(c.revenue).some(([, v]) => v === 9), "the claimed 9 reached the company state");
  });

  it("an employee row with more wins than leads contacted is unreadable", async () => {
    const sales = salesKnown("a");
    sales.employees[0] = { ...sales.employees[0], contacted: 1, won: 2 };
    const c = await compose(await osBody("a", sales));
    assert.deepEqual(c.revenue, UNREADABLE);
  });

  it("an employee row with more replies than leads contacted is unreadable", async () => {
    const sales = salesKnown("a");
    sales.employees[0] = { ...sales.employees[0], contacted: 2, replied: 3 };
    const c = await compose(await osBody("a", sales));
    assert.deepEqual(c.revenue, UNREADABLE);
  });
});

describe("one company's revenue never reaches another's state", () => {
  it("B's state built from B's os body carries no A agent ids", async () => {
    const a = await compose(await osBody("a", salesKnown("a")), "a");
    const bSales = salesKnown("b", {
      employees: [{ agent_id: "b-sales", display_name: "Maya", contacted: 1, replied: 0, won: 0, revenue: [] }],
    });
    bSales.objective.won = 0;
    const b = await compose(await osBody("b", bSales), "b");
    assert.deepEqual(a.revenue.per_employee.map((r) => r.agent_id), ["a-sales"]);
    assert.deepEqual(b.revenue.per_employee.map((r) => r.agent_id), ["b-sales"]);
    const text = JSON.stringify(b);
    for (const id of ["a-sales", "a-eng", "a-obj", "ws-a"]) assert.ok(!text.includes(id), `B's state names A's ${id}`);
    assert.equal(b.revenue.objective_progress.objective_id, "b-obj");
    assert.equal(b.revenue.objective_progress.won, 0);
  });
});
