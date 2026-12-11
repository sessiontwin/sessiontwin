// 14-a — a refused `stwin start` wrote the mission first, and bricked the repo.
//
// Open since the 2026-07 audit (`FINDINGS.md`, row `14-a`), re-confirmed by the
// 2026-08-03 QA pass, and reached the way a real operator reaches it: one typo.
//
//     $ stwin start "g" --budget-usd abc
//     ✗ mission cannot be planned — budget-declared          exit 1
//     $ stwin start "g" --budget-usd 200
//     ✗ a mission already exists here — `stwin status` or delete .stwin
//
// `MissionCreated` is on the ledger before `DRAFT → PLANNED` is attempted, so a
// refusal at the guard leaves a mission that can never be worked on and blocks
// every later start. `bin/stwin.js` says, twelve lines above the refusal:
// *"Everything that could refuse has refused. Only now does anything exist on
// disk"* — true of the two refusals above it and false of the one below.
//
// It is also the last remaining way to lock an agent out of a repository. With
// a hook installed, a DRAFT mission refuses every Bash, Write and Edit call
// (B1), and the instruction the refusal now prints — delete .stwin and start
// again — is itself a Bash call the hook refuses. The mission is unreachable
// from inside, so this is not only a stuck repository, it is a stuck session.
//
// THREE-CASE OBSERVABLE — the value is `existsSync(.stwin)` after the command:
//   healthy   a start that succeeds   -> .stwin exists, mission is EXECUTING
//   refused   a start that is refused -> .stwin ABSENT, and the next start works
//   crashed   the CLI never ran       -> asserted separately as a harness failure
// Before this fix the refused case left .stwin present and the retry refused.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, existsSync, mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

function repo(prefix, { contract, policy } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const g = (...a) => spawnSync("git", a, { cwd: dir, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  writeFileSync(join(dir, "f.txt"), "x");
  writeFileSync(join(dir, "contract.json"), JSON.stringify(contract || {
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt" }], independence: "required", maxRepairs: 3,
  }));
  writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify(policy || {
    defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [],
  }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = scrubbedStwinEnv();
  env.STWIN_REPO = dir;
  return {
    dir, env,
    cli: (...args) => spawnSync("node", [CLI, ...args], { cwd: dir, encoding: "utf8", env }),
    stwinDir: () => join(dir, ".stwin"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("a refused start leaves nothing behind", () => {
  test("healthy: a start that succeeds does create the mission", () => {
    const m = repo("stwin-14a-ok-");
    try {
      const r = m.cli("start", "make done.txt");
      assert.equal(r.status, 0, `harness failure — the good start failed: ${plain(r.stderr)}`);
      assert.ok(existsSync(m.stwinDir()), "a successful start must leave a mission");
      assert.match(plain(m.cli("status").stdout), /EXECUTING/);
    } finally { m.cleanup(); }
  });

  test("refused at the planning guard: no mission is left, and the retry works", () => {
    const m = repo("stwin-14a-budget-");
    try {
      const bad = m.cli("start", "make done.txt", "--budget-usd", "abc");
      assert.notEqual(bad.status, 0, "harness failure — the malformed budget was supposed to refuse");
      assert.match(plain(bad.stderr), /cannot be planned/, "harness failure — this is not the planning path");

      assert.equal(existsSync(m.stwinDir()), false,
        "a refusal that has already written the mission bricks the repository (14-a)");

      const good = m.cli("start", "make done.txt", "--budget-usd", "200");
      assert.equal(good.status, 0,
        `the repository must still be usable after a refused start: ${plain(good.stderr)}`);
      assert.match(plain(m.cli("status").stdout), /EXECUTING/);
    } finally { m.cleanup(); }
  });

  test("refused at the contract guard: same rule, a different guard", () => {
    // Not the same input wearing a different hat: this refusal comes from
    // `contract-executable`, so it proves the rollback belongs to the refusal
    // path and not to one flag.
    const m = repo("stwin-14a-contract-", {
      contract: { version: 1, constraints: [], invariants: [],
        outcomes: [{ id: "ok", assert: "something the engine cannot run" }],
        independence: "required", maxRepairs: 3 },
    });
    try {
      const bad = m.cli("start", "make done.txt");
      assert.notEqual(bad.status, 0, "harness failure — an unexecutable predicate was supposed to refuse");
      assert.equal(existsSync(m.stwinDir()), false, "no mission may survive a refusal");
      const good = m.cli("status");
      assert.notEqual(good.status, 0, "…and `status` agrees there is nothing here");
      assert.match(plain(good.stderr), /stwin start/, "naming the way out, as every refusal must");
    } finally { m.cleanup(); }
  });

  test("a mission that DOES exist is still protected from a second start", () => {
    // The rollback must not become a way to overwrite a live mission. This is
    // the control that keeps the fix from being a bigger hole than the bug.
    const m = repo("stwin-14a-guard-");
    try {
      assert.equal(m.cli("start", "make done.txt").status, 0, "harness failure — first start");
      const second = m.cli("start", "something else");
      assert.notEqual(second.status, 0, "a second start must be refused");
      assert.match(plain(second.stderr), /already exists/);
      assert.ok(existsSync(m.stwinDir()), "and the live mission must still be there");
      assert.match(plain(m.cli("status").stdout), /EXECUTING/, "…and still be the one that was running");
    } finally { m.cleanup(); }
  });

  test("a refused start does not delete an installed hooks directory", () => {
    // `createdHome` is the whole safety of the rollback, and the first version
    // of this file did not exercise it: the only "pre-existing .stwin" case it
    // had was a live mission, which `stwin start` refuses BEFORE the rollback is
    // ever registered — so removing the condition changed nothing and the
    // mutation run reported NOT CAUGHT.
    //
    // This is the reachable case, and it is not exotic: `stwin hooks install`
    // creates `.stwin/hooks/` with no mission in it. That is the normal state of
    // a governed repository between missions. Without `createdHome`, one typo in
    // a budget flag would take the hooks with it — turning a refused start into
    // an ungoverned repository, which is the single failure this runtime exists
    // to prevent.
    const m = repo("stwin-14a-hooks-");
    try {
      const install = m.cli("hooks", "install", "--claude");
      assert.equal(install.status, 0, `harness failure — hooks install: ${plain(install.stderr)}`);
      assert.ok(existsSync(join(m.stwinDir(), "hooks", "pre-tool.mjs")),
        "harness failure — the hooks were not installed, so this proves nothing");

      const bad = m.cli("start", "make done.txt", "--budget-usd", "abc");
      assert.notEqual(bad.status, 0, "harness failure — expected a refusal");

      assert.ok(existsSync(join(m.stwinDir(), "hooks", "pre-tool.mjs")),
        "a refused start may not disarm the repository's governance");
      assert.ok(existsSync(join(m.dir, ".claude", "settings.json")),
        "…and the routing that points at it must survive too");
    } finally { m.cleanup(); }
  });

  test("a pre-existing .stwin that the command did not create is never removed", () => {
    // If `stwin start` refuses for a reason unrelated to the mission it was
    // about to create, it must not delete a directory it found. Constructed by
    // leaving a foreign file in .stwin and taking the refusal path.
    const m = repo("stwin-14a-foreign-");
    try {
      assert.equal(m.cli("start", "make done.txt").status, 0, "harness failure — first start");
      writeFileSync(join(m.stwinDir(), "operator-note.txt"), "keep me");
      const bad = m.cli("start", "another", "--budget-usd", "abc");
      assert.notEqual(bad.status, 0, "harness failure — expected a refusal");
      assert.ok(existsSync(join(m.stwinDir(), "operator-note.txt")),
        "a rollback may only remove what this command created");
      assert.ok(readdirSync(m.stwinDir()).includes("events.jsonl"),
        "and the existing mission's ledger must survive");
    } finally { m.cleanup(); }
  });
});
