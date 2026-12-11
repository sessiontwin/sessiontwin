/**
 * A CLOSE CARRIES NO CREDENTIAL OFF THE MACHINE.
 *
 * Audit v2 (2026-10-20), roadmap item 8, "redact runtime_snapshot": the close
 * payload carried the whole `stwin report --json` snapshot — the goal, every
 * verdict's detail, every denial's target, every crash reason — and the
 * summary, which falls back to `stwin report`'s stdout, with no client-side
 * redaction. `redactSecrets` was applied to step titles and decision questions
 * only. A denied `curl -H "Authorization: Bearer …"` put the bearer in
 * `denials[].target`, and the close sent it to the plane verbatim.
 *
 * `cloudClose` is the one funnel every close goes through (run.js syncToCloud,
 * fleet.js, fleet-claim.js, and the retry of each), so the guard is there.
 *
 * Observable that distinguishes healthy from broken: the body the (stubbed)
 * plane RECEIVED. Broken: it contains the secret's bytes. Healthy: it contains
 * the mask in the same place, so the founder still sees WHICH field carried a
 * secret — redacted, never dropped. The control is a snapshot with no secret,
 * which must cross the wire unchanged, and the ledger head, which must still
 * be the one object sent twice.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HEAD = {
  schema: "stwin.ledger.head.v1",
  hash: "ab".repeat(32),
  seq: 7,
  chain_length: 7,
  chain_ok: true,
};

// Real-shaped, fake. Each is a shape `redactSecrets` already masks on steps.
const SECRETS = {
  bearer: "Q2xhdWRlRmFrZUJlYXJlcjAxMjM0NTY3ODk",
  anthropic: "sk" + "-ant-api03-FakeFakeFake0123456789abcdef",
  github: "gh" + "p_0123456789abcdefABCDEF0123456789abcd",
  plane: "stsa_fakeplanetoken0123456789abcdef",
  urlPassword: "hunter2-not-a-real-password",
  aws: "AK" + "IAABCDEFGHIJKLMNOP",
};

function leakySnapshot() {
  return {
    schema: "stwin.report.v1",
    passed: false,
    status: "failed",
    goal: `deploy with ${SECRETS.anthropic}`,
    verdicts: [{ id: "v1", status: "FAIL", detail: `npm test printed ${SECRETS.github}` }],
    denials: [
      { kind: "run", target: `curl -H "Authorization: Bearer ${SECRETS.bearer}" https://api.example.com`, rule: "network" },
      { kind: "run", target: `git push https://bot:${SECRETS.urlPassword}@github.com/acme/app.git`, rule: "push" },
    ],
    crashes: [{ ts: "2026-10-20T00:00:00Z", reason: `SESSIONTWIN_WORKER_TOKEN=${SECRETS.plane}` }],
    nested: { deeper: [[`aws ${SECRETS.aws}`]] },
    counts: { effects_count: 3, spend_usd: null, chain_ok: true },
    citations: { ledger_events: 7, last_seq: 7, local_head: HEAD },
  };
}

describe("a close carries no credential off the machine", () => {
  let home;
  let savedHome;
  let originalFetch;
  let cloudClose;
  const posted = [];

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-close-redact-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, status: "failed" }) };
    };
    const mod = await import(`../lib/cloud.js?t=close-redact-${Date.now()}`);
    cloudClose = mod.cloudClose;
    mod.saveCloudConfig({ token: "stwin_redact_fixture", workspace_id: "ws-redact", api_base: "https://example.test/api/functions" });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("no secret in the snapshot or the summary reaches the plane — each is masked where it stood", async () => {
    posted.length = 0;
    const snap = leakySnapshot();
    const r = await cloudClose("m-leaky", {
      passed: false,
      status: "failed",
      summary: `stwin report: blocked curl -H "Authorization: Bearer ${SECRETS.bearer}"`,
      runtime_snapshot: snap,
    });
    assert.equal(r.ok, true, `harness: the close was not accepted: ${JSON.stringify(r)}`);
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    assert.equal(posted[0].action, "close", "harness: what reached the plane was not the close");

    const wire = JSON.stringify(posted[0]);
    for (const [name, value] of Object.entries(SECRETS)) {
      assert.ok(!wire.includes(value), `the ${name} secret crossed the wire in the close: ${wire}`);
    }
    const s = posted[0].runtime_snapshot;
    // Masked in place, not dropped: the founder can still see which field held one.
    assert.match(s.denials[0].target, /Bearer \[redacted\]/);
    assert.match(s.denials[1].target, /\/\/bot:\[redacted\]@github\.com/);
    assert.match(s.goal, /sk-\[redacted\]/);
    assert.match(s.verdicts[0].detail, /ghp_\[redacted\]/);
    assert.match(s.crashes[0].reason, /stsa_\[redacted\]/);
    assert.match(s.nested.deeper[0][0], /AKIA\[redacted\]/);
    assert.match(posted[0].summary, /Bearer \[redacted\]/);
    // What is not a string is not touched.
    assert.deepEqual(s.counts, { effects_count: 3, spend_usd: null, chain_ok: true });
  });

  it("the ledger head is still the one object, sent twice, unchanged", async () => {
    posted.length = 0;
    await cloudClose("m-head", { passed: false, status: "failed", runtime_snapshot: leakySnapshot() });
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    assert.deepEqual(posted[0].local_head, HEAD);
    assert.deepEqual(posted[0].runtime_snapshot.citations.local_head, HEAD);
  });

  it("the caller's snapshot is not rewritten — the local record keeps what the runtime said", async () => {
    posted.length = 0;
    const snap = leakySnapshot();
    await cloudClose("m-local", { passed: false, status: "failed", runtime_snapshot: snap });
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    assert.deepEqual(snap, leakySnapshot());
  });

  it("CONTROL: a snapshot with no secret crosses the wire exactly as it was built", async () => {
    posted.length = 0;
    const clean = {
      schema: "stwin.report.v1",
      passed: true,
      status: "completed",
      goal: "fix the failing date parser",
      denials: [{ kind: "write", target: "src/date.js", rule: "scope" }],
      citations: { ledger_events: 7, last_seq: 7, local_head: HEAD },
    };
    await cloudClose("m-clean", { passed: true, status: "completed", summary: "verified", runtime_snapshot: clean });
    assert.equal(posted.length, 1, "harness: the close never reached the stubbed plane");
    assert.deepEqual(posted[0].runtime_snapshot, clean);
    assert.equal(posted[0].summary, "verified");
  });
});
