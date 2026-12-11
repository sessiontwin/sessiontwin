/**
 * A CREDENTIAL NAMED BESIDE IT, OR IN A SHORT WORD, IS MASKED OFF THE MACHINE.
 *
 * Audit v2 M8, third verifier round (2026-10-21). Inputs that crossed the
 * close unmasked at HEAD (checked with redactSecretsDeep):
 *
 *   sshpass -P assword -p <secret> ssh       the sshpass row did not skip -P's
 *                                            argument, so `-p` was not "its own"
 *   { ParameterKey: "DbPassword",            a CloudFormation parameter — only
 *     ParameterValue: <secret> }             fields named exactly `name` or
 *   { variable: "API_TOKEN", value: <s> }    `key` counted as the pair's name
 *   …?AWSAccessKeyId=…&Signature=<secret>    AWS SigV2 presigned URL — the sig
 *                                            row knew sig and x-amz-signature
 *   { gitlabPat: <secret> }                  PAT counted only after a separator
 *   { DBPWD: <secret> }                      the env matcher withheld it; the
 *                                            masker did not
 *   DB_PASS=<secret> node app.js             PASS was not a secret name to the
 *   { smtp_pass: <s>, pass: <s> }            masker
 *
 * `cloudClose` is the funnel every close passes through, so the guard is the
 * body the (stubbed) plane RECEIVED. Broken: a planted value's bytes are in
 * it. Healthy: none are, each masked where it stood. Controls cross unchanged:
 * the same shapes with a name that says no secret, a `pass` COUNT (a number),
 * `bypass`, `compat`, sshpass reading its password from the environment, and
 * ssh's own `-p` port after sshpass's options.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const P = {
  sshpassAfterP: "PLANTEDSSHPASSAFTERP31",
  sshpassQuotedP: "PLANTEDSSHPASSQUOTEDP32",
  cfnValue: "PLANTEDCFNPARAMVALUE33",
  variableValue: "PLANTEDVARIABLEVALUE34",
  sigV2: "PLANTEDSIGV2SIGNATURE35%2Babc%3D",
  camelPat: "PLANTEDCAMELGITLABPAT36",
  dbpwd: "PLANTEDDBPWDKEY37",
  dbPassText: "PLANTEDDBPASSTEXT38",
  smtpPass: "PLANTEDSMTPPASSKEY39",
  barePass: "PLANTEDBAREPASSKEY40",
};

function snapshot() {
  return {
    schema: "stwin.report.v1",
    targets: [
      `sshpass -P assword -p ${P.sshpassAfterP} ssh -p 22 deploy@host`,
      `sshpass -d 3 -P "Pass word:" -p ${P.sshpassQuotedP} ssh deploy@host`,
      `curl "https://bucket.s3.amazonaws.com/k?AWSAccessKeyId=AKIAEXAMPLEEXAMPLE&Expires=1790000000&Signature=${P.sigV2}"`,
      `DB_PASS=${P.dbPassText} node app.js`,
      // Controls.
      "sshpass -e -P assword ssh -p 22 deploy@host",
      "BYPASS_CACHE=1 npm test",
    ],
    parameters: [
      { ParameterKey: "DbPassword", ParameterValue: P.cfnValue },
      { variable: "API_TOKEN", value: P.variableValue },
      // Controls: the same shapes under a name that says no secret.
      { ParameterKey: "Region", ParameterValue: "eu-west-1" },
      { variable: "NODE_ENV", value: "production" },
    ],
    config: { gitlabPat: P.camelPat, DBPWD: P.dbpwd, smtp_pass: P.smtpPass, pass: P.barePass },
    // Controls.
    counts: { pass: 12, fail: 0 },
    build: { compat: "es2020", bypass: "cache", gitlabPath: "/srv/gitlab" },
  };
}

describe("a credential named beside it or in a short word is masked off the machine", () => {
  let home;
  let savedHome;
  let originalFetch;
  let cloudClose;
  const posted = [];

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-close-short-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, status: "failed" }) };
    };
    const mod = await import(`../lib/cloud.js?t=close-short-${Date.now()}`);
    cloudClose = mod.cloudClose;
    mod.saveCloudConfig({ token: "stwin_short_fixture", workspace_id: "ws-short", api_base: "https://example.test/api/functions" });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("none of them reaches the plane, and each is masked where it stood; the controls cross unchanged", async () => {
    posted.length = 0;
    const r = await cloudClose("m-short", { passed: false, status: "failed", runtime_snapshot: snapshot() });
    assert.equal(r.ok, true, `harness: the close was not accepted: ${JSON.stringify(r)}`);
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    assert.equal(posted[0].action, "close", "harness: what reached the plane was not the close");

    const wire = JSON.stringify(posted[0]);
    const leaked = Object.entries(P).filter(([, v]) => wire.includes(v.slice(0, 16))).map(([k]) => k);
    assert.deepEqual(leaked, [], `crossed the wire in the close: ${leaked.join(", ")}\n${wire}`);

    const s = posted[0].runtime_snapshot;
    assert.equal(s.targets[0], "sshpass -P assword -p [redacted] ssh -p 22 deploy@host");
    assert.equal(s.targets[1], 'sshpass -d 3 -P "Pass word:" -p [redacted] ssh deploy@host');
    assert.match(s.targets[2], /&Signature=\[redacted\]"$/);
    assert.equal(s.targets[3], "DB_PASS=[redacted] node app.js");
    assert.deepEqual(s.parameters[0], { ParameterKey: "DbPassword", ParameterValue: "[redacted]" });
    assert.deepEqual(s.parameters[1], { variable: "API_TOKEN", value: "[redacted]" });
    assert.deepEqual(s.config, { gitlabPat: "[redacted]", DBPWD: "[redacted]", smtp_pass: "[redacted]", pass: "[redacted]" });

    // CONTROLS, in the same close.
    assert.equal(s.targets[4], "sshpass -e -P assword ssh -p 22 deploy@host");
    assert.equal(s.targets[5], "BYPASS_CACHE=1 npm test");
    assert.deepEqual(s.parameters[2], { ParameterKey: "Region", ParameterValue: "eu-west-1" });
    assert.deepEqual(s.parameters[3], { variable: "NODE_ENV", value: "production" });
    assert.deepEqual(s.counts, { pass: 12, fail: 0 });
    assert.deepEqual(s.build, { compat: "es2020", bypass: "cache", gitlabPath: "/srv/gitlab" });
  });
});
