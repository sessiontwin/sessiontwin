// THE FROZEN CONTRACT QUIETLY BECAME THE MUTABLE ONE.
//
// `frozenContract()` in src/effects.js answers one question: which contract is
// this mission actually being graded against. The ledger first — `MissionCreated`
// sealed the contract before any participant ran, and the log is hash-chained and
// HMAC-keyed — with `contract.json` as the fallback for a repository that has no
// mission yet.
//
// The fallback was reached by two different routes that the code could not tell
// apart:
//
//     there is no ledger            legitimate. A repository with no mission.
//     the ledger cannot be READ     not legitimate. There IS a mission, and the
//                                   sealed record of what it agreed to is the
//                                   thing that just became unavailable.
//
// `try { body = readFileSync(ledger, "utf8"); } catch { body = ""; }` collapsed
// the second into the first: empty body, no `MissionCreated`, null contract,
// silent fall-through to the file on disk. The one artefact whose value is that
// nobody can change it after the fact was replaced, without a word, by one that
// can. Rule 11's third shape — the check does not fail, it ceases to exist, and
// the permissive answer is the one left standing.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): `bindVerifier("tests", repo)`.
//   healthy — null, because the sealed contract could not be consulted.
//   broken  — a command object, sourced from `contract.json`, presented as
//             "contract" provenance and carrying a `verifierSeal` digest that
//             asserts this repository owns it.
// The two differ only in that value; the repository, the file on disk and the
// mission id are identical in both runs, which is what makes this testable at
// all.
//
// WHY A DIRECTORY AND NOT `chmod 000`: a mode-000 file is readable by uid 0, so
// on a root CI box that fixture measures nothing. A DIRECTORY at
// `.stwin/events.jsonl` makes `existsSync` true and `readFileSync` throw EISDIR
// on every uid and every platform, so this test has the same premise everywhere.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "./helpers/scratch.js";

import { bindVerifier, trustedVerifiers } from "../src/effects.js";

const CONTRACT = { outcomes: [{ id: "tests", run: "npm test" }], invariants: [] };

function repoWith({ ledger }) {
  const repo = scratch("stwin-frozen-");
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  writeFileSync(join(repo, "contract.json"), JSON.stringify(CONTRACT));
  if (ledger === "unreadable") {
    // Exists, and cannot be read, on every uid.
    mkdirSync(join(repo, ".stwin", "events.jsonl"), { recursive: true });
  } else if (ledger === "sealed") {
    writeFileSync(join(repo, ".stwin", "events.jsonl"),
      JSON.stringify({ seq: 1, type: "MissionCreated", payload: { id: "mi_X", contract: CONTRACT } }) + "\n");
  }
  return repo;
}

describe("a ledger that could not be read is not a repository without a mission", () => {
  test("an unreadable ledger does not silently promote contract.json to the frozen contract", () => {
    const repo = repoWith({ ledger: "unreadable" });
    // The premise, stated as an assertion rather than assumed: the fallback file
    // really is there and really would answer, so the null below is a refusal
    // and not an empty fixture.
    assert.equal(bindVerifier("tests", repoWith({ ledger: "none" }))?.command, "npm test",
      "precondition: with no ledger at all, contract.json is the right answer and this binds");

    assert.equal(bindVerifier("tests", repo), null,
      "a mission whose sealed contract cannot be read must bind nothing — the file on disk is not a substitute for the record");
    assert.equal(trustedVerifiers(repo).size, 0);
  });

  test("a readable ledger still answers from the seal, and no ledger still answers from the file", () => {
    // Rule 13: both directions of the gate, watched working.
    assert.equal(bindVerifier("tests", repoWith({ ledger: "sealed" }))?.command, "npm test",
      "the sealed contract is the answer when it can be read");
    assert.equal(bindVerifier("tests", repoWith({ ledger: "none" }))?.command, "npm test",
      "and a repository with no mission yet legitimately falls back to contract.json");
    assert.equal(bindVerifier("nothing-by-this-name", repoWith({ ledger: "sealed" })), null);
  });
});
