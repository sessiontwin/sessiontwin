// The code graph is built into stwin and the brief is deterministic — both.
//
// Default path: zero-dependency Node indexer. Optional upgrade: shell out to
// `graphify` when already on PATH. These tests use fake runners and fixture
// graphs — no Python, no network.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, utimesSync, statSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "./helpers/scratch.js";
import { graphState, ensureGraph, buildNativeGraph, graphContext, estimateGraphTokenSavings, GRAPH_TOKENS_PER_NODE, shouldRecordGraphIndex, graphIndexEventPayload, _resetGraphifyCache } from "../src/graph.js";
import { compileBrief } from "../src/brief.js";
import { fold } from "../src/state.js";
import { declareBudget } from "../src/budget.js";

const ev = (type, payload) => ({ type, payload, ts: new Date().toISOString() });
const MISSION = (goal = "fix the token meter") =>
  ev("MissionCreated", { id: "m", goal, contract: { outcomes: [{ id: "ok", run: "true" }] }, policy: { rules: [] }, budget: declareBudget() });

/** A repo with a pre-built graph fixture on disk. */
function repoWithGraph(nodes, links) {
  const root = scratch("stwin-graph-");
  mkdirSync(join(root, "graphify-out"), { recursive: true });
  writeFileSync(join(root, "graphify-out", "graph.json"), JSON.stringify({ nodes, links, directed: true }));
  return root;
}

const NODES = [
  { id: "a", label: "token_meter()", source_file: "src/meter.py", source_location: "L10" },
  { id: "b", label: "unrelated()", source_file: "src/other.py", source_location: "L1" },
  { id: "c", label: "meter_helper()", source_file: "src/meter.py", source_location: "L40" },
];
const LINKS = [
  { source: "a", target: "c", relation: "calls" },
  { source: "b", target: "a", relation: "calls" },
];

describe("absence is a fact, never a failure", () => {
  test("no graphify and no source: ensureGraph reports empty, does not throw", () => {
    _resetGraphifyCache();
    const fakeRunner = () => ({ status: 127, error: new Error("ENOENT") });
    const r = ensureGraph(scratch("stwin-nograph-"), { runner: fakeRunner });
    assert.equal(r.ok, false);
    assert.equal(r.built, false);
    assert.match(r.reason, /no indexable source/, "empty tree is named, not treated as broken tooling");
    _resetGraphifyCache();
  });

  test("no graph on disk: graphState says so without throwing", () => {
    const st = graphState(scratch("stwin-empty-"));
    assert.equal(st.present, false);
    assert.equal(st.stale, true);
  });

  test("a corrupt graph.json is reported, not thrown", () => {
    const root = scratch("stwin-corrupt-");
    mkdirSync(join(root, "graphify-out"), { recursive: true });
    writeFileSync(join(root, "graphify-out", "graph.json"), "{not json");
    const st = graphState(root);
    assert.equal(st.present, false);
    assert.match(st.reason, /unreadable/);
  });

  test("the brief compiles identically-shaped with no graph at all", () => {
    const brief = compileBrief([MISSION()]);
    assert.doesNotMatch(brief, /CODE CONTEXT/,
      "no graph means no section — not an empty section pretending to be one");
  });
});

describe("native builder is automatic — no install", () => {
  test("ensureGraph indexes JS/Python without graphify on PATH", () => {
    _resetGraphifyCache();
    const root = scratch("stwin-native-");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "meter.py"), "def token_meter():\n    return 1\n\ndef meter_helper():\n    return 2\n");
    writeFileSync(join(root, "src", "util.js"), "export function token_meter() { return 1 }\n");
    const fakeRunner = () => ({ status: 127, error: new Error("ENOENT") });
    const r = ensureGraph(root, { runner: fakeRunner });
    assert.equal(r.ok, true);
    assert.equal(r.built, true);
    assert.equal(r.builder, "native");
    assert.ok(r.nodeCount >= 2);
    const ctx = graphContext(root, "fix the token meter");
    assert.ok(ctx);
    assert.match(ctx.lines.join("\n"), /token_meter/);
    _resetGraphifyCache();
  });

  test("buildNativeGraph is deterministic for the same tree", () => {
    const root = scratch("stwin-native-det-");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.js"), "function alpha() {}\nfunction beta() {}\n");
    const a = buildNativeGraph(root, { force: true });
    const digA = a.digest;
    const b = buildNativeGraph(root, { force: true });
    assert.equal(b.digest, digA);
  });
});

describe("the CODE CONTEXT is bounded and deterministic", () => {
  test("goal keywords select graph nodes, ranked by degree, ties by id", () => {
    const root = repoWithGraph(NODES, LINKS);
    const ctx = graphContext(root, "fix the token meter");
    assert.ok(ctx, "a present graph must yield a context");
    assert.match(ctx.lines[0], /token_meter\(\)/);
    assert.match(ctx.lines[1], /meter_helper\(\)/);
    assert.doesNotMatch(ctx.lines.join("\n"), /unrelated/, "unrelated nodes stay out");
  });

  test("identical goal + graph ⇒ identical context bytes", () => {
    const root = repoWithGraph(NODES, LINKS);
    const a = JSON.stringify(graphContext(root, "token meter"));
    const b = JSON.stringify(graphContext(root, "token meter"));
    assert.equal(a, b, "the brief's determinism guarantee rides on this");
  });

  test("the budget truncates and confesses the remainder", () => {
    const many = Array.from({ length: 50 }, (_, i) =>
      ({ id: `n${i}`, label: `meter_${i}()`, source_file: "src/m.py" }));
    const root = repoWithGraph(many, []);
    const ctx = graphContext(root, "meter", { budget: 10 });
    assert.equal(ctx.shown, 10);
    assert.equal(ctx.truncated, 40, "dropped nodes are counted, not silently gone");
  });

  test("estimateGraphTokenSavings is null without shown nodes", () => {
    assert.equal(estimateGraphTokenSavings(null), null);
    assert.equal(estimateGraphTokenSavings({ shown: 0 }), null);
    assert.equal(estimateGraphTokenSavings({ shown: 4 }), 4 * GRAPH_TOKENS_PER_NODE);
  });

  test("the brief renders the section with digest and truncation stated", () => {
    const brief = compileBrief([MISSION()], {
      graph: { digest: "abc123def456", lines: ["- token_meter() — src/meter.py:L10  [2 links]"], nodeCount: 3, shown: 1, truncated: 0 },
    });
    assert.match(brief, /## CODE CONTEXT/);
    assert.match(brief, /graph abc123def456/, "the digest ties the section to an exact graph build");
    assert.match(brief, /token_meter\(\)/);
  });
});

describe("the night run's own brief carries the map — the wiring, not just the parts", () => {
  test("Supervisor.writeBrief injects CODE CONTEXT from the repo's graph", async () => {
    const { Supervisor } = await import("../src/supervise.js");
    const root = repoWithGraph(NODES, LINKS);
    mkdirSync(join(root, ".stwin"), { recursive: true });
    const events = [MISSION("improve the token meter")];
    const sup = new Supervisor({ log: { read: () => events, append: () => {} }, repo: root });
    sup.writeBrief();
    const brief = readFileSync(join(root, ".stwin", "brief.md"), "utf8");
    assert.match(brief, /## CODE CONTEXT/, "the night brief must carry the map when a graph exists");
    assert.match(brief, /token_meter\(\)/);
  });
});

describe("ledger recording invariants — doctor/pre-build must not erase the trail", () => {
  test("shouldRecordGraphIndex is true when digest is absent from ledger", () => {
    assert.equal(shouldRecordGraphIndex(null, { ok: true, built: false, digest: "abc" }), true);
    assert.equal(shouldRecordGraphIndex(undefined, { ok: true, built: true, digest: "abc" }), true);
    assert.equal(shouldRecordGraphIndex("abc", { ok: true, built: false, digest: "abc" }), false,
      "same digest already on ledger must not double-count");
    assert.equal(shouldRecordGraphIndex("old", { ok: true, built: false, digest: "new" }), true);
    assert.equal(shouldRecordGraphIndex(null, { ok: false }), false);
  });

  test("graphIndexEventPayload carries ranked CODE CONTEXT lines", () => {
    _resetGraphifyCache();
    const root = scratch("stwin-gi-payload-");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "meter.py"), "def token_meter():\n    return 1\n");
    const fakeRunner = () => ({ status: 127, error: new Error("ENOENT") });
    const g = ensureGraph(root, { runner: fakeRunner });
    const payload = graphIndexEventPayload(root, "fix the token meter", g);
    assert.ok(payload);
    assert.equal(payload.digest, g.digest);
    assert.ok(payload.code_context?.lines?.length >= 1);
    assert.match(payload.code_context.lines.join("\n"), /token_meter/);
    _resetGraphifyCache();
  });
});

describe("the ledger records what was indexed", () => {
  test("GraphIndexed folds into the state", () => {
    const s = fold([MISSION(), ev("GraphIndexed", { digest: "abc123", nodeCount: 3120, buildMs: 3400 })]);
    assert.equal(s.graph.digest, "abc123");
    assert.equal(s.graph.nodeCount, 3120);
  });

  test("a fresh graph is not rebuilt", () => {
    const root = repoWithGraph(NODES, LINKS);
    _resetGraphifyCache();
    let ran = 0;
    const fakeRunner = (cmd, args) => { if (args[0] !== "--version") ran++; return { status: 0, stdout: "", stderr: "" }; };
    const r = ensureGraph(root, { runner: fakeRunner });
    assert.equal(r.ok, true);
    assert.equal(r.built, false, "a fresh graph must not be rebuilt");
    assert.equal(ran, 0, "the runner must not have been invoked for a build");
    _resetGraphifyCache();
  });
});

// graphify decides freshness on content and skips writing when the AST is
// unchanged; `graphState` decides it on mtime. A source file whose mtime moved
// without its content changing — routine under iCloud — puts the two in
// disagreement, and the graph is then stale forever: `ensure` says "built",
// the very next `status` says stale, and every mission pays for a rebuild of a
// graph that was already correct. Observed on this repo 2026-08-11: two
// consecutive `graph ensure` runs left graph.json's mtime byte-identical while
// both printed "built".
describe("a build that wrote nothing still leaves the graph fresh", () => {
  /** A repo whose graph is older than its sources, as an unwritten rebuild leaves it. */
  function repoWithStaleGraph() {
    const root = repoWithGraph(NODES, LINKS);
    writeFileSync(join(root, "app.js"), "export const x = 1;\n");
    const old = new Date(Date.now() - 3600_000);
    utimesSync(join(root, "graphify-out", "graph.json"), old, old);
    return root;
  }

  test("graphify succeeds without rewriting: the graph reads fresh, not stale", () => {
    const root = repoWithStaleGraph();
    assert.equal(graphState(root).stale, true, "precondition: the graph starts stale");

    _resetGraphifyCache();
    // Succeeds and writes nothing — graphify's content cache, exactly.
    const silentRunner = () => ({ status: 0, stdout: "", stderr: "" });
    const r = ensureGraph(root, { runner: silentRunner });
    _resetGraphifyCache();

    assert.equal(r.ok, true);
    assert.equal(r.built, true, "a successful graphify run is a build");
    // The distinguishing observable: stale === false here, true without the fix.
    assert.equal(graphState(root).stale, false,
      "after a successful build the graph must read fresh, or every later run rebuilds it");
  });

  test("a failed graphify run does not mark a stale graph fresh", () => {
    const root = repoWithStaleGraph();
    const before = statSync(join(root, "graphify-out", "graph.json")).mtimeMs;

    _resetGraphifyCache();
    // Available, but the build fails: the native indexer takes over and writes.
    const failingRunner = (cmd, args) =>
      args[0] === "--version" ? { status: 0, stdout: "graphify 0.9.38\n" } : { status: 1, stderr: "boom" };
    ensureGraph(root, { runner: failingRunner });
    _resetGraphifyCache();

    const after = statSync(join(root, "graphify-out", "graph.json")).mtimeMs;
    assert.notEqual(after, before, "the native fallback must have rewritten the graph");
    assert.equal(graphState(root).stale, false, "and the rewrite leaves it fresh on its own");
  });
});

describe("a finished mission's archive is not the next mission's context", () => {
  /*
   * MEASURED 2026-08-22 (morning OV1). `archiveTerminalLedger` leaves the
   * finished ledger at `.stwin.<phase>-<id>-<ts>/` in the working tree. The
   * native walker skips dot-directories, but `graphify` — preferred when on
   * PATH — decides by `.gitignore`, and only THIS repo happens to list
   * `.stwin.completed-*`. On a stranger's repo mission one's brief.md was
   * indexed and handed to mission two, telling a worker its goal was the
   * previous mission's goal.
   */
  test("archived ledger nodes are dropped, live ones are kept", () => {
    const root = repoWithGraph(
      [
        { id: "live", label: "token meter", source_file: "src/meter.js", source_location: "L1" },
        { id: "archived", label: "MISSION mi_1 — FIRST GOAL alpha", source_file: ".stwin.completed-mi_1-171/brief.md", source_location: "L1" },
        { id: "nested", label: "token meter helper", source_file: "pkg/.stwin.abandoned-mi_2-9/notes/token.md", source_location: "L2" },
      ],
      [],
    );
    const ctx = graphContext(root, "token meter");
    const text = ctx.lines.join("\n");
    assert.match(text, /src\/meter\.js/);
    assert.doesNotMatch(text, /\.stwin\.completed-/, "the previous mission's brief must not be context");
    assert.doesNotMatch(text, /\.stwin\.abandoned-/, "nor a nested archive deeper in the tree");
    assert.doesNotMatch(text, /FIRST GOAL alpha/, "and certainly not its GOAL");
  });

  test("a path that merely mentions .stwin is not dropped", () => {
    /* The rule is a DIRECTORY segment `.stwin.<something>/`, not a substring:
     * a source file legitimately named after the runtime must survive. */
    const root = repoWithGraph(
      [
        { id: "a", label: "stwin adapter", source_file: "src/stwin.policy.js", source_location: "L1" },
        { id: "b", label: "stwin config", source_file: ".stwin/config.json", source_location: "L1" },
      ],
      [],
    );
    const text = graphContext(root, "stwin").lines.join("\n");
    assert.match(text, /src\/stwin\.policy\.js/);
    assert.match(text, /\.stwin\/config\.json/, "the LIVE ledger dir is not an archive");
  });
});
