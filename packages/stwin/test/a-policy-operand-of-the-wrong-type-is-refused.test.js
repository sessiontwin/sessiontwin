// A policy operand of the wrong type is refused at load, not obeyed wrongly.
//
// validateBundle type-checked `gte`, `in`, `atLeast` and `atMost`, and nothing
// else. The four string operators went straight to matchOne:
//
//   contains: ["rm -rf", "curl"]
//       `"rm -rf /tmp/x".includes(["rm -rf","curl"])` coerces the array to the
//       string "rm -rf,curl", which no real command contains. A DENY the
//       customer wrote over a list of commands matched nothing, and
//       `rm -rf /tmp/x` was ALLOWed. R13: the guard did not fail, it ceased
//       to exist, and the bundle looked fine.
//   glob: ["*.env", "*.pem"]
//       `pattern.split` is not a function on an array, so every evaluate()
//       threw a TypeError. In the CLI that throw sits outside the
//       PolicyInvalid catch, so every proposal and every hooked tool call
//       died on a stack line that named neither the rule nor the key.
//
// The fix is the same shape as S1/S2/P1: refuse the bundle at load, naming the
// rule and the key, so `new Policy(bundle)` throws PolicyInvalid and the CLI's
// existing fail-closed, legible path handles it.
//
// THREE-CASE OBSERVABLE
//
//   defect   validateBundle → [], evaluate() ALLOWs `rm -rf` or throws TypeError
//   healthy  validateBundle names the rule and the operator; Policy refuses
//   broken   a shipped default bundle (stwin.policy.json, policyFor) is refused
//
// The last describe block is the load-bearing control: a validator that refused
// every string operand would pass every negative case and brick every repo.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Policy, PolicyInvalid, validateBundle } from "../src/policy.js";
import { policyFor } from "../src/init.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const bundle = (id, decision, when) => ({
  defaults: { unclassified: "REQUIRE_APPROVAL" },
  rules: [
    { id: "routine", decision: "ALLOW", when: { kind: { in: ["shell.run", "file.read"] } } },
    { id, decision, when },
  ],
});

const CONTAINS_LIST = bundle("no-destructive-shell", "DENY",
  { kind: { eq: "shell.run" }, "target.command": { contains: ["rm -rf", "curl"] } });
const GLOB_LIST = bundle("no-secret-files", "DENY",
  { kind: { eq: "file.read" }, "target.path": { glob: ["*.env", "*.pem"] } });

/** Assert the bundle is refused, and the refusal names the rule and the operator. */
function refused(b, ruleId, op) {
  const problems = validateBundle(b);
  assert.ok(problems.length > 0,
    `validateBundle accepted a bundle whose \`${op}\` operand is ${JSON.stringify(b.rules[1].when)}; ` +
    `it returned [] and the rule would be obeyed wrongly`);
  const hit = problems.find((x) => x.includes(ruleId) && x.includes(`\`${op}\``));
  assert.ok(hit, `no problem names both the rule "${ruleId}" and \`${op}\`; got: ${JSON.stringify(problems)}`);
  assert.throws(() => new Policy(b), (e) => {
    assert.ok(e instanceof PolicyInvalid, `expected PolicyInvalid, got ${e && e.name}: ${e && e.message}`);
    assert.ok(e.problems.some((x) => x.includes(ruleId)), "the PolicyInvalid problems name the rule");
    return true;
  });
  return hit;
}

describe("a list where a string operator expects a string is refused at load", () => {
  test("contains: [...] — the DENY that guarded nothing", () => {
    const hit = refused(CONTAINS_LIST, "no-destructive-shell", "contains");
    // The way out is named: a list belongs in `in`, or in one rule per string.
    assert.match(hit, /`in`|separate rules/, `the refusal suggests \`in\` or separate rules: ${hit}`);
  });

  test("glob: [...] — the TypeError on every evaluate", () => {
    const hit = refused(GLOB_LIST, "no-secret-files", "glob");
    assert.match(hit, /`in`|separate rules/, `the refusal suggests \`in\` or separate rules: ${hit}`);
  });

  test("prefix: [...] is refused the same way", () => {
    refused(bundle("no-etc", "DENY", { "target.path": { prefix: ["/etc", "/var"] } }), "no-etc", "prefix");
  });

  test("a non-string scalar in a string operator is refused too", () => {
    refused(bundle("num-contains", "DENY", { "target.command": { contains: 7 } }), "num-contains", "contains");
    refused(bundle("obj-glob", "DENY", { "target.path": { glob: { re: ".*" } } }), "obj-glob", "glob");
    refused(bundle("null-prefix", "DENY", { "target.path": { prefix: null } }), "null-prefix", "prefix");
  });

  test("eq with a list or an object is refused — `===` against one can never be true", () => {
    refused(bundle("eq-list", "DENY", { kind: { eq: ["vcs.push", "shell.run"] } }), "eq-list", "eq");
    refused(bundle("eq-obj", "DENY", { target: { eq: { env: "production" } } }), "eq-obj", "eq");
  });
});

describe("the valid shapes still load and still guard", () => {
  test("eq accepts every JSON scalar: string, finite number, boolean, null", () => {
    for (const v of ["vcs.push", 0, 3.5, true, false, null]) {
      const b = bundle("eq-scalar", "DENY", { "target.x": { eq: v } });
      assert.deepEqual(validateBundle(b), [], `eq: ${JSON.stringify(v)} must validate`);
    }
  });

  test("a string `contains` DENY matches the command it names", () => {
    const p = new Policy(bundle("no-rm", "DENY",
      { kind: { eq: "shell.run" }, "target.command": { contains: "rm -rf" } }));
    const d = p.evaluate({ kind: "shell.run", reversibility: "IRREVERSIBLE", target: { command: "rm -rf /tmp/x" } });
    assert.equal(d.decision, "DENY");
    assert.equal(d.rule, "no-rm");
  });

  test("a string `glob` evaluates without throwing", () => {
    const p = new Policy(bundle("no-env", "DENY",
      { kind: { eq: "file.read" }, "target.path": { glob: "*.env" } }));
    const d = p.evaluate({ kind: "file.read", reversibility: "PURE", target: { path: "prod.env" } });
    assert.equal(d.decision, "DENY");
  });

  test("the shipped stwin.policy.json validates with no problems", () => {
    const shipped = JSON.parse(readFileSync(join(ROOT, "stwin.policy.json"), "utf8"));
    assert.deepEqual(validateBundle(shipped), []);
    assert.doesNotThrow(() => new Policy(shipped));
  });

  test("the policy `stwin init` writes validates with no problems, with and without a contract rule", () => {
    assert.deepEqual(validateBundle(policyFor()), []);
    const withCommands = policyFor({ outcomes: [{ id: "flag", run: "grep -q yes flag.txt" }] });
    assert.deepEqual(validateBundle(withCommands), []);
    assert.doesNotThrow(() => new Policy(withCommands));
  });
});
