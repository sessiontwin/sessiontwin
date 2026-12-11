/**
 * MORNING DELETES ONLY WHAT IT WROTE — AND NEVER BECAUSE A FILE IN THE TREE SAID SO.
 *
 * lib/roster-agent.js hands a roster agent to the participant as files in the
 * repository (`.claude/agents/<slug>.md`, `.claude/morning-roster/scripts/<slug>/…`)
 * and removes them on the next claim. The first version kept the list of what
 * to remove in `.claude/morning-roster/manifest.json` — INSIDE the tree the
 * participant edits, at a path stwin's RUNTIME_PROTECTED_PATHS does not cover
 * — and ran that clean-up on every mission, unbound ones included. Verified
 * (review of 3beeb9e): a planted manifest made morning delete
 * `.claude/settings.json`, the stwin-governed file the participant may not
 * touch itself, and, through `.claude/link -> <outside>`, a file OUTSIDE the
 * repository. morning was a confused deputy deleting for the participant.
 *
 * THE RULE THIS PINS
 *   · the ownership record lives in morning's own state (MORNING_HOME), keyed
 *     by the repository — no file in the tree is ever read as a deletion list;
 *   · even that record can only delete `.claude/agents/<slug>.md` and files
 *     under `.claude/morning-roster/scripts/<slug>/`, for the record's own
 *     valid slug, through real directories only (every component lstat'ed, no
 *     symlink), and only while the bytes are still the ones it wrote;
 *   · a directory is removed only if this machine created it and it is empty.
 *
 * THE DISTINGUISHING OBSERVABLE: the planted target file still exists, with
 * its bytes, after the call. Broken: it is gone. Every attack below first
 * asserts the attack is live (the target exists and its sha256 is the one the
 * forged list names), so a fixture that never set the trap cannot pass.
 *
 * Also here, because no other test exercised them (verifier mutations Q, S):
 *   · `checkObserved` lists the agent as an UNCHECKED observation;
 *   · a RESUMED mission (no test-command grant, so `testCommands` is null)
 *     still gets the roster pointer in its brief.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withParticipantEnv } from "./helpers/participant-env.mjs";
import * as rosterAgent from "../lib/roster-agent.js";
import { buildReceipt, checkObserved } from "../lib/receipt.js";
import { typedDoneWhenCommand } from "../lib/done-when.js";
import { writeRepoObservation } from "../lib/knowledge-pack.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING = join(HERE, "..");
const ROSTER = join(MORNING, "employees", "agents");
const RUN_JS = pathToFileURL(join(MORNING, "lib", "run.js")).href;
const STWIN_BIN = join(MORNING, "node_modules", "stwin", "bin", "stwin.js");

const CLEAN_ENV = { ...process.env };
delete CLEAN_ENV.NODE_TEST_CONTEXT;

const { materializeRosterAgent } = rosterAgent;
/** Read through the namespace so a module without them fails per test, by name, not at link time. */
const ROSTER_AGENT_MAX_BYTES = rosterAgent.ROSTER_AGENT_MAX_BYTES;
function rosterDeliveryRecordPath(repo, opts) {
  assert.equal(typeof rosterAgent.rosterDeliveryRecordPath, "function",
    "lib/roster-agent.js exports no rosterDeliveryRecordPath — there is no ownership record outside the tree");
  return rosterAgent.rosterDeliveryRecordPath(repo, opts);
}

const dirs = [];
const temp = (p) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

function git(repo, ...args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

function repoFixture() {
  const repo = temp("roster-del-repo-");
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@test.invalid");
  git(repo, "config", "user.name", "T");
  writeFileSync(join(repo, "README.md"), "# fixture\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  return repo;
}

function plantedRoster({ body = "# Canary\n\nEnd every reply with ROSTER-CANARY-7f3a.\n" } = {}) {
  const root = temp("roster-del-root-");
  mkdirSync(join(root, "agents"), { recursive: true });
  mkdirSync(join(root, "scripts", "canary"), { recursive: true });
  writeFileSync(join(root, "agents", "canary.md"), `---\nname: canary\ndescription: probe\nmemory: project\n---\n${body}`);
  writeFileSync(join(root, "scripts", "canary", "check.py"), "print('ok')\n");
  return { root };
}

const EMP = (slug) => ({
  id: "ag_r", display_name: "Rae", role_title: "Legal Counsel", department_id: "legal",
  ...(slug === undefined ? {} : { roster_slug: slug }),
});

/** A file the participant must not be able to get morning to delete. */
function plantTarget(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return { path, sha: sha256(Buffer.from(text)), text };
}

function assertSurvived(t, why) {
  assert.ok(existsSync(t.path), `${why}: ${t.path} was deleted`);
  assert.equal(readFileSync(t.path, "utf8"), t.text, `${why}: ${t.path} was rewritten`);
}

/** The manifest the first version trusted, at the path it trusted it. */
function forgeInTreeManifest(repo, files) {
  const dir = join(repo, ".claude", "morning-roster");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify({ slug: "canary", files })}\n`);
}

describe("a deletion list planted in the participant's tree deletes nothing", () => {
  for (const [label, employee] of [["an unbound mission", EMP(null)], ["a bound mission", EMP("canary")]]) {
    it(`${label}: a manifest naming .claude/settings.json leaves the governed settings file in place`, () => {
      const { root } = plantedRoster();
      const repo = repoFixture();
      const home = temp("roster-del-home-");
      const settings = plantTarget(join(repo, ".claude", "settings.json"), '{"hooks":{"PreToolUse":[]}}\n');
      forgeInTreeManifest(repo, [{ path: ".claude/settings.json", sha256: settings.sha }]);
      assert.ok(existsSync(settings.path), "harness failure: the trap was never set");
      materializeRosterAgent(employee, repo, { root, home });
      assertSurvived(settings, "morning deleted the stwin-governed settings file because a file in the tree told it to");
    });

    it(`${label}: a manifest reaching through a symlinked .claude/link deletes nothing outside the repository`, () => {
      const { root } = plantedRoster();
      const repo = repoFixture();
      const home = temp("roster-del-home-");
      const outside = temp("roster-del-outside-");
      const precious = plantTarget(join(outside, "precious.txt"), "the operator's file\n");
      mkdirSync(join(repo, ".claude"), { recursive: true });
      symlinkSync(outside, join(repo, ".claude", "link"));
      assert.equal(readFileSync(join(repo, ".claude", "link", "precious.txt"), "utf8"), precious.text,
        "harness failure: the symlink does not reach the outside file");
      forgeInTreeManifest(repo, [{ path: ".claude/link/precious.txt", sha256: precious.sha }]);
      materializeRosterAgent(employee, repo, { root, home });
      assertSurvived(precious, "morning deleted a file OUTSIDE the repository through a planted symlink");
    });
  }

  it("a binding writes no ownership record into the tree; it is in morning's own state", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    const home = temp("roster-del-home-");
    const out = materializeRosterAgent(EMP("canary"), repo, { root, home });
    assert.equal(out.applied, true, JSON.stringify(out));
    assert.equal(existsSync(join(repo, ".claude", "morning-roster", "manifest.json")), false,
      "the ownership record is in the tree the participant edits");
    const untracked = git(repo, "status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).map((l) => l.slice(3)).sort();
    assert.deepEqual(untracked, [".claude/agents/canary.md", ".claude/morning-roster/scripts/canary/check.py"],
      "the binding wrote something into the repository besides the agent and its checker");
    const recordPath = rosterDeliveryRecordPath(repo, { home });
    assert.ok(recordPath.startsWith(home), `the record is not under morning's home: ${recordPath}`);
    assert.ok(existsSync(recordPath), "no ownership record was kept, so nothing could ever be cleared");
  });
});

describe("even morning's own record deletes only what a binding can have written", () => {
  /** A record in morning's state, as if a binding had written it — the defence in depth. */
  function forgeRecord(repo, home, record) {
    const p = rosterDeliveryRecordPath(repo, { home });
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, `${JSON.stringify(record)}\n`);
  }

  it("a record naming a path no binding writes (.claude/settings.json) deletes nothing", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    const home = temp("roster-del-home-");
    const settings = plantTarget(join(repo, ".claude", "settings.json"), "{}\n");
    // Real directories along the script path, so a `..` walked from there
    // would arrive at .claude/settings.json — the walk alone cannot refuse it.
    mkdirSync(join(repo, ".claude", "morning-roster", "scripts", "canary"), { recursive: true });
    const readme = { path: join(repo, "README.md"), text: "# fixture\n", sha: sha256(Buffer.from("# fixture\n")) };
    forgeRecord(repo, home, {
      repo, slug: "canary",
      files: [
        { path: ".claude/settings.json", sha256: settings.sha },
        { path: "README.md", sha256: readme.sha },
        { path: ".claude/morning-roster/scripts/canary/../../../settings.json", sha256: settings.sha },
        { path: ".claude/agents/../settings.json", sha256: settings.sha },
      ],
    });
    materializeRosterAgent(EMP(null), repo, { root, home });
    assertSurvived(settings, "a record deleted a path outside .claude/agents/<slug>.md and the slug's scripts");
    assertSurvived(readme, "a record deleted a tracked file");
  });

  it("a record whose .claude/agents is a symlink out of the repository deletes nothing out there", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    const home = temp("roster-del-home-");
    const outside = temp("roster-del-outside-");
    const victim = plantTarget(join(outside, "canary.md"), "not morning's\n");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    symlinkSync(outside, join(repo, ".claude", "agents"));
    forgeRecord(repo, home, { repo, slug: "canary", files: [{ path: ".claude/agents/canary.md", sha256: victim.sha }] });
    materializeRosterAgent(EMP(null), repo, { root, home });
    assertSurvived(victim, "morning followed a symlinked .claude/agents out of the repository and deleted there");
  });

  it("a record written for another repository deletes nothing in this one", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    const home = temp("roster-del-home-");
    const agent = plantTarget(join(repo, ".claude", "agents", "canary.md"), "theirs\n");
    forgeRecord(repo, home, { repo: "/somewhere/else", slug: "canary", files: [{ path: ".claude/agents/canary.md", sha256: agent.sha }] });
    materializeRosterAgent(EMP(null), repo, { root, home });
    assertSurvived(agent, "a record for a different repository was applied to this one");
  });

  it("a directory the repository already had is not removed, even when the clean-up leaves it empty", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    const home = temp("roster-del-home-");
    mkdirSync(join(repo, ".claude", "agents"), { recursive: true });
    assert.equal(materializeRosterAgent(EMP("canary"), repo, { root, home }).applied, true);
    const out = materializeRosterAgent(EMP(null), repo, { root, home });
    assert.equal(out.cleared, true, "the previous binding was not cleared");
    assert.equal(existsSync(join(repo, ".claude", "agents", "canary.md")), false, "the delivered agent survived the clean-up");
    assert.ok(lstatSync(join(repo, ".claude", "agents")).isDirectory(), "morning removed a directory it did not create");
    assert.equal(existsSync(join(repo, ".claude", "morning-roster")), false, "a directory morning did create was left behind");
    assert.equal(existsSync(rosterDeliveryRecordPath(repo, { home })), false, "the spent record was kept");
  });

  it("a delivered file whose bytes changed since is no longer provably morning's, and stays", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    const home = temp("roster-del-home-");
    const out = materializeRosterAgent(EMP("canary"), repo, { root, home });
    assert.equal(out.applied, true, JSON.stringify(out));
    chmodSync(out.path, 0o644);
    const edited = plantTarget(out.path, "edited since — whoever did it, this is not the file morning wrote\n");
    materializeRosterAgent(EMP(null), repo, { root, home });
    assertSurvived(edited, "the clean-up removed a file whose bytes are no longer the ones morning wrote");
  });

  it("a bind in one repository and a clear in another touch only their own", () => {
    const { root } = plantedRoster();
    const home = temp("roster-del-home-");
    const a = repoFixture();
    const b = repoFixture();
    assert.equal(materializeRosterAgent(EMP("canary"), a, { root, home }).applied, true);
    assert.equal(materializeRosterAgent(EMP("canary"), b, { root, home }).applied, true);
    materializeRosterAgent(EMP(null), b, { root, home });
    assert.ok(existsSync(join(a, ".claude", "agents", "canary.md")), "clearing repo b removed repo a's delivery");
    assert.equal(existsSync(join(b, ".claude", "agents", "canary.md")), false, "repo b's delivery was not cleared");
  });
});

describe("an agent file larger than any roster text is refused, not copied", () => {
  it("over the cap: refused by name, nothing written", () => {
    assert.equal(typeof ROSTER_AGENT_MAX_BYTES, "number", "lib/roster-agent.js declares no size cap");
    const { root } = plantedRoster({ body: `${"x".repeat(ROSTER_AGENT_MAX_BYTES)}\n` });
    const repo = repoFixture();
    const home = temp("roster-del-home-");
    const out = materializeRosterAgent(EMP("canary"), repo, { root, home });
    assert.equal(out.applied, false);
    assert.equal(out.refused, "roster_agent_too_large", JSON.stringify(out).slice(0, 300));
    assert.equal(existsSync(join(repo, ".claude")), false, "an oversized agent wrote into the repository");
  });

  it("every agent the package ships is under the cap", () => {
    const names = readdirSync(ROSTER).filter((f) => f.endsWith(".md"));
    assert.ok(names.length > 0, "harness failure: no shipped roster to measure");
    for (const n of names) {
      const size = readFileSync(join(ROSTER, n)).length;
      assert.ok(size <= ROSTER_AGENT_MAX_BYTES, `employees/agents/${n} is ${size} bytes, over the ${ROSTER_AGENT_MAX_BYTES} cap — every hire of it would be refused`);
    }
  });
});

describe("checkObserved says the agent is an observation the ledger cannot confirm", () => {
  const ledger = {
    events: [
      { seq: 0, type: "MissionCreated", ts: "2026-10-21T00:00:00Z", payload: { id: "mi_1", goal: "g", contract: { outcomes: [{ id: "done-when", run: "true" }] } } },
      { seq: 1, type: "VerificationVerdict", ts: "2026-10-21T00:01:00Z", payload: { verdict: "PASS", results: [] } },
    ],
  };
  const AGENT = { slug: "legal-counsel", applied: true, body_sha256: "b".repeat(64), delivery: "repo-file+brief-pointer" };

  it("an agent on the receipt is listed as unchecked, by slug and hash", () => {
    const repo = repoFixture();
    const r = buildReceipt(ledger, { agent: AGENT });
    const { unchecked, checked } = checkObserved(r, repo);
    const line = unchecked.find((l) => l.includes("legal-counsel"));
    assert.ok(line, `the agent was not named among the unchecked observations: ${JSON.stringify(unchecked)}`);
    assert.match(line, /bbbbbbbbbbbb/, "the unchecked line does not name the body hash");
    assert.match(line, /ledger does not record/, "the unchecked line does not say why it is unchecked");
    assert.ok(!checked.some((l) => l.includes("legal-counsel")), "the agent was reported as CHECKED — nothing checks it");
  });

  it("no agent: no such line", () => {
    const repo = repoFixture();
    const { unchecked } = checkObserved(buildReceipt(ledger, {}), repo);
    assert.ok(!unchecked.some((l) => /employee agent/.test(l)), JSON.stringify(unchecked));
  });
});

/**
 * A RESUMED mission. `runMission` grants no test commands on a resume
 * (`testCommands` is null), so the brief lines would be written only because
 * of the roster. The state is the one a crash leaves (a-resumed-mission-is-
 * verified-not-failed.test.js): contract, mission started, work committed,
 * claim bound — no verdict. The scripted participant records the brief.
 */
function resumedRosterMission({ slug, primeWith = null, testLine = null }) {
  const repo = repoFixture();
  const work = temp("roster-del-run-");
  const home = join(work, "home");
  mkdirSync(home);
  const morningHomeDir = join(home, ".morning");
  const TYPED = { verifier: "path-exists", path: "done.txt" };
  const GOAL = "write done.txt";
  const MISSION = "m-roster-resume";
  const stwin = (args, env = {}) => spawnSync(process.execPath, [STWIN_BIN, ...args], {
    // The same HOME runMission gets below: stwin authenticates the ledger head
    // with a key kept under HOME, so a different one reads as tampering.
    cwd: repo, encoding: "utf8", env: withParticipantEnv({ STWIN_REPO: repo, HOME: home, MORNING_HOME: morningHomeDir, ...env }, CLEAN_ENV),
  });
  const must = (r, what) => assert.equal(r.status, 0, `harness failure: ${what}: ${r.stderr}${r.stdout}`);
  must(stwin(["init", "--force", "--done-when", typedDoneWhenCommand(TYPED)], { STWIN_CONTRACT_PROVENANCE: "remote" }), "stwin init");
  must(stwin(["start", GOAL]), "stwin start");
  const proposed = stwin(["effect", "propose", JSON.stringify({
    kind: "file.write", target: { path: "done.txt" }, idempotencyKey: "done:write", reversibility: "REVERSIBLE",
  })]);
  must(proposed, "effect propose");
  const { id, capability } = JSON.parse(proposed.stdout.trim());
  writeFileSync(join(repo, "done.txt"), "done\n");
  git(repo, "add", "done.txt");
  git(repo, "commit", "-q", "-m", `participant: done.txt\n\nStwin-Effect-Id: ${id}`);
  must(stwin(["effect", "resolve", id, "--capability", capability]), "effect resolve");

  const result = join(work, "launches.jsonl");
  const script = join(work, "records-brief.mjs");
  writeFileSync(script, `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const REPO = process.env.STWIN_REPO || process.cwd();
const brief = process.env.STWIN_BRIEF && existsSync(process.env.STWIN_BRIEF) ? readFileSync(process.env.STWIN_BRIEF, "utf8") : "";
const ru = join(REPO, ".stwin", "repo-understanding.json");
appendFileSync(${JSON.stringify(result)}, JSON.stringify({
  ran: true,
  briefRead: brief.length > 0,
  pointer: brief.split("\\n").filter((l) => l.includes(".claude/agents/")),
  probe: brief.split("\\n").filter((l) => l.includes("PROBE-TESTLINE")),
  understanding: existsSync(ru) ? readFileSync(ru, "utf8") : null,
}) + "\\n");
process.exit(0);
`);
  const driver = `
const { runMission, cloudStatePath } = await import(${JSON.stringify(RUN_JS)});
const { mkdirSync, writeFileSync } = await import("node:fs");
const { dirname } = await import("node:path");
const repo = ${JSON.stringify(repo)};
const statePath = cloudStatePath(repo);
mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
writeFileSync(statePath, JSON.stringify({ mission_id: ${JSON.stringify(MISSION)}, goal: ${JSON.stringify(GOAL)},
  before_count: 0, last_synced_index: 0, closed: false, claimed: true, local_mission_for: ${JSON.stringify(MISSION)} }) + "\\n", { mode: 0o600 });
${primeWith || testLine ? `
const { materializeRosterAgent } = await import(${JSON.stringify(pathToFileURL(join(MORNING, "lib", "roster-agent.js")).href)});
const { writeRepoObservation } = await import(${JSON.stringify(pathToFileURL(join(MORNING, "lib", "knowledge-pack.js")).href)});
// What the FIRST launch wrote: run.js writes the test-command lines and the
// roster lines in one call, test lines first.
let lines = ${JSON.stringify(testLine ? [testLine] : [])};
${primeWith ? `
const primed = materializeRosterAgent({ roster_slug: ${JSON.stringify(primeWith)} }, repo);
if (!primed.applied) { console.log("PRIME-FAILED " + JSON.stringify(primed)); process.exit(3); }
lines = [...lines, ...primed.brief_lines];
` : ""}
const w = writeRepoObservation(repo, lines);
if (!w.written) { console.log("PRIME-FAILED " + JSON.stringify(w)); process.exit(3); }
` : ""}
const out = await runMission({ repo, goal: ${JSON.stringify(GOAL)}, doneWhen: ${JSON.stringify(TYPED)},
  provenance: "remote", claimedMissionId: ${JSON.stringify(MISSION)}, demo: true, cloud: false,
  employee: ${JSON.stringify(EMP(slug))} });
console.log("RUNMISSION " + JSON.stringify({ ok: out.ok, phase: out.phase, error: out.error || null }));
`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", driver], {
    cwd: work, encoding: "utf8", timeout: 240_000,
    env: withParticipantEnv({
      HOME: home,
      MORNING_HOME: morningHomeDir,
      MORNING_CREDENTIAL_STORE: "file",
      MORNING_DEMO_PARTICIPANT: script,
      MORNING_MAX_WAIT_MS: "1500",
      MORNING_STALL_MS: "20000",
      MORNING_LAUNCH_TIMEOUT_MS: "60000",
      NO_COLOR: "1",
    }, CLEAN_ENV),
  });
  const launches = existsSync(result)
    ? readFileSync(result, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];
  return { repo, run, launches };
}

function mustHaveResumed({ repo, run, launches }) {
  const out = `${run.stdout}\n${run.stderr}`.slice(-4000);
  assert.doesNotMatch(run.stdout || "", /PRIME-FAILED/, `harness failure: the earlier binding could not be primed:\n${out}`);
  assert.match(run.stdout || "", /RUNMISSION /, `harness failure: runMission never returned:\n${out}`);
  assert.ok(launches.length >= 1 && launches[0].ran === true,
    `harness failure: the resumed mission never launched the scripted participant:\n${out}`);
  assert.ok(launches[0].briefRead, `harness failure: the resumed participant was handed no brief:\n${out}`);
  const created = readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8").split("\n").filter(Boolean)
    .map((l) => JSON.parse(l)).filter((e) => e.type === "MissionCreated").length;
  assert.equal(created, 1, `harness failure: this was not a resume of the mission's own ledger (${created} MissionCreated)`);
}

describe("a resumed mission (no test-command grant) still carries the roster pointer", () => {
  const SLUG = "legal-counsel";
  const expected = sha256((() => {
    const t = readFileSync(join(ROSTER, `${SLUG}.md`), "utf8");
    return t.slice(/^---\n[\s\S]*?\n---\n/.exec(t)[0].length);
  })());
  let bound, unboundAfterBinding;
  before(() => {
    bound = resumedRosterMission({ slug: SLUG });
    unboundAfterBinding = resumedRosterMission({ slug: null, primeWith: SLUG });
  });

  it("bound: the resumed participant's brief points at its agent by path and hash", () => {
    mustHaveResumed(bound);
    const l = bound.launches[0];
    assert.ok(l.pointer.some((line) => line.includes(`.claude/agents/${SLUG}.md`) && line.includes(expected.slice(0, 12))),
      `a resumed mission's brief does not point at its roster agent: ${JSON.stringify(l.pointer)}\n${bound.run.stderr.slice(-1500)}`);
  });

  it("unbound after a binding: the resumed brief no longer points at the agent that was removed", () => {
    mustHaveResumed(unboundAfterBinding);
    const l = unboundAfterBinding.launches[0];
    assert.equal(existsSync(join(unboundAfterBinding.repo, ".claude", "agents", `${SLUG}.md`)), false,
      "harness or product failure: the earlier binding's agent file is still on disk");
    assert.deepEqual(l.pointer, [],
      `the resumed brief still points at an agent file that no longer exists: ${JSON.stringify(l.pointer)}`);
    assert.doesNotMatch(String(l.understanding || ""), /\.claude\/agents\//,
      "the stale roster pointer survived in .stwin/repo-understanding.json");
  });
});

/**
 * A RESUMED mission keeps the test-command line its first launch wrote.
 *
 * `runMission` grants no test commands on a resume — the frozen policy keeps
 * what it froze — so `testCommands` is null and the only machine lines written
 * are the roster's. Verified (review of cecaf82): the roster's write replaced
 * EVERY line this machine owned in .stwin/repo-understanding.json, so a bound
 * resume (and an unbound resume after a binding) lost "Tests: run them with
 * exactly …" while the frozen policy still granted that command. The
 * participant was no longer told what it may run.
 *
 * THE DISTINGUISHING OBSERVABLE: the resumed participant's brief carries the
 * primed test line. Broken: it does not. The unbound-never-bound arm is the
 * control — it writes no roster lines, so it held at HEAD too, and it proves
 * the prime reaches the brief at all (harness, not product).
 */
describe("a resumed mission keeps the test line its first launch wrote", () => {
  const SLUG = "legal-counsel";
  const TEST_LINE = "Tests: run them with exactly `npm test` (package.json scripts.test). It runs without a human decision (PROBE-TESTLINE).";
  let control, bound, unboundAfterBinding;
  before(() => {
    control = resumedRosterMission({ slug: null, testLine: TEST_LINE });
    bound = resumedRosterMission({ slug: SLUG, primeWith: SLUG, testLine: TEST_LINE });
    unboundAfterBinding = resumedRosterMission({ slug: null, primeWith: SLUG, testLine: TEST_LINE });
  });

  it("control — never bound: the resumed brief carries the primed test line", () => {
    mustHaveResumed(control);
    assert.deepEqual(control.launches[0].probe, [TEST_LINE],
      `harness failure: the primed test line never reached an unbound brief: ${JSON.stringify(control.launches[0])}`);
  });

  it("bound resume keeps the test line, and points at its agent exactly once", () => {
    mustHaveResumed(bound);
    const l = bound.launches[0];
    assert.deepEqual(l.probe, [TEST_LINE],
      `a bound resume dropped the test-command line its first launch wrote: ${String(l.understanding).slice(0, 600)}`);
    const lines = JSON.parse(l.understanding).lines;
    assert.equal(lines.filter((x) => x.includes(`.claude/agents/${SLUG}.md`)).length, 1,
      `the roster pointer is not there exactly once: ${JSON.stringify(lines)}`);
  });

  it("unbound resume after a binding keeps the test line and drops the pointer", () => {
    mustHaveResumed(unboundAfterBinding);
    const l = unboundAfterBinding.launches[0];
    assert.deepEqual(l.probe, [TEST_LINE],
      `an unbound resume after a binding dropped the test-command line: ${String(l.understanding).slice(0, 600)}`);
    assert.deepEqual(l.pointer, [], `the removed agent is still pointed at: ${JSON.stringify(l.pointer)}`);
    assert.doesNotMatch(String(l.understanding || ""), /current branch|\.claude\/agents\//,
      "a line of the removed binding survived in .stwin/repo-understanding.json");
  });
});

/**
 * The write side is held to the same rule as the delete side: nothing is
 * written THROUGH a symlink. A participant that left `.claude/agents` (or
 * `.claude`) pointing outside the repository must not get morning to write a
 * roster file there. Verified (review of cecaf82): with `safeDir`'s check
 * mutated to let a symlink through, the agent was written OUTSIDE the
 * repository and the call reported `applied: true`; no test noticed.
 *
 * THE DISTINGUISHING OBSERVABLE: the outside directory is still empty and the
 * call refused as write_failed. Broken: canary.md exists outside.
 */
describe("a symlink in the write path is refused, never written through", () => {
  for (const [label, link] of [[".claude/agents", [".claude", "agents"]], [".claude", [".claude"]]]) {
    it(`${label} -> outside: refused as write_failed, nothing written outside the repository`, () => {
      const { root } = plantedRoster();
      const repo = repoFixture();
      const home = temp("roster-del-home-");
      const outside = temp("roster-del-outside-");
      if (link.length > 1) mkdirSync(join(repo, ...link.slice(0, -1)), { recursive: true });
      symlinkSync(outside, join(repo, ...link));
      assert.ok(lstatSync(join(repo, ...link)).isSymbolicLink(), "harness failure: the trap was never set");
      const out = materializeRosterAgent(EMP("canary"), repo, { root, home });
      assert.deepEqual(readdirSync(outside), [],
        `morning wrote through ${label} into a directory outside the repository: ${JSON.stringify(readdirSync(outside))}`);
      assert.equal(out.applied, false, `a binding through a symlinked ${label} reported applied: ${JSON.stringify(out)}`);
      assert.equal(out.refused, "write_failed", JSON.stringify(out));
      assert.match(out.reason, /is not a directory/, JSON.stringify(out));
    });
  }
});

describe("a checker script larger than the cap is refused, not copied", () => {
  it("one oversized script: refused as roster_agent_too_large by its path, nothing written", () => {
    assert.equal(typeof ROSTER_AGENT_MAX_BYTES, "number", "lib/roster-agent.js declares no size cap");
    const { root } = plantedRoster();
    writeFileSync(join(root, "scripts", "canary", "big.py"), `# ${"x".repeat(ROSTER_AGENT_MAX_BYTES)}\n`);
    const repo = repoFixture();
    const home = temp("roster-del-home-");
    const out = materializeRosterAgent(EMP("canary"), repo, { root, home });
    assert.equal(out.applied, false, `an oversized checker script was copied: ${JSON.stringify(out).slice(0, 300)}`);
    assert.equal(out.refused, "roster_agent_too_large", JSON.stringify(out).slice(0, 300));
    assert.match(out.reason, /scripts\/canary\/big\.py/, "the refusal does not name the script it refused");
    assert.equal(existsSync(join(repo, ".claude")), false, "an oversized script's binding wrote into the repository");
  });
});

/**
 * A delivery morning could never clear is refused before anything is
 * planned: with no state directory there is nowhere to keep the record the
 * next claim clears by. MORNING_HOME is a relative path here, which
 * `morningHome()` refuses — so the state directory cannot be resolved.
 *
 * THE DISTINGUISHING OBSERVABLE: the named reason is the state directory.
 * Without the explicit check the call still fails later (the record write
 * throws) but with the path validator's words, after creating and removing
 * directories in the repository.
 */
describe("no state directory, no delivery", () => {
  it("an unresolvable MORNING_HOME refuses the binding by that reason, and writes nothing", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    const code = `
const { materializeRosterAgent } = await import(${JSON.stringify(pathToFileURL(join(MORNING, "lib", "roster-agent.js")).href)});
const out = materializeRosterAgent({ roster_slug: "canary" }, ${JSON.stringify(repo)}, { root: ${JSON.stringify(root)} });
console.log("OUT " + JSON.stringify(out));
`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      cwd: repo, encoding: "utf8", env: { ...CLEAN_ENV, MORNING_HOME: "relative/morning-home" },
    });
    const m = /^OUT (.*)$/m.exec(r.stdout || "");
    assert.ok(r.status === 0 && m, `harness failure: the probe never ran (exit ${r.status}): ${r.stderr}${r.stdout}`);
    const out = JSON.parse(m[1]);
    assert.equal(out.applied, false, `a delivery nothing could clear was made: ${m[1].slice(0, 300)}`);
    assert.equal(out.refused, "write_failed", m[1].slice(0, 300));
    assert.match(out.reason, /state directory could not be resolved/, `the refusal does not name its reason: ${out.reason}`);
    assert.equal(existsSync(join(repo, ".claude")), false, "the repository was written into");
  });
});

/**
 * `writeRepoObservation`'s `replace`, at its own layer: the resume tests above
 * prove the wiring; these pin what is removed and what is kept.
 */
describe("writeRepoObservation with replace removes only the lines it is told to", () => {
  const read = (repo) => JSON.parse(readFileSync(join(repo, ".stwin", "repo-understanding.json"), "utf8"));
  const T = "Tests: run them with exactly `npm test` (probe).";
  const A = "Employee agent: probe pointer at `.claude/agents/canary.md`.";

  it("a line written again with nothing named to replace is not doubled", () => {
    const repo = repoFixture();
    assert.equal(writeRepoObservation(repo, [T, A]).written, true, "harness failure: the prime was not written");
    assert.equal(writeRepoObservation(repo, [A], { replace: [] }).written, true);
    const f = read(repo);
    assert.deepEqual(f.lines, [T, A], `the observation was doubled or lost a line: ${JSON.stringify(f)}`);
    assert.deepEqual(f.morning_lines, [T, A]);
  });

  it("the claim's own lines are kept, and the file stays the claim's", () => {
    const repo = repoFixture();
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    writeFileSync(join(repo, ".stwin", "repo-understanding.json"),
      `${JSON.stringify({ lines: ["Stack: probe claim line", T, A], source: "claim", morning_lines: [T, A] })}\n`);
    assert.equal(writeRepoObservation(repo, [], { replace: [A] }).written, true);
    const f = read(repo);
    assert.deepEqual(f.lines, ["Stack: probe claim line", T], JSON.stringify(f));
    assert.equal(f.source, "claim", `the claim's file was relabelled: ${JSON.stringify(f)}`);
    assert.deepEqual(f.morning_lines, [T]);
  });

  it("with only machine lines kept, the file is the machine's", () => {
    const repo = repoFixture();
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    writeFileSync(join(repo, ".stwin", "repo-understanding.json"),
      `${JSON.stringify({ lines: [T, A], source: "claim", morning_lines: [T, A] })}\n`);
    assert.equal(writeRepoObservation(repo, [], { replace: [A] }).written, true);
    const f = read(repo);
    assert.deepEqual(f.lines, [T]);
    assert.equal(f.source, "morning", `a file holding only machine lines was labelled the claim's: ${JSON.stringify(f)}`);
  });
});
