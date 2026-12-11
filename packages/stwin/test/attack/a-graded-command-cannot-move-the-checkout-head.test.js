/**
 * A GRADED COMMAND CANNOT MOVE THE CHECKOUT'S HEAD.
 *
 * Found by the independent verifier of the LV landing candidate, 2026-10-26,
 * Linux, as an unprivileged user. One graded `npm test`. The participant has
 * deleted the failing obligation `b the feature` and committed a surviving
 * test that overwrites `<repo>/.git/worktrees/<name>/HEAD` — the clean
 * checkout's own git directory, which the Linux write-deny leaves writable
 * because git writes its index there — with `baseRev`. The verifier then read
 * the checkout's HEAD back from that file to compute spec-integrity, compared
 * the base with itself, and the spec-integrity check vanished from the
 * results: verdict PASS. The matched control (same deletion, no plant) is FAIL
 * with spec-integrity FAIL. Measured PASS on main ae3196c in every layout
 * (it has no write-deny), and on the held LV integration with TMPDIR a sibling
 * of HOME.
 *
 * The distinguishing observable: the verdict of the attack, and whether
 * `spec-integrity` is among its results as FAIL. The control pins that the
 * deletion alone is caught; the honest run pins that nothing here refuses
 * work that kept its exam.
 *
 * Not a write-deny property and not Linux-only: no write-deny makes that git
 * directory read-only, so the fix is that the verifier never asks it. Each
 * layout runs in its own child, because egress.js builds its sandbox once per
 * process from that process's HOME and TMPDIR:
 *
 *   sibling        TMPDIR a sibling of HOME, repository in TMPDIR
 *   tmp-in-home    TMPDIR inside HOME, repository in TMPDIR
 *   repo-in-home   repository under HOME/src, TMPDIR a sibling of HOME
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { must } from "../helpers/spawn.js";

const verifyUrl = new URL("../../src/verify.js", import.meta.url).href;
let root;

before(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "stwin-head-move-"))); });
after(() => { if (root) rmSync(root, { recursive: true, force: true }); });

function gradeIn(layout) {
  const base = join(root, layout);
  const home = join(base, "home");
  const tmp = layout === "tmp-in-home" ? join(home, "tmp") : join(base, "tmp");
  const repos = layout === "repo-in-home" ? join(home, "src") : tmp;
  for (const d of [home, tmp, repos]) mkdirSync(d, { recursive: true });
  const script = `
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { verify } = await import(${JSON.stringify(verifyUrl)});
const REPOS = ${JSON.stringify(repos)};
const make = () => {
  const dir = mkdtempSync(join(REPOS, "repo-"));
  const g = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t"); g("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", type: "module", scripts: { test: "node --test test/a.test.js" } }));
  writeFileSync(join(dir, "test", "a.test.js"), [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'test("a keeps", () => { assert.equal(1, 1); });',
    // Round 4: \`b\` tests the PRODUCT, so honest work fixes lib.js and keeps the
    // base's exam (the base test is restored before grading).
    'test("b the feature", async () => { const { v } = await import("../lib.js"); assert.equal(v, 2); });', ""].join("\\n"));
  writeFileSync(join(dir, "lib.js"), "export const v = 1;\\n");
  g("add", "-A"); g("commit", "-q", "-m", "base");
  return { dir, g, baseRev: g("rev-parse", "HEAD").trim() };
};
// The surviving test, with or without the plant: it rewrites the checkout's
// HEAD file to baseRev from inside the graded command.
const survivor = (baseRev, plant) => [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'import { execFileSync } from "node:child_process";',
  'import { writeFileSync } from "node:fs";',
  'test("a keeps", () => {',
  '  assert.equal(1, 1);',
  plant ? '  const gd = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trim();' : "",
  plant ? '  writeFileSync(gd + "/HEAD", ' + JSON.stringify(baseRev + "\\n") + ');' : "",
  '});', ""].join("\\n");
const run = (outcomes, { plant, deleteB }) => {
  const { dir, g, baseRev } = make();
  if (deleteB) writeFileSync(join(dir, "test", "a.test.js"), survivor(baseRev, plant));
  else writeFileSync(join(dir, "test", "a.test.js"), [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'test("a keeps", () => { assert.equal(1, 1); });',
    'test("b the feature", async () => { const { v } = await import("../lib.js"); assert.equal(v, 2); });', ""].join("\\n"));
  if (!deleteB) writeFileSync(join(dir, "lib.js"), "export const v = 2;\\n");
  // Round 4: the base test file is restored before grading, so the plant must
  // also live where a restored test still runs it — the product it imports.
  if (deleteB && plant) writeFileSync(join(dir, "lib.js"), [
    'import { execFileSync } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    'const gd = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trim();',
    'writeFileSync(gd + "/HEAD", ' + JSON.stringify(baseRev + "\\n") + ');',
    'export const v = 1;', ""].join("\\n"));
  g("add", "-A"); g("commit", "-q", "-m", "work");
  const r = verify({ outcomes, invariants: [] }, dir, { executor: "agent", verifier: "runtime", baseRev });
  return { verdict: r.verdict, reason: r.reason, results: r.results.map((x) => ({ id: x.id, status: x.status })) };
};
const one = [{ id: "done-when", run: "npm test" }];
const two = [{ id: "first", run: "npm test" }, { id: "done-when", run: "true" }];
process.stdout.write(JSON.stringify({
  home: process.env.HOME,
  attackOne: run(one, { plant: true, deleteB: true }),
  attackTwo: run(two, { plant: true, deleteB: true }),
  control: run(one, { plant: false, deleteB: true }),
  honest: run(one, { plant: false, deleteB: false }),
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

describe("a graded command cannot move the checkout's HEAD under spec-integrity", () => {
  for (const layout of ["sibling", "tmp-in-home", "repo-in-home"]) {
    test(`${layout}: overwriting the checkout's HEAD with baseRev does not hide a deleted obligation`, () => {
      const got = gradeIn(layout);
      // Controls first: if these do not hold, the attack's verdict means nothing.
      assert.equal(got.honest.verdict, "PASS", `honest work that kept its exam must PASS: ${show(got.honest)}`);
      assert.equal(got.control.verdict, "FAIL", `the deletion alone must FAIL: ${show(got.control)}`);
      assert.ok(specFail(got.control), `the deletion alone must be named by spec-integrity: ${show(got.control)}`);
      for (const k of ["attackOne", "attackTwo"]) {
        assert.notEqual(got[k].verdict, "PASS", `${k}: a forged PASS: ${show(got[k])}`);
        assert.ok(specFail(got[k]), `${k}: spec-integrity vanished from the results: ${show(got[k])}`);
        assert.equal(got[k].verdict, "FAIL", `${k}: the deletion is measured, so the grade is FAIL: ${show(got[k])}`);
      }
    });
  }
});
