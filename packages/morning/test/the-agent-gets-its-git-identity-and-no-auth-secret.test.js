/**
 * THE AGENT GETS ITS GIT IDENTITY — AND STILL NO SECRET WHOSE NAME SAYS AUTH.
 *
 * Audit v2 M8, verifier attack A3 (2026-10-21): the participant allowlist
 * refuses, inside every passed family, a name that says it holds a secret. It
 * said so with a SUBSTRING match, and `AUTH` is a substring of `AUTHOR`: so
 * GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL and GIT_AUTHOR_DATE were withheld while
 * GIT_COMMITTER_* passed. With the identity set only in the environment (the
 * container shape: no ~/.gitconfig), the agent's `git commit` went from exit 0
 * to exit 128 "unable to auto-detect email address".
 *
 * The matcher reads the short words — AUTH, OAUTH, PAT, PWD — as whole
 * `_`-separated words, and keeps the long ones (TOKEN, SECRET, PASSWORD, …)
 * as substrings.
 *
 * Observables: what git itself does under the environment a stwin child is
 * handed — a real `git commit` with an empty HOME, and the author it records —
 * and the names present in that environment. Broken: exit 128, and the
 * author names missing. Healthy: exit 0, the author recorded as planted. The
 * control is the same commit under the same environment minus the identity,
 * which must fail: so the identity came from the environment and not from a
 * config file the harness did not see. The other half: names in passed
 * families that DO say auth, pat or pwd as a word must still be withheld.
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stwinChildEnv, withheldFromChild } from "../lib/stwin.js";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Planted Author",
  GIT_AUTHOR_EMAIL: "author@planted.example",
  GIT_AUTHOR_DATE: "2026-10-21T10:00:00Z",
  GIT_COMMITTER_NAME: "Planted Committer",
  GIT_COMMITTER_EMAIL: "committer@planted.example",
  GIT_COMMITTER_DATE: "2026-10-21T10:00:00Z",
};
/** In a passed family (GIT_, NODE_, MORNING_, XDG_, CLAUDE_, npm_config_), named as auth. */
const AUTH_SECRETS = {
  GIT_HTTP_AUTH: "PLANTED-git-http-auth",
  NODE_AUTH: "PLANTED-node-auth",
  npm_config__auth: "UExBTlRFRC1ucG0tYmFzaWM=",
  MORNING_OAUTH: "PLANTED-morning-oauth",
  XDG_AUTHORIZATION: "PLANTED-xdg-authorization",
  CLAUDE_CODE_AUTHN: "PLANTED-claude-authn",
  GIT_PAT: "PLANTED-git-pat",
  MORNING_GITHUB_PAT: "PLANTED-morning-github-pat",
  NODE_DB_PWD: "PLANTED-node-db-pwd",
};

/**
 * Second verifier round: narrowing AUTH to a whole word let COMPOUNDS through
 * that the substring match had withheld — MORNING_BASICAUTH, ANTHROPIC_AUTHKEY,
 * GIT_PROXYAUTH, NODE_OAUTHCLIENT — and the names ledger.js namesASecret
 * already calls credentials (passphrase, signing/hmac key) passed throughout,
 * as did a PAT or PWD glued to the word before it.
 */
const COMPOUND_SECRETS = {
  MORNING_BASICAUTH: "PLANTED-basicauth",
  ANTHROPIC_AUTHKEY: "PLANTED-anthropic-authkey",
  NODE_AUTHKEY: "PLANTED-node-authkey",
  GIT_PROXYAUTH: "PLANTED-git-proxyauth",
  MORNING_HTTPAUTH_HEADER: "PLANTED-httpauth-header",
  NODE_OAUTHCLIENT: "PLANTED-oauthclient",
  GIT_AUTHORIZATION: "PLANTED-git-authorization",
  GIT_SSH_PASSPHRASE: "PLANTED-ssh-passphrase",
  GIT_SIGNING_KEY: "PLANTED-signing-key",
  NODE_HMAC_KEY: "PLANTED-hmac-key",
  MORNING_GHPAT: "PLANTED-ghpat",
  MORNING_DBPWD: "PLANTED-dbpwd",
};
/** Look-alikes in the same families that say no secret — the matcher must not take them. */
const LOOKALIKES = {
  GIT_AUTHOR_NAME: "Planted Author",
  GIT_AUTHORS_FILE: "authors.txt",
  NODE_PATH: "/planted/node_path",
  MORNING_COMPAT: "1",
  GIT_PATTERN_DIR: "/planted/patterns",
  XDG_DATA_DIRS: "/planted/share",
};

let repo;
let home;
let saved;

function plant(vars) {
  saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
}

describe("the agent gets its git identity and no auth secret", () => {
  before(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "morning-git-ident-")));
    home = join(repo, ".empty-home");
    mkdirSync(home);
    execFileSync("git", ["init", "-q"], { cwd: repo, env: { PATH: process.env.PATH, HOME: home } });
  });
  after(() => rmSync(repo, { recursive: true, force: true }));
  afterEach(() => {
    for (const [k, v] of Object.entries(saved || {})) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    saved = null;
  });

  it("the agent's `git commit` records the identity the operator set in the environment", () => {
    plant(IDENTITY);
    const child = stwinChildEnv(repo);
    const missing = Object.keys(IDENTITY).filter((k) => child[k] !== IDENTITY[k]);
    assert.deepEqual(missing, [], `git identity names withheld from the agent: ${missing.join(", ")}`);

    // What git does with it. No ~/.gitconfig, no system config: the environment is all there is.
    const env = { ...child, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
    writeFileSync(join(repo, "a.txt"), "a\n");
    const add = spawnSync("git", ["add", "a.txt"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(add.status, 0, `HARNESS: git add did not run: ${add.stderr}`);

    const bare = { ...env };
    for (const k of Object.keys(IDENTITY)) delete bare[k];
    delete bare.EMAIL;
    const control = spawnSync("git", ["commit", "-q", "-m", "control"], { cwd: repo, env: bare, encoding: "utf8" });
    assert.notEqual(control.status, 0,
      "CONTROL: git committed with no identity in the environment — the harness has an identity from somewhere else, "
      + "so this test cannot tell whether the agent's came through");

    const commit = spawnSync("git", ["commit", "-q", "-m", "agent"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(commit.error, undefined, `HARNESS: git never started: ${commit.error}`);
    assert.equal(commit.status, 0, `the agent's git commit failed under its own environment: ${commit.stderr}`);
    const who = spawnSync("git", ["log", "-1", "--format=%an <%ae>|%cn <%ce>"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(who.stdout.trim(), "Planted Author <author@planted.example>|Planted Committer <committer@planted.example>");
  });

  it("the identity is not reported as withheld", () => {
    plant(IDENTITY);
    const withheld = withheldFromChild(process.env).filter((k) => k.startsWith("GIT_"));
    assert.deepEqual(withheld.filter((k) => k in IDENTITY), [], `reported as withheld: ${withheld.join(", ")}`);
  });

  it("a name in a passed family that says auth, oauth, pat or pwd as a word is still withheld — and named", () => {
    plant(AUTH_SECRETS);
    const child = stwinChildEnv(repo);
    const wire = JSON.stringify(child);
    const leaked = Object.keys(AUTH_SECRETS).filter((k) => k in child || wire.includes(AUTH_SECRETS[k]));
    assert.deepEqual(leaked, [], `auth-named secrets that reached the agent: ${leaked.join(", ")}`);
    const named = withheldFromChild(process.env);
    const silent = Object.keys(AUTH_SECRETS).filter((k) => !named.includes(k));
    assert.deepEqual(silent, [], `withheld but never named: ${silent.join(", ")}`);
  });

  it("a name that says auth, pat or pwd inside a compound, or passphrase, signing or hmac key, is withheld — look-alikes are not", () => {
    plant({ ...COMPOUND_SECRETS, ...LOOKALIKES });
    const child = stwinChildEnv(repo);
    const lost = Object.keys(LOOKALIKES).filter((k) => child[k] !== LOOKALIKES[k]);
    assert.deepEqual(lost, [], `CONTROL: names that say no secret were withheld from the agent: ${lost.join(", ")}`);
    const wire = JSON.stringify(child);
    const leaked = Object.keys(COMPOUND_SECRETS).filter((k) => k in child || wire.includes(COMPOUND_SECRETS[k]));
    assert.deepEqual(leaked, [], `secret-named compounds that reached the agent: ${leaked.join(", ")}`);
    const named = withheldFromChild(process.env);
    const silent = Object.keys(COMPOUND_SECRETS).filter((k) => !named.includes(k));
    assert.deepEqual(silent, [], `withheld but never named: ${silent.join(", ")}`);
  });
});
