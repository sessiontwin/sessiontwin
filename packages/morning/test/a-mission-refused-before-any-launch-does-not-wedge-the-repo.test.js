// A mission stwin refused before any launch does not wedge the repository.
//
// stwin 83046da (D11, spec/decisions/B3.json) made a precondition refusal
// non-terminal: when every participant is skipped for a named, fixable reason
// and nothing launched, `stwin run` records a `refuse-precondition`
// SupervisorDecision, leaves the mission EXECUTING and exits 12. That is right
// for the runtime — "a re-run with the precondition met proceeds".
//
// MEASURED 2026-10-24 on morning f023b0f (stwin bf0809d vendored). The
// re-run is not a `stwin run`; it is the next `morning run`, which is a new
// mission. `archiveTerminalLedger` only archives COMPLETED/ABANDONED, so the
// refused ledger stayed, and the second run, after the cause was fixed, was
// refused at start:
//
//   ✗ stopped at start
//   repo already holds a different mission ("fix it", EXECUTING) — refusing
//   to report this mission's outcome from another mission's ledger
//
// and the only way on was deleting .stwin/ by hand. Before D11 the same
// ledger ended ABANDONED and the second run archived it and launched.
//
// `morning watch`, measured the same day (case W below): the claimed mission
// refused before launch is NOT re-run every cycle — runMission closes it on
// the plane (status failed) — but every later cycle is braked by
// `localLedgerOccupant`: "repo already holds a different mission ("first
// objective", EXECUTING) — refusing to claim new work while the local ledger
// is occupied", and the next queued mission is never claimed.
//
// THE DECISION (CTO, already taken): a prior mission that is EXECUTING, whose
// LAST SupervisorDecision is refuse-precondition and that has zero launches,
// zero effects and zero deaths is archived exactly as an ABANDONED one is.
// Anything else keeps the refusal — never archive a mission where something
// ran. Cases B and C are those "anything else" halves, built on a ledger stwin
// itself refused (not a hand-written one) with one real event added.
//
// THE DISTINGUISHING OBSERVABLE: after the second run, the repo's ledger holds
// a NEW MissionCreated (an id other than the refused one) and a
// ParticipantLaunchResult, and `<git-dir>/morning/archives/refused-*` holds the
// refused ledger byte for byte. Unfixed: the ledger is the refused one,
// unchanged, and stderr carries "repo already holds a different mission".
//
// HOW THIS STAYS OFF THE REAL MACHINE — the same rules as
// an-abandoned-run-before-any-agent-is-not-charged.test.js: HOME/MORNING_HOME
// are temp dirs, --no-cloud for `run`, a fake cloud for `watch`, a fake
// `claude` first on PATH, and every child runs a CLONE of node in a temp dir
// so dirname(execPath) — which morning appends to the child PATH — holds node
// and nothing else (a real `claude` lives beside the shared node).

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import {
  mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync, copyFileSync, readdirSync, constants,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Log } from "stwin";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const BIN = join(ROOT, "bin", "morning.js");
const STWIN = join(ROOT, "node_modules", "stwin", "bin", "stwin.js");
let w;
let prevHome;

before(() => {
  w = mkdtempSync(join(tmpdir(), "morning-unstick-"));
  // One HOME for the whole file: stwin keys its ledger head to HOME, and cases
  // B, C and R write to a ledger a child process started.
  mkdirSync(join(w, "home"), { recursive: true });
  prevHome = process.env.HOME;
  process.env.HOME = join(w, "home");
});

after(() => {
  process.env.HOME = prevHome;
  rmSync(w, { recursive: true, force: true });
});

/** A node whose directory holds nothing else: a clone (a new inode), never a link. */
function isolatedNode() {
  const dir = join(w, "node");
  const node = join(dir, "node");
  if (existsSync(node)) return node;
  mkdirSync(dir, { recursive: true });
  copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE);
  chmodSync(node, 0o755);
  return node;
}

const STAYS = "#!/bin/sh\necho 'claude-fake 1.0'\nexit 0\n";
// Answers morning's `--version` probe, then is gone before stwin looks for it.
const VANISHES = "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'claude-fake 1.0'; rm -f \"$0\"; fi\nexit 0\n";

function machine(name, claudeScript) {
  const m = join(w, name);
  for (const d of ["morning-home", "bin", "repo"]) mkdirSync(join(m, d), { recursive: true });
  setClaude(m, claudeScript);
  execFileSync("git", ["init", "-q", join(m, "repo")]);
  return m;
}

function setClaude(m, script) {
  writeFileSync(join(m, "bin", "claude"), script);
  chmodSync(join(m, "bin", "claude"), 0o755);
}

function childEnv(m, extra = {}) {
  return {
    HOME: join(w, "home"),
    MORNING_HOME: join(m, "morning-home"),
    MORNING_CREDENTIAL_STORE: "file",
    PATH: `${join(m, "bin")}:/usr/bin:/bin`,
    STWIN_PARTICIPANT_SAME_UID: "1",
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    ...extra,
  };
}

function morningRun(m) {
  return spawnSync(isolatedNode(), [
    BIN, "run", "fix it", "--repo", join(m, "repo"),
    "--executor", "cli://claude-code", "--done-when", "true", "--no-cloud",
  ], { encoding: "utf8", timeout: 120_000, env: childEnv(m) });
}

const ledgerPath = (repo) => join(repo, ".stwin", "events.jsonl");
const events = (repo) => (existsSync(ledgerPath(repo))
  ? readFileSync(ledgerPath(repo), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
  : []);
const created = (repo) => events(repo).filter((e) => e.type === "MissionCreated").map((e) => e.payload?.id);
const decisions = (repo) => events(repo).filter((e) => e.type === "SupervisorDecision").map((e) => e.payload?.action);
const launchResults = (repo) => events(repo).filter((e) => e.type === "ParticipantLaunchResult").length;
const archiveRoot = (repo) => join(repo, ".git", "morning", "archives");
const archives = (repo) => (existsSync(archiveRoot(repo)) ? readdirSync(archiveRoot(repo)) : []);

/** Run one `morning run` that stwin refuses before any launch, and pin that premise. */
function refusedRun(m) {
  const r = morningRun(m);
  const out = `${r.stdout}\n${r.stderr}`;
  assert.match(r.stdout, /◆ Morning run/, `HARNESS: the first run never started:\n${out}`);
  assert.match(out, /refused before any launch — no participant could be handed the mission/, `premise: stwin's D11 refusal:\n${out}`);
  const repo = join(m, "repo");
  assert.equal(decisions(repo).at(-1), "refuse-precondition", `premise: last decision ${JSON.stringify(decisions(repo))}`);
  assert.ok(!decisions(repo).includes("launch"), "premise: nothing launched");
  assert.equal(launchResults(repo), 0, "premise: no launch result");
  assert.equal(created(repo).length, 1, "premise: one mission on the ledger");
  return { id: created(repo)[0], text: readFileSync(ledgerPath(repo), "utf8") };
}

/** The second run, after the cause was fixed: the claude binary is back. */
function secondRun(m) {
  setClaude(m, STAYS);
  const r = morningRun(m);
  assert.match(r.stdout, /◆ Morning run/, `HARNESS: the second run never started:\n${r.stdout}\n${r.stderr}`);
  return r;
}

test("A — refused before any launch, then the cause fixed: the second run archives the refused ledger and launches a new mission", () => {
  const m = machine("refused-then-fixed", VANISHES);
  const repo = join(m, "repo");
  const first = refusedRun(m);
  const r = secondRun(m);
  const out = `${r.stdout}\n${r.stderr}`;
  assert.doesNotMatch(out, /repo already holds a different mission/, `the repo was wedged by a mission nothing ran:\n${out}`);
  const ids = created(repo);
  assert.equal(ids.length, 1, `one mission on the new ledger: ${JSON.stringify(ids)}`);
  assert.notEqual(ids[0], first.id, `the second run is a NEW mission, not the refused one:\n${out}`);
  assert.ok(launchResults(repo) >= 1, `the second run launched a participant:\n${out}`);
  const refused = archives(repo).filter((n) => n.startsWith("refused-"));
  assert.equal(refused.length, 1, `the refused ledger is archived under refused-*: ${JSON.stringify(archives(repo))}`);
  assert.equal(
    readFileSync(join(archiveRoot(repo), refused[0], "events.jsonl"), "utf8"), first.text,
    "the archive holds the refused ledger byte for byte",
  );
});

/** Append to a ledger stwin started, through stwin's own chained, keyed writer. */
function appendReal(repo, list) {
  const log = new Log(join(repo, ".stwin"), { home: join(w, "home") });
  for (const [type, payload] of list) log.append(type, payload, "runtime");
}

/** The refusal is kept: the ledger is untouched and nothing new was started. */
function assertKept(m, before, r) {
  const repo = join(m, "repo");
  const out = `${r.stdout}\n${r.stderr}`;
  // Names the refused mission's goal and phase: the snapshot WAS read, so this
  // is the refusal for the right reason, not "a goal this machine could not read".
  assert.match(out, /repo already holds a different mission \("fix it", EXECUTING\)/, out);
  assert.equal(readFileSync(ledgerPath(repo), "utf8"), before, "the ledger was not touched");
  assert.deepEqual(archives(repo), [], "nothing was archived");
}

test("B — a mission that launched once and was then refused is NOT archived", () => {
  const m = machine("launched-then-refused", VANISHES);
  const repo = join(m, "repo");
  refusedRun(m);
  // A later `stwin run` that launched, then another that was refused: the last
  // decision is refuse-precondition again, and one launch is on the ledger.
  appendReal(repo, [
    ["SupervisorDecision", { action: "launch", reason: "attempt 1", participant: "claude-code" }],
    ["ParticipantLaunchResult", { participant: "claude-code", launch: 1, reason: "exit", exitCode: 0, signal: null, durationMs: 10, moved: false }],
    ["SupervisorDecision", { action: "refuse-precondition", reason: "no participant could be handed the mission: claude-code: claude is not on PATH" }],
  ]);
  assert.equal(decisions(repo).at(-1), "refuse-precondition", "premise: the last decision is still the refusal");
  const before = readFileSync(ledgerPath(repo), "utf8");
  assertKept(m, before, secondRun(m));
});

test("C — a mission with an effect on its ledger is NOT archived", () => {
  const m = machine("effect-then-refused", VANISHES);
  const repo = join(m, "repo");
  refusedRun(m);
  const p = spawnSync(process.execPath, [STWIN, "effect", "propose",
    JSON.stringify({ kind: "file.read", target: { path: "f.txt" }, idempotencyKey: "unstick-c" })], {
    cwd: repo, encoding: "utf8", env: { HOME: join(w, "home"), PATH: "/usr/bin:/bin", STWIN_REPO: repo },
  });
  assert.equal(p.status, 0, `HARNESS: stwin effect propose did not run: ${p.stderr}`);
  assert.ok(events(repo).some((e) => e.type === "EffectProposed"), "premise: a real EffectProposed is on the ledger");
  assert.equal(decisions(repo).at(-1), "refuse-precondition", "premise: the last decision is still the refusal");
  const before = readFileSync(ledgerPath(repo), "utf8");
  assertKept(m, before, secondRun(m));
});

test("R — the SAME mission resuming its own refused ledger is resumed, not archived (D11's re-run)", async () => {
  const m = machine("same-mission-resume", VANISHES);
  const repo = join(m, "repo");
  refusedRun(m);
  const before = readFileSync(ledgerPath(repo), "utf8");
  const { ensureStarted } = await import(`../lib/run.js?t=unstick-r-${Date.now()}`);
  const r = ensureStarted(repo, "fix it", { boundTo: "cloud-m-1", missionId: "cloud-m-1" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.resumed, true, `a resume of its own refused ledger: ${JSON.stringify(r)}`);
  assert.equal(readFileSync(ledgerPath(repo), "utf8"), before, "the ledger was not touched");
  assert.deepEqual(archives(repo), [], "nothing was archived");
});

test("P — the predicate: a real refused ledger is the one input that archives; every could-not-tell keeps the refusal", async () => {
  const m = machine("predicate", VANISHES);
  const { text } = refusedRun(m);
  const { refusedBeforeAnyLaunch } = await import(`../lib/run.js?t=unstick-p-${Date.now()}`);
  assert.equal(refusedBeforeAnyLaunch(text), true, "control: stwin's own refused ledger qualifies");
  const lines = text.split("\n").filter(Boolean);
  const mid = lines.findIndex((l) => l.includes('"skip-participant"'));
  const swap = (fn) => lines.map((l, i) => fn(l, i)).join("\n") + "\n";
  const cases = {
    "no ledger": null,
    "an empty ledger": "",
    "a torn line": `${text}{"type":"Supervisor`,
    "two missions": `${lines[0]}\n${text}`,
    "a decision with no action": `${text}${JSON.stringify({ type: "SupervisorDecision", payload: {} })}\n`,
    "a later decision of another kind": `${text}${JSON.stringify({ type: "SupervisorDecision", payload: { action: "skip-participant" } })}\n`,
    "a launch decision": swap((l, i) => (i === mid ? JSON.stringify({ type: "SupervisorDecision", payload: { action: "launch" } }) : l)),
    "a launch result": swap((l, i) => (i === mid ? JSON.stringify({ type: "ParticipantLaunchResult", payload: { launch: 1 } }) : l)),
    "a death": swap((l, i) => (i === mid ? JSON.stringify({ type: "ParticipantDied", payload: {} }) : l)),
    "an effect": swap((l, i) => (i === mid ? JSON.stringify({ type: "EffectAuthorized", payload: {} }) : l)),
    "a phase other than EXECUTING": `${text}${JSON.stringify({ type: "MissionPhaseChanged", payload: { from: "EXECUTING", to: "VERIFYING" } })}\n${JSON.stringify({ type: "SupervisorDecision", payload: { action: "refuse-precondition" } })}\n`,
  };
  for (const [name, input] of Object.entries(cases)) {
    assert.equal(refusedBeforeAnyLaunch(input), false, `${name} must keep the refusal`);
  }
});

/* ── W · `morning watch`────────────────────────────────────────────────────
 *
 * Cycle 1 claims m-one; the fake `claude` passes every probe morning makes and
 * is removed the moment `stwin start` has written the mission (the fake
 * cloud's next `claim` — the lease confirm before `stwin run` — does it), so
 * stwin refuses exactly as on a real machine whose binary is missing. Between
 * cycles the binary comes back. Cycle 2 must claim m-two and launch it. */
const DRIVER = `
import { writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [root, repo, apiBase, token, claude] = process.argv.slice(2);
const { saveCloudConfig } = await import(pathToFileURL(join(root, "lib", "cloud.js")).href);
const { watchOnce } = await import(pathToFileURL(join(root, "lib", "watch.js")).href);
saveCloudConfig({ workspace_id: "ws-unstick", api_base: apiBase, token });
const out = [];
for (let i = 1; i <= 2; i++) {
  const r = await watchOnce({ repo, demo: false, cloud: true });
  out.push({ cycle: i, ok: r?.ok, phase: r?.phase, mission_id: r?.mission_id ?? null, exit: r?.exit ?? null, error: String(r?.error || "").slice(0, 300) });
  if (i === 1) { writeFileSync(claude, ${JSON.stringify(STAYS)}); chmodSync(claude, 0o755); }
}
console.log("DRIVER-RESULT " + JSON.stringify(out));
`;

const AUTHED = "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'claude-fake 1.0'; fi\n"
  + "if [ \"$1\" = auth ]; then echo '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'; fi\nexit 0\n";

test("W — watch: a claimed mission refused before launch does not brake the next claim once the cause is fixed", async () => {
  const m = join(w, "watch");
  for (const d of ["bin", "repo", "driver"]) mkdirSync(join(m, d), { recursive: true });
  setClaude(m, AUTHED);
  const repo = join(m, "repo");
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "t@morning.dev");
  git("config", "user.name", "morning test");
  writeFileSync(join(repo, "test_x.py"), "import unittest\nclass T(unittest.TestCase):\n    def test_a(self):\n        self.assertTrue(False)\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  writeFileSync(join(m, "driver", "driver.mjs"), DRIVER);

  const cloud = await startFakeCloud();
  let vanished = 0;
  cloud.onAction("claim", () => {
    const led = ledgerPath(repo);
    if (vanished === 0 && existsSync(led) && readFileSync(led, "utf8").includes('"MissionCreated"')) {
      rmSync(join(m, "bin", "claude"), { force: true });
      vanished += 1;
    }
    return null;
  });
  cloud.addMission({ id: "m-one", goal: "first objective", executor: "cli://claude-code" });
  cloud.addMission({ id: "m-two", goal: "second objective", executor: "cli://claude-code" });
  let child;
  try {
    child = await new Promise((res) => {
      const c = spawn(isolatedNode(), [join(m, "driver", "driver.mjs"), ROOT, repo, cloud.apiBase, cloud.token, join(m, "bin", "claude")], {
        env: { HOME: join(w, "home"), PATH: `${join(m, "bin")}:/usr/bin:/bin`, MORNING_CREDENTIAL_STORE: "file",
          STWIN_PARTICIPANT_SAME_UID: "1", STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" },
      });
      let stdout = "";
      let stderr = "";
      const kill = setTimeout(() => c.kill("SIGKILL"), 240_000);
      c.stdout.on("data", (d) => { stdout += d; });
      c.stderr.on("data", (d) => { stderr += d; });
      c.on("close", (status, signal) => { clearTimeout(kill); res({ status, signal, stdout, stderr }); });
    });
  } finally {
    await cloud.close();
  }
  const line = child.stdout.split("\n").find((l) => l.startsWith("DRIVER-RESULT "));
  assert.ok(line, `HARNESS: the watch driver never reported (status ${child.status}, signal ${child.signal}):\n${child.stdout}\n${child.stderr.slice(-3000)}`);
  const [c1, c2] = JSON.parse(line.slice("DRIVER-RESULT ".length));
  // Premise: cycle 1 claimed m-one and stwin refused it before any launch.
  assert.equal(vanished, 1, "premise: the binary was removed after `stwin start`");
  assert.equal(c1.mission_id, "m-one", JSON.stringify(c1));
  assert.equal(c1.exit, 12, `premise: stwin refused before any launch: ${JSON.stringify(c1)}`);
  // The plane learnt it: closed, not left claimed to be re-run every cycle.
  assert.equal(cloud.mission("m-one").status, "failed", "m-one was closed on the plane");
  assert.equal(cloud.mission("m-one").lease_holder, null, "m-one holds no lease");
  // Cycle 2: the next mission is claimed and launched, not braked.
  assert.notEqual(c2.phase, "start", `cycle 2 was braked by the refused ledger: ${JSON.stringify(c2)}`);
  assert.equal(c2.mission_id, "m-two", JSON.stringify(c2));
  assert.ok(cloud.log.some((c) => c.action === "claim" && c.mission_id === "m-two"), "m-two was claimed");
  assert.ok(launchResults(repo) >= 1, "m-two's participant launched");
  assert.equal(archives(repo).filter((n) => n.startsWith("refused-")).length, 1, `m-one's refused ledger is archived: ${JSON.stringify(archives(repo))}`);
});
