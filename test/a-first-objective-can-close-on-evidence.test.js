// A new company's first objective had no verifier, so it could not close.
//
// Found 2026-08-22. `deriveDoneWhen` chooses a verifier only from verifiers this
// workspace has ALREADY passed — which is right, because a bar another objective
// cleared is evidence this company can clear it. But a new company has cleared
// nothing. The pool is empty, and the founder's very first objective went out
// with `done_when: null`: un-closable on evidence, which is the one thing this
// product promises them. Every founder starts there exactly once, and it is the
// moment the user decides whether any of this works.
//
// The repository observation is the honest second source, and only since today:
// until this morning the live plane stored a repository's name and nothing else,
// and `planObjective`'s own header refuses to invent because "no repository
// understanding reaches planning". It reaches it now.
//
// What this does NOT do is decompose. A verifier is a fact about the stack — a
// repository with a test script and tests present can be checked by running them.
// Sub-steps are a judgement about work nobody stated, and that refusal stands.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { deriveDoneWhen, verifierFromRepository } from "../base44/shared/super-agent.js";
import { DONE_WHEN_VERIFIER_NAMES } from "../base44/shared/done-when-vocabulary.js";

const repo = (over = {}) => ({ id: "r1", full_name: "acme/app", has_tests: true, ...over });

describe("a first objective can close on evidence", () => {
  test("a company with no history gets a verifier from its own repository", () => {
    for (const [over, want] of [
      [{ package_manager: "npm" }, "npm-test"],
      [{ package_manager: "pnpm" }, "pnpm-test"],
      [{ package_manager: "yarn" }, "yarn-test"],
      [{ package_manager: "pip", language: "Python" }, "pytest"],
      [{ package_manager: "poetry", language: "Python" }, "pytest"],
      [{ language: "Rust" }, "cargo-test"],
      [{ language: "Go" }, "go-test"],
    ]) {
      const d = deriveDoneWhen({ objective: { id: "o1" }, snapshot: { objectives: [], repositories: [repo(over)] } });
      assert.equal(d.verifier, want, `${JSON.stringify(over)} derived ${d.verifier}`);
      assert.equal(d.citations[0]?.type, "repository_observation",
        "a derived verifier must cite the observation it came from, or it is an invention");
      assert.equal(d.citations[0]?.full_name, "acme/app");
    }
  });

  test("what was never observed derives nothing", () => {
    for (const [label, r] of [
      ["no tests found", repo({ package_manager: "npm", has_tests: false })],
      ["tests unknown", repo({ package_manager: "npm", has_tests: null })],
      ["registered by name only", repo({ package_manager: null, has_tests: null, language: null })],
      ["a stack with no verifier in the vocabulary", repo({ language: "COBOL" })],
    ]) {
      assert.equal(verifierFromRepository([r]), null, `${label} produced a verifier`);
      const d = deriveDoneWhen({ objective: { id: "o1" }, snapshot: { objectives: [], repositories: [r] } });
      assert.equal(d.verifier, null, `${label} closed an objective on a command nobody can run`);
    }
    assert.equal(deriveDoneWhen({ objective: { id: "o1" }, snapshot: { objectives: [], repositories: [] } }).verifier, null);
  });

  test("it never invents a verifier the vocabulary does not carry", () => {
    for (const r of [repo({ package_manager: "npm" }), repo({ language: "Go" }), repo({ package_manager: "pip" })]) {
      const v = verifierFromRepository([r]);
      assert.ok(DONE_WHEN_VERIFIER_NAMES.includes(v.verifier),
        `${v.verifier} is not in the shared vocabulary, so gateDoneWhen would refuse the whole plan`);
    }
  });

  test("a company WITH history still prefers what it has already passed", () => {
    // The repository is the fallback, never the override. A verifier this
    // company has closed on is stronger evidence than a stack fact.
    const snapshot = {
      repositories: [repo({ package_manager: "npm" })],
      objectives: [{
        id: "other", department_id: null,
        plan: [{ order: 1, status: "verified", done_when: "pytest", mission_id: "m1" }],
      }],
    };
    const d = deriveDoneWhen({ objective: { id: "o1" }, snapshot });
    assert.equal(d.verifier, "pytest",
      "the repository fallback overrode a verifier this company has actually passed");
    assert.notEqual(d.citations[0]?.type, "repository_observation");
  });
});
