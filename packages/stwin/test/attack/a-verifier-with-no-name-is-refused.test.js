// `stwin verify --as` with no value graded the mission as nobody.
//
// FOUND BY THE FOURTH ADVERSARIAL PASS, 2026-08-19, on the rescue branch
// `rescue/adversarial-passes-4-5` (archived as a tag 2026-10-01, never merged).
// Re-measured on main 2026-10-01 before porting, and still live there:
//
//     $ stwin verify --as
//     verified on a clean checkout by undefined — not by claude-code
//
// `--as` as the trailing argument reads `argv[i + 1] === undefined`. The
// independence rule (`sameActor` in src/verify.js) only fires when BOTH names
// are non-empty, so an absent verifier never equals the executor and the one
// check the verdict's claim of independence rests on was skipped — while the
// screen asserted that an independent party had verified the work.
//
// `stwin start --as` has refused this shape for a long time (`flagValue`). The
// asymmetry was the defect, and the observable that distinguishes broken from
// fixed is the exit status plus the refusal sentence: broken exits 0 or 5 and
// names `undefined`; fixed exits nonzero, says `--as needs a value`, and writes
// no `VerificationStarted` for a verifier nobody named.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { startedMission } from "../helpers/mission.js";
import { refused } from "../helpers/spawn.js";

const m = startedMission({ prefix: "stwin-verify-as-" });
after(() => m.cleanup());

test("`stwin verify --as` with no value is refused, not graded as `undefined`", () => {
  const before = m.count("VerificationStarted");
  const r = m.cli("verify", "--as");
  refused(r, /--as needs a value/, "stwin verify --as");
  assert.doesNotMatch((r.stdout || "") + (r.stderr || ""), /by undefined/,
    "the screen named an undefined verifier — the independence check was skipped");
  assert.equal(m.count("VerificationStarted"), before,
    "a verification was recorded as started by a verifier nobody named");
});

test("a flag in the value's place is not a verifier's name either", () => {
  const before = m.count("VerificationStarted");
  const r = m.cli("verify", "--as", "--json");
  refused(r, /--as needs a value/, "stwin verify --as --json");
  assert.equal(m.count("VerificationStarted"), before);
});

test("a named verifier still verifies (the refusal is not a blanket one)", () => {
  const before = m.count("VerificationStarted");
  const r = m.cli("verify", "--as", "someone-else");
  assert.equal(m.count("VerificationStarted"), before + 1,
    `harness failure — a named verifier did not start a verification:\n${r.stderr}`);
  assert.match(r.stdout, /verdict:/);
});
