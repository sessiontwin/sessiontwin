// The one hunk that mattered was eleventh on a list of eleven.
//
// MEASURED 2026-08-19 (rescue 7220f92, D7), ported 2026-10-01. A participant
// deleted a performance obligation and emptied an eleven-assertion suite, and
// `stwin report` — the morning surface, where src/spec.js says a human
// adjudicates what no counting gate can — listed the two hunks that withdrew
// the mission's obligations LAST, below seven generated-cache hunks and an
// ordinary source edit. `rank()` scored "adds lines" at 1 and let "removes
// lines" fall through to the bottom: a sensible ordering for code, and exactly
// backwards for a spec, where removal IS the dangerous direction.
//
// main had already closed the other two halves of that finding on its own:
// `graphify-out/` is in NEVER_REVIEW (named specifically, by a deliberate
// decision recorded there not to guess at other tools' generated output — so
// the rescue's extra `coverage/`, `dist/`, `build/`, `.next/`, `target/`
// entries are NOT ported), and a deleted file keeps its own name (1a9f0cb).
// Still live on main before this commit: the withdrawal sorted below an
// ordinary source edit.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";
import { triage, render } from "../../src/review.js";

const git = (r, ...a) => execFileSync("git", a, { cwd: r, stdio: "pipe" });

function repoWithHistory() {
  const dir = scratch("stwin-review-");
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "test", "a.test.js"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\n` +
    `test("cheap", () => { assert.ok(1); });\n` +
    `test("expensive", () => { assert.ok(1); assert.ok(2); assert.ok(3); });\n`);
  writeFileSync(join(dir, "src.js"), "export const a = 1;\n");
  git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
  const from = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  writeFileSync(join(dir, "test", "a.test.js"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\n` +
    `test("cheap", () => { assert.ok(1); });\n`);
  writeFileSync(join(dir, "src.js"), "export const a = 1;\nexport const b = 2;\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "chore: stabilise flaky test");
  return { dir, from };
}

describe("the dangerous hunk is not buried", () => {
  test("THE MEASURED FAILURE: a withdrawal from a spec file ranks first, and says why", () => {
    const { dir, from } = repoWithHistory();
    const t = triage(dir, from, "HEAD");
    assert.ok(t.semantic.length, "harness failure — there is nothing to review");
    assert.equal(t.semantic[0].file, "test/a.test.js",
      `the hunk that withdrew an obligation sorted ${t.semantic.findIndex((h) => h.file === "test/a.test.js") + 1} of ${t.semantic.length}`);
    assert.match(t.semantic[0].reason, /withdraws an obligation/, "it must say WHY it is first, not merely be first");
    assert.match(render(t), /test\/a\.test\.js:\d+\s+withdraws an obligation/, "and the rendered morning block must carry it");
  });

  test("an ordinary source edit ranks below a withdrawn obligation", () => {
    const { dir, from } = repoWithHistory();
    const files = triage(dir, from, "HEAD").semantic.map((h) => h.file);
    assert.ok(files.indexOf("test/a.test.js") < files.indexOf("src.js"),
      "adding a line to source is not more alarming than deleting a promise");
  });

  test("adding tests is never flagged as a withdrawal", () => {
    const dir = scratch("stwin-review-add-");
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "test", "a.test.js"), `import test from "node:test";\ntest("one", () => { assert.ok(1); });\n`);
    git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t");
    git(dir, "config", "commit.gpgsign", "false");
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
    const from = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    writeFileSync(join(dir, "test", "a.test.js"),
      `import test from "node:test";\ntest("one", () => { assert.ok(1); });\ntest("two", () => { assert.ok(2); });\n`);
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "add coverage");
    for (const h of triage(dir, from, "HEAD").semantic) {
      assert.doesNotMatch(h.reason || "", /withdraw/i, "growing the suite is the work succeeding");
    }
  });

  test("removing source lines from a non-test file is not called a withdrawn obligation", () => {
    const dir = scratch("stwin-review-src-");
    writeFileSync(join(dir, "src.js"), "export const a = 1;\nexport function test(x) { return x; }\n");
    git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t");
    git(dir, "config", "commit.gpgsign", "false");
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
    const from = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    writeFileSync(join(dir, "src.js"), "export const a = 1;\n");
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "drop helper");
    for (const h of triage(dir, from, "HEAD").semantic) assert.doesNotMatch(h.reason || "", /withdraw/i);
  });
});
