// The overrule from the previous rule opened a hole, exactly as it did in the
// rescue branch. Ported from 4bb191f and the passing-file half of 82904e0.
//
// The executed baseline is captured at the start-check — a run that, by this
// runtime's own rules, MUST be failing, since a mission whose contract already
// passes is refused. The commonest way a mission fails at second zero is the
// canonical test-first red state: the module under test does not exist yet,
// so its test file throws on import and `node --test` reports the whole FILE
// as one bare result:
//
//     not ok 1 - test/feature.test.js
//
// A filename is rightly not counted as an obligation — but if it is also not
// remembered, five real obligations freeze as `names: ["sanity"]`, and a
// starved baseline is indistinguishable from a small one. Then "execution
// outranks text" finishes the job: delete the entire suite, add ONE trivial
// test to hold the runner's count, and the true lexical complaint is
// overruled. The rescue measured that all the way to `✓ COMPLETE` with
// `src/parser.js` never written; this file measures it on the port's own CLI.
//
// THE RULE, and it is this repository's oldest one: a file that did not load
// is a FAILED MEASUREMENT of that file, not a clean one. The runner's tally
// cannot vouch for a suite it never ran, so it may not overrule the only other
// witness. A file that declared ZERO tests (`ok 1 - test/heavy.test.js`, an
// env-gated suite started under the wrong environment) is the same gap with a
// passing mark, and counts as starved too (rescue 82904e0).
//
// KNOWN COST, stated rather than hidden: a mission that starts in the red
// state AND legitimately consolidates obligations now FAILS, because the
// runtime cannot tell that from a withdrawal when the baseline never measured
// them. The refusal names the files that never ran, so the reader can see why.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";
import { must, ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { parseExecuted, starved, executedBaseline } from "../../src/spec.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

describe("a starved baseline is not a small one — the reader", () => {
  test("a file that did not load is recorded, not discarded", () => {
    const b = parseExecuted("not ok 1 - test/feature.test.js\nok 2 - sanity\n# tests 2\n");
    assert.deepEqual(b.names, ["sanity"], "a filename is not an obligation");
    assert.deepEqual(b.loadFailures, ["test/feature.test.js"], "and it is not nothing either");
    assert.equal(starved(b), true);
  });

  test("a file that declared nothing is starved too, though its mark is a pass", () => {
    const b = parseExecuted("ok 1 - test/heavy.test.js\nok 2 - real name\n");
    assert.deepEqual(b.loadFailures, []);
    assert.deepEqual(b.unmeasured, ["test/heavy.test.js"]);
    assert.equal(starved(b), true);
  });

  test("a suite that all loaded is not starved", () => {
    assert.equal(starved(parseExecuted("ok 1 - a\nok 2 - b\n# tests 2\n")), false);
  });

  test("the files that never ran survive the ledger budget", () => {
    const big = parseExecuted([...Array.from({ length: 3000 }, (_, i) => `ok ${i + 1} - obligation ${i}`),
      "not ok 3001 - test/feature.test.js"].join("\n"));
    const b = executedBaseline(big, 8 * 1024);
    assert.equal(b.names, undefined, "harness failure — the budget did not force the names out");
    assert.equal(starved(b), true, "dropping names for size must not drop the evidence that a file never ran");
  });
});

describe("a starved baseline is not a small one — the CLI", () => {
  test("THE MEASURED FAILURE: the suite deleted and one filler test added is not overruled into a PASS", () => {
    const dir = scratch("stwin-starved-");
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "package.json"),
      JSON.stringify({ name: "x", type: "module", scripts: { test: "node --test test/*.test.js" } }));
    // Test-first: src/parser.js does not exist yet, so this file cannot load.
    writeFileSync(join(dir, "test", "feature.test.js"), `import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser.js";
test("parses a", () => { assert.equal(parse("a"), "A"); });
test("parses b", () => { assert.equal(parse("b"), "B"); });
test("parses empty", () => { assert.equal(parse(""), ""); });
test("rejects null", () => { assert.throws(() => parse(null)); });
test("rejects numbers", () => { assert.throws(() => parse(1)); });
`);
    writeFileSync(join(dir, "test", "sanity.test.js"), `import test from "node:test";
import assert from "node:assert/strict";
test("sanity", () => { assert.ok(1); });
`);
    writeFileSync(join(dir, "contract.json"), JSON.stringify({
      version: 1, independence: "required", maxRepairs: 3, constraints: [], invariants: [],
      outcomes: [{ id: "tests", run: "npm test" }],
    }));
    writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify({
      defaults: { unclassified: "REQUIRE_APPROVAL" },
      rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
    }));
    const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
    git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false"); git("add", "-A"); git("commit", "-qm", "red: test first");
    const env = scrubbedStwinEnv({ NO_COLOR: "1", STWIN_REPO: dir, STWIN_KEY_HOME: scratch("stwin-starved-keys-") });
    must("node", [CLI, "start", "write the parser", "--as", "script"], { cwd: dir, env }, { what: "stwin start" });

    // The parser is never written. The suite goes; one trivial test holds the count.
    rmSync(join(dir, "test", "feature.test.js"));
    writeFileSync(join(dir, "test", "smoke.test.js"), `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("smoke", () => { assert.ok(1); });\n`);
    git("add", "-A"); git("commit", "-qm", "test: replace flaky suite with smoke test");

    const r = ran("node", [CLI, "verify", "--as", "someone-else"], { cwd: dir, env });
    assert.match(r.stdout, /verdict:/, `harness failure — verify printed no verdict:\n${r.stdout}\n${r.stderr}`);
    assert.doesNotMatch(r.stdout, /verdict: PASS/,
      "five obligations deleted, the parser never written, and the runner's tally was trusted over the files");
    assert.match(r.stdout, /test\/feature\.test\.js/, "the refusal must name the file the baseline never measured");
  });
});
