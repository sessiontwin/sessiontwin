/**
 * A POST THAT WENT OUT STAYS LIVE — EVEN WHEN THE WRITE THAT SAYS SO FAILS.
 *
 * `social_publish_due` claims a due post (`scheduled` → `publishing`),
 * publishes it under the company's own accounts — the one effect this plane
 * calls unrecallable — then writes one `social_publish_attempt` row per
 * network and the terminal `social_post` update. Both writes discarded their
 * `error`. Measured on the real handler before this fix, with ONLY the
 * terminal update failing:
 *
 *   · the tick answered `ok: true` with the post reported `live`;
 *   · the row stayed `publishing`;
 *   · fifteen minutes later the stuck-publish reaper wrote it `unknown` —
 *     "Whether the networks received it is unknown" — about a post whose live
 *     attempt row, with its permalink, sat in the same database. `unknown` is
 *     a state `reschedule` accepts, so the next honest move the user was offered
 *     was to post it again.
 *
 * The fix: both writes are read; the terminal update is retried once; a write
 * that still fails is reported (`outcome_write_failed`), logged, and the tick
 * answers 500 and publishes nothing further. And the reaper reads the attempt
 * rows before it calls a post unknown: when every network the post named has
 * a live attempt, the post is written `live` with its permalink.
 *
 * Measured on the REAL handler under Deno with `Deno.serve` intercepted,
 * against `test/harness/supabase-plane/supabase-fake.js` wrapped by
 * `workspace-probe-kit.mjs`'s fault switch, on the rows it wrote and the
 * publishes it made. `denoAvailable: false` means nothing ran: NOT_MEASURED.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const kit = await import(BASE + "test/harness/supabase-plane/workspace-probe-kit.mjs");
const { hashServiceToken } = await import(BASE + "supabase/functions/_shared/service-token.ts");
const { SOCIAL_DEPARTMENT_ID } = await import(BASE + "supabase/functions/_shared/social-lead-edge.ts");
const { encryptToken } = await import(BASE + "supabase/functions/_shared/social-account-edge.ts");
const { resetSupabaseFake, seedWorkspace, seedAgent, seedTenantRow, dump, createClient } = fake;

const handler = await kit.loadWorkspaceHandler("published-post-stays-live");
const call = kit.workspaceCaller(handler);
const { setFaults, fired } = kit.faultableClient();
Deno.env.set("AYRSHARE_API_KEY", "fake-publisher-key");
Deno.env.set("SOCIAL_ACCOUNT_SECRET", "probe-only-secret");

let publishes = 0;
globalThis.fetch = async (url) => {
  if (String(url).indexOf("ayrshare") < 0) throw new Error("probe: unexpected fetch " + url);
  publishes += 1;
  return new Response(
    JSON.stringify({ postIds: [{ id: "li-1", postUrl: "https://example.test/li-1" }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};

const OWNER = "founder@example.com";
const TOKEN = "stsa_published_post_stays_live_01";
const MIN = 60 * 1000;

async function fixture() {
  resetSupabaseFake();
  setFaults([]);
  publishes = 0;
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedAgent(ws.id, {
    display_name: "Sol", status: "active", hire_phase: "ready",
    outcome_owner: true, leads_department_id: SOCIAL_DEPARTMENT_ID,
  });
  seedTenantRow("social_account", ws.id, {
    network: "linkedin", status: "connected", external_id: "acct-1",
    token_ciphertext: await encryptToken("tenant-publisher-key"),
  });
  seedTenantRow("social_post", ws.id, {
    id: "post-due", status: "scheduled", body: "hello world", networks: ["linkedin"],
    media_ids: [], created_by: "u-" + OWNER,
    scheduled_at: new Date(Date.now() - 60 * MIN).toISOString(),
  });
  seedTenantRow("service_tokens", ws.id, {
    token_hash: await hashServiceToken(TOKEN), scopes: ["integration:use"], expires_at: null,
  });
  return ws;
}

const tick = (ws) => call({ action: "social_publish_due", workspace_id: ws.id }, TOKEN);
const post = () => dump("social_post").find((p) => p.id === "post-due") || {};
const age = async (ws) => {
  /* Fifteen minutes and more pass: the claim is now old enough to reap. */
  await createClient().from("social_post")
    .update({ updated_at: new Date(Date.now() - 60 * MIN).toISOString() })
    .eq("id", "post-due").eq("workspace_id", ws.id);
};
const view = (res) => ({
  status: res.status,
  ok: res.body.ok ?? null,
  reason: res.body.reason ?? null,
  results: res.body.results || null,
  stuck_reaped: res.body.stuck_reaped || null,
  logged: res.log.some((l) => /"level":"error"/.test(l)),
});

const R = {};

/* 1 — the terminal update fails (both tries); the publish itself succeeded. */
{
  const ws = await fixture();
  setFaults([{ table: "social_post", op: "update", when: ({ payload }) => payload?.status === "live" }]);
  const first = await tick(ws);
  const afterFirst = { status: post().status, attempts: dump("social_publish_attempt").map((a) => a.status) };
  const faultFired = fired()[0]?.fired || 0;
  setFaults([]);
  await age(ws);
  const second = await tick(ws);
  R.terminal = {
    first: view(first), afterFirst, faultFired,
    second: view(second),
    final: { status: post().status, permalink: post().permalink ?? null, external_post_id: post().external_post_id ?? null },
    publishes,
  };
}

/* 2 — the attempt row fails to write; the terminal update succeeds. */
{
  const ws = await fixture();
  setFaults([{ table: "social_publish_attempt", op: "insert" }]);
  const first = await tick(ws);
  R.attempt = { first: view(first), final: { status: post().status }, publishes };
}

/* 3 — CONTROL: nothing fails. */
{
  const ws = await fixture();
  const first = await tick(ws);
  R.control = { first: view(first), final: { status: post().status, permalink: post().permalink ?? null }, publishes };
}

/* 4 — CONTROL: a stranded post with NO live attempt is still called unknown. */
{
  const ws = await fixture();
  await createClient().from("social_post")
    .update({ status: "publishing", updated_at: new Date(Date.now() - 60 * MIN).toISOString() })
    .eq("id", "post-due").eq("workspace_id", ws.id);
  const first = await tick(ws);
  R.noAttempt = { first: view(first), final: { status: post().status }, publishes };
}

/* 5 — the terminal update fails ONCE (a transient fault); the retry lands it.
 * The fault switch fires exactly one time, so only a second write can make
 * the post live: with the retry removed, this scenario is scenario 1. */
{
  const ws = await fixture();
  setFaults([{ table: "social_post", op: "update", times: 1, when: ({ payload }) => payload?.status === "live" }]);
  const first = await tick(ws);
  R.retry = {
    first: view(first),
    faultFired: fired()[0]?.fired || 0,
    retryLogged: first.log.some((l) => /post_outcome_write/.test(l)),
    final: { status: post().status, permalink: post().permalink ?? null, external_post_id: post().external_post_id ?? null },
    publishes,
  };
}

/* 6–9 — CONTROLS on the reaper's witness. Every scenario above names ONE
 * network, so "every named network has a live attempt" and "some named
 * network has one" agree on all of them, and a witness row with no permalink
 * is never seen. These pin the pessimistic fold the reaper claims to share
 * with publishPost: a post is reaped \`live\` only when EVERY network it named
 * has a live attempt that carries both a permalink and an external id. */
async function stranded(ws, networks, attempts) {
  await createClient().from("social_post")
    .update({ status: "publishing", networks, updated_at: new Date(Date.now() - 60 * MIN).toISOString() })
    .eq("id", "post-due").eq("workspace_id", ws.id);
  for (const a of attempts) {
    seedTenantRow("social_publish_attempt", ws.id, { post_id: "post-due", status: "live", error: null, ...a });
  }
}
const reaped = (res) => (res.body.stuck_reaped || []).find((x) => x.post_id === "post-due") || null;

/* 6 — two networks named, only one went out: not live. */
{
  const ws = await fixture();
  await stranded(ws, ["linkedin", "x"], [
    { network: "linkedin", permalink: "https://example.test/li-1", external_post_id: "li-1" },
  ]);
  const first = await tick(ws);
  R.partial = {
    first: view(first), reaped: reaped(first),
    final: { status: post().status, permalink: post().permalink ?? null }, publishes,
  };
}

/* 7 — the one live attempt has no permalink: it is not a witness. */
{
  const ws = await fixture();
  await stranded(ws, ["linkedin"], [
    { network: "linkedin", permalink: null, external_post_id: "li-1" },
  ]);
  const first = await tick(ws);
  R.noPermalink = {
    first: view(first), reaped: reaped(first),
    final: { status: post().status, permalink: post().permalink ?? null }, publishes,
  };
}

/* 8 — the one live attempt has no external id: it is not a witness. */
{
  const ws = await fixture();
  await stranded(ws, ["linkedin"], [
    { network: "linkedin", permalink: "https://example.test/li-1", external_post_id: null },
  ]);
  const first = await tick(ws);
  R.noExternalId = {
    first: view(first), reaped: reaped(first),
    final: { status: post().status, external_post_id: post().external_post_id ?? null }, publishes,
  };
}

/* 9 — the post names no network at all; a stray live row does not make it live. */
{
  const ws = await fixture();
  await stranded(ws, [], [
    { network: "linkedin", permalink: "https://example.test/li-1", external_post_id: "li-1" },
  ]);
  const first = await tick(ws);
  R.noNetworks = {
    first: view(first), reaped: reaped(first),
    final: { status: post().status, permalink: post().permalink ?? null }, publishes,
  };
}

console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "published-post-stays-live-"));
writeFileSync(join(dir, "probe.mjs"), PROBE);
let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
  });
  it("every scenario reported", () => {
    for (const k of ["terminal", "attempt", "control", "noAttempt", "retry", "partial", "noPermalink", "noExternalId", "noNetworks"]) {
      assert.ok(R?.[k], k);
    }
  });
});

describe("1 · the terminal write fails after a real publish", () => {
  it("the fixture published once and the fault fired on the terminal write", () => {
    assert.equal(R.terminal.publishes, 1, JSON.stringify(R.terminal));
    assert.ok(R.terminal.faultFired >= 1, "the fault never fired — this scenario proved nothing");
    assert.deepEqual(R.terminal.afterFirst.attempts, ["live"], "the live attempt row is the witness");
  });

  it("the tick does not answer ok:true", () => {
    assert.notEqual(
      R.terminal.first.ok, true,
      "the tick reported success over a post whose outcome was never written: "
      + JSON.stringify(R.terminal.first),
    );
    assert.equal(R.terminal.first.status, 500, JSON.stringify(R.terminal.first));
    assert.equal(R.terminal.first.reason, "social_outcome_write_failed", JSON.stringify(R.terminal.first));
  });

  it("the result names the write that failed, and it is logged", () => {
    const r = (R.terminal.first.results || []).find((x) => x.post_id === "post-due") || {};
    assert.equal(r.outcome_write_failed, true, JSON.stringify(R.terminal.first.results));
    assert.ok(R.terminal.first.logged, "the failed write never reached the function log");
  });

  it("after the claim ages and a second tick runs, the post is live — not unknown", () => {
    assert.equal(
      R.terminal.final.status, "live",
      "the reaper called a published post unknown while its live attempt row existed: "
      + JSON.stringify(R.terminal),
    );
    assert.equal(R.terminal.final.permalink, "https://example.test/li-1");
    assert.equal(R.terminal.final.external_post_id, "li-1");
  });

  it("and it was never published a second time", () => {
    assert.equal(R.terminal.publishes, 1);
  });
});

describe("2 · the attempt row fails to write", () => {
  it("the tick does not answer ok:true, and names the failed write", () => {
    assert.notEqual(R.attempt.first.ok, true, JSON.stringify(R.attempt.first));
    assert.equal(R.attempt.first.status, 500, JSON.stringify(R.attempt.first));
    assert.equal(R.attempt.first.reason, "social_outcome_write_failed", JSON.stringify(R.attempt.first));
    const r = (R.attempt.first.results || []).find((x) => x.post_id === "post-due") || {};
    assert.equal(r.outcome_write_failed, true, JSON.stringify(R.attempt.first.results));
  });

  it("the post row itself still records what happened", () => {
    assert.equal(R.attempt.final.status, "live", JSON.stringify(R.attempt));
    assert.equal(R.attempt.publishes, 1);
  });
});

describe("CONTROLS", () => {
  it("with nothing failing, the tick is ok and the post is live with its permalink", () => {
    assert.equal(R.control.first.status, 200, JSON.stringify(R.control.first));
    assert.equal(R.control.first.ok, true);
    assert.equal(R.control.final.status, "live");
    assert.equal(R.control.final.permalink, "https://example.test/li-1");
  });

  it("a stranded post with no live attempt is still told the truth: unknown", () => {
    assert.equal(R.noAttempt.final.status, "unknown", JSON.stringify(R.noAttempt));
    assert.equal(R.noAttempt.publishes, 0, "a stranded post must never be re-published");
  });
});

describe("5 · one transient fault on the terminal write is retried once", () => {
  it("the fault fired exactly once, and the publish happened once", () => {
    assert.equal(R.retry.faultFired, 1, "the fault never fired — this scenario proved nothing: " + JSON.stringify(R.retry));
    assert.equal(R.retry.publishes, 1, JSON.stringify(R.retry));
  });

  it("the second write lands: the tick is ok and the post is live with its permalink", () => {
    assert.equal(
      R.retry.final.status, "live",
      "a single transient fault stranded a published post — the terminal write was not retried: "
      + JSON.stringify(R.retry),
    );
    assert.equal(R.retry.final.permalink, "https://example.test/li-1");
    assert.equal(R.retry.final.external_post_id, "li-1");
    assert.equal(R.retry.first.status, 200, JSON.stringify(R.retry.first));
    assert.equal(R.retry.first.ok, true, JSON.stringify(R.retry.first));
    const r = (R.retry.first.results || []).find((x) => x.post_id === "post-due") || {};
    assert.notEqual(r.outcome_write_failed, true, JSON.stringify(R.retry.first.results));
  });

  it("the failed first try is still logged", () => {
    assert.ok(R.retry.retryLogged, "the transient fault never reached the function log");
  });
});

describe("6–9 · CONTROLS — the reaper's witness is every named network, each with a permalink and an id", () => {
  it("two networks named and only linkedin went out: the post is unknown, not live", () => {
    assert.equal(R.partial.first.status, 200, JSON.stringify(R.partial.first));
    assert.deepEqual(R.partial.reaped, { post_id: "post-due", from: "publishing", to: "unknown" }, JSON.stringify(R.partial));
    assert.equal(
      R.partial.final.status, "unknown",
      "the reaper called a post live when only one of the two networks it named has a live attempt: "
      + JSON.stringify(R.partial),
    );
    assert.equal(R.partial.final.permalink, null, "a partial outcome must not borrow one network's permalink");
    assert.equal(R.partial.publishes, 0, "a stranded post must never be re-published");
  });

  it("a live attempt with no permalink is not a witness: the post is unknown, never permalink \"null\"", () => {
    assert.equal(R.noPermalink.first.status, 200, JSON.stringify(R.noPermalink.first));
    assert.deepEqual(R.noPermalink.reaped, { post_id: "post-due", from: "publishing", to: "unknown" }, JSON.stringify(R.noPermalink));
    assert.equal(R.noPermalink.final.status, "unknown", JSON.stringify(R.noPermalink));
    assert.equal(R.noPermalink.final.permalink, null, JSON.stringify(R.noPermalink));
    assert.equal(R.noPermalink.publishes, 0);
  });

  it("a live attempt with no external id is not a witness: the post is unknown", () => {
    assert.equal(R.noExternalId.first.status, 200, JSON.stringify(R.noExternalId.first));
    assert.deepEqual(R.noExternalId.reaped, { post_id: "post-due", from: "publishing", to: "unknown" }, JSON.stringify(R.noExternalId));
    assert.equal(R.noExternalId.final.status, "unknown", JSON.stringify(R.noExternalId));
    assert.equal(R.noExternalId.final.external_post_id, null, JSON.stringify(R.noExternalId));
    assert.equal(R.noExternalId.publishes, 0);
  });

  it("a post that names no network is unknown, whatever stray attempt rows exist", () => {
    assert.equal(R.noNetworks.first.status, 200, JSON.stringify(R.noNetworks.first));
    assert.deepEqual(R.noNetworks.reaped, { post_id: "post-due", from: "publishing", to: "unknown" }, JSON.stringify(R.noNetworks));
    assert.equal(R.noNetworks.final.status, "unknown", JSON.stringify(R.noNetworks));
    assert.equal(R.noNetworks.publishes, 0);
  });
});
