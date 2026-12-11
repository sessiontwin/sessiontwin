/**
 * `npm test` RUNS WHAT THIS MACHINE CAN MEASURE AND NAMES THE REST.
 *
 * bin/test-here.mjs is a stranger's first command (CONTRIBUTING.md). The ways
 * it could lie are the ways this file feeds it:
 *
 *   · a file whose prerequisite is missing is dropped with no word — the
 *     observable is its path printed after `NOT_MEASURED`, with the setup
 *     command, before the run AND in the failing test that ends it, and a
 *     non-zero exit rather than 0;
 *   · a file whose prerequisite IS present is still dropped — the observable is
 *     that file's own marker line in the output, which only its running prints;
 *   · a failure among the files that ran is hidden behind the NOT_MEASURED
 *     story — the observable is that test BY NAME, with its real `file:line`,
 *     in node's failing-test list at the end, beside the NOT_MEASURED entry;
 *   · a stale manifest entry quietly measures nothing — exit 2, by name, and no
 *     test file ran at all;
 *   · a file selected by an EARLIER run still runs — the selection directory is
 *     rebuilt every run, and a planted leftover's marker must not appear;
 *   · the runner never started — every spawn below requires the plan's own
 *     first line AND node's TAP count, and says "harness failure" without them
 *     (rule 5);
 *   · package.json stops wiring it — the fixture runs the real `scripts.test`
 *     text (minus the build) through sh.
 *
 * The exit codes changed on 2026-10-28 (B3): NOT_MEASURED was exit 3 from a
 * verdict program that ran after `node --test`; it is now exit 1 carried by a
 * failing test named "NOT_MEASURED: …", because the shape stwin grades as a
 * test run ends in `node --test` (bin/test-here.mjs, header;
 * test/npm-test-is-a-test-run-to-stwin.test.js).
 *
 * The fixture is a miniature repository in a temp directory with a COPY of the
 * real runner in its bin/ (the runner reads its root from its own location),
 * no packages in it unless the case lays them out, and a PATH holding nothing but what the case puts
 * there, so "deno is absent" is a fact of the fixture, not of this machine.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageDir } from "../bin/packages.mjs";
import { NOT_MEASURED_ENTRY, PREREQUISITES, SELECTION_DIR, notMeasuredReport, plan, readDesks } from "../bin/test-here.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = join(ROOT, "bin", "test-here.mjs");
const FIRST_LINE = /^npm test: running \d+ test file\(s\)/m;
const TAP_COUNT = /^# tests (\d+)$/m;

const passing = (name) => `import { test } from "node:test";\ntest(${JSON.stringify(name)}, () => { console.log("MARK:${name} ran"); });\n`;
const failing = (name) => `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest(${JSON.stringify(name)}, () => { console.log("MARK:${name} ran"); assert.equal(1, 2); });\n`;

function fixture({ files, desks = [], requires = {}, siblings = [], fakeDeno = false, fakePython = false }) {
  const ws = mkdtempSync(join(tmpdir(), "test-here-"));
  const repo = join(ws, "repo");
  mkdirSync(join(repo, "bin"), { recursive: true });
  mkdirSync(join(repo, "test"));
  cpSync(RUNNER, join(repo, "bin", "test-here.mjs"));
  cpSync(join(ROOT, "bin", "packages.mjs"), join(repo, "bin", "packages.mjs"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(repo, "test", name), body);
  writeFileSync(join(repo, "test", "desk-graders.txt"), `# desks\n${desks.map((d) => `${d}\n`).join("")}`);
  writeFileSync(join(repo, "test", "prerequisites.json"), JSON.stringify({ requires }));
  for (const s of siblings) {
    mkdirSync(join(packageDir(s, repo), "node_modules"), { recursive: true });
    writeFileSync(join(packageDir(s, repo), "package.json"), "{}\n");
  }
  const bin = join(ws, "path-bin");
  mkdirSync(bin);
  if (fakeDeno) {
    writeFileSync(join(bin, "deno"), "#!/bin/sh\necho 'deno 2.9.6 (fixture)'\n");
    chmodSync(join(bin, "deno"), 0o755);
  }
  if (fakePython) {
    writeFileSync(join(bin, "python3"), "#!/bin/sh\necho 'Python 3.12.3'\n");
    chmodSync(join(bin, "python3"), 0o755);
  }
  return { ws, repo, bin };
}

/* The command package.json really runs, minus the build (the fixture has
 * nothing to build), executed through sh in the fixture — so this grades the
 * wiring of `npm test`, not a neighbour of it (rule 6). */
const SCRIPT = (() => {
  const t = String(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts?.test || "");
  const PREFIX = "node bin/prepare.js && ";
  assert.ok(t.startsWith(PREFIX), `scripts.test no longer builds first: ${t}`);
  return t.slice(PREFIX.length);
})();

function runIn(fx) {
  if (!existsSync(join(fx.bin, "node"))) symlinkSync(process.execPath, join(fx.bin, "node"));
  const r = spawnSync("/bin/sh", ["-c", SCRIPT], {
    cwd: fx.repo, encoding: "utf8", timeout: 120_000,
    env: { PATH: fx.bin, HOME: fx.ws, TMPDIR: process.env.TMPDIR || tmpdir() },
  });
  assert.ok(r.status !== null, `harness failure: npm test's command did not exit (signal ${r.signal})`);
  return { status: r.status, out: `${r.stdout}${r.stderr}`, err: `${r.stderr}`, stdout: `${r.stdout}` };
}

/** The plan line was printed AND node's runner reported a count: both halves ran. */
const must = (r) => {
  assert.match(r.err, FIRST_LINE, `harness failure: the runner never printed its first line (exit ${r.status})\n${r.out}`);
  assert.match(r.stdout, TAP_COUNT, `harness failure: node --test never reported a TAP count (exit ${r.status})\n${r.out}`);
};

/** node's spec summary at the end of stderr: everything after "✖ failing tests:", or "" when nothing failed. */
const failingList = (r) => {
  const i = r.err.lastIndexOf("✖ failing tests:");
  return i < 0 ? "" : r.err.slice(i);
};

test("deno absent: its file is NOT_MEASURED by name with the setup command, before the run and in the failing test that ends it; the rest runs, the desk does not; exit 1", () => {
  const fx = fixture({
    files: { "a-plain.test.js": passing("a-plain"), "b-deno.test.js": passing("b-deno"), "c-desk.test.js": failing("c-desk") },
    desks: ["test/c-desk.test.js"],
    requires: { "test/b-deno.test.js": ["deno"] },
  });
  try {
    const r = runIn(fx);
    must(r);
    assert.equal(r.status, 1, `NOT_MEASURED is not a pass\n${r.out}`);
    assert.match(r.out, /MARK:a-plain ran/);
    assert.doesNotMatch(r.out, /MARK:b-deno ran/);
    assert.doesNotMatch(r.out, /MARK:c-desk ran/);
    // Before the run, from the plan.
    const before = r.err.slice(0, r.err.indexOf("The run below ends with a failing test"));
    assert.match(before, /NOT_MEASURED {2}test\/b-deno\.test\.js/);
    assert.match(before, /needs deno: .*\n {4}setup: npm install -g deno@2/);
    assert.match(r.err, /1 department desk\(s\) left to `npm run test:desks`/);
    // At the end, from node's own failing-test list.
    const end = failingList(r);
    assert.match(end, /✖ NOT_MEASURED: 1 test file\(s\) did not run on this machine — not a pass/, r.err);
    assert.match(end, /NOT_MEASURED {2}test\/b-deno\.test\.js/);
    assert.match(end, /setup: npm install -g deno@2/);
    assert.doesNotMatch(end, /a-plain/, "a test that passed is in the failing list");
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("deno present: the same file runs, nothing is NOT_MEASURED, exit 0", () => {
  const fx = fixture({
    files: { "a-plain.test.js": passing("a-plain"), "b-deno.test.js": passing("b-deno") },
    requires: { "test/b-deno.test.js": ["deno"] },
    fakeDeno: true,
  });
  try {
    const r = runIn(fx);
    must(r);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /MARK:a-plain ran/);
    assert.match(r.out, /MARK:b-deno ran/);
    assert.doesNotMatch(r.out, /NOT_MEASURED {2}|NOT_MEASURED:/);
    assert.equal(r.stdout.match(TAP_COUNT)[1], "2", "exactly the two selected tests ran — no generated test");
    assert.match(r.err, /npm test: running 2 test file\(s\); 0 department desk\(s\) left to `npm run test:desks`; 0 NOT_MEASURED here\./);
    assert.equal(failingList(r), "");
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

/* python3 is a prerequisite like deno (ruling R2, 2026-10-25). Measured
 * 2026-10-25 with every python* binary off PATH: exactly the six unittest
 * cases in test/a-verifier-key-needs-a-fixture-quartet.test.js went red, and
 * no other file changed. */
test("python absent: its file is NOT_MEASURED by name with the install line, the rest runs, exit 1", () => {
  const fx = fixture({
    files: { "a-plain.test.js": passing("a-plain"), "b-python.test.js": passing("b-python") },
    requires: { "test/b-python.test.js": ["python"] },
  });
  try {
    const r = runIn(fx);
    must(r);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /MARK:a-plain ran/);
    assert.doesNotMatch(r.out, /MARK:b-python ran/);
    assert.match(r.err, /NOT_MEASURED {2}test\/b-python\.test\.js/);
    assert.match(r.err, /needs python: python3 .*\n {4}setup: .*apt-get install -y python3/);
    assert.match(failingList(r), /✖ NOT_MEASURED: 1 test file\(s\) did not run on this machine/);
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("python present: the same file runs, nothing is NOT_MEASURED, exit 0", () => {
  const fx = fixture({
    files: { "a-plain.test.js": passing("a-plain"), "b-python.test.js": passing("b-python") },
    requires: { "test/b-python.test.js": ["python"] },
    fakePython: true,
  });
  try {
    const r = runIn(fx);
    must(r);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /MARK:b-python ran/);
    assert.doesNotMatch(r.out, /NOT_MEASURED {2}/);
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("the python probe answers false for python3 absent, not python, Python 2, or exiting non-zero", () => {
  const ws = mkdtempSync(join(tmpdir(), "test-here-py-"));
  try {
    const bin = join(ws, "bin");
    mkdirSync(bin);
    const put = (body) => { writeFileSync(join(bin, "python3"), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, "python3"), 0o755); };
    const present = () => PREREQUISITES.python.present({ root: ws, env: { PATH: bin } }); // only the shim: /usr/bin may hold a real python3
    assert.equal(present(), false, "no python3 on PATH read as present");
    put("echo 'not python'");
    assert.equal(present(), false, "a python3 that does not say it is Python read as present");
    put("echo 'Python 2.7.18'");
    assert.equal(present(), false, "Python 2 read as present");
    put("echo 'Python 3.12.3'; exit 1");
    assert.equal(present(), false, "a python3 that exits 1 read as present");
    put("echo 'Python 3.12.3'");
    assert.equal(present(), true, "control: a python3 that answers");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("this repository's manifest names the python-dependent file as needing python", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "test", "prerequisites.json"), "utf8"));
  assert.deepEqual(manifest.requires["test/a-verifier-key-needs-a-fixture-quartet.test.js"], ["python"]);
});

test("a pass with a desk left out says so in the plan line — and the desk never runs", () => {
  const fx = fixture({
    files: { "a-plain.test.js": passing("a-plain"), "c-desk.test.js": failing("c-desk") },
    desks: ["test/c-desk.test.js"],
  });
  try {
    const r = runIn(fx);
    must(r);
    assert.equal(r.status, 0, r.out);
    assert.doesNotMatch(r.out, /MARK:c-desk ran/);
    assert.match(r.err, /^npm test: running 1 test file\(s\); 1 department desk\(s\) left to `npm run test:desks`; 0 NOT_MEASURED here\.$/m);
    assert.doesNotMatch(r.out, /every test file/);
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("each package probe answers false for a package that is absent or half there — present() is a probe, not a constant", () => {
  const ws = mkdtempSync(join(tmpdir(), "test-here-probe-"));
  const root = join(ws, "repo");
  mkdirSync(root);
  try {
    // The package is not in the checkout.
    assert.equal(PREREQUISITES.morning.present({ root, env: {} }), false, "morning absent read as present");
    assert.equal(PREREQUISITES.stwin.present({ root, env: {} }), false, "stwin absent read as present");
    // packages/morning there but never installed: its suites need node_modules.
    const morning = packageDir("morning", root);
    const stwin = packageDir("stwin", root);
    mkdirSync(morning, { recursive: true });
    writeFileSync(join(morning, "package.json"), "{}\n");
    assert.equal(PREREQUISITES.morning.present({ root, env: {} }), false, "morning without node_modules read as present");
    // A node_modules with no package.json is not the package either.
    rmSync(join(morning, "package.json"));
    mkdirSync(join(morning, "node_modules"));
    assert.equal(PREREQUISITES.morning.present({ root, env: {} }), false, "a bare packages/morning/node_modules read as present");
    // A sibling checkout BESIDE the repository (the layout before 2026-10-30) is not the package.
    mkdirSync(join(ws, "stwin"));
    writeFileSync(join(ws, "stwin", "package.json"), "{}\n");
    assert.equal(PREREQUISITES.stwin.present({ root, env: {} }), false, "a ../stwin beside the repository read as packages/stwin");
    // Controls: both whole.
    writeFileSync(join(morning, "package.json"), "{}\n");
    mkdirSync(stwin, { recursive: true });
    writeFileSync(join(stwin, "package.json"), "{}\n");
    assert.equal(PREREQUISITES.morning.present({ root, env: {} }), true, "control: a whole packages/morning");
    assert.equal(PREREQUISITES.stwin.present({ root, env: {} }), true, "control: a whole packages/stwin");
    // deno: absent from PATH, or a binary that is not deno, is absent.
    const bin = join(ws, "bin");
    mkdirSync(bin);
    assert.equal(PREREQUISITES.deno.present({ root, env: { PATH: bin } }), false, "no deno on PATH read as present");
    writeFileSync(join(bin, "deno"), "#!/bin/sh\necho 'not deno'\n");
    chmodSync(join(bin, "deno"), 0o755);
    assert.equal(PREREQUISITES.deno.present({ root, env: { PATH: `${bin}:/bin:/usr/bin` } }), false, "a deno that does not say it is deno read as present");
    writeFileSync(join(bin, "deno"), "#!/bin/sh\necho 'deno 2.9.6 (fixture)'\nexit 1\n");
    assert.equal(PREREQUISITES.deno.present({ root, env: { PATH: `${bin}:/bin:/usr/bin` } }), false, "a deno that exits 1 read as present");
    writeFileSync(join(bin, "deno"), "#!/bin/sh\necho 'deno 2.9.6 (fixture)'\n");
    assert.equal(PREREQUISITES.deno.present({ root, env: { PATH: `${bin}:/bin:/usr/bin` } }), true, "control: a deno that answers");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});


test("packages: packages/morning not installed is NOT_MEASURED by name, through the real script, while packages/stwin present runs", () => {
  const fx = fixture({
    files: { "a-plain.test.js": passing("a-plain"), "m.test.js": passing("needs-morning"), "s.test.js": passing("needs-stwin") },
    requires: { "test/m.test.js": ["morning"], "test/s.test.js": ["stwin"] },
    siblings: ["stwin"],
  });
  try {
    const r = runIn(fx);
    must(r);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /MARK:needs-stwin ran/);
    assert.doesNotMatch(r.out, /MARK:needs-morning ran/);
    assert.match(r.err, /NOT_MEASURED {2}test\/m\.test\.js/);
    assert.match(r.err, /setup: install the worker's dependencies: npm ci --prefix packages\/morning {3}\(morning is part of this repository since 2026-10-30 — bin\/packages\.mjs\)/);
    assert.doesNotMatch(r.out, /<[a-z ]+repository>/, "a setup line with a placeholder is not a command a stranger can run");
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("packages: packages/morning installed runs its file; packages/stwin absent is NOT_MEASURED with its own setup line", () => {
  const fx = fixture({
    files: { "a-plain.test.js": passing("a-plain"), "m.test.js": passing("needs-morning"), "s.test.js": passing("needs-stwin") },
    requires: { "test/m.test.js": ["morning"], "test/s.test.js": ["stwin"] },
    siblings: ["morning"],
  });
  try {
    const r = runIn(fx);
    must(r);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /MARK:needs-morning ran/);
    assert.doesNotMatch(r.out, /MARK:needs-stwin ran/);
    assert.match(r.err, /NOT_MEASURED {2}test\/s\.test\.js/);
    assert.match(r.err, /setup: restore it: git checkout -- packages\/stwin {3}\(stwin is part of this repository since 2026-10-30 — bin\/packages\.mjs\)/);
    assert.doesNotMatch(r.out, /<[a-z ]+repository>/, "a setup line with a placeholder is not a command a stranger can run");
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("a failure among the files that ran is named at the end with its real file:line, beside — not hidden behind — NOT_MEASURED", () => {
  const fx = fixture({
    files: { "a-broken.test.js": failing("a-broken"), "b-deno.test.js": passing("b-deno") },
    requires: { "test/b-deno.test.js": ["deno"] },
  });
  try {
    const r = runIn(fx);
    must(r);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /MARK:a-broken ran/);
    const end = failingList(r);
    // The failing test BY NAME, at the real file (not the selection's symlink) — not 6000 lines up in the TAP.
    assert.match(end, /test at test\/a-broken\.test\.js:3:1\n✖ a-broken/, r.err);
    assert.doesNotMatch(end, /\.npm-test\/a-broken/, "the failure points at the selection's symlink, not the test file");
    assert.match(end, /✖ NOT_MEASURED: 1 test file\(s\) did not run on this machine/);
    assert.match(end, /NOT_MEASURED {2}test\/b-deno\.test\.js/);
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("a manifest entry naming a file that is not on disk is a refusal (exit 2) by name, and nothing runs", () => {
  const fx = fixture({
    files: { "a-plain.test.js": passing("a-plain") },
    requires: { "test/gone.test.js": ["deno"] },
  });
  try {
    // A selection left by an earlier run must not be what runs instead.
    mkdirSync(join(fx.repo, SELECTION_DIR), { recursive: true });
    writeFileSync(join(fx.repo, SELECTION_DIR, "stale.test.js"), passing("stale"));
    const r = runIn(fx);
    assert.equal(r.status, 2, r.out);
    assert.match(r.err, /npm test: refused — test\/prerequisites\.json names test\/gone\.test\.js, which is not a test file on disk/);
    assert.doesNotMatch(r.out, /MARK:/);
    assert.doesNotMatch(r.stdout, TAP_COUNT, "node --test ran after a refusal");
    assert.ok(!existsSync(join(fx.repo, SELECTION_DIR)), "a refusal left a selection behind for the next node --test to run");
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("a selection left by an earlier run never runs: a deleted file's link, and a file NOT_MEASURED now, are both gone", () => {
  const fx = fixture({
    files: { "a-plain.test.js": passing("a-plain"), "b-deno.test.js": passing("b-deno") },
    requires: { "test/b-deno.test.js": ["deno"] },
  });
  try {
    const sel = join(fx.repo, SELECTION_DIR);
    mkdirSync(sel, { recursive: true });
    writeFileSync(join(sel, "left-over.test.js"), failing("left-over"));
    symlinkSync(join("..", "test", "b-deno.test.js"), join(sel, "b-deno.test.js"));
    const r = runIn(fx);
    must(r);
    assert.equal(r.status, 1, r.out);
    assert.doesNotMatch(r.out, /MARK:left-over ran/);
    assert.doesNotMatch(r.out, /MARK:b-deno ran/, "deno is absent: b-deno ran through a link from an earlier run");
    assert.match(r.out, /MARK:a-plain ran/);
    assert.deepEqual(readdirSync(sel).sort(), [NOT_MEASURED_ENTRY, "a-plain.test.js"].sort());
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("a selection directory this runner did not make is refused, and what it points at is left alone", () => {
  const fx = fixture({ files: { "a-plain.test.js": passing("a-plain") } });
  try {
    const elsewhere = join(fx.ws, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "keep.test.js"), failing("elsewhere"));
    symlinkSync(elsewhere, join(fx.repo, SELECTION_DIR));
    const r = runIn(fx);
    assert.equal(r.status, 2, r.out);
    assert.match(r.err, /npm test: refused — \.npm-test exists and is a symlink, not the directory this runner writes/);
    assert.doesNotMatch(r.out, /MARK:/);
    assert.ok(existsSync(join(elsewhere, "keep.test.js")), "the runner deleted through a symlink it did not make");
    assert.ok(lstatSync(join(fx.repo, SELECTION_DIR)).isSymbolicLink(), "the runner removed a symlink it did not make");
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("a test file with the generated test's name is refused, not overwritten", () => {
  const fx = fixture({
    files: { "a-plain.test.js": passing("a-plain"), [NOT_MEASURED_ENTRY]: passing("mine"), "b-deno.test.js": passing("b-deno") },
    requires: { "test/b-deno.test.js": ["deno"] },
  });
  try {
    const r = runIn(fx);
    assert.equal(r.status, 2, r.out);
    assert.match(r.err, new RegExp(`npm test: refused — test/${NOT_MEASURED_ENTRY.replace(/[.]/g, "\\.")} is a test file, and that is the name of the test this runner generates`));
    assert.match(readFileSync(join(fx.repo, "test", NOT_MEASURED_ENTRY), "utf8"), /MARK:mine/);
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("the runner takes no arguments: anything after it is a usage refusal (exit 2), not a run", () => {
  const fx = fixture({ files: { "a-plain.test.js": passing("a-plain") } });
  try {
    for (const extra of [["--select"], ["--verdict", "0"], ["x"]]) {
      const r = spawnSync(process.execPath, [join(fx.repo, "bin", "test-here.mjs"), ...extra], { cwd: fx.repo, encoding: "utf8" });
      assert.equal(r.status, 2, `${extra.join(" ")}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /usage: node bin\/test-here\.mjs {3}\(no arguments/);
      assert.ok(!existsSync(join(fx.repo, SELECTION_DIR)), `${extra.join(" ")} wrote a selection`);
    }
    const ok = spawnSync(process.execPath, [join(fx.repo, "bin", "test-here.mjs")], { cwd: fx.repo, encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.deepEqual(readdirSync(join(fx.repo, SELECTION_DIR)), ["a-plain.test.js"]);
    assert.ok(lstatSync(join(fx.repo, SELECTION_DIR, "a-plain.test.js")).isSymbolicLink(), "control: the selection is a link to the test file, not a copy");
  } finally {
    rmSync(fx.ws, { recursive: true, force: true });
  }
});

test("plan(): each input that would make it stop being a selection is refused (rule 11)", () => {
  const files = ["test/a.test.js", "test/b.test.js"];
  assert.throws(() => plan({ files: [], requires: {}, have: {} }), /glob found nothing/);
  assert.throws(() => plan({ files, requires: { "test/b.test.js": ["ruby"] }, have: { ruby: true } }), /unknown prerequisite "ruby"/);
  assert.throws(() => plan({ files, requires: { "test/b.test.js": [] }, have: {} }), /no prerequisites/);
  // A prerequisite nobody probed is not "present": undefined, 1 and "true" all refuse.
  for (const v of [undefined, 1, "true", null]) {
    assert.throws(() => plan({ files, requires: { "test/b.test.js": ["deno"] }, have: { deno: v } }), /was not probed/, String(v));
  }
  assert.throws(() => plan({ files, desks: files, requires: {}, have: {} }), /nothing to run/);
  assert.throws(() => plan({ files: ["test/a.test.js"], requires: { "test/a.test.js": ["deno"] }, have: { deno: false } }), /nothing to run/);
  const p = plan({ files, desks: [], requires: { "test/b.test.js": ["deno", "stwin"] }, have: { deno: true, stwin: false } });
  assert.deepEqual(p, { run: ["test/a.test.js"], notMeasured: [{ file: "test/b.test.js", missing: ["stwin"] }], desks: [] });
  assert.equal(notMeasuredReport([]), "");
});

test("this repository's manifest: every entry exists, none is a desk, and the plan partitions the whole glob", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "test", "prerequisites.json"), "utf8"));
  const entries = Object.entries(manifest.requires || {});
  assert.ok(entries.length >= 1, "the manifest names nothing — then a fresh clone's sibling and deno suites are red again");
  const files = readdirSync(join(ROOT, "test")).filter((f) => f.endsWith(".test.js")).sort().map((f) => `test/${f}`);
  const desks = readDesks(readFileSync(join(ROOT, "test", "desk-graders.txt"), "utf8"));
  for (const [f, needs] of entries) {
    assert.ok(existsSync(join(ROOT, f)), `${f} is in test/prerequisites.json but not on disk`);
    assert.ok(!desks.includes(f), `${f} is a desk AND a prerequisite entry — it would be reported twice`);
    for (const n of needs) assert.ok(Object.hasOwn(PREREQUISITES, n), `${f}: unknown prerequisite ${n}`);
  }
  // With nothing present, every file is still accounted for: run, NOT_MEASURED, or a desk.
  const p = plan({ files, desks, requires: manifest.requires, have: Object.fromEntries(Object.keys(PREREQUISITES).map((k) => [k, false])) });
  assert.deepEqual([...p.run, ...p.notMeasured.map((n) => n.file), ...p.desks].sort(), files);
  assert.equal(p.notMeasured.length, entries.length);
  assert.equal(p.desks.length, desks.length);
});

