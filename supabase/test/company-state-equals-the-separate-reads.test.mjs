/**
 * THE ONE READ EQUALS THE SEPARATE READS, FIELD FOR FIELD — Company OS
 * stage 3's gate (docs/loop/COMPANY-OS-PLAN.md).
 *
 * `company_state` answers "what is my company doing" in one shape. That
 * answer is only worth having if it cannot drift from the screens it
 * summarises, so this file drives the REAL handlers (workspace and billing,
 * under Deno, through test/harness/supabase-plane/company-state-probe.mjs) on
 * one seeded plane and holds every section against the separate read that
 * owns it:
 *
 *   objectives            ← `os` objectives
 *   people.employees      ← `os` team (plus the derived state)
 *   needs_you.items       ← the `brief` call's judgment items
 *   money.runs / plan     ← billing `status` usage / plan, and its
 *                           employee_seats when per-employee billing is armed
 *   machines              ← the `connection_health` body; the heartbeat ←
 *                           `worker_pulse`
 *   every `os` key        ← the `os` call, but for the two server-clock
 *                           fields (management.age_ms, the window's since)
 *
 * And the boundary: another company's owner naming this one gets 403 and none
 * of this company's ids or addresses; a member reads it; neither machine
 * credential does; a cursor that is not one is refused by name; and a read
 * that failed is "unknown" in its section, never a zero.
 *
 * Red on a main that has no `company_state` action: the probe still completes
 * (every call is answered), and the handler's `unknown action` 400 fails the
 * first assertion that reads a status.
 *
 * Deno absent is NOT_MEASURED, and it is a failure here, never a skip: a green
 * file that ran no handler would be a gate that proved nothing.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "company-state-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never a pass
}

const U = "unknown";
const ok = (row, label) => {
  assert.equal(row?.status, 200, `${label}: ${JSON.stringify(row?.body)?.slice(0, 400)}`);
  return row.body;
};
const company = (row, label) => {
  const body = ok(row, label);
  assert.ok(body.company && typeof body.company === "object", `${label}: no company object in the body`);
  return body.company;
};

/* The two server-clock fields, wherever the `os` body repeats them: the
 * management layer's age and the work window's start. Everything else is
 * held equal. */
const CLOCK_PATHS = [
  ["management", "age_ms"],
  ["brief", "management", "age_ms"],
  ["window", "since"],
  ["brief", "window", "since"],
  ["data_limits", "missions_window_since"],
];
function withoutClock(body) {
  const copy = structuredClone(body);
  for (const path of CLOCK_PATHS) {
    let at = copy;
    for (const k of path.slice(0, -1)) at = at?.[k];
    if (at && typeof at === "object") delete at[path.at(-1)];
  }
  return copy;
}

/** Every number under `value` — a section that went unread must hold none that is 0. */
function zeroPaths(value, path = "") {
  if (value === 0) return [path || "(root)"];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => zeroPaths(v, `${path}.${k}`));
}

const CHANGE_LISTS = ["objectives", "missions", "needs_you", "employees", "machines"];

describe("the handlers ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "NOT_MEASURED: deno is not installed — this file ran no handler and proved nothing");
    assert.ok(r && typeof r === "object", "the probe printed no result");
  });

  it("every separate read the comparison stands on answered 200", () => {
    for (const k of ["os", "brief", "connection_health", "worker_pulse", "billing"]) ok(r[k], k);
  });
});

describe("company A's owner: the one read, section by section, against the read that owns it", () => {
  it("is company_state.v1 for their own company", () => {
    const c = company(r.first, "first");
    assert.equal(c.schema, "company_state.v1");
    assert.equal(c.workspace_id, r.ids.wsA);
  });

  it("objectives are the os objectives — all three, the terminal one not live", () => {
    const c = company(r.first, "first");
    assert.deepEqual(c.objectives.items, r.os.body.objectives);
    assert.equal(c.objectives.count, 3);
    assert.equal(c.objectives.live, r.os.body.management.live_objectives);
    assert.equal(c.objectives.live, 2);
  });

  it("employees are the os team card for card, each with a state; the archived one is not hired", () => {
    const c = company(r.first, "first");
    const team = r.os.body.team;
    assert.ok(Array.isArray(team) && team.length === 3, JSON.stringify(team));
    assert.ok(Array.isArray(c.people.employees), JSON.stringify(c.people.employees));
    assert.deepEqual(c.people.employees.map(({ state: _s, ...card }) => card), team);
    const byId = Object.fromEntries(c.people.employees.map((e) => [e.id, e.state]));
    const [ada, grace, rex] = r.ids.agentsA;
    assert.deepEqual([byId[ada], byId[grace], byId[rex]], ["working", "waiting_on_you", "not_hired"]);
    assert.equal(c.people.headcount, r.os.body.headcount);
    assert.equal(c.people.headcount_source, r.os.body.headcount_source);
    assert.equal(c.people.owner_email, r.emails.ownerA);
    assert.deepEqual(c.people.members, [r.emails.ownerA, r.emails.memberA]);
  });

  it("Needs You is the brief's judgment items, deep-equal — the one open founder-blocking approval", () => {
    const c = company(r.first, "first");
    assert.deepEqual(c.needs_you.items, r.brief.body.brief.judgment.items);
    assert.equal(c.needs_you.count, 1);
    assert.equal(c.needs_you.items[0].approval_id, r.ids.approvalsA.open);
    assert.equal(c.needs_you.at_least, false);
  });

  it("money is billing status: runs deep-equal to usage, the plan its plan, one of three spent", () => {
    const c = company(r.first, "first");
    assert.deepEqual(c.money.runs, r.billing.body.usage);
    assert.equal(c.money.plan, r.billing.body.plan);
    assert.equal(c.money.plan, "free");
    assert.equal(c.money.runs_left, r.billing.body.usage.remaining);
    assert.equal(c.money.runs_left, 2);
    assert.equal("employee_seats" in r.billing.body, false, "seats armed in the unarmed arm");
    assert.deepEqual(c.money.seats, { per_employee_billing: false });
  });

  it("machines are the connection_health body, deep-equal, and the heartbeat is worker_pulse's", () => {
    const c = company(r.first, "first");
    assert.deepEqual(c.machines.connection_health, r.connection_health.body);
    assert.equal(typeof r.worker_pulse.body.last_heartbeat_at, "string");
    assert.equal(c.machines.last_heartbeat_at, r.worker_pulse.body.last_heartbeat_at);
    assert.deepEqual(c.machines.environments.map((e) => e.id).sort(), [...r.ids.environmentsA].sort());
  });

  it("every os key rides the body unchanged, but for the two server-clock fields", () => {
    const { company: _c, ...rest } = ok(r.first, "first");
    assert.deepEqual(Object.keys(rest).sort(), Object.keys(r.os.body).sort());
    assert.deepEqual(withoutClock(rest), withoutClock(r.os.body));
  });

  it("the clock strip is not hiding the body: removing a real field breaks equality", () => {
    const { company: _c, ...rest } = ok(r.first, "first");
    const planted = withoutClock(rest);
    delete planted.objectives;
    assert.notDeepEqual(planted, withoutClock(r.os.body));
  });
});

describe("what changed since their previous read", () => {
  it("the first read has no previous one — unknown, never an empty change list", () => {
    const c = company(r.first, "first");
    assert.equal(c.changes.state, U);
    assert.equal(c.changes.reason, "no_previous_read");
    assert.equal(typeof c.cursor, "string");
  });

  it("read again from the cursor: every list's changed is empty", () => {
    const c = company(r.second, "second");
    assert.equal(c.changes.since, company(r.first, "first").cursor);
    for (const k of CHANGE_LISTS) {
      assert.ok(Array.isArray(c.changes[k]?.changed), `${k}: ${JSON.stringify(c.changes[k])}`);
      assert.deepEqual(c.changes[k].changed, [], `${k} changed with nothing touched`);
    }
    /* The one residual the composer names: a Needs You item carries no
     * timestamp, so it is listed as undated (and the answer inexact), never
     * as unchanged. Nothing else may be undated on this seed. */
    for (const k of CHANGE_LISTS.filter((k) => k !== "needs_you")) {
      assert.deepEqual(c.changes[k].undated, [], `${k} undated`);
    }
    assert.equal(c.changes.exact, false);
  });

  it("after one mission moves, missions.changed is exactly that mission and nothing else changed", () => {
    const c = company(r.third, "third");
    assert.deepEqual(c.changes.missions.changed, [r.bumped.mission_id]);
    for (const k of CHANGE_LISTS.filter((k) => k !== "missions")) {
      assert.deepEqual(c.changes[k].changed, [], `${k} changed`);
    }
  });
});

describe("who may read it", () => {
  it("A's member reads A", () => {
    assert.equal(company(r.memberA, "memberA").workspace_id, r.ids.wsA);
  });

  it("B's owner naming A's workspace_id is refused 403", () => {
    assert.equal(r.ownerBNamingA.status, 403, JSON.stringify(r.ownerBNamingA.body));
    assert.equal(r.ownerBNamingA.body.company, undefined);
  });

  it("B's owner on their own company reads B", () => {
    const c = company(r.ownerBOwn, "ownerBOwn");
    assert.equal(c.workspace_id, r.ids.wsB);
    assert.equal(c.needs_you.count, 1);
  });

  it("none of A's ids or addresses appear anywhere in B's bodies, or a stranger's", () => {
    const secrets = [
      r.ids.wsA, ...r.ids.objectivesA, ...r.ids.agentsA,
      ...Object.values(r.ids.missionsA), ...Object.values(r.ids.approvalsA), ...r.ids.environmentsA,
      r.emails.ownerA, r.emails.memberA,
    ];
    assert.equal(secrets.length, 17);
    for (const k of ["ownerBNamingA", "ownerBOwn", "stranger", "strangerNamingA"]) {
      const text = JSON.stringify(r[k].body);
      for (const s of secrets) {
        assert.ok(!text.includes(s), `${k} carries A's ${s}`);
      }
    }
  });

  it("a stranger reads nothing", () => {
    for (const k of ["stranger", "strangerNamingA"]) {
      assert.notEqual(r[k].status, 200, JSON.stringify(r[k].body));
      assert.equal(r[k].body.company, undefined);
    }
  });

  it("A's CLI token and A's service token are refused by principal, with nothing of the company", () => {
    for (const k of ["cliTokenA", "serviceTokenA"]) {
      assert.equal(r[k].status, 403, JSON.stringify(r[k].body));
      assert.equal(r[k].body.reason, "browser_member_required");
      assert.deepEqual(Object.keys(r[k].body).sort(), ["error", "reason"]);
    }
  });

  it("a since that is no cursor is refused 400 by name", () => {
    assert.equal(r.garbageSince.status, 400, JSON.stringify(r.garbageSince.body));
    assert.equal(r.garbageSince.body.reason, "company_state_cursor_invalid");
    assert.equal(r.garbageSince.body.company, undefined);
  });
});

describe("the plans", () => {
  it("a founder-plan company: runs equal billing's usage, unlimited, nothing counted as zero left", () => {
    const c = company(r.founderPlan.company_state, "founderPlan");
    const b = ok(r.founderPlan.billing, "founderPlan.billing");
    assert.deepEqual(c.money.runs, b.usage);
    assert.equal(c.money.plan, b.plan);
    assert.equal(c.money.plan, "founder");
    assert.equal(c.money.runs_left, "unlimited");
  });

  it("per-employee billing armed: included, active and seats equal billing's employee_seats; what Stripe holds is unknown", () => {
    const c = company(r.seatsArmed.company_state, "seatsArmed");
    const b = ok(r.seatsArmed.billing, "seatsArmed.billing");
    assert.ok(b.employee_seats, "billing did not arm seats — the arm proves nothing");
    assert.equal(c.money.seats.per_employee_billing, true);
    for (const k of ["included", "active", "seats"]) assert.equal(c.money.seats[k], b.employee_seats[k], k);
    assert.equal(c.money.seats.active, 3, "the archived employee was counted, or a live one was not");
    assert.deepEqual(c.money.runs, b.usage);
    assert.equal(c.money.seats.billed_quantity, U);
  });
});

describe("a read that failed is unknown in its section, never a zero", () => {
  const fault = (k) => {
    const row = r.faults[k];
    assert.ok(row.fired.some((f) => f.fired > 0), `${k}: the fault never fired — this arm proves nothing`);
    return company(row, `fault ${k}`);
  };

  it("environments unread everywhere: machines unknown, and its change list unknown", () => {
    const c = fault("environments");
    assert.equal(c.machines.state, U);
    assert.equal(c.changes.machines.state, U);
    assert.deepEqual(zeroPaths(c.machines), []);
  });

  it("environments unread by os alone: the heartbeat is unknown, not 0 and not a time", () => {
    const c = fault("environments_os_only");
    assert.equal(c.machines.environments.state, U);
    assert.equal(c.machines.last_heartbeat_at, U);
    assert.equal(c.machines.last_heartbeat_age_s, U);
    const { connection_health: _h, ...mine } = c.machines;
    assert.deepEqual(zeroPaths(mine), []);
  });

  it("agents unread: employees and headcount unknown, and the employees change list unknown", () => {
    const c = fault("agents");
    assert.equal(c.people.employees.state, U);
    assert.equal(c.people.headcount, U);
    assert.equal(c.people.headcount_source, U);
    assert.equal(c.changes.employees.state, U);
    assert.deepEqual(zeroPaths(c.people), []);
  });

  it("agents unread with seats armed: the active count and the seats are unknown, never 0", () => {
    const c = fault("agents_seats_armed");
    assert.equal(c.money.seats.per_employee_billing, true);
    assert.equal(c.money.seats.active, U);
    assert.equal(c.money.seats.seats, U);
  });

  it("approvals unread: Needs You unknown, its change list unknown, and the employee it waits on is unknown, not idle", () => {
    const c = fault("approvals");
    assert.equal(c.needs_you.state, U);
    assert.equal(c.changes.needs_you.state, U);
    assert.deepEqual(zeroPaths(c.needs_you), []);
    const grace = c.people.employees.find((e) => e.id === r.ids.agentsA[1]);
    assert.equal(grace.state, U);
  });
});
