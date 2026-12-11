// If stwin tells you to run something, that something must exist in this build.
//
// The published repository advertised `stwin hooks install` from `stwin init`'s
// own next-step block, and answered `✗ unknown command: hooks` when a customer
// typed it — because the hooks work sits five commits above the published HEAD.
// Measured on a fresh clone, 2026-08-05. No test in this suite could see it:
// every test runs against the working tree, where the command exists.
//
// This guard cannot detect the version skew itself (that is a release problem,
// not a code one). What it CAN do is make the class impossible in the other
// direction: no build may ever print an instruction naming a subcommand that
// build does not have. A future `stwin whatever` typed into a message, or a
// command renamed without updating the messages that cite it, goes red here.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the set difference between the
// subcommands named in user-facing strings and the subcommands the dispatcher
// actually accepts. Empty is healthy; anything in it is a message that lies.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "bin", "stwin.js");

/**
 * `stwin <word>` occurrences that are English rather than instruction.
 *
 * Kept as an explicit list rather than solved with a cleverer matcher, because
 * the instructions this guard exists to check are written in three different
 * shapes — backticked in comments, bare inside a `next:` template literal, and
 * after `run:` in a refusal — and a matcher narrow enough to exclude prose was
 * narrow enough to miss the `next:` block, which is exactly where the defect
 * was. A short list a reader can verify beats a regex a reader must trust.
 *
 * Adding to this list is allowed and should be rare. If you are adding a word
 * because a new MESSAGE fails, you are adding the bug.
 */
const PROSE = new Set([
  "and", "governs", "runtime", "trailer",   // "the stwin runtime", "an stwin trailer"
  "command", "policy", "authorised",        // "blocked by stwin policy", "stwin authorised ef_…"
  "as", "ran",                              // "re-running stwin as the founder", "whether stwin ran locally"
]);

/**
 * `stwin <word>:` is a LOG LABEL, not an instruction.
 *
 * `stwin resolve: <message>` and `stwin hook: invalid JSON on stdin` name which
 * part of the runtime is speaking; nobody is being told to type them. The colon
 * is what distinguishes the two, and encoding that is better than growing the
 * list above by one entry every time a component prefixes its own stderr.
 */
const isLabel = (body, end) => body[end] === ":";

/** Every subcommand the dispatcher actually accepts, from `--help`. */
function realCommands() {
  const r = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  assert.equal(r.status ?? 0, 0, `harness failure: --help exited ${r.status}\n${r.stderr}`);
  const found = new Set();
  for (const line of r.stdout.split("\n")) {
    const m = /^\s{2,6}([a-z][a-z-]+)\b/.exec(line);
    if (m) found.add(m[1]);
  }
  // R5/R13: if the parse breaks, this guard would pass by comparing against an
  // empty set — every advertised command would look invalid, or with the
  // comparison inverted, none would. Prove the instrument first.
  assert.ok(found.size >= 10,
    `harness failure: parsed only ${found.size} commands out of --help; the guard cannot run`);
  assert.ok(found.has("init") && found.has("run") && found.has("hooks"),
    "harness failure: --help parse missed commands known to exist");
  return found;
}

function sourceFiles() {
  const files = [join(ROOT, "bin", "stwin.js")];
  for (const d of ["src", "hooks"]) {
    for (const f of readdirSync(join(ROOT, d))) {
      if (f.endsWith(".js") || f.endsWith(".mjs")) files.push(join(ROOT, d, f));
    }
  }
  return files;
}

describe("every command stwin advertises exists", () => {
  test("no user-facing string names a subcommand this build does not have", () => {
    const real = realCommands();
    const offenders = [];

    for (const file of sourceFiles()) {
      const body = readFileSync(file, "utf8");
      for (const m of body.matchAll(/\bstwin ([a-z][a-z-]+)/g)) {
        const word = m[1];
        if (PROSE.has(word) || real.has(word)) continue;
        if (isLabel(body, m.index + m[0].length)) continue;
        const line = body.slice(0, m.index).split("\n").length;
        offenders.push(`${file.replace(ROOT + "/", "")}:${line} — "stwin ${word}"`);
      }
    }

    assert.deepEqual(offenders, [],
      "these strings tell a user to run a command this build does not accept:\n  " +
      offenders.join("\n  ") +
      "\n\n(if the word is prose rather than an instruction, add it to PROSE — " +
      "but if it is an instruction, you have found the bug this guard is for)");
  });

  test("the guard would catch a planted lie", () => {
    // R13 — a gate nobody has watched refuse is not a gate. The published repo's
    // `unknown command: hooks` is exactly this shape, so the check is proven
    // against a synthetic instance of it rather than trusted.
    const real = realCommands();
    const planted = 'console.log("next: stwin frobnicate --now");';
    const hits = [...planted.matchAll(/\bstwin ([a-z][a-z-]+)/g)]
      .map((m) => m[1])
      .filter((w) => !PROSE.has(w) && !real.has(w));
    assert.deepEqual(hits, ["frobnicate"],
      "the matcher must find an advertised command that does not exist");
  });

  test("and every command the dispatcher accepts is discoverable in --help", () => {
    // The mirror of the check above, and it caught a real one: `stwin report`
    // was routed, documented twice in the README, and demonstrably the best
    // moment the product has — the morning triage that points at the one hunk
    // that changed behaviour — and it appeared nowhere in `--help`. The only
    // match for "report" was the word inside `cost`'s description.
    //
    // A command nobody can find is a feature nobody uses. This is the same
    // family as an unadvertised-but-real command: the help text and the
    // dispatcher are two lists of one thing, and they had drifted.
    const src = readFileSync(join(ROOT, "bin", "stwin.js"), "utf8");
    // The dispatcher is an object literal of `name: cmdFn` pairs.
    const table = /const\s+\w+\s*=\s*\{[^}]*?cmdInit[^}]*?\}/s.exec(src);
    assert.ok(table, "harness failure: could not find the dispatcher table");
    const routed = [...table[0].matchAll(/(\w+):\s*cmd\w+/g)].map((m) => m[1]);
    assert.ok(routed.length >= 10,
      `harness failure: parsed only ${routed.length} routed commands`);

    const help = realCommands();
    const undiscoverable = routed.filter((c) => !help.has(c));
    assert.deepEqual(undiscoverable, [],
      `these commands are routed but absent from --help, so no user can find them: ${undiscoverable.join(", ")}`);
  });

  test("and the CLI really does refuse an unknown command", () => {
    // The other half of the pair: the guard above assumes an unknown subcommand
    // is a failure the user meets. Confirm the dispatcher says so, and says it
    // the way the published build did.
    const r = spawnSync(process.execPath, [CLI, "frobnicate"], {
      encoding: "utf8", env: { ...process.env, NO_COLOR: "1" },
    });
    assert.notEqual(r.status, 0, "an unknown command must not exit 0");
    assert.match(r.stdout + r.stderr, /unknown command/i);
  });
});
