// A ledger in git is a ledger that will be cloned, go stale, and be believed.
//
// MEASURED 2026-08-19. An agent finishing a mission found `.stwin/events.jsonl`
// in the repository's git HISTORY, read it carefully, and used it to REJECT a
// true product requirement — the commit message it was following said "see
// mission ledger", and the ledger it found did not mention the requirement.
//
// The ledger it read was mission `mi_MSZQBAA3`. The live mission was
// `mi_MSZS3GUT`. A different mission's frozen state, recovered from history,
// carried enough authority to overturn a warning written by the previous shift
// — and the agent's reasoning was sound at every step. It was the evidence that
// was wrong.
//
// `stwin init` writes `.stwin/` into `.gitignore`, so the ordinary path is
// safe. But git does not stop tracking a file that was already tracked when the
// ignore rule arrived, and `git add -A` then keeps committing it forever.
//
// Rescued from 7220f92 (rescue/adversarial-passes-4-5), which wrote the check
// and never reached main. The last describe block is new: it drives the real
// `stwin status`, so a check that is computed and printed by nothing fails.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, cpSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { ran } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";
import { ledgerIsTracked, trackedLedgerWarning } from "../../src/log.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const git = (r, ...a) => execFileSync("git", a, { cwd: r, stdio: "pipe" });

// Against a snapshot, not the working tree: a mutation campaign restoring
// files mid-run must not change the binary under a test in flight.
const SNAPSHOT = scratch("stwin-tracked-snap-");
for (const d of ["bin", "src", "hooks"]) cpSync(join(ROOT, d), join(SNAPSHOT, d), { recursive: true });
cpSync(join(ROOT, "package.json"), join(SNAPSHOT, "package.json"));
const CLI = join(SNAPSHOT, "bin", "stwin.js");

function repoWithLedger({ track }) {
  const dir = scratch("stwin-tracked-");
  mkdirSync(join(dir, ".stwin"), { recursive: true });
  writeFileSync(join(dir, ".stwin", "events.jsonl"), '{"seq":1,"type":"MissionCreated"}\n');
  writeFileSync(join(dir, "a.txt"), "x\n");
  git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  if (track) {
    git(dir, "add", "-A");                       // the one `git add -A` before init ever ran
  } else {
    writeFileSync(join(dir, ".gitignore"), ".stwin/\n");
    git(dir, "add", "a.txt", ".gitignore");
  }
  git(dir, "commit", "-qm", "c");
  return dir;
}

/** A real mission, started through the real CLI. */
function startedMission() {
  const repo = scratch("stwin-tracked-cli-");
  const keyHome = scratch("stwin-tracked-keys-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "work.txt"), "seed\n");
  writeFileSync(join(repo, ".gitignore"), ".stwin/\n");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }], maxRepairs: 1,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "init");
  const s = { repo, keyHome };
  const start = cli(s, ["start", "a mission whose ledger may leak"]);
  assert.equal(start.status, 0, `harness failure — the mission did not start: ${start.stderr}`);
  return s;
}

function cli(s, args) {
  return ran("node", [CLI, ...args], {
    cwd: s.repo, env: { ...process.env, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome, NO_COLOR: "1" },
  }, `stwin ${args.join(" ")}`);
}

describe("a tracked ledger becomes somebody else's evidence", () => {
  test("the ordinary path — gitignored — is not flagged", () => {
    assert.equal(ledgerIsTracked(repoWithLedger({ track: false })), false);
  });

  test("THE MEASURED FAILURE: a committed ledger is detected", () => {
    assert.equal(ledgerIsTracked(repoWithLedger({ track: true })), true);
  });

  test("a directory that is not a git repository is not an error", () => {
    // Unknown is reported as false, never as a throw.
    assert.equal(ledgerIsTracked(scratch("stwin-nogit-")), false);
  });

  test("the warning names the exact command that fixes it", () => {
    const w = trackedLedgerWarning();
    assert.match(w, /git rm .*--cached/, "a warning that does not name the way out is a dead end");
    assert.match(w, /\.stwin/);
  });
});

describe("the founder sees it where the user looks: `stwin status`", () => {
  test("an untracked ledger prints no warning", () => {
    const s = startedMission();
    const st = cli(s, ["status"]);
    assert.equal(st.status, 0, `harness failure — status: ${st.stderr}`);
    assert.doesNotMatch(st.stdout, /TRACKED IN GIT/);
  });

  test("a ledger forced into a commit is named on the status screen, with the way out", () => {
    const s = startedMission();
    git(s.repo, "add", "-f", ".stwin/events.jsonl");
    git(s.repo, "commit", "-q", "-m", "see mission ledger");
    assert.equal(ledgerIsTracked(s.repo), true, "harness failure — the ledger did not get committed");
    const st = cli(s, ["status"]);
    assert.equal(st.status, 0, `harness failure — status: ${st.stderr}`);
    assert.match(st.stdout, /ledger is TRACKED IN GIT/,
      "the check existed and nothing printed it — the founder never learns their ledger ships with every clone");
    assert.match(st.stdout, /git rm -r --cached \.stwin/);
  });
});
