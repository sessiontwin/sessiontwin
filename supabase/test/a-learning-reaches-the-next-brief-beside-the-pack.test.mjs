/**
 * A LEARNING REACHES THE NEXT BRIEF — BESIDE THE PACK, NEVER IN IT.
 *
 * MEASURED BEFORE: `session_learnings` was written by `report` and read by
 * nothing ("Nothing reads this table yet", its own migration). F-memory's
 * done-when 4 and 5: at least one decision consults memory, and deleting the
 * row changes it.
 *
 * THE CONSTRAINT: `context-pack.ts` promises that nothing in a pack is a
 * model's sentence. A learning is exactly that. So it travels as its own claim
 * field, `asserted_learnings`, and the pack is asserted here to stay clean.
 *
 * THE THREE SENTENCES, as for `history`:
 *   asserted_learnings: null   NOT LOOKED AT (no repo, read failed, not deployed)
 *   asserted_learnings: []     looked; no valid row among this repo's other missions
 *   asserted_learnings: [...]  these, newest first, each with its mission's verdict
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const { loadAssertedLearnings, ASSERTED_LEARNINGS_CAP } = await import(pathToFileURL(join(ROOT, "functions/_shared/asserted-learnings-load.ts")).href);
const { loadContextPack } = await import(pathToFileURL(join(ROOT, "functions/_shared/context-pack-load.ts")).href);
const fold = await import(pathToFileURL(join(ROOT, "functions/_shared/twin-fold.ts")).href);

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
      maybeSingle() { return resolve(true); },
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

const LESSON = "the suite needs the fixtures directory built before npm test runs";
const EVIDENCED = "a row whose standing is not asserted must never ride in this field";
const TABLES = () => ({
  missions: [{ id: "m3" }, { id: "m2" }],
  session_learnings: [
    { mission_id: "m3", kind: "failure", statement: LESSON, standing: "asserted", created_at: "2026-09-20T10:00:00Z" },
    { mission_id: "m3", kind: "learning", statement: EVIDENCED, standing: "evidenced", created_at: "2026-09-19T10:00:00Z" },
    { mission_id: "m2", kind: "assumption", statement: "the staging database is reset every night at two", standing: "asserted", created_at: "2026-09-18T10:00:00Z" },
    { mission_id: "m2", kind: "learning", statement: "too short", standing: "asserted", created_at: "2026-09-18T09:00:00Z" },
    { mission_id: "m2", kind: "opinion", statement: "a kind outside the closed vocabulary of three", standing: "asserted", created_at: "2026-09-18T08:00:00Z" },
  ],
  mission_outcomes: [{ mission_id: "m3", verdict: "FAIL", human_touches: 1, regressions: null, created_at: "2026-09-20T11:00:00Z" }],
});
const MISSION = { id: "m4", goal: "make the suite green", repo: "acme/app" };

describe("loading the learnings a claim carries", () => {
  it("reads this workspace's other missions on THIS repository, newest first, each with its verdict word", async () => {
    const seen = [];
    const out = await loadAssertedLearnings(fakeClient(TABLES(), seen), { workspaceId: "w1", mission: MISSION });
    assert.equal(out.asserted_learnings_status, "loaded");
    assert.deepEqual(out.asserted_learnings.map((l) => [l.mission_id, l.kind, l.verdict]), [
      ["m3", "failure", "FAIL"],
      // no outcome row for m2: the verdict is UNKNOWN, never guessed
      ["m2", "assumption", null],
    ]);
    assert.equal(out.asserted_learnings.some((l) => l.statement === EVIDENCED), false, "a non-asserted row reached the field");
    const missions = seen.find((q) => q.table === "missions");
    assert.deepEqual([missions.filters.workspace_id, missions.filters.repo, missions.filters["neq:id"]], ["w1", "acme/app", "m4"]);
    const learned = seen.find((q) => q.table === "session_learnings");
    assert.equal(learned.filters.workspace_id, "w1");
    assert.deepEqual(learned.filters["in:mission_id"], ["m3", "m2"]);
    assert.equal(learned.limit, ASSERTED_LEARNINGS_CAP);
  });

  it("the falsification: delete the row and it is gone from the next claim", async () => {
    const before = await loadAssertedLearnings(fakeClient(TABLES()), { workspaceId: "w1", mission: MISSION });
    assert.ok(before.asserted_learnings.some((l) => l.statement === LESSON));
    const t = TABLES();
    t.session_learnings = t.session_learnings.filter((r) => r.statement !== LESSON);
    const after = await loadAssertedLearnings(fakeClient(t), { workspaceId: "w1", mission: MISSION });
    assert.equal(after.asserted_learnings.some((l) => l.statement === LESSON), false);
  });

  it("three states: not looked at, looked and none, and a read that failed", async () => {
    const noRepo = await loadAssertedLearnings(fakeClient(TABLES()), { workspaceId: "w1", mission: { id: "m4" } });
    assert.deepEqual(noRepo, { asserted_learnings: null, asserted_learnings_status: "no_repo" });

    const firstMission = await loadAssertedLearnings(fakeClient({ ...TABLES(), missions: [] }), { workspaceId: "w1", mission: MISSION });
    assert.deepEqual(firstMission, { asserted_learnings: [], asserted_learnings_status: "loaded" });

    const undeployed = await loadAssertedLearnings(fakeClient({
      ...TABLES(),
      session_learnings: () => ({ data: null, error: { code: "42P01", message: 'relation "session_learnings" does not exist' } }),
    }), { workspaceId: "w1", mission: MISSION });
    assert.deepEqual(undeployed, { asserted_learnings: null, asserted_learnings_status: "not_deployed" });

    const down = await loadAssertedLearnings({ from: () => { throw new Error("down"); } }, { workspaceId: "w1", mission: MISSION });
    assert.deepEqual(down, { asserted_learnings: null, asserted_learnings_status: "load_failed" });
  });
});

describe("the pack stays free of a model's sentences", () => {
  it("the same claim's context pack carries no learning text", async () => {
    const tables = {
      ...TABLES(),
      twin_snapshots: [{ seq: 1, digest: "a".repeat(64), state: fold.foldCompany({ missions: [], verdicts: [], objectives: [] }) }],
      objectives: [], agents: [], approvals: [], policies: [], founder_rulings: [], verdicts: [],
      missions: [{ id: "m3", goal: "g" }, { id: "m2", goal: "g" }],
    };
    const packed = await loadContextPack(fakeClient(tables), { workspaceId: "w1", mission: MISSION });
    assert.equal(packed.context_pack_status, "compiled");
    assert.equal(JSON.stringify(packed).includes(LESSON), false, "a learning leaked into the pack");
    assert.equal("asserted_learnings" in packed.context_pack, false);
  });
});

describe("both claim paths hand it over", () => {
  it("the fresh claim and the reclaim each spread the learnings beside the pack", () => {
    const src = readFileSync(join(ROOT, "functions/report/index.ts"), "utf8");
    assert.match(src, /const heartbeatLearnings = await loadAssertedLearnings\(sr, \{ workspaceId, mission \}\);/);
    assert.match(src, /\.\.\.heartbeatPack,\s*\n\s*\.\.\.heartbeatLearnings,/);
    assert.match(src, /const learned = await loadAssertedLearnings\(sr, \{ workspaceId, mission: claimed \}\);/);
    assert.match(src, /\.\.\.packed,\s*\n\s*\.\.\.learned,/);
  });
});
