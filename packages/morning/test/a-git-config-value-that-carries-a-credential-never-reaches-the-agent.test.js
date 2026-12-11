/**
 * A GIT CONFIG PAIR WHOSE VALUE CARRIES A CREDENTIAL NEVER REACHES THE AGENT.
 *
 * Audit v2 M8, verifier attack A4 (2026-10-21): the operator's counted git
 * config pairs (GIT_CONFIG_COUNT / _KEY_n / _VALUE_n) are passed to a stwin
 * child pair by pair, and a pair was dropped only when its KEY carried a
 * credential. `remote.origin.url=https://x-access-token:ghp_…@github.com/o/r`
 * has an innocent key and the token in its VALUE, so it reached the agent —
 * while README.md said a git config pair that carries a credential is never
 * passed.
 *
 * Observable: what git itself reads out of the environment a stwin child is
 * handed (`git config --list`), and the names `withheldFromChild` reports.
 * Broken: the planted token's bytes are in git's config, and the pair is not
 * named. Healthy: neither the bytes nor the pair, and each dropped pair named
 * by its key — never its value. Controls: `safe.directory` (which deploy/
 * README.md tells the operator to set this way) and `user.email` still reach
 * git.
 *
 * Fifth round (CTO decision: git configuration reaches the agent by
 * ALLOWLIST). The `ssh://git@` rewrite, `sendemail.smtpUser` and an ssh
 * command with only a port used to be controls here — pairs with no
 * credential that still crossed. They are outside the allowlist, so they are
 * now asserted the other way: withheld, and named. The controls that must
 * still cross are allowlisted keys (`user.email`, `core.autocrlf`).
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stwinChildEnv, withheldFromChild } from "../lib/stwin.js";

const PAIRS = [
  // Credential in the value.
  ["remote.origin.url", "https://x-access-token:ghp_PLANTEDREMOTE0123456789abcdefABCDEF@github.com/o/r"],
  ["remote.upstream.pushurl", "https://gh" + "p_PLANTEDUSERONLY0123456789abcdefABCDEF@github.com/o/r"],
  ["http.proxy", "http://proxyuser:PLANTEDPROXYPW@proxy.internal:3128"],
  ["github.token", "PLANTEDGITHUBCONFIGTOKEN"],
  ["lfs.url", "https://lfs.example/r?access_token=PLANTEDQUERYTOKEN"],
  // A token with no shape the masker knows, riding as the https user name.
  ["remote.mirror.url", "https://PLANTEDBARETOKEN0123@git.example/o/r"],
  // Controls.
  ["safe.directory", "/work"],
  ["user.email", "agent@planted.example"],
  // Outside the allowlist: no credential in it, and withheld all the same.
  ["url.ssh://git@github.com/.insteadOf", "https://github.com/"],
];
const PLANTED = ["PLANTEDREMOTE", "PLANTEDUSERONLY", "PLANTEDPROXYPW", "PLANTEDGITHUBCONFIGTOKEN", "PLANTEDQUERYTOKEN", "PLANTEDBARETOKEN"];
const DROPPED = PAIRS.slice(0, 6).map(([k]) => k);

/**
 * Second verifier round: three more pairs whose value is a password git itself
 * hands on — git's SMTP and IMAP passwords (no masker knew the name `pass`), an
 * `sshpass -p` inside the ssh command git runs, and userinfo on a `git+https`
 * URL. Controls: an sshCommand with a port, and the SMTP user, still reach git.
 */
const MORE_PAIRS = [
  ["sendemail.smtpPass", "PLANTEDSMTPPASS"],
  ["sendemail.work.smtpPass", "PLANTEDIDENTITYSMTPPASS"],
  ["imap.pass", "PLANTEDIMAPPASS"],
  ["core.sshCommand", "sshpass -p PLANTEDSSHPASS ssh -o StrictHostKeyChecking=no"],
  ["remote.pkg.url", "git+https://PLANTEDGITPLUSTOKEN@git.example/o/r"],
  // Outside the allowlist: no credential in either, and withheld all the same.
  ["sendemail.smtpUser", "planted-smtp-user"],
  ["core.sshCommand", "ssh -p 2222 -i /keys/deploy"],
  // Control.
  ["core.autocrlf", "input"],
];
const MORE_PLANTED = ["PLANTEDSMTPPASS", "PLANTEDIDENTITYSMTPPASS", "PLANTEDIMAPPASS", "PLANTEDSSHPASS", "PLANTEDGITPLUSTOKEN"];

let repo;
let saved;

function plant(pairs = PAIRS) {
  const vars = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([k, v], i) => {
    vars[`GIT_CONFIG_KEY_${i}`] = k;
    vars[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
}

describe("a git config value that carries a credential never reaches the agent", () => {
  before(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "morning-git-value-")));
    execFileSync("git", ["init", "-q"], { cwd: repo });
  });
  after(() => rmSync(repo, { recursive: true, force: true }));
  afterEach(() => {
    for (const [k, v] of Object.entries(saved || {})) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    saved = null;
  });

  it("git, under the agent's environment, reads none of them — and still reads the controls", () => {
    plant();
    // HARNESS: the operator's own environment does carry them, so a clean child is the filter's work.
    const outer = spawnSync("git", ["config", "--list"], { cwd: repo, env: process.env, encoding: "utf8" });
    assert.equal(outer.status, 0, `HARNESS: git config did not run: ${outer.stderr}`);
    assert.ok(PLANTED.every((p) => outer.stdout.includes(p)), "HARNESS: git does not read the planted pairs even in the operator's environment");

    const child = stwinChildEnv(repo);
    const git = spawnSync("git", ["config", "--list", "--show-origin"], { cwd: repo, env: child, encoding: "utf8" });
    assert.equal(git.status, 0, `HARNESS: git config did not run under the child env: ${git.stderr}`);
    const leaked = PLANTED.filter((p) => git.stdout.includes(p) || JSON.stringify(child).includes(p));
    assert.deepEqual(leaked, [], `credentials in a git config VALUE that reached the agent: ${leaked.join(", ")}\n${git.stdout}`);
    assert.match(git.stdout, /^command line:\s+safe\.directory=\/work$/m, `CONTROL: safe.directory no longer reaches git:\n${git.stdout}`);
    assert.match(git.stdout, /^command line:\s+user\.email=agent@planted\.example$/m, `CONTROL: user.email no longer reaches git:\n${git.stdout}`);
    // Allowlist, not denylist: a rewrite with no credential in it is still not passed — and is named.
    assert.doesNotMatch(git.stdout, /url\.ssh:\/\/git@github\.com\/\.insteadof/i,
      `a url.* rewrite reached the agent's git — git configuration is an allowlist, and url.* is not on it:\n${git.stdout}`);
    assert.ok(withheldFromChild(process.env).includes("git config url.ssh://[redacted]@github.com/.insteadOf"),
      `the withheld rewrite was never named:\n${withheldFromChild(process.env).join("\n")}`);
  });

  it("each dropped pair is named by its key — never by its value", () => {
    plant();
    const named = withheldFromChild(process.env);
    const silent = DROPPED.filter((k) => !named.includes(`git config ${k}`));
    assert.deepEqual(silent, [], `dropped and never named: ${silent.join(", ")}\n${named.join("\n")}`);
    const printed = PLANTED.filter((p) => named.join("\n").includes(p));
    assert.deepEqual(printed, [], `a withheld value was printed: ${printed.join(", ")}`);
  });

  it("a password git hands on — smtpPass, imap.pass, sshpass -p, git+https userinfo — stays out; the controls reach git", () => {
    plant(MORE_PAIRS);
    const outer = spawnSync("git", ["config", "--list"], { cwd: repo, env: process.env, encoding: "utf8" });
    assert.equal(outer.status, 0, `HARNESS: git config did not run: ${outer.stderr}`);
    assert.ok(MORE_PLANTED.every((p) => outer.stdout.includes(p)), "HARNESS: git does not read the planted pairs even in the operator's environment");

    const child = stwinChildEnv(repo);
    const git = spawnSync("git", ["config", "--list", "--show-origin"], { cwd: repo, env: child, encoding: "utf8" });
    assert.equal(git.status, 0, `HARNESS: git config did not run under the child env: ${git.stderr}`);
    const leaked = MORE_PLANTED.filter((p) => git.stdout.includes(p) || JSON.stringify(child).includes(p));
    assert.deepEqual(leaked, [], `credentials in a git config pair that reached the agent: ${leaked.join(", ")}\n${git.stdout}`);
    assert.match(git.stdout, /^command line:\s+core\.autocrlf=input$/m, `CONTROL: core.autocrlf no longer reaches git:\n${git.stdout}`);
    // Allowlist, not denylist: neither carries a credential, and neither is passed.
    assert.doesNotMatch(git.stdout, /sendemail\.smtpuser|core\.sshcommand/i,
      `a key outside the allowlist reached the agent's git:\n${git.stdout}`);
    const named = withheldFromChild(process.env).join("\n");
    for (const k of ["sendemail.smtpUser", "core.sshCommand"]) {
      assert.ok(named.split("\n").includes(`git config ${k}`), `withheld and never named: ${k}\n${named}`);
    }
    const printed = MORE_PLANTED.filter((p) => named.includes(p));
    assert.deepEqual(printed, [], `a withheld value was printed: ${printed.join(", ")}`);
  });
});
