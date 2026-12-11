/**
 * A hook that vanished, a hook we may not look at, and a GitHub we could not
 * reach are three different facts. Collapsing any two of them is how this
 * product would tell a founder their webhook was deleted because GitHub was
 * busy — or tell their everything is fine because nobody has looked since April.
 *
 * Two gaps the previous lane left deliberately, and both of them turn a visible
 * problem into an invisible one:
 *
 *   1. Nothing ever re-checked presence, so `hook_present_on_github` read
 *      `unknown` forever and the freshest evidence a repo could have was the
 *      stamp written at install time — a record of an intention.
 *   2. `granted_scopes` filled only on reconnect, so `reconsent_required` could
 *      never shrink, including for credentials that already held the scope.
 *
 * The reason nobody fixed (1) was sound and is preserved here: a health page
 * that calls GitHub on every render reports a rate limit as a missing hook.
 * This platform is measured to return rate limits as a 500 and sometimes as a
 * 401 that blames the credential, and a sibling lane had to repair `morning`
 * for reading exactly that as a revocation. So every test below asks the same
 * question in a different shape: can a transport failure become a verdict?
 *
 * The transport is fake throughout, and that is stated rather than papered
 * over. Nothing here has met real GitHub — see the note at the end of
 * docs/GITHUB-WEBHOOK.md for what remains unproven.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkRepoWebhook,
  sweepRepoWebhooks,
  WEBHOOK_PRESENCE_OUTCOME,
  WEBHOOK_SWEEP_DEFAULT_BUDGET,
} from "../base44/shared/github-webhook.js";
import {
  repoWebhookHealth,
  webhookSummary,
  webhookPresenceAge,
  webhookPresenceIsStale,
  buildConnectionHealth,
  WEBHOOK_PRESENCE_FRESH_MS,
  WEBHOOK_PRESENCE_STALE_MS,
} from "../base44/shared/connection-health.js";
import {
  refreshGrantedScopes,
  scopeLearningDecision,
  hookCapabilityOf,
  parseGitHubGrantedScopes,
  GITHUB_HOOK_SCOPE,
  GITHUB_SCOPES,
  HOOK_CAPABILITY,
  SCOPE_LEARN_OUTCOME,
} from "../base44/shared/github-oauth.js";

const HOUR = 3600 * 1000;
const NOW = Date.parse("2026-08-11T12:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();

const grantedConn = () => ({ id: "c1", workspace_id: "ws-a", granted_scopes: [...GITHUB_SCOPES] });
const legacyConn = () => ({ id: "c0", workspace_id: "ws-a" });

/**
 * A transport that answers like GitHub and records every call.
 *
 * The recording is load-bearing: "did we call GitHub at all" is the difference
 * between refusing to ask and asking and being refused, and those two produce
 * the same `unknown` in the payload.
 *
 * @param {{
 *   hookGet?: number|"throw", hookList?: number|"throw", hooks?: object[],
 *   userStatus?: number, scopesHeader?: string|null,
 * }} opts
 */
function fakeGitHub({
  hookGet = 200,
  hookList = 200,
  hooks = [],
  userStatus = 200,
  scopesHeader = null,
} = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || "GET").toUpperCase();
    calls.push({ url: u, method });

    const res = (status, body, headers = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => (k.toLowerCase() in headers ? headers[k.toLowerCase()] : null) },
      async json() { return body; },
      async text() { return JSON.stringify(body); },
    });

    if (/\/user$/.test(u)) {
      if (userStatus !== 200) return res(userStatus, { message: "nope" });
      return res(200, { login: "alice", id: 1 },
        scopesHeader === null ? {} : { "x-oauth-scopes": scopesHeader });
    }
    if (/\/hooks\?/.test(u) && method === "GET") {
      if (hookList === "throw") throw new Error("socket hang up");
      if (hookList !== 200) return res(hookList, { message: "Not Found" });
      return res(200, hooks);
    }
    if (/\/hooks\/\d+$/.test(u) && method === "GET") {
      if (hookGet === "throw") throw new Error("socket hang up");
      if (hookGet !== 200) return res(hookGet, { message: "Not Found" });
      const id = Number(u.split("/").pop());
      const row = hooks.find((h) => h.id === id);
      return row
        ? res(200, { ...row, config: { url: "https://d/", secret: "********" } })
        : res(404, { message: "Not Found" });
    }
    return res(404, { message: "unexpected call" });
  };
  return { impl, calls };
}

/** Minimal service-role client over in-memory rows. */
function fakeStore({ repositories = [], connections = [] } = {}) {
  const repoRows = repositories.map((r) => ({ ...r }));
  const connRows = connections.map((c) => ({ ...c }));
  const updates = [];
  return {
    repoRows,
    connRows,
    updates,
    entities: {
      Repository: {
        async get(id) { return repoRows.find((r) => r.id === id) || null; },
        async update(id, patch) {
          const row = repoRows.find((r) => r.id === id);
          if (!row) throw new Error("not found");
          updates.push({ entity: "Repository", id, patch });
          Object.assign(row, patch);
          return row;
        },
      },
      GitConnection: {
        async update(id, patch) {
          const row = connRows.find((c) => c.id === id);
          if (!row) throw new Error("not found");
          updates.push({ entity: "GitConnection", id, patch });
          Object.assign(row, patch);
          return row;
        },
      },
    },
  };
}

/* ── how old the answer is ────────────────────────────────────────────────── */

describe("a presence answer that does not say how old it is is not an answer", () => {
  it("never measured is null, never zero", () => {
    // Zero is a measurement meaning "just now", and it would make the
    // never-checked repo the freshest thing on the page.
    const a = webhookPresenceAge(null, NOW);
    assert.equal(a.age_seconds, null);
    assert.equal(a.freshness, "never");
  });

  it("names the age band from the timestamp, at the boundaries", () => {
    assert.equal(webhookPresenceAge(ago(0), NOW).freshness, "fresh");
    assert.equal(webhookPresenceAge(ago(WEBHOOK_PRESENCE_FRESH_MS - 1000), NOW).freshness, "fresh");
    assert.equal(webhookPresenceAge(ago(WEBHOOK_PRESENCE_FRESH_MS), NOW).freshness, "aging");
    assert.equal(webhookPresenceAge(ago(WEBHOOK_PRESENCE_STALE_MS - 1000), NOW).freshness, "aging");
    assert.equal(webhookPresenceAge(ago(WEBHOOK_PRESENCE_STALE_MS), NOW).freshness, "stale");
    assert.equal(webhookPresenceAge(ago(90 * 24 * HOUR), NOW).age_seconds, 90 * 24 * 3600);
  });

  it("a timestamp we cannot parse is unknown, not fresh", () => {
    // The tempting default is to treat a bad value as "now" and move on. That
    // is a corrupt field reading as the best possible news.
    const a = webhookPresenceAge("last Tuesday", NOW);
    assert.equal(a.freshness, "unknown");
    assert.equal(a.age_seconds, null);
  });

  it("a timestamp from the future is clock disagreement, not a fresher answer", () => {
    const a = webhookPresenceAge(new Date(NOW + 10 * HOUR).toISOString(), NOW);
    assert.equal(a.age_seconds, 0, "clamped, never negative");
    assert.equal(a.freshness, "fresh");
  });

  it("the health row carries the age beside the claim", () => {
    const h = repoWebhookHealth({
      full_name: "acme/alpha",
      webhook_present_on_github: "yes",
      webhook_checked_at: ago(3 * HOUR),
      webhook_check_source: "probe",
    }, NOW);
    assert.equal(h.hook_present_on_github, "yes");
    assert.equal(h.checked_age_seconds, 3 * 3600);
    assert.equal(h.presence_freshness, "fresh");
  });

  it("a stale 'yes' is still 'yes' — the observation is labelled, not deleted", () => {
    // Downgrading an old measurement to "unknown" would be inventing an
    // absence. It WAS measured. It is simply no longer evidence about now, and
    // the payload has to be able to say both things at once.
    const h = repoWebhookHealth({
      full_name: "acme/alpha",
      webhook_install_state: "installed",
      webhook_installed_at: ago(90 * 24 * HOUR),
      webhook_present_on_github: "yes",
      webhook_checked_at: ago(90 * 24 * HOUR),
      webhook_check_source: "install",
    }, NOW);
    assert.equal(h.hook_present_on_github, "yes");
    assert.equal(h.presence_freshness, "stale");
    assert.equal(h.checked_age_seconds, 90 * 24 * 3600);
  });

  it("no age is attached to a claim that was never made", () => {
    const h = repoWebhookHealth({ full_name: "acme/alpha" }, NOW);
    assert.equal(h.hook_present_on_github, "unknown");
    assert.equal(h.checked_age_seconds, null);
    assert.equal(h.presence_freshness, "never");
  });

  it("the roll-up splits the checked population by age", () => {
    const s = webhookSummary([
      { full_name: "a/1", webhook_present_on_github: "yes", webhook_checked_at: ago(1 * HOUR) },
      { full_name: "a/2", webhook_present_on_github: "yes", webhook_checked_at: ago(10 * HOUR) },
      { full_name: "a/3", webhook_present_on_github: "yes", webhook_checked_at: ago(40 * HOUR) },
      { full_name: "a/4" },
    ], NOW);
    assert.equal(s.verified_present, 3, "all three were measured present at some point");
    assert.equal(s.presence_fresh, 1);
    assert.equal(s.presence_aging, 1);
    assert.equal(s.presence_stale, 1);
    assert.equal(s.never_checked, 1);
  });

  it("staleness is about the answer, and a repo with no hook id has no answer to age", () => {
    assert.equal(webhookPresenceIsStale({ webhook_checked_at: ago(40 * HOUR) }, NOW), false,
      "no hook id — nothing to look up, which is not staleness");
    assert.equal(webhookPresenceIsStale(
      { webhook_hook_id: "9", webhook_checked_at: ago(40 * HOUR) }, NOW), true);
    assert.equal(webhookPresenceIsStale(
      { webhook_hook_id: "9", webhook_checked_at: ago(1 * HOUR) }, NOW), false);
    assert.equal(webhookPresenceIsStale({ webhook_hook_id: "9" }, NOW), true,
      "never measured is due for a measurement");
  });

  it("connection health says a stale answer is stale, at info and not as a failure", async () => {
    const ws = { id: "ws-a", cli_token_hash: "abc" };
    const repos = [{
      id: "r1", full_name: "acme/alpha",
      webhook_install_state: "installed", webhook_installed_at: ago(90 * 24 * HOUR),
      webhook_hook_id: "901", webhook_present_on_github: "yes",
      webhook_checked_at: ago(90 * 24 * HOUR), webhook_last_event_at: ago(2 * HOUR),
    }];
    const sr = {
      entities: {
        GitConnection: { async filter() { return [{ github_login: "alice" }]; } },
        MailConnection: { async filter() { return []; } },
        Repository: { async filter() { return repos; } },
        Mission: { async filter() { return []; } },
        Environment: { async filter() { return []; } },
      },
    };
    const health = await buildConnectionHealth(sr, ws);
    const stale = health.checks.find((c) => c.id === "webhook_presence_stale");
    assert.ok(stale, "the page says the answer is old");
    assert.equal(stale.level, "info", "old is not broken");
    assert.match(stale.message, /not\s+evidence about now/i);
    assert.equal(health.webhook_summary.presence_stale, 1);
    // And it still reports what was actually measured, both times.
    assert.equal(health.webhooks[0].hook_present_on_github, "yes");
    assert.equal(health.workspace.receiving_github_events, true);
  });
});

/* ── refused, unreachable, absent ─────────────────────────────────────────── */

describe("a GitHub we could not reach never reads as a hook that is not there", () => {
  const repoRow = () => ({
    id: "r1", workspace_id: "ws-a", full_name: "acme/alpha", status: "active",
    webhook_hook_id: "901", webhook_install_state: "installed",
    webhook_present_on_github: "yes", webhook_checked_at: ago(90 * 24 * HOUR),
    webhook_check_source: "install",
  });

  /** Every way this platform is measured to express "not now". */
  for (const [label, opts] of [
    ["a socket that hung up", { hookGet: "throw" }],
    ["a rate limit returned as a 500", { hookGet: 500 }],
    ["a rate limit returned as a 401 that blames the credential", { hookGet: 401 }],
    ["a 403", { hookGet: 403 }],
    ["a 502 from the edge", { hookGet: 502 }],
  ]) {
    it(`${label} is unreachable, and writes nothing`, async () => {
      const sr = fakeStore({ repositories: [repoRow()] });
      const gh = fakeGitHub(opts);
      const res = await checkRepoWebhook(sr, {
        connection: grantedConn(), token: "ghp_x", repository: sr.repoRows[0], fetchImpl: gh.impl,
      });

      assert.equal(res.outcome, WEBHOOK_PRESENCE_OUTCOME.UNREACHABLE);
      assert.equal(res.present, "unknown");
      assert.equal(res.checked, false);
      assert.notEqual(res.present, "no", "a transport failure is not an absence");

      // The last real measurement is untouched — including its timestamp, so it
      // keeps ageing honestly instead of being refreshed by a failure.
      assert.equal(sr.repoRows[0].webhook_present_on_github, "yes");
      assert.equal(sr.repoRows[0].webhook_checked_at, ago(90 * 24 * HOUR));
      assert.equal(sr.repoRows[0].webhook_install_state, "installed");
      assert.equal(sr.updates.length, 0, "nothing was written at all");
    });
  }

  it("a hook GitHub really has lost is absent, corroborated, and says so with a fresh stamp", async () => {
    const sr = fakeStore({ repositories: [repoRow()] });
    // The hook is gone AND the list confirms we can see this repo's hooks.
    const gh = fakeGitHub({ hookGet: 404, hookList: 200, hooks: [{ id: 55, events: [] }] });
    const res = await checkRepoWebhook(sr, {
      connection: grantedConn(), token: "ghp_x", repository: sr.repoRows[0],
      fetchImpl: gh.impl, now: new Date(NOW),
    });

    assert.equal(res.outcome, WEBHOOK_PRESENCE_OUTCOME.ABSENT);
    assert.equal(res.present, "no");
    assert.equal(res.checked, true);
    assert.equal(sr.repoRows[0].webhook_present_on_github, "no");
    assert.equal(sr.repoRows[0].webhook_checked_at, new Date(NOW).toISOString());
    assert.equal(sr.repoRows[0].webhook_check_source, "probe");
    // "installed" is no longer true of the world.
    assert.equal(sr.repoRows[0].webhook_install_state, "unknown");
  });

  it("THE TRAP: losing admin on a repo is refused, not 'someone deleted your webhook'", async () => {
    /* GitHub hides endpoints a credential may not reach — the same behaviour
     * ensureRepoWebhook already reads as a permission answer on install. So a
     * 404 on the hook read has two worlds behind it: the hook is gone, or we
     * are no longer allowed to look. Writing "no" from the bare 404 reports a
     * founder losing repo admin as a deletion, and reports a hook that is
     * sitting there working as missing. */
    const sr = fakeStore({ repositories: [repoRow()] });
    const gh = fakeGitHub({ hookGet: 404, hookList: 404 });
    const res = await checkRepoWebhook(sr, {
      connection: grantedConn(), token: "ghp_x", repository: sr.repoRows[0], fetchImpl: gh.impl,
    });

    assert.equal(res.outcome, WEBHOOK_PRESENCE_OUTCOME.REFUSED);
    assert.equal(res.present, "unknown");
    assert.notEqual(res.present, "no");
    assert.match(res.reason, /administer/i);
    assert.match(res.reason, /not evidence that the hook was removed/i);
    assert.equal(sr.repoRows[0].webhook_present_on_github, "yes", "last measurement stands");
    assert.equal(sr.updates.length, 0);
  });

  it("a 404 we could not corroborate is unreachable, not absent", async () => {
    const sr = fakeStore({ repositories: [repoRow()] });
    const gh = fakeGitHub({ hookGet: 404, hookList: 500 });
    const res = await checkRepoWebhook(sr, {
      connection: grantedConn(), token: "ghp_x", repository: sr.repoRows[0], fetchImpl: gh.impl,
    });
    assert.equal(res.outcome, WEBHOOK_PRESENCE_OUTCOME.UNREACHABLE);
    assert.equal(res.present, "unknown");
    assert.equal(sr.updates.length, 0);
  });

  it("two GitHub reads disagreeing never resolves to an absence", async () => {
    // The single-hook GET 404s but the list still carries the id.
    const sr = fakeStore({ repositories: [repoRow()] });
    const gh = fakeGitHub({ hookGet: 404, hookList: 200, hooks: [{ id: 901, events: [] }] });
    const res = await checkRepoWebhook(sr, {
      connection: grantedConn(), token: "ghp_x", repository: sr.repoRows[0], fetchImpl: gh.impl,
    });
    assert.equal(res.outcome, WEBHOOK_PRESENCE_OUTCOME.PRESENT);
    assert.equal(res.present, "yes");
    assert.equal(sr.repoRows[0].webhook_present_on_github, "yes");
  });

  it("without the scope nothing is asked, and that is refused rather than unknown-shaped prose", async () => {
    const sr = fakeStore({ repositories: [repoRow()] });
    const gh = fakeGitHub();
    const res = await checkRepoWebhook(sr, {
      connection: legacyConn(), token: "ghp_x", repository: sr.repoRows[0], fetchImpl: gh.impl,
    });
    assert.equal(res.outcome, WEBHOOK_PRESENCE_OUTCOME.REFUSED);
    assert.equal(res.present, "unknown");
    assert.equal(gh.calls.length, 0, "a permission we do not hold is never a request GitHub answers");
  });

  it("no recorded hook id is its own answer, distinct from all of the above", async () => {
    const sr = fakeStore({ repositories: [{ id: "r1", full_name: "acme/alpha" }] });
    const res = await checkRepoWebhook(sr, {
      connection: grantedConn(), token: "ghp_x", repository: sr.repoRows[0],
      fetchImpl: async () => { throw new Error("must not be called"); },
    });
    assert.equal(res.outcome, WEBHOOK_PRESENCE_OUTCOME.NO_HOOK_RECORDED);
    assert.equal(res.present, "unknown");
  });

  it("the five outcomes are five distinct values", () => {
    const vals = Object.values(WEBHOOK_PRESENCE_OUTCOME);
    assert.equal(new Set(vals).size, vals.length);
    assert.equal(vals.length, 5);
  });
});

/* ── the sweep: cadence that cannot manufacture an outage ─────────────────── */

describe("the sweep re-measures what is stale, and spends what it is allowed", () => {
  const stale = (id, over = {}) => ({
    id, workspace_id: "ws-a", connection_id: "c1", full_name: `acme/${id}`, status: "active",
    webhook_hook_id: "901", webhook_install_state: "installed",
    webhook_present_on_github: "yes", webhook_checked_at: ago(40 * HOUR), ...over,
  });
  const resolver = (conn = grantedConn()) => async () => ({ connection: conn, token: "ghp_x" });

  it("asks only about stale answers — a fresh one costs no GitHub call", async () => {
    const sr = fakeStore({
      repositories: [
        stale("r1"),
        stale("r2", { webhook_checked_at: ago(1 * HOUR) }),
        stale("r3", { webhook_hook_id: null }),
      ],
    });
    const gh = fakeGitHub({ hooks: [{ id: 901, events: [] }] });
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows, resolveConnection: resolver(),
      fetchImpl: gh.impl, nowMs: NOW, now: new Date(NOW), refreshScopes: false,
    });

    assert.equal(res.considered, 3);
    assert.equal(res.eligible, 1);
    assert.equal(res.checked, 1);
    assert.equal(res.present, 1);
    assert.equal(res.skipped_fresh, 1);
    assert.equal(res.skipped_no_hook, 1);
    assert.equal(sr.repoRows[0].webhook_checked_at, new Date(NOW).toISOString());
    // The fresh one was not re-stamped, so its age keeps running honestly.
    assert.equal(sr.repoRows[1].webhook_checked_at, ago(1 * HOUR));
  });

  it("the budget caps GitHub calls, and what it could not reach stays stale rather than unknown", async () => {
    const repos = Array.from({ length: 6 }, (_, i) => stale(`r${i}`));
    const sr = fakeStore({ repositories: repos });
    const gh = fakeGitHub({ hooks: [{ id: 901, events: [] }] });
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows, resolveConnection: resolver(),
      fetchImpl: gh.impl, nowMs: NOW, budget: 2, refreshScopes: false,
    });

    assert.equal(res.eligible, 6);
    assert.equal(res.checked, 2, "spent exactly the budget");
    assert.equal(res.skipped_budget, 4);
    assert.equal(gh.calls.length, 2);
    // Nothing was invented for the four it did not reach.
    for (const r of sr.repoRows.slice(2)) {
      assert.equal(r.webhook_checked_at, ago(40 * HOUR));
      assert.equal(repoWebhookHealth(r, NOW).presence_freshness, "stale");
    }
    assert.equal(res.absent, 0);
  });

  it("one unreachable credential is reported once, not once per repository", async () => {
    /* A rate limit is per credential and per hour: the second call in a limited
     * window is guaranteed to fail too. Reporting it five times turns one
     * transport failure into what reads like an outage — and burns five more
     * calls against the same limit while doing it. */
    const repos = Array.from({ length: 5 }, (_, i) => stale(`r${i}`));
    const sr = fakeStore({ repositories: repos });
    const gh = fakeGitHub({ hookGet: 500 });
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows, resolveConnection: resolver(),
      fetchImpl: gh.impl, nowMs: NOW, budget: 10, refreshScopes: false,
    });

    assert.equal(res.unreachable, 1);
    assert.equal(res.skipped_quarantined, 4);
    assert.equal(res.absent, 0, "unreachable never counts as absent");
    assert.equal(res.present, 0);
    assert.equal(gh.calls.length, 1, "the limit was not hammered");
    for (const r of sr.repoRows) assert.equal(r.webhook_present_on_github, "yes");
    assert.equal(sr.updates.length, 0);
  });

  it("the quarantine is per credential — a healthy connection is still swept", async () => {
    const sick = { ...stale("r1"), connection_id: "c-sick" };
    const well = { ...stale("r2"), connection_id: "c-well" };
    const sr = fakeStore({ repositories: [sick, well] });
    const broken = fakeGitHub({ hookGet: 500 });
    const fine = fakeGitHub({ hooks: [{ id: 901, events: [] }] });

    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows,
      async resolveConnection(repo) {
        return repo.connection_id === "c-sick"
          ? { connection: { ...grantedConn(), id: "c-sick" }, token: "tok-sick" }
          : { connection: { ...grantedConn(), id: "c-well" }, token: "tok-well" };
      },
      // Route each credential to its own transport.
      fetchImpl: (url, init) => (String(init?.headers?.Authorization).includes("tok-sick")
        ? broken.impl(url, init)
        : fine.impl(url, init)),
      nowMs: NOW, budget: 10, refreshScopes: false,
    });

    assert.equal(res.unreachable, 1);
    assert.equal(res.present, 1, "the other credential was not punished for the first one");
    assert.equal(res.skipped_quarantined, 0);
  });

  it("a repo whose connection is gone is skipped, not probed and not declared absent", async () => {
    const sr = fakeStore({ repositories: [stale("r1")] });
    const gh = fakeGitHub();
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows, resolveConnection: async () => null,
      fetchImpl: gh.impl, nowMs: NOW, refreshScopes: false,
    });
    assert.equal(res.skipped_no_connection, 1);
    assert.equal(res.absent, 0);
    assert.equal(gh.calls.length, 0);
    assert.equal(sr.updates.length, 0);
  });

  it("a real absence still gets through the sweep", async () => {
    const sr = fakeStore({ repositories: [stale("r1")] });
    const gh = fakeGitHub({ hookGet: 404, hookList: 200, hooks: [] });
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows, resolveConnection: resolver(),
      fetchImpl: gh.impl, nowMs: NOW, now: new Date(NOW), refreshScopes: false,
    });
    assert.equal(res.absent, 1);
    assert.equal(res.unreachable, 0);
    assert.equal(sr.repoRows[0].webhook_present_on_github, "no");
    assert.equal(repoWebhookHealth(sr.repoRows[0], NOW).presence_freshness, "fresh");
  });

  it("an empty sweep invents nothing", async () => {
    const res = await sweepRepoWebhooks(fakeStore({}), {
      repositories: [], resolveConnection: resolver(), nowMs: NOW,
    });
    assert.equal(res.considered, 0);
    assert.equal(res.eligible, 0);
    assert.equal(res.checked, 0);
    assert.equal(res.budget, WEBHOOK_SWEEP_DEFAULT_BUDGET);
    assert.deepEqual(res.results, []);
  });
});

/* ── learning a scope, never assuming one ─────────────────────────────────── */

describe("a connection may learn what it holds; it may never be credited with it", () => {
  it("GitHub saying nothing changes nothing — in either direction", () => {
    for (const reported of [null, undefined]) {
      const d = scopeLearningDecision({ granted_scopes: ["repo"] }, reported);
      assert.equal(d.outcome, SCOPE_LEARN_OUTCOME.NOT_OFFERED);
      assert.equal(d.granted_scopes, null);
      assert.equal(d.changed, false);
      assert.equal(d.gained_hook_scope, false);
    }
  });

  it("GitHub's own answer is believed, in both directions", () => {
    const gain = scopeLearningDecision({ granted_scopes: ["repo"] }, "repo, admin:repo_hook");
    assert.equal(gain.outcome, SCOPE_LEARN_OUTCOME.LEARNED);
    assert.equal(gain.gained_hook_scope, true);
    assert.ok(gain.granted_scopes.includes(GITHUB_HOOK_SCOPE));

    const loss = scopeLearningDecision({ granted_scopes: [...GITHUB_SCOPES] }, "repo,read:user");
    assert.equal(loss.lost_hook_scope, true);
    assert.equal(loss.changed, true);
  });

  it("an unchanged answer is learned but writes nothing", () => {
    const d = scopeLearningDecision({ granted_scopes: ["repo", "read:user"] }, "read:user, repo");
    assert.equal(d.outcome, SCOPE_LEARN_OUTCOME.LEARNED);
    assert.equal(d.changed, false, "order is not a change");
  });

  it("FAIL CLOSED SURVIVES: a header GitHub never sent leaves reconsent_required intact", async () => {
    // A fine-grained PAT sends no X-OAuth-Scopes at all. This is the exact case
    // the whole fail-closed default exists for, and the read-path upgrade must
    // not become the hole in it.
    const sr = fakeStore({ connections: [legacyConn()] });
    const gh = fakeGitHub({ scopesHeader: null });
    const conn = sr.connRows[0];

    const res = await refreshGrantedScopes(sr.entities.GitConnection, conn, "ghp_x", { fetchImpl: gh.impl });

    assert.equal(res.outcome, SCOPE_LEARN_OUTCOME.NOT_OFFERED);
    assert.equal(res.persisted, false);
    assert.equal(res.capability, HOOK_CAPABILITY.RECONSENT_REQUIRED);
    assert.match(res.reason, /unknown is not permission/i);
    assert.equal(conn.granted_scopes, undefined, "nothing was recorded");
    assert.equal(sr.updates.length, 0);
    assert.equal(hookCapabilityOf(conn), HOOK_CAPABILITY.RECONSENT_REQUIRED);
  });

  it("a credential that already carries the scope learns it, and the founder does nothing", async () => {
    /* The population this fixes: a classic PAT pasted with admin:repo_hook
     * already ticked. It genuinely holds the permission and was reported
     * forever as unable to use it — fail-closed producing a false negative that
     * no founder action could clear, because reconnecting a PAT records the
     * same scopes it already had. */
    const sr = fakeStore({ connections: [legacyConn()] });
    const gh = fakeGitHub({ scopesHeader: "repo, read:user, admin:repo_hook" });
    const conn = sr.connRows[0];
    assert.equal(hookCapabilityOf(conn), HOOK_CAPABILITY.RECONSENT_REQUIRED);

    const res = await refreshGrantedScopes(sr.entities.GitConnection, conn, "ghp_x", { fetchImpl: gh.impl });

    assert.equal(res.outcome, SCOPE_LEARN_OUTCOME.LEARNED);
    assert.equal(res.gained_hook_scope, true);
    assert.equal(res.persisted, true);
    assert.equal(res.capability, HOOK_CAPABILITY.GRANTED);
    assert.deepEqual(parseGitHubGrantedScopes(sr.connRows[0].granted_scopes),
      ["repo", "read:user", GITHUB_HOOK_SCOPE]);
    // This is GitHub's statement about its own token, recorded — the same kind
    // of evidence as the 201 that proves a hook exists. Not an inference.
    assert.ok(gh.calls.some((c) => /\/user$/.test(c.url)));
  });

  it("an OAuth connection that never consented is told so by GitHub and stays refused", async () => {
    // The other half of the honest answer: learning cannot manufacture a grant
    // that was never made. For these, reconnecting is the only path.
    const sr = fakeStore({ connections: [legacyConn()] });
    const gh = fakeGitHub({ scopesHeader: "repo,read:user" });
    const conn = sr.connRows[0];
    const res = await refreshGrantedScopes(sr.entities.GitConnection, conn, "ghp_x", { fetchImpl: gh.impl });

    assert.equal(res.outcome, SCOPE_LEARN_OUTCOME.LEARNED);
    assert.equal(res.gained_hook_scope, false);
    assert.equal(res.capability, HOOK_CAPABILITY.RECONSENT_REQUIRED);
  });

  it("a token GitHub says carries nothing records nothing-as-a-fact, and still cannot install", async () => {
    const sr = fakeStore({ connections: [{ id: "c1", granted_scopes: ["repo"] }] });
    const gh = fakeGitHub({ scopesHeader: "" });
    const conn = sr.connRows[0];
    const res = await refreshGrantedScopes(sr.entities.GitConnection, conn, "ghp_x", { fetchImpl: gh.impl });
    assert.equal(res.outcome, SCOPE_LEARN_OUTCOME.LEARNED);
    assert.deepEqual(res.granted_scopes, []);
    assert.equal(res.capability, HOOK_CAPABILITY.RECONSENT_REQUIRED);
  });

  it("a rate limit is not a revocation and not a grant", async () => {
    // This platform returns rate limits as a 401 that blames the credential. A
    // sibling lane already had to repair `morning` for reading exactly that as
    // a revocation.
    for (const userStatus of [401, 403, 500, 502]) {
      const sr = fakeStore({ connections: [{ id: "c1", granted_scopes: [...GITHUB_SCOPES] }] });
      const gh = fakeGitHub({ userStatus });
      const conn = sr.connRows[0];
      const res = await refreshGrantedScopes(sr.entities.GitConnection, conn, "ghp_x", { fetchImpl: gh.impl });

      assert.equal(res.outcome, SCOPE_LEARN_OUTCOME.UNREACHABLE, `status ${userStatus}`);
      assert.equal(res.persisted, false);
      assert.equal(res.capability, HOOK_CAPABILITY.GRANTED, "not revoked by a failure");
      assert.deepEqual(parseGitHubGrantedScopes(conn.granted_scopes), [...GITHUB_SCOPES]);
      assert.equal(sr.updates.length, 0);
    }
  });

  it("no credential means no attempt, and no change", async () => {
    const conn = legacyConn();
    const res = await refreshGrantedScopes(null, conn, "", {
      fetchImpl: async () => { throw new Error("must not be called"); },
    });
    assert.equal(res.outcome, SCOPE_LEARN_OUTCOME.NOT_POSSIBLE);
    assert.equal(res.capability, HOOK_CAPABILITY.RECONSENT_REQUIRED);
  });

  it("a storage failure does not lose what GitHub just said", async () => {
    const conn = legacyConn();
    const gh = fakeGitHub({ scopesHeader: `repo,${GITHUB_HOOK_SCOPE}` });
    const entity = { async update() { throw new Error("write failed"); } };
    const res = await refreshGrantedScopes(entity, conn, "ghp_x", { fetchImpl: gh.impl });

    assert.equal(res.outcome, SCOPE_LEARN_OUTCOME.LEARNED);
    assert.equal(res.persisted, false, "and it says the write did not land");
    // The capability this request acts on is the measured one, not the stale one.
    assert.equal(hookCapabilityOf(conn), HOOK_CAPABILITY.GRANTED);
  });

  it("the sweep upgrades a legacy connection and then probes with it", async () => {
    const sr = fakeStore({
      repositories: [{
        id: "r1", workspace_id: "ws-a", connection_id: "c0", full_name: "acme/alpha",
        status: "active", webhook_hook_id: "901", webhook_install_state: "installed",
        webhook_present_on_github: "yes", webhook_checked_at: ago(40 * HOUR),
      }],
      connections: [legacyConn()],
    });
    const gh = fakeGitHub({
      scopesHeader: `read:user, repo, ${GITHUB_HOOK_SCOPE}`,
      hooks: [{ id: 901, events: ["check_run", "pull_request"] }],
    });
    const conn = sr.connRows[0];

    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows,
      resolveConnection: async () => ({ connection: conn, token: "ghp_x" }),
      entity: sr.entities.GitConnection,
      fetchImpl: gh.impl, nowMs: NOW, now: new Date(NOW),
    });

    assert.equal(res.scopes_learned, 1);
    assert.equal(res.present, 1);
    assert.equal(hookCapabilityOf(sr.connRows[0]), HOOK_CAPABILITY.GRANTED);
    assert.equal(res.results[0].gained_hook_scope, true);
  });

  it("scopes are read once per credential, not once per repository", async () => {
    /* Scopes are a property of the token. Twenty repos on one connection asking
     * twenty times would double the sweep's cost against the very rate limit
     * the budget exists to stay under, to re-read an answer that cannot have
     * changed between two calls in the same loop. */
    const repos = Array.from({ length: 4 }, (_, i) => ({
      id: `r${i}`, connection_id: "c1", full_name: `acme/r${i}`, status: "active",
      webhook_hook_id: "901", webhook_present_on_github: "yes",
      webhook_checked_at: ago(40 * HOUR),
    }));
    const sr = fakeStore({ repositories: repos, connections: [legacyConn()] });
    const gh = fakeGitHub({
      scopesHeader: `repo, ${GITHUB_HOOK_SCOPE}`,
      hooks: [{ id: 901, events: [] }],
    });
    const conn = sr.connRows[0];

    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows,
      resolveConnection: async () => ({ connection: conn, token: "ghp_x" }),
      entity: sr.entities.GitConnection,
      fetchImpl: gh.impl, nowMs: NOW, budget: 10,
    });

    assert.equal(res.checked, 4);
    assert.equal(res.present, 4);
    assert.equal(gh.calls.filter((c) => /\/user$/.test(c.url)).length, 1,
      "one whoami for the credential, not one per repo");
    assert.equal(res.scopes_learned, 1);
  });

  it("the sweep does not probe with a credential it could not identify", async () => {
    const sr = fakeStore({
      repositories: [{
        id: "r1", connection_id: "c1", full_name: "acme/alpha", status: "active",
        webhook_hook_id: "901", webhook_present_on_github: "yes",
        webhook_checked_at: ago(40 * HOUR),
      }],
      connections: [grantedConn()],
    });
    const gh = fakeGitHub({ userStatus: 500 });
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows,
      resolveConnection: async () => ({ connection: sr.connRows[0], token: "ghp_x" }),
      entity: sr.entities.GitConnection,
      fetchImpl: gh.impl, nowMs: NOW,
    });

    assert.equal(res.unreachable, 1);
    assert.equal(res.absent, 0);
    assert.equal(gh.calls.filter((c) => /hooks/.test(c.url)).length, 0,
      "no hook call was spent on a credential we could not even identify");
    assert.equal(sr.repoRows[0].webhook_present_on_github, "yes");
  });
});
