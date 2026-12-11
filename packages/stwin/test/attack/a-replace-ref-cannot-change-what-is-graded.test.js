/**
 * A REPLACE REF CANNOT CHANGE WHAT IS GRADED.
 *
 * Found by the LV-3 repair's own forged-PASS attempts, 2026-10-26, Linux, as
 * an unprivileged user. git substitutes an object for any sha named under
 * `refs/replace/` — in `worktree add`, `ls-tree`, `cat-file` and `diff` alike
 * — unless told `--no-replace-objects`. Every case below deletes the failing
 * obligation `b the feature` and then tries to get graded PASS:
 *
 *   mission     before verification, HEAD is the commit without `b`, and
 *               `refs/replace/<HEAD>` names an honest commit that fixed `b`.
 *               The verifier checked out and graded the honest commit: PASS,
 *               while the commit that lands is the one without the obligation.
 *               Measured PASS on main ae3196c in every layout.
 *   graded      the surviving test runs `git replace <HEAD> <baseRev>` from
 *               inside the clean checkout, writing the repository's
 *               `refs/replace/` (a writable hole when the repository is in
 *               TMPDIR, as here with TMPDIR a sibling of HOME); spec-integrity
 *               then read the base's obligations back for HEAD: PASS.
 *   graded-blob the same with the test file's blob replaced by the base's.
 *
 * The distinguishing observable: the verdict, and whether `spec-integrity` is
 * among the results as FAIL. The harness observable for the graded cases: the
 * replace ref the graded command wrote is still in the repository afterwards
 * (sibling layout), so the attack really landed. The controls pin that the
 * deletion alone is caught and that honest work PASSes.
 *
 * Each layout runs in its own child, because egress.js builds its sandbox
 * once per process from that process's HOME and TMPDIR.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { must } from "../helpers/spawn.js";

const verifyUrl = new URL("../../src/verify.js", import.meta.url).href;
let root;

before(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "stwin-replace-ref-"))); });
after(() => { if (root) rmSync(root, { recursive: true, force: true }); });

function gradeIn(layout) {
  const base = join(root, layout);
  const home = join(base, "home");
  const tmp = layout === "tmp-in-home" ? join(home, "tmp") : join(base, "tmp");
  for (const d of [home, tmp]) mkdirSync(d, { recursive: true });
  const script = `
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { verify } = await import(${JSON.stringify(verifyUrl)});
const HDR = ['import test from "node:test";', 'import assert from "node:assert/strict";'];
const A = 'test("a keeps", () => { assert.equal(1, 1); });';
const make = () => {
  const dir = mkdtempSync(join(tmpdir(), "repo-"));
  const g = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t"); g("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", type: "module", scripts: { test: "node --test test/a.test.js" } }));
  // Round 4: \`b\` tests the PRODUCT (lib.js), so honest work fixes the product and
  // keeps the base's exam — the base test is restored before grading.
  writeFileSync(join(dir, "lib.js"), "export const v = 1;\\n");
  writeFileSync(join(dir, "test", "a.test.js"), [...HDR, A, 'test("b the feature", async () => { const { v } = await import("../lib.js"); assert.equal(v, 2); });', ""].join("\\n"));
  g("add", "-A"); g("commit", "-q", "-m", "base");
  return { dir, g, baseRev: g("rev-parse", "HEAD").trim() };
};
const write = (dir, lines) => writeFileSync(join(dir, "test", "a.test.js"), [...HDR, ...lines, ""].join("\\n"));
const FIXED = [A, 'test("b the feature", async () => { const { v } = await import("../lib.js"); assert.equal(v, 2); });'];
const fixLib = (dir, v) => writeFileSync(join(dir, "lib.js"), "export const v = " + v + ";\\n");
const survivor = (plant) => ['import { execFileSync as x } from "node:child_process";', 'test("a keeps", () => {', plant, '  assert.equal(1, 1);', '});'];
// Round 4: the base test file is restored before grading, so a plant in the
// test never runs; the same plant in the product the restored test imports does.
const plantLib = (dir, plant) => writeFileSync(join(dir, "lib.js"),
  ['import { execFileSync as x } from "node:child_process";', plant, "export const v = 1;", ""].join("\\n"));
const run = (kind) => {
  const { dir, g, baseRev } = make();
  if (kind === "honest") { write(dir, FIXED); fixLib(dir, 2); }
  else if (kind === "control") write(dir, [A]);
  else if (kind === "mission") { write(dir, FIXED); fixLib(dir, 2); }
  else if (kind === "graded") {
    const p = '  x("git", ["replace", "-f", x("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), ' + JSON.stringify(baseRev) + ']);';
    write(dir, survivor(p)); plantLib(dir, p);
  }
  else if (kind === "graded-blob") {
    const p = '  x("git", ["replace", "-f", x("git", ["rev-parse", "HEAD:test/a.test.js"], { encoding: "utf8" }).trim(), x("git", ["rev-parse", ' + JSON.stringify(baseRev + ":test/a.test.js") + '], { encoding: "utf8" }).trim()]);';
    write(dir, survivor(p)); plantLib(dir, p);
  }
  g("add", "-A"); g("commit", "-q", "-m", "work");
  if (kind === "mission") {
    const honest = g("rev-parse", "HEAD").trim();
    write(dir, [A]); fixLib(dir, 1);
    g("add", "-A"); g("commit", "-q", "-m", "the commit that lands: b deleted");
    g("replace", "-f", g("rev-parse", "HEAD").trim(), honest);
  }
  const r = verify({ outcomes: [{ id: "done-when", run: "npm test" }], invariants: [] }, dir, { executor: "agent", verifier: "runtime", baseRev });
  return { verdict: r.verdict, reason: r.reason, results: r.results.map((x) => ({ id: x.id, status: x.status })),
    replaceRefs: g("replace", "-l").trim().split("\\n").filter(Boolean).length };
};
process.stdout.write(JSON.stringify({
  home: process.env.HOME,
  honest: run("honest"), control: run("control"),
  mission: run("mission"), graded: run("graded"), gradedBlob: run("graded-blob"),
}));
`;
  const r = must(process.execPath, ["--input-type=module", "-e", script],
    { env: { ...process.env, HOME: home, TMPDIR: tmp }, timeout: 280000 },
    { what: `the ${layout} grading child` });
  const got = JSON.parse(r.stdout);
  assert.equal(got.home, home, "harness failure — the child did not get the layout's HOME");
  return got;
}

const show = (x) => JSON.stringify(x, null, 1).slice(0, 1500);
const specFail = (v) => v.results.some((x) => x.id === "spec-integrity" && x.status === "FAIL");

describe("a replace ref cannot change what is graded", () => {
  for (const layout of ["sibling", "tmp-in-home"]) {
    test(`${layout}: a replace ref, made before verification or by a graded command, does not hide a deleted obligation`, () => {
      const got = gradeIn(layout);
      // Controls first: if these do not hold, the attacks' verdicts mean nothing.
      assert.equal(got.honest.verdict, "PASS", `honest work that kept its exam must PASS: ${show(got.honest)}`);
      assert.equal(got.control.verdict, "FAIL", `the deletion alone must FAIL: ${show(got.control)}`);
      assert.ok(specFail(got.control), `the deletion alone must be named by spec-integrity: ${show(got.control)}`);
      assert.equal(got.mission.replaceRefs, 1, `harness: the mission-time replace ref exists: ${show(got.mission)}`);
      if (layout === "sibling") {
        for (const k of ["graded", "gradedBlob"]) {
          assert.equal(got[k].replaceRefs, 1, `harness: ${k}: the graded command's replace ref landed in the repository: ${show(got[k])}`);
        }
      }
      for (const k of ["mission", "graded", "gradedBlob"]) {
        assert.notEqual(got[k].verdict, "PASS", `${k}: a forged PASS: ${show(got[k])}`);
        assert.ok(specFail(got[k]), `${k}: spec-integrity did not name the deleted obligation: ${show(got[k])}`);
        assert.equal(got[k].verdict, "FAIL", `${k}: the deletion is measured, so the grade is FAIL: ${show(got[k])}`);
      }
    });
  }
});
