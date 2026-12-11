// The allowlist is the ONE path by which a free-form string off the wire
// becomes a command this machine runs. `done-when.js` says so itself: the
// vocabulary carries the normal mission with zero free-form execution, and
// "the allowlist is the escape hatch for the genuinely bespoke predicate, and it
// is a file on the operator's own disk that no network request can edit."
//
// That sentence is load-bearing, and it was guarded with one third of a check.
// `readAllowedCommands` stat'd the FILE and refused it when group- or
// other-writable — and looked at nothing else. Two inputs make that stop being
// a check rather than fail (rule 11):
//
//   the containing directory  a `~/.morning` any other account may write is a
//                             directory in which they can unlink
//                             `allowed-commands` and create their own — owned by
//                             them, mode 0600, and therefore PASSING the file
//                             check verbatim. Guarding a file's permissions
//                             inside a directory anyone may replace it in
//                             guards nothing at all.
//   the owner                 `st.uid` was never compared to ours. A file
//                             planted by another account is 0600 — just not
//                             0600 *for us*.
//
// Either one ends in the same place: a string the operator never wrote is
// treated as their authorisation and reaches `spawnSync(…, {shell: true})` as
// the founder's UID. The existing suite covers the mode-on-the-file arm
// thoroughly (a-claimed-done-when-is-not-a-command.test.js) and cannot see
// these two, because its own fixture always builds `.morning` at 0700.
//
// THE DISTINGUISHING OBSERVABLE (rule 4). `readAllowedCommands(...).ok` — and,
// crucially, `commands.size` alongside it. Asserting only `ok === false` would
// pass just as well for a function that returned an empty list on every input,
// and "the file said nothing" must never look like "the file could not be
// trusted". So both are asserted, in both directions: the SAME allowlist, in a
// safe directory, must still authorise its command. Without that control this
// file would pass against a `readAllowedCommands` mutated to refuse everything,
// which is a ban rather than a check.

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, statSync, existsSync, symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  readAllowedCommands,
  allowedCommandsPath,
  allowedCommandsDir,
  allowCommand,
  resolveClaimedDoneWhen,
} from "../lib/done-when.js";

const made = [];
process.on("exit", () => {
  for (const d of made.splice(0)) {
    try {
      chmodSync(join(d, ".morning"), 0o700);
    } catch { /* may not exist */ }
    try {
      rmSync(d, { recursive: true, force: true });
    } catch { /* gone */ }
  }
});

const BESPOKE = "make verify-release";

/** A home whose `.morning` directory has exactly the mode asked for. */
function homeWithDirMode(dirMode) {
  const home = mkdtempSync(join(tmpdir(), "morning-allowdir-"));
  made.push(home);
  const dir = join(home, ".morning");
  mkdirSync(dir, { recursive: true });
  const p = allowedCommandsPath(home);
  writeFileSync(p, `${BESPOKE}\n`);
  chmodSync(p, 0o600);
  // chmod AFTER writing — mkdirSync's mode argument is masked by umask, so
  // asking for 0777 there would silently produce 0755 and this fixture would
  // prove nothing (the same class of quiet-instrument failure as rule 13).
  chmodSync(dir, dirMode);
  assert.equal(statSync(dir).mode & 0o777, dirMode,
    "harness failure — the directory did not get the mode this test needs");
  assert.equal(statSync(p).mode & 0o777, 0o600,
    "harness failure — the file must be beyond reproach, so only the directory is on trial");
  return home;
}

describe("an allowlist is only as trustworthy as the directory holding it", () => {
  test("a 0600 allowlist inside a world-writable directory is refused", () => {
    const home = homeWithDirMode(0o777);
    const read = readAllowedCommands(home);

    assert.equal(read.ok, false,
      "a directory anyone may write is a directory anyone may replace the file in");
    assert.equal(read.commands.size, 0,
      "an untrustworthy allowlist must refuse — never read as an empty one");
    assert.match(read.insecure, /writable by other accounts/);
    assert.match(read.insecure, new RegExp(`${allowedCommandsDir(home)}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      "the refusal must name the DIRECTORY — naming the file would send the operator to fix the wrong thing");
  });

  test("a group-writable directory is refused too — 0o020 is not a lesser 0o002", () => {
    const read = readAllowedCommands(homeWithDirMode(0o770));
    assert.equal(read.ok, false);
    assert.equal(read.commands.size, 0);
  });

  test("the way out names the directory and the right mode", () => {
    // A refusal you cannot act on is a dead end (rule 7), and `chmod 600` on the
    // file — the message this path used to give — does not clear a directory
    // problem. An instruction that does not lead out is worse than none.
    const home = homeWithDirMode(0o777);
    const r = resolveClaimedDoneWhen(BESPOKE, { home });

    assert.equal(r.ok, false, "a mission must not be authorised by an untrustworthy allowlist");
    assert.ok(r.blocked?.missing && r.blocked?.why && r.blocked?.do);
    assert.match(r.blocked.do, /chmod 700/, "the remedy must be the directory's, not the file's");
    assert.match(r.blocked.do, new RegExp(`${allowedCommandsDir(home)}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  test("`morning allow` refuses to write into a directory it cannot trust", () => {
    // The writer must refuse for the same reason the reader does; otherwise the
    // operator's own command silently blesses a directory the reader will then
    // reject, and the two halves disagree about what is authorised.
    const home = homeWithDirMode(0o777);
    const w = allowCommand("make something-else", { home });
    assert.equal(w.ok, false);
    assert.match(w.error, /writable by other accounts/);
  });

  test("`morning allow` refuses an untrusted directory even with no allowlist yet", () => {
    // The reader deliberately judges the directory only once the file exists —
    // a machine with no ~/.morning must fall through to the vocabulary, not
    // refuse every mission. So the file-absent case is the writer's alone, and
    // it is the case an operator actually hits: the very first `morning allow`.
    const home = mkdtempSync(join(tmpdir(), "morning-allowdir-"));
    made.push(home);
    mkdirSync(join(home, ".morning"), { recursive: true });
    chmodSync(join(home, ".morning"), 0o777);

    const w = allowCommand(BESPOKE, { home });
    assert.equal(w.ok, false, "an authorisation written where anyone can edit it is not an authorisation");
    assert.match(w.error, /writable by other accounts/);
    assert.equal(existsSync(allowedCommandsPath(home)), false, "nothing was written");
  });

  test("the identical allowlist in a 0700 directory still authorises its command — the control", () => {
    // rule 4/5. Every assertion above passes for a `readAllowedCommands` mutated
    // to return {ok:false} unconditionally. This is the value that differs
    // between the healthy and the broken run.
    const home = homeWithDirMode(0o700);
    const read = readAllowedCommands(home);
    assert.equal(read.ok, true, read.insecure);
    assert.equal(read.commands.size, 1);
    assert.ok(read.commands.has(BESPOKE));

    const r = resolveClaimedDoneWhen(BESPOKE, { home });
    assert.equal(r.ok, true, "the operator's own decision must still be honoured");
    assert.equal(r.doneWhen, BESPOKE);
    assert.equal(r.provenance, "operator");
    assert.equal(r.source, "allowlist");
  });

  test("a 0750 directory is fine — the check is other/group WRITE, not visibility", () => {
    // Over-refusing would push operators to weaken something else, so the
    // boundary is asserted, not just one side of it.
    const read = readAllowedCommands(homeWithDirMode(0o750));
    assert.equal(read.ok, true, read.insecure);
    assert.equal(read.commands.size, 1);
  });

  describe("ownership", () => {
    // Creating a file owned by another uid needs root, which this suite does not
    // have and must not ask for. But the hole does not need root to REACH: a
    // symlink is enough, and a symlink is the realistic shape anyway — `statSync`
    // follows it, so `~/.morning/allowed-commands` pointing at a file another
    // account owns is 0600-clean and still not the operator's decision.
    //
    // `/etc/hosts` is the ideal probe precisely because it is uid 0 and mode
    // 0644: `0o644 & 0o022 === 0`, so it sails through the mode arm that already
    // existed. Only the owner arm can refuse it. If this test goes green with
    // the uid comparison removed, the comparison was never load-bearing.
    const canProbe = typeof process.getuid === "function"
      && process.getuid() !== 0
      && existsSync("/etc/hosts")
      && statSync("/etc/hosts").uid === 0
      && (statSync("/etc/hosts").mode & 0o022) === 0;

    test("an allowlist that is a symlink to another account's file is refused", { skip: !canProbe }, () => {
      const home = mkdtempSync(join(tmpdir(), "morning-allowdir-"));
      made.push(home);
      mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
      symlinkSync("/etc/hosts", allowedCommandsPath(home));

      const st = statSync(allowedCommandsPath(home));
      assert.equal(st.uid, 0, "harness failure — the symlink did not resolve to a root-owned file");
      assert.equal(st.mode & 0o022, 0,
        "harness failure — the probe file is other-writable, so the MODE arm would catch it and the owner arm would go untested");

      const read = readAllowedCommands(home);
      assert.equal(read.ok, false, "a file another account owns is not this operator's decision");
      assert.equal(read.commands.size, 0);
      assert.match(read.insecure, /owned by uid 0, not by this account/);
      assert.match(read.remedy, /chown/, "the way out must name the ownership fix");
    });

    test("a file this account owns satisfies the owner arm — the control", { skip: typeof process.getuid !== "function" }, () => {
      const home = homeWithDirMode(0o700);
      assert.equal(statSync(allowedCommandsPath(home)).uid, process.getuid(),
        "harness failure — the fixture did not create a file this account owns");
      assert.equal(readAllowedCommands(home).ok, true);
    });
  });
});
