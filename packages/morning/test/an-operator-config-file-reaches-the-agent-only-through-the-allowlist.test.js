/**
 * AN OPERATOR CONFIG FILE REACHES THE AGENT'S GIT ONLY THROUGH THE ALLOWLIST.
 *
 * Audit v2 M8, sixth round (2026-10-21). The fifth round put the counted git
 * config pairs and git's own GIT_* variables on an allowlist and left the
 * config FILES open, with a stated reason: "with GIT_CONFIG_GLOBAL withheld
 * git reads the same operator files through HOME instead — so withholding
 * them changes no exposure". The verifier measured the reason false:
 *
 *   - a CI file named only by GIT_CONFIG_GLOBAL, holding
 *     `credential.helper = "!f(){ echo password=GLOBALFILE_SECRET; }; f"`,
 *     reached the agent's git, and withheldGitConfig() returned [] — the
 *     receipt would have said nothing was withheld;
 *   - $XDG_CONFIG_HOME/git/config carried `http.extraheader=X-Ci-Job:
 *     XDGFILE_SECRET` the same way, and SECURITY.md did not name that route;
 *   - SSH_ASKPASS was withheld but missing from the receipt's list.
 *
 * Now every stwin child's git reads one operator file: a copy morning writes
 * of the allowlisted system and global entries (lib/stwin.js
 * `operatorGitConfigFiles`, `agentGitConfigFile`), with GIT_CONFIG_NOSYSTEM=1.
 *
 * Observable, per test: the entries git itself lists (`git config --list
 * --show-origin`) under the environment a stwin child is handed, from any
 * origin other than the repository's own .git/config and the command line.
 * Broken: a planted value, or a non-allowlisted key, is among them; or a
 * withheld key is not named by withheldGitConfig. Healthy: exactly the
 * allowlisted CONTROL entries are, byte for byte, and every withheld key is
 * named without its value. Each route is first shown to deliver its plant to
 * a git run in the operator's own environment (HARNESS), so an absence is the
 * filter's work, not a fixture git never read.
 *
 * Mutations this file is meant to catch, each alone: GIT_CONFIG_GLOBAL passed
 * through again; agentGitConfigEnv dropped from childEnv (the controls
 * vanish); the allowlist check dropped from the file loop; the file entries
 * dropped from withheldFromChild; the copy written as command scope (env
 * pairs) instead of a file, which beats the repository's own user.email; the
 * /dev/null in allowedChildEnv; SSH_ASKPASS missing from the receipt's names.
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { allowedChildEnv, stwinChildEnv, withheldGitConfig, withheldEnvLine, GIT_CONFIG_FILES_UNREAD } from "../lib/stwin.js";
import { hermeticGit } from "./helpers/hermetic-git.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "..", "demo", "fixture");

const made = [];
const mk = (prefix) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(d);
  return d;
};

/** Every variable that decides which config git reads; each test starts from none of them. */
const ROUTED = ["HOME", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_PARAMETERS", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE"];
let saved = null;
function route(vars) {
  saved = {};
  for (const k of Object.keys(process.env)) if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(k)) saved[k] = process.env[k];
  for (const k of ROUTED) saved[k] = process.env[k];
  for (const k of Object.keys(saved)) delete process.env[k];
  for (const [k, v] of Object.entries(vars)) if (v !== undefined) process.env[k] = v;
}
function unroute() {
  if (!saved) return;
  for (const k of [...ROUTED, ...Object.keys(saved)]) delete process.env[k];
  for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  saved = null;
}

/**
 * The entries git lists under `env` in `repo` that came from an operator
 * file — any origin but the repository's own config and the command line.
 */
function operatorEntries(repo, env) {
  const r = spawnSync("git", ["config", "--list", "--show-origin", "-z"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(r.error, undefined, `HARNESS: git never started: ${r.error}`);
  assert.equal(r.status, 0, `HARNESS: git config did not run: ${r.stderr}`);
  const fields = r.stdout.split("\0");
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const origin = fields[i];
    if (origin === "command line:" || origin === "file:.git/config") continue;
    const nl = fields[i + 1].indexOf("\n");
    out.push(nl === -1 ? [fields[i + 1], null] : [fields[i + 1].slice(0, nl), fields[i + 1].slice(nl + 1)]);
  }
  return { entries: out, raw: r.stdout };
}

function newRepo() {
  const repo = mk("morning-cfgfile-repo-");
  execFileSync("git", ["init", "-q"], { cwd: repo });
  return repo;
}

/** The verifiers' attacks, as config-file lines. */
const ATTACK_FILE = [
  "[credential]",
  "\thelper = \"!f(){ echo password=PLANTEDF01; }; f\"",
  "[credential \"https://git.example\"]",
  "\thelper = store",
  "[core]",
  "\tsshCommand = sshpass -P Password: -v -p PLANTEDF02 ssh",
  "\taskPass = /planted/askpass-PLANTEDF03",
  "[url \"https://oauth2:PLANTEDF04@gitlab.com/\"]",
  "\tinsteadOf = https://gitlab.com/",
  "[url \"https://ci%40corp.example:PLANTEDF05@git.example/\"]",
  "\tpushInsteadOf = https://git.example/",
  "[http]",
  "\textraHeader = X-Ci-Job: PLANTEDF06",
  "[http \"https://ci.example/\"]",
  "\textraHeader = Authorization: Bearer PLANTEDF07",
  "[diff \"planted\"]",
  "\tcommand = /planted/diff",
  "[filter \"planted\"]",
  "\tclean = /planted/clean",
  "[commit]",
  "\tgpgSign = true",
  "[gpg]",
  "\tprogram = /planted/gpg",
  "[user]",
  "\tname = gh" + "p_PLANTEDF08abcdefghijklmnopqrstuvwxyz0123",
  "",
].join("\n");
const ATTACK_NAMES = ["git config credential.helper", "git config credential.https://git.example.helper",
  "git config core.sshcommand", "git config core.askpass", "git config url.https://[redacted]@gitlab.com/.insteadof",
  "git config url.https://[redacted]@git.example/.pushinsteadof", "git config http.extraheader",
  "git config http.https://ci.example/.extraheader", "git config diff.planted.command", "git config filter.planted.clean",
  "git config commit.gpgsign", "git config gpg.program", "git config user.name"];
const PLANTED = (ATTACK_FILE.match(/PLANTEDF\d\d/g) || []);
const CONTROL_FILE = "[user]\n\temail = agent@planted.example\n[init]\n\tdefaultBranch = main\n[pull]\n\trebase = true\n";
const CONTROLS = [["user.email", "agent@planted.example"], ["init.defaultbranch", "main"], ["pull.rebase", "true"]];

/**
 * Plant ATTACK_FILE and CONTROL_FILE by one route; prove git in the operator's
 * environment reads every planted value; then read what a stwin child's git reads.
 */
function attackBy(routeVars) {
  const repo = newRepo();
  const operator = operatorEntries(repo, process.env);
  const seen = PLANTED.filter((p) => operator.raw.includes(p));
  assert.deepEqual(seen, PLANTED, `HARNESS: git in the operator's environment does not read every planted value by this route:\n${operator.raw}`);
  for (const [k, v] of CONTROLS) {
    assert.ok(operator.entries.some(([ek, ev]) => ek === k && ev === v), `HARNESS: the control ${k} is not read by this route`);
  }
  const child = stwinChildEnv(repo);
  const inner = operatorEntries(repo, child);
  return { repo, child, inner, named: withheldGitConfig(process.env, {}, { repo }), line: withheldEnvLine(process.env, {}, { repo }) ?? "" };
}

function assertAllowlistOnly({ child, inner, named, line }, route) {
  const leaked = PLANTED.filter((p) => inner.raw.includes(p) || JSON.stringify(child).includes(p));
  assert.deepEqual(leaked, [], `${route}: a planted value reached the agent's git:\n${inner.raw}`);
  assert.deepEqual(inner.entries, CONTROLS,
    `${route}: the agent's git reads something other than exactly the allowlisted controls from operator files:\n${JSON.stringify(inner.entries)}`);
  const silent = ATTACK_NAMES.filter((n) => !named.includes(n));
  assert.deepEqual(silent, [], `${route}: withheld and never named:\n${silent.join("\n")}\n--- named:\n${named.join("\n")}`);
  const printed = PLANTED.filter((p) => named.join("\n").includes(p) || line.includes(p));
  assert.deepEqual(printed, [], `${route}: a withheld value was printed:\n${line}`);
  const wrongly = CONTROLS.map(([k]) => `git config ${k}`).filter((n) => named.includes(n));
  assert.deepEqual(wrongly, [], `${route}: an allowlisted control was reported withheld: ${wrongly.join(", ")}`);
  assert.equal(child.GIT_CONFIG_NOSYSTEM, "1", `${route}: the agent's git still reads the system file`);
}

describe("an operator config file reaches the agent's git only through the allowlist", () => {
  after(() => { unroute(); for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } } });
  afterEach(unroute);

  it("F1 a file named only by GIT_CONFIG_GLOBAL (the verifier's credential.helper): withheld and named; the allowlisted entries still reach the agent", () => {
    const dir = mk("morning-cfgfile-global-");
    const file = join(dir, "ci.gitconfig");
    writeFileSync(file, ATTACK_FILE + CONTROL_FILE);
    route({ HOME: mk("morning-cfgfile-emptyhome-"), GIT_CONFIG_GLOBAL: file, GIT_CONFIG_NOSYSTEM: "1" });
    assertAllowlistOnly(attackBy(), "GIT_CONFIG_GLOBAL");
  });

  it("F2 $XDG_CONFIG_HOME/git/config (the verifier's http.extraheader): withheld and named", () => {
    const xdg = mk("morning-cfgfile-xdg-");
    mkdirSync(join(xdg, "git"));
    writeFileSync(join(xdg, "git", "config"), ATTACK_FILE + CONTROL_FILE);
    route({ HOME: mk("morning-cfgfile-emptyhome-"), XDG_CONFIG_HOME: xdg, GIT_CONFIG_NOSYSTEM: "1" });
    assertAllowlistOnly(attackBy(), "XDG_CONFIG_HOME");
  });

  it("F3 ~/.gitconfig, the attacks behind include.path: withheld and named, include.path itself too", () => {
    const home = mk("morning-cfgfile-home-");
    writeFileSync(join(home, "attacks.inc"), ATTACK_FILE);
    writeFileSync(join(home, ".gitconfig"), `[include]\n\tpath = ${join(home, "attacks.inc")}\n${CONTROL_FILE}`);
    route({ HOME: home, GIT_CONFIG_NOSYSTEM: "1" });
    const r = attackBy();
    assertAllowlistOnly(r, "HOME include.path");
    assert.ok(r.named.includes("git config include.path"), `include.path was not named:\n${r.named.join("\n")}`);
  });

  it("F4 the system file (GIT_CONFIG_SYSTEM): safe.directory still reaches the agent; a filter driver does not; the child reads no system file", () => {
    const dir = mk("morning-cfgfile-system-");
    const sys = join(dir, "gitconfig");
    writeFileSync(sys, "[safe]\n\tdirectory = /work\n[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n\tsmudge = /planted/smudge-PLANTEDF09\n");
    route({ HOME: mk("morning-cfgfile-emptyhome-"), GIT_CONFIG_SYSTEM: sys, GIT_CONFIG_GLOBAL: "/dev/null" });
    const repo = newRepo();
    assert.ok(operatorEntries(repo, process.env).raw.includes("PLANTEDF09"), "HARNESS: git in the operator's environment does not read the system file");
    const child = stwinChildEnv(repo);
    const inner = operatorEntries(repo, child);
    assert.deepEqual(inner.entries, [["safe.directory", "/work"]], `the agent's git reads more or less than the system safe.directory:\n${inner.raw}`);
    assert.ok(!("GIT_CONFIG_SYSTEM" in child), "the operator's system file is still named to the agent");
    assert.equal(child.GIT_CONFIG_NOSYSTEM, "1", "the agent's git still reads a system file");
    const named = withheldGitConfig(process.env, {}, { repo });
    const silent = ["git config filter.lfs.clean", "git config filter.lfs.smudge"].filter((n) => !named.includes(n));
    assert.deepEqual(silent, [], `withheld and never named: ${silent.join(", ")}`);
  });

  it("F5 the repository's own user.email still outranks the operator's: the copy is global scope, not command scope", () => {
    const dir = mk("morning-cfgfile-scope-");
    const file = join(dir, "g");
    writeFileSync(file, "[user]\n\temail = operator@planted.example\n\tname = Operator\n");
    route({ HOME: mk("morning-cfgfile-emptyhome-"), GIT_CONFIG_GLOBAL: file, GIT_CONFIG_NOSYSTEM: "1" });
    const repo = newRepo();
    execFileSync("git", ["config", "user.email", "repo@planted.example"], { cwd: repo });
    const ask = (env, key) => spawnSync("git", ["config", key], { cwd: repo, env, encoding: "utf8" });
    assert.equal(ask(process.env, "user.email").stdout.trim(), "repo@planted.example", "HARNESS: the repository's user.email does not win for the operator");
    const child = stwinChildEnv(repo);
    assert.equal(ask(child, "user.email").stdout.trim(), "repo@planted.example", "the operator's user.email now outranks the repository's own in the agent's git");
    assert.equal(ask(child, "user.name").stdout.trim(), "Operator", "CONTROL: the operator's user.name did not reach the agent's git");
  });

  it("F6 an allowlisted value comes back byte for byte — quotes, backslashes, a comment character", () => {
    const value = "Ana \"the\" O'Neil \\ #1; ok\tdone";
    const dir = mk("morning-cfgfile-quote-");
    const file = join(dir, "g");
    execFileSync("git", ["config", "--file", file, "user.name", value]);
    route({ HOME: mk("morning-cfgfile-emptyhome-"), GIT_CONFIG_GLOBAL: file, GIT_CONFIG_NOSYSTEM: "1" });
    const repo = newRepo();
    const child = stwinChildEnv(repo);
    const r = spawnSync("git", ["config", "user.name"], { cwd: repo, env: child, encoding: "utf8" });
    assert.equal(r.status, 0, `HARNESS: git config did not run: ${r.stderr}`);
    assert.equal(r.stdout.replace(/\n$/, ""), value);
  });

  it("F7 a config file git cannot read hands the agent NO operator file, and says so", () => {
    const dir = mk("morning-cfgfile-broken-");
    const file = join(dir, "g");
    writeFileSync(file, "[credential]\n\thelper = store\n[user\n\temail = broken\n");
    const repo = newRepo();
    route({ HOME: mk("morning-cfgfile-emptyhome-"), GIT_CONFIG_GLOBAL: file, GIT_CONFIG_NOSYSTEM: "1" });
    assert.notEqual(spawnSync("git", ["config", "--list"], { cwd: repo, env: process.env }).status, 0, "HARNESS: git reads the malformed file");
    const child = stwinChildEnv(repo);
    assert.equal(child.GIT_CONFIG_GLOBAL, "/dev/null", "an unreadable operator config was not replaced by none");
    assert.equal(child.GIT_CONFIG_NOSYSTEM, "1");
    assert.ok(withheldGitConfig(process.env, {}, { repo }).includes(GIT_CONFIG_FILES_UNREAD), "the unreadable files were not named as withheld");
  });

  it("F8 a child that gets only allowedChildEnv (the planner) reads no operator config file at all", () => {
    const home = mk("morning-cfgfile-home-");
    writeFileSync(join(home, ".gitconfig"), ATTACK_FILE + CONTROL_FILE);
    route({ HOME: home });
    const repo = newRepo();
    assert.ok(operatorEntries(repo, process.env).raw.includes("PLANTEDF01"), "HARNESS: ~/.gitconfig is not read");
    const inner = operatorEntries(repo, allowedChildEnv(process.env));
    assert.deepEqual(inner.entries, [], `the planner's git reads operator config:\n${inner.raw}`);
  });

  it("F9 SSH_ASKPASS and SSH_ASKPASS_REQUIRE are named with the withheld git configuration (the receipt's list), not only on the launch line", () => {
    route({ HOME: mk("morning-cfgfile-emptyhome-"), GIT_CONFIG_GLOBAL: "/dev/null", SSH_ASKPASS: "/planted/askpass-PLANTEDF10", SSH_ASKPASS_REQUIRE: "force" });
    const repo = newRepo();
    const child = stwinChildEnv(repo);
    assert.ok(!("SSH_ASKPASS" in child) && !("SSH_ASKPASS_REQUIRE" in child), "SSH_ASKPASS reached the agent");
    const named = withheldGitConfig(process.env, {}, { repo });
    const silent = ["SSH_ASKPASS", "SSH_ASKPASS_REQUIRE"].filter((n) => !named.includes(n));
    assert.deepEqual(silent, [], `not on the receipt's list: ${silent.join(", ")}\n${named.join("\n")}`);
    assert.ok(!named.join("\n").includes("PLANTEDF10"), "a value was named");
  });
});

describe("the receipt of a real run names what the operator's config FILE held and the agent did not get", () => {
  let run;
  let restoreGit = () => {};
  const prev = {};
  const KEEP = ["HOME", "MORNING_CREDENTIAL_STORE", "GIT_CONFIG_GLOBAL", "SSH_ASKPASS"];
  const g = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

  before(async () => {
    for (const k of KEEP) prev[k] = process.env[k];
    restoreGit = hermeticGit();
    const home = mk("morning-cfgfile-receipt-home-");
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    const r = mk("morning-cfgfile-receipt-repo-");
    cpSync(FIXTURE, r, { recursive: true });
    g(r, "init", "-q", ".");
    g(r, "add", "-A");
    g(r, "commit", "-q", "-m", "broken divide()");
    // The operator's CI file, planted after the fixture is committed.
    const file = join(mk("morning-cfgfile-receipt-ci-"), "ci.gitconfig");
    writeFileSync(file, "[credential]\n\thelper = \"!f(){ echo password=PLANTEDF11; }; f\"\n[http]\n\textraHeader = X-Ci-Job: PLANTEDF12\n");
    process.env.GIT_CONFIG_GLOBAL = file;
    process.env.SSH_ASKPASS = "/planted/askpass-PLANTEDF13";
    const { runMission } = await import("../lib/run.js");
    const out = await runMission({ repo: r, goal: "fix divide() so zero division raises ValueError", demo: true, cloud: false });
    run = { repo: r, out, home };
  });
  after(() => {
    restoreGit();
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
  });

  it("R1 receipt.json and receipt.md name credential.helper, http.extraheader and SSH_ASKPASS — never a value", () => {
    assert.equal(run.out.ok, true, `HARNESS: the demo run did not complete, so there is no receipt to read: ${run.out.phase} ${run.out.error || ""}`);
    const p = join(run.repo, ".stwin", "receipt.json");
    assert.ok(existsSync(p), `HARNESS: runMission wrote no receipt (${p})`);
    const json = readFileSync(p, "utf8");
    const md = readFileSync(join(run.repo, ".stwin", "receipt.md"), "utf8");
    const withheld = JSON.parse(json).observed?.agent_git_config_withheld;
    assert.ok(Array.isArray(withheld), `the receipt records no withheld git config: ${JSON.stringify(withheld)}`);
    const expected = ["git config credential.helper", "git config http.extraheader", "SSH_ASKPASS"];
    const missing = expected.filter((n) => !withheld.includes(n));
    assert.deepEqual(missing, [], `withheld and not on the receipt: ${missing.join(", ")}\n${JSON.stringify(withheld)}`);
    for (const [what, text] of [["receipt.json", json], ["receipt.md", md]]) {
      assert.ok(!/PLANTEDF1[123]/.test(text), `a withheld value is in ${what}`);
    }
  });
});
