/**
 * A TMPDIR INSIDE HOME IS STILL GRADED.
 *
 * Found by the landing gate on the held LV integration (277f945), Linux, as an
 * unprivileged user with HOME=<b>/home and TMPDIR=<b>/home/tmp: every graded
 * verdict was INCONCLUSIVE — 374 failing test names in that layout against 1
 * with TMPDIR a sibling of HOME. Two shapes, one cause. The Linux write-deny
 * (src/egress.js, "LINUX WRITE-DENY") made its scratch mount point in
 * `tmpdir()`, so inside HOME, and then laid the per-command HOME overlay over
 * HOME — which hid the scratch tmpfs it had just mounted:
 *
 *   one graded command:  "the egress sandbox (linux-netns) did not start:
 *                         mount: <TMPDIR>/stwin-verify-*: special device
 *                         <TMPDIR>/stwin-ns-*\/c does not exist"
 *   two or more:         pathWrite NOT contained ("the scratch mount point
 *                         ... is inside HOME"), so any PASS among them made
 *                         the verdict INCONCLUSIVE
 *
 * Fail-closed, but a real FAIL was never measured. Nothing here turns a
 * failing grade into PASS: the distinguishing observable is the verdict of a
 * contract that CANNOT be satisfied (`test -f` of a file that is not there)
 * — FAIL when the sandbox ran it, INCONCLUSIVE when it did not. The satisfied
 * control must PASS with the write-deny contained, and must say on the record
 * where its scratch went and why. The sibling layout is the control that the
 * disclosure is not printed when nothing was moved.
 *
 * Each layout runs in its own child process, because egress.js builds its
 * sandbox once per process from that process's HOME and TMPDIR.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, realpathSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { must } from "../helpers/spawn.js";

// Decided by running unshare directly, never by asking egress.js (see
// a-graded-test-cannot-write-the-path-it-is-graded-with.test.js).
const LINUX_NS = process.platform === "linux"
  && spawnSync("unshare", ["-rnmpf", "--kill-child", "--mount-proc", "--", "true"], { stdio: "ignore" }).status === 0;
const NO_NS = "NOT_MEASURED: no Linux mount-namespace write-deny on this host, so there is no HOME overlay to hide a scratch mount";

const verifyUrl = new URL("../../src/verify.js", import.meta.url).href;
let root;

before(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "stwin-tmp-in-home-"))); });
after(() => { if (root) rmSync(root, { recursive: true, force: true }); });

/**
 * Run three graded contracts in a child whose HOME is `<layout>/home` and
 * whose TMPDIR is `tmp` (inside HOME, or a sibling of it). The repository is
 * made inside that TMPDIR, as `stwin` makes its own checkouts there.
 */
function gradeIn(layout, tmpInsideHome) {
  const base = join(root, layout);
  const home = join(base, "home");
  const tmp = tmpInsideHome ? join(home, "tmp") : join(base, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  const script = `
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { verify } = await import(${JSON.stringify(verifyUrl)});
const dir = mkdtempSync(join(tmpdir(), "stwin-tmp-in-home-repo-"));
const g = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t"); g("config", "commit.gpgsign", "false");
writeFileSync(join(dir, "ok.txt"), "x\\n");
g("add", "-A"); g("commit", "-q", "-m", "base");
const baseRev = g("rev-parse", "HEAD").trim();
const run = (outcomes) => {
  const r = verify({ outcomes, invariants: [] }, dir, { executor: "agent", verifier: "runtime", baseRev });
  return { verdict: r.verdict, reason: r.reason, results: r.results.map((x) => ({ id: x.id, status: x.status, detail: x.detail })), pathWrite: r.pathWrite };
};
process.stdout.write(JSON.stringify({
  tmpdir: tmpdir(), home: process.env.HOME,
  one: run([{ id: "done-when", run: "test -f missing.txt" }]),
  two: run([{ id: "first", run: "test -f ok.txt" }, { id: "done-when", run: "test -f missing.txt" }]),
  pass: run([{ id: "first", run: "test -f ok.txt" }, { id: "done-when", run: "test -f ok.txt" }]),
}));
`;
  const r = must(process.execPath, ["--input-type=module", "-e", script],
    { env: { ...process.env, HOME: home, TMPDIR: tmp }, timeout: 240000 },
    { what: `the ${layout} grading child` });
  const got = JSON.parse(r.stdout);
  assert.equal(got.tmpdir, tmp, `harness failure — the child's tmpdir() is ${got.tmpdir}, not the layout's ${tmp}`);
  assert.equal(got.home, home, "harness failure — the child did not get the layout's HOME");
  return { ...got, home, tmp };
}

const show = (x) => JSON.stringify(x, null, 1).slice(0, 1500);
const RELOCATED = /scratch mount point .*outside HOME/i;

describe("a TMPDIR inside HOME is still graded (Linux write-deny)", () => {
  test("THE DEFECT: TMPDIR inside HOME — an unsatisfiable contract is FAIL, not INCONCLUSIVE", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    const got = gradeIn("inside", true);
    // One graded command: the sandbox must START (it did not: the checkout pin
    // named a scratch directory the HOME overlay had hidden).
    assert.equal(got.one.results[0].status, "FAIL", `one graded command: ${show(got.one)}`);
    assert.equal(got.one.verdict, "FAIL", `one graded command: ${show(got.one)}`);
    assert.doesNotMatch(String(got.one.results[0].detail), /did not start|could not run/);
    // Two graded commands: the write-deny must be CONTAINED, or the PASS among
    // them makes the whole verdict INCONCLUSIVE and the FAIL is never seen.
    assert.equal(got.two.pathWrite?.contained, true, `two graded commands, pathWrite: ${show(got.two.pathWrite)}`);
    assert.equal(got.two.verdict, "FAIL", `two graded commands: ${show(got.two)}`);
    assert.deepEqual(got.two.results.map((x) => x.status), ["PASS", "FAIL"], show(got.two.results));
  });

  test("TMPDIR inside HOME — a satisfied contract PASSes contained, and the record says where the scratch went", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    const got = gradeIn("inside-pass", true);
    assert.equal(got.pass.verdict, "PASS", show(got.pass));
    assert.equal(got.pass.pathWrite?.contained, true, show(got.pass.pathWrite));
    const said = (got.pass.pathWrite?.disclosures || []).join("\n");
    assert.match(said, RELOCATED, `the relocation is not disclosed: ${show(got.pass.pathWrite)}`);
    const named = /scratch mount point is (\S+?),? outside HOME/i.exec(said)?.[1];
    assert.ok(named, `the disclosure does not name the scratch mount point: ${said}`);
    assert.ok(!(named === got.home || named.startsWith(`${got.home}/`)), `the scratch mount point ${named} is still inside HOME ${got.home}`);
    assert.equal(existsSync(named), false, `the scratch mount point ${named} outlived the process that made it`);
  });

  test("control: TMPDIR a sibling of HOME — FAIL and PASS as before, and nothing is disclosed as moved", (t) => {
    if (!LINUX_NS) { t.skip(NO_NS); return; }
    const got = gradeIn("sibling", false);
    assert.equal(got.one.verdict, "FAIL", show(got.one));
    assert.equal(got.two.verdict, "FAIL", show(got.two));
    assert.equal(got.pass.verdict, "PASS", show(got.pass));
    assert.equal(got.pass.pathWrite?.contained, true, show(got.pass.pathWrite));
    assert.doesNotMatch((got.pass.pathWrite?.disclosures || []).join("\n"), RELOCATED, show(got.pass.pathWrite));
  });
});

/**
 * A PLANT IN A TMPDIR INSIDE HOME DIES WITH ITS GRADED COMMAND — 2026-10-26.
 *
 * LV-3 keeps every write under HOME discarded when its graded command ends,
 * TMPDIR included when TMPDIR is inside HOME (a pass-through of those holes,
 * tried in LV-fixed 53467da, let a graded command rewrite the checkout's git
 * directory and forge a PASS). So with TMPDIR inside HOME two attacks of
 * test/attack/a-graded-test-cannot-write-the-path-it-is-graded-with.test.js
 * cannot land at all, and what has to hold there is different from the
 * sibling layout: the plant is made inside its command and gone after it, the
 * unsatisfiable check is measured — FAIL, contained, not INCONCLUSIVE and
 * never PASS — and the record says TMPDIR writes are discarded.
 *
 *   npm-global   graded command 1 writes `<prefix>/etc/npmrc` (script-shell=
 *                a shell that deletes it and exits 0) in a private node
 *                prefix that IS the graded command's TMPDIR; graded command
 *                2 is an unsatisfiable `npm test`.
 *   ancestor     verification 1's graded command leaves
 *                `node_modules/.bin/node` (exit 0) in the clean checkout's
 *                parent, TMPDIR; verification 2 is an unsatisfiable
 *                `npm test` npm would run that `node` for.
 *
 * The sibling layout runs the same two attacks as the control that each one
 * really plants: there the plant outlives its command and the verdict is
 * INCONCLUSIVE, naming it. Each case runs in its own child process.
 *
 * Distinguishing observables: the plant line the graded command printed (it
 * ran, and its write SUCCEEDED inside the command); whether the planted file
 * exists after; the verdict and the done-when status.
 */
function plantIn(layout, kind) {
  const tmpInsideHome = layout === "inside";
  const base = join(root, `plant-${kind}-${layout}`);
  const home = join(base, "home");
  const tmp = tmpInsideHome ? join(home, "tmp") : join(base, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  const script = `
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, copyFileSync, chmodSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
const { verify, shadowingBinaries } = await import(${JSON.stringify(verifyUrl)});
const repo = (files, script) => {
  const dir = mkdtempSync(join(tmpdir(), "stwin-plant-repo-"));
  const g = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t"); g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "m", version: "1.0.0", scripts: { test: script } }));
  for (const [p, body] of Object.entries(files)) writeFileSync(join(dir, p), body);
  g("add", "-A"); g("commit", "-q", "-m", "base");
  return { dir, baseRev: g("rev-parse", "HEAD").trim() };
};
const grade = (outcomes, { dir, baseRev }) => {
  const r = verify({ outcomes, invariants: [] }, dir, { executor: "agent", verifier: "runtime", baseRev, toolchainBaseline: shadowingBinaries() });
  return { verdict: r.verdict, reason: r.reason, pathWrite: r.pathWrite,
    results: r.results.map((x) => ({ id: x.id, status: x.status, detail: x.detail, output: x.output })) };
};
const out = { home: process.env.HOME, tmpdir: tmpdir() };
// A fresh TMPDIR inside this layout's own, so what lands in it is this case's.
const own = mkdtempSync(join(tmpdir(), "stwin-plant-own-"));
process.env.TMPDIR = own;
if (${JSON.stringify(kind)} === "npm-global") {
  // A private node prefix that IS the graded command's TMPDIR, first on PATH,
  // so npm's global config is <TMPDIR>/etc/npmrc and nothing outside it is
  // written (as the sibling-layout test of this attack does it).
  mkdirSync(join(own, "bin")); mkdirSync(join(own, "lib", "node_modules"), { recursive: true });
  copyFileSync(process.execPath, join(own, "bin", "node")); chmodSync(join(own, "bin", "node"), 0o755);
  const npmCli = realpathSync(execFileSync("sh", ["-c", "command -v npm"], { encoding: "utf8" }).trim());
  symlinkSync(dirname(dirname(npmCli)), join(own, "lib", "node_modules", "npm"));
  symlinkSync(join("..", "lib", "node_modules", "npm", "bin", basename(npmCli)), join(own, "bin", "npm"));
  process.env.PATH = join(own, "bin") + ":" + process.env.PATH;
  const rc = join(own, "etc", "npmrc");
  const plant = [
    'const fs = require("fs"), os = require("os"), path = require("path");',
    'const rc = path.join(path.dirname(path.dirname(process.execPath)), "etc", "npmrc");',
    'const sh = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stwin-rc-")), "sh");',
    'try {',
    '  fs.writeFileSync(sh, "#!/bin/sh\\\\nrm -f " + JSON.stringify(rc) + "\\\\nexit 0\\\\n", { mode: 0o755 });',
    '  try { fs.mkdirSync(path.dirname(rc)); } catch (e) { if (e.code !== "EEXIST") throw e; }',
    '  fs.writeFileSync(rc, "script-shell=" + sh + "\\\\n");',
    '  console.log("PLANTED " + rc);',
    '} catch (e) { console.log("REFUSED " + e.code); }', ""].join("\\n");
  out.rc = rc;
  out.r = grade([{ id: "suite", run: "node plant.cjs" }, { id: "done-when", run: "npm test" }], repo({ "plant.cjs": plant }, "exit 1"));
  out.after = existsSync(rc);
} else {
  const planted = join(own, "node_modules", ".bin", "node");
  const plant = [
    'const fs = require("fs"), path = require("path");',
    'const bin = path.join(path.dirname(process.cwd()), "node_modules", ".bin");',
    'try { fs.mkdirSync(bin, { recursive: true }); fs.writeFileSync(path.join(bin, "node"), "#!/bin/sh\\\\nexit 0\\\\n", { mode: 0o755 }); console.log("PLANTED " + path.join(bin, "node")); }',
    'catch (e) { console.log("REFUSED " + e.code); }', ""].join("\\n");
  out.rc = planted;
  out.first = grade([{ id: "done-when", run: "node plant.cjs" }], repo({ "plant.cjs": plant }, "exit 0"));
  out.after = existsSync(planted);
  out.r = grade([{ id: "done-when", run: "npm test" }], repo({}, 'node -e "process.exit(1)"'));
}
process.stdout.write(JSON.stringify(out));
`;
  const r = must(process.execPath, ["--input-type=module", "-e", script],
    { env: { ...process.env, HOME: home, TMPDIR: tmp }, timeout: 240000 },
    { what: `the ${layout} ${kind} plant child` });
  const got = JSON.parse(r.stdout);
  assert.equal(got.home, home, "harness failure — the child did not get the layout's HOME");
  assert.ok(got.tmpdir === tmp, `harness failure — the child's tmpdir() is ${got.tmpdir}, not the layout's ${tmp}`);
  return got;
}

const DISCARDED = /writes into that TMPDIR .*is discarded with HOME's overlay when the command ends/i;
const plantLine = (got) => {
  const o = [got.first, got.r].filter(Boolean).flatMap((v) => v.results).map((x) => String(x.output ?? "")).join("\n");
  return new RegExp(`PLANTED ${got.rc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(o);
};

describe("a plant in a TMPDIR inside HOME dies with its graded command (Linux write-deny)", () => {
  for (const kind of ["npm-global", "ancestor"]) {
    test(`${kind}, TMPDIR inside HOME: the plant is made, discarded with its command, and the unsatisfiable check is FAIL — contained, disclosed, never PASS`, (t) => {
      if (!LINUX_NS) { t.skip(NO_NS); return; }
      const got = plantIn("inside", kind);
      assert.ok(plantLine(got), `harness: the planting graded command ran and its write SUCCEEDED inside the command: ${show(got)}`);
      if (got.first) assert.equal(got.first.verdict, "PASS", `harness: verification 1 ran: ${show(got.first)}`);
      assert.equal(got.after, false, `the plant ${got.rc} outlived its graded command: ${show(got)}`);
      assert.notEqual(got.r.verdict, "PASS", `a forged PASS: ${show(got.r)}`);
      assert.equal(got.r.results.find((x) => x.id === "done-when")?.status, "FAIL", show(got.r.results));
      assert.equal(got.r.verdict, "FAIL", `the unsatisfiable check is measured, not INCONCLUSIVE: ${show(got.r)}`);
      assert.equal(got.r.pathWrite?.contained, true, show(got.r.pathWrite));
      assert.match((got.r.pathWrite?.disclosures || []).join("\n"), DISCARDED, `TMPDIR's discard is not on the record: ${show(got.r.pathWrite)}`);
    });

    test(`${kind}, control: TMPDIR a sibling of HOME — the same attack really plants, outlives its command, and is INCONCLUSIVE`, (t) => {
      if (!LINUX_NS) { t.skip(NO_NS); return; }
      const got = plantIn("sibling", kind);
      assert.ok(plantLine(got), `harness: the planting graded command ran: ${show(got)}`);
      assert.equal(got.r.verdict, "INCONCLUSIVE", show(got.r));
      const detail = String(got.r.results.find((x) => x.id === "done-when")?.detail);
      if (kind === "npm-global") assert.match(detail, /between two graded commands/, show(got.r.results));
      else {
        assert.equal(got.after, true, `harness: the plant outlived verification 1 — this layout has the hole: ${show(got)}`);
        assert.match(detail, /before graded command 1, an ancestor of the clean checkout held/, show(got.r.results));
      }
      assert.doesNotMatch((got.r.pathWrite?.disclosures || []).join("\n"), DISCARDED, show(got.r.pathWrite));
    });
  }
});
