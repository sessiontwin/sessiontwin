/**
 * S2 — connect, publish, verify. docs/SOCIAL-SUPER-AGENT.md §4 · §8 · §11.
 *
 * The three outcomes the founder's whole trust rests on, driven through a mock
 * adapter: an id and a URL is Live, an empty body is Unknown, a 401 is them
 * problem to fix and says which account.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pub = await import(pathToFileURL(join(ROOT, "functions/_shared/social-publish-edge.ts")).href);
const adapterMod = await import(pathToFileURL(join(ROOT, "functions/_shared/social-adapter-edge.ts")).href);
const acct = await import(pathToFileURL(join(ROOT, "functions/_shared/social-account-edge.ts")).href);
const ws = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
const migration = readFileSync(join(ROOT, "migrations/20260822113000_social_account.sql"), "utf8");

const NOW = "2026-08-25T10:00:00.000Z";
const LEAD = { id: "agent-social", display_name: "Noa" };
const POST = {
  id: "p1",
  body: "Shipping today.",
  networks: ["linkedin"],
  media_ids: [],
  created_by: "user-1",
  scheduled_at: "2026-08-25T09:00:00Z",
  status: "scheduled",
};
const CONNECTED = [{ network: "linkedin", status: "connected", token_expires_at: null }];

/** A publisher that returns whatever the test hands it. */
function mockAdapter(result) {
  return async () => result;
}

describe("no token, no publish", () => {
  it("refuses a network that was never connected, and names it", () => {
    const d = pub.decidePublish({ post: POST, lead: LEAD, accounts: [], now: NOW });
    assert.equal(d.allow, false);
    assert.equal(d.reason, "no_account");
    assert.equal(d.needs_you, true);
    assert.match(d.error, /connect linkedin/i);
  });

  it("refuses a dead token and asks for a reconnect", () => {
    const d = pub.decidePublish({
      post: POST,
      lead: LEAD,
      accounts: [{ network: "linkedin", status: "needs_reconnect" }],
      now: NOW,
    });
    assert.equal(d.reason, "token_dead");
    assert.equal(d.needs_you, true);
  });

  it("refuses a token that expired while the post was waiting", () => {
    const d = pub.decidePublish({
      post: POST,
      lead: LEAD,
      accounts: [{ network: "linkedin", status: "connected", token_expires_at: "2026-08-20T00:00:00Z" }],
      now: NOW,
    });
    assert.equal(d.reason, "token_dead");
  });

  it("refuses when nobody runs Social", () => {
    const d = pub.decidePublish({ post: POST, lead: null, accounts: CONNECTED, now: NOW });
    assert.equal(d.reason, "no_lead");
    assert.equal(d.needs_you, true);
    assert.match(d.error, /Hire the Social Super Agent/);
  });

  it("refuses a post no person scheduled", () => {
    // §4 — the standing approval IS the founder's write. A row without one is
    // not covered by it, whatever wrote it.
    const d = pub.decidePublish({ post: { ...POST, created_by: null }, lead: LEAD, accounts: CONNECTED, now: NOW });
    assert.equal(d.allow, false);
    assert.match(d.error, /No founder approval/);
  });

  it("does not put a missing network in the judgment queue", () => {
    const d = pub.decidePublish({ post: { ...POST, networks: [] }, lead: LEAD, accounts: CONNECTED, now: NOW });
    assert.equal(d.reason, "no_networks");
    assert.equal(d.needs_you, false, "the user fixes this in the sheet, not in Needs You");
  });

  it("allows it when the lead, the account and the approval are all real", () => {
    const d = pub.decidePublish({ post: POST, lead: LEAD, accounts: CONNECTED, now: NOW });
    assert.equal(d.allow, true);
    assert.deepEqual(d.networks, ["linkedin"]);
  });
});

describe("the three outcomes, through a mock adapter", () => {
  it("id + permalink → Live", async () => {
    const outcome = await pub.publishPost({
      post: POST,
      accounts: CONNECTED,
      networks: ["linkedin"],
      adapter: mockAdapter({ ok: true, post_id: "urn:li:share:9", permalink: "https://linkedin.com/p/9" }),
    });
    assert.equal(outcome.status, "live");
    const update = pub.postUpdateFromOutcome(outcome);
    assert.equal(update.status, "live");
    assert.equal(update.permalink, "https://linkedin.com/p/9");
    assert.equal(update.external_post_id, "urn:li:share:9");
  });

  it("empty response → Unknown, and the post carries no permalink", async () => {
    const outcome = await pub.publishPost({
      post: POST,
      accounts: CONNECTED,
      networks: ["linkedin"],
      adapter: mockAdapter({ ok: null, error: "no id" }),
    });
    assert.equal(outcome.status, "unknown");
    const update = pub.postUpdateFromOutcome(outcome);
    assert.equal(update.status, "unknown");
    assert.equal(update.permalink, null, "Unknown must never carry a link");
    assert.equal(update.external_post_id, null);
  });

  it("401 → Failed, and the ACCOUNT is what needs them", async () => {
    const outcome = await pub.publishPost({
      post: POST,
      accounts: CONNECTED,
      networks: ["linkedin"],
      adapter: mockAdapter({ ok: false, retryable: false, error: "401 unauthorized" }),
    });
    assert.equal(outcome.status, "failed");
    assert.deepEqual(outcome.reconnect, ["linkedin"], "the credential died, not the post");
    assert.equal(pub.postUpdateFromOutcome(outcome).permalink, null);
  });

  it("an ordinary rejection is Failed but does not blame the connection", async () => {
    const outcome = await pub.publishPost({
      post: POST,
      accounts: CONNECTED,
      networks: ["linkedin"],
      adapter: mockAdapter({ ok: false, retryable: false, error: "post body too long" }),
    });
    assert.equal(outcome.status, "failed");
    assert.deepEqual(outcome.reconnect, []);
    assert.match(pub.postUpdateFromOutcome(outcome).blocked_reason, /too long/);
  });

  it("an adapter that throws is Unknown, never Failed and never Live", async () => {
    const outcome = await pub.publishPost({
      post: POST,
      accounts: CONNECTED,
      networks: ["linkedin"],
      adapter: async () => { throw new Error("socket hang up"); },
    });
    assert.equal(outcome.status, "unknown");
  });

  it("one landed and one vanished is NOT a published post", async () => {
    let call = 0;
    const outcome = await pub.publishPost({
      post: { ...POST, networks: ["linkedin", "facebook"] },
      accounts: [...CONNECTED, { network: "facebook", status: "connected" }],
      networks: ["linkedin", "facebook"],
      adapter: async () => (call++ === 0
        ? { ok: true, post_id: "1", permalink: "https://x/1" }
        : { ok: null, error: "no id" }),
    });
    assert.equal(outcome.status, "unknown");
    assert.equal(pub.postUpdateFromOutcome(outcome).permalink, null);
    assert.equal(outcome.attempts.length, 2, "both attempts are recorded either way");
  });
});

describe("reading a real publisher's response", () => {
  it("promotes only on an id and a url", () => {
    const r = adapterMod.readAyrshareResponse(200, {
      postIds: [{ id: "abc", postUrl: "https://linkedin.com/p/abc" }],
    });
    assert.equal(r.ok, true);
    assert.equal(r.permalink, "https://linkedin.com/p/abc");
  });

  it("calls a 200 with nothing in it Unknown", () => {
    assert.equal(adapterMod.readAyrshareResponse(200, {}).ok, null);
    assert.equal(adapterMod.readAyrshareResponse(200, { postIds: [{ id: "abc" }] }).ok, null);
    assert.equal(adapterMod.readAyrshareResponse(200, null).ok, null);
  });

  it("treats 401 as non-retryable and says unauthorized", () => {
    const r = adapterMod.readAyrshareResponse(401, {});
    assert.equal(r.ok, false);
    assert.equal(r.retryable, false);
    assert.equal(pub.isAuthFailure(r), true);
  });

  it("treats 429 and 5xx as retryable, and not as a dead credential", () => {
    for (const code of [429, 500, 503]) {
      const r = adapterMod.readAyrshareResponse(code, {});
      assert.equal(r.retryable, true, `${code} should be retryable`);
      assert.equal(pub.isAuthFailure(r), false);
    }
  });

  it("refuses to publish at all when no publisher is configured", () => {
    delete process.env.AYRSHARE_API_KEY;
    assert.equal(adapterMod.publisherConfigured(), false);
    assert.equal(adapterMod.resolveAdapter(), null);
    assert.match(adapterMod.NO_PUBLISHER, /nothing can go out/);
  });
});

describe("Connect is honest before it is convenient", () => {
  before(() => { process.env.SOCIAL_ACCOUNT_SECRET = "test-only-secret"; });

  it("offers nothing when this deployment has no publisher", () => {
    const nets = acct.connectableNetworks(false);
    assert.equal(nets.length, 4);
    for (const n of nets) {
      assert.equal(n.configured, false);
      assert.match(n.blocked_reason, /No publisher is configured/);
    }
  });

  it("still tells the truth about X when a publisher exists", () => {
    const nets = acct.connectableNetworks(true);
    assert.equal(nets.filter((n) => n.configured).length, 4);
    assert.match(nets.find((n) => n.network === "x").blocked_reason, /paid API/);
    assert.equal(nets.find((n) => n.network === "linkedin").blocked_reason, null);
  });

  it("writes a row only for a network the publisher actually reports", () => {
    const seen = adapterMod.readLinkedAccounts(200, {
      activeSocialAccounts: [
        { platform: "linkedin", userId: "li-1", displayName: "Acme" },
        { platform: "instagram", userId: "ig-1", displayName: "acme.co" },
      ],
    });
    assert.equal(seen.ok, true);
    assert.deepEqual(seen.accounts.map((a) => a.network), ["linkedin", "instagram"]);
    assert.equal(seen.accounts[0].external_id, "li-1");
  });

  it("a valid key with nothing linked is not four green buttons", () => {
    const seen = adapterMod.readLinkedAccounts(200, { activeSocialAccounts: [] });
    assert.equal(seen.ok, true);
    assert.deepEqual(seen.accounts, [], "no accounts means no accounts");
    assert.match(ws, /reason: "nothing_linked"/);
  });

  it("refuses a key the publisher rejected, and writes nothing", () => {
    const seen = adapterMod.readLinkedAccounts(401, {});
    assert.equal(seen.ok, false);
    assert.match(seen.error, /rejected/);
    const connect = ws.slice(ws.indexOf('action === "social_connect_key"'), ws.indexOf('action === "social_disconnect"'));
    const check = connect.indexOf("if (!linked.ok)");
    const write = connect.indexOf('from("social_account").upsert');
    assert.ok(check > -1 && write > check, "the key is verified before any row is written");
  });

  it("stores the key only in ciphertext", async () => {
    const sealed = await acct.encryptToken("real-publisher-key");
    assert.ok(!sealed.includes("real-publisher-key"));
    assert.equal(await acct.decryptToken(sealed), "real-publisher-key");
    await assert.rejects(() => acct.encryptToken(""), /empty credential/);
  });

  it("fails closed when the operator secret is unset", async () => {
    const saved = process.env.SOCIAL_ACCOUNT_SECRET;
    const savedEnc = process.env.ENCRYPTION_SECRET;
    delete process.env.SOCIAL_ACCOUNT_SECRET;
    delete process.env.ENCRYPTION_SECRET;
    await assert.rejects(() => acct.encryptToken("x"), /must set SOCIAL_ACCOUNT_SECRET/);
    process.env.SOCIAL_ACCOUNT_SECRET = saved;
    if (savedEnc) process.env.ENCRYPTION_SECRET = savedEnc;
  });

  it("never reports Connected for a row with no credential", () => {
    const shown = acct.publicSocialAccount({ network: "linkedin", status: "connected", token_ciphertext: null });
    assert.equal(shown.status, "disconnected");
    assert.ok(!("token_ciphertext" in shown), "the credential must not reach the browser");
  });

  it("disconnecting drops the credential and keeps the history", () => {
    const off = ws.slice(ws.indexOf('action === "social_disconnect"'), ws.indexOf('action === "social_publish_due"'));
    assert.match(off, /token_ciphertext: null/);
    assert.match(off, /status: "disconnected"/);
    assert.doesNotMatch(off, /\.delete\(\)/, "retire, never delete");
  });

  it("has no door that leads nowhere", () => {
    // A Connect that returns 501 is not a feature. It was removed rather than
    // left looking like progress.
    assert.doesNotMatch(ws, /exchange_not_implemented/);
    assert.doesNotMatch(ws, /social_connect_start/);
  });
});

describe("the clock's door", () => {
  it("is machine-credential only — a browser cannot publish early", () => {
    const due = ws.slice(ws.indexOf('action === "social_publish_due"'));
    const gate = due.indexOf("requireMachineCredential");
    const write = due.indexOf('from("social_post").update');
    assert.ok(gate > -1 && write > gate, "the machine gate must run before any write");
  });

  it("re-checks that a post is due instead of trusting the query", () => {
    assert.match(ws, /if \(!isDue\(post, nowIso\)\) continue;/);
  });

  it("drains a backlog over several passes rather than in one burst", () => {
    assert.match(ws, /const SOCIAL_PUBLISH_CAP = \d+;/);
    assert.match(ws, /\.limit\(SOCIAL_PUBLISH_CAP\)/);
  });

  it("records every attempt, including the ones that failed", () => {
    assert.match(ws, /from\("social_publish_attempt"\)\.insert/);
    assert.match(ws, /for \(const attempt of outcome\.attempts\)/);
  });

  it("marks the account, not the post, when a credential dies", () => {
    assert.match(ws, /for \(const network of outcome\.reconnect\)/);
    assert.match(ws, /status: "needs_reconnect"/);
  });

  it("asks them to reconnect through the ONE queue, once", () => {
    const due = ws.slice(ws.indexOf('action === "social_publish_due"'));
    assert.match(due, /Reconnect \$\{network\}/, "the item names the network");
    assert.match(due, /from\("approvals"\)\.insert/, "§5.5 — the same queue as everything else");
    assert.match(due, /kind: "judgment"/, "operational items do not reach the founder");
    // Deduped: a network failing every five minutes must ask once.
    /* RESTATED, NOT WEAKENED. These pinned the raw dedupe query, and that query
     * was the defect: written with `maybeSingle()`, TWO open duplicates answer
     * `{data: null, error: PGRST116}`, so the guard read them as "nothing open"
     * and inserted a third every five minutes, for ever. The rule — dedupe on
     * this key, consider only OPEN rows, act on the answer — is asserted here
     * against the helper that now enforces it for all three callers. See
     * the-ask-their-once-guard-cannot-fail-open.test.mjs. */
    assert.match(due, /hasOpenApproval\(sr, workspaceId, \{ question \}\)/);
    assert.match(due, /if \(!already\.open\) \{/);
  });

  it("does not build a second Social inbox", () => {
    assert.doesNotMatch(ws, /social_judgment|social_needs_you|socialQueue/);
  });
});

describe("the tables refuse the two lies", () => {
  it("cannot store Connected without a credential", () => {
    assert.match(migration, /check \(status <> 'connected' or token_ciphertext is not null\)/);
  });

  it("cannot record an attempt as live without both facts", () => {
    assert.match(
      migration,
      /check \(status <> 'live' or \(permalink is not null and external_post_id is not null\)\)/,
    );
  });

  it("keeps one account per network per workspace", () => {
    assert.match(migration, /unique \(workspace_id, network\)/);
  });

  it("fails closed for anon and authenticated alike", () => {
    for (const table of ["social_account", "social_publish_attempt"]) {
      assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`));
      assert.match(migration, new RegExp(`${table}_anon_deny[\\s\\S]*?using \\(false\\)`));
      assert.match(migration, new RegExp(`${table}_authenticated_deny[\\s\\S]*?using \\(false\\)`));
    }
  });
});
