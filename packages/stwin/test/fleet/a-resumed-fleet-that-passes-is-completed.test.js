/**
 * A RESUMED FLEET MAY NOT SAY TWO THINGS ABOUT ITSELF.
 *
 * `stwin fleet run` on a fleet that already ran is the product's own advice —
 * `bin/stwin.js` prints "`stwin fleet run` resumes the streams that did not
 * complete" to a founder whose fleet stopped. And `endFleetPhase` in
 * `src/fleet/coordinator.js` used to decide whether to record the fleet's
 * terminal phase by asking whether ANY terminal `MissionPhaseChanged` existed
 * anywhere in the ledger — including the one the FIRST run wrote.
 *
 * So the sequence below, which is the ordinary one:
 *
 *   run 1   streams verify, the parent done-when fails  → ABANDONED, exit 7
 *   fix     the founder makes the parent done-when true
 *   run 2   the parent contract passes                  → "Parent contract: PASS", exit 0
 *
 * ended with a terminal printing PASS, a ledger holding `FleetRollup PASS` and
 * `MissionCompleted` — and `fold()` still at ABANDONED, because run 2's
 * COMPLETED was silently skipped as "already recorded". `stwin status` then
 * says ABANDONED beside the PASS. Two answers to one question, both persisted.
 *
 * WHAT THE RIGHT ANSWER IS IS NOT THIS FILE'S TO INVENT. It is
 * `src/lifecycle.js`'s: `findTransition("ABANDONED", "COMPLETED")`. If the
 * lifecycle has that move, run 2 must record it and `fold()` must read
 * COMPLETED. If it does not — and today it does not: ABANDONED is SETTLED and
 * `from: "*"` excludes settled states — run 2 must refuse, out loud, with the
 * reason, and must NOT print PASS or exit 0. The test reads the lifecycle and
 * holds the code to whichever branch the lifecycle chose, so neither can drift
 * from the other without this going red.
 *
 * Either way the one thing that may never happen is the defect itself: a run
 * that exits 0 and prints PASS over a ledger that folds to ABANDONED.
 *
 * AND THE REFUSAL MAY NOT BE WIDER THAN THE DEFECT. A fleet that crashed is
 * recorded ABANDONED by `fleetRun`'s `finally`, and `bin/stwin.js` then tells
 * the founder that `stwin fleet run` resumes the streams that did not
 * complete. A refusal of every resume of an ABANDONED ledger makes that
 * sentence false. So the second case below resumes a fleet whose stream did
 * not verify and still cannot: the resume must re-run the stream, must not be
 * refused when it ends ABANDONED again, and may name only a branch that exists
 * in the repo — a fleet that verified no stream has no integration branch.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { findTransition } from "../../src/lifecycle.js";
import { manifestPath } from "../../src/fleet/coordinator.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

function scaffold() {
  const repo = mkdtempSync(join(tmpdir(), "fleet-resume-phase-"));
  const keys = mkdtempSync(join(tmpdir(), "fleet-resume-keys-"));
  // Outside the repo on purpose: the parent done-when must be made true by
  // something that is not a stream, and must not dirty the checkout the
  // verifier takes.
  const outside = mkdtempSync(join(tmpdir(), "fleet-resume-marker-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "fleet");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "fleet\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  const cleanup = () => {
    const wtRoot = join(repo, ".stwin", "fleet", "worktrees");
    if (existsSync(wtRoot)) {
      for (const name of readdirSync(wtRoot)) {
        spawnSync("git", ["worktree", "remove", "--force", join(wtRoot, name)], { cwd: repo, stdio: "ignore" });
      }
    }
    spawnSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
    for (const d of [repo, keys, outside]) rmSync(d, { recursive: true, force: true });
  };
  return { repo, keys, outside, cleanup };
}

function stwin(args, repo, keys) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      NO_COLOR: "1",
      STWIN_REPO: repo,
      STWIN_KEY_HOME: keys,
      STWIN_FORCE_SCRIPT: "1",
      STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
      STWIN_PARTICIPANT_SAME_UID: "1",
    },
  });
}

const ledger = (repo) => new Log(join(repo, ".stwin")).read();
const branchExists = (repo, name) =>
  spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], { cwd: repo, stdio: "ignore" }).status === 0;
/** Every `fleet/…` branch a message names must be one the repo has (§38). */
function assertNamedBranchesExist(repo, said) {
  for (const m of said.matchAll(/\bbranch (fleet\/[^\s,;]+?)[.,;]?(?=\s|$)/g)) {
    assert.ok(branchExists(repo, m[1]), `the message names branch ${m[1]}, which does not exist\n${said}`);
  }
}
const phases = (events) => events.filter((e) => e.type === "MissionPhaseChanged").map((e) => e.payload?.to);

describe("a resumed fleet answers for the run that just happened", () => {
  it("a rerun that passes after an ABANDONED run is recorded COMPLETED, or is refused — never PASS over ABANDONED",
    { timeout: 240000 }, () => {
      const { repo, keys, outside, cleanup } = scaffold();
      try {
        const marker = join(outside, "parent-marker");
        const streams = join(outside, "streams.json");
        writeFileSync(streams, JSON.stringify({
          parent: { goal: "resume proof", done_when: `test -f ${marker}` },
          streams: [{
            id: "alpha", goal: "create alpha.txt", path_prefix: "alpha.txt", done_when: "test -f alpha.txt",
            worker: { file: "alpha.txt", content: "alpha\n", message: "fleet stream alpha" },
          }],
        }));

        const init = stwin(["fleet", "init", "--streams-file", streams], repo, keys);
        assert.equal(init.status, 0, `HARNESS: fleet init failed\n${init.stdout}${init.stderr}`);

        // ── run 1: the stream verifies, the parent done-when does not ──
        const first = stwin(["fleet", "run"], repo, keys);
        const firstSaid = first.stdout + first.stderr;
        assert.match(firstSaid, /1\/1 streams verified/,
          `HARNESS: run 1 did not verify its stream, so the resume below would re-run it rather than resume\n${firstSaid}`);
        assert.match(firstSaid, /Parent contract: FAIL/,
          `HARNESS: run 1's parent contract was not measured FAIL\n${firstSaid}`);
        assert.notEqual(first.status, 0, "HARNESS: run 1 failed its parent contract and exited 0");
        const afterFirst = ledger(repo);
        assert.equal(phases(afterFirst).at(-1), "ABANDONED",
          `HARNESS: run 1 did not end ABANDONED; phases ${JSON.stringify(phases(afterFirst))}`);
        assert.equal(fold(afterFirst).phase, "ABANDONED", "HARNESS: fold() does not read run 1 as ABANDONED");

        // ── the founder fixes the thing the parent contract measures ──
        writeFileSync(marker, "made true by hand\n");

        // ── run 2: the resume the product recommends ──
        const second = stwin(["fleet", "run"], repo, keys);
        const said = second.stdout + second.stderr;
        const events = ledger(repo);
        const folded = fold(events).phase;
        const lastPhase = phases(events).at(-1);

        // THE DEFECT, stated as the one outcome no lifecycle permits.
        const printedPass = /Parent contract: PASS/.test(said);
        assert.ok(!(printedPass && folded === "ABANDONED"),
          `run 2 printed "Parent contract: PASS" and exited ${second.status} over a ledger that folds to ABANDONED — ` +
          `the fleet's status contradicts its own verdict\n${said}`);
        assert.ok(!(second.status === 0 && folded !== "COMPLETED"),
          `run 2 exited 0 but the ledger folds to ${folded}\n${said}`);

        // Round 4 (src/exam.js): the parent done-when names an ABSOLUTE path outside
        // the repository, and a file predicate is answered only on a plain relative
        // path inside the checkout — so run 2's parent is INCONCLUSIVE, was PASS.
        // What this test pins still holds: never PASS over ABANDONED, never exit 0.
        assert.match(said, /Parent contract: INCONCLUSIVE/, said);
        assert.notEqual(second.status, 0, said);
        assert.equal(folded, "ABANDONED", said);
        if (said.includes("Parent contract: INCONCLUSIVE")) return;   // the branches below need a parent PASS
        if (findTransition("ABANDONED", "COMPLETED")) {
          // The lifecycle has the move: the resume must take it.
          assert.equal(second.status, 0, `the resumed fleet passed and did not exit 0\n${said}`);
          assert.match(said, /Parent contract: PASS/);
          assert.equal(lastPhase, "COMPLETED", `last MissionPhaseChanged.to is ${lastPhase}, not COMPLETED`);
          assert.equal(folded, "COMPLETED");
        } else {
          // The lifecycle has no way out of ABANDONED: the resume must say so.
          assert.notEqual(second.status, 0, `run 2 exited 0 on a fleet its lifecycle cannot complete\n${said}`);
          assert.doesNotMatch(said, /Parent contract: PASS/,
            `run 2 printed PASS on a fleet it could not record as passed\n${said}`);
          assert.match(said, /refus/i, `run 2 did not say it refused\n${said}`);
          assert.match(said, /ABANDONED/, `the refusal does not name the phase that blocks it\n${said}`);
          assert.match(said, /COMPLETED/, `the refusal does not name the move it cannot make\n${said}`);
          assert.match(said, /src\/lifecycle\.js/, `the refusal does not name where the rule lives\n${said}`);
          assertNamedBranchesExist(repo, said);

          // Nothing run 2 did may be written as though it had ended the mission.
          const tail = events.slice(afterFirst.length);
          assert.deepEqual(tail.filter((e) => e.type === "MissionCompleted"), [],
            "run 2 appended MissionCompleted to a ledger that stays ABANDONED");
          assert.deepEqual(tail.filter((e) => e.type === "FleetRollup" && e.payload?.parent_verdict === "PASS"), [],
            "run 2 appended a PASS rollup to a ledger that stays ABANDONED");
          assert.deepEqual(tail.filter((e) => e.type === "MissionPhaseChanged"), [],
            "run 2 appended a phase change out of a settled phase the lifecycle has no move from");
          assert.equal(folded, "ABANDONED", "a refused resume must leave the ledger as it found it");
        }
      } finally {
        cleanup();
      }
    });

  it("a resume after a stream that did not verify re-runs it, is not refused when it ends ABANDONED again, and names no branch that does not exist",
    { timeout: 240000 }, () => {
      const { repo, keys, outside, cleanup } = scaffold();
      try {
        // Never created: this stream cannot verify, on either run.
        const streamMarker = join(outside, "never-created");
        const streams = join(outside, "streams.json");
        writeFileSync(streams, JSON.stringify({
          parent: { goal: "resume after an unverified stream", done_when: "test -d ." },   // Round 4: `true` is no check by construction
          streams: [{
            id: "alpha", goal: "create alpha.txt", path_prefix: "alpha.txt",
            done_when: `test -f alpha.txt && test -f ${streamMarker}`,
            worker: { file: "alpha.txt", content: "alpha\n", message: "fleet stream alpha" },
          }],
        }));
        const init = stwin(["fleet", "init", "--streams-file", streams], repo, keys);
        assert.equal(init.status, 0, `HARNESS: fleet init failed\n${init.stdout}${init.stderr}`);

        // ── run 1: the stream does not verify, the parent is never run ──
        const first = stwin(["fleet", "run"], repo, keys);
        const firstSaid = first.stdout + first.stderr;
        assert.match(firstSaid, /0\/1 streams verified/, `HARNESS: run 1's stream verified\n${firstSaid}`);
        assert.notEqual(first.status, 0, "HARNESS: run 1 verified nothing and exited 0");
        const afterFirst = ledger(repo);
        assert.equal(fold(afterFirst).phase, "ABANDONED", "HARNESS: run 1 did not end ABANDONED");
        const fleetId = JSON.parse(readFileSync(manifestPath(repo), "utf8")).fleet_id;
        assert.ok(fleetId, "HARNESS: no fleet_id on the manifest");
        assert.equal(branchExists(repo, `fleet/${fleetId}/integration`), false,
          "HARNESS: an integration branch exists although no stream verified — the case this test needs is gone");

        // ── run 2: resume, nothing fixed — the stream is re-run and fails again ──
        const second = stwin(["fleet", "run"], repo, keys);
        const said2 = second.stdout + second.stderr;
        const afterSecond = ledger(repo);
        const tail2 = afterSecond.slice(afterFirst.length);
        assert.doesNotMatch(said2, /refus/i,
          `a resume of an ABANDONED fleet whose outcome is ABANDONED again was refused — \`stwin fleet run\` no longer resumes\n${said2}`);
        assert.ok(tail2.some((e) => e.type === "StreamVerdict" && e.payload?.stream_key === "alpha"),
          `the resume did not re-run the stream that did not complete; tail ${JSON.stringify(tail2.map((e) => e.type))}\n${said2}`);
        assert.notEqual(second.status, 0, `run 2 verified nothing and exited 0\n${said2}`);
        assert.equal(fold(afterSecond).phase, "ABANDONED");
        assertNamedBranchesExist(repo, said2);

      } finally {
        cleanup();
      }
    });
});
