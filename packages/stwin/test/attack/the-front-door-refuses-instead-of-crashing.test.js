// The first two commands in the README refuse legibly, and a refusal leaves
// nothing behind.
//
// Found by walking the quickstart on a repository the runtime had never seen.
// The trigger is not user error — `init` *causes* it:
//
//     $ stwin init                  # exit 1, wrote stwin.policy.json, NO contract.json
//     $ stwin start "migrate the tax engine off the v1 API"
//     node:fs:440
//         return binding.readFileUtf8(path, stringToFlags(options.flag));
//                        ^
//     Error: ENOENT: no such file or directory, open '<repo>/contract.json'
//
// A raw Node stack trace, on the second command in the README, from a product
// whose pitch is that it refuses legibly. R7: refuse loudly rather than fake
// quietly — a stack trace is neither.
//
// And the worst one, which is not a cosmetic problem at all:
//
//     $ echo '{"outcomes":{"a":1}}' > contract.json
//     $ stwin start "goal"          # TypeError: s.contract.outcomes is not iterable
//
// `MissionCreated` was appended, and *then* `ctxFor(log)` crashed — it is an
// argument to `transition()`, so it is evaluated before the guard that would
// have caught it can run. The ledger is left holding an unfoldable mission, so
// `status`, `verify`, `complete`, `run` and `resume` all crash on it while
// `start` refuses because a mission already exists. **The repository is
// permanently bricked**; the only remedy is `rm -rf .stwin`, and the error
// blames a mission the user never successfully created.
//
// The policy has been validated at this door since S1/S2/P1. The contract had
// no equivalent. That asymmetry is the whole defect.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] };

function repo(prefix, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const keys = mkdtempSync(join(tmpdir(), prefix + "keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: dir, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "a.txt"), "x\n");
  for (const [n, b] of Object.entries(files)) {
    writeFileSync(join(dir, n), typeof b === "string" ? b : JSON.stringify(b));
  }
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const env = scrubbedStwinEnv();
  env.STWIN_REPO = dir;
  env.STWIN_KEY_HOME = keys;
  return {
    dir,
    cli: (...args) => ran("node", [CLI, ...args], { cwd: dir, encoding: "utf8", env }, `stwin ${args.join(" ")}`),
    // The same repository, a different copy of the CLI — used only to run a
    // deliberately weakened bin/stwin.js against the same door.
    cliWith: (bin, ...args) => ran("node", [bin, ...args], { cwd: dir, encoding: "utf8", env }, `stwin ${args.join(" ")}`),
    cleanup: () => { rmSync(dir, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
}

/** No stack trace, no raw exception name — the distinguishing observable. */
function assertRefusedCleanly(r, m) {
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 1, `expected a clean refusal (exit 1), got ${r.status}\n${out}`);
  for (const leak of [/^\s+at .+:\d+:\d+$/m, /node:fs:\d+/, /\bTypeError\b/, /\bSyntaxError\b/, /\bENOENT\b/]) {
    assert.doesNotMatch(out, leak, `${m}: a raw exception reached the user\n${out}`);
  }
}

const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

/**
 * REPLACE EXACTLY ONE OCCURRENCE, OR REFUSE TO REPLACE ANYTHING.
 *
 * The mutation test at the bottom of the first describe rebuilds a known
 * weakening of bin/stwin.js in a scratch copy. That file is read and never
 * written — it belongs to `fleet-and-cli-hand` — so the weakening has to be
 * reconstructed by text, and text-scanning guards in this repository have now
 * been broken by a comment five times in one day.
 *
 * `String.prototype.replace` with a string pattern silently takes the FIRST
 * match. If the anchor below ever appeared in a comment above the code it
 * names — and comments in bin/stwin.js quote its own call sites constantly —
 * the mutation would land in prose, the "mutated" copy would behave exactly
 * like the real CLI, and this file's proof that the guard catches the weakening
 * would quietly become a proof of nothing. Green, and empty.
 *
 * That is the same shape as test/wiring.test.js's `callsTo`, which does not
 * strip comments and so counts a commented-out `decideSync(` as a call site,
 * and as this file's own previous version, which decided whether the CLI was
 * routed with `raw.includes(<a line of code>)`.
 *
 * The treatment is an assertion rather than a warning. Count the occurrences
 * and refuse to build the mutation at all unless there is exactly one: a
 * harness that cannot build its mutation must say so loudly, not hand back an
 * unmutated copy and let the test pass on it.
 */
function replaceSoleOccurrence(source, anchor, replacement, label) {
  const hits = source.split(anchor).length - 1;
  assert.equal(
    hits, 1,
    `${label}: the mutation anchor must appear exactly once in the source, found ${hits}.\n`
    + `  anchor: ${anchor}\n`
    + (hits === 0
      ? "  the preflight no longer spells its refusal fallback this way. Re-anchor this test on the line "
        + "that is there now — deleting it removes the only thing that catches a fabricated PASS."
      : "  a second occurrence — a comment quoting the line is the likely one — would take the replacement "
        + "instead of the code, and the 'mutated' copy would be byte-equivalent to the real CLI."),
  );
  return source.replace(anchor, replacement);
}

/**
 * The line in bin/stwin.js that turns a registry refusal into a verdict at the
 * `stwin start` preflight. Removing it is the one-line edit that reinstates the
 * defect this whole file's empty-outcomes case exists to pin, and it is
 * reconstructed rather than performed: bin/stwin.js is not this file's to edit.
 */
const PREFLIGHT_FALLBACK = 'd.result ?? refusedVerdict(d, "start-check")';
const FABRICATED_PASS = 'd.result ?? { verdict: "PASS", results: [] }';

/**
 * WHICH REFUSAL AN UNUSABLE CONTRACT IS OWED.
 *
 * This file's subject is that an unusable contract is refused CLEANLY rather
 * than crashing — exit 1, no stack trace, nothing written, the repository still
 * answering afterwards. That property is not in question and is pinned
 * unchanged. What moves is the SENTENCE, and the sentence is not decoration:
 * both refusals below are clean, and only one of them is true of a given
 * contract.
 *
 *   ✗ this contract is already satisfied — the mission is misspecified
 *     <an empty bullet list>
 *     every outcome passed before any participant was launched…
 *
 *   ✗ mission cannot be planned — contract-executable
 *     check contract.json: every predicate needs `run` or a supported `assert`
 *
 * WHAT THIS LIST IS FOR, NARROWED 2026-08-31 AFTER THE ROUTING LANDED.
 *
 * It is the SHAPE check, and only that: exactly one of the two must fire —
 * "some refusal happened" is not what is pinned — and whichever fires must
 * carry its own remedy, because a message that names the problem and then does
 * not say what to do about it is exactly the half of a refusal a user cannot act
 * on. It is shared so that the live cases and the captured-byte fixtures below
 * are checked by one function and cannot drift into meaning two things.
 *
 * It is NOT the answer to "which sentence does this input get". Accepting both
 * was the honest posture for `{"outcomes": []}` only while the preflight was
 * being routed through the verifier registry: during that crossing neither
 * sentence could be pinned without a red window in which a real regression
 * could have hidden behind an expected failure. The crossing landed at
 * bin/stwin.js:713, and a guard widened to permit a migration that is not
 * narrowed again is the weakening it was meant to survive.
 *
 * MEASURED, not inferred: with the preflight's registry-refusal fallback
 * replaced by a fabricated `{ verdict: "PASS", results: [] }`, `stwin start` on
 * `{"outcomes": []}` reproduces the old output exactly — same exit 1, same
 * absent `.stwin`, same `status` afterwards, empty bullet list and all — and a
 * list that accepts both sentences cannot see it. So the empty-outcomes case is
 * pinned to `contract-executable` specifically by
 * `assertRefusedAsUnplannable()` below, and this list keeps the unexecutable-
 * predicate case, where the shape is what is being asserted and either sentence
 * would be an honest answer.
 */
const UNUSABLE_CONTRACT_REFUSALS = [
  {
    what: "vacuous — the contract is already true (a preflight that took a PASS at face value)",
    names: /already satisfied/,
    remedy: /name something that is false right now/,
  },
  {
    what: "unexecutable — the contract declares no predicate (contract-executable)",
    names: /cannot be planned — contract-executable/,
    remedy: /every predicate needs `run` or a supported `assert`/,
  },
];

function assertRefusedAsAnUnusableContract(out, label) {
  const text = plain(out);

  // Checked FIRST so its failure reads as what it is. `{"outcomes": []}`
  // iterates fine and bricks nothing, so `validateContract` deliberately lets
  // it through — if it ever started refusing it, the cruder message would
  // shadow both of the useful ones and the user would be sent to fix a shape
  // that is not what is wrong.
  assert.doesNotMatch(
    text, /cannot be used as a contract/,
    `${label}: the generic shape refusal fired and shadowed the specific one that says what to do next:\n${text.slice(0, 300)}`,
  );

  const fired = UNUSABLE_CONTRACT_REFUSALS.filter((r) => r.names.test(text));
  assert.equal(
    fired.length, 1,
    `${label}: expected exactly ONE of the two refusals an unusable contract is owed, ${fired.length} fired `
    + `[${fired.map((r) => r.what).join(" + ") || "none"}]. Both are clean and both exit 1, so which one `
    + `fires is the whole observable:\n${text.slice(0, 400)}`,
  );
  assert.match(
    text, fired[0].remedy,
    `${label}: the refusal "${fired[0].what}" fired without its own remedy. Naming the problem and not `
    + `saying what to do about it is the half a user cannot act on:\n${text.slice(0, 400)}`,
  );
}

/**
 * The shape check, and then the one sentence a contract with no predicates is
 * owed. Separate from the shape check because it says something the shape check
 * deliberately does not: for THIS input, `already satisfied` is not an
 * acceptable alternative answer, it is the defect.
 *
 * "every outcome passed" about ZERO outcomes. The preflight asks the registry
 * for a decision; the oracle behind it computes
 * `failed > 0 ? FAIL : inconclusive > 0 ? INCONCLUSIVE : PASS` over `results`,
 * and PASS-over-an-empty-array becomes a measurement claim in the first path a
 * new user walks. It is the third instance of that `[].every` shape found in
 * this codebase in one day — the other two were `verify()` returning PASS over
 * empty `results` and `decide()` accepting a PASS with `evidence: []`, both
 * closed — and the only one of the three that speaks to a person typing a
 * command. Through the registry that PASS cites nothing measured, comes back
 * INCONCLUSIVE, and `contract-executable` (src/lifecycle.js) refuses the
 * mission saying something true about the contract that was handed in.
 */
function assertRefusedAsUnplannable(out, label) {
  const text = plain(out);
  assertRefusedAsAnUnusableContract(text, label);
  assert.match(
    text, /cannot be planned — contract-executable/,
    `${label}: the preflight claimed the contract was already satisfied instead of refusing it as `
    + `unplannable. That sentence says every outcome passed, above an EMPTY list, about a contract with no `
    + `outcomes — a measurement claim about nothing measured, and it is a clean exit-1 refusal that leaves `
    + `no .stwin behind, so nothing else in this file can tell it apart from the right answer:\n`
    + `${text.slice(0, 400)}`,
  );
}

describe("the front door refuses instead of crashing", () => {
  test("`start` with no contract refuses, and creates no .stwin", () => {
    const m = repo("stwin-door-nocontract-", { "stwin.policy.json": POLICY });
    try {
      const r = m.cli("start", "goal");
      assertRefusedCleanly(r, "start with no contract");
      assert.match(r.stdout + r.stderr, /no contract here/, "the refusal must say what is missing");

      // `mkdirSync(HOME)` used to run three lines before the first read, so the
      // crash left an empty ledger behind — and `stwin status` then reported a
      // phantom mission (`◆ null   DRAFT`) and exited 0.
      assert.ok(!existsSync(join(m.dir, ".stwin")),
        "a refused `start` created .stwin — the next `status` reports a phantom mission");
    } finally { m.cleanup(); }
  });

  test("`start` with a malformed contract refuses, and creates no .stwin", () => {
    const m = repo("stwin-door-badjson-", { "contract.json": "{ this is not json", "stwin.policy.json": POLICY });
    try {
      const r = m.cli("start", "goal");
      assertRefusedCleanly(r, "start with malformed contract");
      assert.match(r.stdout + r.stderr, /is not valid JSON/, "the refusal must name the problem");
      assert.ok(!existsSync(join(m.dir, ".stwin")), "a refused `start` must create nothing");
    } finally { m.cleanup(); }
  });

  test("`start` with a missing policy refuses, and creates no .stwin", () => {
    const m = repo("stwin-door-nopolicy-", {
      "contract.json": { version: 1, outcomes: [{ id: "ok", run: "test -f done.txt" }] },
    });
    try {
      const r = m.cli("start", "goal");
      assertRefusedCleanly(r, "start with no policy");
      assert.ok(!existsSync(join(m.dir, ".stwin")), "a refused `start` must create nothing");
    } finally { m.cleanup(); }
  });

  // The severe one. Each shape below reached `frontier()` and bricked the repo.
  for (const [name, contract] of [
    ["outcomes is an object", { outcomes: { a: 1 } }],
    ["outcomes contains null", { outcomes: [null] }],
    ["outcomes is absent", { version: 1 }],
    ["the contract is null", null],
    ["the contract is an array", []],
    ["an outcome has no id", { outcomes: [{ run: "true" }] }],
  ]) {
    test(`\`start\` refuses a contract where ${name}, and does not brick the repo`, () => {
      const m = repo("stwin-door-brick-", { "contract.json": contract, "stwin.policy.json": POLICY });
      try {
        const r = m.cli("start", "goal");
        assertRefusedCleanly(r, `start with ${name}`);
        assert.match(r.stdout + r.stderr, /cannot be used as a contract/,
          "the refusal must name the contract as the problem");

        // The brick is the point: nothing may be written, because a half-created
        // mission has no route out but `rm -rf .stwin`.
        assert.ok(!existsSync(join(m.dir, ".stwin")),
          "a refused `start` wrote a mission — every later command crashes on it");

        // And the repository must still be usable. This is the assertion that
        // distinguishes "refused" from "bricked".
        const after = m.cli("status");
        assert.match(after.stdout + after.stderr, /no mission here/,
          `the repository is bricked — status says: ${(after.stdout + after.stderr).slice(0, 200)}`);
      } finally { m.cleanup(); }
    });
  }

  test("`start` refuses an empty outcomes list as unplannable, not as malformed and not as satisfied", () => {
    // An empty array iterates fine, so this never bricked anything — and the
    // shape check deliberately does not claim it. Refusing it THERE would shadow
    // a better refusal.
    //
    // Pinned to ONE sentence since the preflight was routed through the verifier
    // registry. While that routing was in flight this test accepted either
    // sentence, which was right then and is a hole now: a one-line edit at
    // bin/stwin.js:713 reinstates the old claim, and everything else here —
    // exit 1, no stack frames, no .stwin, `status` still answering — is
    // identical on both sides of it. See `assertRefusedAsUnplannable` above, and
    // the test at the end of this describe that runs the edit.
    const m = repo("stwin-door-empty-", { "contract.json": { outcomes: [] }, "stwin.policy.json": POLICY });
    try {
      const r = m.cli("start", "goal");
      assertRefusedCleanly(r, "start with empty outcomes");
      assertRefusedAsUnplannable(r.stdout + r.stderr, "start with empty outcomes");
      assert.ok(!existsSync(join(m.dir, ".stwin")), "a refused `start` must create nothing");

      // Load-bearing only AFTER the routing, which is why it was added then
      // rather than earlier. The refusal now fires BELOW `MissionCreated`, so
      // the mission is created and then rolled back (14-a) — and a rollback that
      // half-worked leaves a repository every later command crashes on, which is
      // a brick, not a refusal. Only this assertion tells the two apart.
      const after = m.cli("status");
      assert.match(plain(after.stdout + after.stderr), /no mission here/,
        `the repository is bricked — status says: ${plain(after.stdout + after.stderr).slice(0, 200)}`);
    } finally { m.cleanup(); }
  });

  test("a contract-executable refusal is a real message, not a branch invented for this guard", () => {
    // The same refusal reached from a different input — a contract whose one
    // predicate cannot be executed, rather than a contract with no outcomes at
    // all. Held to the SHAPE check rather than to a chosen sentence: for this
    // input either of the two would be an honest answer, and what is being
    // asserted is that exactly one fires and carries its own remedy.
    //
    // Without this, `UNUSABLE_CONTRACT_REFUSALS` could come to hold a sentence
    // no code path emits, and a list of accepted answers that is half-fiction is
    // how a guard widens into one that accepts anything.
    const m = repo("stwin-door-unexecutable-", {
      "contract.json": { version: 1, constraints: [], invariants: [], maxRepairs: 3, independence: "required",
                         outcomes: [{ id: "ok", assert: "something the engine cannot run" }] },
      "stwin.policy.json": POLICY,
    });
    try {
      const r = m.cli("start", "goal");
      assertRefusedCleanly(r, "start with an unexecutable predicate");
      assertRefusedAsAnUnusableContract(r.stdout + r.stderr, "start with an unexecutable predicate");
      assert.match(plain(r.stdout + r.stderr), /cannot be planned — contract-executable/,
        "this input must reach the contract-executable refusal specifically, or it proves the other branch twice");
      assert.ok(!existsSync(join(m.dir, ".stwin")), "a refused `start` must create nothing");
    } finally { m.cleanup(); }
  });

  test("a fabricated PASS at the preflight is caught — the edit this guard was narrowed for", () => {
    // THE ORACLE FOR THE NARROWING, RUN RATHER THAN ASSERTED.
    //
    // `fleet-and-cli-hand` measured its own routing and found that replacing
    // the preflight's registry-refusal fallback with a fabricated PASS
    // reproduces the pre-routing output exactly and the full suite stays green:
    // 2407 pass, 0 fail. Nothing pinned which sentence fires, because during the
    // crossing nothing could.
    //
    // This is that edit, reconstructed in a scratch copy. bin/stwin.js is read
    // and never written — it belongs to `fleet-and-cli-hand`, and a test that
    // edits the runtime it grades is the thing this repository has spent the day
    // refusing.
    const raw = readFileSync(CLI, "utf8");

    // The registry call itself, checked separately from the fallback: losing
    // either one reinstates the defect, and they fail with different messages.
    assert.match(raw, /decideSync\(\s*"code\.contract\.v1"[\s\S]{0,400}?preflight:\s*true/,
      "the start preflight no longer asks the verifier registry at all — the oracle's PASS-over-an-empty-"
      + "array reaches the user unfiltered again, and the sentence it prints is a claim about nothing");

    const weakened = replaceSoleOccurrence(raw, PREFLIGHT_FALLBACK, FABRICATED_PASS, "preflight fallback");

    const dir = mkdtempSync(join(tmpdir(), "stwin-door-fabricated-"));
    const m = repo("stwin-door-fabricatedrepo-", { "contract.json": { outcomes: [] }, "stwin.policy.json": POLICY });
    try {
      const bin = join(dir, "stwin-weakened.mjs");
      // The copy sits outside bin/, so its relative imports are re-pointed at
      // the real src/. The runtime under test is unchanged; only the file that
      // calls into it is a copy, and only one expression in it differs.
      writeFileSync(bin, weakened.replace(/from "\.\.\/src\//g, `from "${join(dirname(CLI), "..", "src")}/`));

      const r = m.cliWith(bin, "start", "goal");
      const out = plain(r.stdout + r.stderr);

      // EVERY OTHER PROPERTY THIS FILE PINS SURVIVES THE WEAKENING. Asserted,
      // not narrated: if any of these were to catch it, the narrowing above
      // would be unnecessary, and a reader deserves to see that they do not.
      assertRefusedCleanly(r, "fabricated-PASS preflight");
      assert.ok(!existsSync(join(m.dir, ".stwin")),
        "harness: the weakened CLI refuses ABOVE `MissionCreated`, so it writes nothing either");
      const after = m.cli("status");
      assert.match(plain(after.stdout + after.stderr), /no mission here/,
        "harness: the weakened CLI does not brick the repository either — which is exactly why "
        + "`!existsSync(.stwin)` and this line cannot be the thing that catches it");
      assert.doesNotThrow(
        () => assertRefusedAsAnUnusableContract(out, "fabricated"),
        "the shape check passes on the fabricated PASS — one refusal fires, with its own remedy, cleanly. "
        + "That is the whole point: accepting both sentences is accepting this one.",
      );

      // …and this is the single assertion that notices.
      assert.throws(
        () => assertRefusedAsUnplannable(out, "fabricated"),
        /claimed the contract was already satisfied/,
        "the narrowed guard did not catch the fabricated PASS, so `d.result ?? refusedVerdict(...)` can be "
        + "deleted from the preflight with a green suite — and the refusal a new user gets on the second "
        + "command in the README goes back to claiming every outcome passed about no outcomes:\n"
        + out.slice(0, 400),
      );
    } finally { rmSync(dir, { recursive: true, force: true }); m.cleanup(); }
  });

  test("a valid contract still starts — the fix removed crashes, not the command", () => {
    const m = repo("stwin-door-control-", {
      "contract.json": { version: 1, constraints: [], invariants: [], maxRepairs: 3,
                         independence: "required", outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }] },
      "stwin.policy.json": POLICY,
    });
    try {
      const r = m.cli("start", "make done.txt");
      assert.equal(r.status, 0, `a valid contract must start:\n${r.stdout}${r.stderr}`);
      assert.ok(existsSync(join(m.dir, ".stwin", "events.jsonl")), "a started mission must have a ledger");
    } finally { m.cleanup(); }
  });
});

// A repository with no commits is the first thing a new user has, and git's own
// complaints were reaching them through a `catch` that had already decided the
// failure was survivable.
//
//     $ stwin init --done-when 'test -f done.txt'
//     ◆ reading myproject…
//     fatal: ambiguous argument 'HEAD': unknown revision or path not in the
//     working tree.
//     Use '--' to separate paths from revisions, like this:
//     'git <command> [<revision>...] -- [<file>...]'
//       wrote contract.json, stwin.policy.json, .gitignore
//
// Exit 0, entirely correct behaviour, and a wall of red in the middle of it.
// `execFileSync` inherits stderr, so swallowing the exception was never enough.
// Found by an independent verifier on the commit that claimed to have cleaned
// up this exact path.
describe("git's complaints do not reach the user", () => {
  test("`init` and `start` are quiet on a repository with no commits", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-nocommits-"));
    const keys = mkdtempSync(join(tmpdir(), "stwin-nocommits-keys-"));
    try {
      // Initialised, and deliberately never committed: `git rev-parse HEAD`
      // fails here and nowhere else in the quickstart.
      spawnSync("git", ["init", "-q"], { cwd: dir, stdio: "ignore" });
      writeFileSync(join(dir, "a.txt"), "x\n");

      const env = scrubbedStwinEnv();
      env.STWIN_REPO = dir;
      env.STWIN_KEY_HOME = keys;
      const run = (...a) => ran("node", [CLI, ...a], { cwd: dir, encoding: "utf8", env }, `stwin ${a.join(" ")}`);

      for (const args of [["init", "--done-when", "test -f done.txt"], ["start", "goal"]]) {
        const r = run(...args);
        const out = r.stdout + r.stderr;
        assert.doesNotMatch(out, /^fatal:/m,
          `\`stwin ${args[0]}\` leaked git's stderr to the user:\n${out}`);
        assert.doesNotMatch(out, /ambiguous argument/,
          `\`stwin ${args[0]}\` leaked git's stderr to the user:\n${out}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(keys, { recursive: true, force: true });
    }
  });
});

describe("the empty-contract refusal still refuses the weakening", () => {
  // Accepting two sentences instead of one is exactly how a guard becomes a
  // check that passes on anything. Proof that this one did not: each weakening
  // below is run through the SAME assertions the live tests above run — never a
  // second copy that could drift from the first and quietly stop meaning the
  // same thing.
  //
  // The fixtures are the CLI's real bytes, captured 2026-08-31 by running
  // bin/stwin.js and a scratch copy of it with the preflight's registry-refusal
  // fallback replaced by a fabricated PASS. bin/stwin.js itself is not this
  // file's to edit and was not edited.

  // Also, exactly, what the weakened CLI prints TODAY: the fabricated PASS
  // reproduces this byte for byte, empty bullet list and all.
  const PRE_ROUTING_OUTPUT =
    "✗ this contract is already satisfied — the mission is misspecified\n"
    + "\n"
    + "  every outcome passed before any participant was launched, so no work can change the verdict.\n"
    + "  name something that is false right now and that the work will make true.\n";

  const POST_ROUTING_OUTPUT =
    "✗ mission cannot be planned — contract-executable\n"
    + "  check contract.json: every predicate needs `run` or a supported `assert` — `stwin init` writes a valid one\n";

  test("sanity: both refusals pass the shape check — it is not accidentally always red", () => {
    assert.doesNotThrow(() => assertRefusedAsAnUnusableContract(PRE_ROUTING_OUTPUT, "pre"),
      "the shape check must accept both sentences, or the unexecutable-predicate case above is being "
      + "held to a sentence it was never meant to be pinned to");
    assert.doesNotThrow(() => assertRefusedAsAnUnusableContract(POST_ROUTING_OUTPUT, "post"),
      "the refusal the CLI prints today must pass, or this guard is red before anything changes");
  });

  test("weakening 1 — the refusal degrades to a sentence that names nothing", () => {
    assert.throws(
      () => assertRefusedAsAnUnusableContract("✗ this mission cannot be started\n  see `stwin status`\n", "w1"),
      /expected exactly ONE of the two refusals/,
      "a clean exit-1 refusal that names neither problem must not satisfy a guard whose whole subject is "
      + "WHICH refusal fires — this is the shape 'accepts both' collapses into if nobody checks",
    );
  });

  test("weakening 2 — the sentence survives and the remedy is dropped", () => {
    // The half-presence case. The header is byte-identical to the real one, so
    // every guard that greps for the problem stays green; what is gone is the
    // line that tells the user what to do, which is the entire improvement the
    // routing was made for.
    assert.throws(
      () => assertRefusedAsAnUnusableContract("✗ mission cannot be planned — contract-executable\n", "w2"),
      /fired without its own remedy/,
      "the refusal named contract-executable and then said nothing about contract.json",
    );
    assert.throws(
      () => assertRefusedAsAnUnusableContract(
        "✗ this contract is already satisfied — the mission is misspecified\n\n"
        + "  every outcome passed before any participant was launched, so no work can change the verdict.\n", "w2b"),
      /fired without its own remedy/,
      "the other branch must be held to the same standard as this one",
    );
  });

  test("weakening 3 — the shape validator swallows it first and shadows the useful message", () => {
    assert.throws(
      () => assertRefusedAsAnUnusableContract(
        "✗ contract.json cannot be used as a contract\n"
        + "  · \"outcomes\" must not be empty\n"
        + "  a contract the runtime cannot read cannot define done.\n", "w3"),
      /shadowed the specific one/,
      "refusing an empty outcomes list as MALFORMED is still a clean exit-1 refusal, and still sends the "
      + "user to fix a shape that is not what is wrong — the exact trade the comment in this file has "
      + "always warned against",
    );
  });

  test("weakening 4 — the header of one refusal wearing the remedy of the other", () => {
    assert.throws(
      () => assertRefusedAsAnUnusableContract(
        "✗ this contract is already satisfied — the mission is misspecified\n"
        + "  check contract.json: every predicate needs `run` or a supported `assert`\n", "w4"),
      /fired without its own remedy/,
      "each accepted refusal is accepted as a PAIR; a message assembled from halves of both diagnoses one "
      + "problem and prescribes for the other",
    );
  });

  test("weakening 5 — hedging by printing both refusals at once", () => {
    assert.throws(
      () => assertRefusedAsAnUnusableContract(PRE_ROUTING_OUTPUT + POST_ROUTING_OUTPUT, "w5"),
      /expected exactly ONE of the two refusals/,
      "exactly one of the two can be true of a given contract, so a start that prints both has stopped "
      + "deciding — and a guard that accepted it would be pinning the union rather than the answer",
    );
  });

  test("weakening 6 — the empty-outcomes case is pinned to one sentence, not to either", () => {
    // The pure half of the mutation test above: the same two fixtures, one of
    // which the shape check accepts and the empty-outcomes assertion must not.
    // If these two ever agree, the narrowing has been undone and the one-line
    // edit at the preflight is green again.
    assert.doesNotThrow(() => assertRefusedAsUnplannable(POST_ROUTING_OUTPUT, "w6-post"),
      "the sentence the CLI actually prints on `{\"outcomes\": []}` must pass, or this file is the reason "
      + "a correct refusal cannot ship");
    assert.throws(
      () => assertRefusedAsUnplannable(PRE_ROUTING_OUTPUT, "w6-pre"),
      /claimed the contract was already satisfied/,
      "a contract with no outcomes is not satisfied, it is unplannable — and 'every outcome passed' above "
      + "an empty bullet list is a measurement claim about nothing measured, printed on the second command "
      + "in the README",
    );
  });

  test("a comment quoting the mutation anchor stops the mutation being built, not the code being found", () => {
    // The fourth and fifth text-scanning guards broken by a comment in this
    // repository in one day were `callsTo` in test/wiring.test.js, which counts
    // a commented `decideSync(` as a call site, and this file's own previous
    // `raw.includes(<a line of code>)`. Neither failed loudly; both just stopped
    // measuring what they named. `replaceSoleOccurrence` turns that into an
    // assertion, and this is the proof it fires — a fixture rather than a
    // warning in prose.
    const line = '  const r = d.result ?? refusedVerdict(d, "start-check");\n';
    assert.ok(
      replaceSoleOccurrence(line, PREFLIGHT_FALLBACK, FABRICATED_PASS, "sole").includes(FABRICATED_PASS),
      "the anchor must still match the line it was taken from, or the mutation test is measuring nothing",
    );

    const withCommentAbove =
      '  // fails OPEN: `const r = d.result ?? refusedVerdict(d, "start-check");` renders the refusal\n' + line;
    assert.throws(
      () => replaceSoleOccurrence(withCommentAbove, PREFLIGHT_FALLBACK, FABRICATED_PASS, "decoy"),
      /must appear exactly once in the source, found 2/,
      "a comment above the line quoting it would take the replacement, the code would be left intact, and "
      + "the mutation test would pass against an unmutated CLI — green, and empty",
    );

    // And the real file is the one-occurrence case, so the guard above is a
    // tripwire and not a standing red.
    assert.equal(
      readFileSync(CLI, "utf8").split(PREFLIGHT_FALLBACK).length - 1, 1,
      "bin/stwin.js must spell the preflight's refusal fallback exactly once — the mutation test cannot "
      + "build its edit otherwise, and would refuse rather than measure",
    );
  });
});
