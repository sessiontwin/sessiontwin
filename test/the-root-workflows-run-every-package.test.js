/**
 * GITHUB RUNS ONLY ROOT WORKFLOWS — SO EVERY PACKAGE'S CI HAS A ROOT COPY, AND
 * THE COPY IS ITS PACKAGE'S FILE.
 *
 * Since 2026-10-30 morning, stwin and the Workforce plugin are packages of this
 * repository. Their CI definitions stayed where each package's own suite reads
 * and guards them (packages/<name>/.github/...), and GitHub never runs a
 * workflow from there. bin/package-workflows.mjs derives the root copies.
 *
 * DISTINGUISHING OBSERVABLES (rule 4):
 *   - each root copy is byte-for-byte what the generator makes from the
 *     package's current file (an edit to either side alone goes red here);
 *   - each root copy runs its steps in the package's directory;
 *   - the morning copy assigns no MORNING_TEST_SIBLINGS=absent (in this
 *     repository the siblings are present, and declaring them absent is the
 *     one way that suite skips);
 *   - the Company OS ci.yml checks out no sibling repository and needs no
 *     SESSION_TWIN secret;
 *   - the generator refuses a package file whose shape it does not know,
 *     rather than emitting a copy with a transform silently not applied.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OUTPUTS, render } from "../bin/package-workflows.mjs";
import { REPO_ROOT } from "../bin/packages.mjs";

test("every root copy is what bin/package-workflows.mjs makes from its package's file", () => {
  const rendered = render();
  assert.ok(rendered.length >= 5, `HARNESS: only ${rendered.length} outputs rendered`);
  for (const { out, source, body } of rendered) {
    const p = join(REPO_ROOT, out);
    assert.ok(existsSync(p), `${out} is missing — run: node bin/package-workflows.mjs --write`);
    assert.equal(readFileSync(p, "utf8"), body, `${out} differs from what ${source} makes — run: node bin/package-workflows.mjs --write`);
  }
});

test("each package's workflow runs in that package's directory", () => {
  const want = {
    ".github/workflows/stwin.yml": "packages/stwin",
    ".github/workflows/stwin-publish.yml": "packages/stwin",
    ".github/workflows/morning.yml": "packages/morning",
    ".github/workflows/workforce.yml": "plugins/workforce",
  };
  for (const [file, dir] of Object.entries(want)) {
    const text = readFileSync(join(REPO_ROOT, file), "utf8");
    assert.match(text, new RegExp(`^defaults:\\n  run:\\n(?:    .*\\n)*?    working-directory: ${dir.replace("/", "\\/")}\\n`, "m"), `${file} does not run in ${dir}`);
  }
  const stwin = readFileSync(join(REPO_ROOT, ".github/workflows/stwin.yml"), "utf8");
  assert.doesNotMatch(stwin, /uses: \.\/\.github\/actions\/runner-preflight\b/, "stwin.yml points at an action path that does not exist at the root");
  assert.match(stwin, /uses: \.\/\.github\/actions\/stwin-runner-preflight/);
  assert.ok(existsSync(join(REPO_ROOT, ".github/actions/stwin-runner-preflight/action.yml")));
});

test("the morning copy does not declare its siblings absent; the package's own file still does", () => {
  const root = readFileSync(join(REPO_ROOT, ".github/workflows/morning.yml"), "utf8");
  assert.doesNotMatch(root, /^\s*"MORNING_TEST_SIBLINGS=absent"/m);
  assert.doesNotMatch(root, /path: morning\b/);
  // control: the transform had something to remove
  const own = readFileSync(join(REPO_ROOT, "packages/morning/.github/workflows/ci.yml"), "utf8");
  assert.match(own, /^\s*"MORNING_TEST_SIBLINGS=absent"/m, "control: the package file no longer declares absence — this check proves nothing");
});

test("the publish copy fires on stwin-v tags and still refuses while the package is private", () => {
  const t = readFileSync(join(REPO_ROOT, ".github/workflows/stwin-publish.yml"), "utf8");
  assert.match(t, /the release tag is stwin-vX\.Y\.Z/);
  assert.doesNotMatch(t, /tags: \["v\*"\]/);
  assert.match(t, /refuse while package\.json is private/);
});

test("the Company OS workflow checks out no sibling repository and needs no sibling secret", () => {
  const ci = readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
  assert.doesNotMatch(ci, /secrets\.SESSION_TWIN/);
  assert.doesNotMatch(ci, /_siblings\//);
  assert.doesNotMatch(ci, /repository: .*\/(?:stwin|morning)\s*$/m);
});

test("the generator refuses a package file whose shape it does not know", () => {
  const morning = OUTPUTS.find((o) => o.out === ".github/workflows/morning.yml");
  assert.throws(() => morning.make("\nname: ci\njobs:\n  test:\n    runs-on: ubuntu-latest\n"), /package-workflows: expected/);
  const stwin = OUTPUTS.find((o) => o.out === ".github/workflows/stwin.yml");
  assert.throws(() => stwin.make("\nname: something-else\njobs: {}\n"), /package-workflows: expected/);
});
