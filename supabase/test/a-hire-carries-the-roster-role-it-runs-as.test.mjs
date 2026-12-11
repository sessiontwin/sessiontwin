/**
 * A HIRE CARRIES THE ROSTER ROLE IT RUNS AS — to the row, and to the machine.
 *
 * docs/launch/integration/ROSTER-WIRING.md (2026-10-21), the plane half of §2,
 * §6 Step 2 and §7. Before this file the claim handed the machine
 * `{id, display_name, role_title, department_id, skills, code_context}` and
 * nothing that named one of morning's 64 roster agents
 * (`morning/lib/knowledge-pack.js` names that gap), so no wiring on the
 * machine side had anything to resolve.
 *
 * What is asserted, each with the value that separates pass from fail
 * (CLAUDE.md rule 4):
 *
 *   1. `rosterSlugFor` answers a known title with its table row, an unknown
 *      title with the department's nearest slug AND a written gap, and a
 *      department the roster cannot staff with `null` and a written gap —
 *      never a silent engineering default.
 *   2. `employeeForClaim` always carries the key: the stored slug, or `null`.
 *      `undefined` (key absent) is the failure, because the machine cannot
 *      tell "the plane has no column" from "the plane said nobody".
 *   3. A plane whose migration is not pushed still hands the employee over
 *      (retry without the column) and says `roster_slug: null`.
 *   4. Through the REAL handlers (roster-slug-probe.mjs): hire → row → claim
 *      carries the slug; a bad slug is refused with no row written; the
 *      backfill is a dry run by default, deterministic, owner-only, and writes
 *      only the rows the user named.
 */
import { before, it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const imp = (p) => import(pathToFileURL(join(ROOT, p)).href);
const map = await imp("functions/_shared/roster-map.ts");
const claim = await imp("functions/_shared/employee-claim.ts");
const grant = await imp("functions/_shared/employee-grant.ts");
const { rosterSlugFor, resolveHireRoster, planRosterBackfill, ROSTER_SLUGS, ROSTER_SLUG_PATTERN } = map;

describe("rosterSlugFor — the table, the nearest slug, and the gap", () => {
  it("a title on the table answers with its row", () => {
    const out = rosterSlugFor({ department_id: "engineering", role_title: "Backend Engineer" });
    assert.equal(out.slug, "backend-engineer");
    assert.equal(out.fit, "exact");
    assert.equal(out.gap, null);
    assert.ok(out.row, "answered by a table row");
  });

  it("the title is compared as a title, not as bytes", () => {
    const out = rosterSlugFor({ department_id: " Engineering ", role_title: "  backend   ENGINEER " });
    assert.equal(out.slug, "backend-engineer");
  });

  it("an unknown title maps to the department's nearest slug, and the gap is written down", () => {
    const out = rosterSlugFor({ department_id: "engineering", role_title: "Billing Wrangler" });
    assert.equal(out.slug, "full-stack-engineer");
    assert.equal(out.fit, "nearest");
    assert.equal(out.row, null, "the fallback answered, not a row");
    assert.match(String(out.gap), /Billing Wrangler/, "the gap names the title the roster lacks");
    assert.match(String(out.gap), /full-stack-engineer/, "and the slug that stood in for it");
  });

  it("a title that names a roster role outright is that role, even outside the registry", () => {
    const out = rosterSlugFor({ department_id: "engineering", role_title: "Site Reliability Engineer" });
    assert.equal(out.slug, "site-reliability-engineer");
    assert.equal(out.fit, "exact");
  });

  it("a department the roster cannot staff answers null with the gap written — the template stays", () => {
    for (const [department_id, role_title] of [["founder-brand", "Founder Brand"], ["research", "Researcher"], ["research", "Desk Researcher"]]) {
      const out = rosterSlugFor({ department_id, role_title });
      assert.equal(out.slug, null, `${department_id} · ${role_title}`);
      assert.equal(out.fit, "gap");
      assert.ok(out.gap && out.gap.length > 20, `${department_id} · ${role_title}: no gap recorded`);
    }
  });

  it("social has no delivery path to Claude Code, and says so", () => {
    const out = rosterSlugFor({ department_id: "social", role_title: "Social Super Agent" });
    assert.equal(out.slug, null);
    assert.equal(out.fit, "no-delivery");
    assert.ok(out.gap);
  });

  it("an unknown department is null, never engineering", () => {
    for (const department_id of ["skunkworks", "", null, undefined]) {
      const out = rosterSlugFor({ department_id, role_title: "Backend Engineer" });
      assert.equal(out.slug, null, `department ${JSON.stringify(department_id)}`);
      assert.equal(out.fit, "gap");
      assert.ok(out.gap);
    }
  });

  it("the gap fits its column (400 characters) however long the title", () => {
    const out = rosterSlugFor({ department_id: "engineering", role_title: "𝒳".repeat(120) });
    assert.ok([...out.gap].length <= 400, `gap is ${[...out.gap].length} characters`);
  });

  it("the same hire always gets the same answer", () => {
    const a = rosterSlugFor({ department_id: "content", role_title: "Email Copy Lead" });
    const b = rosterSlugFor({ department_id: "content", role_title: "Email Copy Lead" });
    assert.deepEqual(a, b);
    assert.equal(a.slug, "content-marketer", "content's copy rule");
  });

  it("the slug list is 64 well-formed, distinct slugs", () => {
    assert.equal(ROSTER_SLUGS.length, 64);
    assert.equal(new Set(ROSTER_SLUGS).size, 64);
    for (const s of ROSTER_SLUGS) assert.match(s, ROSTER_SLUG_PATTERN);
  });
});

describe("resolveHireRoster — their choice is checked before any write", () => {
  const who = { department_id: "engineering", role_title: "Backend Engineer" };

  it("nothing named: the plane chooses, and says it did", () => {
    const out = resolveHireRoster(undefined, who);
    assert.equal(out.ok, true);
    assert.deepEqual(out.columns, {
      roster_slug: "backend-engineer", roster_slug_source: "hire", roster_fit: "exact", roster_gap: null,
    });
  });

  it("null is the same as not naming one", () => {
    assert.equal(resolveHireRoster(null, who).columns.roster_slug, "backend-engineer");
  });

  it("a roster slug the user named is kept, and recorded as theirs", () => {
    const out = resolveHireRoster("qa-engineer", who);
    assert.equal(out.ok, true);
    assert.equal(out.columns.roster_slug, "qa-engineer");
    assert.equal(out.columns.roster_slug_source, "founder");
  });

  it("anything else is refused with the accepted set — including the inputs that would stop it being a check", () => {
    for (const bad of ["../x", "Backend Engineer", "", "  ", "no-such-role", 7, true, ["qa-engineer"], { slug: "qa-engineer" }]) {
      const out = resolveHireRoster(bad, who);
      assert.equal(out.ok, false, `accepted ${JSON.stringify(bad)}`);
      assert.equal(out.status, 400);
      assert.equal(out.body.reason, "roster_slug_unknown");
      assert.deepEqual(out.body.accepted, [...ROSTER_SLUGS]);
    }
  });
});

describe("planRosterBackfill — deterministic, and only for employees nobody decided", () => {
  const rows = [
    { id: "b", department_id: "engineering", role_title: "Software Engineer", display_name: "B" },
    { id: "a", department_id: "founder-brand", role_title: "Founder Brand", display_name: "A" },
    { id: "c", department_id: "sales", role_title: "SDR", display_name: "C", roster_slug: null, roster_slug_source: null },
    { id: "d", department_id: "cs", role_title: "CS Manager", display_name: "D", roster_slug: "support-specialist", roster_slug_source: "founder" },
  ];

  it("the same company in any order is the same plan, sorted by employee", () => {
    const one = planRosterBackfill(rows);
    const two = planRosterBackfill([...rows].reverse());
    assert.deepEqual(one, two);
    assert.deepEqual(one.map((r) => r.agent_id), ["a", "b", "c"]);
  });

  it("each proposal is exactly what a hire today would have stored", () => {
    for (const r of planRosterBackfill(rows)) {
      const src = rows.find((x) => x.id === r.agent_id);
      const now = rosterSlugFor(src);
      assert.deepEqual({ slug: r.slug, fit: r.fit, gap: r.gap }, { slug: now.slug, fit: now.fit, gap: now.gap });
    }
  });

  it("an employee already decided (by a hire, them, or a backfill) is never proposed again", () => {
    assert.ok(!planRosterBackfill(rows).some((r) => r.agent_id === "d"));
  });
});

describe("the claim carries the slug — the key, always", () => {
  const AGENT = { id: "agent-1", display_name: "Maya", role_title: "Backend Engineer", department_id: "engineering" };

  it("the stored slug travels", () => {
    const out = claim.employeeForClaim({ ...AGENT, roster_slug: "backend-engineer" }, []);
    assert.equal(out.roster_slug, "backend-engineer");
  });

  it("no slug is an explicit null, never an absent key", () => {
    const out = claim.employeeForClaim(AGENT, []);
    assert.ok(Object.hasOwn(out, "roster_slug"), "roster_slug key is absent");
    assert.equal(out.roster_slug, null);
  });

  it("a malformed slug is not handed to the machine as a flag value", () => {
    for (const bad of ["../x", "--agent", "Backend Engineer", 7]) {
      assert.equal(claim.employeeForClaim({ ...AGENT, roster_slug: bad }, []).roster_slug, null, JSON.stringify(bad));
    }
  });
});

describe("readEmployeeGrant — the column, and a plane without it", () => {
  /* Answers the agents read the way PostgREST does: with the column when the
   * select names it and the plane has it; 42703 when the select names it and
   * the plane does not. `selects` records what was asked for. */
  function client({ hasColumn, otherError = null }) {
    const selects = [];
    const row = { id: "agent-1", display_name: "Dana", role_title: "Backend Engineer", department_id: "engineering" };
    return {
      selects,
      from(table) {
        let cols = "";
        const b = {
          select(c) { cols = String(c); if (table === "agents") selects.push(cols); return b; },
          eq() { return b; },
          maybeSingle: async () => {
            if (table !== "agents") return { data: null, error: null };
            if (otherError) return { data: null, error: otherError };
            if (/roster_slug/.test(cols) && !hasColumn) {
              return { data: null, error: { code: "42703", message: "column agents.roster_slug does not exist" } };
            }
            return { data: /roster_slug/.test(cols) ? { ...row, roster_slug: "backend-engineer" } : row, error: null };
          },
          then(ok, ko) { return Promise.resolve({ data: [], error: null }).then(ok, ko); },
        };
        return b;
      },
    };
  }
  const read = (sr) => grant.readEmployeeGrant(sr, { workspaceId: "ws-1", missionId: "m-1", agentId: "agent-1" });

  it("CONTROL — the plane has the column: the slug is read and handed over", async () => {
    const sr = client({ hasColumn: true });
    const out = await read(sr);
    assert.equal(out.employee?.roster_slug, "backend-engineer");
  });

  it("the column is missing: the employee still travels, with roster_slug null", async () => {
    const sr = client({ hasColumn: false });
    const out = await read(sr);
    assert.ok(out.employee, "a missing roster column cost the worker its whole employee");
    assert.equal(out.employee.roster_slug, null);
    assert.equal(sr.selects.length, 2, "asked once with the column, once without");
  });

  it("any OTHER failure is still a failed read, not a retry", async () => {
    const sr = client({ hasColumn: true, otherError: { code: "57014", message: "canceling statement due to statement timeout" } });
    const out = await read(sr);
    assert.equal(out.employee, null);
    assert.equal(out.granted, null);
    assert.equal(sr.selects.length, 1);
  });
});

/* ── through the real handlers ─────────────────────────────────────────── */

const PROBE = join(REPO, "test/harness/supabase-plane/roster-slug-probe.mjs");
let probe = null;
let denoAvailable = true;
before(() => {
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
    });
    probe = JSON.parse(out.trim().split("\n").pop());
  } catch (err) {
    if (err?.code === "ENOENT") denoAvailable = false;
    else throw new Error(`HARNESS FAILURE — the probe did not run to completion: ${err?.stderr || err?.message}`);
  }
});

const need = (t) => {
  if (!denoAvailable) { t.skip("NOT_MEASURED — deno is not installed"); return false; }
  assert.ok(probe, "HARNESS FAILURE — deno ran and printed no result");
  return true;
};

describe("hire → row → claim, through workspace/index.ts and report/index.ts", () => {
  it("an exact title: the row stores the slug, the answer says so, the claim carries it", (t) => {
    if (!need(t)) return;
    const { exact } = probe;
    assert.equal(exact.status, 200, `hire refused: ${exact.reason}`);
    assert.deepEqual(exact.row, {
      roster_slug: "backend-engineer", roster_slug_source: "hire", roster_fit: "exact", roster_gap: null,
    });
    assert.equal(exact.roster?.slug, "backend-engineer");
    assert.equal(exact.roster?.stored, true);
    assert.equal(exact.claim.claim_status, 200);
    assert.equal(exact.claim.employee_present, true, "HARNESS: the claim handed over no employee at all");
    assert.equal(exact.claim.roster_slug, "backend-engineer");
  });

  it("an unknown title: the nearest slug is stored and claimed, and the gap is on the row", (t) => {
    if (!need(t)) return;
    const { nearest } = probe;
    assert.equal(nearest.status, 200);
    assert.equal(nearest.row.roster_slug, "full-stack-engineer");
    assert.equal(nearest.row.roster_fit, "nearest");
    assert.match(String(nearest.row.roster_gap), /Billing Wrangler/);
    assert.equal(nearest.claim.roster_slug, "full-stack-engineer");
  });

  it("a gap department: no slug, the gap on the row, and the claim says null out loud", (t) => {
    if (!need(t)) return;
    const { gap } = probe;
    assert.equal(gap.status, 200);
    assert.equal(gap.row.roster_slug, null);
    assert.equal(gap.row.roster_fit, "gap");
    assert.equal(gap.row.roster_slug_source, "hire");
    assert.ok(gap.row.roster_gap);
    assert.equal(gap.claim.employee_present, true);
    assert.equal(gap.claim.has_roster_key, true);
    assert.equal(gap.claim.roster_slug, null);
  });

  it("their named slug is stored as theirs", (t) => {
    if (!need(t)) return;
    assert.equal(probe.founder.status, 200);
    assert.equal(probe.founder.row.roster_slug, "qa-engineer");
    assert.equal(probe.founder.row.roster_slug_source, "founder");
  });

  it("a slug that is not a roster role is a 400 and NO agents row exists afterwards", (t) => {
    if (!need(t)) return;
    assert.equal(probe.refused.length, 6);
    for (const r of probe.refused) {
      assert.equal(r.status, 400, `sent ${JSON.stringify(r.sent)}`);
      assert.equal(r.reason, "roster_slug_unknown");
      assert.equal(r.accepted_count, 64);
      assert.equal(r.agents_after, r.agents_before, `sent ${JSON.stringify(r.sent)} — a row was written`);
    }
  });

  it("employee_create stores the slug too", (t) => {
    if (!need(t)) return;
    const ec = probe.employee_create;
    assert.equal(ec.status, 200, `employee_create refused: ${ec.error}`);
    assert.equal(ec.row?.roster_slug, "customer-success-manager");
    assert.equal(ec.row?.roster_slug_source, "hire");
  });

  it("an unmigrated plane: the hire happens, and the answer says the slug was NOT stored", (t) => {
    if (!need(t)) return;
    const u = probe.unmigrated;
    assert.equal(u.fired[0]?.fired, 1, "HARNESS: the missing-column fault never fired");
    assert.equal(u.status, 200);
    assert.equal(u.hired, 1);
    assert.equal(u.roster?.stored, false);
    assert.equal(u.roster?.reason, "roster_columns_missing");
  });
});

describe("roster_backfill, through workspace/index.ts", () => {
  it("is a dry run unless the user says otherwise, and the dry run writes nothing", (t) => {
    if (!need(t)) return;
    const b = probe.backfill;
    assert.equal(b.dry1_status, 200);
    assert.equal(b.dry_wrote_nothing, true);
    assert.ok(Array.isArray(b.dry1_rows) && b.dry1_rows.length === 5, `rows: ${JSON.stringify(b.dry1_rows)}`);
  });

  it("is deterministic: two dry runs give the same plan, and each row is rosterSlugFor of its title", (t) => {
    if (!need(t)) return;
    const b = probe.backfill;
    assert.deepEqual(b.dry2_rows, b.dry1_rows);
    const want = {
      "Software Engineer": "full-stack-engineer", "Billing Wrangler": "full-stack-engineer",
      "Founder Brand": null, SDR: "sales-development-representative", Tinkerer: null,
    };
    for (const r of b.dry1_rows) assert.equal(r.slug, want[r.role_title], r.role_title);
    assert.ok(!b.dry1_rows.some((r) => r.agent_id === b.ids[5]), "an employee already decided was proposed again");
  });

  it("only the owner may write it, and a write must name whom", (t) => {
    if (!need(t)) return;
    const b = probe.backfill;
    assert.equal(b.member_status, 403);
    assert.equal(b.member_wrote_nothing, true);
    assert.equal(b.no_ids_status, 400);
    assert.equal(b.no_ids_reason, "agent_ids_required");
    assert.equal(b.no_ids_wrote_nothing, true);
  });

  it("writes exactly the rows the user named, as `backfill`, and never touches one already decided", (t) => {
    if (!need(t)) return;
    const b = probe.backfill;
    assert.equal(b.apply_status, 200);
    assert.deepEqual([...b.applied].sort(), [b.ids[0], b.ids[2]].sort());
    assert.deepEqual(b.skipped, [{ agent_id: b.ids[5], reason: "already_decided" }]);
    assert.deepEqual(b.rows_after[0], {
      roster_slug: "full-stack-engineer", roster_slug_source: "backfill", roster_fit: "rule", roster_gap: null,
    });
    assert.equal(b.rows_after[2].roster_slug, null);
    assert.equal(b.rows_after[2].roster_fit, "gap");
    assert.equal(b.rows_after[2].roster_slug_source, "backfill");
    const untouched = { roster_slug: null, roster_slug_source: null, roster_fit: null, roster_gap: null };
    for (const i of [1, 3, 4]) assert.deepEqual(b.rows_after_apply[i], untouched, `row ${i} was not named and was written`);
    assert.equal(b.rows_after[5].roster_slug, "support-specialist");
    assert.equal(b.rows_after[5].roster_slug_source, "founder");
  });

  it("a write that fails part-way is a 500 naming what landed and what did not", (t) => {
    if (!need(t)) return;
    const b = probe.backfill;
    assert.equal(b.partial_fired[0]?.fired, 1, "HARNESS: the update fault never fired");
    assert.equal(b.partial_status, 500);
    assert.equal(b.partial_reason, "roster_backfill_partial");
    assert.equal(b.partial_ok, false);
    assert.equal(b.partial_applied.length, 1);
    assert.equal(b.partial_failed.length, 1);
    assert.deepEqual([...b.partial_applied, ...b.partial_failed].sort(), [b.ids[1], b.ids[3]].sort());
    const landed = b.partial_applied[0] === b.ids[1] ? 1 : 3;
    const lost = landed === 1 ? 3 : 1;
    assert.equal(b.rows_after[landed].roster_slug_source, "backfill");
    assert.deepEqual(b.rows_after[lost], { roster_slug: null, roster_slug_source: null, roster_fit: null, roster_gap: null },
      "the write that failed left its row as it was");
  });

  it("a second write of the same employee is a skip, not a rewrite", (t) => {
    if (!need(t)) return;
    const b = probe.backfill;
    assert.equal(b.again_status, 200);
    assert.deepEqual(b.again_applied, []);
    assert.deepEqual(b.again_skipped, [{ agent_id: b.ids[0], reason: "already_decided" }]);
  });
});
