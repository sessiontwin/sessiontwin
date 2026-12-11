// The number that says "this verdict did not run 48 of your tests" was computed
// on every verification and thrown away on every verification.
//
// FOUND BY AUDIT, 2026-08-10. Three call sites each hand-wrote the ledger
// payload — `src/supervise.js`, and `bin/stwin.js` twice — and all three wrote
// `{verdict, results, verifier}`. Confirmed against both real ledgers on disk:
// **no `uncommitted`, `uncommittedTests`, `checkout` or `foreignProvenance` key
// appears in any `VerificationVerdict` ever written by this runtime.**
//
// `src/verify.js` computes `uncommittedTests` and its comment says the field is
// "carried on the verdict, not printed and forgotten … it has to survive into
// the ledger, where the mission is read back later by someone who was not
// there." It did not survive. A terminal line is read once, by whoever happened
// to be watching; the ledger is the record.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): a repository with an untracked test
// file, verified, and then the ledger read back. `uncommittedTests` must be 1
// in the recorded event — not merely in the returned object, which is where it
// already was. Asserting on the return value would pass against the defect.
//
// The structural test at the end is the one that keeps this closed: it reads
// the real source and fails if any site writes a `VerificationVerdict` payload
// by hand again, because three literals that drifted are how this happened.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

import { verify, verdictEvent } from "../../src/verify.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function repoWith(files = {}) {
  const repo = scratch("stwin-carry-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });
  for (const [p, body] of Object.entries({ "app.js": "1;\n", ...files })) {
    mkdirSync(join(repo, dirname(p)), { recursive: true });
    writeFileSync(join(repo, p), body);
  }
  must("git", ["add", "-A", "-f"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return repo;
}

describe("a verdict records what it did not check", () => {
  test("the count of unrun test files reaches the recorded event", () => {
    const repo = repoWith();
    // Written, never committed — invisible to a verifier that grades HEAD.
    mkdirSync(join(repo, "test"), { recursive: true });
    writeFileSync(join(repo, "test", "new.test.js"), "export {};\n");

    // Round 4: `true` is no check by construction; `test -d .` is answered by the verifier itself.
    const r = verify({ outcomes: [{ id: "ok", run: "test -d ." }], invariants: [] },
                     repo, { executor: "agent", verifier: "independent-verifier" });
    const event = verdictEvent(r, "independent-verifier");

    assert.equal(event.uncommittedTests, 1,
      `the ledger event lost the count: ${JSON.stringify(event)}`);
    assert.equal(event.verdict, "PASS");
    assert.equal(event.verifier, "independent-verifier");
    assert.ok(event.checkout, "the event must say what was graded");

    rmSync(repo, { recursive: true, force: true });
  });

  test("null is carried, because could-not-measure is not zero", () => {
    // Present-and-null and absent mean different things: "we looked and could
    // not tell" versus "this verdict predates the field". A reader of an old
    // ledger must not be told a number nobody measured.
    const event = verdictEvent({ verdict: "PASS", results: [], uncommitted: null }, "v");
    assert.equal(Object.hasOwn(event, "uncommittedTests"), true);
    assert.equal(event.uncommittedTests, null);
    assert.equal(event.uncommitted, null);
  });

  test("a foreign predicate is named on the event, and absent when there is none", () => {
    // Enforcement nothing can see is the defect class this repository is named
    // after — a reader must be able to tell which half of "done" came off the
    // wire. And a key that appears when nothing is foreign trains its reader to
    // skim past it.
    const withForeign = verdictEvent({ verdict: "PASS", results: [], foreignProvenance: ["done-when"] }, "v");
    assert.deepEqual(withForeign.foreignProvenance, ["done-when"]);
    assert.equal(Object.hasOwn(verdictEvent({ verdict: "PASS", results: [] }, "v"), "foreignProvenance"), false);
  });

  test("the verifier the caller names is the verifier recorded", () => {
    // `stwin verify --as <name>` is the only path on which the
    // executor-is-the-verifier refusal can fire at all, so the name must not be
    // overwritten by a default on the way to the ledger.
    assert.equal(verdictEvent({ verdict: "FAIL", results: [] }, "alice").verifier, "alice");
    assert.equal(verdictEvent({ verdict: "FAIL", results: [], verifier: "from-result" }).verifier, "from-result");
    assert.equal(verdictEvent({ verdict: "FAIL", results: [] }).verifier, "runtime");
  });

  test("no site writes a VerificationVerdict payload by hand", () => {
    // The guard on the actual defect. Three hand-written literals drifted from
    // the thing they described; a fourth would drift the same way.
    //
    // Comments are stripped first: a scanner that reads comments is measuring
    // documentation, which this repository has already been caught doing.
    const offenders = [];
    for (const rel of ["src/supervise.js", "bin/stwin.js", "src/recover.js", "src/lifecycle.js"]) {
      let text;
      try { text = readFileSync(join(ROOT, rel), "utf8"); } catch { continue; }
      const code = text
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n").map((l) => l.replace(/(^|[^:])\/\/.*$/, "$1")).join("\n");

      const rx = /append\(\s*"VerificationVerdict"\s*,\s*([^)]*)/g;
      let m;
      while ((m = rx.exec(code))) {
        if (!/^\s*verdictEvent\(/.test(m[1])) {
          offenders.push(`${rel}:${code.slice(0, m.index).split("\n").length} — ${m[1].trim().slice(0, 60)}`);
        }
      }
    }
    assert.deepEqual(offenders, [],
      "a VerificationVerdict payload is written by hand; use verdictEvent() so the shape has one source");
  });

  test("every site that writes one is actually found by that scan — the control", () => {
    // Without this, the scan above passes hardest when it matches nothing at
    // all: a renamed event or a reformatted call would make it silently vacuous.
    const code = readFileSync(join(ROOT, "src/supervise.js"), "utf8");
    assert.match(code, /append\(\s*"VerificationVerdict"/,
      "the scan found no writer in supervise.js — it is pinning nothing");
  });
});
