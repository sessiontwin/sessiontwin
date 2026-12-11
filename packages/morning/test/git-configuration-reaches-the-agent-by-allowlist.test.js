/**
 * GIT CONFIGURATION REACHES THE AGENT BY ALLOWLIST, NOT DENYLIST.
 *
 * Audit v2 M8, fifth round (2026-10-21). Four verifier rounds each found a
 * spelling of a credential the denylist in lib/stwin.js did not know, and the
 * fourth round's verifier found three more: `core.sshCommand=expect -c '...
 * send <secret>'`, `credential.helper=store` (guarded by nothing — every
 * fixture carried `password=`, which the value masker caught on its own), and
 * the masker's sshpass row. CTO decision: stop chasing spellings. A counted
 * git config pair reaches a stwin child only when its key is on a short
 * allowlist and its value has that key's shape; git's own GIT_* variables
 * follow the same rule. Everything else is withheld and NAMED — on the
 * launch line, in `morning doctor`, and on the mission's receipt — never its
 * value.
 *
 * Observable, per test:
 *   A1  the exact set of `command line:` keys git reads under the environment
 *       a stwin child is handed. Healthy: precisely the allowlisted controls.
 *       Broken (a filter that passes a key it should not): any attack key is
 *       in that set. A filter that drops everything fails too: the controls
 *       are missing from it.
 *   A2  which GIT_* names are in the child environment. Healthy: identity,
 *       GIT_TERMINAL_PROMPT and a GIT_* name git does not read; none of git's
 *       program-running or repository-moving names.
 *   A3  secret env names with a digit straight after the word (PWD2, PASS1),
 *       which the fourth round's claim covered and no test planted.
 *   A4  receipt.json and receipt.md of a real `runMission`: the withheld names
 *       are on it, no planted value is, and no home directory is.
 *
 * Mutations this file is meant to catch, each alone: dropping the allowlist
 * filter (`gitPairAllowed` passing any key without a credential-shaped
 * value), dropping the value-shape check, dropping `gitEnvWithheld`, the
 * digit lookaheads in SECRET_ENV_NAME, and the run.js hand-off of the
 * withheld names to the receipt.
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stwinChildEnv, withheldFromChild, withheldEnvLine, withheldGitConfig } from "../lib/stwin.js";
import { hermeticGit } from "./helpers/hermetic-git.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "..", "demo", "fixture");

let repo;
let saved = null;

function plantVars(vars) {
  saved = saved || {};
  for (const k of Object.keys(vars)) if (!(k in saved)) saved[k] = process.env[k];
  Object.assign(process.env, vars);
}
function restoreVars() {
  for (const [k, v] of Object.entries(saved || {})) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  saved = null;
}
function pairVars(pairs) {
  const vars = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([k, v], i) => {
    vars[`GIT_CONFIG_KEY_${i}`] = k;
    vars[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return vars;
}

/** The `command line:` keys git reads under `env`, in order — or a harness failure. */
function commandLineKeys(env) {
  const r = spawnSync("git", ["config", "--list", "--show-origin", "-z"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(r.error, undefined, `HARNESS: git never started: ${r.error}`);
  assert.equal(r.status, 0, `HARNESS: git config did not run: ${r.stderr}`);
  const fields = r.stdout.split("\0");
  const keys = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === "command line:") keys.push(fields[i + 1].split("\n")[0]);
  }
  return { keys, raw: r.stdout };
}

/**
 * Every input the verifiers used against the denylist, and the rest of what
 * runs a program. Each is a key no allowlist entry names, or an allowlisted key
 * with a value outside its shape. `named` is how the launch line prints it.
 */
const ATTACKS = [
  // sshpass variants, and expect typing a password ssh asks for.
  { key: "core.sshCommand", value: "sshpass -Password: -p PLANTEDA01 ssh h" },
  { key: "core.sshCommand", value: "sshpass -P 'Pass word:' -p PLANTEDA02 ssh" },
  { key: "core.sshCommand", value: "expect -c 'spawn ssh h; expect assword; send PLANTEDA03\\r; interact'" },
  { key: "core.sshCommand", value: "sshpass -e ssh" },
  // credential helpers with no `password=` in them — the rule nothing guarded.
  { key: "credential.helper", value: "store" },
  { key: "credential.helper", value: "/usr/local/bin/corp-helper get" },
  { key: "Credential.Helper", value: "cache --timeout=PLANTEDA04" },
  { key: "credential.https://git.example.helper", value: "!f() { echo password=PLANTEDA05; }; f" },
  // a token in an insteadOf KEY, with and without a user, and %40 userinfo.
  { key: "url.https://PLANTEDA06@git.example/.insteadOf", value: "https://git.example/", named: "url.https://[redacted]@git.example/.insteadOf" },
  { key: "url.https://oauth2:PLANTEDA07@gitlab.com/.insteadOf", value: "https://gitlab.com/", named: "url.https://[redacted]@gitlab.com/.insteadOf" },
  { key: "url.https://ci%40corp.example:PLANTEDA08@git.example/.pushInsteadOf", value: "https://git.example/", named: "url.https://[redacted]@git.example/.pushInsteadOf" },
  { key: "remote.origin.url", value: "https://ci%40corp.example:PLANTEDA09@git.example/o/r" },
  // extra headers, with no shape any masker knows and with one it does.
  { key: "http.extraHeader", value: "X-Ci-Job: PLANTEDA10" },
  { key: "http.https://ci.example/.extraHeader", value: "Authorization: Bearer PLANTEDA11" },
  // the rest of what names a program or another config file.
  { key: "core.askPass", value: "/planted/askpass-PLANTEDA12" },
  { key: "include.path", value: "/planted/PLANTEDA13.gitconfig" },
  { key: "includeIf.gitdir:/.path", value: "/planted/PLANTEDA14.gitconfig" },
  { key: "core.editor", value: "planted-editor" },
  { key: "core.pager", value: "planted-pager" },
  { key: "core.hooksPath", value: "/planted/hooks" },
  { key: "core.fsmonitor", value: "/planted/fsmonitor" },
  { key: "gpg.program", value: "/planted/gpg" },
  { key: "diff.planted.command", value: "/planted/diff" },
  { key: "merge.planted.driver", value: "/planted/merge %O %A %B" },
  { key: "filter.planted.clean", value: "/planted/clean" },
  { key: "alias.planted", value: "!planted-command" },
  // an allowlisted name under a subsection is not that name.
  { key: "user.planted.name", value: "subsection" },
  // allowlisted keys whose value is outside the key's shape.
  { key: "pull.rebase", value: "interactive" },
  { key: "core.autocrlf", value: "!planted-command" },
  { key: "user.name", value: "gh" + "p_PLANTEDA15abcdefghijklmnopqrstuvwxyz0123" },
  { key: "user.email", value: "agent@planted.example\n[credential]\n\thelper = store" },
];
const CONTROLS = [
  ["user.name", "Planted Agent"],
  ["user.email", "agent@planted.example"],
  ["core.autocrlf", "input"],
  ["init.defaultBranch", "main"],
  ["pull.rebase", "true"],
  ["merge.conflictStyle", "zdiff3"],
  ["safe.directory", "/work"],
];
const PLANTED = ATTACKS.flatMap(({ key, value }) => `${key} ${value}`.match(/PLANTEDA\d\d/g) || []);

describe("git configuration reaches the agent by allowlist, not denylist", () => {
  before(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "morning-git-allowlist-")));
    execFileSync("git", ["init", "-q"], { cwd: repo });
  });
  after(() => rmSync(repo, { recursive: true, force: true }));
  afterEach(restoreVars);

  it("A1 every input the verifiers used is withheld — git reads exactly the allowlisted controls, and each withheld key is named, never its value", () => {
    plantVars(pairVars([...ATTACKS.map(({ key, value }) => [key, value]), ...CONTROLS]));
    // HARNESS: the operator's own git reads every planted pair, so an absent one is the filter's work.
    const outer = commandLineKeys(process.env);
    assert.equal(outer.keys.length, ATTACKS.length + CONTROLS.length,
      `HARNESS: git does not read every planted pair even in the operator's environment:\n${outer.keys.join("\n")}`);
    assert.ok(PLANTED.length >= 14 && PLANTED.every((p) => outer.raw.includes(p)), "HARNESS: a planted value is not in the operator's git config");

    const child = stwinChildEnv(repo);
    const inner = commandLineKeys(child);
    // git prints section and variable lower-cased.
    const expected = CONTROLS.map(([k]) => k.toLowerCase());
    assert.deepEqual(inner.keys, expected,
      `the agent's git reads something other than exactly the allowlisted controls:\n${inner.keys.join("\n")}`);
    const wire = JSON.stringify(child);
    assert.deepEqual(PLANTED.filter((p) => wire.includes(p) || inner.raw.includes(p)), [], "a planted value reached the agent");

    const named = withheldFromChild(process.env);
    const silent = [...new Set(ATTACKS.map((a) => `git config ${a.named || a.key}`))].filter((n) => !named.includes(n));
    assert.deepEqual(silent, [], `withheld and never named:\n${silent.join("\n")}\n--- named:\n${named.join("\n")}`);
    const line = withheldEnvLine(process.env) ?? "";
    assert.deepEqual(PLANTED.filter((p) => line.includes(p) || named.join("\n").includes(p)), [],
      `a withheld value (or the credential in a withheld key) was printed:\n${line}`);
    // Controls are not reported as withheld.
    const wrongly = CONTROLS.map(([k]) => `git config ${k}`).filter((n) => withheldGitConfig(process.env).filter((x) => x === n).length
      > ATTACKS.filter((a) => `git config ${a.named || a.key}` === n).length);
    assert.deepEqual(wrongly, [], `an allowlisted control was reported withheld: ${wrongly.join(", ")}`);
  });

  it("A2 git's own variables follow the same allowlist: what runs a program or moves the repository is withheld and named; identity and a name git does not read still pass", () => {
    const WITHHELD = {
      GIT_SSH_COMMAND: "expect -c 'spawn ssh h; expect assword; send PLANTEDB01\\r'",
      GIT_SSH: "/planted/ssh-PLANTEDB02",
      GIT_ASKPASS: "/planted/askpass",
      GIT_EDITOR: "planted-editor",
      GIT_SEQUENCE_EDITOR: "planted-editor",
      GIT_PAGER: "planted-pager",
      GIT_EXTERNAL_DIFF: "/planted/diff",
      GIT_PROXY_COMMAND: "/planted/proxy",
      GIT_EXEC_PATH: "/planted/exec-path",
      GIT_TEMPLATE_DIR: "/planted/templates",
      GIT_DIR: "/planted/other/.git",
      GIT_WORK_TREE: "/planted/other",
      GIT_INDEX_FILE: "/planted/index",
      GIT_TRACE_CURL: "/planted/curl-trace",
      GIT_ALLOW_PROTOCOL: "ext",
      GIT_SSL_NO_VERIFY: "1",
    };
    const PASSED = {
      GIT_AUTHOR_NAME: "Planted Agent",
      GIT_AUTHOR_EMAIL: "agent@planted.example",
      GIT_COMMITTER_NAME: "Planted Agent",
      GIT_COMMITTER_EMAIL: "agent@planted.example",
      GIT_TERMINAL_PROMPT: "0",
      // Not git's: read by some other tool, and judged by the family rule.
      GIT_AUTHORS_FILE: "authors.txt",
    };
    plantVars({ ...WITHHELD, ...PASSED });
    const child = stwinChildEnv(repo);
    const reached = Object.keys(WITHHELD).filter((k) => k in child);
    assert.deepEqual(reached, [], `git variables outside the allowlist reached the agent: ${reached.join(", ")}`);
    const lost = Object.keys(PASSED).filter((k) => child[k] !== PASSED[k]);
    assert.deepEqual(lost, [], `CONTROL: allowlisted or non-git names no longer reach the agent: ${lost.join(", ")}`);
    const named = withheldGitConfig(process.env);
    const silent = Object.keys(WITHHELD).filter((k) => !named.includes(k));
    assert.deepEqual(silent, [], `withheld and never named: ${silent.join(", ")}`);
    const line = withheldEnvLine(process.env) ?? "";
    assert.ok(!/PLANTEDB0/.test(line), `a withheld value was printed:\n${line}`);
  });

  it("A3 a secret env name with a digit straight after the word — PWD2, PASS1, PAT3 — is withheld; BYPASS2 and COMPASS1 are not secrets", () => {
    const SECRETS = { MORNING_DB_PWD2: "PLANTEDC01", MORNING_DB_PASS1: "PLANTEDC02", NODE_GH_PAT3: "PLANTEDC03", MORNING_PWD10: "PLANTEDC04" };
    const LOOKALIKES = { MORNING_BYPASS2: "1", MORNING_COMPASS1_DIR: "/srv/compass" };
    plantVars({ ...SECRETS, ...LOOKALIKES });
    const child = stwinChildEnv(repo);
    const leaked = Object.keys(SECRETS).filter((k) => k in child || JSON.stringify(child).includes(SECRETS[k]));
    assert.deepEqual(leaked, [], `secret names with a digit after the word reached the agent: ${leaked.join(", ")}`);
    const lost = Object.keys(LOOKALIKES).filter((k) => child[k] !== LOOKALIKES[k]);
    assert.deepEqual(lost, [], `CONTROL: look-alikes were withheld: ${lost.join(", ")}`);
  });
});

describe("the receipt of a real run names the git configuration the agent did not get", () => {
  const made = [];
  let run;
  let restoreGit = () => {};
  const prevHome = process.env.HOME;
  const prevStore = process.env.MORNING_CREDENTIAL_STORE;
  const g = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

  before(async () => {
    restoreGit = hermeticGit();
    const home = mkdtempSync(join(tmpdir(), "morning-allowlist-home-"));
    made.push(home);
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    const r = mkdtempSync(join(tmpdir(), "morning-allowlist-repo-"));
    made.push(r);
    cpSync(FIXTURE, r, { recursive: true });
    g(r, "init", "-q", ".");
    g(r, "add", "-A");
    g(r, "commit", "-q", "-m", "broken divide()");
    // Planted AFTER the fixture is committed: these are the operator's
    // environment at launch. The home-directory key is planted under the
    // HOME this run uses, which is what os.homedir() reads.
    plantVars({
      ...pairVars([
        ["credential.helper", "store"],
        ["url.https://PLANTEDD01@git.example/.insteadOf", "https://git.example/"],
        ["core.sshCommand", "expect -c 'send PLANTEDD02'"],
        [`url.${home}/mirror/.insteadOf`, "https://git.example/"],
        ["user.email", "agent@planted.example"],
      ]),
      GIT_SSH_COMMAND: "sshpass -p PLANTEDD03 ssh",
    });
    const { runMission } = await import("../lib/run.js");
    const out = await runMission({ repo: r, goal: "fix divide() so zero division raises ValueError", demo: true, cloud: false });
    run = { repo: r, out, home };
  });
  after(() => {
    restoreVars();
    restoreGit();
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevStore === undefined) delete process.env.MORNING_CREDENTIAL_STORE; else process.env.MORNING_CREDENTIAL_STORE = prevStore;
    for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
  });

  it("A4 receipt.json and receipt.md carry the withheld names — never a value, never the home directory", () => {
    assert.equal(run.out.ok, true, `HARNESS: the demo run did not complete, so there is no receipt to read: ${run.out.phase} ${run.out.error || ""}`);
    const p = join(run.repo, ".stwin", "receipt.json");
    assert.ok(existsSync(p), `HARNESS: runMission wrote no receipt (${p})`);
    const json = readFileSync(p, "utf8");
    const md = readFileSync(join(run.repo, ".stwin", "receipt.md"), "utf8");
    const withheld = JSON.parse(json).observed?.agent_git_config_withheld;
    assert.ok(Array.isArray(withheld), `the receipt records no withheld git config: ${JSON.stringify(withheld)}`);
    const expected = ["git config credential.helper", "git config url.https://[redacted]@git.example/.insteadOf",
      "git config core.sshCommand", "git config url.~/mirror/.insteadOf", "GIT_SSH_COMMAND"];
    const missing = expected.filter((n) => !withheld.includes(n));
    assert.deepEqual(missing, [], `withheld and not on the receipt: ${missing.join(", ")}\n${JSON.stringify(withheld)}`);
    assert.ok(!withheld.includes("git config user.email"), "an allowlisted pair is on the receipt as withheld");
    for (const [what, text] of [["receipt.json", json], ["receipt.md", md]]) {
      assert.ok(!/PLANTEDD0/.test(text), `a withheld value is in ${what}`);
      assert.ok(!text.includes(run.home), `the home directory is in ${what}`);
    }
    // The count is the operator's whole environment, not only what was planted
    // here (a harness may carry GIT_EDITOR or GIT_ASKPASS of its own).
    const row = md.split("\n").find((l) => l.startsWith("| Git config withheld from the agent |")) || "";
    assert.match(row, new RegExp(`\\| ${withheld.length} — `), `receipt.md does not show the withheld git config:\n${md}`);
    const unshown = expected.filter((n) => !row.includes(`\`${n}\``));
    assert.deepEqual(unshown, [], `withheld and not in receipt.md: ${unshown.join(", ")}\n${row}`);
  });
});
