/**
 * A missing sibling checkout is a HARNESS failure, never a skip or a pass (debt T10).
 *
 * The suites that read `sessiontwin/` beside morning find it through
 * `test/helpers/sibling.mjs`. This file proves that helper's one policy in both
 * directions: a file that is there resolves to a path that exists, and a file
 * that is not there throws an error that says HARNESS and names every place it
 * looked, rather than returning something a caller could skip on.
 *
 * One exception, and it has to be declared: a run that sets
 * MORNING_TEST_SIBLINGS=absent (the CI, which checks out morning alone — see
 * .github/workflows/ci.yml) skips the tests that read an absent sibling, each
 * with a reason naming the file it needed. Undeclared absence stays HARNESS;
 * a sibling that IS present is read whatever the variable says; and a value
 * the suite does not know is refused, so a typo cannot turn into a skip.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import {
  siblingPath, siblingCandidates, importSibling, MORNING_ROOT,
  siblingSkip, stwinSkip, stwinPath, stwinCandidates, skipUnlessPresent, SIBLINGS_ENV,
} from "./helpers/sibling.mjs";

test("a sibling file that exists resolves to that file", { skip: siblingSkip("base44", "shared", "machine-claim.js") }, () => {
  const p = siblingPath("base44", "shared", "machine-claim.js");
  assert.ok(existsSync(p), p);
  assert.ok(siblingCandidates("base44", "shared", "machine-claim.js").includes(p));
});

test("a sibling file that does not exist throws HARNESS and names every candidate", () => {
  const segments = ["no-such-dir", "no-such-file.ts"];
  let err = null;
  try { siblingPath(...segments); } catch (e) { err = e; }
  assert.ok(err, "siblingPath returned instead of failing loud");
  assert.match(err.message, /^HARNESS: sessiontwin\/no-such-dir\/no-such-file\.ts is not beside morning/);
  for (const c of siblingCandidates(...segments)) assert.ok(err.message.includes(c), `candidate not named: ${c}`);
  assert.match(err.message, /fails rather than skips/);
  // The refusal carries its fix: a stranger with morning alone is told the one declaration that runs the rest.
  assert.match(err.message, /MORNING_TEST_SIBLINGS=absent npm test/);
  let serr = null;
  try { stwinPath("no-such-file.js"); } catch (e) { serr = e; }
  assert.match(String(serr?.message), /^HARNESS: stwin\/no-such-file\.js is not beside morning[\s\S]*MORNING_TEST_SIBLINGS=absent npm test/);
});

test("importSibling rejects through the same policy", async () => {
  await assert.rejects(importSibling("no-such-module.js"), /^Error: HARNESS: /);
});

test("no suite reaches the sibling checkout except through the helper", () => {
  // The four old policies each spelled the path by hand. A new hand-spelled
  // relative path to the sibling is a fifth policy waiting to happen.
  const HAND_SPELLED = /["'`](?:\.\.\/)+sessiontwin\b|["']\.\.["'],\s*["']sessiontwin["']|join\([^)]*MONOREPO[^)]*["']sessiontwin["']/;
  // stwin's source is held to the same rule: a path.join whose segments climb
  // to a sibling named stwin is that path spelled by hand (prose naming it is not code).
  const HAND_SPELLED_STWIN = /["']\.\.["'],\s*["']stwin["']/;
  // In the monorepo (2026-10-30) the sessiontwin checkout is the repository
  // root, MORNING_ROOT/../.. — climbing there by hand is the same fifth policy.
  const HAND_SPELLED_ROOT = /MORNING_ROOT,\s*["']\.\.["'],\s*["']\.\.["']/;
  const offenders = [];
  for (const sub of ["", "helpers"]) {
    const dir = join(MORNING_ROOT, "test", sub);
    for (const name of readdirSync(dir)) {
      if (!/\.m?js$/.test(name) || (sub === "helpers" && name === "sibling.mjs")) continue;
      const text = readFileSync(join(dir, name), "utf8");
      if (HAND_SPELLED.test(text) || HAND_SPELLED_STWIN.test(text) || HAND_SPELLED_ROOT.test(text)) offenders.push(join(sub, name));
    }
  }
  assert.deepEqual(offenders, [], "these reach sessiontwin/ or stwin/ by hand, not through test/helpers/sibling.mjs");
});

/* ---------------------------------------------------------------------------
 * Declared absence: the one way a missing sibling becomes a skip.
 * ------------------------------------------------------------------------- */

const HERE_FILE = join(MORNING_ROOT, "test", "a-missing-sibling-checkout-is-a-harness-failure.test.js");
const MISSING = [join(MORNING_ROOT, "no-such-sibling", "x.ts")];

test("declared absent, and absent: a skip whose reason names the file, every place looked, and the declaration", () => {
  const why = skipUnlessPresent("sessiontwin/x.ts", MISSING, { [SIBLINGS_ENV]: "absent" });
  assert.equal(typeof why, "string");
  assert.match(why, /sessiontwin\/x\.ts/);
  assert.ok(why.includes(MISSING[0]), why);
  assert.match(why, /MORNING_TEST_SIBLINGS=absent/);
});

test("declared absent, but present: no skip — a sibling that is here is read", () => {
  assert.equal(skipUnlessPresent("morning/test/this file", [HERE_FILE], { [SIBLINGS_ENV]: "absent" }), false);
});

test("absent, not declared: no skip — the test runs and its siblingPath fails HARNESS", () => {
  assert.equal(skipUnlessPresent("sessiontwin/x.ts", MISSING, {}), false);
  assert.equal(skipUnlessPresent("sessiontwin/x.ts", MISSING, { [SIBLINGS_ENV]: "" }), false);
});

test("a value the suite does not know is refused, never read as a declaration either way", () => {
  for (const v of ["1", "true", "Absent", "absnet", " absent", "present"]) {
    assert.throws(() => skipUnlessPresent("sessiontwin/x.ts", MISSING, { [SIBLINGS_ENV]: v }),
      /^Error: HARNESS: MORNING_TEST_SIBLINGS=/, JSON.stringify(v));
    // Even with the sibling present: a typo is refused where it is, not only where it would matter.
    assert.throws(() => skipUnlessPresent("x", [HERE_FILE], { [SIBLINGS_ENV]: v }), /^Error: HARNESS: /, JSON.stringify(v));
  }
});

test("the sessiontwin and stwin forms look where siblingPath and stwinPath look", () => {
  const env = { [SIBLINGS_ENV]: "absent" };
  const s = siblingSkip("no-such-dir", "no-such-file.ts");
  const w = stwinSkip("no-such-dir", "no-such-file.js");
  if (process.env[SIBLINGS_ENV] === "absent") {
    for (const c of siblingCandidates("no-such-dir", "no-such-file.ts")) assert.ok(s.includes(c), `${c} not in ${s}`);
    for (const c of stwinCandidates("no-such-dir", "no-such-file.js")) assert.ok(w.includes(c), `${c} not in ${w}`);
  } else {
    assert.equal(s, false);
    assert.equal(w, false);
  }
  assert.ok(skipUnlessPresent("x", siblingCandidates("no-such-dir", "no-such-file.ts"), env));
  let err = null;
  try { stwinPath("no-such-dir", "no-such-file.js"); } catch (e) { err = e; }
  assert.ok(err, "stwinPath returned instead of failing loud");
  assert.match(err.message, /^HARNESS: stwin\/no-such-dir\/no-such-file\.js is not beside morning/);
  for (const c of stwinCandidates("no-such-dir", "no-such-file.js")) assert.ok(err.message.includes(c), `candidate not named: ${c}`);
});

/**
 * The policy end to end, through node:test itself: the same file, run with
 * the sibling declared absent and without the declaration. The observable
 * that tells them apart is the exit code AND the line node prints for the
 * test — a `# SKIP` carrying the named reason, or a failure carrying HARNESS.
 */
test("node --test: declared absence prints a named SKIP and exits 0; undeclared absence fails HARNESS and exits 1", () => {
  const box = mkdtempSync(join(tmpdir(), "morning sibling-policy-"));
  try {
    const file = join(box, "uses-a-sibling.test.mjs");
    const helper = pathToFileURL(join(MORNING_ROOT, "test", "helpers", "sibling.mjs")).href;
    writeFileSync(file, [
      `import { test } from "node:test";`,
      `import { siblingSkip, siblingPath } from ${JSON.stringify(helper)};`,
      `test("reads the plane", { skip: siblingSkip("no-such-dir", "plane.ts") }, () => { siblingPath("no-such-dir", "plane.ts"); });`,
      `test("CONTROL ran", () => {});`,
    ].join("\n"));
    const run = (extra) => {
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== SIBLINGS_ENV && k !== "NODE_TEST_CONTEXT"));
      const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], { encoding: "utf8", env: { ...env, ...extra }, timeout: 60_000 });
      assert.ok(r.status !== null && !r.error, `HARNESS: node --test did not run: ${r.error?.message || r.signal}`);
      assert.match(r.stdout, /^ok \d+ - CONTROL ran$/m, `HARNESS: the fixture file never ran its control:\n${r.stdout}${r.stderr}`);
      return { status: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const declared = run({ [SIBLINGS_ENV]: "absent" });
    assert.equal(declared.status, 0, declared.out);
    assert.match(declared.out, /^ok \d+ - reads the plane # SKIP needs sessiontwin\/no-such-dir\/plane\.ts/m);
    const undeclared = run({});
    assert.equal(undeclared.status, 1, undeclared.out);
    assert.match(undeclared.out, /^not ok \d+ - reads the plane$/m);
    assert.match(undeclared.out, /HARNESS: sessiontwin\/no-such-dir\/plane\.ts is not beside morning/);
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
});
