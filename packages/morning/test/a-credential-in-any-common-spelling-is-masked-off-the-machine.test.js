/**
 * A CREDENTIAL IN ANY COMMON SPELLING IS MASKED BEFORE A CLOSE LEAVES.
 *
 * Audit v2 (2026-10-20), roadmap item 8, "redact secrets in runtime_snapshot".
 * The second fix taught the masker an UPPER-CASE env name followed by `=`, and
 * the verifier then walked these through `cloudClose`, verbatim, to the stubbed
 * plane:
 *
 *   `{ env: { AWS_SECRET_ACCESS_KEY: "…" } }`   a real object — the key names
 *                                             the secret, the value was masked
 *                                             as if the key were not there
 *   `aws_secret_access_key = …`               ~/.aws/credentials, INI
 *   `AWS_SECRET_ACCESS_KEY: …`                YAML
 *   `password=…`  `"db_password": "…"`        lower case
 *   `--password …`                            a flag
 *   `curl -u user:pass`                       userinfo without a URL
 *   `Cookie: session=…`                       a header the header row lacked
 *   `-----BEGIN … PRIVATE KEY-----`           a PEM block
 *   `PGPASSWORD="two words"`                  a quoted value: the second word
 *
 * Observable: the bytes the (stubbed) plane RECEIVED. Broken: a secret's bytes
 * are there. Healthy: none are, and the name that marked each still stands
 * beside its mask, so the founder sees which field held one. The controls are
 * the near misses a masker that eats everything would also eat — token COUNTS
 * under `input_tokens`, an access key ID (an identifier, not a secret, and
 * masked by its own AKIA shape when it is one), `--token-file`, and prose.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HEAD = { schema: "stwin.ledger.head.v1", hash: "ef".repeat(32), seq: 4, chain_length: 4, chain_ok: true };

// Real-shaped, fake. None has a prefix the shape table knows.
const SECRETS = {
  objectValue: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYOBJECTVALUE",
  nestedPassword: "nested-hunter2-not-real",
  ini: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYINIFORMVALUE",
  yaml: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYYAMLFORMVALU",
  lowerPassword: "lower-case-pw-not-real",
  jsonLower: "json-db-password-not-real",
  flag: "flag-password-not-real",
  curlUser: "curl-basic-pw-not-real",
  cookie: "c00k1e5e55i0nN0tR3al",
  cookieTail: "csrf-tail-not-real",
  pem: "MIIEowIBAAKCAQEAPEMBODYNOTREAL0123456789",
  quotedSecondWord: "SECONDWORDNOTREAL",
};

function leakySnapshot() {
  return {
    schema: "stwin.report.v1",
    passed: false,
    status: "failed",
    goal: "ship the importer",
    env: { AWS_SECRET_ACCESS_KEY: SECRETS.objectValue, AWS_REGION: "eu-west-1" },
    config: { database: { password: SECRETS.nestedPassword, host: "db.internal" } },
    usage: { input_tokens: 1234, output_tokens: 56, max_tokens: 4096, token_ttl_ms: 60000 },
    ids: { aws_access_key_id: "not-a-secret-identifier" },
    crashes: [
      { reason: `cat ~/.aws/credentials\n[default]\naws_access_key_id = ${"AK" + "IAABCDEFGHIJKLMNOP"}\naws_secret_access_key = ${SECRETS.ini}\n` },
      { reason: `values.yaml:\n  AWS_SECRET_ACCESS_KEY: ${SECRETS.yaml}\n  region: eu-west-1` },
      { reason: `psql "host=db password=${SECRETS.lowerPassword} user=app"` },
      { reason: `config was {"db_password": "${SECRETS.jsonLower}", "port": 5432}` },
      { reason: `mysql --user app --password ${SECRETS.flag} -e 'select 1'` },
      { reason: `curl -u app:${SECRETS.curlUser} https://api.example.com` },
      { reason: `curl -H "Cookie: session=${SECRETS.cookie}; csrf=${SECRETS.cookieTail}" https://app.example.com` },
      { reason: `wrote key.pem:\n-----BEGIN RSA PRIVATE KEY-----\n${SECRETS.pem}\nAbCdEf0123456789\n-----END RSA PRIVATE KEY-----\ndone` },
      { reason: `PGPASSWORD="first ${SECRETS.quotedSecondWord}" psql -h db` },
    ],
    citations: { ledger_events: 4, last_seq: 4, local_head: HEAD },
  };
}

describe("a credential in any common spelling is masked off the machine", () => {
  let home;
  let savedHome;
  let originalFetch;
  let cloudClose;
  let redactSecrets;
  const posted = [];

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-close-spelling-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, status: "failed" }) };
    };
    const mod = await import(`../lib/cloud.js?t=close-spelling-${Date.now()}`);
    cloudClose = mod.cloudClose;
    mod.saveCloudConfig({ token: "stwin_spelling_fixture", workspace_id: "ws-spelling", api_base: "https://example.test/api/functions" });
    ({ redactSecrets } = await import("../lib/ledger.js"));
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("none of them reaches the plane, and each mask stands beside the name that marked it", async () => {
    posted.length = 0;
    const r = await cloudClose("m-spelling", {
      passed: false,
      status: "failed",
      summary: `blocked: aws_secret_access_key = ${SECRETS.ini}`,
      runtime_snapshot: leakySnapshot(),
    });
    assert.equal(r.ok, true, `harness: the close was not accepted: ${JSON.stringify(r)}`);
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    assert.equal(posted[0].action, "close", "harness: what reached the plane was not the close");

    const wire = JSON.stringify(posted[0]);
    const leaked = Object.entries(SECRETS).filter(([, v]) => wire.includes(v)).map(([k]) => k);
    assert.deepEqual(leaked, [], `secrets that crossed the wire in the close: ${leaked.join(", ")}`);

    const s = posted[0].runtime_snapshot;
    assert.deepEqual(s.env, { AWS_SECRET_ACCESS_KEY: "[redacted]", AWS_REGION: "eu-west-1" });
    assert.deepEqual(s.config, { database: { password: "[redacted]", host: "db.internal" } });
    const reasons = s.crashes.map((c) => c.reason);
    assert.match(reasons[0], /\naws_secret_access_key = \[redacted\]\n/);
    assert.match(reasons[1], /\n {2}AWS_SECRET_ACCESS_KEY: \[redacted\]\n {2}region: eu-west-1$/);
    assert.match(reasons[2], /^psql "host=db password=\[redacted\] user=app"$/);
    assert.match(reasons[3], /^config was \{"db_password": "\[redacted\]", "port": 5432\}$/);
    assert.match(reasons[4], /^mysql --user app --password \[redacted\] -e 'select 1'$/);
    assert.match(reasons[5], /^curl -u app:\[redacted\] https:\/\/api\.example\.com$/);
    assert.match(reasons[6], /Cookie: \[redacted\]" https:\/\/app\.example\.com$/);
    assert.match(reasons[7], /^wrote key\.pem:\n\[redacted private key\]\ndone$/);
    assert.match(reasons[8], /^PGPASSWORD="\[redacted\]" psql -h db$/);
    assert.match(posted[0].summary, /aws_secret_access_key = \[redacted\]$/);
    assert.deepEqual(posted[0].local_head, HEAD, "the head still crosses as the one object");
  });

  it("CONTROL: counts, identifiers and prose that only mention the words cross unchanged", async () => {
    posted.length = 0;
    const snap = leakySnapshot();
    await cloudClose("m-spelling-control", { passed: false, status: "failed", runtime_snapshot: snap });
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    const s = posted[0].runtime_snapshot;
    assert.deepEqual(s.usage, { input_tokens: 1234, output_tokens: 56, max_tokens: 4096, token_ttl_ms: 60000 });
    assert.deepEqual(s.ids, { aws_access_key_id: "not-a-secret-identifier" });
    const prose = [
      "Add basic functionality to the token parser",
      "npm test -- --grep TOKEN",
      "node cli.js --token-file ./tokens.json --password-hint none",
      "the password reset flow sends one email",
      "if (password === confirm) return true;",
      "git push -u origin main",
    ];
    for (const p of prose) assert.equal(redactSecrets(p), p);
  });
});
