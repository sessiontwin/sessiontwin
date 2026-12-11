// A stall or timeout kill reaches the participant's whole process tree.
//
// Found by audit. `launch()` spawned the participant in the supervisor's own
// process group and the stop path called `child.kill("SIGKILL")` on the one pid
// it had spawned, then confirmed the kill by that pid's `exit`. Everything the
// participant had started — a tool subprocess, a `sh -c 'build; next'` step, a
// backgrounded writer — was reparented to pid 1 and kept running, while the
// ledger recorded `{signal: "SIGKILL", kill_refused: null}`: a confirmed kill.
// Measured: participant `sh -c 'sleep 37.25; true'`, stallMs 800, and the
// `sleep` was still alive under pid 1 after runOnce returned.
//
// The distinguishing observable is the GRANDCHILD's liveness after the runtime
// says it killed the launch. The participant writes its grandchild's pid to a
// file, so this test asks about that one pid and never searches the process
// table by name (CLAUDE.md rule 8: kill your own child by pid).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Alive, and not a zombie. A grandchild orphaned to a pid 1 that does not reap
 * stays a zombie after it is killed, and signal 0 still answers for it; on
 * Linux the state letter in /proc says which.
 */
function alive(pid) {
  try { process.kill(pid, 0); } catch (err) { return err.code === "EPERM"; }
  if (process.platform !== "linux") return true;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z";
  } catch { return false; }
}

/** A real git repo with a real mission in EXECUTING, and a participant whose
 *  shell starts a grandchild and records its pid. */
function scaffold() {
  const repo = scratch("stwin-tree-kill-");
  const home = scratch("stwin-tree-kill-home-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"), { home });
  log.append("MissionCreated", {
    id: "mi_TREE", goal: "g",
    contract: { outcomes: [{ id: "a", run: "true" }], invariants: [], maxRepairs: 1 },
    policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
    budget: declareBudget({ usd: 5, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "tree", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "tree" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const pidFile = join(scratch("stwin-tree-kill-pid-"), "grandchild.pid");
  // The grandchild is a foreground child of the shell, exactly the shape of an
  // adapter's `sh -c 'long-command; next'`: killing the shell alone orphans it.
  const registry = new ParticipantRegistry([{
    id: "tree", command: "sh",
    args: ["-c", `sleep 30 & echo $! > '${pidFile}'; wait $!; true`],
    brief: "env", env: { HOME: home },
  }]);
  return { repo, log, registry, pidFile };
}

async function grandchildPid(pidFile) {
  for (let i = 0; i < 200 && !existsSync(pidFile); i++) await sleep(25);
  assert.ok(existsSync(pidFile), "harness failure — the participant never started its grandchild");
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  assert.ok(Number.isInteger(pid) && pid > 0, `harness failure — no grandchild pid in ${pidFile}`);
  assert.ok(alive(pid), "harness failure — the grandchild was not running before the kill");
  return pid;
}

describe("a kill reaches the participant's tree, not only the pid it spawned", () => {
  test("a stall kill leaves no grandchild running, and only then is it recorded as a kill", async () => {
    const s = scaffold();
    const sup = new Supervisor({
      log: s.log, repo: s.repo, registry: s.registry, failover: ["tree"],
      pollMs: 25, stallMs: 800, stdio: "ignore",
    });
    sup.fencingToken = 1;
    let pid = null;
    try {
      const running = sup.runOnce(s.registry.get("tree"));
      pid = await grandchildPid(s.pidFile);
      const r = await running;

      assert.equal(r.reason, "stall", `harness failure — the launch ended by ${r.reason}, not the stall ceiling`);
      assert.equal(r.signal, "SIGKILL");
      assert.equal(r.kill_refused ?? null, null, `the kill was recorded as refused: ${r.kill_refused}`);
      assert.equal(alive(pid), false,
        `the ledger recorded a confirmed kill while the participant's grandchild (pid ${pid}) was still running`);
    } finally {
      if (pid && alive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
    }
  });

  test("Supervisor.stop() — what Ctrl-C calls — reaches the tree too", async () => {
    const s = scaffold();
    const sup = new Supervisor({
      log: s.log, repo: s.repo, registry: s.registry, failover: ["tree"],
      pollMs: 25, stallMs: 600_000, stdio: "ignore",
    });
    sup.fencingToken = 1;
    let pid = null;
    try {
      const running = sup.runOnce(s.registry.get("tree"));
      pid = await grandchildPid(s.pidFile);
      const stopped = sup.stop();
      assert.equal(stopped.killed, true, `stop() did not kill: ${JSON.stringify(stopped)}`);
      await running;
      for (let i = 0; i < 80 && alive(pid); i++) await sleep(25);
      assert.equal(alive(pid), false, `stop() killed the participant and left its grandchild (pid ${pid}) running`);
    } finally {
      if (pid && alive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
    }
  });
});
