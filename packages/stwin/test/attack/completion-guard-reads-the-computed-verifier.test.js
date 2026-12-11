// G0.2 / AUDIT F9 — `verifier-not-executor` was handed its own caller's assertion.
//
//     src/supervise.js:267   this.ctx({ verdict: { ...r, verifier: "independent-verifier" } })
//     bin/stwin.js:570       ctxFor(log, { verdict: { ...r, verifier: "independent-verifier" } })
//     bin/stwin.js:604       ctxFor(log, { verdict: { ...r, verifier: "independent-verifier" } })
//
// Every site that builds the VERIFYING -> COMPLETED context overwrote `verifier`
// with a literal immediately after spreading verify()'s result, so the guard at
// src/lifecycle.js:66 compared a constant against `state.participant` rather than
// the value verify() computed at src/verify.js:175.
//
// ── LIVE OR LATENT: LATENT, and this test says so on purpose ─────────────────
//
// Both completion call sites also pass that same literal *into* verify()
// (src/supervise.js:264, bin/stwin.js:567), so `r.verifier` already equals
// "independent-verifier" on the happy path and the overwrite is a no-op there.
// The only way executor === verifier at those sites is a participant literally
// named `independent-verifier` — in which case the injected literal equals the
// participant and the guard fails anyway.
//
// I could NOT construct a completion that the overwrite permits and this fix
// refuses. What the overwrite did produce is a contradiction: verify()'s refusal
// shape (src/verify.js:154-159) omitted `verifier` entirely, so the one verdict
// that exists *because* the verifier was the executor reached the guard claiming
// an independent one. Two facts derived from the same call, disagreeing.
//
// So this is hygiene plus defence-in-depth, not a closed hole, and the report
// says latent rather than live.
//
// ── THREE-CASE OBSERVABLE ────────────────────────────────────────────────────
//
// Value is the verdict object verify() returns and the source of the call sites —
// never an exit code (R10).
//
//     (does verify()'s refusal carry the verifier it refused,
//      does any completion ctx overwrite verifier after the spread,
//      does an independent verifier still satisfy the guard)
//
//   defect   (no,  YES, yes)   guard reads a literal; refusal contradicts its ctx
//   healthy  (YES, no,  yes)
//   broken   (YES, no,  NO )   over-tightened: independence never satisfiable
//
// The third case is the load-bearing control. Making the guard read the computed
// value is only correct if a genuinely independent verifier still passes it.

// ── 2026-09-02. WHAT THIS FILE IS GRADED AGAINST, AND WHY IT MOVED. ─────────
//
// Every assertion below is unchanged. The REPOSITORY they are taken against is
// not: it was `ROOT`, this repository itself, and this was the only file in
// test/attack/ that handed the real tree to `verify()`.
//
// That made the whole suite a coin flip. `verify()`'s positive control (the
// fourth test) reaches `cleanCheckout` — `git worktree add --detach` of 332
// tracked files out of an iCloud object store — plus two full-tree content
// snapshots for `checkoutState`/`checkoutMutations`. Alone that measured
// between 336 ms and 16 s; under 519 parallel suites it exceeded the 300000 ms
// FILE timeout in 5 of 8 observed runs, and a cancelled file reports
// `# fail 0` with only a file-level `not ok`, so the totals hid it. The file
// timeout inherits `--test-timeout` from the CLI, so nothing written inside
// this file could have raised it. Measured again 2026-09-02 immediately before
// this change, this file ALONE: cancelled at 300006 ms.
//
// Nothing here was ever about stwin's own 332 files. What the guard needs from
// a repository is what `verify()` needs to reach it: a git repository with a
// commit, so `cleanCheckout` can produce a worktree, and a `run` predicate
// whose argv[0] resolves outside both deny roots. `true` is that predicate and
// it is already the contract above. So the target is a scratch repository built
// the way every sibling attack file builds one (test/helpers/scratch.js), with
// two committed files. The two refusal tests return before `cleanCheckout` is
// ever called and would pass against any path at all; they take the same
// repository anyway, because a fixture that is a real repository for one
// assertion and a decoration for the next is a fixture a later reader has to
// re-derive.
//
// `ROOT` survives for exactly one assertion — the third, which greps
// src/supervise.js and bin/stwin.js. That one is ABOUT this repository's source
// text, and a scratch copy of it would assert nothing.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";
import { verify } from "../../src/verify.js";
import { check } from "../../src/lifecycle.js";

/** This repository — read as SOURCE TEXT by one assertion, never graded. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const CONTRACT = {
  independence: "required",
  invariants: [],
  outcomes: [{ id: "ok", run: "test -d ." }],   // Round 4: `true` is no check by construction; `test -d .` is answered by the verifier itself
};

/**
 * The smallest repository `verify()` can carry all the way to the completion
 * guard: one commit, so `cleanCheckout`'s `git worktree add --detach HEAD`
 * succeeds, and a `run` predicate that resolves to a system binary outside
 * both deny roots. Built once for the file — every test here reads it and
 * none of them writes to it.
 */
function gradableRepo() {
  const repo = scratch("stwin-completion-guard-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"],
                   ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]]) {
    must("git", a, { cwd: repo, stdio: "ignore" });
  }
  // The contract this file grades against, on disk beside the work it grades —
  // the shape `stwin init` leaves behind. No package.json and no lockfile, so
  // `inferInstall` finds no install step and no npm process is ever spawned.
  writeFileSync(join(repo, "contract.json"), `${JSON.stringify(CONTRACT, null, 2)}\n`);
  writeFileSync(join(repo, "work.txt"), "the committed work\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return repo;
}

const REPO = gradableRepo();

/** A folded-state stand-in with everything the COMPLETED guards read. */
function stateWith(participant) {
  return {
    participant,
    phase: "VERIFYING",
    effects: new Map(),
    crashes: [],
    handovers: [],
    work: { proposed: 1, committed: 1, any: true },
    contract: CONTRACT,
    repairs: 0,
  };
}

describe("the completion guard reads the verifier verify() computed", () => {
  test("verify()'s refusal carries the verifier it refused, not nothing", () => {
    const r = verify(CONTRACT, REPO, { executor: "script", verifier: "script" });
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.equal(r.verifier, "script",
      "the refusal exists because the verifier was the executor — it must say who, " +
      "or every caller that spreads it supplies a verifier of its own choosing");
  });

  test("that refusal, spread into a ctx unaltered, fails verifier-not-executor by name", () => {
    const r = verify(CONTRACT, REPO, { executor: "script", verifier: "script" });
    const out = check("VERIFYING", "COMPLETED", {
      state: stateWith("script"), frontier: [], verdict: r,
    });
    assert.ok(out.violations.includes("verifier-not-executor"),
      `expected verifier-not-executor among ${JSON.stringify(out.violations)}`);
  });

  test("no completion context overwrites the verifier after spreading the verdict", () => {
    // The defect was wiring, not logic (CLAUDE.md 1c): every unit here was correct
    // and the callers substituted their own answer. Asserted at the source, because
    // that is the layer the defect lives at (R6).
    for (const f of ["src/supervise.js", "bin/stwin.js"]) {
      const src = readFileSync(join(ROOT, f), "utf8");
      assert.doesNotMatch(src, /verdict:\s*\{\s*\.\.\.r,\s*verifier:/,
        `${f} overwrites verify()'s verifier when building a guard context — ` +
        `the guard then tests the caller's assertion instead of the measurement`);
    }
  });

  test("positive control — an independent verifier still satisfies the guard", () => {
    const r = verify(CONTRACT, REPO, { executor: "script", verifier: "independent-verifier" });
    assert.equal(r.verifier, "independent-verifier");
    // FIXTURE PREMISE. A control is only a control if it went THROUGH
    // verification. A repository `cleanCheckout` could not check out, or a
    // predicate that never resolved, both produce a verdict carrying the right
    // `verifier` with no measurement behind it — and the guard assertion below
    // would then pass on nothing at all. This is the assertion that fails if
    // the scratch fixture ever stops being gradable.
    assert.equal(r.verdict, "PASS",
      `the positive control measured nothing — verify() said ${r.verdict}: ` +
      `${r.note ?? "(no note)"}. Either the scratch repository stopped being ` +
      `gradable, or independence is over-tightened and no verifier satisfies ` +
      `it — the "broken" row of the table above.`);
    assert.deepEqual(r.results.map((x) => [x.id, x.status]), [["ok", "PASS"]],
      "the positive control must have RUN the outcome, not skipped past it");
    const out = check("VERIFYING", "COMPLETED", {
      state: stateWith("script"), frontier: [], verdict: r,
    });
    assert.ok(!out.violations.includes("verifier-not-executor"),
      "over-tightened: a real independent verifier must still pass, or completion " +
      "is unreachable and the fix is worse than the defect");
  });
});
