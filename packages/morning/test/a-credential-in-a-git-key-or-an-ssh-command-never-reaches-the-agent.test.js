/**
 * A CREDENTIAL IN A GIT KEY, IN AN SSH COMMAND, OR IN A URL'S ENCODED USERINFO
 * NEVER REACHES THE AGENT.
 *
 * Audit v2 M8, third verifier round (2026-10-21). The counted git config pairs
 * are passed to a stwin child pair by pair, and a pair is dropped when its key
 * or its value carries a credential. Two of the rules that say so were
 * unguarded — each could be deleted with the suite green:
 *
 *   - `urlCredentialIn(key)`: `url.https://oauth2:<token>@gitlab.com/.insteadOf`
 *     carries the token in the KEY, and no test planted one there;
 *   - `extraheader` in GIT_CREDENTIAL_KEY: the only fixture was an
 *     `Authorization: Bearer ghp_…` header, which the value masker catches on
 *     its own — so the key rule was never the one deciding.
 *
 * And one input leaked at HEAD: `core.sshCommand=sshpass -P assword -p <secret>
 * ssh` — the masker's sshpass row did not skip the argument of `-P`, so the
 * pair looked clean. An ssh command that carries a password is a credential
 * whatever the masker makes of it: sshpass in any position, plink's `-pw`, or
 * a password-ish flag. The same command reaches git through GIT_SSH_COMMAND,
 * a name in a passed family, so that is judged by its value too.
 *
 * Re-attacked with new variants: a credential helper that echoes a password,
 * userinfo with a percent-encoded `@` or `:`, and secret names in passed
 * families that said PASS, PRIVKEY, JWT or BEARER (plus a family name whose
 * VALUE is a URL with a password — values were judged by name only).
 *
 * Observable: what git itself reads (`git config --list`) out of the
 * environment a stwin child is handed, the bytes of that environment, and the
 * names `withheldFromChild` reports. Broken: a planted value's bytes are in
 * either, or a dropped pair is not named. Healthy: neither, each named by its
 * key, never its value. Controls with the same shape and no credential still
 * reach git, so a filter that drops everything cannot pass.
 *
 * Fifth round (CTO decision: git configuration reaches the agent by
 * ALLOWLIST, not denylist). The controls that used to cross here — an
 * `ssh://git@` rewrite, `http.<url>.sslVerify`, an ssh command with only a
 * port, `GIT_SSH_COMMAND` with no password, a plain ssh remote — are outside
 * the allowlist. They are now asserted WITHHELD and named, and each test
 * carries an allowlisted key as its control instead, so a filter that drops
 * everything still cannot pass.
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stwinChildEnv, withheldFromChild } from "../lib/stwin.js";

let repo;
let saved;

function plantVars(vars) {
  saved = { ...(saved || {}), ...Object.fromEntries(Object.keys(vars).filter((k) => !(saved && k in saved)).map((k) => [k, process.env[k]])) };
  Object.assign(process.env, vars);
}

function plantPairs(pairs) {
  const vars = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([k, v], i) => {
    vars[`GIT_CONFIG_KEY_${i}`] = k;
    vars[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  plantVars(vars);
}

/** git's view of an environment: the config it reads, or a harness failure. */
function gitConfig(env) {
  const r = spawnSync("git", ["config", "--list", "--show-origin"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(r.error, undefined, `HARNESS: git never started: ${r.error}`);
  assert.equal(r.status, 0, `HARNESS: git config did not run: ${r.stderr}`);
  return r.stdout;
}

/**
 * Plant `pairs`, prove the operator's git reads every planted value (so an
 * absent one is the filter's work), and return what crossed to the child.
 */
function crossed(pairs, planted) {
  plantPairs(pairs);
  const outer = gitConfig(process.env);
  const unread = planted.filter((p) => !outer.includes(p));
  assert.deepEqual(unread, [], `HARNESS: git does not read these planted values even in the operator's environment:\n${outer}`);
  const child = stwinChildEnv(repo);
  const git = gitConfig(child);
  const leaked = planted.filter((p) => git.includes(p) || JSON.stringify(child).includes(p));
  return { git, leaked, named: withheldFromChild(process.env) };
}

describe("a credential in a git key or an ssh command never reaches the agent", () => {
  before(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "morning-git-key-")));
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

  it("a token in a url.<base>.insteadOf KEY stays out — the value is innocent, only the key carries it", () => {
    // No value here has a shape the masker knows, and no key names a secret:
    // only the URL userinfo IN THE KEY says these carry a credential.
    const pairs = [
      ["url.https://oauth2:PLANTEDKEYOAUTH2TOK@gitlab.com/.insteadOf", "https://gitlab.com/"],
      ["url.https://PLANTEDKEYBARETOKEN@git.example/.pushInsteadOf", "https://git.example/"],
      // No credential in it, and outside the allowlist: withheld all the same.
      ["url.ssh://git@github.com/.insteadOf", "https://github.com/"],
      // Control.
      ["user.email", "agent@planted.example"],
    ];
    const planted = ["PLANTEDKEYOAUTH2TOK", "PLANTEDKEYBARETOKEN"];
    const { git, leaked, named } = crossed(pairs, planted);
    assert.deepEqual(leaked, [], `a credential in a git config KEY reached the agent: ${leaked.join(", ")}\n${git}`);
    assert.match(git, /^command line:\s+user\.email=agent@planted\.example$/m, `CONTROL: user.email no longer reaches git:\n${git}`);
    assert.doesNotMatch(git, /insteadof/i, `a url.* rewrite reached the agent's git — url.* is not on the allowlist:\n${git}`);
    assert.ok(named.includes("git config url.ssh://[redacted]@github.com/.insteadOf"), `the withheld ssh rewrite was never named:\n${named.join("\n")}`);
    // Named by the key with its userinfo masked: the key IS where the token is.
    const expected = ["url.https://[redacted]@gitlab.com/.insteadOf", "url.https://[redacted]@git.example/.pushInsteadOf"];
    const silent = expected.filter((k) => !named.includes(`git config ${k}`));
    assert.deepEqual(silent, [], `dropped and never named: ${silent.join(", ")}\n${named.join("\n")}`);
    assert.deepEqual(planted.filter((p) => named.join("\n").includes(p)), [], `a withheld key's token was printed:\n${named.join("\n")}`);
  });

  it("an extraHeader stays out whatever header it sets — not only one the masker can read", () => {
    const pairs = [
      ["http.https://ci.example/.extraHeader", "X-Ci-Job: PLANTEDCIJOBHEADER"],
      ["http.extraheader", "X-Deploy-Ticket: PLANTEDDEPLOYTICKET"],
      // No credential in it, and outside the allowlist: withheld all the same.
      ["http.https://ci.example/.sslVerify", "true"],
      // Control.
      ["core.autocrlf", "input"],
    ];
    const planted = ["PLANTEDCIJOBHEADER", "PLANTEDDEPLOYTICKET"];
    const { git, leaked, named } = crossed(pairs, planted);
    assert.deepEqual(leaked, [], `an extra header reached the agent: ${leaked.join(", ")}\n${git}`);
    assert.match(git, /^command line:\s+core\.autocrlf=input$/m, `CONTROL: core.autocrlf no longer reaches git:\n${git}`);
    assert.doesNotMatch(git, /^command line:\s+http\./m, `an http.* key reached the agent's git — http.* is not on the allowlist:\n${git}`);
    const silent = pairs.slice(0, 3).map(([k]) => k).filter((k) => !named.includes(`git config ${k}`));
    assert.deepEqual(silent, [], `dropped and never named: ${silent.join(", ")}\n${named.join("\n")}`);
  });

  it("an ssh command that carries a password stays out — sshpass after -P, plink -pw, a ProxyCommand — and so does one that does not: core.sshCommand is not on the allowlist", () => {
    const pairs = [
      ["core.sshCommand", "sshpass -P assword -p PLANTEDSSHPASSAFTERP ssh"],
      ["core.sshCommand", "sshpass -d 3 -P 'Pass word:' -p PLANTEDSSHPASSQUOTEDP ssh -o StrictHostKeyChecking=no"],
      ["core.sshCommand", "plink -batch -pw PLANTEDPLINKPW"],
      ["core.sshCommand", "ssh -o 'ProxyCommand=sshpass -p PLANTEDPROXYCMDPW ssh jump -W %h:%p'"],
      // No password in the value, and nothing the masker reads: sshpass typing
      // the operator's password from a file is a capability, as a credential
      // helper is; and a single-dash password flag.
      ["core.sshCommand", "sshpass -f /run/secrets/PLANTEDSSHPASSFILE ssh"],
      ["core.sshCommand", "myssh -pass PLANTEDSINGLEDASHPASS"],
      // No password in either, and withheld all the same (fifth round).
      ["core.sshCommand", "ssh -o PasswordAuthentication=no -p 2222"],
      ["core.sshCommand", "ssh -p 2222 -i /keys/deploy"],
      // Control.
      ["pull.rebase", "true"],
    ];
    const planted = ["PLANTEDSSHPASSAFTERP", "PLANTEDSSHPASSQUOTEDP", "PLANTEDPLINKPW", "PLANTEDPROXYCMDPW",
      "PLANTEDSSHPASSFILE", "PLANTEDSINGLEDASHPASS"];
    const { git, leaked, named } = crossed(pairs, planted);
    assert.deepEqual(leaked, [], `a password in an ssh command reached the agent: ${leaked.join(", ")}\n${git}`);
    assert.match(git, /^command line:\s+pull\.rebase=true$/m, `CONTROL: pull.rebase no longer reaches git:\n${git}`);
    assert.doesNotMatch(git, /core\.sshcommand/i, `an ssh command reached the agent's git — core.sshCommand is not on the allowlist:\n${git}`);
    assert.ok(named.includes("git config core.sshCommand"), `the dropped ssh command was never named:\n${named.join("\n")}`);
    assert.deepEqual(planted.filter((p) => named.join("\n").includes(p)), [], "a withheld ssh password was printed");
  });

  it("GIT_SSH_COMMAND stays out whatever it holds — it is core.sshCommand as a variable — and git identity still passes", () => {
    plantVars({ GIT_SSH_COMMAND: "sshpass -P assword -p PLANTEDGITSSHCOMMAND ssh" });
    let child = stwinChildEnv(repo);
    assert.ok(!JSON.stringify(child).includes("PLANTEDGITSSHCOMMAND"), `GIT_SSH_COMMAND carried a password to the agent: ${child.GIT_SSH_COMMAND}`);
    assert.ok(withheldFromChild(process.env).includes("GIT_SSH_COMMAND"), "GIT_SSH_COMMAND was withheld and never named");
    plantVars({ GIT_SSH_COMMAND: "ssh -p 2222 -i /keys/deploy", GIT_AUTHOR_NAME: "Planted Agent" });
    child = stwinChildEnv(repo);
    assert.equal(child.GIT_AUTHOR_NAME, "Planted Agent", "CONTROL: git identity no longer reaches the agent");
    assert.ok(!("GIT_SSH_COMMAND" in child), `GIT_SSH_COMMAND with no password reached the agent — it is not on the allowlist: ${child.GIT_SSH_COMMAND}`);
    assert.ok(withheldFromChild(process.env).includes("GIT_SSH_COMMAND"), "GIT_SSH_COMMAND was withheld and never named");
  });

  it("re-attack: a helper that echoes a password, and userinfo with an encoded @ or :, stay out", () => {
    const pairs = [
      ["credential.helper", "!echo password=PLANTEDHELPERECHO"],
      ["credential.https://git.example.helper", "!f() { echo username=ci; echo password=PLANTEDSCOPEDHELPER; }; f"],
      ["remote.origin.url", "https://ci%40corp.example:PLANTEDPCTATUSER@git.example/o/r"],
      ["url.https://ci%40corp.example:PLANTEDPCTATKEY@git.example/.insteadOf", "https://git.example/"],
      // An ssh URL's user name is not a credential — unless, decoded, it carries a password.
      ["remote.ssh.url", "ssh://git%3APLANTEDPCTCOLONSSH@git.example/o/r"],
      // No credential in it, and outside the allowlist: withheld all the same.
      ["remote.plain.url", "ssh://git@git.example/o/r"],
      // Control.
      ["user.name", "Planted Agent"],
    ];
    const planted = ["PLANTEDHELPERECHO", "PLANTEDSCOPEDHELPER", "PLANTEDPCTATUSER", "PLANTEDPCTATKEY", "PLANTEDPCTCOLONSSH"];
    const { git, leaked, named } = crossed(pairs, planted);
    assert.deepEqual(leaked, [], `re-attack variants that reached the agent: ${leaked.join(", ")}\n${git}`);
    assert.match(git, /^command line:\s+user\.name=Planted Agent$/m, `CONTROL: user.name no longer reaches git:\n${git}`);
    assert.doesNotMatch(git, /remote\.plain\.url/, `a remote URL reached the agent's git — it is not on the allowlist:\n${git}`);
    const expected = ["credential.helper", "credential.https://git.example.helper", "remote.origin.url",
      "url.https://[redacted]@git.example/.insteadOf", "remote.ssh.url", "remote.plain.url"];
    const silent = expected.filter((k) => !named.includes(`git config ${k}`));
    assert.deepEqual(silent, [], `dropped and never named: ${silent.join(", ")}\n${named.join("\n")}`);
    assert.deepEqual(planted.filter((p) => named.join("\n").includes(p)), [], `a withheld value was printed:\n${named.join("\n")}`);
  });

  it("re-attack: a secret named PASS, PRIVKEY, JWT, BEARER or a stripe/webhook key in a passed family, or a family value that is a URL with a password, stays out — look-alikes do not", () => {
    const SECRETS = {
      MORNING_DB_PASS: "PLANTED-db-pass",
      MORNING_SMTP_PASS: "PLANTED-smtp-pass",
      GIT_PASS: "PLANTED-git-pass",
      GIT_ASKPASS: "/planted/askpass-helper",
      NODE_PRIVKEY: "PLANTED-node-privkey",
      MORNING_JWT: "PLANTED-morning-jwt",
      MORNING_BEARER: "PLANTED-morning-bearer",
      MORNING_STRIPE_KEY: "PLANTED-stripe-key",
      MORNING_WEBHOOK_KEY: "PLANTED-webhook-key",
      MORNING_DATABASE_URL: "postgres://app:PLANTEDDBURLPW@db.internal/app",
    };
    const LOOKALIKES = {
      MORNING_API_BASE: "http://127.0.0.1:54321/functions/v1",
      MORNING_REPO_URL: "ssh://git@github.com/o/r",
      NODE_OPTIONS: "--max-old-space-size=4096",
      GIT_AUTHOR_NAME: "Planted Author",
      MORNING_PASS_ENV: "ACME_WIDGET_COLOUR",
    };
    plantVars({ ...SECRETS, ...LOOKALIKES });
    const child = stwinChildEnv(repo);
    const lost = Object.keys(LOOKALIKES).filter((k) => child[k] !== LOOKALIKES[k]);
    assert.deepEqual(lost, [], `CONTROL: names that carry no secret were withheld from the agent: ${lost.join(", ")}`);
    const wire = JSON.stringify(child);
    const leaked = Object.keys(SECRETS).filter((k) => k in child || wire.includes(SECRETS[k]));
    assert.deepEqual(leaked, [], `secrets in passed families that reached the agent: ${leaked.join(", ")}`);
    const named = withheldFromChild(process.env);
    const silent = Object.keys(SECRETS).filter((k) => !named.includes(k));
    assert.deepEqual(silent, [], `withheld but never named: ${silent.join(", ")}`);
    // The founder may still list one, knowingly: a listed name is passed whatever its value.
    process.env.MORNING_PASS_ENV = "MORNING_DATABASE_URL";
    assert.equal(stwinChildEnv(repo).MORNING_DATABASE_URL, SECRETS.MORNING_DATABASE_URL,
      "a name the founder listed in MORNING_PASS_ENV was withheld for its value");
  });
});
