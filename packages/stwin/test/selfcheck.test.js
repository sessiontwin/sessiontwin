// The self-check, checked.
//
// `stwin selfcheck` exists because three defects on 2026-08-10 were all found by
// a human reading a file by hand, an hour after this runtime first built itself.
// A mechanism that only a human operates is the wrong answer to that, so this
// file is what makes it continuous: the suite runs it, and the suite runs on
// every change.
//
// Two halves, and the second is the one that matters.
//
// THE RATCHET — the repository must agree with `.stwin/selfcheck-baseline.json`
// in both directions. A new finding fails. A recorded finding that stopped
// reproducing ALSO fails, because "someone fixed it and did not write it down"
// and "the check stopped being a check" leave identical evidence, and only a
// person can tell which happened (rule 11).
//
// THE GATES REFUSE — every check is watched failing on a planted defect and
// watched staying quiet on the healthy version of the same thing. Rule 13: a
// gate that can silently pass is worse than no gate, because it licenses the
// action. Without this half, deleting the body of every check would leave this
// file green and the self-check would report "nothing found" forever.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "./helpers/scratch.js";

import {
  runSelfcheck, loadBaseline, compareToBaseline,
  checkCommandBudgets, checkFailureReasons, checkParsedScalars,
  checkBlindVerdicts, checkOrphanExports,
  checkShippedRulesCanFire, checkNoShellOnTheEffectsPath,
} from "../src/selfcheck.js";
import { parseBacklogContent } from "../src/backlog.js";
import { failureLine } from "../src/verify.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

function fakeRepo(files) {
  const dir = scratch("stwin-selfcheck-");
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(p)), { recursive: true });
    writeFileSync(join(dir, p), body);
  }
  return dir;
}

describe("the runtime checks itself, continuously", () => {
  test("this repository agrees with its own baseline", () => {
    const baseline = loadBaseline(REPO);
    const allow = new Set(baseline.allow_orphan_exports?.map((e) => e.name) || []);
    const findings = runSelfcheck(REPO, { parseBacklogContent, failureLine, allow });
    const { unrecorded, fixed } = compareToBaseline(findings, baseline);

    assert.deepEqual(unrecorded.map((f) => `${f.check} ${f.where}`), [],
      "a new self-check finding appeared and nobody wrote it down — run `node bin/stwin.js selfcheck`");
    assert.deepEqual(fixed.map((f) => `${f.check} ${f.where}`), [],
      "a recorded finding stopped reproducing — either it was fixed and the baseline was not updated, " +
      "or the check stopped checking; both need a person, so this stops here");
  });

  test("every allowlist entry gives a reason", () => {
    // An allowlist without reasons is a denylist with better manners. The
    // founder's standing rule is that governance holes are closed by
    // enumerating what MAY happen — and an entry nobody justified is a hole
    // that has been named rather than closed.
    for (const entry of loadBaseline(REPO).allow_orphan_exports || []) {
      assert.ok(entry.name, `an allowlist entry has no name: ${JSON.stringify(entry)}`);
      assert.ok(entry.why && entry.why.length > 40,
        `${entry.name} is allowed with no real reason: ${JSON.stringify(entry.why)}`);
    }
  });

  test("every known finding says why it is still open", () => {
    for (const entry of loadBaseline(REPO).known || []) {
      assert.ok(entry.check && entry.where, JSON.stringify(entry));
      assert.ok(entry.why && entry.why.length > 40,
        `${entry.check} ${entry.where} is recorded with no explanation`);
      assert.ok(entry.since, `${entry.where} has no date — an open defect with no age cannot be prioritised`);
    }
  });

  test("a missing baseline is a finding, not an empty baseline", () => {
    // THE FAIL-OPEN THIS CLOSES. `loadBaseline` returned `{ known: [] }` for a
    // file that does not exist, which is exactly what a real baseline recording
    // zero findings returns. So on a repository with nothing left to find —
    // the state this ratchet exists to hold — deleting the record left every
    // check green: `unrecorded` empty because there were no findings, `fixed`
    // empty because nothing was recorded to stop reproducing. The gate passed
    // by having no opinion, which is the shape rule 13 names as worse than no
    // gate at all.
    const none = fakeRepo({ "src/a.js": "export function guard() { return 1; }\n" });
    const baseline = loadBaseline(none);
    assert.equal(typeof baseline.missing, "string", "an absent baseline did not say it was absent");

    // Zero findings is the case that matters: with any finding present the old
    // code went red for an unrelated reason and the hole stayed invisible.
    const { unrecorded, fixed } = compareToBaseline([], baseline);
    assert.deepEqual(fixed, []);
    assert.equal(unrecorded.length, 1,
      "a repository with no findings and no baseline passed the ratchet");
    assert.equal(unrecorded[0].check, "the-baseline-itself-is-missing");
    assert.equal(unrecorded[0].where, join(none, ".stwin", "selfcheck-baseline.json"));

    // The control: a baseline that is PRESENT and records nothing must stay
    // quiet, or this check has just made every clean repository fail.
    const empty = compareToBaseline([], { known: [] });
    assert.deepEqual(empty.unrecorded, []);
    assert.deepEqual(empty.fixed, []);

    rmSync(none, { recursive: true, force: true });
  });

  test("the baseline travels with the repository", () => {
    // `.gitignore` ignored `.stwin/` wholesale, so the one hand-authored file in
    // there never left the machine it was written on. Measured 2026-08-11: this
    // suite was green in the operator's checkout and red in every fresh
    // worktree, for no reason visible in the diff. An untracked ratchet is not
    // a ratchet — it is one directory's private opinion.
    assert.doesNotThrow(
      () => execFileSync("git", ["ls-files", "--error-unmatch", ".stwin/selfcheck-baseline.json"],
        { cwd: REPO, stdio: "pipe" }),
      "the self-check baseline is not tracked by git — a clone cannot ratchet against it",
    );
  });

  describe("each gate refuses, and each stays quiet when it should", () => {
    test("C1 — a literal command budget is found; a named constant is not", () => {
      const bad = fakeRepo({ "src/command.js": "export function runCommand(c, { timeoutMs = 120_000 } = {}) {}\n" });
      const good = fakeRepo({ "src/command.js": "const DEFAULT = 600_000;\nexport function runCommand(c, { timeoutMs = DEFAULT } = {}) {}\n" });

      assert.equal(checkCommandBudgets(bad).length, 1, "a literal timeout was not reported");
      // Keyed by file + what was found, never by line — a line-keyed baseline
      // fired on every comment added above the finding and was abandoned within
      // the hour it was written.
      assert.equal(checkCommandBudgets(bad)[0].where, "src/command.js timeoutMs=120_000");
      assert.match(checkCommandBudgets(bad)[0].detail, /line 1$/);
      assert.deepEqual(checkOrphanExports(good, { allow: new Set(["runCommand"]) }).length, 0);
      assert.equal(checkCommandBudgets(good).length, 0, "a named constant must not be reported");

      rmSync(bad, { recursive: true, force: true });
      rmSync(good, { recursive: true, force: true });
    });

    test("C2 — an extractor that names a passing test is found", () => {
      // The planted defect is the ORIGINAL implementation, restated: pick the
      // last line matching the failure words. On all-green output it selects a
      // title, which is exactly what happened on 2026-08-10.
      const broken = (out) => out.split("\n").filter((l) => /FAILED|failed/.test(l)).slice(-1).join("\n");
      const found = checkFailureReasons(REPO, { failureLine: broken });
      assert.equal(found.length, 1, "the old extractor was not caught");
      assert.match(found[0].detail, /ok \d/, found[0].detail);

      assert.deepEqual(checkFailureReasons(REPO, { failureLine }), [],
        "the current extractor must be quiet on green output");
    });

    test("C2 — an extractor that cannot be loaded is INCONCLUSIVE, not a pass", () => {
      // A check that cannot reach its subject must say so. Returning [] would
      // read as "nothing wrong", which is the failed-measurement-reads-as-clean
      // shape this runtime keeps catching itself in.
      const found = checkFailureReasons(REPO, {});
      assert.equal(found.length, 1);
      assert.match(found[0].detail, /did not run/, found[0].detail);
    });

    test("C3 — a scalar that parsed to a YAML control token is found", () => {
      const repo = fakeRepo({ ".stwin/build-backlog.yaml": "items:\n  - id: x\n    goal: >\n" });
      const swallowed = () => ({ items: [{ id: "x", goal: ">" }] });
      const found = checkParsedScalars(repo, { parseBacklogContent: swallowed });
      assert.equal(found.length, 1, "a goal reduced to `>` was not caught");
      assert.match(found[0].detail, /control token/, found[0].detail);

      const whole = () => ({ items: [{ id: "x", goal: "a real goal, several words long" }] });
      assert.deepEqual(checkParsedScalars(repo, { parseBacklogContent: whole }), []);

      rmSync(repo, { recursive: true, force: true });
    });

    test("C3 — a parser that REFUSES the unrepresentable is not a finding", () => {
      // Silence was the defect, not strictness. A parser that throws on a block
      // it cannot represent is behaving correctly and must not be reported.
      const repo = fakeRepo({ ".stwin/build-backlog.yaml": "items:\n  - id: x\n    goal: >\n" });
      const refuses = () => { throw new Error("goal: nothing is indented under it"); };
      assert.deepEqual(checkParsedScalars(repo, { parseBacklogContent: refuses }), []);
      rmSync(repo, { recursive: true, force: true });
    });

    test("C4 — a PASS recorded while tests were missing from HEAD is found", () => {
      const ledger = (extra) => fakeRepo({
        ".stwin/events.jsonl": JSON.stringify({ type: "VerificationVerdict", data: { verdict: "PASS", ...extra } }) + "\n",
      });

      const blind = ledger({ uncommittedTests: 48 });
      const found = checkBlindVerdicts(blind);
      assert.equal(found.length, 1, "a PASS taken with 48 test files absent was not caught");
      assert.match(found[0].detail, /48 test file/, found[0].detail);

      assert.deepEqual(checkBlindVerdicts(ledger({ uncommittedTests: 0 })), [],
        "a PASS with nothing missing must be quiet");

      // The distinction that keeps this honest: a verdict written before the
      // field existed knows NOTHING, and unknown is not zero. Reporting it as
      // clean would be the very shape the check is looking for.
      assert.deepEqual(checkBlindVerdicts(ledger({})), [],
        "a verdict predating the field must not be reported as either clean or blind");

      rmSync(blind, { recursive: true, force: true });
    });

    test("C4 — a ledger line that parses but is not a record is a finding, not a crash", () => {
      // `null` parsed, and the reader then read `.type` off it: a TypeError out
      // of runSelfcheck instead of `ledger-lines-unreadable`. The distinguishing
      // observable: the call returns, the blind PASS beside the damage is still
      // found, and the damage is counted.
      const pass = JSON.stringify({ type: "VerificationVerdict", data: { verdict: "PASS", uncommittedTests: 3 } });
      const repo = fakeRepo({ ".stwin/events.jsonl": ["null", "5", "[]", pass].join("\n") + "\n" });
      let found;
      assert.doesNotThrow(() => { found = checkBlindVerdicts(repo); }, "a non-record ledger line crashed the self-check");
      const kinds = found.map((f) => f.check);
      assert.ok(found.some((f) => /3 test file/.test(f.detail)), `the blind PASS beside the damage was lost: ${JSON.stringify(found)}`);
      const unreadable = found.find((f) => /could not be parsed/.test(f.detail));
      assert.ok(unreadable, `the non-record lines were not reported: ${JSON.stringify(kinds)}`);
      assert.match(unreadable.detail, /^3 line\(s\)/, unreadable.detail);
      rmSync(repo, { recursive: true, force: true });
    });

    test("C5 — an export nothing ships calls is found; one called in its own file is not", () => {
      const orphan = fakeRepo({ "src/a.js": "export function guard() { return 1; }\n" });
      assert.equal(checkOrphanExports(orphan).length, 1, "an uncalled export was not reported");

      // The false positive that made the first version of this check useless:
      // being exported does not stop a function from also being the internal
      // implementation of its own module. 85 of 85 findings were this.
      const internal = fakeRepo({ "src/a.js": "export function guard() { return 1; }\nexport function run() { return guard(); }\n" });
      const found = checkOrphanExports(internal).map((f) => f.detail);
      assert.ok(!found.some((d) => d.startsWith("guard()")),
        `a function called in its own file was reported as orphaned: ${found.join(", ")}`);

      const crossFile = fakeRepo({ "src/a.js": "export function guard() { return 1; }\n", "bin/x.js": "guard();\n" });
      assert.equal(checkOrphanExports(crossFile).length, 0, "a caller in bin/ counts");

      const allowed = fakeRepo({ "src/a.js": "export function guard() { return 1; }\n" });
      assert.equal(checkOrphanExports(allowed, { allow: new Set(["guard"]) }).length, 0);

      for (const d of [orphan, internal, crossFile, allowed]) rmSync(d, { recursive: true, force: true });
    });

    test("C6 — a shipped rule whose field is only ever assigned the opposite is found", () => {
      // The defect this is derived from ships into every customer's policy:
      // `tainted-escalation` needs `taint.untrusted: true` and the only
      // production proposal site hard-codes `false`. A protection a customer
      // can read and cannot trigger is worse than no protection, because they
      // stop looking for another one.
      const dead = fakeRepo({
        "src/init.js": 'const b = [{ id: "tainted-escalation", decision: "REQUIRE_APPROVAL",\n' +
                       '  when: { "taint.untrusted": { eq: true } }, reason: "injected" }];\n',
        "bin/x.js": 'const e = { taint: { untrusted: false } };\n',
      });
      const found = checkShippedRulesCanFire(dead);
      assert.equal(found.length, 1, "a rule that cannot fire was not reported");
      assert.match(found[0].detail, /only ever assigned false/, found[0].detail);

      // The control: the same rule, with something that can set it true.
      const alive = fakeRepo({
        "src/init.js": 'const b = [{ id: "tainted-escalation", decision: "REQUIRE_APPROVAL",\n' +
                       '  when: { "taint.untrusted": { eq: true } }, reason: "injected" }];\n',
        "bin/x.js": 'const e = { taint: { untrusted: isRemoteProvenance(p) } };\n',
      });
      assert.deepEqual(checkShippedRulesCanFire(alive), [],
        "a rule that CAN fire must not be reported");

      for (const d of [dead, alive]) rmSync(d, { recursive: true, force: true });
    });

    test("C7 — a shell on the effects path is found; argv is not", () => {
      const shelled = fakeRepo({ "src/effects.js": 'spawnSync(p.command, { shell: true });\n' });
      assert.equal(checkNoShellOnTheEffectsPath(shelled).length, 1);

      const argv = fakeRepo({ "src/effects.js": 'runCommand(p.command, { cwd, provenance });\n' });
      assert.deepEqual(checkNoShellOnTheEffectsPath(argv), []);

      // A shell OFF the effects path is not this check's business — reporting it
      // would train its reader to skim the ones that matter.
      const elsewhere = fakeRepo({ "src/log.js": 'spawnSync(x, { shell: true });\n' });
      assert.deepEqual(checkNoShellOnTheEffectsPath(elsewhere), []);

      for (const d of [shelled, argv, elsewhere]) rmSync(d, { recursive: true, force: true });
    });

    test("a scanner reads code, not the comments that describe it", () => {
      // Measured on 2026-08-09: a structural test matched the prose in its own
      // explanatory comments and passed while the code it described was gone. A
      // scanner that reads comments is measuring documentation.
      const commented = fakeRepo({
        "src/command.js": "// this used to be timeoutMs: 120_000 and it was wrong\n" +
                          "/* also timeoutMs: 999_999 in here */\n" +
                          "const DEFAULT = 600_000;\nexport function runCommand(c, { timeoutMs = DEFAULT } = {}) {}\n",
      });
      assert.deepEqual(checkCommandBudgets(commented), [],
        "the scanner matched a number inside a comment");
      rmSync(commented, { recursive: true, force: true });
    });
  });
});
