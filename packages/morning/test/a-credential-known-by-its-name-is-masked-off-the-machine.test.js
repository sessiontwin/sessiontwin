/**
 * A CREDENTIAL KNOWN ONLY BY ITS NAME IS MASKED BEFORE IT LEAVES THE MACHINE.
 *
 * Audit v2 (2026-10-20), roadmap item 8, "redact runtime_snapshot": the first
 * fix routed every close through `redactSecretsDeep`, and the verifier then
 * walked five credentials straight through it, verbatim, to the stubbed plane:
 *
 *   `Authorization: Basic <b64>`         no prefix — the header names it
 *   `x-api-key: <hex>`                   no prefix — the header names it
 *   `AWS_SECRET_ACCESS_KEY=<40 chars>`   no prefix — the variable names it
 *   `PGPASSWORD=…`                       no prefix — the variable names it
 *   a credential used as an object KEY   only values were masked
 *
 * The masker knew credentials by their SHAPE (`sk-…`, `ghp_…`, a JWT). These
 * five have no shape; what marks them is the name beside them. And the
 * participant env still carried the founder's AWS secret, so an agent that
 * echoed its env into a crash reason put it on the plane.
 *
 * Observable: the bytes the (stubbed) plane RECEIVED. Broken: the secret's
 * bytes are there. Healthy: the mask stands where the secret stood, and the
 * name that marked it is kept, so the founder still sees which field held one.
 * The control is text that only MENTIONS those words — "basic", "token",
 * `--grep TOKEN` — which must cross unchanged: a masker that eats prose is a
 * masker someone turns off.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HEAD = { schema: "stwin.ledger.head.v1", hash: "cd".repeat(32), seq: 3, chain_length: 3, chain_ok: true };

// Real-shaped, fake. None has a prefix the shape table knows.
const SECRETS = {
  basic: "Zm91bmRlcjpodW50ZXIyLW5vdC1yZWFs",
  apiKey: "9f8e7d6c5b4a39281706f5e4d3c2b1a0",
  aws: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYFAKEFAKEKEY",
  pg: "correct-horse-battery-staple",
  jsonValue: "d0n7-l34v3-7h3-m4ch1n3",
  asKey: "sk" + "-ant-api03-KeyedByTheSecret0123456789",
};

function leakySnapshot() {
  return {
    schema: "stwin.report.v1",
    passed: false,
    status: "failed",
    goal: "ship the importer",
    denials: [
      { kind: "run", target: `curl -H "Authorization: Basic ${SECRETS.basic}" https://api.example.com`, rule: "network" },
      { kind: "run", target: `curl -H 'x-api-key: ${SECRETS.apiKey}' https://api.example.com`, rule: "network" },
    ],
    crashes: [
      { ts: "2026-10-20T00:00:00Z", reason: `env: HOME=/home/node AWS_SECRET_ACCESS_KEY=${SECRETS.aws} PATH=/usr/bin` },
      { ts: "2026-10-20T00:00:01Z", reason: `PGPASSWORD=${SECRETS.pg} psql -h db -c 'select 1'` },
    ],
    verdicts: [{ id: "v1", status: "FAIL", detail: `config was {"DB_PASSWORD": "${SECRETS.jsonValue}"}` }],
    by_credential: { [SECRETS.asKey]: { uses: 2 } },
    citations: { ledger_events: 3, last_seq: 3, local_head: HEAD },
  };
}

describe("a credential known only by its name is masked off the machine", () => {
  let home;
  let savedHome;
  let originalFetch;
  let cloudClose;
  let redactSecrets;
  const posted = [];

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-close-named-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, status: "failed" }) };
    };
    const mod = await import(`../lib/cloud.js?t=close-named-${Date.now()}`);
    cloudClose = mod.cloudClose;
    mod.saveCloudConfig({ token: "stwin_named_fixture", workspace_id: "ws-named", api_base: "https://example.test/api/functions" });
    ({ redactSecrets } = await import("../lib/ledger.js"));
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("none of the five reaches the plane, and each mask stands beside the name that marked it", async () => {
    posted.length = 0;
    const r = await cloudClose("m-named", {
      passed: false,
      status: "failed",
      summary: `blocked: PGPASSWORD=${SECRETS.pg} psql`,
      runtime_snapshot: leakySnapshot(),
    });
    assert.equal(r.ok, true, `harness: the close was not accepted: ${JSON.stringify(r)}`);
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    assert.equal(posted[0].action, "close", "harness: what reached the plane was not the close");

    const wire = JSON.stringify(posted[0]);
    for (const [name, value] of Object.entries(SECRETS)) {
      assert.ok(!wire.includes(value), `the ${name} secret crossed the wire in the close: ${wire}`);
    }
    const s = posted[0].runtime_snapshot;
    assert.match(s.denials[0].target, /Authorization: Basic \[redacted\]" https:\/\/api\.example\.com/);
    assert.match(s.denials[1].target, /x-api-key: \[redacted\]' https:\/\/api\.example\.com/);
    assert.match(s.crashes[0].reason, /^env: HOME=\/home\/node AWS_SECRET_ACCESS_KEY=\[redacted\] PATH=\/usr\/bin$/);
    assert.match(s.crashes[1].reason, /^PGPASSWORD=\[redacted\] psql -h db/);
    assert.match(s.verdicts[0].detail, /\{"DB_PASSWORD": "\[redacted\]"\}/);
    assert.deepEqual(Object.keys(s.by_credential), ["sk-[redacted]"], "the credential used as a key is masked, its entry kept");
    assert.deepEqual(s.by_credential["sk-[redacted]"], { uses: 2 });
    assert.match(posted[0].summary, /PGPASSWORD=\[redacted\] psql/);
    assert.deepEqual(posted[0].local_head, HEAD, "the head still crosses as the one object");
  });

  it("two keys that mask to the same text are both kept — masking never drops an entry", async () => {
    posted.length = 0;
    const snap = leakySnapshot();
    snap.by_credential["sk-proj-AnotherKeyedSecret0123"] = { uses: 5 };
    await cloudClose("m-two-keys", { passed: false, status: "failed", runtime_snapshot: snap });
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    const byCred = posted[0].runtime_snapshot.by_credential;
    assert.deepEqual(Object.values(byCred).map((v) => v.uses).sort(), [2, 5]);
    assert.ok(!JSON.stringify(byCred).includes("AnotherKeyedSecret"), JSON.stringify(byCred));
  });

  it("a value a more specific row already masked keeps that row's mask", () => {
    assert.equal(redactSecrets("SESSIONTWIN_WORKER_TOKEN=stsa_fake0123456789abcdef"), "SESSIONTWIN_WORKER_TOKEN=stsa_[redacted]");
    assert.equal(redactSecrets("Authorization: Bearer abcdefghijklmnop"), "Authorization: Bearer [redacted]");
    assert.equal(redactSecrets("export GITHUB_TOKEN=gh" + "p_0123456789abcdefABCDEF0123456789abcd"), "export GITHUB_TOKEN=ghp_[redacted]");
  });

  it("CONTROL: text that only mentions those words crosses unchanged", async () => {
    const prose = [
      "Add basic functionality to the token parser",
      "npm test -- --grep TOKEN",
      "document the API_KEY rotation",
      "set the authorization header in the client",
    ];
    for (const p of prose) assert.equal(redactSecrets(p), p);
    posted.length = 0;
    const clean = { schema: "stwin.report.v1", passed: true, status: "completed", goal: prose.join("; "), citations: { local_head: HEAD } };
    await cloudClose("m-prose", { passed: true, status: "completed", summary: prose[0], runtime_snapshot: clean });
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    assert.deepEqual(posted[0].runtime_snapshot, clean);
    assert.equal(posted[0].summary, prose[0]);
  });
});
