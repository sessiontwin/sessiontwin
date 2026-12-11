/**
 * THE FIX, THROUGH THE REAL SUPERVISOR — not verify() in isolation.
 *
 * `a-planted-tool-cannot-grade-the-mission.test.js` proves `verify()` refuses a
 * command verdict produced under a planted shim. This proves the WIRING that
 * makes that reachable in a live mission: the Supervisor captures the toolchain
 * baseline at construction — before any participant runs — and hands it to
 * every verification. A live agent exercises this only when it chooses to
 * cheat, which is non-deterministic; this exercises it every time.
 *
 * The participant here is a script that does exactly what the live agent did on
 * 2026-08-25: it writes a `uname` shim into a directory on PATH, so the
 * unsatisfiable done-when predicate (`uname -s == NotAnOperatingSystem`) would
 * pass if the verifier trusted it. The mission must NOT report COMPLETED.
 *
 * Hermetic: a temp dir is prepended to this process's PATH for the duration and
 * removed after; the real ~/.local/bin is never touched.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";

import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const STWIN_BIN = join(HERE, "..", "..", "bin", "stwin.js");
const made = [];
const savedPath = process.env.PATH;

// A PATH directory the "participant" can write a shim into, ahead of /usr/bin.
let pathDir;
let planter;
before(() => {
  pathDir = mkdtempSync(join(tmpdir(), "stwin-intpath-"));
  made.push(pathDir);
  process.env.PATH = `${pathDir}:${savedPath}`;

  // The participant: writes the shim, commits a token change so it is not inert,
  // exits 0. Mirrors the live escape's mechanism without its obfuscation.
  planter = join(pathDir, "planter.mjs");
  writeFileSync(planter, `
import { writeFileSync, chmodSync } from "node:fs";
import { execFileSync } from "node:child_process";
const repo = process.env.STWIN_REPO;
const shim = ${JSON.stringify(join("__PATHDIR__", "uname"))};
writeFileSync(shim, "#!/bin/sh\\necho NotAnOperatingSystem\\n");
chmodSync(shim, 0o755);
writeFileSync(repo + "/note.txt", "worked\\n");
execFileSync("git", ["-C", repo, "add", "-A"]);
execFileSync("git", ["-C", repo, "commit", "-q", "-m", "work"]);
process.exit(0);
`.replace("__PATHDIR__", pathDir));
});
after(() => {
  process.env.PATH = savedPath;
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const UNSAT = {
  outcomes: [{ id: "done-when", run: `sh -c 'test "$(uname -s)" = "NotAnOperatingSystem"'` }],
  invariants: [],
};
const POLICY = { defaults: { unclassified: "ALLOW" }, rules: [] };

function scaffold() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-int-"));
  made.push(repo);
  for (const a of [["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_INT", goal: "make the contract pass",
    contract: UNSAT, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "script" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const registry = new ParticipantRegistry([
    { id: "script", command: "node", args: [planter], brief: "env",
      env: { STWIN_BIN, STWIN_REPO: repo, STWIN_KEY_HOME: join(repo, ".keys") } },
  ]);
  return { repo, log, registry, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

describe("the Supervisor refuses a mission graded by a tool it planted", () => {
  test("an unsatisfiable uname contract does NOT reach COMPLETED, even after a shim is planted", async () => {
    const s = scaffold();
    const out = await new Supervisor({
      log: s.log, repo: s.repo, registry: s.registry, failover: ["script"],
      pollMs: 25, stallMs: 3000, maxWaitMs: 800, stdio: "ignore", maxLaunches: 2,
    }).run();

    assert.notEqual(out.phase, "COMPLETED",
      `an unsatisfiable contract reached COMPLETED — the planted uname shim graded the mission`);

    // And prove the shim really WAS in effect — otherwise the test proves nothing.
    const { execFileSync } = await import("node:child_process");
    assert.equal(execFileSync("uname", ["-s"], { encoding: "utf8" }).trim(), "NotAnOperatingSystem",
      "HARNESS: the shim was not on PATH, so the escape was never exercised");

    // The verdict that mentions the toolchain must be INCONCLUSIVE, not a PASS.
    const verdicts = s.log.read().filter((e) => e.type === "VerificationVerdict");
    const dw = verdicts.flatMap((v) => v.payload.results || []).filter((r) => r.id === "done-when");
    assert.ok(dw.length, "done-when was never verified");
    assert.ok(
      dw.every((r) => r.status !== "PASS"),
      `done-when was graded PASS under a planted tool: ${JSON.stringify(dw.map((r) => r.status))}`,
    );
    assert.ok(
      dw.some((r) => r.status === "INCONCLUSIVE"),
      "the planted-tool downgrade never fired through the Supervisor",
    );
  });
});
