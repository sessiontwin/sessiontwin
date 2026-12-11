// A backlog item may NAME the participant that should run it, and the runner
// turns that name into `stwin start --as <it>` and `stwin run --failover <it>`
// (bin/stwin.js). `--failover` already refuses an unknown participant — but only
// AFTER `--as` has created the mission, so a name that does not exist is caught
// too late: the item is marked `running`, a mission now exists, and a backlog
// run cannot be retried without deleting `.stwin`. A typo in one line poisons the
// whole overnight chain.
//
// `validateBacklog` stored `item.participant` and checked nothing about it. This
// file is the guard for the fix: the name must be one the registry actually
// offers, and it must be refused at load — before any mission is started.
//
// THE OBSERVABLE that distinguishes pass from fail (rule 4): `loadBacklog(repo)`
//   exists      returns a backlog; `item.participant` is the named string
//   absent      throws BacklogError naming the item, the bad name, and the
//               known list (the way out)
// "The registry has no such participant" and "the backlog is fine" are the two
// worlds this file keeps apart, and the negative case is not hypothetical — it is
// exactly what shipped before the check existed.
//
// The check consults the REAL registry, not a hardcoded list: the same name
// refuses with no `participants.json` and is accepted once that file declares it.
// That pair is what stops this passing for the wrong reason.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch.js";
import {
  loadBacklog, validateBacklog, parseBacklogContent, backlogPath, BacklogError,
} from "../../src/backlog.js";

/** A minimal backlog with one item, optionally naming a participant. */
function backlogYaml(participant) {
  return [
    "items:",
    "  - id: night-01",
    '    goal: "build the thing"',
    '    done_when: "true"',
    ...(participant ? [`    participant: ${participant}`] : []),
    "",
  ].join("\n");
}

/** A repo whose `.stwin/build-backlog.yaml` (and maybe participants.json) exist. */
function repoWith(participant, participantsJson) {
  const repo = scratch("stwin-backlog-participant-");
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  writeFileSync(backlogPath(repo), backlogYaml(participant));
  if (participantsJson !== undefined) {
    writeFileSync(join(repo, "participants.json"), participantsJson);
  }
  return repo;
}

describe("a backlog item names a participant that exists", () => {
  test("refuses an item that names a participant the registry does not offer", () => {
    const repo = repoWith("ghost-model");
    let err;
    try { loadBacklog(repo); } catch (e) { err = e; }
    assert.ok(err, "harness failure — a bogus participant was supposed to be refused");
    assert.equal(err.name, "BacklogError", `wrong error type: ${err.stack}`);
    assert.match(err.message, /ghost-model/, "the refusal names the participant that does not exist");
    assert.match(err.message, /does not exist/, "…and says so plainly");
    // The way out: the refusal lists the participants that DO exist, so the
    // operator can fix the typo without going hunting.
    assert.match(err.message, /known:/, "the refusal names the known participants");
    assert.match(err.message, /\bscript\b/, "…and `script` (a built-in) is among them");
  });

  test("accepts an item that names a built-in participant", () => {
    const repo = repoWith("script");
    const backlog = loadBacklog(repo);
    assert.equal(backlog.items[0].participant, "script",
      "a real participant must load, and the name must survive validation");
  });

  test("consults the real registry — a participants.json name is accepted, the same name without it is refused", () => {
    const custom = JSON.stringify({
      participants: [{ id: "my-model", command: "echo" }],
    });

    // With the file declaring it, the name exists and loads.
    const withFile = repoWith("my-model", custom);
    assert.equal(loadBacklog(withFile).items[0].participant, "my-model",
      "a participant declared in participants.json exists and must load");

    // WITHOUT the file, the identical name does not exist and must be refused.
    // This is the control: if the positive case passed because the name was
    // waved through rather than looked up, this would pass too — and then the
    // whole check would be decorative.
    const withoutFile = repoWith("my-model");
    assert.throws(() => loadBacklog(withoutFile), /my-model/,
      "a name that only participants.json defines must be refused when that file is absent");
  });

  test("a null participant is allowed — the field is optional", () => {
    const repo = repoWith(null);
    const backlog = loadBacklog(repo);
    assert.equal(backlog.items[0].participant, null,
      "an item that names no participant must load — the field is optional");
  });

  test("the check is WIRED by loadBacklog, not merely available on validateBacklog", () => {
    // The mechanism/wiring split this repository is built around: the pure
    // function only checks when it is HANDED the set that `exists` means, and
    // `loadBacklog` is the caller that hands it in. Pinning both halves means a
    // mutation that severs the wiring (loadBacklog stops passing the set) is
    // caught by the negative loadBacklog case above, and a mutation that guts the
    // pure check is caught here.
    const doc = parseBacklogContent(backlogYaml("ghost-model"));

    // Unwired: no set, no check — the structural validation still passes.
    assert.equal(validateBacklog(doc).items[0].participant, "ghost-model",
      "without a known set, validateBacklog cannot and does not check the participant");

    // Wired: given the set, the bogus name is refused.
    assert.throws(
      () => validateBacklog(doc, { knownParticipants: ["script", "claude-code"] }),
      /ghost-model.*does not exist/,
      "given the known set, a participant not in it is refused",
    );

    // And a member of the set passes.
    assert.doesNotThrow(
      () => validateBacklog(parseBacklogContent(backlogYaml("script")),
        { knownParticipants: ["script", "claude-code"] }),
      "a participant that is in the known set must pass",
    );
  });

  test("a malformed participants.json is refused at load, not silently ignored", () => {
    // A guard that cannot read its evidence refuses (rule 13): if the registry
    // cannot be built, validating the backlog against it is impossible, so the
    // backlog load fails with a BacklogError rather than pretending every name is
    // fine.
    const repo = repoWith("script", "{ not json");
    let err;
    try { loadBacklog(repo); } catch (e) { err = e; }
    assert.ok(err, "harness failure — a broken participants.json was supposed to refuse");
    assert.equal(err.name, "BacklogError", `wrong error type: ${err.stack}`);
    assert.match(err.message, /participants/, "the refusal points at the file it could not read");
  });
});

// Belt-and-braces: the thing under test is importable and is the type the CLI
// catches. If BacklogError ever stops being exported, the CLI's `err.name ===
// "BacklogError"` branch (bin/stwin.js) would silently rethrow as an uncaught
// crash, so pin it here too.
test("BacklogError is the exported type the refusals throw", () => {
  assert.equal(typeof BacklogError, "function");
  assert.throws(() => loadBacklog(repoWith("ghost-model")), (e) => e instanceof BacklogError);
});
