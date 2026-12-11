/**
 * A TYPED DONE-WHEN IS A PREDICATE ABOUT THE WORK, NOT A COMMAND.
 *
 * Measured 2026-09-17 (product-bar audit §3): the done-when
 * vocabulary was fourteen whole-suite commands, so "add a /login page" on a
 * healthy repository could not start — every verifier it may name was already
 * green and `stwin init` refuses a satisfied contract. This adds two
 * PARAMETERISED verifiers the wire may choose, as JSON, never as a command:
 *
 *   { "verifier": "path-exists", "path": "src/login.jsx" }
 *   { "verifier": "grep-q", "pattern": "<literal>", "path": "src/login.jsx" }
 *
 * What the wire gets to choose is the verifier name and two validated
 * arguments; the program is this package's own `lib/typed-verifier.js`,
 * spawned as argv (no shell) by stwin's verifier. G-4 stays closed: the
 * sentinel discipline from a-claimed-done-when-is-not-a-command applies.
 *
 * The PASS/FAIL half runs stwin's REAL `verify()` on a scratch git repository
 * with the fixture COMMITTED (grading happens on a clean worktree of HEAD —
 * predicate-authoring: an uncommitted file measures as absent).
 *
 * MUTATION (each alone, full suite, restore): drop the `..` segment check in
 * `typedPathProblem` → "refuses ../etc/passwd" red. Drop the absolute check →
 * "refuses an absolute path" red. Raise `TYPED_PATTERN_CAP` past 10240 →
 * "refuses a 10 KB pattern" red. Make `validateTypedDoneWhen` accept any
 * verifier name → "refuses an unknown name" red. Remove realpath containment
 * from typed-verifier.js → "a symlink that leaves the checkout" red. Remove
 * `typed`/`synthesized` from run.js's slim contract → "recorded in the
 * contract" red.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  resolveClaimedDoneWhen,
  validateTypedDoneWhen,
  parseTypedDoneWhen,
  typedDoneWhenArgv,
  typedDoneWhenCommand,
  TYPED_VERIFIERS,
  TYPED_VERIFIER_SCRIPT,
  TYPED_PATTERN_CAP,
  VERIFIERS,
} from "../lib/done-when.js";
import { runTyped } from "../lib/typed-verifier.js";
import { runMission } from "../lib/run.js";
import { tokenizeCommand } from "../node_modules/stwin/src/command.js";
import { verify } from "stwin/verify";
import { MORNING_GRADER_ROOT } from "../lib/stwin.js";
// MORNING7 F3: this file calls stwin's verify() in-process, standing in for the
// stwin child morning spawns — which carries STWIN_GRADER_ROOTS from childEnv
// (lib/stwin.js). The operator's grader directory is named the same way here.
process.env.STWIN_GRADER_ROOTS = MORNING_GRADER_ROOT;

const made = [];
process.on("exit", () => {
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
}
/** A committed repository with src/login.jsx in HEAD. */
function fixtureRepo() {
  const repo = scratch("morning-typed-repo-");
  git(repo, "init", "-q", ".");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "login.jsx"), "import React from 'react';\nexport default function Login() {}\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "login page");
  return repo;
}
function contractFor(typed) {
  const r = resolveClaimedDoneWhen(typed);
  assert.equal(r.ok, true, r.error);
  return {
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "done-when", run: r.doneWhen, provenance: r.provenance, typed: r.typed, synthesized: false }],
    independence: "required", maxRepairs: 3,
  };
}

describe("the closed vocabulary, extended by exactly four typed verifiers", () => {
  it("the table is path-exists, grep-q, repo-tests and department, with their parameters named", () => {
    // repo-tests added 2026-10-07: test/the-repo-tests-bar-is-not-met-by-editing-the-tests.test.js
    // department added 2026-10-20 (audit v2 F10): test/a-department-bar-is-graded-in-the-customers-own-checkout.test.js
    assert.deepEqual(Object.keys(TYPED_VERIFIERS), ["path-exists", "grep-q", "repo-tests", "department"]);
    assert.deepEqual([...TYPED_VERIFIERS["path-exists"].params], ["path"]);
    assert.deepEqual([...TYPED_VERIFIERS["grep-q"].params], ["path", "pattern"]);
    assert.deepEqual([...TYPED_VERIFIERS["repo-tests"].params], []);
    assert.deepEqual([...TYPED_VERIFIERS["department"].params], ["department", "path"]);
    assert.equal(TYPED_PATTERN_CAP, 256);
    assert.ok(Object.isFrozen(TYPED_VERIFIERS));
  });

  it("the whole-suite verifiers are all still there", () => {
    for (const name of ["npm-test", "npm-build", "pytest", "cargo-test", "go-test", "proof-note"]) {
      assert.equal(resolveClaimedDoneWhen(name, { home: scratch("h-") }).doneWhen, VERIFIERS[name]);
    }
    // 14 suite verifiers, plus one fixed dept-* key per document department (2026-10-01).
    assert.equal(Object.keys(VERIFIERS).length, 29, "the string vocabulary changed without this count");
    assert.equal(Object.keys(VERIFIERS).filter((k) => k.startsWith("dept-")).length, 15);
  });

  it("the JSON shapes: an object, or the JSON text of one, resolve the same way", () => {
    const asObject = resolveClaimedDoneWhen({ verifier: "path-exists", path: "src/login.jsx" });
    const asText = resolveClaimedDoneWhen('{ "verifier": "path-exists", "path": "src/login.jsx" }');
    assert.equal(asObject.ok, true);
    assert.equal(asObject.source, "typed");
    assert.equal(asObject.verifier, "path-exists");
    assert.equal(asObject.provenance, "remote", "the wire chose; that is still not local authorship");
    assert.deepEqual(asObject.typed, { verifier: "path-exists", path: "src/login.jsx" });
    assert.deepEqual(asText, asObject);

    const g = resolveClaimedDoneWhen({ verifier: "grep-q", pattern: "export default function Login", path: "src/login.jsx" });
    assert.equal(g.ok, true);
    assert.deepEqual(g.typed, { verifier: "grep-q", path: "src/login.jsx", pattern: "export default function Login" });
  });

  it("what runs is THIS machine's node and THIS package's program, plus the two arguments — argv, never sh -c", () => {
    const typed = { verifier: "grep-q", path: "src/it's here.jsx", pattern: "it's $HOME `x` | y; rm -rf ~" };
    const argv = typedDoneWhenArgv(typed);
    assert.equal(argv[0], process.execPath);
    assert.equal(argv[1], TYPED_VERIFIER_SCRIPT);
    assert.deepEqual(argv.slice(2), ["grep-q", "src/it's here.jsx", "it's $HOME `x` | y; rm -rf ~"]);
    assert.ok(!argv.some((a) => /^(sh|bash|zsh|dash)$/.test(a.split("/").pop())), "no shell in argv");
    // stwin's own tokeniser reads the command string back to the same argv:
    // the quoting is for its reader, and the metacharacters stay literal.
    const tok = tokenizeCommand(typedDoneWhenCommand(typed));
    assert.equal(tok.ok, true, tok.detail);
    assert.deepEqual(tok.argv, argv);
  });
});

describe("malformed typed input is refused with a named reason", () => {
  const cases = [
    ["refuses ../etc/passwd", { verifier: "path-exists", path: "../etc/passwd" }, /climbs out of the repository/],
    ["refuses a `..` in the middle", { verifier: "grep-q", path: "src/../../x", pattern: "a" }, /climbs out of the repository/],
    ["refuses an absolute path", { verifier: "path-exists", path: "/etc/passwd" }, /is absolute/],
    ["refuses a Windows absolute path", { verifier: "path-exists", path: "C:\\Windows\\x" }, /is absolute/],
    ["refuses a ~ path", { verifier: "path-exists", path: "~/.ssh/id_rsa" }, /starts with "~"/],
    ["refuses a 10 KB pattern", { verifier: "grep-q", path: "src/login.jsx", pattern: "x".repeat(10 * 1024) }, /10240 characters; the cap is 256/],
    ["refuses a pattern with a newline", { verifier: "grep-q", path: "src/login.jsx", pattern: "a\nb" }, /newline/],
    ["refuses an empty pattern", { verifier: "grep-q", path: "src/login.jsx", pattern: "" }, /"pattern" is empty/],
    ["refuses an unknown name", { verifier: "rm-rf", path: "src" }, /unknown typed verifier "rm-rf"/],
    ["refuses a whole-suite name in the typed shape", { verifier: "npm-test" }, /unknown typed verifier "npm-test"/],
    ["refuses a missing verifier", { path: "src/login.jsx" }, /names its "verifier"/],
    ["refuses an extra key", { verifier: "path-exists", path: "src/login.jsx", shell: true }, /does not take "shell"/],
    ["refuses a missing path", { verifier: "path-exists" }, /"path" must be a string, got nothing/],
    ["refuses a non-string path", { verifier: "path-exists", path: ["src"] }, /"path" must be a string/],
    ["refuses a control character in the path", { verifier: "path-exists", path: "src/\u0007.jsx" }, /control character/],
    ["refuses an array", [{ verifier: "path-exists", path: "x" }], /got an array/],
    // A department bar no grader exists for is refused HERE, at mission start —
    // not left for the grader's own refusal at verify time (that hid it: making
    // typedDepartmentProblem accept anything left every test green).
    ["refuses a department nothing grades", { verifier: "department", department: "engineering", path: "docs/x.md" }, /no department grader for "engineering"/],
    ["refuses a department in the wrong case", { verifier: "department", department: "Finance", path: "docs/x.md" }, /no department grader for "Finance"/],
    ["refuses a non-string department", { verifier: "department", department: 7, path: "docs/x.md" }, /"department" must be a string, got number/],
    ["refuses a department bar with no department", { verifier: "department", path: "docs/x.md" }, /"department" must be a string, got nothing/],
  ];
  for (const [label, input, why] of cases) {
    it(label, () => {
      const r = resolveClaimedDoneWhen(input, { home: scratch("h-") });
      assert.equal(r.ok, false, label);
      assert.match(r.error, /^typed done_when refused: /);
      assert.match(r.error, why);
      assert.match(r.blocked.do, /path-exists/, "the way out names the shapes");
      assert.match(r.blocked.do, /grep-q/);
      const v = validateTypedDoneWhen(input);
      assert.equal(v.ok, false);
    });
  }

  it("the bare NAME of a typed verifier, as a string, is not a typed done_when — it is refused like any unknown string", () => {
    for (const s of ["path-exists", "grep-q", "path-exists src/login.jsx"]) {
      const r = resolveClaimedDoneWhen(s, { home: scratch("h-") });
      assert.equal(r.ok, false, s);
      assert.match(r.error, /did not author/);
    }
  });

  it("object-shaped text that is not JSON is an error, never re-read as a command", () => {
    const r = resolveClaimedDoneWhen('{"verifier": "path-exists", path: src/login.jsx}', { home: scratch("h-") });
    assert.equal(r.ok, false);
    assert.match(r.error, /not JSON/);
    assert.deepEqual(parseTypedDoneWhen("npm test"), { typed: null }, "a plain string falls through to the vocabulary");
    assert.deepEqual(parseTypedDoneWhen(null), { typed: null });
  });
});

describe("the verifier program: exit 0 / 1 semantics, in node, inside the checkout", () => {
  it("path-exists: PASS on a present file, FAIL on an absent one", () => {
    const repo = fixtureRepo();
    assert.deepEqual(runTyped({ verifier: "path-exists", path: "src/login.jsx" }, repo), { exit: 0, line: "path-exists: src/login.jsx exists" });
    assert.deepEqual(runTyped({ verifier: "path-exists", path: "src/signup.jsx" }, repo), { exit: 1, line: "path-exists: src/signup.jsx does not exist" });
    assert.equal(runTyped({ verifier: "path-exists", path: "src" }, repo).exit, 0, "a directory exists too");
  });

  it("grep-q: PASS when a line contains the literal, FAIL otherwise — a regex is not interpreted", () => {
    const repo = fixtureRepo();
    assert.equal(runTyped({ verifier: "grep-q", path: "src/login.jsx", pattern: "function Login" }, repo).exit, 0);
    assert.equal(runTyped({ verifier: "grep-q", path: "src/login.jsx", pattern: "function Logout" }, repo).exit, 1);
    assert.equal(runTyped({ verifier: "grep-q", path: "src/login.jsx", pattern: "function L.*n" }, repo).exit, 1, "a literal, not a regex");
    assert.equal(runTyped({ verifier: "grep-q", path: "src/login.jsx", pattern: "." }, repo).exit, 1, "a regex dot would match every line; the fixture has no literal dot");
    assert.equal(runTyped({ verifier: "grep-q", path: "src/nope.jsx", pattern: "x" }, repo).exit, 1);
    assert.equal(runTyped({ verifier: "grep-q", path: "src", pattern: "x" }, repo).exit, 1, "a directory is not a file");
    const line = runTyped({ verifier: "grep-q", path: "src/login.jsx", pattern: "React" }, repo).line;
    assert.doesNotMatch(line, /import React/, "the matching line's content is never printed");
  });

  it("a symlink that leaves the checkout is refused (exit 2), on either verifier", () => {
    const repo = fixtureRepo();
    symlinkSync("/etc/passwd", join(repo, "src", "escape"));
    symlinkSync("/etc", join(repo, "src", "etcdir"));
    for (const typed of [
      { verifier: "path-exists", path: "src/escape" },
      { verifier: "path-exists", path: "src/etcdir/hosts" },
      { verifier: "grep-q", path: "src/escape", pattern: "root" },
    ]) {
      const r = runTyped(typed, repo);
      assert.equal(r.exit, 2, JSON.stringify(typed));
      assert.match(r.line, /^refused: .*outside the checkout/);
    }
  });

  it("the program re-validates its arguments — a contract file edited by hand does not widen it", () => {
    const repo = fixtureRepo();
    assert.equal(runTyped({ verifier: "path-exists", path: "../etc/passwd" }, repo).exit, 2);
    assert.equal(runTyped({ verifier: "path-exists", path: "/etc/passwd" }, repo).exit, 2);
    assert.equal(runTyped({ verifier: "cat", path: "src/login.jsx" }, repo).exit, 2);
    assert.equal(runTyped({ verifier: "grep-q", path: "src/login.jsx", pattern: "x".repeat(257) }, repo).exit, 2);
  });

  it("as a process: the same exit codes, one line on stdout for PASS and stderr otherwise", () => {
    const repo = fixtureRepo();
    const run = (...args) => {
      try {
        const out = execFileSync(process.execPath, [TYPED_VERIFIER_SCRIPT, ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        return { code: 0, out };
      } catch (err) {
        return { code: err.status, out: String(err.stderr) };
      }
    };
    assert.deepEqual(run("path-exists", "src/login.jsx"), { code: 0, out: "path-exists: src/login.jsx exists\n" });
    assert.equal(run("path-exists", "src/nope.jsx").code, 1);
    assert.equal(run("grep-q", "src/login.jsx", "function Login").code, 0);
    assert.equal(run("grep-q", "src/login.jsx", "nope").code, 1);
    assert.equal(run("grep-q", "src/login.jsx").code, 2, "a missing pattern is a refusal, not a match-anything");
  });
});

describe("stwin's real verifier grades a typed contract on a clean checkout", () => {
  it("PASS when the committed fixture satisfies the predicate, FAIL when it does not", () => {
    const repo = fixtureRepo();
    const baseRev = git(repo, "rev-parse", "HEAD");
    const grade = (typed) => verify(contractFor(typed), repo, { executor: "cli://script", verifier: "independent-verifier", baseRev });

    const pass = grade({ verifier: "path-exists", path: "src/login.jsx" });
    assert.equal(pass.verdict, "PASS", JSON.stringify(pass.results));
    assert.equal(pass.results[0].id, "done-when");
    assert.equal(pass.results[0].judged, "deterministic");

    const fail = grade({ verifier: "path-exists", path: "src/signup.jsx" });
    assert.equal(fail.verdict, "FAIL", JSON.stringify(fail.results));
    assert.match(fail.results[0].detail, /src\/signup\.jsx does not exist/);

    assert.equal(grade({ verifier: "grep-q", path: "src/login.jsx", pattern: "function Login" }).verdict, "PASS");
    const miss = grade({ verifier: "grep-q", path: "src/login.jsx", pattern: "function Logout" });
    assert.equal(miss.verdict, "FAIL");
    assert.match(miss.results[0].detail, /no line of src\/login\.jsx contains the pattern/);
  });

  it("an UNCOMMITTED file does not satisfy path-exists — grading is of HEAD, not the working tree", () => {
    const repo = fixtureRepo();
    writeFileSync(join(repo, "src", "signup.jsx"), "export default function Signup() {}\n");
    const baseRev = git(repo, "rev-parse", "HEAD");
    const v = verify(contractFor({ verifier: "path-exists", path: "src/signup.jsx" }), repo, { executor: "cli://script", verifier: "independent-verifier", baseRev });
    assert.equal(v.verdict, "FAIL");
  });
});

describe("runMission is the choke point for typed input too", () => {
  it("a typed done_when is recorded in the contract as typed, synthesized: false, beside the argv it became", async () => {
    // demo:true runs the script participant; cloud:false keeps it local. The
    // scratch dir is not a git repository, so the mission stops after init —
    // which is after the contract was written, and that is what is read.
    const repo = fixtureRepo();
    const typed = { verifier: "grep-q", pattern: "function Signup", path: "src/signup.jsx" };
    const out = await runMission({ repo, goal: "add a signup page", doneWhen: typed, provenance: "remote", demo: true, cloud: false });
    assert.notEqual(out.phase, "done-when", `a well-formed typed done_when must pass the gate: ${out.error}`);
    assert.notEqual(out.phase, "init", `stwin init must accept the argv: ${out.error}`);
    const contract = JSON.parse(readFileSync(join(repo, "contract.json"), "utf8"));
    const outcome = contract.outcomes.find((o) => o.id === "done-when");
    assert.ok(outcome, "no done-when outcome");
    assert.equal(outcome.synthesized, false);
    assert.deepEqual(outcome.typed, { verifier: "grep-q", path: "src/signup.jsx", pattern: "function Signup" });
    assert.equal(outcome.provenance, "remote");
    assert.equal(outcome.run, typedDoneWhenCommand(outcome.typed));
    assert.equal(contract.outcomes.length, 1, "the typed predicate is the whole grade; no inferred npm test beside it");
  });

  it("a malformed typed done_when never starts a process and leaves nothing behind", async () => {
    const repo = scratch("morning-typed-refused-");
    const target = join(scratch("morning-typed-pwn-"), "pwned");
    for (const bad of [
      { verifier: "path-exists", path: `../../${target}` },
      { verifier: "path-exists", path: target },
      { verifier: "grep-q", path: "a", pattern: "x".repeat(10 * 1024) },
      { verifier: "sh", path: `-c touch ${target}` },
      { verifier: "department", department: "engineering", path: "docs/x.md" },
    ]) {
      const out = await runMission({ repo, goal: "attack", doneWhen: bad, provenance: "remote", demo: true, cloud: false });
      assert.equal(out.ok, false);
      assert.equal(out.phase, "done-when", JSON.stringify(bad));
      assert.ok(out.blocked?.why && out.blocked?.do);
      assert.equal(existsSync(target), false);
      assert.equal(existsSync(join(repo, "contract.json")), false, "init ran");
      assert.equal(existsSync(join(repo, ".stwin", "events.jsonl")), false, "a mission started");
    }
  });

  it("a typed done_when is refused when this package's verifier program is inside the repository being verified", () => {
    // A self-build mission: the clean checkout would deliver the grader.
    const r = resolveClaimedDoneWhen({ verifier: "path-exists", path: "src/login.jsx" }, { repo: join(TYPED_VERIFIER_SCRIPT, "..", "..") });
    assert.equal(r.ok, false);
    assert.match(r.error, /lives inside the repository being verified/);
    // CONTROL: any other repository is fine.
    assert.equal(resolveClaimedDoneWhen({ verifier: "path-exists", path: "src/login.jsx" }, { repo: fixtureRepo() }).ok, true);
  });
});
