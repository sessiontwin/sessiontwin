/**
 * A RETIRED EMPLOYEE DOES NOT USE UP THE BRIEF.
 *
 * The OS brief read its agents as one `select * … limit(80)`, unordered and
 * unfiltered, so archived rows — retired employees, failed hires — took slots
 * in the cap. Measured 2026-09-28: 44 retired "Smoke Hire" rows on one
 * workspace. At 80 archived rows a live employee is past the end of the read,
 * `hired` is empty, and the Employees view tells the founder nobody works here.
 *
 * Now the live roster is read on its own (`status <> 'archived'`, cap + 1 so
 * truncation is measured), and the archived rows a loaded mission still names
 * are read by id — a mission card keeps a retired employee's name, and a
 * retired employee nobody names costs the brief nothing.
 *
 * The scenario the task names — 80 archived rows seeded BEFORE one live
 * employee — is EXECUTED through the real handler
 * (test/harness/supabase-plane/undo-probe.mjs); the two pure helpers are
 * executed here.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { undoProbeResults } from "./lib/undo-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

let edge;
let snap;
let OS;
before(async () => {
  edge = await import(pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href);
  snap = await import(pathToFileURL(join(ROOT, "functions/_shared/os-snapshot.ts")).href);
  const code = stripComments(read("functions/workspace/index.ts"));
  OS = code.slice(code.indexOf('action === "os"'), code.indexOf('action === "create_policy"'));
  assert.ok(OS.length > 1000, "the os handler was not found");
});

const archived = (i) => ({ id: `r-${i}`, display_name: `Smoke Hire ${i}`, status: "archived", hire_phase: "retired" });

describe("briefAgentRows — live first, then only the named", () => {
  it("80 archived and 1 live: the live one is on the roster and hired", () => {
    const named = Array.from({ length: 80 }, (_, i) => archived(i));
    const live = [{ id: "live-1", display_name: "Ada", status: "active", hire_phase: "ready" }];
    const { rows, probe } = edge.briefAgentRows({ live, named, cap: 80 });
    assert.equal(rows[0].id, "live-1", "live rows come first");
    assert.equal(probe, 1);
    const hired = edge.hiredEmployees(snap.teamFromAgents(rows, [])).map((e) => e.agent_id);
    assert.deepEqual(hired, ["live-1"]);
  });

  it("the live cap bites on live rows only, and the probe measures it", () => {
    const live = Array.from({ length: 81 }, (_, i) => ({ id: `l-${i}`, status: "active" }));
    const { rows, probe } = edge.briefAgentRows({ live, named: [archived(0)], cap: 80 });
    assert.equal(probe, 81, "the cap + 1 read is what says live employees were cut");
    assert.equal(rows.filter((r) => r.status === "active").length, 80);
    assert.ok(rows.some((r) => r.id === "r-0"), "a named retired row survives a full live roster");
  });

  it("a named row the live read already returned is not listed twice", () => {
    const live = [{ id: "a", status: "active" }];
    const { rows } = edge.briefAgentRows({ live, named: [{ id: "a", status: "active" }, archived(1)], cap: 80 });
    assert.deepEqual(rows.map((r) => r.id), ["a", "r-1"]);
  });

  it("missionAgentIdsToResolve asks only for ids the live roster did not return, once each", () => {
    const missions = [
      { agent_id: "a" }, { agent_id: "r-1" }, { agent_id: null }, { agent_id: "" }, { agent_id: "r-1" }, { agent_id: "r-2" },
    ];
    assert.deepEqual(edge.missionAgentIdsToResolve(missions, ["a"]), ["r-1", "r-2"]);
    assert.deepEqual(edge.missionAgentIdsToResolve(null, []), []);
  });
});

describe("the handler's two reads", () => {
  it("the roster read excludes archived rows, is ordered, and reads cap + 1", () => {
    const m = OS.match(/const \{ data: liveAgentRows, error: agentsErr \} = await sr\s*\.from\("agents"\)([\s\S]*?);/);
    assert.ok(m, "the live roster read is gone");
    assert.match(m[1], /\.eq\("workspace_id", workspaceId\)/);
    assert.match(m[1], /\.neq\("status", "archived"\)/);
    assert.match(m[1], /\.order\("created_at"/);
    assert.match(m[1], /\.limit\(OS_BRIEF_CAPS\.agents \+ 1\)/);
  });

  it("the named read is by id, workspace-scoped and bounded", () => {
    assert.match(OS, /\.from\("agents"\)\s*\.select\("\*"\)\s*\.eq\("workspace_id", workspaceId\)\s*\.in\("id", namedIds\)\s*\.limit\(namedIds\.length\)/);
  });

  it("agents_truncated is fed the live probe", () => {
    assert.match(OS, /snapRows\.probes = \{ \.\.\.\(snapRows\.probes \|\| \{\}\), agents: agentsProbe \}/);
  });
});

describe("executed: 80 archived rows seeded before one live employee", () => {
  let probe;
  before(() => { probe = undoProbeResults(); });

  it("deno is installed, or this block proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "deno is not installed — every assertion in this block is NOT_MEASURED, not passing");
  });

  it("the live employee is on the team, hired, and counted", () => {
    const r = probe.results.brief_roster;
    assert.equal(r.status, 200);
    assert.equal(r.team_has_live, true, "80 archived rows pushed the live employee out of the brief");
    assert.deepEqual(r.hired_ids, [r.live_id]);
    assert.equal(r.headcount, 1);
  });

  it("the retired employee a mission names keeps their name", () => {
    const r = probe.results.brief_roster;
    assert.equal(r.agents_has_named_retired, true);
    assert.equal(r.named_retired_display_name, "Smoke Hire 41");
  });

  it("the retired rows nobody names cost nothing, and no live employee was cut", () => {
    const r = probe.results.brief_roster;
    assert.equal(r.agents_loaded, 2, "one live, one named — the other 79 archived rows are not read");
    assert.equal(r.agents_truncated, false);
  });
});
