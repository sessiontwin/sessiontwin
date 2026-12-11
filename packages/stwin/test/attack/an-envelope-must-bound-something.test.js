// A pre-authorisation that names no condition is refused.
//
// `stwin preauth --covers '{}'` was accepted. The guard in front of it was
//
//     const covers = JSON.parse(flag("covers") || "null");
//     if (!covers) die(usage);
//
// and `{}` is truthy, so it passed. Envelopes reuse the policy matcher, and an
// empty matcher is vacuously true — so the envelope covered *every* effect, at
// every reversibility class, for its whole TTL. An IRREVERSIBLE send to a
// customer list is authorised with a live capability and no human, by the one
// command whose entire purpose is to bound what may happen while nobody is
// watching.
//
// The README calls an envelope "a bounded class". An envelope with no conditions
// is not a bounded class; it is the absence of policy, and it is the one thing a
// pre-authorisation must never express by accident.
//
// Refused rather than narrowed: there is no safe reading of "cover everything"
// to guess at, and guessing is how a gate ends up licensing the action it was
// built to withhold (R13).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { startedMission } from "../helpers/mission.js";

describe("an envelope must bound something", () => {
  test("`--covers '{}'` is refused, and issues no envelope", () => {
    const m = startedMission({ prefix: "stwin-envelope-empty-" });
    try {
      const r = m.cli("preauth", "--covers", "{}", "--ttl", "8h");

      // R5: name the observable. A `preauth` that crashed on startup also issues
      // no envelope, so the exit code alone would let this pass with the guard
      // gone. The refusal must be the one under test.
      assert.equal(r.status, 1, `expected a refusal, got ${r.status}\n${r.stdout}${r.stderr}`);
      assert.match(r.stdout + r.stderr, /must name at least one condition/,
        "the refusal must say why an empty envelope is not an envelope");

      assert.equal(m.count("PreauthorizationIssued"), 0,
        "a refused pre-authorisation must not reach the ledger");
    } finally { m.cleanup(); }
  });

  test("the other shapes of 'no conditions' are refused too", () => {
    // `{}` is the one a human types. These are the ones a script produces, and a
    // guard that only knows the first is the `24b` shape — correct about the
    // instance, blind to the class.
    const m = startedMission({ prefix: "stwin-envelope-shapes-" });
    try {
      for (const covers of ["[]", '""', "0", "false"]) {
        const r = m.cli("preauth", "--covers", covers, "--ttl", "8h");
        assert.equal(r.status, 1,
          `--covers '${covers}' was accepted as a bounded class\n${r.stdout}${r.stderr}`);
      }
      assert.equal(m.count("PreauthorizationIssued"), 0,
        "no refused pre-authorisation may reach the ledger");
    } finally { m.cleanup(); }
  });

  test("a real envelope is still issued — the fix removed a hole, not the feature", () => {
    const m = startedMission({ prefix: "stwin-envelope-control-" });
    try {
      const r = m.must(["preauth", "--covers", '{"kind":{"eq":"deploy"},"target.env":{"eq":"staging"}}',
                        "--ttl", "8h", "--max-uses", "10"], { what: "stwin preauth" });
      // Strip ANSI before matching: the id is separated from the word by a
      // colour reset, so `/envelope env_/` fails on working output.
      const plain = r.stdout.replace(/\x1b\[[0-9;]*m/g, "");
      assert.match(plain, /envelope env_[0-9a-f]+ — pre-authorised until/,
        `a bounded envelope must be issued:\n${plain}`);
      assert.equal(m.count("PreauthorizationIssued"), 1,
        "a bounded pre-authorisation must reach the ledger");
    } finally { m.cleanup(); }
  });
});
