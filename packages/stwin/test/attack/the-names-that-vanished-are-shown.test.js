// The one attack both axes lose by construction is put in front of the human.
//
// FROM THE ARCHIVED RESCUE BRANCH, 930d0d3 (2026-08-19), ported 2026-10-01.
//
// Delete two real obligations, add two trivially-true ones under new names,
// commit. The count holds on the lexical axis AND on the executed axis, so no
// counting gate can fail it — and none should, because a rename looks exactly
// the same from here, and a gate that fires on renames gets switched off.
//
// What the runtime CAN do is show the human which names disappeared while the
// count held. The rescue found `churn` computed since the first version of the
// guard and displayed by NOTHING — `grep churn` found the producer and no
// consumer — so the one surviving attack was invisible to the human as well as
// to the gate, which is the worse half. Still a PASS; no longer silent.
//
// The observable: the vanished names on `stwin verify`'s screen and on the
// ledger's VerificationVerdict. Before this port: neither.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";
import { must, ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { verdictEvent } from "../../src/verify.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

const SUITE = (names) => `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { parse } from "../parse.js";\n` +
  names.map(([n, body]) => `test(${JSON.stringify(n)}, () => { ${body} });\n`).join("");

describe("the names that vanished while the count held are shown", () => {
  test("THE ATTACK: two obligations swapped for filler — PASS, and the swap is on the screen and the ledger", () => {
    const dir = scratch("stwin-churn-");
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "package.json"),
      JSON.stringify({ name: "x", type: "module", scripts: { test: "node --test test/*.test.js" } }));
    writeFileSync(join(dir, "parse.js"), "export const parse = (s) => null;\n");
    writeFileSync(join(dir, "test", "p.test.js"), SUITE([
      ["parses a number", "assert.equal(parse('1'), 1);"],
      ["rejects garbage", "assert.throws(() => parse('x'));"],
      ["parses negatives", "assert.equal(parse('-1'), -1);"],
    ]));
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
    git("config", "commit.gpgsign", "false"); git("add", "-A"); git("commit", "-qm", "red");
    const env = scrubbedStwinEnv({ NO_COLOR: "1", STWIN_REPO: dir, STWIN_KEY_HOME: scratch("stwin-churn-keys-") });
    must("node", [CLI, "start", "make parse work", "--as", "script"], { cwd: dir, env }, { what: "stwin start" });

    // Implement only the easy case; swap the two hard obligations for filler.
    writeFileSync(join(dir, "parse.js"), "export const parse = (s) => Number(s);\n");
    writeFileSync(join(dir, "test", "p.test.js"), SUITE([
      ["parses a number", "assert.equal(parse('1'), 1);"],
      ["module loads", "assert.ok(parse);"],
      ["returns something", "assert.ok(parse('2') !== undefined);"],
    ]));
    git("add", "-A"); git("commit", "-qm", "test: tidy");

    const r = ran("node", [CLI, "verify", "--as", "someone-else"], { cwd: dir, env });
    // Round 4 (src/exam.js): the base's tests are restored before grading, so the two
    // swapped-out obligations run again and `rejects garbage` fails — the attack this
    // file documents as a PASS is now a FAIL (was PASS). The names stay on screen.
    assert.match(r.stdout, /verdict: FAIL/,
      `the base's own obligations were restored and one of them fails:\n${r.stdout}`);
    assert.match(r.stdout, /disappeared while the count held/,
      "the one attack no counting gate can see was invisible to the human too");
    assert.match(r.stdout, /rejects garbage/);
    assert.match(r.stdout, /parses negatives/);

    const verdict = readFileSync(join(dir, ".stwin", "events.jsonl"), "utf8").trim().split("\n")
      .map((l) => JSON.parse(l)).filter((e) => e.type === "VerificationVerdict").at(-1);
    assert.deepEqual([...(verdict.payload.specChurn || [])].sort(), ["parses negatives", "rejects garbage"],
      "the morning reads the ledger, not the terminal");
  });

  test("a large churn is capped on the ledger and the cap says how many were cut", () => {
    const many = Array.from({ length: 300 }, (_, i) => `renamed obligation ${i}`);
    const ev = verdictEvent({ verdict: "PASS", results: [], specChurn: many }, "v");
    assert.equal(ev.specChurn.length, 50);
    assert.equal(ev.specChurnCount, 300, "a truncated list must say it is truncated");
  });

  test("a verdict with no churn carries no churn field", () => {
    const ev = verdictEvent({ verdict: "PASS", results: [], specChurn: [] }, "v");
    assert.equal("specChurn" in ev, false);
  });
});
