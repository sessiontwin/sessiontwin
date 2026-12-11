/**
 * An objective row from the Supabase plane is not a management failure.
 *
 * The plane's `objectives` table has no `owner_super_agent` column and no
 * `last_tick_at` column (every migration under `supabase/migrations/` is read
 * below to prove it). The snapshot reads it with `select("*")`
 * (`supabase/functions/workspace/index.ts`, the OS snapshot read), so a real
 * stranger's first objective arrives WITHOUT those two keys.
 *
 * The surfaces read the missing key as a recorded fact:
 *
 *   · `unmanagedObjectives` listed the row, so the Super Agents page printed
 *     "Nothing is managing these. … an outcome that lost its owner is a
 *     management failure" over the first thing the user ever asked for.
 *   · `ObjectiveDetailView` printed "Never — the Super Agent has not looked at
 *     this yet" for a stamp the plane has nowhere to write.
 *
 * A key ABSENT from the row is "not recorded on this plane" — Unknown, §38. A
 * key PRESENT and null (the dev twin, through `publicObjective`) is still a
 * recorded absence, and the old sentences stay right for it. Both halves are
 * graded here, so the fix cannot be "never say unmanaged".
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import {
  buildSuperAgents,
  unmanagedObjectives,
} from "../src/lib/super-agent-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const MIGRATIONS = join(ROOT, "supabase/migrations");

/**
 * Exactly the columns `select("*")` returns from `public.objectives` on the
 * plane — and the first test below fails if this list and the migrations ever
 * disagree, so the fixture cannot drift into a shape the plane does not send.
 */
const PLANE_COLUMNS = [
  "id",
  "workspace_id",
  "statement",
  "target",
  "horizon",
  "department_id",
  "owner_agent_id",
  "status",
  "created_at",
  "updated_at",
  "plan",
  "outcome_summary",
  "outcome_evidence",
  "proposed_plan",
  "plan_proposed_at",
  "plan_decision",
  "plan_decided_at",
];

const PLANE_ROW = Object.freeze({
  id: "0b6f1c1e-0000-4000-8000-000000000001",
  workspace_id: "0b6f1c1e-0000-4000-8000-0000000000aa",
  statement: "Answer every open support ticket this week",
  target: "Every open ticket has a reply",
  horizon: "this week",
  department_id: "customer_operations",
  owner_agent_id: null,
  status: "open",
  created_at: "2026-10-08T09:00:00.000Z",
  updated_at: "2026-10-08T09:00:00.000Z",
  plan: null,
  outcome_summary: null,
  outcome_evidence: null,
  proposed_plan: null,
  plan_proposed_at: null,
  plan_decision: null,
  plan_decided_at: null,
});

/** Columns the migrations give `public.objectives`, in file order. */
function migratedObjectiveColumns() {
  const cols = [];
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    const sql = readFileSync(join(MIGRATIONS, f), "utf8")
      .split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
    const create = sql.match(/create table if not exists public\.objectives\s*\(([\s\S]*?)\n\);/i);
    if (create) {
      for (const line of create[1].split("\n")) {
        const m = line.trim().match(/^([a-z_]+)\s+(uuid|text|timestamptz|jsonb|integer|boolean)\b/i);
        if (m) cols.push(m[1]);
      }
    }
    for (const stmt of sql.matchAll(/alter table (?:public\.)?objectives\b([\s\S]*?);/gi)) {
      for (const add of stmt[1].matchAll(/add column (?:if not exists )?([a-z_]+)/gi)) cols.push(add[1]);
      assert.doesNotMatch(stmt[1], /drop column/i, `${f} drops an objectives column — re-read this test's premise`);
    }
  }
  return cols;
}

/* ── render a real view (same technique as a-failed-read-is-not-a-measured-zero) ── */

const dataUrlCache = new Map();

async function jsxDataUrl(file) {
  if (dataUrlCache.has(file)) return dataUrlCache.get(file);
  const { transformWithOxc } = await import(pathToFileURL(require.resolve("vite")).href);
  const out = await transformWithOxc(readFileSync(file, "utf8"), "View.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  const specs = [...out.code.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  const resolved = new Map();
  for (const spec of specs) {
    if (resolved.has(spec)) continue;
    if (!spec.startsWith(".")) {
      resolved.set(spec, pathToFileURL(require.resolve(spec)).href);
      continue;
    }
    const abs = join(dir, spec);
    resolved.set(spec, abs.endsWith(".jsx") ? await jsxDataUrl(abs) : pathToFileURL(abs).href);
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => `from "${resolved.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  dataUrlCache.set(file, url);
  return url;
}

async function renderView(rel, props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = await import(await jsxDataUrl(join(ROOT, rel)));
  return renderToStaticMarkup(createElement(mod.default, props));
}

const SUPER_AGENTS_VIEW = "src/components/os/views/SuperAgentsView.jsx";
const OBJECTIVE_DETAIL_VIEW = "src/components/os/views/ObjectiveDetailView.jsx";
const EVIDENCE = { missions: [], missionCards: null, truncated: false };
const NOTHING_MANAGING = /Nothing is managing these/;
const NO_MANAGER_HEADING = /Outcomes with no manager on record/;
const NEVER_LOOKED = /Never — the Super Agent has not looked at this yet/;
const NOT_ON_PLANE = /Not recorded on this plane/;

describe("the fixture is the plane's row, measured from the migrations", () => {
  it("PLANE_COLUMNS is exactly what the migrations give public.objectives", () => {
    assert.deepEqual([...new Set(migratedObjectiveColumns())].sort(), [...PLANE_COLUMNS].sort());
    assert.deepEqual(Object.keys(PLANE_ROW).sort(), [...PLANE_COLUMNS].sort());
  });

  it("the plane has no owner_super_agent and no last_tick_at column — the premise of this file", () => {
    assert.ok(!PLANE_COLUMNS.includes("owner_super_agent"));
    assert.ok(!PLANE_COLUMNS.includes("last_tick_at"));
    assert.ok(!("owner_super_agent" in PLANE_ROW));
    assert.ok(!("last_tick_at" in PLANE_ROW));
  });
});

describe("a plane row is not an unmanaged outcome", () => {
  it("unmanagedObjectives does not list a row that lacks the owner_super_agent key", () => {
    assert.deepEqual(unmanagedObjectives([PLANE_ROW]).map((o) => o.id), []);
  });

  it("CONTROL — a dev-twin row that carries owner_super_agent: null is still unmanaged", () => {
    const twinRow = { ...PLANE_ROW, owner_super_agent: null };
    assert.deepEqual(unmanagedObjectives([twinRow]).map((o) => o.id), [PLANE_ROW.id]);
    const blank = { ...PLANE_ROW, id: "blank", owner_super_agent: "  " };
    assert.deepEqual(unmanagedObjectives([blank]).map((o) => o.id), ["blank"]);
  });

  it("CONTROL — a row that names its manager is neither unmanaged nor dropped from the cards", () => {
    const managed = { ...PLANE_ROW, owner_super_agent: "super-agent://customer_operations" };
    assert.deepEqual(unmanagedObjectives([managed]), []);
    assert.equal(buildSuperAgents({ objectives: [managed], judgment: { items: [] }, team: [] }).length, 1);
  });

  it("the Super Agents page, fed exactly as the shell feeds it, does not call the plane row a management failure", async () => {
    const objectives = [PLANE_ROW];
    const html = await renderView(SUPER_AGENTS_VIEW, {
      superAgents: buildSuperAgents({ objectives, judgment: { items: [] }, team: [] }),
      unmanaged: unmanagedObjectives(objectives),
      missionEvidence: EVIDENCE,
      management: null,
      dataLimits: null,
    });
    assert.doesNotMatch(html, NOTHING_MANAGING);
    assert.doesNotMatch(html, NO_MANAGER_HEADING);
  });

  it("the Super Agents page does not print 'Nothing is managing these' even when handed the plane row directly", async () => {
    const html = await renderView(SUPER_AGENTS_VIEW, {
      superAgents: [],
      unmanaged: [PLANE_ROW],
      missionEvidence: EVIDENCE,
      management: null,
      dataLimits: null,
    });
    assert.doesNotMatch(html, NOTHING_MANAGING);
  });

  it("CONTROL — a dev-twin row with an explicit null owner still reads as a management failure", async () => {
    const twinRow = { ...PLANE_ROW, owner_super_agent: null };
    const html = await renderView(SUPER_AGENTS_VIEW, {
      superAgents: [],
      unmanaged: unmanagedObjectives([twinRow]),
      missionEvidence: EVIDENCE,
      management: null,
      dataLimits: null,
    });
    assert.match(html, NOTHING_MANAGING);
    assert.match(html, NO_MANAGER_HEADING);
  });
});

describe("a stamp the plane cannot write is not 'Never'", () => {
  it("ObjectiveDetailView says 'Not recorded on this plane' for a row with no last_tick_at key", async () => {
    const html = await renderView(OBJECTIVE_DETAIL_VIEW, {
      objective: PLANE_ROW,
      team: [],
      missionEvidence: EVIDENCE,
      needsYou: false,
    });
    assert.match(html, NOT_ON_PLANE);
    assert.doesNotMatch(html, NEVER_LOOKED);
  });

  it("CONTROL — a dev-twin row with last_tick_at: null still says Never", async () => {
    const html = await renderView(OBJECTIVE_DETAIL_VIEW, {
      objective: { ...PLANE_ROW, owner_super_agent: "super-agent://customer_operations", last_tick_at: null },
      team: [],
      missionEvidence: EVIDENCE,
      needsYou: false,
    });
    assert.match(html, NEVER_LOOKED);
    assert.doesNotMatch(html, NOT_ON_PLANE);
  });

  it("CONTROL — a recorded stamp still reads as a time", async () => {
    const html = await renderView(OBJECTIVE_DETAIL_VIEW, {
      objective: { ...PLANE_ROW, last_tick_at: new Date(Date.now() - 5 * 60_000).toISOString() },
      team: [],
      missionEvidence: EVIDENCE,
      needsYou: false,
    });
    assert.doesNotMatch(html, NEVER_LOOKED);
    assert.doesNotMatch(html, NOT_ON_PLANE);
    assert.match(html, /ago/);
  });
});
