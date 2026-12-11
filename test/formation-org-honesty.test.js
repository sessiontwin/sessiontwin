/**
 * WAVE 4 BB — Formation / org rollups do not invent staff or headcount.
 *
 * THE-COMPANY.md §12: empty departments are Not staffed.
 * §38: fixture/sample data is always labelled. Formation is proposals, not a live org.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDepartments } from "../base44/shared/departments.js";
import { mergeAgentsIntoDepartments } from "../base44/shared/hire-agent.js";
import { recommendFormationOrg } from "../base44/shared/formation-recommend.js";
import { NOT_STAFFED } from "../src/lib/honest-display.js";
import { overviewEmployeeGlance } from "../src/lib/os-presentation.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/([^:'"`\\])\/\/[^\n"'`]*$/gm, "$1");
}

const INVENTED_HEADCOUNT = /\b\d{1,4}\s+(departments?|employees?|agents?|teammates?|people)\b/i;

describe("unstaffed department copy is Not staffed", () => {
  it("empty rollup headline is Not staffed, never Ready to staff", () => {
    const result = buildDepartments({ missions: [], judgment: { items: [], count: 0 } });
    for (const d of result.departments) {
      assert.equal(d.staffed, false, d.id);
      assert.equal(d.headline, NOT_STAFFED, d.id);
    }
    assert.equal(result.totals.staffed, 0);
    assert.doesNotMatch(JSON.stringify(result), /Ready to staff/);
  });

  it("missions without a hire do not invent staff", () => {
    const result = buildDepartments({
      missions: [{
        id: "m1",
        goal: "Ship",
        status: "running",
        executor: "cli://claude-code",
        created_date: new Date().toISOString(),
      }],
      judgment: { items: [], count: 0 },
    });
    const eng = result.departments.find((d) => d.id === "engineering");
    assert.equal(eng.staffed, false);
    assert.ok(eng.counts.total > 0);
    const merged = mergeAgentsIntoDepartments(result, []);
    assert.equal(merged.departments.find((d) => d.id === "engineering").staffed, false);
    assert.equal(merged.totals.staffed, 0);
  });

  it("Formation.jsx and departments.js keep the Not staffed words", () => {
    const formation = read("src/pages/Formation.jsx");
    const depts = read("base44/shared/departments.js");
    assert.match(formation, /NOT_STAFFED/);
    assert.match(depts, /Not staffed/);
    assert.doesNotMatch(stripComments(depts), /Ready to staff/);
    assert.doesNotMatch(stripComments(formation), /Live formation/);
  });
});

describe("fixture banner required when sample data", () => {
  it("FixtureDisclosureBanner names SIMULATED fixture sample data", () => {
    const src = read("src/components/FixtureDisclosureBanner.jsx");
    assert.match(src, /data-fixture-disclosure="local-preview"/);
    // The banner now names WHICH fixture: the sample cast or the empty company.
    assert.match(src, /SIMULATED \/ local preview — \{empty \? "an empty company fixture[^"]*" : "fixture sample data"\}/);
    assert.match(src, /devBypassEnabled\(\)/);
  });

  it("every sample-data surface mounts FixtureDisclosureBanner", () => {
    for (const rel of [
      "src/pages/Formation.jsx",
      "src/pages/Dashboard.jsx",
      "src/pages/Runtime.jsx",
      "src/pages/OS.runtime.jsx",
    ]) {
      const src = read(rel);
      assert.match(src, /FixtureDisclosureBanner/, rel);
      assert.match(src, /<FixtureDisclosureBanner/, rel);
    }
  });
});

describe("mutation: invented headcount is red", () => {
  it("the invented-headcount rule catches a planted caption", () => {
    assert.match("18 employees on the floor", INVENTED_HEADCOUNT);
    assert.match("4 departments live", INVENTED_HEADCOUNT);
  });

  it("Formation and Overview do not ship a hardcoded headcount caption", () => {
    for (const rel of [
      "src/pages/Formation.jsx",
      "src/components/os/views/OverviewView.jsx",
    ]) {
      const lines = stripComments(read(rel)).split("\n");
      for (const [i, line] of lines.entries()) {
        if (/\$\{/.test(line)) continue;
        const hit = line.match(INVENTED_HEADCOUNT);
        assert.equal(hit, null, `${rel}:${i + 1} invented headcount: ${hit?.[0]}`);
      }
    }
  });

  it("Overview glance refuses executor cards as employees", () => {
    const glance = overviewEmployeeGlance([
      { name: "Elena", hired: false, executor_id: "secretary" },
    ]);
    assert.equal(glance.numberText, NOT_STAFFED);
    assert.equal(glance.count, 0);
  });
});

describe("Formation is proposals, not a live org", () => {
  it("recommendFormationOrg does not emit Elena/Alex/Sam/Jordan", () => {
    const rec = recommendFormationOrg({
      workspace: { cli_linked: true, github_connected: true, repos_registered: 1, gmail_connected: true },
    }, [], { companyName: "Acme" });
    const blob = JSON.stringify(rec);
    assert.doesNotMatch(blob, /\b(Elena|Alex|Sam|Jordan)\b/);
    assert.match(rec.headline, /not a live org/);
    assert.match(rec.lead, /Not staffed/);
  });
});

describe("Formation does not invent department names as staffed", () => {
  it("unhired rows render Not staffed, not a department name as staff", () => {
    const formation = stripComments(read("src/pages/Formation.jsx"));
    assert.match(formation, /already_hired/);
    assert.match(formation, /\$\{p\.role_title\} · \$\{p\.department_name\}/);
    assert.match(formation, /\$\{p\.role_title\} · \$\{NOT_STAFFED\}/);
    // The empty proposal list has THREE answers now, not two: measured-and-empty
    // is Not staffed, not-yet-answered is "Loading", and a connection_health that
    // FAILED is Unknown — never "Loading" forever, never Not staffed (§38, D3).
    assert.match(formation, /healthError\s*\n?\s*\?/);
    assert.match(formation, /:\s*health\s*\n?\s*\?\s*NOT_STAFFED/);
    assert.match(formation, /"Loading recommendations…"/);
  });

  it("climax is Objective, not an invented org chart", () => {
    const formation = stripComments(read("src/pages/Formation.jsx"));
    assert.match(formation, /useState\("direction"\)/);
    assert.match(formation, /\["direction", "Objective"\]/);
    // The pin moved with the copy, it was not dropped: "Formation climax is
    // an Objective" was the team's name for the step printed on a customer
    // surface. The same three facts, in their words (2026-09-28).
    assert.doesNotMatch(formation, /Formation climax/, "internal jargon on a customer surface");
    assert.match(formation, /You set one objective — not an org chart\./);
    assert.match(formation, /Departments stay \{NOT_STAFFED\} until you hire someone into them\./);
    // Was "tells you it is blocked": the objective is open and waits for a
    // Mac, it is not blocked (audit F173) — the pin moved with the copy.
    assert.match(formation, /if no machine is online, tells you it is waiting for one\./);
    assert.doesNotMatch(formation, /Your company is ready/);
    assert.doesNotMatch(formation, /AI employees are working/i);
    assert.match(formation, /\/os\?view=objectives/);
    // "Skip for now — not Continue" said the same thing in engineering's
    // words; the founder reads what skipping does: nothing starts.
    assert.match(formation, /Skip for now \(nothing starts\)/);
    assert.doesNotMatch(formation, /Skip for now — not Continue/);
  });
});
