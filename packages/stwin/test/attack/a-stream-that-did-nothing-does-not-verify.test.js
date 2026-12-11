// A fleet stream's `done_when` can only ever name a whole-repo verifier, because
// nothing that arrived over the wire may become a command. Against a healthy
// repo every whole-repo verifier is already true at `start` — so the per-stream
// mission is refused as misspecified and the fleet never runs — and a repo-wide
// suite would grade a stream that never wrote a line inside its own prefix.
//
// The distinguishing observable is the `stream-touched` outcome: FAIL when
// nothing changed under the stream's own `path_prefix`, PASS when something did,
// INCONCLUSIVE when there is no base revision to diff against. Never absent.

import assert from "node:assert/strict";
import { test, describe } from "node:test";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { verify, PREDICATE_KINDS } from "../../src/verify.js";
import { check } from "../../src/lifecycle.js";
import { streamContract, StreamsInvalid } from "../../src/fleet/parse-streams.js";

function repo() {
  const d = mkdtempSync(join(tmpdir(), "changes-under-"));
  const g = (...a) => spawnSync("git", a, { cwd: d, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "t@t.dev");
  g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  mkdirSync(join(d, "svc-a"), { recursive: true });
  mkdirSync(join(d, "svc-b"), { recursive: true });
  writeFileSync(join(d, "svc-a", "main.js"), "export const A = 1;\n");
  writeFileSync(join(d, "svc-b", "main.js"), "export const B = 1;\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: d, encoding: "utf8" }).stdout.trim();
  assert.match(base, /^[0-9a-f]{40}$/, "harness failure: no base revision");
  return { d, base, commit: (rel, body) => {
    writeFileSync(join(d, rel), body);
    g("add", "-A");
    g("commit", "-q", "-m", "work");
  } };
}

const contractFor = (prefix) => ({
  independence: "required",
  invariants: [{ id: "stream-touched", assert: "changes_under", paths: [prefix] }],
  outcomes: [],
});

describe("changes_under — the mirror of no_changes_under", () => {
  test("a stream that changed nothing under its own prefix FAILs, and the refusal says so", () => {
    const { d, base } = repo();
    const r = verify(contractFor("svc-a"), d, { executor: "agent", verifier: "v", baseRev: base });
    assert.equal(r.verdict, "FAIL");
    assert.equal(r.results[0].status, "FAIL");
    assert.match(r.results[0].detail, /nothing changed under svc-a/);
    assert.match(r.results[0].detail, /did no work of its own/);
    rmSync(d, { recursive: true, force: true });
  });

  test("work in a *different* stream's prefix does not satisfy this stream", () => {
    // The half of the defect a repo-wide `npm test` cannot see.
    const { d, base, commit } = repo();
    commit("svc-b/main.js", "export const B = 2;\n");
    const r = verify(contractFor("svc-a"), d, { executor: "agent", verifier: "v", baseRev: base });
    assert.equal(r.verdict, "FAIL", "svc-b's work must not verify svc-a");
    rmSync(d, { recursive: true, force: true });
  });

  test("a stream that did write under its prefix PASSes, and the detail names the path", () => {
    const { d, base, commit } = repo();
    commit("svc-a/main.js", "export const A = 2;\n");
    const r = verify(contractFor("svc-a"), d, { executor: "agent", verifier: "v", baseRev: base });
    assert.equal(r.verdict, "PASS");
    assert.match(r.results[0].detail, /svc-a\/main\.js/);
    rmSync(d, { recursive: true, force: true });
  });

  test("no base revision is INCONCLUSIVE — never PASS, never FAIL", () => {
    const { d, commit } = repo();
    commit("svc-a/main.js", "export const A = 3;\n");
    const r = verify(contractFor("svc-a"), d, { executor: "agent", verifier: "v" });
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.equal(r.results[0].status, "INCONCLUSIVE");
    assert.match(r.results[0].detail, /no base revision recorded/);
    rmSync(d, { recursive: true, force: true });
  });

  test("an unrunnable diff is INCONCLUSIVE, not PASS", () => {
    // A base revision that does not exist: the diff errors. It must not be read
    // as "nothing changed" (FAIL) and above all not as PASS.
    const { d } = repo();
    const r = verify(contractFor("svc-a"), d, {
      executor: "agent", verifier: "v",
      baseRev: "0000000000000000000000000000000000000000",
    });
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.match(r.results[0].detail, /could not diff/);
    rmSync(d, { recursive: true, force: true });
  });
});

describe("streamContract composes a contract that is false-now and true-after", () => {
  test("it emits stream-touched over the stream's own path_prefix, plus the run", () => {
    const c = streamContract("npm test", "svc-a");
    const touched = c.outcomes.find((o) => o.id === "stream-touched");
    assert.ok(touched, "the contract must carry the stream-touched outcome");
    assert.equal(touched.assert, "changes_under");
    assert.deepEqual(touched.paths, ["svc-a"]);

    const ok = c.outcomes.find((o) => o.id === "stream-ok");
    assert.ok(ok, "the run predicate must survive");
    assert.equal(ok.run, "npm test");
    assert.deepEqual(ok.expect, { exit: 0 });
  });

  test("against an untouched repo the composed contract is FAIL — misspecified no more", () => {
    // The whole point: `true` is a done_when that is already satisfied at start.
    // Composition is what makes the mission startable and honestly gradeable.
    const { d, base } = repo();
    const c = { ...streamContract("test -d .", "svc-a"), invariants: [], independence: "required" };   // Round 4: `true` is no check by construction; `test -d .` is answered by the verifier itself
    const before = verify(c, d, { executor: "agent", verifier: "v", baseRev: base });
    assert.equal(before.verdict, "FAIL", "a stream that has done nothing must not verify");

    spawnSync("git", ["-C", d, "log", "-1"], { stdio: "ignore" });
    writeFileSync(join(d, "svc-a", "main.js"), "export const A = 9;\n");
    spawnSync("git", ["add", "-A"], { cwd: d, stdio: "ignore" });
    spawnSync("git", ["commit", "-q", "-m", "stream work"], { cwd: d, stdio: "ignore" });

    const after = verify(c, d, { executor: "agent", verifier: "v", baseRev: base });
    assert.equal(after.verdict, "PASS", "and once it has done its own work, it must");
    rmSync(d, { recursive: true, force: true });
  });

  test("the composed contract is not satisfied by another stream's commit", () => {
    // Same guard as above, one layer down: at the contract level, not the
    // predicate level. A repo-wide `paths` here would read svc-b's work as
    // svc-a's and grade a stream that did nothing.
    const { d, base, commit } = repo();
    const c = { ...streamContract("test -d .", "svc-a"), invariants: [], independence: "required" };   // Round 4: `true` is no check by construction; `test -d .` is answered by the verifier itself
    commit("svc-b/main.js", "export const B = 7;\n");
    const r = verify(c, d, { executor: "agent", verifier: "v", baseRev: base });
    assert.equal(r.verdict, "FAIL", "svc-b's commit must not verify the svc-a stream");
    rmSync(d, { recursive: true, force: true });
  });

  test("a caller that omits path_prefix is refused, not quietly given the old contract", () => {
    assert.throws(() => streamContract("npm test"), StreamsInvalid);
    assert.throws(() => streamContract("npm test", ""), /path_prefix/);
  });
});

// Rule 6, and this repo's one defect class. `changes_under` was implemented and
// executable and *not named in PREDICATE_KINDS*, so `contract-executable`
// refused every fleet stream at DRAFT→PLANNED: "mission cannot be planned".
// The predicate-level tests above were all green while the feature was dead.
// This is the guard at the layer the defect lived at.
describe("the composed stream contract can actually be planned", () => {
  test("changes_under is a kind the runtime admits", () => {
    assert.ok(PREDICATE_KINDS.includes("changes_under"),
      "a predicate PREDICATE_KINDS does not name cannot be planned, however well it runs");
  });

  test("DRAFT → PLANNED is allowed for a real streamContract", () => {
    const contract = streamContract("npm test", "svc-a");
    const ctx = {
      state: {
        goal: "do the alpha stream's work",
        contract,
        policy: { rules: [] },
        budget: { usd: 1, wallClockMs: 1000, irreversibleEffects: 0, blastRadius: { repos: ["repo"] } },
      },
    };
    const r = check("DRAFT", "PLANNED", ctx);
    assert.equal(r.ok, true,
      `the fleet's own contract must be plannable — refused by: ${JSON.stringify(r.failed || r)}`);
  });
});
