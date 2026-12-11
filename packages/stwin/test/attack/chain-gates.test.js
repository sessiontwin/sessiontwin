// Finding 6-a — the hash chain gates nothing.
//
// `verifyChain()` is correct. It had three call sites: one in recovery, which
// acts on the verdict, and two in display, which print it and carry on. So a
// ledger the runtime had *just proved forged* still drove every decision made
// from it. Observed on a mission whose `MissionCreated` budget was edited without
// recomputing the hash:
//
//     log           BROKEN — payload tampered
//     budget        $—/999999 (nothing reporting cost) · irreversible 0/99
//
// Two adjacent lines: the verdict, and the forged number being used as the live
// cap. `stwin effect propose` then minted a real capability against it, `stwin
// cost` appended to it, and every one of `status`, `log`, `report`, `brief`,
// `decisions`, `twin` and `cost` exited 0.
//
// This is the repository's one defect class exactly — a sound mechanism wired to
// nothing — and CLAUDE.md rule 7: a verdict nothing acts on is decoration.
//
// The guard lives at the funnel every command opens the ledger through, so it is
// closed by construction for commands that do not exist yet. `stwin log` is the
// single exception, because its whole job is to show you the damage; it must
// still print it, and must still exit nonzero.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Against a snapshot, not the working tree: this file spawns the CLI many times
// over its lifetime, and anything rewriting the tree mid-run — a mutation
// campaign restoring a file, an editor saving — would otherwise change the
// binary underneath a test already in flight. See N2 in FINDINGS.md.
const SNAPSHOT = scratch("stwin-chaingate-snap-");
for (const d of ["bin", "src", "hooks"]) cpSync(join(ROOT, d), join(SNAPSHOT, d), { recursive: true });
// package.json comes too, and it is not optional. It is what declares
// `"type": "module"`, and without it the snapshot's copy of the CLI has no ESM
// scope. Node 20.19+ and 22 guess right anyway — they detect module syntax — so
// this passed everywhere it was ever run. Node 18 does not guess, and every test
// in this file died with `SyntaxError: Cannot use import statement outside a
// module` on the version package.json promises to support. A snapshot that is
// not a faithful copy of what it snapshots is a different program.
cpSync(join(ROOT, "package.json"), join(SNAPSHOT, "package.json"));
const CLI = join(SNAPSHOT, "bin", "stwin.js");

/** The integrity refusal has its own exit code, so a script can tell "the ledger
 *  is forged" from "you typed the command wrong" (1) and from "policy said no" (3). */
const FORGED = 8;

/** A real git repo whose policy ALLOWS file.write outright.
 *
 *  That matters: on the allow path a healthy `effect propose` mints a live
 *  capability and prints it. The forged run must not, and "a capability token on
 *  stdout" is then the observable that separates the two. Under a
 *  REQUIRE_APPROVAL policy both runs would be capability-free and the test could
 *  not see the difference. */
function scaffold() {
  const repo = scratch("stwin-chaingate-");
  const keyHome = scratch("stwin-chaingate-keys-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "work.txt"), "seed\n");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    // `run: "true"` here was a contract already satisfied at second zero, which
    // `stwin start` now refuses (D0.3). This scaffold only needs a mission to
    // exist, so the outcome is one that is simply false and stays false.
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }], maxRepairs: 1,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  spawnSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return { repo, keyHome, cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keyHome, { recursive: true, force: true }); } };
}

/** Run the CLI, insisting it started and exited rather than died on a signal.
 *  Every assertion below is about the exit code or the output, so a CLI that
 *  never ran must not be able to look like a CLI that refused. */
function cli(s, args) {
  return ran("node", [CLI, ...args], {
    cwd: s.repo,
    env: { ...process.env, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome },
  }, `stwin ${args.join(" ")}`);
}

const LEDGER = (s) => join(s.repo, ".stwin", "events.jsonl");
const events = (s) => readFileSync(LEDGER(s), "utf8").trim().split("\n").map((l) => JSON.parse(l));

/** Edit a payload and leave the hash alone — the ledger now fails its own chain
 *  check. This is the cheapest forgery there is: one `writeFileSync` by anything
 *  that can write `.stwin/`, which is the directory the participant is handed. */
function forgeBudget(s) {
  const es = events(s);
  es[0].payload.budget.irreversibleEffects = 99;
  es[0].payload.budget.usd = 999999;
  writeFileSync(LEDGER(s), es.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

const mission = (s) => {
  const r = cli(s, ["start", "do a thing", "--budget-irreversible", "1", "--budget-usd", "200"]);
  assert.equal(r.status, 0, `harness failure — the mission did not start: ${r.stderr}`);
};

const propose = (s, key) => cli(s, ["effect", "propose",
  JSON.stringify({ kind: "file.write", target: { path: "work.txt" }, idempotencyKey: key })]);

describe("a ledger proved forged authorises nothing", () => {
  test("a forged ledger does not mint a capability", () => {
    const s = scaffold();
    try {
      mission(s);

      // Healthy: the allow path mints a live capability and says so. This half is
      // what makes the assertion below a difference rather than an absence — a
      // test that only checked the forged run for "no capability" would pass just
      // as well if `propose` were broken for every ledger.
      const healthy = propose(s, "k1");
      assert.equal(healthy.status, 0, `harness failure — a healthy propose should succeed: ${healthy.stderr}`);
      assert.match(healthy.stdout, /"capability":\s*"cap_/,
        "harness failure — the healthy run must mint a capability, or this test cannot see one being withheld");

      forgeBudget(s);

      const forged = propose(s, "k2");
      assert.equal(forged.status, FORGED,
        `a forged ledger must refuse with ${FORGED}, got ${forged.status}\n${forged.stdout}${forged.stderr}`);
      assert.doesNotMatch(forged.stdout, /cap_/,
        "a ledger the runtime has just proved forged minted a live capability");
    } finally { s.cleanup(); }
  });

  test("status does not render a forged budget as the live cap", () => {
    const s = scaffold();
    try {
      mission(s);

      const healthy = cli(s, ["status"]);
      assert.equal(healthy.status, 0, `harness failure — status on a healthy ledger: ${healthy.stderr}`);
      assert.match(healthy.stdout, /200/, "harness failure — the declared cap should be on stdout");

      forgeBudget(s);

      const forged = cli(s, ["status"]);
      // The old behaviour printed "BROKEN — payload tampered" and then the forged
      // cap on the very next line, and exited 0.
      assert.equal(forged.status, FORGED,
        `status on a forged ledger must exit ${FORGED}, got ${forged.status}`);
      assert.doesNotMatch(forged.stdout, /999999/,
        "status rendered the forged budget as the live cap");
    } finally { s.cleanup(); }
  });

  test("stwin log still shows the damage, and exits nonzero", () => {
    const s = scaffold();
    try {
      mission(s);
      forgeBudget(s);

      const r = cli(s, ["log"]);
      // Two-sided on purpose. Refusing to print would also be wrong: `log` is the
      // one command whose job is to show you a damaged ledger, and a fix that
      // silenced it would trade one broken diagnostic for another.
      assert.match(r.stdout + r.stderr, /CHAIN BROKEN/,
        "`stwin log` must still report the damage — it is the command for reading a broken ledger");
      assert.notEqual(r.status, 0,
        "`stwin log` printed CHAIN BROKEN and exited 0 — a verdict nothing acts on is decoration");
    } finally { s.cleanup(); }
  });

  test("a forged ledger is not extended", () => {
    const s = scaffold();
    try {
      mission(s);

      // Healthy: `cost` appends a BudgetConsumed. Establishes that this command
      // does write, so "the count did not move" below means refused rather than
      // "this command never appends anything".
      const before = events(s).length;
      const healthy = cli(s, ["cost", "--usd", "5"]);
      assert.equal(healthy.status, 0, `harness failure — cost on a healthy ledger: ${healthy.stderr}`);
      assert.equal(events(s).length, before + 1,
        "harness failure — `cost` must append on a healthy ledger, or this test cannot see a refusal");

      forgeBudget(s);
      const forgedCount = events(s).length;
      const forged = cli(s, ["cost", "--usd", "5"]);
      assert.equal(forged.status, FORGED,
        `cost on a forged ledger must exit ${FORGED}, got ${forged.status}`);
      assert.equal(events(s).length, forgedCount,
        "a forged ledger was extended — the next event chains from a hash the runtime knows is a lie");
    } finally { s.cleanup(); }
  });

  test("every command that reads the ledger refuses, not just the ones tested above", () => {
    const s = scaffold();
    try {
      mission(s);
      forgeBudget(s);

      // The point of putting the guard at the funnel: this list is not a list of
      // places that were patched, it is every command that opens a ledger. A new
      // command is closed the day it is written.
      const gated = ["status", "report", "brief", "decisions", "twin"];
      const survived = [];
      for (const c of gated) {
        const r = cli(s, [c]);
        if (r.status !== FORGED) survived.push(`${c} exited ${r.status}`);
      }
      assert.deepEqual(survived, [],
        `these commands acted on a ledger proved forged: ${survived.join(", ")}`);
    } finally { s.cleanup(); }
  });
});
