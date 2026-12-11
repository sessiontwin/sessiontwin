/**
 * A CREDENTIAL PAST THE FIRST `@`, AFTER A `/`, OR BEFORE A QUALIFIER STAYS
 * OUT — OF THE AGENT, OF THE PRINTED LINE, AND OF THE CLOSE.
 *
 * Audit v2 M8, fourth verifier round (2026-10-21). Inputs that crossed at the
 * third round's fix (8ed9148):
 *
 *   url.https://me@corp.com:<tok>@git.example/.insteadOf
 *       dropped from the agent, but PRINTED: the key's userinfo was masked only
 *       to its first `@`, and the rest went to every launch's stderr and to
 *       `morning doctor` (withheldEnvLine)
 *   remote.x.url=ssh://me@corp.com:<pw>@git.example/r
 *       reached the agent: an ssh user name was read only to its first `@`
 *   remote.origin.url=https://user:<pw/with/slash>@host/r
 *       reached the agent: userinfo was read only to its first `/`
 *   MORNING_DB_PASS_PROD, GIT_PASS_2
 *       reached the agent: PASS counted only where a name ENDS
 *   MY_PASS_PROD=<s>, { DB_PASS_PROD: <s> }, { GIT_PASS_2: <s> }
 *       crossed the close: a secret word counted only where a name ENDS, so
 *       an environment or index qualifier after it hid it
 *   SSHPASS=<s> sshpass -e ssh host
 *       crossed the close: `pass` after a letter is not the word `pass`
 *   { label: "DB_PASSWORD", value: <s> }, { secretValue: <s> }
 *       crossed the close: `label` was not a pair-name field, and
 *       `secretValue` ends in `Value`
 *
 * Observables: what git reads (`git config --list`) out of the environment a
 * stwin child is handed, and that environment's bytes; the text of
 * withheldEnvLine; the body the (stubbed) plane receives from cloudClose, the
 * funnel every close passes through. Broken: a planted value's bytes are in
 * any of them. Healthy: none are, and each withheld thing is named by a
 * masked key. Controls with the same shapes and no credential still cross.
 * Fifth round (CTO decision: git configuration reaches the agent by
 * ALLOWLIST): the remote URLs that were controls here are outside the
 * allowlist, so they are now asserted withheld and named, and the controls
 * that must cross are allowlisted keys (user.name, init.defaultBranch).
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stwinChildEnv, withheldFromChild, withheldEnvLine } from "../lib/stwin.js";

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

function crossed(pairs, planted) {
  plantPairs(pairs);
  const outer = gitConfig(process.env);
  const unread = planted.filter((p) => !outer.includes(p));
  assert.deepEqual(unread, [], `HARNESS: git does not read these planted values even in the operator's environment:\n${outer}`);
  const child = stwinChildEnv(repo);
  const git = gitConfig(child);
  const leaked = planted.filter((p) => git.includes(p) || JSON.stringify(child).includes(p));
  return { git, leaked, named: withheldFromChild(process.env), line: withheldEnvLine(process.env) ?? "" };
}

describe("a credential past the first @, after a /, or before a qualifier stays out of the agent and the printed line", () => {
  before(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "morning-git-at-")));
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

  it("userinfo with a raw @ stays out of the agent AND out of the line every launch and the doctor print", () => {
    const pairs = [
      ["url.https://me@corp.com:PLANTRAWATKEY@git.example/.insteadOf", "https://git.example/"],
      ["remote.at.url", "ssh://me@corp.com:PLANTRAWATSSH@git.example/o/r"],
      // No credential in either — an ssh user name, an `@` in a path — and,
      // outside the allowlist (fifth round), withheld all the same.
      ["remote.plain.url", "ssh://git@git.example/o/r"],
      ["remote.scope.url", "https://registry.example/@scope/pkg"],
      // Control.
      ["user.name", "Planted Agent"],
    ];
    const planted = ["PLANTRAWATKEY", "PLANTRAWATSSH"];
    const { git, leaked, named, line } = crossed(pairs, planted);
    assert.deepEqual(leaked, [], `userinfo with a raw @ reached the agent: ${leaked.join(", ")}\n${git}`);
    assert.match(git, /^command line:\s+user\.name=Planted Agent$/m, `CONTROL: user.name no longer reaches git:\n${git}`);
    assert.doesNotMatch(git, /remote\.(?:plain|scope)\.url/, `a remote URL reached the agent's git — it is not on the allowlist:\n${git}`);
    for (const k of ["remote.plain.url", "remote.scope.url"]) {
      assert.ok(named.includes(`git config ${k}`), `withheld and never named: ${k}\n${named.join("\n")}`);
    }
    assert.ok(line.includes("git config url.https://[redacted]@git.example/.insteadOf"), `the dropped key was not named, masked, in the printed line:\n${line}`);
    assert.ok(named.includes("git config remote.at.url"), `the dropped ssh remote was never named:\n${named.join("\n")}`);
    assert.deepEqual(planted.filter((p) => line.includes(p)), [], `a withheld key's credential was PRINTED:\n${line}`);
  });

  it("a password with a / in it stays out; a URL with a port and no userinfo is withheld too, and an allowlisted key still reaches git", () => {
    const pairs = [
      ["remote.origin.url", "https://user:PLANT/SLASHPW@git.example/o/r"],
      ["url.https://user:PLANTKEY/SLASH@git.example/.insteadOf", "https://git.example/"],
      // No userinfo, and outside the allowlist (fifth round): withheld all the same.
      ["remote.port.url", "https://git.example:8443/o/r"],
      // Control.
      ["init.defaultBranch", "main"],
    ];
    const planted = ["PLANT/SLASHPW", "PLANTKEY/SLASH"];
    const { git, leaked, named, line } = crossed(pairs, planted);
    assert.deepEqual(leaked, [], `a password with a / reached the agent: ${leaked.join(", ")}\n${git}`);
    assert.match(git, /^command line:\s+init\.defaultbranch=main$/m, `CONTROL: init.defaultBranch no longer reaches git:\n${git}`);
    assert.doesNotMatch(git, /remote\.port\.url/, `a remote URL reached the agent's git — it is not on the allowlist:\n${git}`);
    assert.ok(named.includes("git config remote.port.url"), `withheld and never named: remote.port.url\n${named.join("\n")}`);
    assert.ok(named.includes("git config remote.origin.url"), `the dropped remote was never named:\n${named.join("\n")}`);
    assert.deepEqual(planted.filter((p) => line.includes(p)), [], `a withheld key's credential was PRINTED:\n${line}`);
  });

  it("a secret word before a qualifier (PASS_PROD, PASS_2, PAT2), and SSHPASS, stay out of the agent — look-alikes do not", () => {
    const SECRETS = {
      MORNING_DB_PASS_PROD: "PLANTED-db-pass-prod",
      GIT_PASS_2: "PLANTED-git-pass-2",
      MORNING_GH_PAT2: "PLANTED-gh-pat2",
      MORNING_DB_PWD_OLD: "PLANTED-db-pwd-old",
      SSHPASS: "PLANTED-sshpass-env",
    };
    const LOOKALIKES = {
      MORNING_PASS_ENV: "ACME_WIDGET_COLOUR",
      MORNING_PASSTHROUGH: "1",
      MORNING_BYPASS_CACHE: "1",
      MORNING_COMPASS_DIR: "/srv/compass",
      NODE_COMPAT_2: "es2020",
    };
    plantVars({ ...SECRETS, ...LOOKALIKES });
    const child = stwinChildEnv(repo);
    const lost = Object.keys(LOOKALIKES).filter((k) => child[k] !== LOOKALIKES[k]);
    assert.deepEqual(lost, [], `CONTROL: names that carry no secret were withheld from the agent: ${lost.join(", ")}`);
    const wire = JSON.stringify(child);
    const leaked = Object.keys(SECRETS).filter((k) => k in child || wire.includes(SECRETS[k]));
    assert.deepEqual(leaked, [], `secrets before a qualifier that reached the agent: ${leaked.join(", ")}`);
    const named = withheldFromChild(process.env);
    const silent = Object.keys(SECRETS).filter((k) => !named.includes(k));
    assert.deepEqual(silent, [], `withheld but never named: ${silent.join(", ")}`);
  });
});

const P = {
  passProdText: "PLANTEDPASSPRODTEXT41",
  passProdKey: "PLANTEDPASSPRODKEY42",
  passIndexKey: "PLANTEDPASSINDEXKEY43",
  sshpassEnv: "PLANTEDSSHPASSENVVAR44",
  labelValue: "PLANTEDLABELPAIRVALUE45",
  secretValue: "PLANTEDSECRETVALUEKEY46",
  passwordProd: "PLANTEDPASSWORDPROD47",
};

function snapshot() {
  return {
    schema: "stwin.report.v1",
    targets: [
      `MY_PASS_PROD=${P.passProdText} node app.js`,
      `SSHPASS=${P.sshpassEnv} sshpass -e ssh deploy@host`,
      // Controls.
      "PASSTHROUGH=1 BYPASS_CACHE=1 npm test",
      "token_ttl_ms=300 input_tokens=12",
    ],
    parameters: [
      { label: "DB_PASSWORD", value: P.labelValue },
      // Control: the same shape under a label that says no secret.
      { label: "Region", value: "eu-west-1" },
    ],
    config: { DB_PASS_PROD: P.passProdKey, GIT_PASS_2: P.passIndexKey, secretValue: P.secretValue, DB_PASSWORD_PROD: P.passwordProd },
    // Controls.
    build: { compat_2: "es2020", bypass_prod: "cache", token_ttl_ms: "300", head_hmac: "abc123" },
  };
}

describe("a credential before a qualifier, or named SSHPASS, label or secretValue, is masked off the machine", () => {
  let home;
  let savedHome;
  let originalFetch;
  let cloudClose;
  const posted = [];

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-close-qual-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, status: "failed" }) };
    };
    const mod = await import(`../lib/cloud.js?t=close-qual-${Date.now()}`);
    cloudClose = mod.cloudClose;
    mod.saveCloudConfig({ token: "stwin_qual_fixture", workspace_id: "ws-qual", api_base: "https://example.test/api/functions" });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("none of them reaches the plane, and each is masked where it stood; the controls cross unchanged", async () => {
    posted.length = 0;
    const r = await cloudClose("m-qual", { passed: false, status: "failed", runtime_snapshot: snapshot() });
    assert.equal(r.ok, true, `harness: the close was not accepted: ${JSON.stringify(r)}`);
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    assert.equal(posted[0].action, "close", "harness: what reached the plane was not the close");

    const wire = JSON.stringify(posted[0]);
    const leaked = Object.entries(P).filter(([, v]) => wire.includes(v)).map(([k]) => k);
    assert.deepEqual(leaked, [], `crossed the wire in the close: ${leaked.join(", ")}\n${wire}`);

    const s = posted[0].runtime_snapshot;
    assert.equal(s.targets[0], "MY_PASS_PROD=[redacted] node app.js");
    assert.equal(s.targets[1], "SSHPASS=[redacted] sshpass -e ssh deploy@host");
    assert.deepEqual(s.parameters[0], { label: "DB_PASSWORD", value: "[redacted]" });
    assert.deepEqual(s.config, { DB_PASS_PROD: "[redacted]", GIT_PASS_2: "[redacted]", secretValue: "[redacted]", DB_PASSWORD_PROD: "[redacted]" });

    // CONTROLS, in the same close.
    assert.equal(s.targets[2], "PASSTHROUGH=1 BYPASS_CACHE=1 npm test");
    assert.equal(s.targets[3], "token_ttl_ms=300 input_tokens=12");
    assert.deepEqual(s.parameters[1], { label: "Region", value: "eu-west-1" });
    assert.deepEqual(s.build, { compat_2: "es2020", bypass_prod: "cache", token_ttl_ms: "300", head_hmac: "abc123" });
  });
});
