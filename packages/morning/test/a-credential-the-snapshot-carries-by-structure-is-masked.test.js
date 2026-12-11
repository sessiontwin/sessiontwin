/**
 * A CREDENTIAL THE SNAPSHOT CARRIES BY ITS STRUCTURE IS MASKED OFF THE MACHINE.
 *
 * Audit v2 M8, verifier attack A6 (2026-10-21): the close masks the runtime
 * snapshot by shape and by name, and seven spellings crossed the wire whole:
 *
 *   { name: "DB_PASSWORD", value: "…" }      a name/value pair (an env list, a
 *                                            k8s or ECS container spec)
 *   ["psql", "--password", "…"]              argv, the flag and its value as
 *                                            two strings
 *   mysql -p…                                mysql's attached password
 *   AccountKey=…                             an Azure connection string
 *   …&sig=…                                  an Azure SAS URL's signature
 *   GITHUB_PAT=…                             a personal access token by name
 *   { pwd: "…" }                             a password under `pwd`
 *
 * and an eighth, found writing this test: `{ api_token: "ghp_…" }` — a value
 * with a shape of its own under a key that names a secret — crossed whole,
 * because the name branch kept "what the shape row masked" by returning the
 * raw value.
 *
 * `cloudClose` is the one funnel every close goes through, so the guard is the
 * body the (stubbed) plane RECEIVED. Broken: a planted value's bytes are in
 * it. Healthy: none are, and each is masked where it stood — the founder still
 * sees which field held one. Controls: lookalikes that are not credentials
 * (`mkdir -p`, `ssh -p2222`, `{ name: "NODE_ENV", value: "production" }`, an
 * argv `--password-file` path, psql's `--password` switch before the next
 * flag, `compat` — which ends in "pat" — and a `pass` count) cross unchanged.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const P = {
  nameValue: "PLANTEDNAMEVALUE01",
  nameValueCaps: "PLANTEDNAMEVALUE02",
  keyValue: "PLANTEDKEYVALUE03",
  argv: "PLANTEDARGVPASS04",
  argvApiKey: "PLANTEDARGVAPIKEY05",
  mysqlArgv: "PLANTEDMYSQLARGV06",
  mysqlText: "PLANTEDMYSQLTEXT07",
  azure: "PLANTEDAZUREKEY08+abc/def==",
  sas: "PLANTEDSASSIG09%2Babc%3D",
  pat: "PLANTEDGHPAT10",
  pwd: "PLANTEDPWDKEY11",
  dbPwd: "PLANTEDDBPWD12",
  // A value with a shape of its own under a key that names it: masked by the
  // shape row first, and the name branch must keep THAT mask, not the raw value.
  shapedUnderName: "gh" + "p_PLANTEDSHAPED13abcdefABCDEF0123456789",
  shapedInArgv: "gh" + "p_PLANTEDSHAPED14abcdefABCDEF0123456789",
};

/**
 * Second verifier round: a name/value pair whose value is not a string — an
 * array, a number — or sits in a sibling field other than `value`, crossed
 * whole; and so did sshpass's password in argv.
 */
const R = {
  arrayValue: "PLANTEDARRAYVALUE21",
  numberValue: 77700192233,
  siblingDefault: "PLANTEDSIBLINGDEFAULT22",
  nestedValue: "PLANTEDNESTEDVALUE23",
  sshpassArgv: "PLANTEDSSHPASSARGV24",
  sshpassAttached: "PLANTEDSSHPASSATTACHED25",
};

function residualSnapshot() {
  return {
    schema: "stwin.report.v1",
    env: [
      { name: "DB_PASSWORD", value: [R.arrayValue] },
      { name: "PIN_PASSWORD", value: R.numberValue },
      { name: "DB_PASSWORD", default: R.siblingDefault },
      { key: "API_TOKEN", value: { primary: R.nestedValue } },
      // Controls: the same shapes under a name that says no secret.
      { name: "NODE_ENV", value: ["production"], default: "dev" },
      { name: "PORT", value: 8080 },
    ],
    argv: [
      ["sshpass", "-p", R.sshpassArgv, "ssh", "-p", "22", "deploy@host"],
      ["/usr/bin/sshpass", "-v", `-p${R.sshpassAttached}`, "ssh", "deploy@host"],
      // Controls: sshpass reading the env, and ssh's own -p, are ports and switches.
      ["sshpass", "-e", "ssh", "-p", "22", "deploy@host"],
      ["ssh", "-p", "2222", "deploy@host"],
    ],
    // As one string: sshpass's password masked, the ssh after it keeps its port.
    targets: [
      `sshpass -p ${R.sshpassArgv}X ssh -p 22 deploy@host`,
      "sshpass -e ssh -p 22 deploy@host",
    ],
  };
}

function snapshot() {
  return {
    schema: "stwin.report.v1",
    goal: "rotate the database password",
    effects: [
      { kind: "spec", env: [{ name: "DB_PASSWORD", value: P.nameValue }, { name: "NODE_ENV", value: "production" }] },
      { kind: "spec", env: [{ Name: "GITHUB_TOKEN", Value: P.nameValueCaps }] },
      { kind: "spec", settings: [{ key: "api_key", value: P.keyValue }] },
      { kind: "run", argv: ["psql", "--password", P.argv, "-h", "db"] },
      { kind: "run", argv: ["curl", "--api-key", P.argvApiKey, "https://api.example.com"] },
      { kind: "run", argv: ["mysql", "-uroot", `-p${P.mysqlArgv}`, "app"] },
      { kind: "run", argv: ["gpg", "--password-file", "/run/secrets/gpg"] },
      // psql's --password is a switch (prompt for one): the next element is the next flag.
      { kind: "run", argv: ["psql", "--password", "-h", "db"] },
    ],
    denials: [
      { kind: "run", target: `mysql -uroot -p${P.mysqlText} -h db.internal app`, rule: "network" },
      { kind: "run", target: `az storage blob list --connection-string "DefaultEndpointsProtocol=https;AccountName=acme;AccountKey=${P.azure};EndpointSuffix=core.windows.net"`, rule: "network" },
      { kind: "run", target: `curl "https://acme.blob.core.windows.net/c/b.txt?sv=2022-11-02&se=2026-10-22&sr=b&sp=r&sig=${P.sas}"`, rule: "network" },
      { kind: "run", target: `export GITHUB_PAT=${P.pat} && gh api user`, rule: "network" },
      { kind: "run", target: `DB_PWD=${P.dbPwd} ./migrate`, rule: "scope" },
      { kind: "run", target: "mkdir -p src/x && ssh -p2222 deploy@host true", rule: "network" },
      { kind: "run", target: "COMPAT=es2020 npm run build", rule: "scope" },
    ],
    login: { user: "app", pwd: P.pwd },
    deploy: { api_token: P.shapedUnderName, argv: ["gh", "--token", P.shapedInArgv] },
    counts: { pass: 12, fail: 0 },
    build: { compat: "es2020" },
  };
}

describe("a credential the snapshot carries by its structure is masked", () => {
  let home;
  let savedHome;
  let originalFetch;
  let cloudClose;
  const posted = [];

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-close-structure-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, status: "failed" }) };
    };
    const mod = await import(`../lib/cloud.js?t=close-structure-${Date.now()}`);
    cloudClose = mod.cloudClose;
    mod.saveCloudConfig({ token: "stwin_structure_fixture", workspace_id: "ws-structure", api_base: "https://example.test/api/functions" });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("none of them reaches the plane, and each is masked where it stood", async () => {
    posted.length = 0;
    const r = await cloudClose("m-structure", { passed: false, status: "failed", runtime_snapshot: snapshot() });
    assert.equal(r.ok, true, `harness: the close was not accepted: ${JSON.stringify(r)}`);
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    assert.equal(posted[0].action, "close", "harness: what reached the plane was not the close");

    const wire = JSON.stringify(posted[0]);
    const leaked = Object.entries(P).filter(([, v]) => wire.includes(v.slice(0, 16))).map(([k]) => k);
    assert.deepEqual(leaked, [], `crossed the wire in the close: ${leaked.join(", ")}\n${wire}`);

    const s = posted[0].runtime_snapshot;
    assert.deepEqual(s.effects[0].env[0], { name: "DB_PASSWORD", value: "[redacted]" });
    assert.deepEqual(s.effects[1].env[0], { Name: "GITHUB_TOKEN", Value: "[redacted]" });
    assert.deepEqual(s.effects[2].settings[0], { key: "api_key", value: "[redacted]" });
    assert.deepEqual(s.effects[3].argv, ["psql", "--password", "[redacted]", "-h", "db"]);
    assert.deepEqual(s.effects[4].argv, ["curl", "--api-key", "[redacted]", "https://api.example.com"]);
    assert.deepEqual(s.effects[5].argv, ["mysql", "-uroot", "-p[redacted]", "app"]);
    assert.match(s.denials[0].target, /mysql -uroot -p\[redacted\] -h db\.internal app/);
    assert.match(s.denials[1].target, /AccountName=acme;AccountKey=\[redacted\];EndpointSuffix=core\.windows\.net/);
    assert.match(s.denials[2].target, /&sp=r&sig=\[redacted\]"/);
    assert.match(s.denials[3].target, /GITHUB_PAT=\[redacted\] && gh api user/);
    assert.match(s.denials[4].target, /DB_PWD=\[redacted\] \.\/migrate/);
    assert.deepEqual(s.login, { user: "app", pwd: "[redacted]" });
    assert.deepEqual(s.deploy, { api_token: "ghp_[redacted]", argv: ["gh", "--token", "ghp_[redacted]"] });
  });

  it("a pair's value that is not a string, or sits beside the name, and sshpass's -p in argv, are masked too", async () => {
    posted.length = 0;
    const r = await cloudClose("m-structure-residual", { passed: false, status: "failed", runtime_snapshot: residualSnapshot() });
    assert.equal(r.ok, true, `harness: the close was not accepted: ${JSON.stringify(r)}`);
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    const wire = JSON.stringify(posted[0]);
    const leaked = Object.entries(R).filter(([, v]) => wire.includes(String(v).slice(0, 16))).map(([k]) => k);
    assert.deepEqual(leaked, [], `crossed the wire in the close: ${leaked.join(", ")}\n${wire}`);

    const s = posted[0].runtime_snapshot;
    assert.deepEqual(s.env[0], { name: "DB_PASSWORD", value: ["[redacted]"] });
    assert.deepEqual(s.env[1], { name: "PIN_PASSWORD", value: "[redacted]" });
    assert.deepEqual(s.env[2], { name: "DB_PASSWORD", default: "[redacted]" });
    assert.deepEqual(s.env[3], { key: "API_TOKEN", value: { primary: "[redacted]" } });
    assert.deepEqual(s.argv[0], ["sshpass", "-p", "[redacted]", "ssh", "-p", "22", "deploy@host"]);
    assert.deepEqual(s.argv[1], ["/usr/bin/sshpass", "-v", "-p[redacted]", "ssh", "deploy@host"]);
    // CONTROLS, in the same close.
    assert.deepEqual(s.env[4], { name: "NODE_ENV", value: ["production"], default: "dev" });
    assert.deepEqual(s.env[5], { name: "PORT", value: 8080 });
    assert.deepEqual(s.argv[2], ["sshpass", "-e", "ssh", "-p", "22", "deploy@host"]);
    assert.deepEqual(s.argv[3], ["ssh", "-p", "2222", "deploy@host"]);
    assert.deepEqual(s.targets, ["sshpass -p [redacted] ssh -p 22 deploy@host", "sshpass -e ssh -p 22 deploy@host"]);
  });

  it("CONTROL: lookalikes that are not credentials cross unchanged", async () => {
    posted.length = 0;
    await cloudClose("m-structure-control", { passed: false, status: "failed", runtime_snapshot: snapshot() });
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    const s = posted[0].runtime_snapshot;
    assert.deepEqual(s.effects[0].env[1], { name: "NODE_ENV", value: "production" });
    assert.deepEqual(s.effects[6].argv, ["gpg", "--password-file", "/run/secrets/gpg"]);
    assert.equal(s.denials[5].target, "mkdir -p src/x && ssh -p2222 deploy@host true");
    assert.deepEqual(s.counts, { pass: 12, fail: 0 });
    assert.deepEqual(s.effects[7].argv, ["psql", "--password", "-h", "db"]);
    assert.equal(s.denials[6].target, "COMPAT=es2020 npm run build");
    assert.deepEqual(s.build, { compat: "es2020" });
    assert.equal(s.goal, "rotate the database password");
  });
});
