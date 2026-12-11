/**
 * THE FOLD, AND THE THREE PROPERTIES IT IS WORTHLESS WITHOUT.
 *
 * `twin_snapshots` is a CACHE OF A FUNCTION — that is the sentence that keeps
 * it from being the "parallel version of an existing system" §40 forbids. The
 * sentence is only true while three things hold, and each one has a way of
 * failing silently:
 *
 *   1. DETERMINISTIC. Same rows, same digest. Fails silently when a comparator
 *      can tie (two rows written in the same millisecond) or when an object is
 *      built along two branches in a different key order — both produce a
 *      digest that flaps, which reads downstream as "the company changed" and
 *      fires a subscription. A false `product_changed` puts a question in
 *      front of the founder about work that did not happen.
 *   2. REPLAYABLE. Rebuilt from the same inputs, byte for byte, in any order.
 *   3. HONEST ABOUT ITS WINDOW. Every count is over a capped read, so a count
 *      presented as a total is §38's fabrication one layer down.
 *
 * These tests break each one on purpose and require the fold to notice.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const fold = await import(pathToFileURL(join(ROOT, "functions/_shared/twin-fold.ts")).href);

const {
  foldCompany, diffTwin, canonicalTwinJson, twinDigest, twinCursor,
  TWIN_DELTA_KINDS, TWIN_FOLD_VERSION, PRODUCT_DEPARTMENT, isTwinDeltaKind,
} = fold;

/* One engineering objective, one agent, one mission, one PASS verdict. */
const SAMPLE = () => ({
  missions: [
    { id: "m1", status: "completed", kind: "machine_queue", objective_id: "o1", agent_id: "a1", repo: "acme/app", updated_at: "2026-09-06T10:00:00Z" },
  ],
  verdicts: [
    { id: "v1", mission_id: "m1", verdict: "PASS", attempt: 1, evidence: [{ id: "e" }], head_authenticated: true, created_at: "2026-09-06T10:05:00Z" },
  ],
  objectives: [{ id: "o1", status: "completed", department_id: "engineering", updated_at: "2026-09-06T10:05:00Z" }],
  approvals: [{ id: "ap1", answered: true, pattern: "p", kind: "judgment", created_at: "2026-09-06T09:00:00Z" }],
  agents: [{ id: "a1", department_id: "engineering", status: "active" }],
  repositories: [{ id: "r1", full_name: "acme/app", default_branch: "main", language: "JavaScript", has_tests: true }],
  company_maps: [{ id: "cm1", repository_id: "r1", created_at: "2026-09-06T08:00:00Z" }],
  inference: { calls: 3, input_tokens: 100, output_tokens: 20 },
});

const shuffle = (xs) => {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = (i * 7 + 3) % (i + 1); // deterministic scramble, not random
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

describe("1 — deterministic", () => {
  it("the same rows produce the same digest", async () => {
    const a = await twinDigest(foldCompany(SAMPLE()));
    const b = await twinDigest(foldCompany(SAMPLE()));
    assert.equal(a, b);
    assert.match(a, /^[0-9a-f]{64}$/, "the migration's CHECK requires 64 lowercase hex");
  });

  it("ROW ORDER DOES NOT CHANGE THE DIGEST — the property a tying comparator destroys", async () => {
    const rows = {
      ...SAMPLE(),
      verdicts: [
        // Two verdicts written in the SAME millisecond: created_at cannot order
        // them, so only the id tiebreak can. Without it the digest flaps.
        { id: "v2", mission_id: "m1", verdict: "PASS", attempt: 2, evidence: [{ id: "e" }], head_authenticated: true, created_at: "2026-09-06T10:05:00Z" },
        { id: "v1", mission_id: "m1", verdict: "PASS", attempt: 1, evidence: [{ id: "e" }], head_authenticated: true, created_at: "2026-09-06T10:05:00Z" },
      ],
      agents: [{ id: "a2", department_id: "content", status: "active" }, { id: "a1", department_id: "engineering", status: "active" }],
    };
    const forward = await twinDigest(foldCompany(rows));
    const reversed = await twinDigest(foldCompany({
      ...rows,
      verdicts: shuffle(rows.verdicts),
      agents: shuffle(rows.agents),
      repositories: shuffle(rows.repositories),
    }));
    assert.equal(forward, reversed, "a shuffled read must fold to the same company");
  });

  it("canonical JSON sorts keys recursively, so insertion order cannot change the bytes", () => {
    const a = canonicalTwinJson({ b: 1, a: { d: 2, c: [{ z: 1, y: 2 }] } });
    const b = canonicalTwinJson({ a: { c: [{ y: 2, z: 1 }], d: 2 }, b: 1 });
    assert.equal(a, b);
    assert.equal(a, '{"a":{"c":[{"y":2,"z":1}],"d":2},"b":1}');
  });

  it("NOTHING AMBIENT ENTERS THE STATE — no timestamp of the fold itself", () => {
    const s = JSON.stringify(foldCompany(SAMPLE()));
    assert.ok(!s.includes("computed_at"), "computed_at lives on the ROW, outside the digest");
    // The state must not carry the cursor either: it is when we READ, not what is true.
    assert.equal(foldCompany(SAMPLE()).cursor, undefined);
  });

  it("the cursor is computed separately and is NOT part of the state", () => {
    const c = twinCursor(SAMPLE());
    assert.equal(c.verdicts_at, "2026-09-06T10:05:00Z");
    assert.ok(!("cursor" in foldCompany(SAMPLE())));
  });
});

describe("2 — replayable", () => {
  it("an empty company is a state, not an error", async () => {
    const state = foldCompany({});
    assert.equal(state.fold_version, TWIN_FOLD_VERSION);
    assert.deepEqual(state.work.verified, []);
    assert.match(await twinDigest(state), /^[0-9a-f]{64}$/);
  });

  it("foldCompany() with no argument at all still folds", () => {
    assert.equal(foldCompany().fold_version, TWIN_FOLD_VERSION);
  });
});

describe("3 — honest about its window", () => {
  it("counts are named for the window they were taken over", () => {
    const state = foldCompany(SAMPLE());
    assert.equal(state.work.missions_in_window, 1);
    assert.equal(state.objectives.in_window, 1);
    assert.ok("missions_truncated" in state.work);
    assert.ok("truncated" in state.objectives);
    // The word "total" must appear nowhere: a windowed total is a fabrication.
    assert.ok(!JSON.stringify(state).includes("_total"));
  });

  it("a FULL window reads as truncated — equal to the cap is UNKNOWN-and-larger", () => {
    const many = Array.from({ length: fold.TWIN_FOLD_CAPS.missions }, (_, i) => ({
      id: `m${i}`, status: "completed", kind: "machine_queue", updated_at: "2026-09-06T10:00:00Z",
    }));
    assert.equal(foldCompany({ missions: many }).work.missions_truncated, true);
    assert.equal(foldCompany({ missions: many.slice(0, 5) }).work.missions_truncated, false);
  });

  it("UNMEASURED INFERENCE IS null, NEVER 0 — a 0 says the calls were free", () => {
    const state = foldCompany({ ...SAMPLE(), inference: null });
    assert.equal(state.inference.calls, null);
    assert.equal(state.inference.input_tokens, null);
    assert.equal(state.inference.output_tokens, null);
    assert.notEqual(state.inference.calls, 0);
  });

  it("AN EXPLICIT null STAYS null — Number(null) is 0, and that shipped once", () => {
    /* Measured on the LIVE plane, minutes after this first deployed: the table
     * had no rows, the caller passed input_tokens: null meaning NOT_MEASURED,
     * and the stored snapshot said 0 — a number telling the founder their model
     * calls were free. `Number(null) === 0`, not NaN, so the coercion has to be
     * guarded before it happens and not after. */
    const state = foldCompany({
      ...SAMPLE(),
      inference: { calls: 0, input_tokens: null, output_tokens: null },
    });
    assert.equal(state.inference.calls, 0, "zero rows READ is a measurement and stays 0");
    assert.equal(state.inference.input_tokens, null, "and a null token count must not become 0");
    assert.equal(state.inference.output_tokens, null);
  });

  it("an absent attempt on a verdict is null, not attempt 0", () => {
    const rows = SAMPLE();
    delete rows.verdicts[0].attempt;
    assert.equal(foldCompany(rows).work.verified[0].attempt, null);
    rows.verdicts[0].attempt = null;
    assert.equal(foldCompany(rows).work.verified[0].attempt, null);
  });

  it('the empty string is not zero either — Number("") is 0 as well', () => {
    const state = foldCompany({ ...SAMPLE(), inference: { calls: "", input_tokens: "", output_tokens: "" } });
    assert.equal(state.inference.calls, null);
    assert.equal(state.inference.input_tokens, null);
  });
});

describe("the department a verdict belongs to", () => {
  it("prefers the OBJECTIVE and says so", () => {
    const v = foldCompany(SAMPLE()).work.verified[0];
    assert.equal(v.department_id, "engineering");
    assert.equal(v.department_source, "objective");
  });

  it("falls back to the AGENT and says THAT — the two claims are not the same claim", () => {
    const rows = SAMPLE();
    rows.objectives = [{ id: "o1", status: "open", department_id: null, updated_at: "x" }];
    const v = foldCompany(rows).work.verified[0];
    assert.equal(v.department_id, "engineering");
    assert.equal(v.department_source, "agent");
  });

  it("neither present is null, and null NEVER becomes a guess", () => {
    const rows = SAMPLE();
    rows.objectives = [];
    rows.agents = [];
    const v = foldCompany(rows).work.verified[0];
    assert.equal(v.department_id, null);
    assert.equal(v.department_source, null);
  });
});

describe("diffTwin", () => {
  it("SEQ 1 EMITS NOTHING — a new company is not a company where everything changed", () => {
    assert.deepEqual(diffTwin(null, foldCompany(SAMPLE())), []);
  });

  it("a new PASS on an engineering mission is BOTH verdict_landed and product_changed", () => {
    const before = foldCompany({ ...SAMPLE(), verdicts: [] });
    const after = foldCompany(SAMPLE());
    const kinds = diffTwin(before, after).map((d) => d.kind);
    assert.ok(kinds.includes("verdict_landed"));
    assert.ok(kinds.includes("product_changed"));
    const pc = diffTwin(before, after).find((d) => d.kind === "product_changed");
    assert.equal(pc.subject_id, "v1");
    assert.equal(pc.facts.mission_id, "m1");
    assert.equal(pc.facts.repo, "acme/app");
    assert.equal(pc.facts.department_source, "objective");
  });

  it("A FAIL IS NOT A PRODUCT CHANGE, however verified it is", () => {
    const rows = SAMPLE();
    rows.verdicts[0].verdict = "FAIL";
    const kinds = diffTwin(foldCompany({ ...rows, verdicts: [] }), foldCompany(rows)).map((d) => d.kind);
    assert.ok(kinds.includes("verdict_landed"));
    assert.ok(!kinds.includes("product_changed"));
  });

  it("A PASS IN ANOTHER DEPARTMENT IS NOT A PRODUCT CHANGE — content must not subscribe to itself", () => {
    const rows = SAMPLE();
    rows.objectives = [{ id: "o1", status: "completed", department_id: "content", updated_at: "x" }];
    rows.agents = [{ id: "a1", department_id: "content", status: "active" }];
    const kinds = diffTwin(foldCompany({ ...rows, verdicts: [] }), foldCompany(rows)).map((d) => d.kind);
    assert.ok(kinds.includes("verdict_landed"));
    assert.ok(!kinds.includes("product_changed"), "a verified DOCUMENT is not a verified product change");
  });

  it("A PASS WITH NO DEPARTMENT IS NOT GUESSED INTO ONE", () => {
    const rows = SAMPLE();
    rows.objectives = [];
    rows.agents = [];
    const kinds = diffTwin(foldCompany({ ...rows, verdicts: [] }), foldCompany(rows)).map((d) => d.kind);
    assert.ok(!kinds.includes("product_changed"));
  });

  it("the SAME verdict twice emits the delta once — a delta is about a change, not a state", () => {
    const before = foldCompany({ ...SAMPLE(), verdicts: [] });
    const after = foldCompany(SAMPLE());
    assert.equal(diffTwin(before, after).filter((d) => d.kind === "product_changed").length, 1);
    assert.equal(diffTwin(after, after).length, 0, "nothing changed between a state and itself");
  });

  it("closing an objective, answering an approval and hiring emit their own words", () => {
    const before = foldCompany({
      ...SAMPLE(),
      objectives: [{ id: "o1", status: "open", department_id: "engineering", updated_at: "x" }],
      approvals: [],
      agents: [],
    });
    const after = foldCompany(SAMPLE());
    const kinds = new Set(diffTwin(before, after).map((d) => d.kind));
    assert.ok(kinds.has("objective_closed"));
    assert.ok(kinds.has("approval_answered"));
    assert.ok(kinds.has("employee_hired"));
  });

  it("map_refreshed fires on a NEW map id and not on the same one", () => {
    const before = foldCompany(SAMPLE());
    const rows = SAMPLE();
    rows.company_maps = [{ id: "cm2", repository_id: "r1", created_at: "2026-09-06T11:00:00Z" }];
    assert.ok(diffTwin(before, foldCompany(rows)).some((d) => d.kind === "map_refreshed"));
    assert.ok(!diffTwin(before, foldCompany(SAMPLE())).some((d) => d.kind === "map_refreshed"));
  });

  it("the delta list has a TOTAL ORDER, so the wire's input never depends on branch order", () => {
    const before = foldCompany({ ...SAMPLE(), verdicts: [], agents: [], approvals: [] });
    const after = foldCompany(SAMPLE());
    const once = diffTwin(before, after).map((d) => `${d.kind}:${d.subject_id}`);
    const twice = diffTwin(before, after).map((d) => `${d.kind}:${d.subject_id}`);
    assert.deepEqual(once, twice);
    assert.deepEqual(once, [...once].sort());
  });

  it("every emitted kind is in the closed vocabulary the migration CHECKs", () => {
    const before = foldCompany({ ...SAMPLE(), verdicts: [], agents: [], approvals: [], objectives: [] });
    for (const d of diffTwin(before, foldCompany(SAMPLE()))) {
      assert.ok(isTwinDeltaKind(d.kind), `${d.kind} is outside TWIN_DELTA_KINDS`);
      assert.ok(TWIN_DELTA_KINDS.includes(d.kind));
    }
  });

  it("PRODUCT_DEPARTMENT is named once and is what product_changed tests", () => {
    assert.equal(PRODUCT_DEPARTMENT, "engineering");
  });
});
