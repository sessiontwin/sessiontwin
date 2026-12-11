// The demo runs on node and git alone.
//
// Until 2026-10-19 the fixture was Python (`src/**/*.py`, `tests/*.py`), its
// done-when was `python3 -m unittest`, and `demo/bootstrap.sh` and
// `demo/failure.sh` called python3 to count and to read the ledger. A stranger
// running `npx … demo` on a machine without python3 got a verifier that could
// not run the contract, and no demo. `src/demo.js` now drives the run in Node,
// and the fixture and its tests are JavaScript.
//
// WHAT THIS FILE PROVES, AND WHAT IT DOES NOT.
//
// It proves the Node driver reaches the three moments the demo exists for, in
// order — the claim of done REJECTED by a check the agent does not control,
// then COMPLETE after the repair, then the chain intact — and that the exit
// code says so only when the ledger agrees.
//
// On ANY host it also proves that nothing the run recorded names python: not
// the contract the verifier graded, not a verdict, not an effect, not a file
// left in the scratch repository. A done-when that grows `&& python3 …` is
// caught here even where python3 exists and the call would succeed.
//
// It does NOT, by itself, prove python3 is never touched. A call nobody
// records — a test that spawns python3 itself, say — succeeds silently on a
// host that has it. Taking python3 off PATH would not settle that either: the
// verifier also looks in system directories (SYSTEM_BIN_DIRS in src/verify.js).
// That part of the absence claim is only measured by running this file
// somewhere python3 does not exist at all; on any other host the diagnostic
// below says which half was measured.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";
import { gradeLedger } from "../src/demo.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEMO = join(ROOT, "src", "demo.js");
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const filesUnder = (dir, acc = []) => {
  for (const n of readdirSync(dir)) {
    if (n === ".git" || n === "node_modules") continue;
    const f = join(dir, n);
    statSync(f).isDirectory() ? filesUnder(f, acc) : acc.push(f);
  }
  return acc;
};

const pythonHere = ["python3", "python"].filter((p) => {
  const r = spawnSync(p, ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
});

describe("the demo, driven by src/demo.js", () => {
  test("is refused, then completes, then shows an intact chain — in that order", (t) => {
    t.diagnostic(pythonHere.length
      ? `python on this host (${pythonHere.join(", ")}): this run proves order and that no recorded command names python; an unrecorded python call is NOT_MEASURED here`
      : "no python3 or python on this host: the run below needed none");

    const base = scratch("stwin-demo-nopy-");
    const r = spawnSync(process.execPath, [DEMO, "--fast", "--repo", join(base, "repo")], {
      cwd: base,
      // TMPDIR: the driver's own log directory lands in this test's scratch, so
      // it is removed with it.
      env: scrubbedStwinEnv({ TMPDIR: base, TMP: base, TEMP: base, WHO: "gpt-5-codex" }),
      encoding: "utf8",
      timeout: 120_000,
    });
    const out = strip(`${r.stdout || ""}${r.stderr || ""}`);
    assert.equal(r.status, 0, `the demo exited ${r.status}:\n${out.slice(-3000)}`);

    const at = (needle, from = 0) => out.indexOf(needle, from);
    const rejected = at("✗ REJECTED");
    assert.ok(rejected >= 0, `the claim of done was never refused:\n${out.slice(-3000)}`);
    const complete = at("✓ COMPLETE", rejected);
    assert.ok(complete > rejected, `no COMPLETE after the REJECTED:\n${out.slice(rejected, rejected + 3000)}`);
    const intact = at("chain intact", complete);
    assert.ok(intact > complete, `no "chain intact" after the COMPLETE:\n${out.slice(complete, complete + 3000)}`);

    // The refusal is for the reason the story gives: the tests failed on a
    // clean checkout, not something else that happens to print REJECTED.
    assert.match(out.slice(rejected, complete), /tests\s*\n\s*not ok \d+ - a stored token/,
      "the refusal must name the stored-token tests the mechanical migration broke");

    // The fixture's ignore file ships as `gitignore` (npm drops `.gitignore`)
    // and the driver restores it. Without that, the participant's first
    // `git add -A` commits the mission's own ledger into the repository.
    const repo = join(base, "repo");
    assert.equal(must("git", ["ls-files", ".stwin"], { cwd: repo }).stdout.trim(), "",
      "the scratch repo committed its own .stwin/ — the fixture's gitignore was not restored");

    // Nothing the run recorded names python. The ledger holds the contract the
    // verifier graded (MissionCreated), every verdict's command and output, and
    // every effect's target; the repository holds whatever the run wrote.
    const ledger = readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8");
    assert.ok(ledger.includes("VerificationVerdict"), "the ledger holds no verdict — the scan below would be vacuous");
    const named = ledger.split("\n").filter((l) => /python/i.test(l));
    assert.deepEqual(named.map((l) => l.slice(0, 200)), [],
      "the run recorded a command or output naming python");
    const py = filesUnder(repo).filter((f) => /\.py$/.test(f));
    assert.deepEqual(py, [], "the run left python files in the scratch repository");
  });
});

describe("the driver's exit code is graded from the ledger", () => {
  const verdict = (status) => ({ type: "VerificationVerdict",
    payload: { verdict: status, results: [{ id: "tests", status }] } });
  const completed = { type: "MissionCompleted", payload: { verdict: "PASS" } };

  test("refused, then completed: nothing to report", () => {
    assert.deepEqual(gradeLedger([verdict("FAIL"), verdict("PASS"), completed]), []);
  });

  test("completed with no refusal is not the demo", () => {
    assert.match(gradeLedger([verdict("PASS"), completed]).join(), /never refused/);
  });

  test("refused and never completed is not the demo", () => {
    assert.match(gradeLedger([verdict("FAIL")]).join(), /never completed/);
  });

  test("an empty ledger is two failures, not a pass", () => {
    assert.equal(gradeLedger([]).length, 2);
  });
});

describe("the fixture carries no python", () => {
  // Both the committed fixture and the one on disk: `src/demo.js` copies the
  // working tree, so an uncommitted python done-when is the one a run would
  // grade, and HEAD alone would not see it.
  const runs = (contract) => [...(contract.outcomes || []), ...(contract.invariants || [])]
    .map((o) => o.run).filter((r) => typeof r === "string");

  test("no fixture file is python, committed or on disk", () => {
    const tracked = must("git", ["ls-files", "demo/fixture"], { cwd: ROOT }).stdout.trim().split("\n");
    assert.ok(tracked.length > 1, "git ls-files saw no fixture — the check below would be vacuous");
    assert.deepEqual(tracked.filter((f) => /\.py$/.test(f)), []);
    assert.deepEqual(filesUnder(join(ROOT, "demo", "fixture")).filter((f) => /\.py$/.test(f)), []);
  });

  for (const [where, read] of [
    ["HEAD", () => must("git", ["show", "HEAD:./demo/fixture/contract.json"], { cwd: ROOT }).stdout],
    ["the working tree", () => readFileSync(join(ROOT, "demo", "fixture", "contract.json"), "utf8")],
  ]) {
    test(`the done-when in ${where} runs node, and no command names python`, () => {
      const contract = JSON.parse(read());
      const tests = contract.outcomes.find((o) => o.id === "tests");
      assert.match(tests.run, /^node --test /);
      const all = runs(contract);
      assert.ok(all.length > 0, "the contract runs no command — the check below would be vacuous");
      assert.deepEqual(all.filter((r) => /python/i.test(r)), []);
    });
  }
});

describe("demo/failure.sh builds no python repository", () => {
  // Its throwaway repos were calc.py with a unittest suite until 2026-10-19,
  // and init picked `python3 -m unittest` for them: `demo:vacuous` could not
  // show its defect on a machine without python3. `git grep python3` did not
  // see that — the script never spelled the interpreter, init did.
  test("fresh_repo writes javascript and a package.json test script", () => {
    const src = readFileSync(join(ROOT, "demo", "failure.sh"), "utf8");
    const body = src.slice(src.indexOf("fresh_repo() {"), src.indexOf("\n}\n", src.indexOf("fresh_repo() {")));
    assert.ok(body.length > 20, "fresh_repo() not found in demo/failure.sh");
    assert.doesNotMatch(body, /\.py\b|unittest|python/i);
    assert.match(body, /package\.json/);
    assert.match(body, /node --test/);
  });
});
