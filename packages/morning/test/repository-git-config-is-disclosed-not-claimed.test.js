/**
 * THE PROJECT'S OWN GIT CONFIG IS DISCLOSED, NOT CLAIMED.
 *
 * Audit v2 M8, CTO decision (2026-10-21). Two rounds overrode the credential
 * keys of the repository's own git configuration (.git/config,
 * config.worktree, includes, submodules, nested repositories) for the agent's
 * git, and named each one on the launch line and the receipt as neutralised.
 * The verifier found those names false under realistic inputs (a
 * `transport::address` URL, a symlinked .git, a path-case extraheader key,
 * `ext::` with protocol.ext.allow), and the agent runs as the same OS user and
 * can read those files anyway. The machinery was removed. What stands in its
 * place is a sentence, and this file guards it at both layers:
 *
 *   PROSE (D1-D3): README.md and SECURITY.md carry the disclosure, and no
 *   sentence in either claims a repository-scope key is protected. Rule 9:
 *   both guards are run against re-formatted restatements (a line wrap,
 *   backticks, extra asterisks) — the disclosure must still be found, the
 *   forbidden claim must still be caught — so they pin meaning, not layout.
 *
 *   PRODUCT (B1, R1): with credentials planted in local and worktree scope,
 *   no withheld list, launch line or receipt names a --local/--worktree key or
 *   says it was neutralised/overridden — and the agent's git still reads the
 *   planted key (the disclosure is TRUE, not just printed). Observable that
 *   distinguishes the reverted behaviour from this one: under the reverted
 *   code `git config --get <key>` in the agent's environment printed morning's
 *   empty reset and the names list held `git config --local <key>`; here it
 *   prints the planted value and the list holds no such name. Control in each:
 *   a credential helper in the operator's GLOBAL file IS named, so an empty
 *   list is not mistaken for a list never computed (rule 11).
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stwinChildEnv, withheldGitConfig, withheldEnvLine } from "../lib/stwin.js";
import { hermeticGit } from "./helpers/hermetic-git.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const FIXTURE = join(ROOT, "demo", "fixture");

const DISCLOSURE = "Credentials stored in the project's own git configuration (.git/config, includes, submodules) "
  + "are available to the employee's git and to the employee itself; morning does not filter them. "
  + "Keep tokens out of repository config (use a credential helper in your global config, which morning withholds).";

/** Prose as meaning: no markdown emphasis or code marks, one space, lower case. */
function normalise(text) {
  return String(text)
    .replace(/[`*]/g, "")
    .replace(/(^|[\s(])_+|_+(?=[\s).,;:]|$)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
const discloses = (text) => normalise(text).includes(normalise(DISCLOSURE));

/** A sentence about the repository's own config… */
const REPOSITORY_SCOPE = /\.git\/config|config\.worktree|\.git\/modules|\.gitmodules|--local\b|--worktree\b|\blocal[- ]scope|\bworktree[- ]scope|repository[- ]scope|repository'?s own (?:git )?config|repository config|project'?s own git config|\bsubmodules?\b/;
/** …that says it is protected. */
const PROTECTION_CLAIM = /neutrali[sz]|overridden|\b(?:is|are) reset\b|\bemptied\b|\bnot used\b|never sent|sends? (?:it )?nothing|refused by git|withheld from the agent|\bfiltered for the agent/;
/** The sentences of `text` that claim a repository-scope key is protected. */
function repositoryClaims(text) {
  return normalise(text)
    .split(/(?<=[.;!?])\s+/)
    .filter((s) => REPOSITORY_SCOPE.test(s) && PROTECTION_CLAIM.test(s));
}

const DOCS = ["README.md", "SECURITY.md"];
const read = (f) => readFileSync(join(ROOT, f), "utf8");

describe("the project's own git config: the disclosure is in the docs, and no protection is claimed", () => {
  it("D1 README.md and SECURITY.md each carry the disclosure sentence", () => {
    for (const f of DOCS) assert.ok(discloses(read(f)), `${f} does not carry the disclosure:\n${DISCLOSURE}`);
  });

  it("D2 the disclosure guard reads meaning: a re-wrapped, back-ticked, starred restatement is found; a weakened one is not", () => {
    const rewrapped = "Credentials **stored** in the project's own git\nconfiguration (`.git/config`, includes,\n  submodules) are available to the employee's git and to the employee itself;\nmorning does *not* filter them. Keep tokens out of repository config (use a credential helper in your global config,\nwhich morning withholds).";
    assert.ok(discloses(rewrapped), "the guard pins layout: a re-formatted disclosure was not recognised");
    const weakened = rewrapped.replace("morning does *not* filter them", "morning filters them");
    assert.ok(!discloses(weakened), "the guard accepted a disclosure that says the opposite");
    const dropped = rewrapped.replace(/Keep tokens[\s\S]*$/, "");
    assert.ok(!discloses(dropped), "the guard accepted a disclosure without its advice");
  });

  it("D3 no sentence in README.md or SECURITY.md claims a repository-scope key is protected", () => {
    for (const f of DOCS) {
      const claims = repositoryClaims(read(f));
      assert.deepEqual(claims, [], `${f} still claims repository-scope protection:\n${claims.join("\n")}`);
    }
  });

  it("D3b the claim guard catches the removed claims however they are formatted", () => {
    // The README sentence the reverted round shipped, verbatim and re-formatted.
    const removed = "The repository's own\n`.git/config` and `.git/config.worktree` still apply — they are the\nrepository's, and its `user.email` outranks yours — but the keys in them that\nhand git a credential are overridden for the agent's git and named (`git\nconfig --local <key>`): credential helpers, `core.askPass`, extra headers and\ncookie files are emptied.";
    assert.ok(repositoryClaims(removed).length > 0, "the guard missed the removed README claim");
    for (const restated of [
      "Each key in the **repository's own config** that carries a credential is ***neutralised*** for the agent's git.",
      "A credential helper in .git/config\n   is  `neutralized`\nfor the agent.",
      "Credentials in local scope are __overridden__ at command scope.",
      "A token in a submodule's URL is refused by git before it connects.",
      "`git config --local credential.helper` is withheld from the agent.",
    ]) assert.ok(repositoryClaims(restated).length > 0, `the guard missed a restated claim: ${restated}`);
    // And it does not fire on the disclosure itself, or on the operator's files.
    assert.deepEqual(repositoryClaims(DISCLOSURE), []);
    assert.deepEqual(repositoryClaims("A credential helper in your global config is withheld from the agent and named."), []);
  });
});

// ── product: plant credentials in the repository's own config ───────────────

const made = [];
const mk = (prefix) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(d);
  return d;
};
const ROUTED = ["HOME", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_PARAMETERS", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_TERMINAL_PROMPT", "GIT_DIR", "GIT_WORK_TREE"];

/** What morning prints and records about a repository's config, as one list of strings. */
function sayings(repo) {
  const withheld = withheldGitConfig(process.env, {}, { repo });
  const line = withheldEnvLine(process.env, {}, { repo }) ?? "";
  return { withheld, line };
}

const LOCAL_KEYS = [
  ["http.https://github.com/.extraheader", "AUTHORIZATION: basic PLANTEDB01"],
  ["remote.origin.url", "https://x-access-token:PLANTEDB02@github.com/o/r.git"],
  ["core.askPass", "/bin/echo"],
];
const WORKTREE_KEY = ["credential.helper", "!f(){ echo password=PLANTEDB03; }; f"];
const NO_CLAIM = /--local\b|--worktree\b|neutrali[sz]|overridden|repository'?s own credential/i;
const PLANT = /PLANTEDB0[123]|PLANTEDR0[123]|PLANTEDG0[12]/;

function plantRepository(repo, run) {
  for (const [k, v] of LOCAL_KEYS) run(repo, "config", k, v);
  run(repo, "config", "extensions.worktreeConfig", "true");
  run(repo, "config", "--worktree", ...WORKTREE_KEY);
}

describe("a credential in the project's own git config is neither named nor claimed, and the agent's git reads it", () => {
  const saved = {};
  before(() => {
    for (const k of Object.keys(process.env)) if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(k)) saved[k] = process.env[k];
    for (const k of ROUTED) saved[k] = process.env[k];
    for (const k of Object.keys(saved)) delete process.env[k];
    const g = join(mk("morning-disclosed-global-"), "gitconfig");
    // CONTROL: the operator's own helper, which morning withholds and names.
    writeFileSync(g, "[credential]\n\thelper = \"!f(){ echo password=PLANTEDG01; }; f\"\n[user]\n\temail = operator@planted.example\n");
    Object.assign(process.env, { HOME: mk("morning-disclosed-home-"), GIT_CONFIG_GLOBAL: g, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" });
  });
  after(() => {
    for (const k of [...ROUTED, ...Object.keys(saved)]) delete process.env[k];
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
  });

  it("B1 local and worktree keys: no name, no claim on the withheld list or the launch line; the agent's git reads the planted values", () => {
    const repo = mk("morning-disclosed-repo-");
    const run = (cwd, ...args) => execFileSync("git", args, { cwd, env: process.env, encoding: "utf8" });
    run(repo, "init", "-q");
    plantRepository(repo, run);

    const { withheld, line } = sayings(repo);
    // Control first: the list was computed, and the operator's global helper is on it.
    assert.ok(withheld.includes("git config credential.helper"),
      `CONTROL: the operator's global credential.helper is not named, so this list proves nothing:\n${withheld.join("\n")}`);
    assert.ok(line.includes("git config credential.helper"), `CONTROL: the launch line does not name the operator's helper:\n${line}`);

    const claimed = withheld.filter((n) => NO_CLAIM.test(n) || /extraheader|remote\.origin|askpass/i.test(n));
    assert.deepEqual(claimed, [], `a repository-scope key is named as if morning acted on it:\n${claimed.join("\n")}`);
    assert.ok(!NO_CLAIM.test(line), `the launch line claims something about a repository-scope key:\n${line}`);
    assert.ok(!PLANT.test(line) && !PLANT.test(withheld.join("\n")), "a planted value was printed");

    // The disclosure is true: nothing is handed over to reset these keys,
    // and the agent's git reads every one of them as the repository holds it.
    const child = stwinChildEnv(repo);
    assert.equal(child.GIT_CONFIG_COUNT, undefined, `command-scope pairs were handed to the agent: ${child.GIT_CONFIG_COUNT}`);
    for (const [k, v] of [...LOCAL_KEYS, WORKTREE_KEY]) {
      const r = spawnSync("git", ["config", "--get", k], { cwd: repo, env: child, encoding: "utf8" });
      assert.equal(r.error, undefined, `HARNESS: git never started: ${r.error}`);
      assert.equal(r.status, 0, `HARNESS: the agent's git could not read ${k}: ${r.stderr}`);
      assert.equal(r.stdout.trim(), v, `the agent's git does not read the repository's own ${k} — the disclosure would be false`);
    }
    // And the operator's global helper still does not reach it.
    const helpers = spawnSync("git", ["config", "--get-all", "--global", "credential.helper"], { cwd: repo, env: child, encoding: "utf8" });
    assert.ok(!String(helpers.stdout).includes("PLANTEDG01"), "the operator's global credential helper reached the agent's git");
  });
});

describe("the receipt and launch line of a real run claim nothing about the project's own git config", () => {
  let run;
  let stderr = "";
  let restoreGit = () => {};
  let restoreStderr = () => {};
  const prev = {};
  const KEEP = ["HOME", "MORNING_CREDENTIAL_STORE", "GIT_CONFIG_GLOBAL"];
  const g = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

  before(async () => {
    for (const k of KEEP) prev[k] = process.env[k];
    restoreGit = hermeticGit();
    process.env.HOME = mk("morning-disclosed-receipt-home-");
    process.env.MORNING_CREDENTIAL_STORE = "file";
    const global = join(mk("morning-disclosed-receipt-global-"), "gitconfig");
    writeFileSync(global, "[credential]\n\thelper = \"!f(){ echo password=PLANTEDG02; }; f\"\n");
    process.env.GIT_CONFIG_GLOBAL = global;
    const r = mk("morning-disclosed-receipt-repo-");
    cpSync(FIXTURE, r, { recursive: true });
    g(r, "init", "-q", ".");
    g(r, "add", "-A");
    g(r, "commit", "-q", "-m", "broken divide()");
    g(r, "config", "http.https://github.com/.extraheader", "AUTHORIZATION: basic PLANTEDR01");
    g(r, "config", "remote.origin.url", "https://x-access-token:PLANTEDR02@github.com/o/r.git");
    g(r, "config", "extensions.worktreeConfig", "true");
    g(r, "config", "--worktree", "credential.helper", "!f(){ echo password=PLANTEDR03; }; f");
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk, ...rest) => { stderr += String(chunk); return write(chunk, ...rest); };
    restoreStderr = () => { process.stderr.write = write; };
    try {
      const { runMission } = await import("../lib/run.js");
      const out = await runMission({ repo: r, goal: "fix divide() so zero division raises ValueError", demo: true, cloud: false });
      run = { repo: r, out };
    } finally {
      restoreStderr();
    }
  });
  after(() => {
    restoreStderr();
    restoreGit();
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
  });

  it("R1 receipt.json, receipt.md and the launch line name no repository-scope key and claim none neutralised — never a value", () => {
    assert.equal(run?.out?.ok, true, `HARNESS: the demo run did not complete, so there is no receipt to read: ${run?.out?.phase} ${run?.out?.error || ""}`);
    const p = join(run.repo, ".stwin", "receipt.json");
    assert.ok(existsSync(p), `HARNESS: runMission wrote no receipt (${p})`);
    const json = readFileSync(p, "utf8");
    const md = readFileSync(join(run.repo, ".stwin", "receipt.md"), "utf8");
    const withheld = JSON.parse(json).observed?.agent_git_config_withheld;
    assert.ok(Array.isArray(withheld), `HARNESS: the receipt records no withheld list at all: ${JSON.stringify(withheld)}`);
    assert.ok(withheld.includes("git config credential.helper"),
      `CONTROL: the operator's global helper is not on the receipt, so its silence about the repository proves nothing: ${JSON.stringify(withheld)}`);
    assert.ok(stderr.includes("git config credential.helper"), `CONTROL: the launch line never named the operator's helper:\n${stderr}`);
    const named = withheld.filter((n) => NO_CLAIM.test(n) || /extraheader|remote\.origin/i.test(n));
    assert.deepEqual(named, [], `the receipt names a repository-scope key as acted on: ${named.join(", ")}`);
    for (const [what, text] of [["receipt.json", json], ["receipt.md", md], ["the launch output", stderr]]) {
      assert.ok(!NO_CLAIM.test(text), `${what} claims something about a repository-scope key: ${(NO_CLAIM.exec(text) || [])[0]}`);
      assert.ok(!PLANT.test(text), `a credential's value is in ${what}`);
    }
  });
});
