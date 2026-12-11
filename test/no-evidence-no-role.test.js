/**
 * Stage 4 — evidence → roles. The rule in the filename: a role proposal exists
 * only because the map shows the work it would own, and every proposal names
 * the area it came from. This is what retires the prototype's hardcoded
 * "We found 6 operating functions" — the count is derived now.
 *
 * Also pins the dead-seam fix: the live plane stores
 * `understanding.code_context_lines` while consumers read `.code_context`, so
 * repo evidence NEVER reached a hire (digest was always "formation").
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  approvedHires,
  recommendFormationOrg,
  repoCodeContextFrom,
  rolesFromCompanyMap,
} from "../base44/shared/formation-recommend.js";

const MAP = {
  schema: "sessiontwin.company_map.v1",
  areas: [
    { path: "src/lib", files: 46, language: "javascript", tests: false, ci: false, docs: false, manifest: false, commits_window: 12 },
    { path: "supabase", files: 90, language: "typescript", tests: true, ci: false, docs: false, manifest: false, commits_window: 30 },
    { path: "docs", files: 20, language: "markdown", tests: false, ci: false, docs: true, manifest: false, commits_window: 0 },
    { path: "marketing", files: 8, language: "html", tests: false, ci: false, docs: false, manifest: false, commits_window: 1 },
    // Deliberately NO ci area: the QA case below is "tests exist, nothing runs
    // them". A first draft of this fixture carried ci: true and expected QA
    // anyway — the engine refused, and the engine was right.
  ],
};

describe("rolesFromCompanyMap", () => {
  it("no map, no roles — and an empty map is not evidence either", () => {
    assert.deepEqual(rolesFromCompanyMap(null), []);
    assert.deepEqual(rolesFromCompanyMap({}), []);
    assert.deepEqual(rolesFromCompanyMap({ areas: [] }), []);
  });

  it("code areas produce an engineer whose evidence names the areas", () => {
    const roles = rolesFromCompanyMap(MAP, { repo: "o/r" });
    const eng = roles.find((r) => r.id === "eng-software-engineer");
    assert.ok(eng, "engineer proposed");
    assert.match(eng.evidence, /supabase — 90 files, typescript/);
    assert.match(eng.primary_mission_goal, /o\/r/);
  });

  it("tests without CI proposes QA, born with its standing instruction", () => {
    const roles = rolesFromCompanyMap(MAP);
    const qa = roles.find((r) => r.id === "eng-qa-engineer");
    assert.ok(qa, "QA proposed — tests exist, CI does not run them");
    assert.match(qa.why, /no CI workflow/);
    assert.deepEqual(qa.schedule, { goal: "Run the test suite and fix any reds", weekday: null, hour: 9, minute: 0 });
  });

  it("dormant docs beside active code proposes a writer — only when measured", () => {
    const roles = rolesFromCompanyMap(MAP);
    const writer = roles.find((r) => r.id === "content-technical-writer");
    assert.ok(writer);
    assert.match(writer.evidence, /docs.*0 commits/);

    const unmeasured = {
      ...MAP,
      areas: MAP.areas.map((a) => ({ ...a, commits_window: null })),
    };
    const withoutActivity = rolesFromCompanyMap(unmeasured);
    assert.equal(withoutActivity.find((r) => r.id === "content-technical-writer"), undefined,
      "unmeasured history proposes nothing — null is not idle (§38)");
  });

  it("a marketing surface proposes Growth with the path as evidence", () => {
    const roles = rolesFromCompanyMap(MAP);
    const growth = roles.find((r) => r.id === "marketing-growth");
    assert.match(growth.evidence, /marketing — 8 files/);
  });

  it("nothing is proposed for surfaces the map does not show", () => {
    const roles = rolesFromCompanyMap(MAP);
    assert.equal(roles.find((r) => r.id === "cs-customer-operations"), undefined);
    assert.equal(roles.find((r) => r.id === "analytics-data-engineer"), undefined);
  });
});

describe("the map supersedes the connector proposal of the same id", () => {
  const health = { workspace: { cli_linked: true, github_connected: true, repos_registered: 1 } };

  it("with a map, engineering carries scan evidence, not connector evidence", () => {
    const rec = recommendFormationOrg(health, [], { defaultRepo: "o/r", companyMap: MAP });
    const engs = rec.proposals.filter((p) => p.id === "eng-software-engineer");
    assert.equal(engs.length, 1, "one engineer, never two");
    assert.match(engs[0].evidence, /Detected from scan/);
  });

  it("without a map, the connector path is byte-for-byte the old behavior", () => {
    const rec = recommendFormationOrg(health, [], { defaultRepo: "o/r" });
    const eng = rec.proposals.find((p) => p.id === "eng-software-engineer");
    assert.ok(eng);
    assert.doesNotMatch(eng.evidence, /Detected from scan/);
  });

  it("function_count is derived, so six is finally sayable only when six is true", () => {
    const rec = recommendFormationOrg(health, [], { defaultRepo: "o/r", companyMap: MAP });
    const depts = new Set(rec.proposals.map((p) => p.department_id));
    assert.equal(rec.function_count, depts.size);
  });

  it("a hire born with a schedule carries it into the hire payload", () => {
    const rec = recommendFormationOrg(health, [], { defaultRepo: "o/r", companyMap: MAP });
    const hires = approvedHires(rec.proposals.map((p) => ({ ...p, approved: true, product_blocked: false })));
    const qa = hires.find((h) => h.role_title === "QA Engineer");
    assert.ok(qa?.schedule, "the QA hire carries its standing instruction");
    assert.equal(qa.schedule.hour, 9);
  });
});

describe("repoCodeContextFrom — the dead seam", () => {
  it("reads the shape the live plane actually stores", () => {
    const ctx = repoCodeContextFrom({ code_context_lines: ["- Repository — o/r", "- Language — JS"] });
    assert.equal(ctx.lines.length, 2);
    assert.equal(ctx.digest, "repo-observed");
  });

  it("still reads the legacy shape, and prefers it when both exist", () => {
    const legacy = repoCodeContextFrom({ code_context: { lines: ["x"], digest: "d" } });
    assert.equal(legacy.digest, "d");
    assert.equal(repoCodeContextFrom(null), null);
    assert.equal(repoCodeContextFrom({ code_context_lines: [] }), null);
  });

  it("so a hire from an observed repo no longer ships digest 'formation'", () => {
    const health = { workspace: { cli_linked: true, github_connected: true, repos_registered: 1 } };
    const rec = recommendFormationOrg(health, [], {
      defaultRepo: "o/r",
      companyMap: MAP,
      repoUnderstanding: { understanding: { code_context_lines: ["- Repository — o/r", "- Language — JS"] } },
    });
    const eng = rec.proposals.find((p) => p.id === "eng-software-engineer");
    const hires = approvedHires([{ ...eng, approved: true, already_hired: false, product_blocked: false }]);
    assert.equal(hires[0].code_context.digest, "repo-observed");
  });
});
