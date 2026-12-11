/**
 * A REPOSITORY THAT FAILED THREE TIMES IS NOT A BLANK PAGE.
 *
 * MEASURED: `mission_outcomes` has recorded how every finished mission ended
 * since 20260901100000 and `verdicts` has recorded what was graded per attempt
 * since 20260814030000. The ContextPack — the one thing a worker is handed
 * before it starts — carried NEITHER, so a worker opening the fourth attempt
 * at an objective was told nothing about the three that failed.
 *
 * THE THREE SENTENCES THAT MUST NOT COLLAPSE INTO ONE (§38):
 *
 *   history: null                  WE DID NOT LOOK — no `missions.repo` to
 *                                  scope by, or the scoping read failed.
 *   history: {repo, missions: []}  WE LOOKED AT THAT REPOSITORY AND THERE ARE
 *                                  NO RECORDED OUTCOMES.
 *   history: {repo, missions:[…]}  these, newest first.
 *
 * "No failures recorded" and "we did not look" are different sentences. A
 * worker that cannot tell them apart reads the first as the second's
 * reassurance, which is exactly how a fourth attempt repeats a third.
 *
 * AND THE BUDGET IS STILL A REFUSAL. `history` takes its declared turn in the
 * drop order and is dropped WHOLE and NAMED; no cap was raised to fit it.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const cp = await import(pathToFileURL(join(ROOT, "functions/_shared/context-pack.ts")).href);
const load = await import(pathToFileURL(join(ROOT, "functions/_shared/context-pack-load.ts")).href);
const fold = await import(pathToFileURL(join(ROOT, "functions/_shared/twin-fold.ts")).href);

const { compileContextPack, CONTEXT_PACK_DROP_ORDER, CONTEXT_PACK_CAPS } = cp;
const { loadContextPack } = load;

const HISTORY = [
  { mission_id: "m3", goal: "add a /login page", verdict: "FAIL", attempts: 3, human_touches: 2, regressions: 1, ended_at: "2026-09-14T09:12:00Z" },
  { mission_id: "m2", goal: "add a /login page", verdict: "ABANDONED", attempts: 0, human_touches: 1, regressions: 0, ended_at: "2026-09-11T22:40:00Z" },
  { mission_id: "m1", goal: "add a /login page", verdict: "INCONCLUSIVE", attempts: 1, human_touches: 0, regressions: 0, ended_at: "2026-09-08T14:05:00Z" },
];

const INPUT = () => ({
  goal: "add a /login page",
  missionId: "m4",
  repo: "acme/app",
  history: HISTORY,
  rulings: [{ subject_kind: "verdict", ruling: "overridden", reason: "the suite passed and the page renders blank" }],
});

// ───────────────────────────────────────────────────────────────────────────
describe("the compiler: three states, and they do not read the same", () => {
  it("looked, and found these — newest first, every field a column", () => {
    const p = compileContextPack(INPUT());
    assert.equal(p.history.repo, "acme/app");
    assert.deepEqual(p.history.missions, HISTORY.map((h) => ({
      mission_id: h.mission_id, goal: h.goal, verdict: h.verdict,
      attempts: h.attempts, human_touches: h.human_touches,
      regressions: h.regressions, ended_at: h.ended_at,
    })));
    // NO NARRATIVE. The only free text in the section is `missions.goal`,
    // carried verbatim; there is no field a model could have written.
    const keys = new Set(Object.keys(p.history.missions[0]));
    assert.deepEqual([...keys].sort(), ["attempts", "ended_at", "goal", "human_touches", "mission_id", "regressions", "verdict"]);
    for (const k of ["summary", "reason", "why", "narrative", "analysis", "notes"]) {
      assert.equal(keys.has(k), false, `\`${k}\` would be a field nothing can fill from a row`);
    }
  });

  it("DID NOT LOOK is null, and is not an empty list", () => {
    for (const repo of [undefined, null, "", "   "]) {
      const p = compileContextPack({ ...INPUT(), repo });
      assert.equal(p.history, null, JSON.stringify(repo));
    }
    // …and it is not in `dropped`, which is how a reader tells "never
    // compiled" from "dropped for budget".
    assert.deepEqual(compileContextPack({ ...INPUT(), repo: null }).provenance.dropped, []);
  });

  it("LOOKED AND FOUND NONE is an empty list under a named repo — a different sentence", () => {
    for (const h of [undefined, null, []]) {
      const p = compileContextPack({ ...INPUT(), history: h });
      assert.deepEqual(p.history, { repo: "acme/app", missions: [] }, JSON.stringify(h));
    }
  });

  it("a row without the two columns the line is about is skipped, never placeheld", () => {
    const p = compileContextPack({ ...INPUT(), history: [
      { mission_id: "", verdict: "FAIL" },
      { mission_id: "mX", verdict: "" },
      { mission_id: "mY", verdict: "FAIL", goal: "real" },
    ] });
    assert.equal(p.history.missions.length, 1);
    assert.equal(p.history.missions[0].mission_id, "mY");
  });

  it("a count nobody took is null, and a measured zero is 0", () => {
    const p = compileContextPack({ ...INPUT(), history: [
      { mission_id: "mA", verdict: "ABANDONED" },
      { mission_id: "mB", verdict: "PASS", attempts: 0, human_touches: 0, regressions: 0 },
    ] });
    // `Number(null)` is 0 in JavaScript. A pack that took that answer would say
    // an ungraded mission was graded zero times AND that a mission nobody
    // measured cost a human nothing.
    assert.deepEqual(
      { a: p.history.missions[0].attempts, h: p.history.missions[0].human_touches, r: p.history.missions[0].regressions },
      { a: null, h: null, r: null },
    );
    assert.deepEqual(
      { a: p.history.missions[1].attempts, h: p.history.missions[1].human_touches, r: p.history.missions[1].regressions },
      { a: 0, h: 0, r: 0 },
    );
  });

  it("the cap is the declared one and it drops the OLDEST — the attempt before yours survives", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      mission_id: `m${i}`, goal: "g", verdict: "FAIL", attempts: 1, human_touches: 0, regressions: 0,
      ended_at: `2026-09-${String(28 - i).padStart(2, "0")}T00:00:00Z`,
    }));
    const p = compileContextPack({ ...INPUT(), history: many });
    assert.equal(p.history.missions.length, CONTEXT_PACK_CAPS.history);
    assert.equal(p.history.missions[0].mission_id, "m0", "the newest must be the one that survives");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("the budget is still a refusal", () => {
  it("history takes its declared turn — after `verified`, before `standing`", () => {
    assert.deepEqual([...CONTEXT_PACK_DROP_ORDER], ["product", "verified", "history", "standing", "why_now"]);
    // The pairs that existed before this section are unchanged.
    const at = (n) => CONTEXT_PACK_DROP_ORDER.indexOf(n);
    assert.ok(at("product") < at("verified"));
    assert.ok(at("verified") < at("standing"));
    assert.ok(at("standing") < at("why_now"));
  });

  it("is dropped WHOLE and NAMED, never shortened to fit", () => {
    const p = compileContextPack({ ...INPUT(), maxBytes: 420 });
    assert.ok(p.provenance.dropped.length > 0);
    assert.deepEqual(p.provenance.dropped, CONTEXT_PACK_DROP_ORDER.slice(0, p.provenance.dropped.length));
    if (p.provenance.dropped.includes("history")) assert.equal(p.history, null);
    else assert.ok(p.history.missions.length <= CONTEXT_PACK_CAPS.history);
  });

  it("a full history still fits the declared 64 KB budget — the cap was not raised for it", () => {
    const wide = Array.from({ length: CONTEXT_PACK_CAPS.history }, (_, i) => ({
      mission_id: `mission-${i}`.padEnd(80, "x"), goal: "g".repeat(600), verdict: "FAIL",
      attempts: 9, human_touches: 9, regressions: 9, ended_at: "2026-09-14T09:12:00.000Z",
    }));
    const p = compileContextPack({ ...INPUT(), history: wide });
    assert.equal(p.provenance.over_budget, false);
    assert.equal(p.history.missions.length, CONTEXT_PACK_CAPS.history);
    // `missions.goal` is text with no CHECK, so the pack bounds it itself.
    assert.ok(p.history.missions[0].goal.length <= 400);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// The loader: the four reads, and the counts it refuses to guess.
// A hand-rolled thenable builder, not a mocked library: the assertion is about
// which columns are asked for and what the loader does with what comes back.
function fakeClient(tables, seen = []) {
  const builder = (table) => {
    const q = { table, filters: {} };
    const api = {
      select(cols) { q.cols = cols; return api; },
      eq(k, v) { q.filters[k] = v; return api; },
      neq(k, v) { q.filters[`neq:${k}`] = v; return api; },
      in(k, v) { q.filters[`in:${k}`] = v; return api; },
      order() { return api; },
      limit(n) { q.limit = n; return api; },
      maybeSingle() { return api.then.bind(api) && resolve(true); },
      then(res, rej) { return resolve(false).then(res, rej); },
    };
    function resolve(single) {
      seen.push(q);
      const fx = tables[table];
      if (typeof fx === "function") return Promise.resolve(fx(q, single));
      const rows = Array.isArray(fx) ? fx : [];
      return Promise.resolve({ data: single ? (rows[0] ?? null) : rows, error: null });
    }
    return api;
  };
  return { from: builder };
}

const SNAP = { seq: 3, digest: "b".repeat(64), state: fold.foldCompany({ missions: [], verdicts: [], objectives: [] }) };

const BASE_TABLES = () => ({
  twin_snapshots: [SNAP],
  objectives: [],
  agents: [],
  approvals: [],
  policies: [],
  founder_rulings: [{ subject_kind: "mission", ruling: "accepted", reason: "this is what I asked for" }],
  missions: [{ id: "m3", goal: "add a /login page" }, { id: "m2", goal: "add a /login page" }],
  mission_outcomes: [
    { mission_id: "m3", verdict: "FAIL", human_touches: 2, regressions: 1, created_at: "2026-09-14T09:12:00Z" },
    { mission_id: "m2", verdict: "ABANDONED", human_touches: 1, regressions: 0, created_at: "2026-09-11T22:40:00Z" },
  ],
  verdicts: [{ mission_id: "m3" }, { mission_id: "m3" }, { mission_id: "m3" }],
});

describe("the loader: the rows that reach the worker", () => {
  it("reads the three tables, scopes by missions.repo, and counts graded attempts", async () => {
    const seen = [];
    const sr = fakeClient(BASE_TABLES(), seen);
    const out = await loadContextPack(sr, { workspaceId: "w1", mission: { id: "m4", goal: "g", repo: "acme/app" } });
    assert.equal(out.context_pack_status, "compiled");
    assert.equal(out.context_pack.history.repo, "acme/app");
    assert.deepEqual(out.context_pack.history.missions.map((m) => [m.mission_id, m.verdict, m.attempts, m.human_touches, m.regressions]), [
      ["m3", "FAIL", 3, 2, 1],
      // Zero verdict rows is a real count: this mission was never graded.
      ["m2", "ABANDONED", 0, 1, 0],
    ]);
    assert.equal(out.context_pack.history.missions[0].goal, "add a /login page");
    // The rulings the pack already carried still travel — this is the field
    // `standing` documented and the delivery side now consumes.
    assert.equal(out.context_pack.standing.rulings[0].reason, "this is what I asked for");
    // Every field named a column, and the scoping read excluded this mission.
    const missionsQ = seen.find((q) => q.table === "missions");
    assert.equal(missionsQ.filters.repo, "acme/app");
    assert.equal(missionsQ.filters["neq:id"], "m4");
    assert.equal(missionsQ.filters.workspace_id, "w1");
    assert.match(seen.find((q) => q.table === "mission_outcomes").cols, /verdict/);
    assert.match(seen.find((q) => q.table === "mission_outcomes").cols, /human_touches/);
  });

  it("a mission with no repo is NOT LOOKED AT — null, and no missions read is issued", async () => {
    const seen = [];
    const sr = fakeClient(BASE_TABLES(), seen);
    const out = await loadContextPack(sr, { workspaceId: "w1", mission: { id: "m4", goal: "g", repo: null } });
    assert.equal(out.context_pack.history, null);
    assert.equal(seen.some((q) => q.table === "mission_outcomes"), false, "nothing was looked at, so nothing was read");
  });

  it("a repository with no recorded outcome LOOKED AND FOUND NONE — an empty list under the repo", async () => {
    const t = BASE_TABLES();
    t.mission_outcomes = [];
    const out = await loadContextPack(fakeClient(t), { workspaceId: "w1", mission: { id: "m4", goal: "g", repo: "acme/app" } });
    assert.deepEqual(out.context_pack.history, { repo: "acme/app", missions: [] });
  });

  it("an unreadable outcomes table withdraws the scope — 'we looked and found none' is not true when the looking failed", async () => {
    const t = BASE_TABLES();
    t.mission_outcomes = () => ({ data: null, error: { code: "42P01", message: 'relation "mission_outcomes" does not exist' } });
    const out = await loadContextPack(fakeClient(t), { workspaceId: "w1", mission: { id: "m4", goal: "g", repo: "acme/app" } });
    assert.equal(out.context_pack.history, null);
    assert.equal(out.context_pack_status, "compiled", "the claim is not broken by a table that is not there");
  });

  it("a verdicts window that could have been cut makes every attempt count UNKNOWN, never a number", async () => {
    const t = BASE_TABLES();
    // Exactly the scan cap: the window may have been truncated and the loader
    // cannot tell, so a count over it would be a windowed count sold as a total.
    t.verdicts = Array.from({ length: 400 }, () => ({ mission_id: "m3" }));
    const out = await loadContextPack(fakeClient(t), { workspaceId: "w1", mission: { id: "m4", goal: "g", repo: "acme/app" } });
    for (const m of out.context_pack.history.missions) assert.equal(m.attempts, null, `${m.mission_id} reported a count from a cut window`);
    // …and the rest of the row, which was not in doubt, still travels.
    assert.equal(out.context_pack.history.missions[0].human_touches, 2);
  });

  it("an unreadable verdicts table is UNKNOWN attempts, not zero attempts", async () => {
    const t = BASE_TABLES();
    t.verdicts = () => ({ data: null, error: { message: "permission denied for table verdicts" } });
    const out = await loadContextPack(fakeClient(t), { workspaceId: "w1", mission: { id: "m4", goal: "g", repo: "acme/app" } });
    assert.equal(out.context_pack.history.missions[0].attempts, null);
  });

  it("it still cannot break a claim: a client that throws on every read yields a status, not an exception", async () => {
    const boom = { from: () => { throw new Error("down"); } };
    const out = await loadContextPack(boom, { workspaceId: "w1", mission: { id: "m4", goal: "g", repo: "acme/app" } });
    assert.equal(out.context_pack, null);
    assert.equal(out.context_pack_status, "load_failed");
  });
});
