/**
 * The cloud close must cite the local ledger head.
 *
 * `stwin report --json` now emits `citations.local_head`. `cloudClose` used to
 * send the snapshot and not the head, so Mission Control could be shown a
 * `{passed:true}` nobody's chain produced. The hoist is the one copy: read
 * from the snapshot, sent at the top level, never recomputed here.
 *
 * A snapshot with no head is not a completed close on the locally-started
 * path: `cloudClose` refuses before the wire. Failed closes still send
 * `local_head: null` so the absence is named. machine_queue still posts —
 * the server check is not weakened.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const CLOUD_SRC = readFileSync(join(ROOT, "..", "lib", "cloud.js"), "utf8");

const HASH = "cd".repeat(32);
const HEAD = {
  schema: "stwin.ledger.head.v1",
  hash: HASH,
  seq: 4,
  chain_length: 4,
  chain_ok: true,
};

describe("cloud close cites the local ledger head", () => {
  let home;
  let savedHome;
  let cloudClose;
  let localHeadFromSnapshot;
  let completedCloseNeedsHead;
  let posted;

  let originalFetch;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-local-head-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";

    posted = [];
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, status: "completed", ledger_binding: "bound" }) };
    };

    const mod = await import(`../lib/cloud.js?t=local-head-${Date.now()}`);
    cloudClose = mod.cloudClose;
    localHeadFromSnapshot = mod.localHeadFromSnapshot;
    completedCloseNeedsHead = mod.completedCloseNeedsHead;
    mod.saveCloudConfig({
      token: "stwin_head",
      workspace_id: "ws-head",
      api_base: "https://example.test/api/functions",
    });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("localHeadFromSnapshot reads citations.local_head and nothing else", () => {
    assert.deepEqual(localHeadFromSnapshot({
      schema: "stwin.report.v1",
      passed: true,
      citations: { ledger_events: 4, last_seq: 4, local_head: HEAD },
    }), HEAD);
    assert.equal(localHeadFromSnapshot({ citations: { ledger_events: 4 } }), null);
    assert.equal(localHeadFromSnapshot(null), null);
    assert.equal(localHeadFromSnapshot({ citations: { local_head: "not-an-object" } }), null);
  });

  it("honest close hoists the snapshot head onto the wire", async () => {
    posted.length = 0;
    const snap = {
      schema: "stwin.report.v1",
      passed: true,
      status: "completed",
      citations: { ledger_events: 4, last_seq: 4, local_head: HEAD },
    };
    const r = await cloudClose("m-honest", {
      passed: true,
      status: "completed",
      summary: "verified locally",
      runtime_snapshot: snap,
    });
    assert.equal(r.ok, true);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].action, "close");
    assert.equal(posted[0].passed, true);
    assert.deepEqual(posted[0].local_head, HEAD);
    assert.deepEqual(posted[0].runtime_snapshot.citations.local_head, HEAD);
    assert.equal("claim_token" in posted[0], false, "this is the locally-started path — no lease token");
  });

  it("a locally-started completed close with no head is refused — never posted as verified", async () => {
    posted.length = 0;
    const r = await cloudClose("m-unsigned", {
      passed: true,
      status: "completed",
      runtime_snapshot: { schema: "stwin.report.v1", passed: true, citations: { ledger_events: 0 } },
    });
    assert.equal(r.ok, false);
    assert.equal(r.ledger_binding, "absent");
    assert.equal(r.reason, "unbound_head");
    assert.equal(posted.length, 0, "an unsigned completed close must not reach the wire");
  });

  it("a failed close with no head still sends local_head: null — never invented, never omitted", async () => {
    posted.length = 0;
    const r = await cloudClose("m-failed", {
      passed: false,
      status: "failed",
      runtime_snapshot: { schema: "stwin.report.v1", passed: false, citations: { ledger_events: 0 } },
    });
    assert.equal(r.ok, true);
    assert.equal(posted[0].local_head, null);
    assert.equal("local_head" in posted[0], true, "the field must travel; omitting it is a different claim");
  });

  it("machine_queue still posts an unsigned completed close — the server check is not weakened", async () => {
    posted.length = 0;
    const r = await cloudClose("m-queue", {
      passed: true,
      status: "completed",
      claimToken: "morning:host:lease",
      runtime_snapshot: { schema: "stwin.report.v1", passed: true, citations: { ledger_events: 0 } },
    });
    assert.equal(r.ok, true);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].local_head, null);
    assert.equal(posted[0].claim_token, "morning:host:lease");
  });

  it("completedCloseNeedsHead refuses local-start without a head, not machine_queue", () => {
    const unsigned = { schema: "stwin.report.v1", passed: true };
    const blocked = completedCloseNeedsHead(unsigned, { passed: true, status: "completed" });
    assert.equal(blocked?.ledger_binding, "absent");
    assert.equal(
      completedCloseNeedsHead(unsigned, { passed: true, status: "completed", claimToken: "morning:x" }),
      null,
      "machine_queue unsigned close is the server's refusal, not this client's",
    );
    assert.equal(
      completedCloseNeedsHead({ citations: { local_head: HEAD } }, { passed: true, status: "completed" }),
      null,
    );
    assert.equal(
      completedCloseNeedsHead(unsigned, { passed: false, status: "failed" }),
      null,
    );
  });

  it("cloudClose source still hoists via localHeadFromSnapshot", () => {
    assert.match(CLOUD_SRC, /local_head:\s*localHeadFromSnapshot\(runtime_snapshot\)/);
  });

  it("mutation: removing the hoist leaves the close unbound on the wire", () => {
    const mutated = CLOUD_SRC.replace(
      /local_head:\s*localHeadFromSnapshot\(runtime_snapshot\),?/,
      "",
    );
    assert.equal(
      /local_head:\s*localHeadFromSnapshot\(runtime_snapshot\)/.test(mutated),
      false,
      "the mutation did not remove the hoist",
    );
    assert.match(
      CLOUD_SRC,
      /local_head:\s*localHeadFromSnapshot\(runtime_snapshot\)/,
      "live cloudClose must still send local_head from the snapshot —"
        + " without that line the server sees a close that never mentioned the chain",
    );
  });

  it("mutation: dropping the local-start refuse lets an unsigned completed close through", () => {
    assert.match(
      CLOUD_SRC,
      /completedCloseNeedsHead\(runtime_snapshot/,
      "cloudClose must still call completedCloseNeedsHead — without that call,"
        + " locally-started {passed:true} with no head is posted and lands UNBOUND",
    );
    const mutated = CLOUD_SRC.replace(/completedCloseNeedsHead\(runtime_snapshot/g, "/* mutated */ (");
    assert.equal(
      /completedCloseNeedsHead\(runtime_snapshot/.test(mutated),
      false,
      "the mutation did not remove the call",
    );
  });
});
