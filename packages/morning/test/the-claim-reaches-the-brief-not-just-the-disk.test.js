// The claim reaches the brief, not just the disk.
//
// MEASURED BEFORE: `materializeContextPack` wrote `.stwin/context-pack.json`
// and nothing in stwin or morning read it; `founder-rulings.json` and
// `mission-history.json` were read by stwin's brief and written by nobody. So
// the founder's rulings and the history of this repository reached the disk
// and never a prompt. Asserted learnings (F-memory) had no path at all.
//
// Three layers, each with its own guard:
//   1. materializeBriefSeams writes what stwin reads, removes every seam first
//      (so a half-failed write leaves no stale one), never follows a symlink
//      out of the repository, and keeps at most 30 learnings
//   2. the vendored stwin reads exactly those files and compiles them into the
//      brief — the seam format both sides actually use, not a copy of it
//   3. runMission calls it with the claim's fields (watch.js → run.js), and
//      the log says UNKNOWN, not 0, when the cloud did not look for learnings

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, symlinkSync, lstatSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { materializeBriefSeams, briefSeamsLine, BRIEF_SEAMS, ASSERTED_LEARNINGS_CAP } from "../lib/knowledge-pack.js";
import { compileBrief } from "stwin/brief";
import { founderRulingsOf, missionHistoryOf, assertedLearningsOf } from "stwin/supervise";

const LIB = join(dirname(fileURLToPath(import.meta.url)), "..", "lib");
const LESSON = "the suite needs the fixtures directory built before npm test runs";

const PACK = {
  schema: "sessiontwin.context_pack.v1",
  task: { goal: "make the suite green", done_when: null, department_id: null, mission_id: "m4" },
  standing: { policies: [], rulings: [{ subject_kind: "verdict", ruling: "overridden", reason: "the page renders blank; this is not done" }] },
  history: { repo: "acme/app", missions: [{ mission_id: "m3", goal: "make the suite green", verdict: "FAIL", attempts: 2, human_touches: 1, regressions: null, ended_at: "2026-09-20T11:00:00Z" }] },
};
const LEARNED = [
  { mission_id: "m3", kind: "failure", statement: LESSON, verdict: "FAIL", created_at: "2026-09-20T10:00:00Z" },
  { mission_id: "m2", kind: "opinion", statement: "a kind outside the closed vocabulary of three", verdict: null },
];

const repos = [];
const repo = () => { const d = mkdtempSync(join(tmpdir(), "morning-seams-")); repos.push(d); return d; };
test.after(() => repos.forEach((d) => rmSync(d, { recursive: true, force: true })));
const read = (dir, rel) => JSON.parse(readFileSync(join(dir, rel), "utf8"));

describe("1 — the seams are written from the claim", () => {
  test("rulings and history from the pack; learnings from beside it, filtered to the closed vocabulary", () => {
    const dir = repo();
    const r = materializeBriefSeams(dir, { contextPack: PACK, assertedLearnings: LEARNED });
    assert.deepEqual(r.counts, { rulings: 1, history: 1, learnings: 1 });
    assert.deepEqual(read(dir, BRIEF_SEAMS.rulings).rows, PACK.standing.rulings);
    assert.deepEqual(read(dir, BRIEF_SEAMS.history).rows, PACK.history.missions);
    assert.deepEqual(read(dir, BRIEF_SEAMS.learnings).rows.map((l) => [l.kind, l.statement, l.verdict]), [["failure", LESSON, "FAIL"]]);
  });

  test("a seam the claim has no rows for is removed, so an earlier mission's rows cannot leak in", () => {
    const dir = repo();
    materializeBriefSeams(dir, { contextPack: PACK, assertedLearnings: LEARNED });
    const r = materializeBriefSeams(dir, { contextPack: { ...PACK, standing: null, history: null }, assertedLearnings: [] });
    assert.deepEqual(r.removed.sort(), Object.values(BRIEF_SEAMS).sort());
    for (const rel of Object.values(BRIEF_SEAMS)) assert.equal(existsSync(join(dir, rel)), false, rel);
  });

  // The pack carries nothing a model wrote; a learning is a model's sentence.
  // One stuffed INSIDE the pack must never reach the UNVERIFIED section as if
  // the claim had asserted it — only the claim's own field is read.
  test("learnings stuffed INSIDE the pack are not a learning: only the claim's own field is read", () => {
    const dir = repo();
    const r = materializeBriefSeams(dir, { contextPack: { ...PACK, asserted_learnings: LEARNED, learnings: LEARNED }, assertedLearnings: null });
    assert.equal(r.counts.learnings, 0);
    assert.equal(existsSync(join(dir, BRIEF_SEAMS.learnings)), false, "a model's sentence rode in on the pack");
  });

  test("an explicit order (the local index's ranking) wins over the claim's", () => {
    const dir = repo();
    const second = { mission_id: "m2", kind: "assumption", statement: "the staging database is reset every night at two" };
    materializeBriefSeams(dir, { assertedLearnings: [LEARNED[0], second], learnings: [second, LEARNED[0]] });
    assert.deepEqual(read(dir, BRIEF_SEAMS.learnings).rows.map((l) => l.mission_id), ["m2", "m3"]);
  });

  test("a write that fails halfway leaves no earlier mission's seam behind", () => {
    const dir = repo();
    mkdirSync(join(dir, ".stwin"), { recursive: true });
    const OLD = "EARLIER MISSION ROW";
    // The first seam cannot be written (a directory, standing in for ENOSPC);
    // the other two hold an earlier claim's rows.
    mkdirSync(join(dir, BRIEF_SEAMS.rulings));
    for (const rel of [BRIEF_SEAMS.history, BRIEF_SEAMS.learnings]) writeFileSync(join(dir, rel), JSON.stringify({ rows: [{ statement: OLD }] }));
    const r = materializeBriefSeams(dir, { contextPack: PACK, assertedLearnings: LEARNED });
    assert.ok(r.error, "the failed write is reported");
    for (const rel of [BRIEF_SEAMS.history, BRIEF_SEAMS.learnings]) {
      const p = join(dir, rel);
      assert.equal(existsSync(p) && readFileSync(p, "utf8").includes(OLD), false, `${rel} still carries the earlier mission`);
    }
  });

  test("a seam that is a symlink is unlinked, never followed out of the repository", () => {
    const dir = repo();
    const outside = repo();
    const target = join(outside, "someone-elses-file.json");
    writeFileSync(target, "UNTOUCHED");
    mkdirSync(join(dir, ".stwin"), { recursive: true });
    for (const rel of Object.values(BRIEF_SEAMS)) symlinkSync(target, join(dir, rel));
    const r = materializeBriefSeams(dir, { contextPack: PACK, assertedLearnings: LEARNED });
    assert.equal(r.error, undefined);
    assert.equal(readFileSync(target, "utf8"), "UNTOUCHED");
    for (const rel of Object.values(BRIEF_SEAMS)) assert.equal(lstatSync(join(dir, rel)).isSymbolicLink(), false, rel);
    assert.deepEqual(read(dir, BRIEF_SEAMS.rulings).rows, PACK.standing.rulings);
  });

  test("a .stwin that resolves outside the repository is refused: nothing written, nothing removed there", () => {
    const dir = repo();
    const outside = repo();
    writeFileSync(join(outside, "founder-rulings.json"), "UNTOUCHED");
    symlinkSync(outside, join(dir, ".stwin"));
    const r = materializeBriefSeams(dir, { contextPack: { ...PACK, standing: null }, assertedLearnings: LEARNED });
    assert.match(r.error, /outside/);
    assert.deepEqual(r.written, []);
    assert.equal(readFileSync(join(outside, "founder-rulings.json"), "utf8"), "UNTOUCHED");
    assert.deepEqual(readdirSync(outside), ["founder-rulings.json"]);
  });

  test("an oversized claim is cut to the cloud's cap", () => {
    const dir = repo();
    const many = Array.from({ length: ASSERTED_LEARNINGS_CAP + 12 }, (_, i) => ({ mission_id: `m${i}`, kind: "learning", statement: `learning number ${i} about this repository` }));
    const r = materializeBriefSeams(dir, { assertedLearnings: many });
    assert.equal(ASSERTED_LEARNINGS_CAP, 30);
    assert.equal(r.counts.learnings, 30);
    assert.deepEqual(read(dir, BRIEF_SEAMS.learnings).rows.map((l) => l.mission_id), many.slice(0, 30).map((l) => l.mission_id));
  });

  test("it never throws and never refuses", () => {
    const r = materializeBriefSeams("/dev/null/cannot-exist", { contextPack: PACK, assertedLearnings: LEARNED });
    assert.ok(r.error, "the failure is reported");
    assert.deepEqual(materializeBriefSeams(repo(), {}).written, []);
  });
});

describe("2 — the vendored stwin reads exactly what morning wrote", () => {
  const LEDGER = [{ seq: 1, type: "MissionCreated", ts: new Date(0).toISOString(), payload: {
    id: "mi_X", goal: "make the suite green",
    contract: { outcomes: [{ id: "tests", run: "npm test" }], invariants: [], maxRepairs: 3 },
    policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }, constraints: [],
  } }];
  const brief = (dir) => compileBrief(LEDGER, {
    rulings: founderRulingsOf(dir), history: missionHistoryOf(dir), learnings: assertedLearningsOf(dir),
  });

  test("all three sections reach the brief, the learning under UNVERIFIED", () => {
    const dir = repo();
    materializeBriefSeams(dir, { contextPack: PACK, assertedLearnings: LEARNED });
    const text = brief(dir);
    assert.ok(text.includes("the page renders blank; this is not done"));
    assert.ok(text.includes("- [FAIL] 2026-09-20"));
    assert.match(text, /^## ASSERTED BY A MODEL AFTER OTHER MISSIONS ON THIS REPOSITORY — UNVERIFIED$/m);
    assert.ok(text.includes(`- [failure] ${LESSON}  (mission m3, verdict FAIL)`));
  });

  test("the falsification: a claim without the row, and the next brief no longer carries it", () => {
    const dir = repo();
    materializeBriefSeams(dir, { contextPack: PACK, assertedLearnings: LEARNED });
    assert.ok(brief(dir).includes(LESSON));
    materializeBriefSeams(dir, { contextPack: PACK, assertedLearnings: [] });
    assert.equal(brief(dir).includes(LESSON), false);
  });
});

describe("3 — the claim's fields reach runMission", () => {
  test("learnings the cloud did not look for are UNKNOWN with their reason, never 0", () => {
    const counts = { rulings: 1, history: 2, learnings: 0 };
    assert.equal(briefSeamsLine(counts, { assertedLearnings: [] }), "brief seams: 1 ruling(s) · 2 earlier mission(s) · 0 asserted learning(s)");
    for (const status of ["no_repo", "not_deployed", "load_failed"]) {
      assert.equal(briefSeamsLine(counts, { assertedLearnings: null, status }), `brief seams: 1 ruling(s) · 2 earlier mission(s) · asserted learnings UNKNOWN (${status})`);
    }
    assert.equal(briefSeamsLine(counts, {}), "brief seams: 1 ruling(s) · 2 earlier mission(s) · asserted learnings UNKNOWN (absent)");
  });

  test("watch passes asserted_learnings and its status; run ranks, then writes the seams with the claim's pack", () => {
    const watch = readFileSync(join(LIB, "watch.js"), "utf8");
    assert.match(watch, /assertedLearnings: Array\.isArray\(claimed\.asserted_learnings\) \? claimed\.asserted_learnings : null,/);
    assert.match(watch, /assertedLearningsStatus: claimed\.asserted_learnings_status \|\| null,/);
    const run = readFileSync(join(LIB, "run.js"), "utf8");
    assert.match(run, /\n  assertedLearningsStatus = null,\n\}\) \{/, "runMission takes the status");
    const line = run.indexOf("briefSeamsLine(seams.counts, { assertedLearnings, status: assertedLearningsStatus })");
    assert.ok(line > 0, "the run log's seam line says UNKNOWN when the cloud did not look");
    assert.equal(/\$\{seams\.counts\.learnings\} asserted learning/.test(run), false, "no second, unconditional count of learnings");
    const rank = run.indexOf("const ranking = await rankLearnings(assertedLearnings, { query: goal });");
    const seams = run.indexOf("materializeBriefSeams(repo, { contextPack, assertedLearnings, learnings: ranking.rows })");
    const launch = run.indexOf("await stwinAsync(runArgs", rank);
    assert.ok(rank > 0 && seams > rank, "ranking must precede the write that uses it");
    assert.ok(launch > seams, "the seams must be on disk before `stwin run` launches the participant and compiles its brief");
  });
});
