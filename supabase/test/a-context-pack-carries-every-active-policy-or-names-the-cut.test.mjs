/**
 * A CONTEXT PACK CARRIES EVERY ACTIVE POLICY, OR NAMES THE CUT.
 *
 * Audit F248 (wave 2, 2026-09-29). `loadContextPack` read `policies` with
 * `.limit(20)` and no order, and `compileContextPack` sliced to 20 again. With
 * 21 active policies the pack compiled with twenty of them — which twenty was
 * arbitrary — and `provenance.dropped: []`. The pack's own header forbids
 * exactly that: "a pack that silently shortened a list would tell the worker
 * 'these are the verified missions' when they were merely the first few".
 *
 * The rule this holds is the pack's: a list is whole, or it is dropped WHOLE
 * and NAMED. A worker told `dropped: ["standing.policies"]` knows it has not
 * seen the standing rules; a worker handed twenty of twenty-one does not.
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

const { compileContextPack, CONTEXT_PACK_CAPS } = cp;
const { loadContextPack } = load;

const policy = (i) => ({ kind: "ask_before_department", params: { department_id: `d${i}` } });

/** A thenable builder that APPLIES `.limit()` the way PostgREST does — the
 * cut the defect lives in. */
function fakeClient(tables) {
  const builder = (table) => {
    let limitN = null;
    const api = {
      select() { return api; },
      eq() { return api; },
      neq() { return api; },
      in() { return api; },
      order() { return api; },
      limit(n) { limitN = n; return api; },
      maybeSingle() { return resolve(true); },
      then(res, rej) { return resolve(false).then(res, rej); },
    };
    function resolve(single) {
      let rows = Array.isArray(tables[table]) ? tables[table] : [];
      if (limitN != null) rows = rows.slice(0, limitN);
      return Promise.resolve({ data: single ? (rows[0] ?? null) : rows, error: null });
    }
    return api;
  };
  return { from: builder };
}

const SNAP = { seq: 3, digest: "b".repeat(64), state: fold.foldCompany({ missions: [], verdicts: [], objectives: [] }) };
const tables = (n) => ({
  twin_snapshots: [SNAP],
  objectives: [],
  agents: [],
  approvals: [],
  policies: Array.from({ length: n }, (_, i) => policy(i)),
  founder_rulings: [],
  missions: [],
  mission_outcomes: [],
  verdicts: [],
});
const packFor = async (n) =>
  loadContextPack(fakeClient(tables(n)), { workspaceId: "w1", mission: { id: "m4", goal: "g", repo: null } });

describe("the loader", () => {
  it("control: as many active policies as the cap — every one travels, nothing named as cut", async () => {
    const out = await packFor(CONTEXT_PACK_CAPS.policies);
    assert.equal(out.context_pack_status, "compiled");
    assert.equal(out.context_pack.standing.policies.length, CONTEXT_PACK_CAPS.policies);
    assert.deepEqual(out.context_pack.provenance.dropped, []);
  });

  it("one more than the cap — the policies list is not a silent subset", async () => {
    const out = await packFor(CONTEXT_PACK_CAPS.policies + 1);
    assert.equal(out.context_pack_status, "compiled");
    const p = out.context_pack;
    assert.ok(
      p.provenance.dropped.includes("standing.policies"),
      `${CONTEXT_PACK_CAPS.policies + 1} active policies -> ${p.standing.policies.length} in pack, `
        + `dropped=${JSON.stringify(p.provenance.dropped)}`,
    );
    assert.deepEqual(p.standing.policies, [], "a named cut is a whole drop, never a partial list");
  });
});

describe("the compiler", () => {
  it("more policies than the cap: dropped whole and named, the rulings beside them untouched", () => {
    const p = compileContextPack({
      goal: "g",
      policies: Array.from({ length: CONTEXT_PACK_CAPS.policies + 1 }, (_, i) => policy(i)),
      rulings: [{ subject_kind: "mission", ruling: "accepted", reason: "r" }],
    });
    assert.deepEqual(p.standing.policies, []);
    assert.ok(p.provenance.dropped.includes("standing.policies"));
    assert.equal(p.standing.rulings.length, 1);
    assert.equal(p.provenance.over_budget, false);
  });
});
