/**
 * SEC-10. A DECLARED EXPECTED EXIT IS GRADED.
 *
 * `expect: { exit: N }` is written by the demo fixture, by
 * `src/fleet/parse-streams.js` and by the test helpers — and the verifier never
 * read it. Exit 0 was PASS whatever the contract said, so the natural negative
 * check `{ run: "grep -q SECRET config.txt", expect: { exit: 1 } }` graded PASS
 * exactly when SECRET was committed.
 *
 * Distinguishing observable: the verdict on a repository where SECRET IS
 * present. Broken: PASS. Fixed: FAIL. And where it is absent: broken FAIL
 * (grep exits 1, which the old verifier read as failure), fixed PASS.
 *
 * Rule 11 — the inputs that would make `expect` stop being a check rather than
 * fail (an unknown key, a string, 1.5, 256, null) are refused: INCONCLUSIVE at
 * the verifier, and `stwin start` refuses the contract before a mission exists.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { verify } from "../../src/verify.js";
import { ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "bin", "stwin.js");
const SHIPPED_POLICY = readFileSync(join(ROOT, "stwin.policy.json"), "utf8");
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-expect-exit-"));
  made.push(dir);
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  for (const [f, body] of Object.entries(files)) writeFileSync(join(dir, f), body);
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "seed"], { cwd: dir, stdio: "ignore" });
  return dir;
}

const graded = (dir, pred) => {
  const r = verify({ outcomes: [{ id: "p", ...pred }], invariants: [] }, dir, { executor: "participant", verifier: "independent" });
  return { verdict: r.verdict, res: r.results.find((x) => x.id === "p") };
};

describe("SEC-10 — expect.exit is honoured", () => {
  test("THE DEFECT: expect.exit 1 on a grep that finds SECRET is a FAIL, not a PASS", () => {
    const { verdict, res } = graded(repo({ "config.txt": "token=SECRET\n" }), { run: "grep -q SECRET config.txt", expect: { exit: 1 } });
    assert.equal(res.status, "FAIL", `SECRET is committed; the check expects grep to exit 1; got ${res.status}: ${res.detail}`);
    assert.equal(verdict, "FAIL");
    assert.match(res.detail, /exited 0; this check expects exit 1/);
  });

  test("expect.exit 1 on a grep that does not find SECRET is a PASS", () => {
    const { verdict, res } = graded(repo({ "config.txt": "token=redacted\n" }), { run: "grep -q SECRET config.txt", expect: { exit: 1 } });
    assert.equal(res.status, "PASS", `${res.status}: ${res.detail}`);
    assert.equal(verdict, "PASS");
  });

  test("an exit other than the expected non-zero one is a FAIL that names both", () => {
    const { res } = graded(repo({ "x.txt": "x\n" }), { run: "grep -q SECRET no-such-file.txt", expect: { exit: 1 } });
    assert.equal(res.status, "FAIL", `${res.status}: ${res.detail}`);
    assert.match(res.detail, /exited 2; this check expects exit 1/);
  });

  test("expect.exit 0 and no expect at all keep the long-standing meaning", () => {
    const dir = repo({ "done.txt": "x\n" });
    assert.equal(graded(dir, { run: "test -f done.txt", expect: { exit: 0 } }).res.status, "PASS");
    assert.equal(graded(dir, { run: "test -f done.txt" }).res.status, "PASS");
    assert.equal(graded(dir, { run: "test -f missing.txt", expect: { exit: 0 } }).res.status, "FAIL");
  });

  for (const expect of [{ status: 1 }, { exit: "1" }, { exit: 1.5 }, { exit: 256 }, { exit: -1 }, null, 1, [1]]) {
    test(`an expectation this verifier cannot grade is INCONCLUSIVE, never PASS: ${JSON.stringify(expect)}`, () => {
      const { verdict, res } = graded(repo({ "done.txt": "x\n" }), { run: "test -f done.txt", expect });
      assert.equal(res.status, "INCONCLUSIVE", `${res.status}: ${res.detail}`);
      assert.notEqual(verdict, "PASS");
      assert.match(res.detail, /cannot grade — `expect/);
    });
  }
});

describe("SEC-10 round 2 — a key the verifier does not grade is not silently dropped", () => {
  for (const pred of [
    { run: "grep -q SECRET config.txt", exit: 1 },
    { run: "grep -q SECRET config.txt", expects: { exit: 1 } },
    { run: "grep -q SECRET config.txt", expect_exit: 1 },
    { run: "grep -q SECRET config.txt", max: 0 },
    { assert: "grep_count", path: ".", pattern: "SECRET", max: 0, exit: 1 },
  ]) {
    test(`INCONCLUSIVE, never PASS: ${JSON.stringify(pred)}`, () => {
      const { verdict, res } = graded(repo({ "config.txt": "token=SECRET\n" }), pred);
      assert.equal(res.status, "INCONCLUSIVE", `${res.status}: ${res.detail}`);
      assert.notEqual(verdict, "PASS");
      assert.match(res.detail, /does not grade/);
    });
  }

  test("the annotations this repository's own writers stamp are still accepted", () => {
    const dir = repo({ "done.txt": "x\n" });
    const r = graded(dir, { run: "test -f done.txt", timeout_ms: 60000, provenance: "local", from: "package.json",
      baseline: "PASS", typed: { verifier: "repo-tests" }, synthesized: false, pass_label: "x", note: "n" });
    assert.equal(r.res.status, "PASS", r.res.detail);
    const structural = graded(dir, { assert: "changes_under", paths: ["."], note: "n" }).res;
    assert.doesNotMatch(String(structural.detail), /does not grade/, `init.js's own "work" predicate was refused: ${structural.detail}`);
  });
});

// SEC-10 round 3. A constraint with a `run` is graded like an outcome — and
// src/constraint.js dropped every key but id/run/provenance on the way, so
// `expect` on a constraint never reached the grader. Observable: the
// constraint's status with SECRET committed. Broken: PASS. Fixed: FAIL.
const constrained = (dir, c) => {
  const r = verify({ outcomes: [{ id: "ok", run: "test -f config.txt" }], invariants: [], constraints: [c] }, dir,
    { executor: "participant", verifier: "independent" });
  return { verdict: r.verdict, res: r.results.find((x) => x.id !== "ok") };
};

describe("SEC-10 round 3 — a constraint is graded and refused exactly like an outcome", () => {
  test("THE DEFECT: a constraint expecting grep to exit 1 FAILs when SECRET is committed", () => {
    const { verdict, res } = constrained(repo({ "config.txt": "token=SECRET\n" }),
      { id: "no-secret", text: "never commit SECRET", run: "grep -q SECRET config.txt", expect: { exit: 1 } });
    assert.equal(res?.status, "FAIL", `${res?.status}: ${res?.detail}`);
    assert.notEqual(verdict, "PASS");
  });

  test("and PASSes when it is not", () => {
    const { res } = constrained(repo({ "config.txt": "token=x\n" }),
      { id: "no-secret", run: "grep -q SECRET config.txt", expect: { exit: 1 } });
    assert.equal(res?.status, "PASS", `${res?.status}: ${res?.detail}`);
  });

  for (const c of [
    { id: "c", run: "grep -q SECRET config.txt", exit: 1 },
    { id: "c", run: "grep -q SECRET config.txt", expects: { exit: 1 } },
    { id: "c", run: "grep -q SECRET config.txt", expect: { exit: "1" } },
    { id: "c", run: "grep -q SECRET config.txt", timeout_ms: "soon" },
  ]) {
    test(`a constraint the verifier cannot grade is INCONCLUSIVE, never PASS: ${JSON.stringify(c)}`, () => {
      const { verdict, res } = constrained(repo({ "config.txt": "token=SECRET\n" }), c);
      assert.equal(res?.status, "INCONCLUSIVE", `${res?.status}: ${res?.detail}`);
      assert.notEqual(verdict, "PASS");
    });
  }

  test("prose constraints and the shape init.js writes are unchanged", () => {
    const dir = repo({ "config.txt": "x\n" });
    const r = verify({ outcomes: [{ id: "ok", run: "test -f config.txt" }], invariants: [],
      constraints: ["be kind", { id: "constraint-2", text: "no SECRET", run: null }, { text: "t", run: "test -f config.txt", provenance: "local", timeout_ms: 60000 }] },
      dir, { executor: "participant", verifier: "independent" });
    assert.equal(r.verdict, "PASS", JSON.stringify(r.results));
  });
});

describe("SEC-10 round 3 — a known key with a value of the wrong type is refused", () => {
  for (const pred of [
    { run: "test -f done.txt", timeout_ms: "soon" },
    { run: "test -f done.txt", timeout_ms: 0 },
    { run: "test -f done.txt", timeout_ms: 1.5 },
    { run: "test -f done.txt", timeout_ms: 1e12 },
    { run: "test -f done.txt", shell: "yes" },
    { run: "test -f done.txt", note: { exit: 1 } },
    { run: "test -f done.txt", synthesized: "false" },
    { run: "test -f done.txt", typed: "repo-tests" },
    { run: "test -f done.txt", typed: null },
    { run: "test -f done.txt", typed: ["repo-tests"] },
    { run: "test -f done.txt", pass_label: 5 },
  ]) {
    test(`INCONCLUSIVE, never PASS: ${JSON.stringify(pred)}`, () => {
      const { verdict, res } = graded(repo({ "done.txt": "x\n" }), pred);
      assert.equal(res.status, "INCONCLUSIVE", `${res.status}: ${res.detail}`);
      assert.notEqual(verdict, "PASS");
    });
  }
});

describe("SEC-10 — stwin start refuses an ungradable expectation (the CLI layer)", () => {
  for (const [label, c] of [
    ["a constraint with a top-level exit", { id: "c", run: "grep -q SECRET config.txt", exit: 1 }],
    ["a constraint with a string expect.exit", { id: "c", run: "grep -q SECRET config.txt", expect: { exit: "1" } }],
    ["a constraint with an unknown key", { id: "c", text: "x", severity: "high" }],
    ["a prose constraint carrying expect", { id: "c", text: "x", expect: { exit: 1 } }],
  ]) {
    test(`${label} — refused before a mission exists`, () => {
      const dir = repo({
        "contract.json": JSON.stringify({ version: 1, constraints: [c], invariants: [], independence: "required", maxRepairs: 1,
          outcomes: [{ id: "ok", run: "test -f done.txt" }] }),
        "stwin.policy.json": SHIPPED_POLICY,
      });
      const keys = mkdtempSync(join(tmpdir(), "stwin-expect-exit-keys-"));
      made.push(keys);
      const env = scrubbedStwinEnv({ STWIN_REPO: dir, STWIN_KEY_HOME: keys, STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" });
      const r = ran("node", [CLI, "start", "make done.txt"], { cwd: dir, env }, "stwin start");
      const out = r.stdout + r.stderr;
      assert.notEqual(r.status, 0, `accepted: ${out.slice(0, 800)}`);
      assert.match(out, /cannot be used as a contract/, out.slice(0, 800));
      assert.match(out, /constraints\[0\]/);
      assert.equal(existsSync(join(dir, ".stwin", "events.jsonl")), false);
    });
  }

  for (const [label, expect, shouldStart, extra = {}] of [
    ["an unknown key", { status: 1 }, false],
    ["a string exit", { exit: "1" }, false],
    ["a top-level exit beside run", undefined, false, { exit: 1 }],
    ["a misspelled expects", undefined, false, { expects: { exit: 1 } }],
    ["a timeout that is not a number", undefined, false, { timeout_ms: "soon" }],
    ["a valid non-zero exit", { exit: 1 }, true],
  ]) {
    test(`${label}: ${JSON.stringify(expect)} — ${shouldStart ? "starts" : "refused before a mission exists"}`, () => {
      const dir = repo({
        "contract.json": JSON.stringify({ version: 1, constraints: [], invariants: [], independence: "required", maxRepairs: 1,
          outcomes: [{ id: "no-secret", run: "grep -q SECRET config.txt", ...(expect === undefined ? {} : { expect }), ...extra }] }),
        "config.txt": "token=SECRET\n",
        "stwin.policy.json": SHIPPED_POLICY,
      });
      const keys = mkdtempSync(join(tmpdir(), "stwin-expect-exit-keys-"));
      made.push(keys);
      const env = scrubbedStwinEnv({ STWIN_REPO: dir, STWIN_KEY_HOME: keys, STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" });
      const r = ran("node", [CLI, "start", "keep SECRET out of config.txt"], { cwd: dir, env }, "stwin start");
      const out = r.stdout + r.stderr;
      if (shouldStart) {
        assert.equal(r.status, 0, `harness or product failure — a valid expect.exit was refused: ${out.slice(0, 800)}`);
        // The control for the "no mission" assertions: a started mission does write this file.
        assert.equal(existsSync(join(dir, ".stwin", "events.jsonl")), true, "harness failure — the ledger path this test checks is not where a mission is written");
      } else {
        assert.notEqual(r.status, 0, `an ungradable expect was accepted: ${out.slice(0, 800)}`);
        assert.match(out, /cannot be used as a contract/, `refused for the wrong reason: ${out.slice(0, 800)}`);
        assert.match(out, /`expect|does not grade|`timeout_ms`/);
        assert.doesNotMatch(out, /TypeError|ReferenceError|\n\s+at /);
        assert.equal(existsSync(join(dir, ".stwin", "events.jsonl")), false, "a mission was created for a refused contract");
      }
    });
  }
});
