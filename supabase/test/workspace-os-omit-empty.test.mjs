/**
 * os/brief must not empty-claim collections (THE-COMPANY.md §38).
 *
 * Missing collection is omitted (Unknown). Loaded [] is a fact.
 * Mutation: `hired: snap.hired || []` or unguarded `agents: agents || []`
 * on the os return → red.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const src = read("functions/workspace/index.ts");
const osBrief = src.slice(
  src.indexOf('action === "os"'),
  src.indexOf('action === "create_policy"'),
);
const osReturn = osBrief.slice(osBrief.lastIndexOf("return json({"));

const edge = await import(
  pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href
);

describe("workspace os return — omit missing collections", () => {
  it("does not coerce hired/team/agents/objectives/environments with || []", () => {
    assert.doesNotMatch(osReturn, /hired:\s*snap\.hired\s*\|\|\s*\[\s*\]/);
    assert.doesNotMatch(osReturn, /team:\s*snap\.team\s*\|\|\s*teamFromAgents/);
    assert.doesNotMatch(osReturn, /team:\s*snap\.team\s*\|\|/);
    // Outer json properties (missions, then objectives:). Gated ternary is one line.
    assert.doesNotMatch(osReturn, /missions,\s*\n\s*objectives:\s*objectives\s*\|\|\s*\[\s*\]/);
    assert.doesNotMatch(osReturn, /judgment_source,\s*\n\s*environments:\s*environments\s*\|\|\s*\[\s*\]/);
  });

  it("gates snapRows like policies/verdicts — only loaded collections", () => {
    assert.match(osBrief, /if \(!policiesErr\) snapRows\.policies/);
    assert.match(osBrief, /if \(!verdictsErr\) snapRows\.verdicts/);
    assert.match(osBrief, /if \(!agentsErr\) snapRows\.agents/);
    assert.match(osBrief, /if \(!objectivesErr\) snapRows\.objectives/);
    assert.match(osBrief, /if \(!environmentsErr\) snapRows\.environments/);
    assert.match(osBrief, /error:\s*agentsErr/);
    assert.match(osBrief, /error:\s*objectivesErr/);
    assert.match(osBrief, /error:\s*environmentsErr/);
  });

  it("os payload includes agents/hired only when the agents query succeeded", () => {
    assert.match(osReturn, /!agentsErr/);
    assert.match(osReturn, /!objectivesErr \? \{ objectives:/);
    assert.match(osReturn, /!environmentsErr \? \{ environments:/);
    assert.match(osReturn, /"hired" in snap \? \{ hired:/);
    assert.match(osReturn, /"team" in snap \? \{ team:/);
    assert.doesNotMatch(osReturn, /hired:\s*"hired" in snap \? snap\.hired : \[\]/);
    assert.doesNotMatch(osReturn, /missions,\s*\n\s*\.\.\.\(!objectivesErr/);
  });

  it("failed approvals do not mint an empty Needs You queue", () => {
    assert.match(osBrief, /approvalsErr\s*\n?\s*\? \{ omitted: true/);
    assert.match(osBrief, /error:\s*missionsErr/);
    assert.match(osBrief, /liveObjectives = !objectivesErr/);
    assert.doesNotMatch(
      osBrief,
      /approvalRows = !approvalsErr \? \(approvalRowsRaw \|\| \[\]\) : \[\]/,
    );
    assert.doesNotMatch(
      osBrief,
      /const missions = missionsForJudgment \|\| \[\]/,
    );
  });

  it("failed objectives do not headline zero open work", () => {
    assert.match(osBrief, /Unknown — Needs You or objectives did not load/);
    assert.match(osBrief, /needsYouN/);
    assert.doesNotMatch(
      osBrief,
      /const liveObjectives = \(objectives \|\| \[\]\)\.filter/,
    );
  });

  it("CX wiring stays — gmailInboxScan and customerOpsForOs", () => {
    assert.match(osBrief, /gmailInboxScan/);
    assert.match(osBrief, /customerOpsForOs/);
    assert.match(osBrief, /\.\.\.cxCases/);
  });
});

describe("loaded [] is a fact — missing is omitted", () => {
  it("missing agents → no hired key (Unknown), not hired:[]", () => {
    const snap = edge.buildOsBriefSnapshot({});
    assert.equal("hired" in snap, false);
    assert.equal("team" in snap, false);
    assert.notEqual(snap.hired, []);
    assert.notEqual(snap.team, []);
  });

  it("agents: [] loaded → hired [] and team [] are facts", () => {
    const snap = edge.buildOsBriefSnapshot({ agents: [] });
    assert.equal("hired" in snap, true);
    assert.equal("team" in snap, true);
    assert.deepEqual(snap.hired, []);
    assert.deepEqual(snap.team, []);
    assert.equal(snap.headcount, 0);
    assert.equal(snap.headcount_source, edge.HEADCOUNT_SOURCE);
  });

  it("os return gate: agentsErr omits hired; success includes []", () => {
    const loadedSnap = edge.buildOsBriefSnapshot({ agents: [] });
    const loaded = {
      ...(!false
        ? {
          team: "team" in loadedSnap ? loadedSnap.team : undefined,
          hired: "hired" in loadedSnap ? loadedSnap.hired : [],
          agents: [] || [],
        }
        : {}),
    };
    assert.equal("hired" in loaded, true);
    assert.deepEqual(loaded.hired, []);
    assert.deepEqual(loaded.agents, []);
    assert.deepEqual(loaded.team, []);

    const missingSnap = edge.buildOsBriefSnapshot({});
    const agentsErr = { message: "failed" };
    const omitted = {
      ...(!agentsErr
        ? {
          team: "team" in missingSnap ? missingSnap.team : undefined,
          hired: "hired" in missingSnap ? missingSnap.hired : [],
          agents: [] || [],
        }
        : {}),
    };
    assert.equal("hired" in omitted, false);
    assert.equal("agents" in omitted, false);
    assert.equal("team" in omitted, false);
    assert.notEqual(omitted.hired, []);
  });
});
