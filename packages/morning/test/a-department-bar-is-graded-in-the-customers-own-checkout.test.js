/**
 * A DEPARTMENT BAR IS GRADED IN THE CUSTOMER'S OWN CHECKOUT.
 *
 * THE DEFECT (audit v2, 2026-10-20, F10). Every `dept-*` key in `VERIFIERS`
 * runs `node --test test/<slug>.test.js` — a grader only the sessiontwin
 * repository carries. On a customer's repository that file does not exist, so
 * a Finance or Marketing employee working there could never PASS. The typed
 * bar `{"verifier":"department","department":"<id>","path":"<doc>"}` is
 * graded by `typed-verifier.js` with `lib/department/department-grade.js`,
 * this package's own copy of sessiontwin's grader, so nothing has to exist in
 * the customer's repository but the customer's files and the deliverable.
 *
 * THE LAYER. stwin's REAL `verify()` runs the contract the way a mission does:
 * a clean worktree of the committed HEAD, the argv `resolveClaimedDoneWhen`
 * wrote, the exit code as the verdict. The distinguishing observable is the
 * verdict, and each FAIL's detail naming the reason — the good document is
 * graded PASS first, so a FAIL below is the one change it carries.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

import { resolveClaimedDoneWhen, typedDoneWhenArgv, TYPED_VERIFIER_SCRIPT } from "../lib/done-when.js";
import { departmentVerdict } from "../lib/typed-verifier.js";
import { verify } from "stwin/verify";
import { MORNING_GRADER_ROOT } from "../lib/stwin.js";
// MORNING7 F3: this file calls stwin's verify() in-process, standing in for the
// stwin child morning spawns — which carries STWIN_GRADER_ROOTS from childEnv
// (lib/stwin.js). The operator's grader directory is named the same way here.
process.env.STWIN_GRADER_ROOTS = MORNING_GRADER_ROOT;

const made = [];
process.on("exit", () => {
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
}

const ARTIFACT = "docs/finance/FINANCE-MODEL.md";
const LEDGER = "month,revenue,cost\n2026-08,41200,30100\n2026-09,45800,31950\n";
const GOOD = `2026-10-20 — DRAFT, finance model

## ASSUMPTIONS — STATED, NOT IMPLIED

ASSUMPTION: only months the ledger records are used here; nothing is projected forward.

## INPUTS — WHERE EACH NUMBER CAME FROM

SOURCE: \`data/ledger.csv:2\` records August revenue as 41200 against cost of 30100.
SOURCE: \`data/ledger.csv:3\` records September revenue as 45800 against cost of 31950.

## UNKNOWNS — WHAT THIS MODEL CANNOT SAY

Cash on hand is UNKNOWN: no file in this repository records a bank balance.

## UNVERIFIED

This model is UNVERIFIED: no independent check grades whether its reading of the ledger is right.
`;

/** A customer's repository with the deliverable COMMITTED — the verifier grades HEAD. */
function customerRepo(doc) {
  const repo = mkdtempSync(join(tmpdir(), "customer-"));
  made.push(repo);
  git(repo, "init", "-q", ".");
  const files = {
    "package.json": JSON.stringify({ name: "acme-books", scripts: { test: "node --test" } }) + "\n",
    "data/ledger.csv": LEDGER,
    ...(doc === null ? {} : { [ARTIFACT]: doc }),
  };
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), body);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "customer");
  assert.ok(!existsSync(join(repo, "test")), "HARNESS: the customer repository carries a test/ directory of graders");
  return repo;
}

const BAR = { verifier: "department", department: "finance", path: ARTIFACT };

/* `repo` so a department bar carries its base (`--base=<HEAD>`), as runMission resolves it. */
function contractFor(typed, repo) {
  const r = resolveClaimedDoneWhen(typed, { repo });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.source, "typed");
  return {
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "done-when", run: r.doneWhen, provenance: r.provenance, typed: r.typed, synthesized: false }],
    independence: "required", maxRepairs: 3,
  };
}

function graded(doc) {
  const repo = customerRepo(doc);
  const baseRev = git(repo, "rev-parse", "HEAD");
  const v = verify(contractFor(BAR, repo), repo, { executor: "cli://script", verifier: "independent-verifier", baseRev });
  assert.equal(v.results?.[0]?.id, "done-when", `HARNESS: the verifier never graded the done-when: ${JSON.stringify(v)}`);
  return v;
}

describe("the department bar, through stwin's real verifier, in a customer's checkout", () => {
  it("the argv is this machine's node, this package's program, and the two arguments", () => {
    assert.deepEqual(typedDoneWhenArgv(BAR), [process.execPath, TYPED_VERIFIER_SCRIPT, "department", "finance", ARTIFACT]);
  });

  it("resolved against the repository, the argv carries the commit the mission starts from", () => {
    const repo = customerRepo(GOOD);
    const head = git(repo, "rev-parse", "HEAD");
    const r = resolveClaimedDoneWhen(BAR, { repo });
    assert.equal(r.ok, true, r.error);
    assert.ok(r.doneWhen.endsWith(` '--base=${head}'`), `the department bar's argv does not end with its base: ${r.doneWhen}`);
    // no committed HEAD: refused by name when resolved, not written into a contract its verifier refuses
    const empty = mkdtempSync(join(tmpdir(), "customer-empty-"));
    made.push(empty);
    git(empty, "init", "-q", ".");
    const none = resolveClaimedDoneWhen(BAR, { repo: empty });
    assert.equal(none.ok, false, "a department bar on a repository with no commit was accepted");
    assert.match(none.error, /no committed HEAD/);
  });

  it("a good finance deliverable PASSES", () => {
    const v = graded(GOOD);
    assert.equal(v.verdict, "PASS", JSON.stringify(v.results));
  });

  it("an invented number FAILS, and the number is named", () => {
    const v = graded(GOOD.replace("Cash on hand is UNKNOWN", "Runway is 14 months and cash on hand is UNKNOWN"));
    assert.equal(v.verdict, "FAIL", JSON.stringify(v.results));
    assert.match(v.results[0].detail, /numbers-cite-their-source/);
    assert.match(v.results[0].detail, /\b14\b/);
  });

  it("a deliverable that cites a sessiontwin file FAILS, and the path is named", () => {
    const v = graded(GOOD.replace("SOURCE: `data/ledger.csv:3`", "SOURCE: `supabase/functions/_shared/done-when.ts:72` and `data/ledger.csv:3`"));
    assert.equal(v.verdict, "FAIL", JSON.stringify(v.results));
    assert.match(v.results[0].detail, /paths-in-this-repo/);
    assert.match(v.results[0].detail, /supabase\/functions\/_shared\/done-when\.ts/);
  });

  it("a number glued to its unit is still a number: uncited $1.2M FAILS and is named", () => {
    const v = graded(GOOD.replace("Cash on hand is UNKNOWN", "Valuation is $1.2M and cash on hand is UNKNOWN"));
    assert.equal(v.verdict, "FAIL", JSON.stringify(v.results));
    assert.match(v.results[0].detail, /numbers-cite-their-source/);
    assert.match(v.results[0].detail, /\b1\.2M?\b/); // the grader names it as written, "1.2M" since G-plane d1819a4
  });

  it("a sessiontwin path written in plain prose FAILS, and the path is named", () => {
    const v = graded(GOOD.replace("Cash on hand is UNKNOWN", "The rules are in HANDOFF.md and src/lib/department-grade.js; cash on hand is UNKNOWN"));
    assert.equal(v.verdict, "FAIL", JSON.stringify(v.results));
    assert.match(v.results[0].detail, /paths-in-this-repo/);
    assert.match(v.results[0].detail, /HANDOFF\.md/);
  });

  it("a figure written as a list marker that continues no list FAILS, and is named", () => {
    const v = graded(GOOD.replace("Cash on hand is UNKNOWN", "2000000. That is our annual recurring revenue.\n\nCash on hand is UNKNOWN"));
    assert.equal(v.verdict, "FAIL", JSON.stringify(v.results));
    assert.match(v.results[0].detail, /numbers-cite-their-source/);
    assert.match(v.results[0].detail, /2000000/);
  });

  it("a sessiontwin directory or extensionless file FAILS, and is named", () => {
    const v = graded(GOOD.replace("Cash on hand is UNKNOWN", "The bar lives under supabase/functions/_shared/ and `bin/stwin`; cash on hand is UNKNOWN"));
    assert.equal(v.verdict, "FAIL", JSON.stringify(v.results));
    assert.match(v.results[0].detail, /paths-in-this-repo/);
    assert.match(v.results[0].detail, /supabase\/functions\/_shared\//);
    assert.match(v.results[0].detail, /bin\/stwin/);
  });

  it("the grade runs no program the customer's git config names — its PASS is labelled 'runs none of the repository's code'", () => {
    /* lib/receipt.js labels a department PASS participant_executed=false
     * because "it runs none of the repository's code". The role checks once
     * asked `git ls-files`, and git runs the repository's core.fsmonitor on
     * an index read — through this very verifier. The marker is the
     * observable: written iff the customer's program ran. */
    const repo = customerRepo(GOOD);
    const outside = mkdtempSync(join(tmpdir(), "fsmonitor-"));
    made.push(outside);
    const marker = join(outside, "ran");
    const hook = join(outside, "hook.sh");
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    git(repo, "config", "core.fsmonitor", hook);
    git(repo, "ls-files");
    assert.ok(existsSync(marker), "HARNESS: git never ran core.fsmonitor here, so its absence below would prove nothing");
    rmSync(marker);
    const baseRev = git(repo, "rev-parse", "HEAD");
    const run = (bar) => {
      const v = verify(contractFor(bar, repo), repo, { executor: "cli://script", verifier: "independent-verifier", baseRev });
      assert.equal(v.results?.[0]?.id, "done-when", `HARNESS: the verifier never graded the done-when: ${JSON.stringify(v)}`);
      return v;
    };
    // CONTROL: stwin's verifier with morning's path-exists runs it nowhere, so
    // a marker after the department bar below is the department grade's own.
    assert.equal(run({ verifier: "path-exists", path: ARTIFACT }).verdict, "PASS");
    assert.equal(existsSync(marker), false, "HARNESS: the verifier itself ran core.fsmonitor; the department bar cannot be told apart");
    const v = run(BAR);
    assert.equal(v.verdict, "PASS", JSON.stringify(v.results));
    assert.equal(existsSync(marker), false, "the department grade ran a program the customer's git config names");
  });

  it("no deliverable yet is FAIL — the bar is false before the work, so a mission can be started on it", () => {
    const v = graded(null);
    assert.equal(v.verdict, "FAIL", JSON.stringify(v.results));
    assert.match(v.results[0].detail, /no finance deliverable/);
  });

  it("the program refuses arguments done-when.js would not have written (exit 2), never PASS", () => {
    const repo = customerRepo(GOOD);
    const run = (...args) => {
      try {
        execFileSync(process.execPath, [TYPED_VERIFIER_SCRIPT, ...args], { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
        return 0;
      } catch (err) { return err.status; }
    };
    const base = `--base=${git(repo, "rev-parse", "HEAD")}`;
    assert.equal(run("department", "finance", ARTIFACT, base), 0, "HARNESS: the good bar did not pass when run directly");
    assert.equal(run("department", "engineering", ARTIFACT, base), 2);
    assert.equal(run("department", "finance", "../x.md", base), 2);
    assert.equal(run("department", "finance", base), 2);
    assert.equal(run("department", "finance", ARTIFACT, "extra"), 2);
    assert.equal(run("department", "finance", ARTIFACT, base, "extra"), 2);
    // The base is not optional: without it a file the mission wrote would be a source.
    assert.equal(run("department", "finance", ARTIFACT), 2, "a department bar with no base was graded");
    assert.equal(run("department", "finance", ARTIFACT, "--base=HEAD"), 2, "a ref name stood in for the base commit");
    assert.equal(run("department", "finance", ARTIFACT, `--base=${"0".repeat(40)}`), 2, "a commit this repository lacks stood in for the base");
    assert.equal(run("department", base, "finance", ARTIFACT), 2, "the base was read from a parameter's position");
  });
});

describe("a department grade becomes exit 0 only when it is a PASS with checks behind it (rule 11)", () => {
  /* The verdict was once computed from the failing checks alone: a grade with
   * NO checks — which is what a refusal carries — had nothing failing, so
   * the single line that turned a refusal into exit 2 was the whole guard,
   * and deleting it left every test green. The mapping is a function so each
   * shape a grade can take is pinned here, including the ones the validator
   * makes unreachable today. */
  const check = (ok) => ({ id: ok ? "banner" : "numbers-cite-their-source", ok, detail: "d" });
  const at = (g) => departmentVerdict(g, "finance", ARTIFACT).exit;

  it("a refused grade is exit 2 — never PASS, whatever else it carries", () => {
    assert.equal(at({ ok: false, refused: "no department grader", checks: [] }), 2);
    assert.equal(at({ ok: true, refused: "no department grader", checks: [check(true)] }), 2);
  });

  it("a grade with no checks is not a PASS, even one that says ok", () => {
    assert.notEqual(at({ ok: true, checks: [] }), 0);
    assert.notEqual(at({ ok: false, checks: [] }), 0);
    assert.notEqual(at({ ok: true }), 0);
  });

  it("a grade that says ok over a failing check is not a PASS, and one that says not-ok over passing checks is not either", () => {
    assert.notEqual(at({ ok: true, checks: [check(true), check(false)] }), 0);
    assert.notEqual(at({ ok: false, checks: [check(true)] }), 0);
  });

  it("no deliverable is exit 1 (FALSE before the work); a clean grade is exit 0", () => {
    assert.equal(at({ ok: false, missing: true, checks: [{ id: "exists", ok: false, detail: "none" }] }), 1);
    assert.equal(at({ ok: true, checks: [check(true), check(true)], notMeasured: ["x"] }), 0);
  });
});
