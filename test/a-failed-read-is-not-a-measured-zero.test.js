/**
 * A FAILED READ RENDERED AS A MEASURED ZERO — AND WORE A CITATION WHILE DOING IT.
 *
 * The chain, read in source rather than assumed:
 *
 *   `workspace/index.ts:6477` is `if (!agentsErr) snapRows.agents = agents || [];`
 *   — on an agents error the key is OMITTED and the handler still answers 200.
 *   That is the producer being careful, and every line after it threw the care
 *   away. `os-brief-edge.ts` correctly skipped `team` / `headcount`, and then
 *   built all eighteen departments from `team || []` and stamped
 *   `staffed_source: 'hiredEmployees'` beside the resulting zero.
 *
 * What the founder read: "0 of 18 departments staffed." — a settled negative
 * claim about their company, produced by a SELECT that errored, carrying a NAMED
 * SOURCE. `CompanyMapView`'s own honest fallback ("Departments Unknown — the
 * snapshot did not load them") could not fire, because `totals` was present.
 * One of the three columns in that same file — Activity, `commits_window ==
 * null ? UNKNOWN` — was already right.
 *
 * The same shape on the Super Agents page: every card there is derived from an
 * objective row, so a FAILED objectives read produces the same empty `cards`
 * array as a company that has never stated an objective, and the page printed
 * "Not staffed. No Super Agent is managing anything in this company."
 * `countSurface`'s truncation qualifier cannot hedge it: wholeness is "unknown"
 * on a failed read and every qualifier is gated on `.cut`.
 *
 * §38, No Fiction: a read that FAILED is Unknown. Never 0, never an empty list,
 * never a settled negative claim.
 *
 * ── WHY THIS FILE RENDERS INSTEAD OF GREPPING ────────────────────────────────
 *
 * `test/absent-is-not-empty.test.js` records what happened when the guard for
 * this exact defect class was four regexes over whole files: the absence branch
 * was DELETED and replaced by a comment quoting it, and all four still matched.
 * So every claim below drives the REAL producer (`buildOsBriefSnapshot`) and
 * renders the REAL component through React, and asserts on the text a founder
 * would actually read.
 *
 * ── THE CONTROLS ARE HALF THE FILE, AND THEY ARE THE HALF THAT MATTERS ───────
 *
 * "0 of 18 departments staffed" is CORRECT for a company whose roster read fine
 * and who has hired nobody. A guard that also fires on that has not distinguished
 * anything — it has just moved the fiction from one column to the other. Three
 * controls are asserted explicitly:
 *
 *   · a MEASURED empty roster (`agents: []`) still reads "0 of 18 … staffed",
 *     still names `hiredEmployees` as its source, and still says NOT STAFFED
 *     on every department row;
 *   · a MEASURED empty objectives read (`objectives: []`) still reads
 *     "Not staffed. No Super Agent is managing anything in this company.";
 *   · a payload that says NOTHING either way (`data_limits: null`, which is what
 *     `src/lib/dev-client.js` sends on every local snapshot) keeps today's
 *     wording and raises no banner — "nobody told us" is a fact about the wire,
 *     and a banner on every older payload trains a reader to ignore the banner
 *     that matters.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

/** THE REAL PRODUCER. Not a fixture of what it is believed to emit. */
const edge = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/os-brief-edge.ts")).href
);

/**
 * Render a real view component to static markup.
 *
 * Same technique as `test/a-founder-ruling-is-a-human-act-with-a-subject.test.js`:
 * transform the .jsx, rewrite every specifier to an absolute file URL so the
 * module can be imported from a data: URL, and render through React. `useEffect`
 * does not run under `renderToStaticMarkup`, so nothing here reaches the network.
 */
const dataUrlCache = new Map();

/**
 * A .jsx file as an importable module, with its own .jsx imports transformed too
 * (SuperAgentsView renders `CompanyBrainPanel.jsx`, which node cannot load raw).
 * Plain .js specifiers become absolute file URLs; bare ones are resolved.
 */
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
    resolved.set(spec, abs.endsWith(".jsx")
      ? await jsxDataUrl(abs)
      : pathToFileURL(abs).href);
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => `from "${resolved.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  dataUrlCache.set(file, url);
  return url;
}

async function loadView(rel) {
  return import(await jsxDataUrl(join(ROOT, rel)));
}

async function renderView(rel, props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = await loadView(rel);
  return renderToStaticMarkup(createElement(mod.default, props));
}

const MISSIONS = [{ id: "m1", goal: "Ship the thing", status: "completed" }];

/** agents OMITTED — exactly what `if (!agentsErr)` leaves behind on an error. */
const rosterFailed = () => edge.buildOsBriefSnapshot({ missions: MISSIONS });
/** agents: [] — the read HAPPENED and the company has hired nobody. A fact. */
const rosterEmpty = () => edge.buildOsBriefSnapshot({ agents: [], missions: MISSIONS });

/* ── the producer ────────────────────────────────────────────────────────── */

describe("departments are not built from a roster that was never read", () => {
  it("the two inputs this file grades are the two the handler can actually produce", () => {
    // Guards the guard: if the handler stops omitting the key on an error,
    // every assertion below is grading a shape that no longer reaches anyone.
    const ws = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");
    assert.match(
      ws,
      /if \(!agentsErr\) snapRows\.agents = agents \|\| \[\];/,
      "the producer no longer omits agents on an error — re-derive the failed shape",
    );
  });

  it("an unread roster yields staffed: null and NO source, on every department", () => {
    const snap = rosterFailed();
    const payload = snap.departments;
    assert.ok(payload, "departments vanished entirely — the Hire panel reads this list");
    assert.equal(payload.roster_read, false);
    assert.equal(payload.totals.staffed, null, "a headcount nobody counted is not zero");
    assert.notEqual(payload.totals.staffed, 0);
    assert.equal(payload.totals.staffed_source, null);
    for (const d of payload.departments) {
      assert.equal(d.staffed, null, `${d.id} claimed a staffing it could not measure`);
      assert.equal(d.staffed_source, null);
      assert.equal(d.headline, null);
      assert.equal("agents" in d, false, `${d.id} sent agents: [] for an unread roster`);
    }
    for (const g of payload.groups) {
      assert.equal(g.staffed_count, null);
      assert.equal(g.staffed_count_source, null);
    }
  });

  it("no source is named anywhere on an unread roster — a citation is the worst part", () => {
    const blob = JSON.stringify(rosterFailed().departments);
    assert.equal(
      blob.includes(edge.HEADCOUNT_SOURCE),
      false,
      `'${edge.HEADCOUNT_SOURCE}' was stamped beside a number nobody measured`,
    );
    assert.equal(blob.includes(edge.NOT_STAFFED), false, "NOT STAFFED is a measurement");
  });

  it("the mission-derived half survives, because missions were read", () => {
    // A roster failure is no reason to drop the department identity or the
    // mission counts — the Hire panel renders from this same list.
    const payload = rosterFailed().departments;
    assert.equal(payload.departments.length, 18);
    assert.equal(payload.totals.departments, 18);
    for (const d of payload.departments) assert.equal(d.mission_count_source, "missions");
  });

  it("CONTROL — a roster that WAS read reports its zero, with its source", () => {
    const payload = rosterEmpty().departments;
    assert.equal(payload.roster_read, true);
    assert.equal(payload.totals.staffed, 0, "a measured zero is a fact and must stay a zero");
    assert.equal(payload.totals.staffed_source, edge.HEADCOUNT_SOURCE);
    for (const d of payload.departments) {
      assert.equal(d.staffed, false);
      assert.equal(d.headline, edge.NOT_STAFFED);
      assert.deepEqual(d.agents, []);
    }
  });

  it("CONTROL — a hired employee still staffs exactly their department", () => {
    const snap = edge.buildOsBriefSnapshot({
      agents: [{ id: "a1", display_name: "Ada", status: "active", department_id: "engineering" }],
      missions: MISSIONS,
    });
    const eng = snap.departments.departments.find((d) => d.id === "engineering");
    const marketing = snap.departments.departments.find((d) => d.id === "marketing");
    assert.equal(eng.staffed, true);
    assert.equal(eng.headline, "1 hired");
    assert.equal(marketing.staffed, false);
    assert.equal(snap.departments.totals.staffed, 1);
  });

  it("data_limits says WHICH reads happened, so absence never has to be inferred", () => {
    const failed = rosterFailed().data_limits;
    assert.equal(failed.agents_read, false);
    assert.equal(failed.objectives_read, false);
    assert.equal(failed.missions_read, true);
    const read = edge.buildOsBriefSnapshot({
      agents: [], missions: MISSIONS, objectives: [],
    }).data_limits;
    assert.equal(read.agents_read, true);
    assert.equal(read.objectives_read, true);
    assert.equal(read.objectives_loaded, 0, "an empty loaded array IS a fact");
  });
});

/* ── CompanyMapView ──────────────────────────────────────────────────────── */

describe("CompanyMapView — the sentence under the title", () => {
  it("an unread roster reads Unknown, and never '0 of 18 departments staffed'", async () => {
    const html = await renderView(
      "src/components/os/views/CompanyMapView.jsx",
      { snapshot: rosterFailed(), repos: [] },
    );
    assert.doesNotMatch(
      html,
      /0 of 18 departments staffed/,
      `the founder was told their company has nobody, off a failed read: ${html.slice(0, 400)}`,
    );
    assert.match(html, /How many are staffed is Unknown/);
    assert.match(html, /data-roster="unknown"/);
    // And every row, not just the headline.
    assert.doesNotMatch(html, /Not staffed/);
    assert.match(html, /data-staffed="unknown"/);
  });

  it("CONTROL — a measured empty roster still reads '0 of 18 departments staffed'", async () => {
    const html = await renderView(
      "src/components/os/views/CompanyMapView.jsx",
      { snapshot: rosterEmpty(), repos: [] },
    );
    assert.match(
      html,
      /0 of 18 departments staffed/,
      "the guard fired on a MEASURED zero — it distinguishes nothing",
    );
    assert.match(html, /data-roster="read"/);
    assert.match(html, /Not staffed/);
    assert.doesNotMatch(html, /How many are staffed is Unknown/);
  });

  it("CONTROL — a hired department still reads its headline", async () => {
    const snap = edge.buildOsBriefSnapshot({
      agents: [{ id: "a1", display_name: "Ada", status: "active", department_id: "engineering" }],
      missions: MISSIONS,
    });
    const html = await renderView(
      "src/components/os/views/CompanyMapView.jsx",
      { snapshot: snap, repos: [] },
    );
    assert.match(html, /1 of 18 departments staffed/);
    assert.match(html, /1 hired/);
  });

  it("CONTROL — a snapshot with no departments at all keeps the original fallback", async () => {
    const html = await renderView(
      "src/components/os/views/CompanyMapView.jsx",
      { snapshot: edge.buildOsBriefSnapshot({}), repos: [] },
    );
    assert.match(html, /Departments Unknown — the snapshot did not load them/);
  });
});

/* ── SuperAgentsView ─────────────────────────────────────────────────────── */

const superAgentProps = (dataLimits) => ({
  superAgents: [],
  unmanaged: [],
  missionEvidence: null,
  brain: null,
  management: { state: "no_objectives", last_tick_at: new Date().toISOString() },
  dataLimits,
});

describe("SuperAgentsView — an empty manager list is two different facts", () => {
  it("a FAILED objectives read reads Unknown, not 'No Super Agent is managing anything'", async () => {
    const snap = edge.buildOsBriefSnapshot({ agents: [], missions: MISSIONS });
    assert.equal(snap.data_limits.objectives_read, false, "fixture is not the failed shape");
    const html = await renderView(
      "src/components/os/views/SuperAgentsView.jsx",
      superAgentProps(snap.data_limits),
    );
    assert.doesNotMatch(
      html,
      /No Super Agent is managing anything in this company/,
      `a settled negative claim off a failed read: ${html.slice(0, 400)}`,
    );
    assert.match(html, /Managers Unknown — the objectives read did not come back/);
    assert.match(html, /data-objectives-read="failed"/);
  });

  it("CONTROL — a measured empty objectives read still says Not staffed, verbatim", async () => {
    const snap = edge.buildOsBriefSnapshot({ agents: [], missions: MISSIONS, objectives: [] });
    assert.equal(snap.data_limits.objectives_read, true);
    const html = await renderView(
      "src/components/os/views/SuperAgentsView.jsx",
      superAgentProps(snap.data_limits),
    );
    assert.match(
      html,
      /Not staffed\. No Super Agent is managing anything in this company\./,
      "the guard fired on a MEASURED empty read — it distinguishes nothing",
    );
    assert.doesNotMatch(html, /Managers Unknown/);
  });

  it("CONTROL — a payload that says nothing either way keeps today's wording", async () => {
    // `src/lib/dev-client.js` sends `data_limits: null` on every local snapshot.
    // "Nobody told us" is a fact about the wire, not about their company.
    const html = await renderView(
      "src/components/os/views/SuperAgentsView.jsx",
      superAgentProps(null),
    );
    assert.match(html, /Not staffed\. No Super Agent is managing anything in this company\./);
    assert.doesNotMatch(html, /data-objectives-read="failed"/);
  });
});

describe("collectionReadState — three answers, because there are three", async () => {
  const { collectionReadState } = await loadView("src/components/os/views/SuperAgentsView.jsx");

  it("a read that happened is 'read', including one that returned nothing", () => {
    assert.equal(collectionReadState({ objectives_read: true }, "objectives"), "read");
    assert.equal(collectionReadState({ objectives_loaded: 0 }, "objectives"), "read");
  });

  it("a read that failed is 'failed', and it is never a zero", () => {
    assert.equal(collectionReadState({ objectives_read: false }, "objectives"), "failed");
  });

  it("silence is 'unknown' — never 'failed', which would be a claim of its own", () => {
    assert.equal(collectionReadState(null, "objectives"), "unknown");
    assert.equal(collectionReadState({}, "objectives"), "unknown");
    assert.equal(collectionReadState({ missions_read: true }, "objectives"), "unknown");
  });

  it("a non-boolean flag is unknown, not truthy — the shapes point opposite ways", () => {
    // The same argument `collection-wholeness.js` makes about `*_truncated`:
    // a number here could be a count of dropped rows or a cap that never bit.
    assert.equal(collectionReadState({ objectives_read: 0 }, "objectives"), "unknown");
    assert.equal(collectionReadState({ objectives_read: "no" }, "objectives"), "unknown");
  });
});
