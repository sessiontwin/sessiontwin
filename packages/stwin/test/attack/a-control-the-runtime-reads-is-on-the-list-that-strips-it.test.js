// THE LIST SAYS HOW IT WAS BUILT. NOTHING RE-RUNS THE INSTRUCTION.
//
// `RUNTIME_CONTROLLED_ENV` (src/participant-isolate.js:145) opens with its own
// derivation and its own rule:
//
//     Found by grepping this package for what it reads out of an environment,
//     not by recall:  grep -rho "env\.STWIN_[A-Z_]*" src/ hooks/ bin/ | sort -u
//
//     A name added to this runtime that DECIDES something, and not added here,
//     is a hole shaped exactly like the one this list closes.
//
// A rule written in a docblock is a rule nothing enforces. The list was correct
// on the day it was written; the next name is added by someone editing a
// different file. This runs the derivation at test time and compares.
//
// It is the same shape as the drift already recorded twice in this repository:
// `hooks/lib.mjs`'s `PROTECTED` array and the Bash alternation beside it —
// "two lists for one question is the drift; until they are one list, they are
// edited together and a test compares them" (hooks/lib.mjs:2432) — and the
// default policy's ALLOWed kinds against the adapter table
// (`a-pure-effect-is-not-unresolvable.test.js`). Both were found after the drift
// had already happened. This one is written while there is still a list to hold.
//
// ── WHAT COUNTS AS A READ, AND WHOSE READ IT IS ─────────────────────────────
//
// THREE THINGS, NOT TWO. `env.STWIN_X = "1"` is the runtime WRITING a name into
// a child's environment — precedence, not a decision — and `delete env.STWIN_X`
// is the runtime REMOVING one, which decides nothing either. Only a read is a
// read. The documented grep cannot tell any of them apart, because
// `env\.STWIN_[A-Z_]*` matches the left-hand side of an assignment exactly as
// well as a read, so it returns three names the list does not carry and only one
// of them is about a decision:
//
//     STWIN_BIN              hooks/lib.mjs:2803        a genuine read, excluded below
//     STWIN_WORKER_EDIT      coordinator.js:271        `env.X = …`, an assignment
//     STWIN_WORKER_DELAY_MS  coordinator.js:273        `env.X = …`, an assignment
//
// THE DELETION CASE WAS THIS SCAN'S OWN BUG, and it is worth the paragraph
// because of the shape rather than the size. `delete env.X` has no `=` after the
// name, so an assignment test alone files it under reads — and this guard then
// demanded the strip list carry a name the runtime never reads a decision from.
// It was found when removing a newly-added name reddened this test: a right
// answer from a wrong mechanism, which is worth less than a wrong answer,
// because a right answer is never investigated. MEASURED with the live regexes
// before the fix: `delete env.STWIN_X` and `delete spawnEnv["STWIN_X"]` both
// came back READ.
//
// It changed nothing about this tree — there is no literal `delete` of a STWIN_
// name in src/, hooks/ or bin/ today; the one that existed became
// `for (const name of RUNTIME_AUTHORED_REPORTS) delete spawnEnv[name]`, a
// computed key this scan cannot see and does not claim to. So the fixture in the
// self-test below is the only thing holding it, which is exactly why it is
// planted there.
//
// The reclassification is safe in one direction only, on purpose: a name is
// moved out of `reads` only when `delete` immediately precedes it ON THE SAME
// LINE, and a genuine read can never be preceded by `delete ` — that would be a
// deletion. A deletion split across two lines stays classified as a read, which
// is over-strict and therefore the safe error for a guard whose assertion is
// "everything found must be on the list".
//
// MEASURED, because the tidy version of the assignment story is wrong:
// `STWIN_FORCE_SCRIPT` is set in the same `if (!live && stream.worker)` block
// (coordinator.js:272) and IS on the list — but nothing in src/, hooks/ or bin/
// reads it either. Its only reader is `test/helpers/worker.js:93`, the same file
// that reads the other two. So the three names are not "one control and two
// payloads"; they are three names the coordinator writes and a fixture reads,
// one of which is on the list and two of which are not.
//
// WHOSE READ IT IS, which is the criterion that resolves that. This list exists
// so that the SUPERVISOR's decisions cannot be supplied by the process it
// supervises. `test/helpers/worker.js` runs AS the participant — it is the script
// stand-in `stwin run --failover script` launches — so a name it reads is a name
// the participant reads about itself, which is not the hazard. src/, hooks/ and
// bin/ is therefore the right scope, and `STWIN_FORCE_SCRIPT` on the list is
// over-inclusion that costs nothing (the fleet passes it through the runtime's
// own env at coordinator.js:272, never through `adapter.env`).
//
// ── THE SCAN IS BROADER THAN THE DOCUMENTED GREP, AND THAT IS THE RED ───────
//
// The documented recipe is anchored to the literal text `env.`, case-sensitively,
// so it cannot see `operatorEnv.STWIN_…` or `spawnEnv.STWIN_…` — and `operatorEnv`
// is exactly where the fix for the sibling defect in this very channel put its
// reads. A recipe with a blind spot builds a list with the same blind spot. This
// scan reads any receiver, `?.`, `env["NAME"]`, and destructuring; measured, that
// finds the same 19 names as receiver-restricted matching does today, and two of
// them are the two the documented grep cannot reach.
//
// The scanner's own blind spots are the input that would make this stop being a
// check, so the last test in this file plants each of those shapes in a file it
// writes itself and asserts the scan finds them. Rule 13, turned on the
// instrument: a gate you have not watched refuse is not a gate.
//
// A COMMENT COUNTS AS A READ. `src/log.js:566` mentions
// `process.env.STWIN_FENCING_TOKEN` in prose and this scan counts it. That is the
// safe direction of error for a guard whose assertion is "everything found must
// be on the list": prose can only ever demand that MORE names be carried, never
// fewer. It is also why the exclusion table below has a reason column instead of
// a wildcard.
//
// ── WHAT IT DOES NOT ASSERT (rule 10) ───────────────────────────────────────
//
// The converse. Besides `STWIN_FORCE_SCRIPT` above, `src/log.js:91` says of
// `STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD` in as many words: "read nowhere". An
// over-inclusive list costs a launch nothing — stripping a name no one reads
// changes no behaviour. An UNDER-inclusive one is the hole. The one case where
// over-inclusion has a measured cost is a name a FIXTURE needs, and that is
// pinned by name at the layer it bites, in
// `a-control-name-is-refused-however-it-is-spelled.test.js`.
//
// Also not asserted: anything about `src/fleet/coordinator.js`'s own env object.
// Traced rather than guessed, because it is the same precedence question:
// `stwinAsync` (coordinator.js:211) spawns with `{ ...process.env, STWIN_REPO:
// repo, ...env }`, and every key in `env` is authored by the coordinator itself
// (`STWIN_KEY_HOME` from the caller, plus the three fixture names from
// `stream.worker`, which comes from the operator's `--streams` file via
// `fleetInit`). No participant-controlled object is merged in at that point, and
// the runtime's own names are spread LAST, so they win. The participant-writable
// surface reachable from there is the worktree's `participants.json`, which is
// this channel and is covered. One asymmetry noted and not asserted:
// `STWIN_WORKER_DELAY_MS` is set only `if (stream.worker.delay_ms)`, so a falsy
// delay leaves whatever the operator's own environment carried.
//
// ── MEASURED AT HEAD: RED, AND LEFT RED ─────────────────────────────────────
//
//     STWIN_ALLOW_ANTHROPIC_API_KEY    src/prefer-subscription-env.js:163
//     STWIN_ALLOW_ANTHROPIC_BASE_URL   src/prefer-subscription-env.js:164
//
// Both decide something: whether an `ANTHROPIC_API_KEY` survives into the child,
// and whether a foreign `ANTHROPIC_BASE_URL` — where the credential is SENT —
// survives into the child. Both are absent from the list. The docblock of the
// function that reads them (src/prefer-subscription-env.js:145) records that
// `{"id":"claude-fast","command":"claude","env":{"STWIN_ALLOW_ANTHROPIC_API_KEY":"1"}}`
// "used to reach this function as a genuine opt-in, and the guard switched itself
// off at the request of the process it was guarding."
//
// That specific attack is closed, by ONE layer: `launch()` passes
// `{ operatorEnv: process.env }` at src/participant.js:721. The layer this list
// is — keeping the participant's names out of the merged object in the first
// place — does not carry them. `launch()`'s own comment at :686 calls that
// arrangement out as the thing it fixed for the isolation controls: "Two layers,
// two guards (rule 6): the strip above keeps the participant's names out of the
// merge, and this keeps the gate's answer about the operator's posture even if
// some future caller hands it a mixed object." The wallet controls got the second
// guard and not the first, and `preferClaudeSubscriptionEnv`'s own default is
// `opts.operatorEnv ?? baseEnv` — so the future caller that omits the option has
// nothing behind it.
//
// MEASURED both ways, full suite, in a disposable copy: adding those two names to
// the list turns this test green and changes nothing else (2288 pass / 12 fail,
// against 2287 / 13 — the one difference is this test). Removing one name from
// the fixed list turns it red again, by name.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";

import { participantContributedEnv } from "../../src/participant-isolate.js";
import { preferClaudeSubscriptionEnv } from "../../src/prefer-subscription-env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * The directories the docblock's recipe names — and, per "whose read it is"
 * above, the ones the SUPERVISOR is made of. `test/` is deliberately absent: a
 * participant reading its own environment is not what this list defends.
 */
const SCANNED = ["src", "hooks", "bin"];

/**
 * Names this runtime reads and this list deliberately does not carry.
 *
 * ONE ROW PER NAME, EACH WITH ITS REASON, and never a silent diff. The whole
 * hazard of an exclusion list is that the second entry arrives quietly behind the
 * first; a row that has to carry a sentence is a row somebody has to write, and
 * removing the sentence is a visible act. An exclusion table that fills up with
 * names that were never holes stops being read, and the entry that matters gets
 * lost among them — which is why the two `STWIN_WORKER_*` names are not here.
 * They are not reads, and the test below proves the scan can tell.
 *
 * `STWIN_FIXTURE_CLI`: when `test/fixtures/participant.js` reads that name
 * instead, `STWIN_BIN` goes onto RUNTIME_CONTROLLED_ENV at no cost and this table
 * loses one line — delete the row. `STWIN_FIXTURE_CLI` itself never appears here:
 * this scan reads src/, hooks/ and bin/, and a fixture's name is read in test/.
 */
const EXCLUDED = [
  { name: "STWIN_BIN", why: "the one entry a test outcome decided; the full argument is at src/participant-isolate.js:182-206 — a hook-governed participant may not set env at all, so the channel is closed one layer up, and the fixture that needs it is why the entry is not free" },
];

/** Every .js/.mjs/.cjs under a directory. */
function sourceFiles(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      sourceFiles(p, out);
    } else if (/\.(js|mjs|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

/**
 * Every `STWIN_*` name taken out of an environment, split into the ones being
 * READ and the ones being ASSIGNED.
 *
 * Four shapes, because a check that knows one shape is a check with three ways
 * around it:
 *
 *   x.STWIN_A   x?.STWIN_A        dot access, optionally chained
 *   x["STWIN_A"]                  bracket access, any quote
 *   const { STWIN_A } = env       destructuring
 *   x.STWIN_A = v                 an ASSIGNMENT — the runtime writing, not reading
 *
 * `=(?!=)` is what separates the last from the rest: `===`, `==` and `!=` are
 * comparisons and stay reads. A name that is BOTH assigned and read somewhere is
 * a read — each occurrence is classified on its own, and one read is enough.
 *
 * The receiver is not restricted. `env`, `spawnEnv` and `operatorEnv` are the
 * only ones in this package today, so the restriction would cost nothing — and
 * removing it costs nothing either, while closing the shape where a future read
 * is bound to a variable called something else (`controls`, say, which is what
 * `operatorControls()` returns into).
 */
function scanEnvNames(dirs) {
  const reads = new Map();
  const writes = new Map();
  const deleted = new Map();
  const DOT = /([A-Za-z0-9_$]+)\??\.(STWIN_[A-Z0-9_]+)\s*(=(?!=))?/g;
  const BRACKET = /([A-Za-z0-9_$]+)\??\[\s*["'`](STWIN_[A-Z0-9_]+)["'`]\s*\]\s*(=(?!=))?/g;
  const DESTRUCTURED = /\{([^{}]*)\}\s*=(?!=)/g;
  // `delete env.X` has no `=` after the name, so an assignment test alone calls
  // it a READ — see THREE THINGS, NOT TWO above for what that cost.
  const DELETION = /\bdelete\s+$/;
  const add = (bucket, name, where) => {
    if (!bucket.has(name)) bucket.set(name, []);
    bucket.get(name).push(where);
  };

  for (const dir of dirs) {
    for (const file of sourceFiles(dir)) {
      const rel = relative(ROOT, file);
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        const where = `${rel}:${i + 1}  ${line.trim().slice(0, 96)}`;
        for (const re of [DOT, BRACKET]) {
          re.lastIndex = 0;
          let m;
          while ((m = re.exec(line)) !== null) {
            // `m.index` is the start of the RECEIVER, so what precedes it is the
            // whole of the operator. A genuine read can never be preceded by
            // `delete ` on the same line — that would BE a deletion — so this
            // reclassification cannot invent a false negative.
            const bucket = DELETION.test(line.slice(0, m.index)) ? deleted
              : m[3] ? writes : reads;
            add(bucket, m[2], where);
          }
        }
        DESTRUCTURED.lastIndex = 0;
        let d;
        while ((d = DESTRUCTURED.exec(line)) !== null) {
          for (const name of d[1].match(/STWIN_[A-Z0-9_]+/g) || []) add(reads, name, where);
        }
      });
    }
  }
  return { reads, writes, deleted };
}

/**
 * The list itself, read as text.
 *
 * `RUNTIME_CONTROLLED_ENV` is not exported, and asking the FUNCTION which names
 * it refuses would make this guard red for a mutation of
 * `participantContributedEnv` as well — which is
 * `a-control-name-is-refused-however-it-is-spelled.test.js`'s defect to report.
 * Measured: with the strip gutted, that file goes red and this one stays green,
 * which is what keeps them two guards rather than one and a decoration.
 */
function declaredControls() {
  const src = readFileSync(join(ROOT, "src", "participant-isolate.js"), "utf8");
  const m = src.match(/RUNTIME_CONTROLLED_ENV\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  if (!m) return null;
  return new Set([...m[1].matchAll(/"([A-Z0-9_]+)"/g)].map((x) => x[1]));
}

/** What an unlisted control still costs, measured rather than asserted. */
function costOf(name) {
  try {
    const contributed = participantContributedEnv({ [name]: "1" });
    const operator = { PATH: "/usr/bin:/bin" };
    const merged = { ...operator, ...contributed.env, ANTHROPIC_API_KEY: "sk-ant-REDACTED" };
    const blind = preferClaudeSubscriptionEnv(merged);
    const told = preferClaudeSubscriptionEnv(merged, { operatorEnv: operator });
    return `strip refused ${JSON.stringify(contributed.refused)}; `
      + `preferClaudeSubscriptionEnv(merged) stripped ${JSON.stringify(blind.stripped)}, `
      + `with operatorEnv it stripped ${JSON.stringify(told.stripped)}`;
  } catch (err) {
    return `could not measure (${String(err.message || err).split("\n")[0].slice(0, 80)})`;
  }
}

describe("the derivation the list documents is re-run, not remembered", () => {
  const { reads, writes, deleted } = scanEnvNames(SCANNED.map((d) => join(ROOT, d)));
  const declared = declaredControls();

  test("premise: the list is still a Set literal this guard can read", () => {
    assert.ok(declared,
      "RUNTIME_CONTROLLED_ENV is no longer a `new Set([ \"…\" ])` literal in "
      + "src/participant-isolate.js, so this guard parsed nothing and every assertion below "
      + "would compare against an empty list and pass");
    assert.ok(declared.size >= 10,
      `the list parsed as ${declared.size} names; it carried 17 when this guard was written, `
      + "and a parse that finds almost nothing is a broken parse, not a shortened list");
  });

  test("premise: the scan finds the reads the list was built from", () => {
    // Without this, a regex that matches nothing makes the diff below empty and
    // the guard passes hardest exactly when it has stopped working. Rule 13.
    for (const anchor of ["STWIN_PARTICIPANT_SANDBOX", "STWIN_ALLOW_SAME_UID_PARTICIPANT", "STWIN_REPO"]) {
      assert.ok(reads.has(anchor),
        `the scan did not find a read of ${anchor}, which src/participant-isolate.js performs. `
        + "The scanner is broken, so its silence means nothing.");
    }
    assert.ok(reads.size >= 15,
      `the scan found ${reads.size} names read from an environment; it found 19 when this guard `
      + "was written");
  });

  test("THE PROPERTY: every name the runtime reads a decision from is on the list", () => {
    const missing = [...reads.keys()]
      .filter((n) => !declared.has(n))
      .filter((n) => !EXCLUDED.some((e) => e.name === n))
      .sort();

    const detail = missing.map((n) =>
      `    ${n}\n      ${reads.get(n).join("\n      ")}\n      cost: ${costOf(n)}`).join("\n");

    assert.deepEqual(
      missing, [],
      "a name this runtime reads out of an environment is not on the list that keeps the\n"
      + "participant from supplying it. The list's own docblock: \"A name added to this runtime\n"
      + "that DECIDES something, and not added here, is a hole shaped exactly like the one this\n"
      + "list closes.\"\n"
      + `${detail}\n`
      + "  Read that cost line as: the strip does not touch the name, so it reaches the merged\n"
      + "  object; `preferClaudeSubscriptionEnv` strips the API key only when it is TOLD which\n"
      + "  environment is the operator's, and its own default is `opts.operatorEnv ?? baseEnv`.\n"
      + "  One layer, at one call site, with nothing behind it — while the isolation controls\n"
      + "  eight lines away have two (src/participant.js:686, rule 6).\n"
      + `  scanned: ${SCANNED.join(", ")} — ${reads.size} names read, ${writes.size} written, `
      + `${deleted.size} deleted`,
    );
  });

  test("the scan can tell a read from an assignment from a deletion, in every shape it claims to know", () => {
    // The input that makes this guard stop being a check is a genuine READ
    // written in a shape the pattern misses: the diff goes empty and the silence
    // reads as coverage. So the shapes are planted and the scan is watched
    // finding them — including the one an assignment-blind version would report
    // and the one a receiver-restricted version would miss.
    //
    // `controls.…` is not hypothetical: `operatorControls()`
    // (src/participant-isolate.js:257) returns into a variable called exactly
    // that, and if a future read is written against it rather than against the
    // `env` parameter it forwards to, only an unrestricted receiver sees it.
    const dir = scratch("stwin-scanner-selftest-");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "planted.js"), [
      'const a = process.env.STWIN_SELFTEST_DOT;',
      'const b = process.env["STWIN_SELFTEST_BRACKET"];',
      "const { STWIN_SELFTEST_DESTRUCTURED } = process.env;",
      "const c = controls.STWIN_SELFTEST_ODD_RECEIVER;",
      "const d = opts?.env?.STWIN_SELFTEST_OPTIONAL;",
      'const e = env.STWIN_SELFTEST_COMPARED === "1";',
      'env.STWIN_SELFTEST_ASSIGNED = "1";',
      'env.STWIN_SELFTEST_BOTH = "1";',
      "const f = env.STWIN_SELFTEST_BOTH;",
      "delete env.STWIN_SELFTEST_DELETED_DOT;",
      'delete spawnEnv["STWIN_SELFTEST_DELETED_BRACKET"];',
    ].join("\n"));

    const planted = scanEnvNames([join(dir, "src")]);

    for (const shape of ["DOT", "BRACKET", "DESTRUCTURED", "ODD_RECEIVER", "OPTIONAL", "COMPARED"]) {
      assert.ok(
        planted.reads.has(`STWIN_SELFTEST_${shape}`),
        `the scan cannot see a read written as ${shape}. Every name in this package happens to be `
        + "read in a shape it does know, so this guard would still be green — and it would be "
        + "green about a question it had stopped asking.",
      );
    }
    assert.equal(planted.reads.has("STWIN_SELFTEST_ASSIGNED"), false,
      "an assignment was counted as a read; the runtime writing a name into a child's "
      + "environment is precedence, not a decision, and calling it a read is how an exclusion "
      + "table fills up with names that were never holes");
    assert.ok(planted.writes.has("STWIN_SELFTEST_ASSIGNED"),
      "the assignment was not recorded at all — the scan is not distinguishing, it is dropping");
    assert.ok(planted.reads.has("STWIN_SELFTEST_BOTH"),
      "a name that is both assigned and read must count as READ; one read is enough, and "
      + "classifying by the last occurrence seen would hide it behind its own assignment");

    // A DELETION IS NOT A READ, and this is the one the scanner got wrong.
    //
    // `delete env.X` has no `=` after the name, so an assignment test alone
    // files it under reads — and the guard then demands that the strip list
    // carry a name the runtime never reads a decision from. MEASURED with the
    // live regexes before this was fixed: both shapes below came back READ.
    //
    // It reddened for a name that had just been added to the list, so the guard
    // gave a right answer for a wrong reason — which is worth less than a wrong
    // answer, because nobody goes looking. There is no literal `delete` of a
    // STWIN_ name in src/, hooks/ or bin/ today (the one that existed became
    // `for (const name of RUNTIME_AUTHORED_REPORTS) delete spawnEnv[name]`, a
    // computed key this scan cannot see and does not claim to), so the fixture
    // is the only thing holding this: it is planted precisely because the tree
    // no longer exercises it.
    for (const shape of ["DOT", "BRACKET"]) {
      const name = `STWIN_SELFTEST_DELETED_${shape}`;
      assert.equal(planted.reads.has(name), false,
        `a deletion written as ${shape} was counted as a read. The strip list is about names the `
        + "runtime reads a DECISION from; removing a name decides nothing, and demanding it be "
        + "listed sends the next reader to fix a hole that is not there.");
      assert.ok(planted.deleted.has(name),
        `the deletion written as ${shape} was dropped rather than classified — the scan is not `
        + "distinguishing three things, it is losing one");
      assert.equal(planted.writes.has(name), false,
        `a deletion written as ${shape} was filed as an assignment; the write side is a separate `
        + "question and merging them here would prejudge it");
    }
  });

  test("the exclusion table cannot rot into a wildcard", () => {
    // An exclusion is a claim about a name the runtime READS. Two ways it goes
    // stale, and both must be loud rather than convenient: the read disappears
    // (the row is now excusing nothing), or the name joins the list (the row now
    // contradicts it). The STWIN_BIN -> STWIN_FIXTURE_CLI transition ends with
    // the second one, and its answer is to delete the row.
    for (const row of EXCLUDED) {
      assert.ok(row.why && row.why.length > 40,
        `the exclusion for ${row.name} has no reason written down; a name excused without a `
        + "sentence is a name excused silently");
      assert.ok(reads.has(row.name),
        `${row.name} is excluded from a list it no longer needs excusing from — nothing under `
        + `${SCANNED.join(", ")} reads it. Delete the row.`);
      assert.equal(declared?.has(row.name), false,
        `${row.name} is on RUNTIME_CONTROLLED_ENV and also in this file's exclusion table. `
        + "The list won; delete the row so the next reader is not told a name is absent when "
        + "it is present.");
    }
  });
});
