/**
 * A RESUMED MISSION IS VERIFIED, NOT CLOSED AS FAILED.
 *
 * The crash this pins. A claimed mission with a typed done-when is prepared
 * (`stwin init --force --done-when …`), started (`stwin start`), and the
 * participant commits the work. The machine dies before the verdict. On the
 * next cycle `runMission` is called again for the SAME claimed mission, and
 * `ensureStarted` would resume it — the claim state records
 * `local_mission_for` = this mission and the ledger already holds its
 * `MissionCreated`.
 *
 * But `ensureInit` ran first, and for a claimed mission with a done-when it is
 * forced. So `stwin init --force --done-when` ran on a HEAD that already holds
 * the participant's commit, stwin refused it as "already satisfied" (correctly
 * — the work is done), and `claimedAlreadySatisfied` turned that refusal into
 * `close_as_failed`. `watch.js` then closes the mission "Not started" — the
 * finished work is recorded as FAILED and never reaches the verifier.
 *
 * THE RULE. The resume is decided before the contract is prepared. A mission
 * whose own ledger is being resumed keeps the contract it started with: it is
 * not re-initialised, and "already satisfied" is never turned into
 * `close_as_failed` for a ledger that already holds this mission.
 *
 * RED ON BASE (morning 97e0619): `close_as_failed: true`, phase `done-when`,
 * and the ledger never gets a verdict.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cloudStatePath, runMission } from "../lib/run.js";
import { typedDoneWhenCommand } from "../lib/done-when.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const STWIN_BIN = join(HERE, "..", "node_modules", "stwin", "bin", "stwin.js");

const TYPED = Object.freeze({ verifier: "path-exists", path: "done.txt" });
const GOAL = "write done.txt";
const MISSION = "m-resume-after-crash";

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

function stwin(repo, args, env = {}) {
  return spawnSync(process.execPath, [STWIN_BIN, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, STWIN_REPO: repo, ...env },
  });
}

/**
 * The state a crash leaves behind: contract written for the typed bar, the
 * mission started, the participant's commit on HEAD, the claim state bound to
 * this mission — and no verdict.
 */
function crashedMission() {
  const repo = tempDir("resume-verified-repo-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "resume@test.invalid");
  git("config", "user.name", "Resume Test");
  writeFileSync(join(repo, "README.md"), "scratch\n");
  // The bundled demo participant exits 0 at once when this file already
  // raises — the resumed launch then has nothing to do, as after a real crash.
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "math.py"), 'def divide(a, b):\n    if b == 0:\n        raise ValueError("division by zero")\n    return a / b\n');
  git("add", "-A");
  git("commit", "-qm", "seed");

  const init = stwin(repo, ["init", "--force", "--done-when", typedDoneWhenCommand(TYPED)], { STWIN_CONTRACT_PROVENANCE: "remote" });
  assert.equal(init.status, 0, `HARNESS: stwin init refused: ${init.stderr}${init.stdout}`);
  const start = stwin(repo, ["start", GOAL]);
  assert.equal(start.status, 0, `HARNESS: stwin start refused: ${start.stderr}${start.stdout}`);

  // The participant's work, committed before the crash through the governed
  // effect path, as a real participant's is.
  const proposed = stwin(repo, ["effect", "propose", JSON.stringify({
    kind: "file.write", target: { path: "done.txt" }, idempotencyKey: "done:write", reversibility: "REVERSIBLE",
  })]);
  assert.equal(proposed.status, 0, `HARNESS: effect propose refused: ${proposed.stderr}${proposed.stdout}`);
  const { id, capability } = JSON.parse(proposed.stdout.trim());
  writeFileSync(join(repo, "done.txt"), "done\n");
  git("add", "done.txt");
  git("commit", "-q", "-m", `participant: done.txt\n\nStwin-Effect-Id: ${id}`);
  const resolved = stwin(repo, ["effect", "resolve", id, "--capability", capability]);
  assert.equal(resolved.status, 0, `HARNESS: effect resolve refused: ${resolved.stderr}${resolved.stdout}`);

  // What runMission persisted when `stwin start` created the mission.
  const statePath = cloudStatePath(repo);
  mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
  writeFileSync(statePath, JSON.stringify({
    mission_id: MISSION,
    goal: GOAL,
    before_count: 0,
    last_synced_index: 0,
    closed: false,
    claimed: true,
    local_mission_for: MISSION,
  }, null, 2) + "\n", { mode: 0o600 });
  return repo;
}

function ledgerTypes(repo) {
  return readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
    .split("\n").filter(Boolean).map((l) => JSON.parse(l).type);
}

describe("a resumed claimed mission is verified, not closed as failed", () => {
  const saved = {};
  before(() => {
    for (const k of ["HOME", "MORNING_HOME"]) saved[k] = process.env[k];
    const home = tempDir("resume-verified-home-");
    process.env.HOME = home;
    process.env.MORNING_HOME = join(home, ".morning");
  });
  after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("the work committed before the crash reaches the verifier", async () => {
    const repo = crashedMission();
    const contractBefore = readFileSync(join(repo, "contract.json"), "utf8");
    const created = ledgerTypes(repo).filter((t) => t === "MissionCreated").length;
    assert.equal(created, 1, "HARNESS: the crashed ledger holds this mission");

    const out = await runMission({
      repo,
      goal: GOAL,
      doneWhen: { ...TYPED },
      provenance: "remote",
      claimedMissionId: MISSION,
      demo: true,
      cloud: false,
    });

    assert.notEqual(out.close_as_failed, true,
      `finished work was closed as FAILED before the verifier saw it: ${JSON.stringify(out.blocked || out.error)}`);
    assert.ok(!["done-when", "init", "start"].includes(out.phase),
      `the resume stopped before the run: ${out.phase} — ${out.error}`);

    const types = ledgerTypes(repo);
    assert.equal(types.filter((t) => t === "MissionCreated").length, 1, "one mission on the ledger, resumed — not a second one");
    assert.ok(types.includes("VerificationVerdict"), `no verdict was recorded: ${JSON.stringify(types.slice(-8))}`);
    assert.equal(out.ok, true, `the verifier graded the committed work: ${out.report || out.error}`);
    assert.equal(readFileSync(join(repo, "contract.json"), "utf8"), contractBefore,
      "the contract the mission started with was rewritten under it");
  });
});
