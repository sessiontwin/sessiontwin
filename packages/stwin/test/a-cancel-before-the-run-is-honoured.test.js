/**
 * A CANCEL TYPED BEFORE THE RUN IS HONOURED BY THE RUN.
 *
 * `stwin cancel` promises: "a running supervisor stops at its next poll; one
 * that is not running stops at its next start." The first act of `stwin run`
 * was `clearCancel(REPO)` — unconditionally — so the next start deleted the
 * request it had been promised to honour and launched the participant anyway.
 *
 * The clear exists for a real reason (test/attack/a-launch-that-must-stop-stops
 * .test.js: "stop now" must not become "never run again"), so the fix is not to
 * remove it but to make it clear only what is STALE: a request older than the
 * ledger's last run boundary has already been answered. A newer one reaches the
 * supervisor's existing cancel branch — MissionCancelled, ABANDONED, nothing
 * launched.
 *
 * Asserted through the real CLI, a temp repository and a temp HOME. The
 * participant is a script that leaves a marker OUTSIDE the repository, so
 * "launched" is a file on disk rather than a line someone printed.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

function executingMission(prefix) {
  const dir = scratch(prefix);
  const home = scratch(prefix + "home-");
  const out = scratch(prefix + "out-");
  const marker = join(out, "participant-ran");
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
  };
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3,
  }));
  writeFileSync(join(dir, "stwin.policy.json"),
    JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
  // The participant: proves it ran by leaving a file outside the repository,
  // then exits having done no work.
  writeFileSync(join(dir, "p.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran\\n");\n`);
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const env = scrubbedStwinEnv({
    HOME: home, STWIN_REPO: dir, MORNING_HOME: join(home, ".morning"),
  });
  const cli = (...args) => spawnSync("node", [CLI, ...args],
    { cwd: dir, encoding: "utf8", env, timeout: 120000, stdio: ["ignore", "pipe", "pipe"] });
  const started = cli("start", "make done.txt", "--budget-wall", "8h");
  assert.equal(started.status, 0, `harness failure — stwin start: ${plain(started.stderr)}`);
  assert.match(plain(cli("status").stdout), /EXECUTING/, "harness failure — the mission is not EXECUTING");

  return {
    dir, marker, cli,
    run: () => cli("run", "--failover", "script", "--script", join(dir, "p.mjs"), "--max-launches", "1"),
    events: () => readFileSync(join(dir, ".stwin", "events.jsonl"), "utf8")
      .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
  };
}

describe("a cancel before the run is honoured", () => {
  test("`stwin cancel` with no supervisor alive stops the next `stwin run` before it launches", () => {
    const m = executingMission("stwin-cancel-first-");
    const c = m.cli("cancel", "--reason", "x");
    assert.equal(c.status, 0, `harness failure — stwin cancel: ${plain(c.stderr)}`);
    assert.match(plain(c.stdout), /one that is not running stops at its next start/,
      "harness failure — this is not the promise under test");

    const r = m.run();
    const out = plain(r.stdout) + plain(r.stderr);
    assert.ok(!existsSync(m.marker), `the run launched the participant although a cancel was pending:\n${out}`);
    const cancelled = m.events().filter((e) => e.type === "MissionCancelled");
    assert.equal(cancelled.length, 1, `expected exactly one MissionCancelled, found ${cancelled.length}:\n${out}`);
    assert.equal(cancelled[0].payload.reason, "x", "the cancellation recorded a reason the operator did not give");
    assert.equal(m.events().filter((e) => e.type === "SupervisorDecision" && e.payload.action === "launch").length, 0,
      "a launch was recorded for a cancelled mission");
    assert.match(plain(m.cli("status").stdout), /ABANDONED/, "a cancelled mission did not end ABANDONED");
  });

  test("CONTROL: a cancel older than the mission is stale — it is cleared and the run launches", () => {
    const m = executingMission("stwin-cancel-stale-");
    // Written by hand with an `at` from before this mission existed: a request
    // that was answered (or addressed to something else) long ago.
    writeFileSync(join(m.dir, ".stwin", "cancel.json"),
      JSON.stringify({ at: "2000-01-01T00:00:00.000Z", reason: "an old stop", by: "operator" }));
    const r = m.run();
    const out = plain(r.stdout) + plain(r.stderr);
    assert.ok(existsSync(m.marker), `a stale cancel stopped a new run:\n${out}`);
    assert.equal(m.events().filter((e) => e.type === "MissionCancelled").length, 0,
      "a stale cancel was recorded as a cancellation of this mission");
    assert.ok(!existsSync(join(m.dir, ".stwin", "cancel.json")), "the stale cancel was left in place");
  });

  test("CONTROL: `stwin cancel --clear` still clears unconditionally", () => {
    const m = executingMission("stwin-cancel-clear-");
    assert.equal(m.cli("cancel", "--reason", "x").status, 0);
    const cl = m.cli("cancel", "--clear");
    assert.equal(cl.status, 0, `stwin cancel --clear failed: ${plain(cl.stderr)}`);
    assert.ok(!existsSync(join(m.dir, ".stwin", "cancel.json")), "--clear left the cancel in place");
    const r = m.run();
    assert.ok(existsSync(m.marker), `a cleared cancel still stopped the run:\n${plain(r.stdout)}${plain(r.stderr)}`);
  });
});
