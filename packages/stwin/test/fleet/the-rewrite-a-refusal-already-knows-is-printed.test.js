/**
 * THE REWRITE THE REFUSAL ALREADY KNEW AND DID NOT PRINT.
 *
 * MEASURED 2026-09-18, eight real missions started by hand. Two were refused at
 * `stwin init --done-when`, on the two shapes a founder actually reaches for:
 *
 *     python3 cli.py --json | python3 -c "import json,sys;…"   a pipe
 *     test "$(python3 cli.py --version)" = "1.2.3"              a substitution
 *
 * The refusal was correct, named the reason ("`|` is a pipe"), and named the
 * remedy ("re-author it as argv — an explicit `sh -c '…'` is argv"). What it did
 * not do is PERFORM the remedy, and the remedy is three levels of nested
 * quoting: a double-quoted `python3 -c` inside a double-quoted `sh -c` inside a
 * single-quoted shell argument. That is the hard part of the whole task and it
 * was left to a person at the keyboard.
 *
 * WHAT MAKES THIS TESTABLE RATHER THAN PLAUSIBLE. A suggestion is only worth
 * printing if pasting it runs THE SAME COMMAND the founder typed — a naive wrap
 * produces something that runs, and runs something else, which is strictly worse
 * than printing nothing. So these tests do not compare the suggestion to an
 * expected string. They put it through the two layers it has to survive —
 *
 *     the founder's shell   → /bin/sh word-splitting, for real
 *     stwin's own tokeniser → src/command.js tokenizeCommand, the one that
 *                             refused the original
 *
 * — and then EXECUTE both the original (under a shell) and the rewrite (as
 * argv), and compare exit status and output. Semantic equivalence, measured.
 *
 * AND THE TWO THINGS THE FIX MUST NOT DO, each with its own test below: it must
 * not accept the original (the refusal stays a refusal and nothing is written),
 * and it must not offer a rewrite for a command that is MALFORMED rather than
 * shell-needing, because `sh -c` does not repair an unbalanced quote.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, execFileSync } from "node:child_process";

import { scratch } from "../helpers/scratch.js";
import { tokenizeCommand } from "../../src/command.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "bin", "stwin.js");

/** The two shapes measured on 2026-09-18, plus one with a quote of every kind. */
const SHAPES = [
  ["a pipe", `python3 cli.py --json | python3 -c "import json,sys;d=json.load(sys.stdin);assert d['count']==3"`],
  ["a command substitution", `test "$(python3 cli.py --version)" = "1.2.3"`],
  ["single quotes of its own", `sh -c 'echo hi' | grep 'hi'`],
];

/** A repository `init` will read, with the cli.py both shapes above call. */
function repo(prefix) {
  const r = scratch(prefix);
  execFileSync("git", ["init", "-q"], { cwd: r });
  writeFileSync(join(r, "package.json"), JSON.stringify({ name: "x", scripts: { test: "node -e 1" } }));
  writeFileSync(join(r, "cli.py"), [
    "import json,sys",
    'if "--version" in sys.argv: print("1.2.3")',
    'else: print(json.dumps({"count":3}))',
  ].join("\n"));
  return r;
}

const init = (r, args) => spawnSync(process.execPath, [CLI, "init", ...args], {
  cwd: r, encoding: "utf8", env: { ...process.env, NO_COLOR: "1", STWIN_REPO: r },
});

/** The suggested line, lifted out of the refusal exactly as a human would. */
function suggestionFrom(output) {
  const line = output.split("\n").map((l) => l.trim())
    .find((l) => l.startsWith("stwin init --done-when"));
  return line || null;
}

/** What the founder's shell hands to stwin when the user pastes `line`. */
function asHerShellWouldPass(line) {
  const value = line.replace(/^stwin init --done-when /, "");
  // Not a re-implementation of shell quoting — a real shell, doing it.
  const r = spawnSync("/bin/sh", ["-c", `printf %s ${value}`], { encoding: "utf8" });
  assert.equal(r.status, 0, `the suggested line is not even parseable by /bin/sh: ${r.stderr}`);
  return r.stdout;
}

describe("a --done-when refused for needing a shell is printed back as argv", () => {
  for (const [name, command] of SHAPES) {
    test(`${name} — the refusal carries a rewrite`, () => {
      const r = init(repo("stwin-rw-"), ["--done-when", command]);
      assert.notEqual(r.status, 0, "the refusal must stay a refusal");
      const said = r.stdout + r.stderr;
      assert.match(said, /needs a shell/);
      assert.ok(suggestionFrom(said), `no rewrite was offered for ${name}:\n${said}`);
    });

    test(`${name} — pasting the rewrite runs THE SAME command`, () => {
      const r = init(repo("stwin-rw2-"), ["--done-when", command]);
      const line = suggestionFrom(r.stdout + r.stderr);
      assert.ok(line, "no suggestion to check");

      // LAYER 1 — their shell.
      const value = asHerShellWouldPass(line);
      // LAYER 2 — stwin's own tokeniser, the one that refused the original.
      const t = tokenizeCommand(value);
      assert.equal(t.ok, true, `the rewrite is refused by the same tokeniser that refused the original: ${t.detail}`);
      assert.deepEqual(t.argv, ["sh", "-c", command],
        "the rewrite tokenises to something other than the command the founder typed");

      // AND THE MEANING, not just the shape: run both and compare.
      const dir = repo("stwin-rw3-");
      const original = spawnSync("/bin/sh", ["-c", command], { cwd: dir, encoding: "utf8" });
      const rewritten = spawnSync(t.argv[0], t.argv.slice(1), { cwd: dir, encoding: "utf8" });
      assert.equal(rewritten.status, original.status,
        `the rewrite exits ${rewritten.status} where the original exits ${original.status}`);
      assert.equal(rewritten.stdout, original.stdout,
        "the rewrite produces different output from the command the founder typed");
    });

    test(`${name} — and re-running the rewrite is accepted`, () => {
      const dir = repo("stwin-rw4-");
      const first = init(dir, ["--done-when", command]);
      const line = suggestionFrom(first.stdout + first.stderr);
      const value = asHerShellWouldPass(line);
      const second = init(dir, ["--done-when", value]);
      assert.equal(second.status, 0,
        `the runtime refused its own suggestion:\n${second.stdout}${second.stderr}`);
      assert.ok(readdirSync(dir).includes("contract.json"));
    });
  }

  test("the refusal is still a refusal — nothing is written, nothing is run", () => {
    /* `--done-when` reaches this runtime from the wire as well as from a
     * keyboard. "We refused it, then ran it through a shell for you" is the G-4
     * hole with a friendlier message on it. The founder re-running the printed
     * line is the consent. */
    const dir = repo("stwin-rw5-");
    const before = readdirSync(dir).sort();
    const r = init(dir, ["--done-when", SHAPES[0][1]]);
    assert.notEqual(r.status, 0);
    assert.deepEqual(readdirSync(dir).sort(), before,
      "a refused --done-when wrote into the repository");
    assert.match(r.stdout + r.stderr, /nothing was written and nothing was run/);
  });

  test("a command that is MALFORMED gets no rewrite, because sh -c would not fix it", () => {
    /* `sh -c "echo 'unterminated"` is just as broken inside a shell. Offering a
     * fix that fails identically one command later is worse than offering
     * none — it costs the reader a second round trip to learn nothing. */
    const r = init(repo("stwin-rw6-"), ["--done-when", `echo 'unterminated`]);
    assert.notEqual(r.status, 0);
    const said = r.stdout + r.stderr;
    assert.match(said, /unbalanced single quote/);
    assert.equal(suggestionFrom(said), null,
      "a malformed command was offered an sh -c wrapper that cannot repair it");
  });

  test("a --done-when that needs no shell is never rewritten", () => {
    // The shape this could have broken while looking correct: wrapping
    // everything. `npm test` is argv already and must reach the contract as
    // argv, not as a shell invocation the runtime added on its own.
    const r = init(repo("stwin-rw7-"), ["--done-when", "test -f made.txt"]);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stdout, /sh -c/);
  });
});
