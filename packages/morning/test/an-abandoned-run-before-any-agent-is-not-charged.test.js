// An abandoned run before any agent started is not charged.
//
// `morning run` charges the free meter (recordRun) and then hands the mission
// to stwin. Two ways a run ended with nothing having run and the run still
// spent, both measured on main 2026-10-08:
//
//   1. Isolation required, no isolated user (STWIN_PARTICIPANT_SAME_UID=1 and
//      no STWIN_ALLOW_SAME_UID_PARTICIPANT). `morning watch` refuses such a
//      machine before claiming anything (doctor's "Participant isolation"
//      row); `morning run` never asked. It charged, wrote contract.json, the
//      policy, the hooks and a local mission, and stwin skipped every
//      participant: "✗ ABANDONED — no participant could be handed the
//      mission". state.json: {"2026-10": 1}.
//   2. The run gets past every check and stwin still abandons the mission with
//      zero launches — here the tool's binary is gone by the time stwin looks
//      for it. runMission reports that as phase FAILED, which is not one of
//      the pre-launch phases bin/morning.js refunds. state.json: 1.
//
// SINCE stwin 83046da (D11, "a precondition refusal is not terminal",
// spec/decisions/B3.json) case 2 no longer ABANDONS. Every participant is
// still skipped for a named reason and nothing launches, but stwin records a
// `refuse-precondition` SupervisorDecision, leaves the mission EXECUTING,
// prints "refused before any launch — no participant could be handed the
// mission" and exits 12. Measured 2026-10-24: with morning's 2026-10-11
// runtime case 2 passed 5 of 5 runs; with stwin bf0809d re-vendored it failed
// on its ABANDONED premise, and the run was CHARGED (state.json: 1), because
// the refund only read a terminal ABANDONED. Case 2 now pins the D11 shape
// (premise on the refusal line AND on the ledger's last decision), and the
// refund reads either shape. The ABANDONED shape stays covered by 4a: stwin
// still abandons with zero launches on a comprehension-gate failure or an
// empty skip list.
//
// A stranger on the free tier has three runs a month. Losing them to attempts
// nothing ran is a cost at the paying moment.
//
// The control (3) keeps the refund honest: a run whose participant did launch
// stays charged.
//
// The guard (4) keeps the refund to this invocation's own mission. A ledger
// that still ends on an EARLIER mission — ABANDONED, nothing launched — is not
// this run's evidence, and refunding off it would hand back a run for a
// mission that ended before this one began. Today's runMission archives a
// terminal ledger before it starts a new mission, so no real run reaches that
// state; case 4 swaps runMission, for bin/morning.js only, through a
// module-resolve hook, so the refund rule itself is what is measured. Its twin
// (4a) is the same harness with the swapped runMission appending a NEW
// abandoned mission — refunded — so a "charged" in (4b) cannot be the harness
// failing to reach the refund at all. 4c/4d are the same pair for the D11
// shape: an EARLIER mission left EXECUTING by a refuse-precondition is not
// this run's evidence (charged); a NEW one is (refunded).
//
// HOW THIS STAYS OFF THE REAL MACHINE (PROMPT.md §3)
//   · HOME and MORNING_HOME are temp dirs; MORNING_CREDENTIAL_STORE=file;
//     --no-cloud; the env is built from nothing, not inherited.
//   · The fake `claude` is first on PATH. morning's child PATH also appends
//     dirname(process.execPath) (lib/which.js searchDirs), and nvm's bin dir
//     beside the real node holds a real `claude`; while the fake exists it is
//     found first. Case 2 is the one case where the fake is gone by the time
//     stwin looks, so case 2 alone runs a CLONE of node in a temp dir — a new
//     file, so dirname(execPath) holds node and nothing else.
//   · Never a HARD LINK to the shared node binary. A link or an unlink changes
//     that inode's ctime, and macOS then re-validates the binary's signature
//     on the next exec of every process that runs it. Measured 2026-10-09 on a
//     private clone: 8 concurrent `node -e 0` took 0.02s each while cached,
//     and 0.77–1.94s, serialised, right after an unlink. Under `npm test` that
//     is every parallel suite's node at once, and any worker on the machine.
//   · STWIN_PARTICIPANT_SAME_UID=1 in every case, so stwin never runs its
//     `sudo -n -u stwin-agent` auto-detect.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import {
  mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync, copyFileSync, constants,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "..", "bin", "morning.js");
const RUN_JS = join(HERE, "..", "lib", "run.js");
let w;

before(() => {
  w = mkdtempSync(join(tmpdir(), "morning-abandoned-"));
});

after(() => rmSync(w, { recursive: true, force: true }));

/** A node whose directory holds nothing else: a clone (a new inode), never a link. */
function isolatedNode() {
  const dir = join(w, "node");
  const node = join(dir, "node");
  if (existsSync(node)) return node;
  mkdirSync(dir, { recursive: true });
  // FICLONE: a copy-on-write clone where the volume can, a plain copy where not.
  copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE);
  chmodSync(node, 0o755);
  return node;
}

/** A fresh machine: its own HOME, MORNING_HOME, PATH dir and git repo. */
function machine(name, claudeScript) {
  const m = join(w, name);
  for (const d of ["home", "morning-home", "bin", "repo"]) mkdirSync(join(m, d), { recursive: true });
  writeFileSync(join(m, "bin", "claude"), claudeScript);
  chmodSync(join(m, "bin", "claude"), 0o755);
  execFileSync("git", ["init", "-q", join(m, "repo")]);
  return m;
}

function morningRun(m, extraEnv, { node = process.execPath, nodeArgs = [] } = {}) {
  return spawnSync(node, [
    ...nodeArgs, BIN, "run", "fix it", "--repo", join(m, "repo"),
    "--executor", "cli://claude-code", "--done-when", "true", "--no-cloud",
  ], {
    encoding: "utf8",
    timeout: 120_000,
    env: {
      HOME: join(m, "home"),
      MORNING_HOME: join(m, "morning-home"),
      MORNING_CREDENTIAL_STORE: "file",
      PATH: `${join(m, "bin")}:/usr/bin:/bin`,
      STWIN_PARTICIPANT_SAME_UID: "1",
      ...extraEnv,
    },
  });
}

function runsThisMonth(m) {
  const p = join(m, "morning-home", "state.json");
  if (!existsSync(p)) return 0;
  const runs = JSON.parse(readFileSync(p, "utf8")).runs || {};
  return Object.values(runs).reduce((a, b) => a + b, 0);
}

function ledgerPath(m) {
  return join(m, "repo", ".stwin", "events.jsonl");
}

/** Launch records in the repo's ledger — the premise each case stands on. */
function launches(m) {
  const p = ledgerPath(m);
  if (!existsSync(p)) return 0;
  return readFileSync(p, "utf8").split("\n").filter((l) => l.includes('"type":"ParticipantLaunchResult"')).length;
}

const STAYS = "#!/bin/sh\necho 'claude-fake 1.0'\nexit 0\n";
// Answers morning's `--version` probe, then is gone before stwin looks for it.
const VANISHES = "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'claude-fake 1.0'; rm -f \"$0\"; fi\nexit 0\n";

test("isolation required with no isolated user: refused before the meter, nothing written, 0 runs", () => {
  const m = machine("isolation", STAYS);
  const r = morningRun(m, {});
  assert.notEqual(r.status, 0, `the run was not refused:\n${r.stdout}\n${r.stderr}`);
  assert.equal(runsThisMonth(m), 0, `free runs spent by a run that could not start: ${runsThisMonth(m)}\n${r.stderr}`);
  // Refused by the isolation check, in doctor's words with doctor's remedy —
  // not some other stop that happens to cost nothing.
  assert.match(r.stderr, /Participant isolation:/, r.stderr);
  assert.match(r.stderr, /STWIN_ALLOW_SAME_UID_PARTICIPANT=1/, r.stderr);
  assert.match(r.stderr, /not charged/, r.stderr);
  // The remedy names the command the user ran, not the one doctor gates.
  assert.match(r.stderr, /for `morning run`/, r.stderr);
  assert.doesNotMatch(r.stderr, /for `morning watch`/, r.stderr);
  // Refused before runMission: the repo is exactly as the user left it.
  assert.equal(existsSync(join(m, "repo", ".stwin")), false, "a local mission was started for a run that could not start");
  assert.equal(existsSync(join(m, "repo", "contract.json")), false, "contract.json was written for a run that could not start");
});

/** The `action` of every SupervisorDecision in the repo's ledger, in order. */
function decisions(m) {
  const p = ledgerPath(m);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .filter((e) => e.type === "SupervisorDecision").map((e) => e.payload?.action);
}

test("a mission stwin refuses with zero launches is refunded", () => {
  const m = machine("vanished", VANISHES);
  const r = morningRun(m, { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" }, { node: isolatedNode() });
  // Premise: it got past every gate, was charged, and stwin handed it to no
  // one — refused before any launch (D11), not abandoned.
  assert.match(r.stdout, /◆ Morning run/, `the run never started — the premise:\n${r.stderr}`);
  assert.match(`${r.stdout}\n${r.stderr}`, /refused before any launch — no participant could be handed the mission/, `${r.stdout}\n${r.stderr}`);
  const acts = decisions(m);
  assert.equal(acts.at(-1), "refuse-precondition", `premise: the ledger's last decision is stwin's precondition refusal: ${JSON.stringify(acts)}`);
  assert.ok(!acts.includes("abandon"), `premise: the mission was not abandoned: ${JSON.stringify(acts)}`);
  assert.equal(launches(m), 0, "premise: no participant launched");
  assert.notEqual(r.status, 0);
  assert.equal(runsThisMonth(m), 0, `a run nothing ran was charged: ${runsThisMonth(m)}`);
  assert.match(r.stderr, /not charged — nothing ran/, r.stderr);
});

test("control: a run whose participant launched stays charged", () => {
  const m = machine("launched", STAYS);
  const r = morningRun(m, { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" });
  assert.match(r.stdout, /◆ Morning run/, `the run never started — the premise:\n${r.stderr}`);
  assert.ok(launches(m) >= 1, `premise: the participant launched\n${r.stdout}\n${r.stderr}`);
  assert.equal(runsThisMonth(m), 1, `a run that launched an agent was ${runsThisMonth(m) === 0 ? "refunded" : "charged twice"}`);
  assert.doesNotMatch(r.stderr, /not charged/, r.stderr);
});

/**
 * bin/morning.js with its runMission swapped. The hook redirects lib/run.js
 * only when bin/morning.js is the importer; the stub re-exports everything
 * else from the real module, so every other gate `run` passes is the real one.
 * The stub writes no stwin: it appends to the ledger only when STUB_APPEND
 * says so, then reports what runMission reports after an abandoned mission —
 * phase FAILED.
 */
function swappedRunMission() {
  const dir = join(w, "swap");
  if (existsSync(join(dir, "register.mjs"))) return pathToFileURL(join(dir, "register.mjs")).href;
  mkdirSync(dir, { recursive: true });
  const real = pathToFileURL(RUN_JS).href;
  const stub = pathToFileURL(join(dir, "run-stub.mjs")).href;
  const bin = pathToFileURL(BIN).href;
  writeFileSync(join(dir, "run-stub.mjs"), `
import { appendFileSync } from "node:fs";
import { join } from "node:path";
export * from ${JSON.stringify(real)};
export async function runMission({ repo }) {
  process.stderr.write("stub runMission\\n");
  if (process.env.STUB_APPEND) appendFileSync(join(repo, ".stwin", "events.jsonl"), process.env.STUB_APPEND);
  return { ok: false, phase: "FAILED", exit: 1, mission_id: null };
}
`);
  writeFileSync(join(dir, "hooks.mjs"), `
export async function resolve(specifier, context, next) {
  const r = await next(specifier, context);
  if (r.url === ${JSON.stringify(real)} && context.parentURL === ${JSON.stringify(bin)}) {
    return { url: ${JSON.stringify(stub)}, shortCircuit: true };
  }
  return r;
}
`);
  writeFileSync(join(dir, "register.mjs"), `
import { register } from "node:module";
register(${JSON.stringify(pathToFileURL(join(dir, "hooks.mjs")).href)});
`);
  return pathToFileURL(join(dir, "register.mjs")).href;
}

/** A ledger whose last mission is `id`, ended ABANDONED with nothing launched. */
function abandonedMission(id) {
  return [
    { type: "MissionCreated", payload: { id, goal: "an earlier mission" } },
    { type: "MissionPhaseChanged", payload: { from: "DRAFT", to: "ABANDONED" } },
  ].map((e) => JSON.stringify(e) + "\n").join("");
}

/**
 * A ledger whose last mission is `id`, left EXECUTING by stwin's D11
 * precondition refusal: every participant skipped, nothing launched.
 */
function refusedMission(id) {
  return [
    { type: "MissionCreated", payload: { id, goal: "an earlier mission" } },
    { type: "MissionPhaseChanged", payload: { from: "DRAFT", to: "PLANNED" } },
    { type: "MissionPhaseChanged", payload: { from: "PLANNED", to: "EXECUTING" } },
    { type: "SupervisorDecision", payload: { action: "skip-participant", reason: "claude is not on PATH", participant: "claude-code" } },
    { type: "SupervisorDecision", payload: { action: "refuse-precondition", reason: "no participant could be handed the mission: claude-code: claude is not on PATH" } },
  ].map((e) => JSON.stringify(e) + "\n").join("");
}

function seededMachine(name, ledger = abandonedMission("m-earlier")) {
  const m = machine(name, STAYS);
  mkdirSync(join(m, "repo", ".stwin"), { recursive: true });
  writeFileSync(ledgerPath(m), ledger);
  return m;
}

test("4a — harness: a NEW mission abandoned with nothing launched is refunded", () => {
  const m = seededMachine("swap-new");
  const r = morningRun(
    m,
    { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STUB_APPEND: abandonedMission("m-this-run") },
    { nodeArgs: ["--import", swappedRunMission()] },
  );
  assert.match(r.stderr, /stub runMission/, `premise: the swapped runMission ran\n${r.stdout}\n${r.stderr}`);
  assert.notEqual(r.status, 0);
  assert.equal(runsThisMonth(m), 0, `this run's own abandoned mission was charged:\n${r.stderr}`);
  assert.match(r.stderr, /not charged — nothing ran/, r.stderr);
});

test("4b — a ledger still ending on an EARLIER abandoned mission refunds nothing", () => {
  const m = seededMachine("swap-earlier");
  const r = morningRun(
    m,
    { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" },
    { nodeArgs: ["--import", swappedRunMission()] },
  );
  assert.match(r.stderr, /stub runMission/, `premise: the swapped runMission ran\n${r.stdout}\n${r.stderr}`);
  assert.equal(readFileSync(ledgerPath(m), "utf8"), abandonedMission("m-earlier"), "premise: the ledger still ends on the earlier mission");
  assert.notEqual(r.status, 0);
  assert.equal(runsThisMonth(m), 1, `refunded off a mission this run did not create:\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /not charged/, r.stderr);
});

test("4c — a ledger still ending on an EARLIER mission refused before any launch refunds nothing", () => {
  const m = seededMachine("swap-earlier-refused", refusedMission("m-earlier"));
  const r = morningRun(
    m,
    { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" },
    { nodeArgs: ["--import", swappedRunMission()] },
  );
  assert.match(r.stderr, /stub runMission/, `premise: the swapped runMission ran\n${r.stdout}\n${r.stderr}`);
  assert.equal(readFileSync(ledgerPath(m), "utf8"), refusedMission("m-earlier"), "premise: the ledger still ends on the earlier mission");
  assert.notEqual(r.status, 0);
  assert.equal(runsThisMonth(m), 1, `refunded off a mission this run did not create:\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /not charged/, r.stderr);
});

test("4d — harness: a NEW mission refused before any launch is refunded", () => {
  const m = seededMachine("swap-new-refused", refusedMission("m-earlier"));
  const r = morningRun(
    m,
    { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STUB_APPEND: refusedMission("m-this-run") },
    { nodeArgs: ["--import", swappedRunMission()] },
  );
  assert.match(r.stderr, /stub runMission/, `premise: the swapped runMission ran\n${r.stdout}\n${r.stderr}`);
  assert.notEqual(r.status, 0);
  assert.equal(runsThisMonth(m), 0, `this run's own refused mission was charged:\n${r.stderr}`);
  assert.match(r.stderr, /not charged — nothing ran/, r.stderr);
});
