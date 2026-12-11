// Three CLI values that stopped being checks rather than failing.
//
// R11 asks of every check: *what input makes this stop being a check rather
// than fail?* These are the answers found by typing plausible mistakes at the
// front door.
//
//   stwin preauth … --max-uses abc   Number("abc") → NaN → serialised as
//                                    "maxUses": null → `preauth list` renders ∞.
//                                    The cap did not loosen. It ceased to exist,
//                                    on the one command whose job is to bound
//                                    what happens while nobody is watching.
//                                    `--max-uses 1O` (letter O) is the realistic
//                                    typo, and it exits 0.
//
//   stwin start … --as               Trailing flag reads argv[i+1] === undefined,
//                                    the mission is created with participant
//                                    literally `undefined`, exit 0, and `status`
//                                    renders `participant   undefined`.
//
//   stwin effect resolve <id>        An UNKNOWN outcome printed a red ✗ and
//                                    exited 0, so COMMITTED, FAILED and UNKNOWN
//                                    were indistinguishable to anything reading
//                                    `$?`. UNKNOWN is the one outcome the README
//                                    says must never be assumed resolved — and
//                                    the recovery path *does* act on it
//                                    (quarantine), while this path did not.
//
// This is `20-r`'s family — a numeric flag that removed the launch cap — and
// `stwin log` printing CHAIN BROKEN and exiting 0. A verdict nothing acts on is
// decoration.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startedMission } from "../helpers/mission.js";

describe("a cap that cannot be read is no cap", () => {
  test("`--max-uses` refuses an unreadable value instead of rendering ∞", () => {
    const m = startedMission({ prefix: "stwin-maxuses-" });
    try {
      for (const bad of ["abc", "1O", "0", "-1", "1.5", ""]) {
        const r = m.cli("preauth", "--covers", '{"kind":{"eq":"deploy"}}', "--max-uses", bad);
        assert.equal(r.status, 1,
          `--max-uses ${JSON.stringify(bad)} was accepted; an unreadable cap renders as ∞\n${r.stdout}${r.stderr}`);
      }
      assert.equal(m.count("PreauthorizationIssued"), 0,
        "no envelope with an unreadable cap may reach the ledger");
    } finally { m.cleanup(); }
  });

  test("a readable `--max-uses` still works, and is displayed as the number given", () => {
    const m = startedMission({ prefix: "stwin-maxuses-control-" });
    try {
      m.must(["preauth", "--covers", '{"kind":{"eq":"deploy"}}', "--max-uses", "10"],
        { what: "stwin preauth" });
      const list = m.must(["preauth", "list"], { what: "stwin preauth list" });
      const plain = list.stdout.replace(/\x1b\[[0-9;]*m/g, "");
      assert.match(plain, /0\/10 used/, `the cap must render as the number given:\n${plain}`);
      assert.doesNotMatch(plain, /∞/, "a declared cap must never render as unlimited");
    } finally { m.cleanup(); }
  });

  test("`--as` with no value refuses instead of naming the participant `undefined`", () => {
    const m = startedMission({ prefix: "stwin-as-dangling-" });
    try {
      // The mission already exists, so this exercises the flag parse before the
      // "already exists" refusal would fire on a second start... use a fresh
      // arg shape: the guard must fire on the missing value, whatever follows.
      const r = m.cli("start", "another goal", "--as");
      assert.equal(r.status, 1, `--as with no value was accepted\n${r.stdout}${r.stderr}`);
      assert.doesNotMatch(r.stdout + r.stderr, /participant\s+undefined/,
        "a mission was created naming the participant `undefined`");
    } finally { m.cleanup(); }
  });

  test("an UNKNOWN outcome exits nonzero, so a script can tell it from COMMITTED", () => {
    const m = startedMission({ prefix: "stwin-unknown-exit-" });
    try {
      // `shell.run` is the documented "no probe, therefore UNKNOWN" case: an
      // opaque command whose outcome the runtime genuinely cannot read back.
      //
      // This test used `test.run` until 2026-08-02. `test.run` is PURE, and a
      // PURE effect now resolves COMMITTED — "we do not know whether it
      // happened" is not a coherent thing to say about an effect that changed
      // nothing, and saying it stalled a live mission whose contract had passed
      // (see a-pure-effect-is-not-unresolvable.test.js). The PROPERTY under test
      // here is unchanged — UNKNOWN must be distinguishable from COMMITTED by
      // exit code — so only the vehicle moved to a kind that is still opaque.
      // The fixture policy only ALLOWs `file.write`,
      // so the class is pre-authorised first; an envelope is the documented way
      // an effect reaches AUTHORIZED without a human, and it keeps this test on
      // the real product path rather than a hand-built ledger.
      m.must(["preauth", "--covers", '{"kind":{"eq":"shell.run"}}', "--ttl", "8h"],
        { what: "stwin preauth" });
      const proposed = m.must(["effect", "propose",
        JSON.stringify({ kind: "shell.run", target: { command: "x" }, idempotencyKey: "k1" })],
        { what: "stwin effect propose" });
      const handle = JSON.parse(proposed.stdout.trim().split("\n").pop());

      const r = m.cli("effect", "resolve", handle.id, "--capability", handle.capability);
      const out = r.stdout + r.stderr;

      // R5: prove we reached the outcome under test. A crash also exits nonzero.
      assert.match(out, /UNKNOWN/, `this test needs an UNKNOWN outcome, got:\n${out}`);
      assert.notEqual(r.status, 0,
        "an UNKNOWN outcome exited 0 — indistinguishable from COMMITTED to any caller");
      assert.equal(r.status, 6,
        `UNKNOWN must use the quarantine code the rest of the CLI already uses, got ${r.status}`);
    } finally { m.cleanup(); }
  });

  test("a COMMITTED outcome still exits 0 — the fix added a code, it did not break success", () => {
    const m = startedMission({ prefix: "stwin-committed-exit-" });
    try {
      const proposed = m.must(["effect", "propose",
        JSON.stringify({ kind: "file.write", target: { path: "done.txt", expectContains: "done" }, idempotencyKey: "k1" })],
        { what: "stwin effect propose" });
      const handle = JSON.parse(proposed.stdout.trim().split("\n").pop());

      writeFileSync(join(m.repo, "done.txt"), "done\n");
      m.git("add", "-A"); m.git("commit", "-q", "-m", "work");

      const r = m.cli("effect", "resolve", handle.id, "--capability", handle.capability);
      assert.match(r.stdout, /COMMITTED/, `expected COMMITTED:\n${r.stdout}${r.stderr}`);
      assert.equal(r.status, 0, "a COMMITTED outcome must still exit 0");
    } finally { m.cleanup(); }
  });
});
