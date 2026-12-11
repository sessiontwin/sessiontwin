/**
 * A HIRE THAT NAMES A ROSTER AGENT RUNS AS THAT AGENT — OR SAYS WHY IT DID NOT.
 *
 * docs/launch/integration/ROSTER-WIRING.md (sessiontwin-workspace), the worker
 * half: the cloud stores one roster slug on the hire and the claim carries it
 * as `employee.roster_slug`. The machine resolves that slug against its OWN
 * copy of `employees/agents/<slug>.md` — never agent text from the network —
 * and hands that file to the participant.
 *
 * HOW IT IS HANDED OVER, and why not the design's `--agent` flag: the vendored
 * stwin's `claude-code` adapter declares no agent flag (`resume` is the only
 * flag `launch()` appends), and a flag read from a file in the worktree is the
 * successor-chooses-its-flags hole stwin refuses (participant.js, "a worker
 * that can choose its successor's flags…"). So, until stwin declares one
 * (ROSTER-WIRING §6 Step 4), the agent travels the way the employee already
 * does: the derived file at `.claude/agents/<slug>.md` (a project agent to
 * Claude Code), its checker scripts beside it, and a pointer in the brief's
 * REPOSITORY section — the one document a participant is guaranteed to read.
 * The receipt says exactly that (`delivery`, `main_thread_agent: false`), so no
 * eval can read this arm as the `--agent` arm.
 *
 * THE DISTINGUISHING OBSERVABLES
 *   bound      the participant itself reads the agent file and the brief
 *              pointer and records sha256(body); it equals sha256 of the body
 *              of employees/agents/<slug>.md, and the receipt names the same
 *              slug and hash. Broken wiring: no file, no line, no `agent`.
 *   no slug    no `.claude/agents/`, no pointer, no `agent` on the receipt —
 *              exactly the path before this existed.
 *   unknown    the mission still runs (version skew is a thinner brief, not a
 *              refusal of the work) and the slug is REFUSED BY NAME: a loud
 *              stderr line, `applied: false` + the reason on the receipt.
 *              Silently ignored would leave the receipt exactly like "no slug".
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, statSync, cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withParticipantEnv } from "./helpers/participant-env.mjs";
import { materializeRosterAgent, rosterAgentLine, ROSTER_DELIVERY } from "../lib/roster-agent.js";
import { buildReceipt, checkReceipt, receiptMarkdown } from "../lib/receipt.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING = join(HERE, "..");
const ROSTER = join(MORNING, "employees", "agents");
const RUN_JS = pathToFileURL(join(MORNING, "lib", "run.js")).href;
const STWIN_JS = pathToFileURL(join(MORNING, "lib", "stwin.js")).href;

const CLEAN_ENV = { ...process.env };
delete CLEAN_ENV.NODE_TEST_CONTEXT;

const dirs = [];
const temp = (p) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/** morning's own state directory for these unit tests — never the real
 *  ~/.morning. The ownership record of a delivery lives here, outside the
 *  tree the participant edits. */
const HOME = temp("roster-home-");

/** The oracle, written independently of lib/roster-agent.js: frontmatter is
 *  the block between the first two `---` lines; the body is every byte after. */
function split(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, "harness failure: a roster file with no frontmatter block");
  return { frontmatter: m[1], body: text.slice(m[0].length) };
}

function git(repo, ...args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

function repoFixture() {
  const repo = temp("roster-repo-");
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@test.invalid");
  git(repo, "config", "user.name", "T");
  writeFileSync(join(repo, "README.md"), "# roster fixture\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  return repo;
}

/** A planted roster: lets the derivation be pinned without depending on the
 *  wording of the real agent texts, which another lane is still improving. */
function plantedRoster({ body = "# Canary\n\nEnd every reply with ROSTER-CANARY-7f3a.\n" } = {}) {
  const root = temp("roster-root-");
  mkdirSync(join(root, "agents"), { recursive: true });
  mkdirSync(join(root, "scripts", "canary"), { recursive: true });
  mkdirSync(join(root, "scripts", "canary", "__pycache__"), { recursive: true });
  const text = [
    "---",
    "name: canary",
    "description: A probe agent.",
    "tools: Read, Grep, Glob, Edit, Write, Bash",
    "model: inherit",
    "maxTurns: 60",
    "isolation: worktree",
    "memory: project",
    "---",
    "",
  ].join("\n") + body;
  writeFileSync(join(root, "agents", "canary.md"), text);
  writeFileSync(join(root, "scripts", "canary", "check.py"), "print('ok')\n");
  writeFileSync(join(root, "scripts", "canary", "__pycache__", "check.cpython-312.pyc"), "junk");
  return { root, text };
}

const EMP = (slug) => ({
  id: "ag_r", display_name: "Rae", role_title: "Legal Counsel", department_id: "legal",
  ...(slug === undefined ? {} : { roster_slug: slug }),
});

describe("the machine resolves a roster slug against its own copy, and nothing else", () => {
  it("a planted agent lands at .claude/agents/<slug>.md with its body byte for byte, minus isolation and memory", () => {
    const { root, text } = plantedRoster();
    const repo = repoFixture();
    const out = materializeRosterAgent(EMP("canary"), repo, { root, home: HOME });
    assert.equal(out.applied, true, `the binding was refused: ${JSON.stringify(out)}`);
    const dest = join(repo, ".claude", "agents", "canary.md");
    assert.equal(out.path, dest);
    const written = readFileSync(dest, "utf8");
    const src = split(text);
    const got = split(written);
    assert.equal(got.body, src.body, "the body was altered on the way to the participant");
    assert.equal(out.body_sha256, sha256(src.body));
    assert.equal(out.source_sha256, sha256(text));
    assert.doesNotMatch(got.frontmatter, /^isolation:/m,
      "isolation: worktree survived — a delegated run would edit a worktree stwin never grades");
    assert.doesNotMatch(got.frontmatter, /^memory:/m,
      "memory: project survived — the agent would write .claude/agent-memory/ into the customer's tree");
    assert.match(got.frontmatter, /^tools: Read, Grep, Glob, Edit, Write, Bash$/m, "the tool allowlist was dropped");
    assert.deepEqual(out.derived, ["-isolation", "-memory"]);
    assert.equal(out.delivery, ROSTER_DELIVERY);
    assert.equal(out.main_thread_agent, false,
      "the receipt claims the agent was the main thread — the vendored stwin has no flag to make it so");
    // The checker scripts travel with it, where the body's own `find .` fallback looks; caches do not.
    const script = join(repo, ".claude", "morning-roster", "scripts", "canary", "check.py");
    assert.equal(readFileSync(script, "utf8"), "print('ok')\n", "the role's checker script did not travel with it");
    assert.equal(existsSync(join(repo, ".claude", "morning-roster", "scripts", "canary", "__pycache__")), false,
      "a __pycache__ travelled into the customer's tree");
    // …and the brief points at it, by path and hash.
    assert.ok(out.brief_lines.some((l) => l.includes(".claude/agents/canary.md") && l.includes(out.body_sha256.slice(0, 12))),
      `no brief line points at the agent: ${JSON.stringify(out.brief_lines)}`);
  });

  it("a real slug from the shipped roster resolves to that file's own body hash", () => {
    const src = readFileSync(join(ROSTER, "legal-counsel.md"), "utf8");
    const repo = repoFixture();
    const out = materializeRosterAgent(EMP("legal-counsel"), repo, { home: HOME });
    assert.equal(out.applied, true, `the shipped roster did not resolve legal-counsel: ${JSON.stringify(out)}`);
    assert.equal(out.body_sha256, sha256(split(src).body));
    assert.equal(out.source_sha256, sha256(src));
    assert.equal(out.source, "employees/agents/legal-counsel.md");
  });

  it("CRLF bytes in a body are delivered unchanged — the hash is of what the participant reads", () => {
    // This test is the guard (the module has no read-back check — see
    // lib/roster-agent.js): a body carrying CRLF, re-split from the delivered
    // file here, independently. A derivation that normalised line endings
    // would hand the participant bytes the receipt's hash does not describe.
    const { root, text } = plantedRoster({ body: "# Canary\r\n\r\nline two\r\n" });
    const repo = repoFixture();
    const out = materializeRosterAgent(EMP("canary"), repo, { root, home: HOME });
    assert.equal(out.applied, true, JSON.stringify(out));
    assert.equal(split(readFileSync(out.path, "utf8")).body, split(text).body, "CRLF bytes were rewritten on delivery");
  });

  it("an unknown slug is refused by name and writes nothing", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    const out = materializeRosterAgent(EMP("chief-vibes-officer"), repo, { root, home: HOME });
    assert.equal(out.applied, false);
    assert.equal(out.refused, "unknown_roster_slug");
    assert.match(out.reason, /chief-vibes-officer/);
    const line = rosterAgentLine(out);
    assert.match(line, /roster: chief-vibes-officer UNKNOWN to morning/, `not loud: ${line}`);
    assert.match(line, /department template only/);
    assert.equal(existsSync(join(repo, ".claude", "agents")), false, "an unknown slug created an agents directory");
  });

  it("a slug that is not a slug is refused as one — never resolved as a path", () => {
    const { root } = plantedRoster();
    for (const bad of ["../canary", "Canary", "canary.md", "-canary", "", " canary", 42, {}, ["canary"]]) {
      const repo = repoFixture();
      const out = materializeRosterAgent(EMP(bad), repo, { root, home: HOME });
      assert.equal(out.applied, false, `${JSON.stringify(bad)} was bound`);
      assert.equal(out.refused, "invalid_roster_slug", `${JSON.stringify(bad)}: ${JSON.stringify(out)}`);
      assert.ok(rosterAgentLine(out), `${JSON.stringify(bad)} was refused in silence`);
      assert.equal(existsSync(join(repo, ".claude")), false, `${JSON.stringify(bad)} wrote into the repo`);
    }
  });

  it("a refused slug carrying a newline cannot forge a second run-log line", () => {
    // The reason was JSON-escaped and the label was not (review of cecaf82):
    // a claim could print a line that reads like a successful binding.
    const { root } = plantedRoster();
    const bad = "x\nroster: legal-counsel · sha256 000000000000 · .claude/agents/legal-counsel.md — delivered";
    const repo = repoFixture();
    const out = materializeRosterAgent(EMP(bad), repo, { root, home: HOME });
    assert.equal(out.refused, "invalid_roster_slug", JSON.stringify(out));
    const line = rosterAgentLine(out);
    assert.ok(line, "the refusal was silent");
    assert.equal(line.split("\n").length, 1, `the slug injected a line into the run log: ${JSON.stringify(line)}`);
    assert.match(line, /REFUSED \(invalid_roster_slug/);
  });

  it("no slug is no binding, no line and no write — the path before this existed", () => {
    const { root } = plantedRoster();
    for (const employee of [null, undefined, EMP(undefined), EMP(null)]) {
      const repo = repoFixture();
      const out = materializeRosterAgent(employee, repo, { root, home: HOME });
      assert.equal(out.applied, false);
      assert.equal(out.refused, undefined, `no slug was treated as a refusal: ${JSON.stringify(out)}`);
      assert.equal(out.receipt, null, "an unbound mission would carry an agent on its receipt");
      assert.equal(rosterAgentLine(out), null);
      assert.deepEqual(out.brief_lines, []);
      assert.equal(existsSync(join(repo, ".claude")), false);
    }
  });

  it("the next claim without a slug removes what the previous binding wrote, and only that", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    assert.equal(materializeRosterAgent(EMP("canary"), repo, { root, home: HOME }).applied, true);
    mkdirSync(join(repo, ".claude", "agents"), { recursive: true });
    writeFileSync(join(repo, ".claude", "agents", "their-own.md"), "---\nname: their-own\n---\nmine\n");
    const out = materializeRosterAgent(EMP(null), repo, { root, home: HOME });
    assert.equal(out.cleared, true, "the previous binding was not cleared");
    assert.equal(existsSync(join(repo, ".claude", "agents", "canary.md")), false,
      "mission one's roster agent survived into an unbound mission two");
    assert.equal(existsSync(join(repo, ".claude", "morning-roster")), false, "mission one's scripts survived");
    assert.equal(readFileSync(join(repo, ".claude", "agents", "their-own.md"), "utf8"), "---\nname: their-own\n---\nmine\n",
      "the repository's own agent was removed");
  });

  it("the repository's own agent of the same name is never overwritten", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    mkdirSync(join(repo, ".claude", "agents"), { recursive: true });
    writeFileSync(join(repo, ".claude", "agents", "canary.md"), "theirs\n");
    const out = materializeRosterAgent(EMP("canary"), repo, { root, home: HOME });
    assert.equal(out.applied, false);
    assert.equal(out.refused, "repo_agent_exists");
    assert.ok(rosterAgentLine(out));
    assert.equal(readFileSync(join(repo, ".claude", "agents", "canary.md"), "utf8"), "theirs\n");
  });
});

describe("the receipt names the instructions the mission ran under", () => {
  const AGENT = {
    slug: "legal-counsel", applied: true, source: "employees/agents/legal-counsel.md",
    source_sha256: "a".repeat(64), body_sha256: "b".repeat(64),
    delivery: "repo-file+brief-pointer", main_thread_agent: false, derived: ["-memory"],
  };
  const ledger = {
    events: [
      { seq: 0, type: "MissionCreated", ts: "2026-10-21T00:00:00Z", payload: { id: "mi_1", goal: "g", contract: { outcomes: [{ id: "done-when", run: "true" }] } } },
      { seq: 1, type: "VerificationVerdict", ts: "2026-10-21T00:01:00Z", payload: { verdict: "PASS", results: [] } },
    ],
  };

  it("an agent observed by this machine is on the receipt, recomputes, and is in the markdown", () => {
    const r = buildReceipt(ledger, { agent: AGENT });
    assert.deepEqual(r.agent, AGENT);
    assert.equal(checkReceipt(r, ledger).differences.length, 0, JSON.stringify(checkReceipt(r, ledger)));
    const md = receiptMarkdown(r);
    assert.match(md, /legal-counsel/);
    assert.match(md, /bbbbbbbbbbbb/, "the markdown does not name the body hash");
  });

  it("a forged agent hash does not recompute against the stored observation", () => {
    const r = buildReceipt(ledger, { agent: AGENT });
    const forged = { ...r, agent: { ...r.agent, body_sha256: "c".repeat(64) } };
    assert.ok(checkReceipt(forged, ledger).differences.includes("agent.body_sha256"));
  });

  it("no agent: the receipt has no agent key at all — byte for byte the receipt before this", () => {
    const r = buildReceipt(ledger, {});
    assert.equal("agent" in r, false);
    assert.equal("agent" in r.observed, false);
    assert.doesNotMatch(receiptMarkdown(r), /Employee agent/);
  });
});

describe("the shipped package carries the roster it resolves against", () => {
  it("npm pack lists employees/agents and employees/scripts, and leaves a planted __pycache__ out", () => {
    // Packed from a copy, so a cache can be planted without writing into this
    // checkout. The copy carries this package.json byte for byte: its files[]
    // is the thing under test (a root .npmignore does NOT reach inside files[]
    // — measured: a planted cache shipped with only an .npmignore rule).
    const stage = temp("roster-pack-");
    cpSync(join(MORNING, "package.json"), join(stage, "package.json"));
    cpSync(join(MORNING, "employees"), join(stage, "employees"), { recursive: true });
    const firstScriptDir = readdirSync(join(stage, "employees", "scripts"))[0];
    assert.ok(firstScriptDir, "harness failure: the roster ships no scripts directory to plant a cache in");
    const cache = join(stage, "employees", "scripts", firstScriptDir, "__pycache__");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "x.cpython-312.pyc"), "cache");
    const r = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: stage, encoding: "utf8", env: CLEAN_ENV, maxBuffer: 64 * 1024 * 1024,
    });
    assert.equal(r.status, 0, `harness failure: npm pack --dry-run did not run (${r.status}): ${r.stderr}`);
    const files = JSON.parse(r.stdout)[0].files.map((f) => f.path);
    const agents = readdirSync(ROSTER).filter((f) => f.endsWith(".md"));
    assert.ok(agents.length > 0, "harness failure: no roster files to look for");
    for (const a of agents) {
      assert.ok(files.includes(`employees/agents/${a}`), `employees/agents/${a} is not in the package — every installed morning refuses it as UNKNOWN`);
    }
    assert.ok(files.some((f) => f.startsWith("employees/scripts/") && f.endsWith(".py")), "the roster's checker scripts are not in the package");
    assert.ok(!files.some((f) => /__pycache__|\.pyc$/.test(f)), `a python cache is in the package: ${files.filter((f) => /pycache|pyc$/.test(f))}`);
  });
});

/**
 * A scripted participant inside a real `runMission`. It records what it can
 * see — the agent file's body hash, the brief's pointer line — then does one
 * governed commit so the mission is graded and a receipt is written.
 */
function participantScript(resultPath, slug) {
  const dir = temp("roster-participant-");
  const path = join(dir, "reads-its-agent.mjs");
  writeFileSync(path, `
import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { stwinBin } from ${JSON.stringify(STWIN_JS)};
setTimeout(() => process.exit(9), 120_000).unref();
const REPO = process.env.STWIN_REPO || process.cwd();
const RESULT = ${JSON.stringify(resultPath)};
if (existsSync(RESULT)) { appendFileSync(RESULT, JSON.stringify({ ran: true, relaunch: true }) + "\\n"); process.exit(0); }
const record = { ran: true };
const brief = process.env.STWIN_BRIEF && existsSync(process.env.STWIN_BRIEF) ? readFileSync(process.env.STWIN_BRIEF, "utf8") : "";
record.briefRead = brief.length > 0;
record.pointer = brief.split("\\n").filter((l) => l.includes(".claude/agents/"));
const agentPath = join(REPO, ".claude", "agents", ${JSON.stringify(String(slug))} + ".md");
record.agentsDir = existsSync(join(REPO, ".claude", "agents"));
if (existsSync(agentPath)) {
  const text = readFileSync(agentPath, "utf8");
  const m = /^---\\n([\\s\\S]*?)\\n---\\n/.exec(text);
  record.agentBodySha = m ? createHash("sha256").update(text.slice(m[0].length)).digest("hex") : null;
}
function stwin(args) {
  const r = spawnSync(process.execPath, [stwinBin(), ...args], { cwd: REPO, encoding: "utf8", env: { ...process.env, STWIN_REPO: REPO } });
  if (r.status !== 0) throw new Error("stwin " + args[0] + " exited " + r.status + ": " + (r.stderr || r.stdout));
  return (r.stdout || "").trim();
}
const rel = "DONE.txt";
const { id, capability } = JSON.parse(stwin(["effect", "propose", JSON.stringify({
  kind: "file.write", target: { path: rel }, idempotencyKey: "roster:done", reversibility: "REVERSIBLE",
})]));
writeFileSync(join(REPO, rel), "done\\n");
execFileSync("git", ["add", rel], { cwd: REPO });
execFileSync("git", ["commit", "-q", "-m", "employee: done\\n\\nStwin-Effect-Id: " + id], { cwd: REPO });
stwin(["effect", "resolve", id, "--capability", capability]);
appendFileSync(RESULT, JSON.stringify(record) + "\\n");
process.exit(0);
`);
  return path;
}

function runRosterMission(slug) {
  const repo = repoFixture();
  const work = temp("roster-run-");
  const result = join(work, "launches.jsonl");
  const script = participantScript(result, slug ?? "none");
  const employee = EMP(slug);
  const driver = `
const { runMission } = await import(${JSON.stringify(RUN_JS)});
const out = await runMission({ repo: ${JSON.stringify(repo)}, goal: "write DONE.txt",
  doneWhen: "test -f DONE.txt", demo: true, cloud: false, employee: ${JSON.stringify(employee)} });
console.log("RUNMISSION " + JSON.stringify({ ok: out.ok, phase: out.phase, error: out.error || null }));
`;
  mkdirSync(join(work, "home"));
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", driver], {
    cwd: work, encoding: "utf8", timeout: 240_000,
    env: withParticipantEnv({
      HOME: join(work, "home"),
      MORNING_HOME: join(work, "home", ".morning"),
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
  const receiptPath = join(repo, ".stwin", "receipt.json");
  const receipt = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, "utf8")) : null;
  return { repo, run, launches, receipt };
}

function mustHaveRun({ run, launches, receipt }) {
  const out = `${run.stdout}\n${run.stderr}`.slice(-4000);
  assert.match(run.stdout || "", /RUNMISSION /, `harness failure: runMission never returned:\n${out}`);
  assert.ok(launches.length >= 1 && launches[0].ran === true,
    `harness failure: the scripted participant never ran, so nothing below means anything:\n${out}`);
  assert.ok(launches[0].briefRead, `harness failure: the participant was handed no brief:\n${out}`);
  assert.ok(receipt, `harness failure: the mission was never graded, so there is no receipt to read:\n${out}`);
}

describe("through a real runMission, with a scripted participant", () => {
  const SLUG = "legal-counsel";
  const expected = sha256(split(readFileSync(join(ROSTER, `${SLUG}.md`), "utf8")).body);
  let bound, unbound, unknown;
  before(() => {
    bound = runRosterMission(SLUG);
    unbound = runRosterMission(undefined);
    unknown = runRosterMission("chief-vibes-officer");
  });

  it("bound: the participant reads the roster agent's own body, and the brief points at it", () => {
    mustHaveRun(bound);
    const l = bound.launches[0];
    assert.equal(l.agentBodySha, expected,
      `the participant did not find employees/agents/${SLUG}.md's body at .claude/agents/${SLUG}.md (saw ${l.agentBodySha})`);
    assert.ok(l.pointer.some((line) => line.includes(`.claude/agents/${SLUG}.md`) && line.includes(expected.slice(0, 12))),
      `the brief the participant read does not point at its agent: ${JSON.stringify(l.pointer)}`);
    assert.match(bound.run.stderr, new RegExp(`roster: ${SLUG} · sha256 ${expected.slice(0, 12)}`),
      "the run log does not say which agent text was handed over");
  });

  it("bound: the receipt names the slug and the body hash it ran under", () => {
    mustHaveRun(bound);
    const a = bound.receipt.agent;
    assert.ok(a, "a roster-bound mission's receipt names no agent");
    assert.equal(a.slug, SLUG);
    assert.equal(a.applied, true);
    assert.equal(a.body_sha256, expected);
    assert.equal(a.delivery, ROSTER_DELIVERY);
    assert.equal(a.main_thread_agent, false);
    const md = readFileSync(join(bound.repo, ".stwin", "receipt.md"), "utf8");
    assert.match(md, new RegExp(`${SLUG}.*${expected.slice(0, 12)}`), "receipt.md does not name the agent");
  });

  it("bound: the employee skill the mission always carried is still there", () => {
    mustHaveRun(bound);
    const skill = join(bound.repo, ".claude", "skills", "employee", "SKILL.md");
    assert.ok(existsSync(skill), "the roster agent replaced the employee skill instead of joining it");
    assert.match(readFileSync(skill, "utf8"), /Legal Counsel/);
  });

  it("no slug: no agent file, no pointer, no agent on the receipt — the old path", () => {
    mustHaveRun(unbound);
    const l = unbound.launches[0];
    assert.equal(l.agentsDir, false, "an unbound mission was handed an agents directory");
    assert.deepEqual(l.pointer, [], "an unbound mission's brief points at an agent");
    assert.equal("agent" in unbound.receipt, false, "an unbound mission's receipt names an agent");
    assert.doesNotMatch(unbound.run.stderr, /roster:/, "an unbound mission printed a roster line");
    assert.ok(existsSync(join(unbound.repo, ".claude", "skills", "employee", "SKILL.md")),
      "harness failure: the employee skill was not written on the old path either");
  });

  it("unknown slug: the mission runs, and the slug is refused by name — on stderr and on the receipt", () => {
    mustHaveRun(unknown);
    assert.match(unknown.run.stderr, /roster: chief-vibes-officer UNKNOWN to morning/,
      `the unknown slug was ignored in silence:\n${unknown.run.stderr.slice(-2000)}`);
    const a = unknown.receipt.agent;
    assert.ok(a, "the receipt of a mission whose slug was refused reads exactly like an unbound one");
    assert.equal(a.applied, false);
    assert.equal(a.refused, "unknown_roster_slug");
    assert.equal(a.slug, "chief-vibes-officer");
    assert.equal(unknown.launches[0].agentsDir, false, "an unknown slug still produced an agents directory");
  });
});

describe("the delivered file is the machine's, not a draft the participant was handed to edit", () => {
  it("the agent file is written read-only", () => {
    const { root } = plantedRoster();
    const repo = repoFixture();
    const out = materializeRosterAgent(EMP("canary"), repo, { root, home: HOME });
    assert.equal(out.applied, true);
    assert.equal(statSync(out.path).mode & 0o222, 0, "the delivered agent file is writable");
  });
});
