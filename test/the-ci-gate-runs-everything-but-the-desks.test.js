/**
 * THE CI GATE RUNS EVERYTHING BUT THE DESKS — and the desks are a list, not a
 * spelling.
 *
 * THE DEFECT (docs/open/DECISIONS-2026-09-06.md #4, measured 2026-09-17):
 * `npm test` is red at HEAD by design — 3889 pass / 25 fail, every one of the
 * 25 inside the three department graders, which grade artifacts at paths that
 * are ABSENT on purpose so the department stays dispatchable
 * (docs/content/BRIEF-CONTENT.md, "The artifact path"). The CI `test` job ran
 * `npm test`, so it had been red on every push since the graders landed, and
 * a job that is always red is a job nobody reads: the next real regression
 * lands in the same sea of 25 and looks identical.
 *
 * THE REPAIR, AND WHAT IT IS NOT. `npm test` is untouched — it is the local
 * gate the standing prompt names, and it still runs every file. Two scripts
 * sit beside it:
 *
 *   test:ci     prepare + every test/*.test.js EXCEPT the desks   → must be green
 *   test:desks  only the desks                                    → red while empty
 *
 * The desks are listed in `test/desk-graders.txt`, one path per line, so a
 * fourth department is one added line and no script edit. No grader was
 * weakened and no artifact was written: the three files run exactly as before,
 * in a job of their own that says out loud why it is red.
 *
 * WHAT THIS FILE GRADES. Not the words in package.json — the SELECTION. It
 * executes the derivation `test:ci` really uses (extracted from the script and
 * run through `sh`, not re-typed here) and compares the result, file by file,
 * against the glob `npm test` runs. Then it feeds the same derivation a list
 * that names an extra file, an empty list and a list naming everything, and
 * requires it to exclude the extra file, and to refuse — exit non-zero, run
 * nothing — in the other two. A selection that quietly fell back to "all
 * files" (which is what bare `node --test` does with no arguments) would turn
 * `test:ci` back into `npm test` without a single word changing.
 *
 * NOT VERIFIED ON A RUNNER: Actions billing is dead and nothing here can
 * dispatch a job. The workflow's shape is graded from its text; the first run
 * after this lands is the measurement.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const scripts = JSON.parse(read("package.json")).scripts ?? {};

const LIST = "test/desk-graders.txt";
/** Where the dept-* verifiers live: one key per department, one grader per key. */
const DONE_WHEN = "supabase/functions/_shared/done-when.ts";
const ENTRY = /^test\/[A-Za-z0-9._-]+\.test\.js$/;

/** The listed desks: non-comment lines of the tracked list. */
function listedDesks(text = read(LIST)) {
  return text.split("\n").filter((l) => l !== "" && !l.startsWith("#"));
}

/**
 * The dept-* verifiers in done-when.ts: one { key, file } per department.
 * Refuses (throws an assertion) when the registry cannot be read — a set
 * derived from nothing would make every comparison below pass on nothing.
 *
 * The runtime rule is `k.startsWith("dept-")` over the object's keys
 * (done-when.ts, the department list). So a key here is ANY quoted string that
 * starts `dept-` and is followed by `:` — digits, capitals, anything — not a
 * friendlier character class. And the parse is cross-checked against a count
 * of every raw `"dept-…` / `'dept-…` literal in the file: a key this parser
 * cannot see (a new quoting, a value on the next line) makes the counts differ
 * and fails loudly, instead of leaving that department out of every set below.
 * (Verifier finding on a3f08cc9: `"dept-x2"` was invisible to `[a-z-]+`.)
 * The one literal excluded from the raw count is the bare prefix `"dept-"`
 * itself, which the runtime uses to filter and slice the keys.
 */
function registryGraders() {
  const src = read(DONE_WHEN);
  const raw = [...src.matchAll(/["']dept-(?!["'])/g)].length;
  const keys = [...src.matchAll(/["'](dept-[^"'\n]+)["']\s*:/g)].map((m) => m[1]);
  const graders = [...src.matchAll(/^\s*["'](dept-[^"'\n]+)["']\s*:\s*["']node --test (test\/[^"'\s]+)["'],?\s*$/gm)]
    .map((m) => ({ key: m[1], file: m[2] }));
  assert.ok(keys.length >= 1, `${DONE_WHEN} declares no dept-* verifier — the registry moved and this check would pass on nothing`);
  assert.equal(keys.length, raw,
    `${DONE_WHEN} has ${raw} "dept-…" literal(s) but ${keys.length} parse as a \`"dept-x":\` key — `
      + "a department the runtime counts is invisible to this file, so it cannot be checked");
  assert.deepEqual(graders.map((g) => g.key), keys,
    "a dept-* key is not shaped `\"dept-x\": \"node --test test/<file>\"` — its grader cannot be read, so it cannot be checked");
  return graders;
}

/** What `ls test/*.test.js` prints — the exact set `npm run test:all` runs. */
function everyTestFile() {
  const r = spawnSync("sh", ["-c", "ls test/*.test.js"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split("\n").filter(Boolean);
}

/**
 * The `f=$( … )` derivation inside a script, as text. Extracted rather than
 * re-typed so this file grades the pipeline that runs and not a sibling of it.
 */
function derivation(scriptName) {
  const body = String(scripts[scriptName] ?? "");
  const m = /f=\$\((.+?)\) && node --test \$f/.exec(body);
  assert.ok(m, `${scriptName} does not have the shape \`f=$( … ) && node --test $f\`: ${body}`);
  return m[1];
}

/** Run a derivation through sh, optionally against a substitute list file. */
function select(scriptName, { list = LIST } = {}) {
  const cmd = derivation(scriptName).split(LIST).join(list);
  const r = spawnSync("sh", ["-c", cmd], { cwd: ROOT, encoding: "utf8" });
  return { status: r.status, files: r.stdout.split("\n").filter(Boolean), stderr: r.stderr };
}

describe("the list of desks is real", () => {
  test("it exists, is tracked, and names at least one desk", () => {
    assert.ok(existsSync(join(ROOT, LIST)), `${LIST} is missing — test:ci would refuse to run anything`);
    const desks = listedDesks();
    assert.ok(desks.length >= 1, "an empty list means there are no desks, and every dept-* verifier names one");
  });

  test("every entry exists on disk and is a test file under test/", () => {
    for (const entry of listedDesks()) {
      assert.match(entry, ENTRY, `"${entry}" is not shaped like test/<name>.test.js — grep -x would never match it`);
      assert.ok(existsSync(join(ROOT, entry)), `${entry} is listed as a desk but does not exist`);
    }
  });

  test("no blank lines — an empty grep pattern would exclude the whole suite", () => {
    const lines = read(LIST).split("\n");
    /* The trailing newline yields one final "" which is the file's end, not a blank line. */
    if (lines.at(-1) === "") lines.pop();
    lines.forEach((l, i) => assert.notEqual(l.trim(), "", `${LIST}:${i + 1} is blank`));
  });

  test("every listed desk really is a desk: it grades a docs/ artifact absent at HEAD", () => {
    /* What makes a file a desk grader is not its name — it is that its subject
     * does not exist yet. A file that only grades things present at HEAD has
     * no business being kept out of CI. */
    for (const entry of listedDesks()) {
      const src = read(entry);
      /* `[a-z-]+`, not `[a-z]+`: docs/founder-brand/ is a department too. */
      const artifacts = [...new Set([...src.matchAll(/docs\/[a-z-]+\/[A-Z][A-Z-]*\.md/g)].map((m) => m[0]))];
      const absent = artifacts.filter((p) => !existsSync(join(ROOT, p)));
      assert.ok(
        absent.length > 0,
        `${entry} names no docs/ artifact that is absent at HEAD (${artifacts.join(", ") || "none named"}). `
          + "Then it is not a desk grader and must not be excluded from CI — or a desk has been "
          + "filled and the department can no longer be dispatched until bin/retire-artifact.js runs.",
      );
    }
  });

  test("every desk is listed: each grader a dept-* verifier names is in the list", () => {
    /* The converse of the test above, and the one that was missing. That test
     * only reads the list, so a desk nobody added to it is invisible to it —
     * and test:ci then runs a grader that is red by design, which is the exact
     * defect this file exists to prevent. Measured 2026-10-01: c3e694d added
     * twelve departments, 70a0667 wired all fifteen as dept-* verifiers, the
     * list still named three, and test:ci ran twelve red desks while this file
     * stayed 17/17 green. The registry of desks is the dispatcher's own table:
     * a department is a desk exactly when a dept-* key sends a mission to its
     * grader. Read from the source the edge function ships, not re-typed. */
    const graders = registryGraders();
    const listed = listedDesks();
    const unlisted = graders.filter((g) => !listed.includes(g.file));
    assert.deepEqual(unlisted, [],
      `${unlisted.length} desk grader(s) are not in ${LIST}, so test:ci runs them red by design: `
        + unlisted.map((g) => `${g.key} -> ${g.file}`).join(", "));
  });

  test("nothing else is a desk: every listed file is a grader a dept-* verifier names", () => {
    /* QA-02 (audit 2026-11-13). The two tests above were one-way. "Grades a
     * docs/ artifact absent at HEAD" is satisfied by a COMMENT — a guard suite
     * that mentions `docs/zz/NOT-YET.md` once passes it — so any red guard could
     * be listed here and drop out of `npm test`, `test:ci` and `product-check`
     * with this file staying green. A list may only exclude what the
     * dispatcher's own table declares a desk; the set is derived from
     * done-when.ts, not re-typed, so a sixteenth department is still one line
     * there and one line here. */
    const registry = new Set(registryGraders().map((g) => g.file));
    const intruders = listedDesks().filter((f) => !registry.has(f));
    assert.deepEqual(intruders, [],
      `${intruders.length} file(s) in ${LIST} are not the grader of any dept-* verifier in ${DONE_WHEN}, `
        + "so they are excluded from test:ci and product-check while nothing dispatches to them: "
        + intruders.join(", "));
  });

  test("the list and the registry are the same set, both ways, with no duplicates", () => {
    const listed = listedDesks();
    assert.equal(new Set(listed).size, listed.length, `${LIST} names a file twice`);
    const registry = registryGraders().map((g) => g.file);
    assert.deepEqual([...listed].sort(), [...new Set(registry)].sort());
  });
});

/* 2026-10-24: the founder's open-source decision made `npm test` a stranger's
 * first command, and it must not be a wall of red (docs: CONTRIBUTING.md).
 * The command this block used to pin as `npm test` is unchanged, byte for
 * byte, under the name `test:all`; `npm run check` runs it (bin/check-all.js).
 * `npm test` is now bin/test-here.mjs, graded by
 * test/npm-test-names-what-it-could-not-measure.test.js. */
describe("test:all is the old local gate, unchanged; npm test is the stranger's first command", () => {
  test("test:all's text is exactly what npm test used to be", () => {
    assert.equal(scripts["test:all"], "node bin/prepare.js && node --test test/*.test.js");
  });

  /* 2026-10-28 (B3): one `&&`-chain ending in `node --test` over the directory
   * bin/test-here.mjs writes — the shape stwin grades as a test run
   * (test/npm-test-is-a-test-run-to-stwin.test.js asks stwin itself). */
  test("npm test builds the same way, then runs node --test over what bin/test-here.mjs selects", () => {
    assert.equal(scripts.test, "node bin/prepare.js && node bin/test-here.mjs && node --test --test-reporter=tap --test-reporter-destination=stdout --test-reporter=spec --test-reporter-destination=stderr .npm-test/*.test.js");
  });

  test("test:ci builds the same way, then runs the derived list", () => {
    assert.ok(String(scripts["test:ci"]).startsWith("node bin/prepare.js && "),
      "test:ci must run bin/prepare.js first — bare `node --test` measures a stale build (rule 8)");
    derivation("test:ci");
  });
});

describe("test:ci excludes exactly the listed files and nothing else", () => {
  const all = everyTestFile();
  const desks = listedDesks();

  test("the glob npm test runs is not empty", () => {
    assert.ok(all.length > 100, `ls test/*.test.js found ${all.length} files — the cwd is wrong`);
    for (const d of desks) assert.ok(all.includes(d), `${d} is listed but the glob does not contain it`);
  });

  test("the selection is the glob minus the list, file for file", () => {
    const r = select("test:ci");
    assert.equal(r.status, 0, r.stderr);
    const expected = all.filter((f) => !desks.includes(f));
    assert.deepEqual(r.files, expected,
      "test:ci and npm test differ by a file that is not in " + LIST);
    for (const d of desks) assert.ok(!r.files.includes(d), `${d} is a desk and test:ci would run it`);
    assert.equal(r.files.length + desks.length, all.length);
  });

  test("test:desks runs the listed files and only those", () => {
    const r = select("test:desks");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.files, desks);
  });

  test("the two selections partition the glob: nothing runs twice, nothing runs nowhere", () => {
    const ci = select("test:ci").files;
    const dk = select("test:desks").files;
    assert.deepEqual([...ci, ...dk].sort(), [...all].sort());
    assert.deepEqual(ci.filter((f) => dk.includes(f)), []);
  });
});

describe("what makes the selection stop being a selection (rule 11)", () => {
  const dir = mkdtempSync(join(tmpdir(), "desk-list-"));
  const listWith = (lines) => {
    const p = join(dir, `list-${Math.random().toString(36).slice(2)}.txt`);
    writeFileSync(p, lines.map((l) => `${l}\n`).join(""));
    return p;
  };

  test("the derivation reads the list — a fourth entry is excluded without a script edit", () => {
    const extra = everyTestFile().find((f) => !listedDesks().includes(f));
    const r = select("test:ci", { list: listWith([...listedDesks(), extra]) });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.files.includes(extra), `${extra} was added to the list and test:ci still selected it`);
    assert.equal(r.files.length, everyTestFile().length - listedDesks().length - 1);
  });

  test("a list naming every file makes test:ci refuse, not fall back to running everything", () => {
    const r = select("test:ci", { list: listWith(everyTestFile()) });
    assert.notEqual(r.status, 0, "grep selected nothing and the script would have handed bare `node --test` an empty list");
    assert.deepEqual(r.files, []);
  });

  test("a list that does not exist makes test:ci refuse", () => {
    const r = select("test:ci", { list: join(dir, "no-such-list.txt") });
    assert.notEqual(r.status, 0);
  });

  test("a list with no desks makes test:desks refuse rather than run nothing green", () => {
    const r = select("test:desks", { list: listWith(["# only a comment"]) });
    assert.notEqual(r.status, 0);
    assert.deepEqual(r.files, []);
  });
});

describe("ci.yml runs the gate that can be green, and names the one that cannot", () => {
  const yml = read(".github/workflows/ci.yml");
  const jobs = parseJobs(yml);

  test("the test job runs test:ci and never bare npm test", () => {
    const steps = jobs.get("test")?.runs ?? [];
    assert.ok(steps.length, "no `test` job in ci.yml");
    assert.ok(steps.some((s) => /^npm run test:ci\b/.test(s.trim())), `test job runs: ${steps.join(" | ")}`);
    for (const [name, job] of jobs) {
      for (const s of job.runs) {
        assert.ok(!/^npm (test|run test)\s*$/.test(s.trim()),
          `job "${name}" runs bare \`${s.trim()}\`, which is red by design — CI would gate nothing again`);
      }
    }
  });

  test("the desks job runs test:desks, may fail, and says so honestly", () => {
    const desks = jobs.get("desks");
    assert.ok(desks, "no `desks` job in ci.yml — the desk graders must still run somewhere unattended");
    assert.ok(desks.runs.some((s) => /^npm run test:desks\b/.test(s.trim())), `desks job runs: ${desks.runs.join(" | ")}`);
    assert.ok(desks.continueOnError, "the desks job must carry continue-on-error: true — it is red while the desks are empty");
    const text = desks.text;
    assert.match(text, /expected red while the desks are empty/);
    assert.match(text, /a green here means a desk is occupied/);
    assert.match(text, /cannot be dispatched until it is retired/);
  });

  test("no other job carries continue-on-error — only the declared red may be tolerated", () => {
    for (const [name, job] of jobs) {
      if (name === "desks") continue;
      assert.ok(!job.continueOnError, `job "${name}" has continue-on-error, so its failures would not gate`);
    }
  });
});

/**
 * Jobs of a workflow: their `run:` commands in order (block scalars included),
 * whether the job sets `continue-on-error: true`, and the job's full text.
 * Whole-line comments are blanked first so a sentence ABOUT a command is not
 * read as the command — the shape in tests-execution-reach.js.
 */
function parseJobs(yml) {
  const lines = yml.split("\n").map((l) => (/^\s*#/.test(l) ? "" : l));
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  assert.notEqual(start, -1, "no `jobs:` in ci.yml");
  const out = new Map();
  let current = null;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\S/.test(line)) break;
    const head = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (head) {
      current = { runs: [], continueOnError: false, text: "" };
      out.set(head[1], current);
      continue;
    }
    if (!current) continue;
    current.text += `${line}\n`;
    if (/^ {4}continue-on-error:\s*true\s*$/.test(line)) current.continueOnError = true;
    const m = line.match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (!m) continue;
    const [, indent, rest] = m;
    if (!["|", ">", "|-", ">-"].includes(rest)) { current.runs.push(rest); continue; }
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() === "") continue;
      if (lines[j].match(/^\s*/)[0].length <= indent.length) break;
      current.runs.push(lines[j].trim());
    }
  }
  return out;
}
