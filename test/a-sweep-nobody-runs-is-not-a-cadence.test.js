/**
 * A sweep nobody runs is not a cadence, and a sweep that ran is not a sweep that
 * reached everything.
 *
 * `sweepRepoWebhooks` was built, tested, and left with no caller — deliberately,
 * because choosing when it runs is choosing how much of the FOUNDER'S OWN GitHub
 * rate limit a freshness band is allowed to eat. That limit is shared with
 * `register_repo`, the OAuth flows and the webhook receiver, so a sweep that
 * competes with them can make the product's primary functions fail in order to
 * keep a health field green.
 *
 * The judgement made here, and what each test below defends:
 *
 *   · THE CADENCE DOES NOT SET THE SPEND — the 24-hour staleness TTL does. A
 *     tick with nothing stale makes zero GitHub calls. That is the property that
 *     makes "every tick" affordable, so it is asserted on the calls, not argued
 *     in prose.
 *   · THE CADENCE SETS THE BURST, and the budget caps it. What the budget could
 *     not reach must stay stale and SAY so — never become an absence, and never
 *     be silently rounded off into a clean-looking run.
 *   · A TARGETED tick does not sweep. `objective_id` means one thing is being
 *     driven; an estate-wide GitHub scan off the back of that call is a
 *     convenience taking a liberty.
 *   · ONE TENANT CANNOT EAT THE BUDGET. The scan is ordered by created_date,
 *     which has nothing to do with whose repos they are.
 *
 * The transport is fake throughout, and nothing here has met real GitHub — see
 * the evidence tier in docs/GITHUB-WEBHOOK.md for what that leaves unproven.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  sweepRepoWebhooks,
  sweepDueRepoWebhooks,
  roundRobinByWorkspace,
  WEBHOOK_SWEEP_SCAN_CAP,
} from "../base44/shared/github-webhook.js";
import { repoWebhookHealth } from "../base44/shared/connection-health.js";
import { encryptGitToken, gitConnectionTokenContext } from "../base44/shared/git-token.js";
import { GITHUB_SCOPES } from "../base44/shared/github-oauth.js";
import {
  tickSuperAgents,
  WEBHOOK_SWEEP_BUDGET_PER_TICK,
} from "../base44/shared/super-agent-tick.js";

const HOUR = 3600 * 1000;
const NOW = Date.parse("2026-08-11T12:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();

process.env.GIT_TOKEN_ENCRYPTION_SECRET ??= "a-sweep-nobody-runs-key";

/** A transport that answers like GitHub and records every call. */
function fakeGitHub({ hookGet = 200, hookList = 200, hooks = [], userStatus = 200 } = {}) {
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
      return res(200, { login: "alice" }, { "x-oauth-scopes": GITHUB_SCOPES.join(", ") });
    }
    if (/\/hooks\?/.test(u) && method === "GET") {
      if (hookList !== 200) return res(hookList, { message: "Not Found" });
      return res(200, hooks);
    }
    if (/\/hooks\/\d+$/.test(u) && method === "GET") {
      if (hookGet !== 200) return res(hookGet, { message: "Not Found" });
      const id = Number(u.split("/").pop());
      const row = hooks.find((h) => h.id === id);
      return row ? res(200, row) : res(404, { message: "Not Found" });
    }
    return res(404, { message: "unexpected call" });
  };
  return { impl, calls };
}

/** A connection row whose token really decrypts, bound to its workspace. */
async function connectionRow(id, workspaceId) {
  const enc = await encryptGitToken(`ghp_${id}`, gitConnectionTokenContext({ workspace_id: workspaceId }));
  return {
    id,
    workspace_id: workspaceId,
    status: "active",
    granted_scopes: [...GITHUB_SCOPES],
    ...enc,
  };
}

/**
 * A service-role client over in-memory rows.
 *
 * `filters` is recorded because "how many rows did the scan read" is the thing a
 * silent cap hides, and the test for `scan_truncated` is a test about that call.
 */
function fakeStore({ repositories = [], connections = [], objectives = null } = {}) {
  const repoRows = repositories.map((r) => ({ ...r }));
  const connRows = connections.map((c) => ({ ...c }));
  const updates = [];
  const filters = [];
  const entities = {
    Repository: {
      async get(id) { return repoRows.find((r) => r.id === id) || null; },
      async filter(where = {}, order, limit = 50) {
        filters.push({ where, order, limit });
        return repoRows
          .filter((r) => Object.entries(where).every(([k, v]) => r[k] === v))
          .slice(0, limit);
      },
      async update(id, patch) {
        const row = repoRows.find((r) => r.id === id);
        if (!row) throw new Error("not found");
        updates.push({ entity: "Repository", id, patch });
        Object.assign(row, patch);
        return row;
      },
    },
    GitConnection: {
      async get(id) { return connRows.find((c) => c.id === id) || null; },
      async update(id, patch) {
        const row = connRows.find((c) => c.id === id);
        if (!row) throw new Error("not found");
        updates.push({ entity: "GitConnection", id, patch });
        Object.assign(row, patch);
        return row;
      },
    },
  };
  if (objectives) {
    entities.Objective = {
      async get(id) { return objectives.find((o) => o.id === id) || null; },
      async filter() { return objectives; },
    };
  }
  return { repoRows, connRows, updates, filters, entities };
}

const staleRepo = (id, over = {}) => ({
  id,
  workspace_id: "ws-a",
  connection_id: "c-a",
  full_name: `acme/${id}`,
  status: "active",
  webhook_hook_id: "901",
  webhook_install_state: "installed",
  webhook_present_on_github: "yes",
  webhook_checked_at: ago(40 * HOUR),
  ...over,
});

/* ── the honesty field: a cap that is silent is a cap that lies ───────────── */

describe("a sweep states whether it reached everything, and never flatters itself", () => {
  it("a caller that did not say whether the list was whole gets UNKNOWN, not 'complete'", async () => {
    // The workspace action reads 100 repo rows and does not say so. "Nobody told
    // me" is not "no", and a sweep that rounded it to `true` would report a
    // partial pass as a clean bill of health.
    const sr = fakeStore({ repositories: [staleRepo("r1")] });
    const gh = fakeGitHub({ hooks: [{ id: 901 }] });
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows,
      resolveConnection: async () => ({ connection: { id: "c-a", workspace_id: "ws-a", granted_scopes: [...GITHUB_SCOPES] }, token: "t" }),
      fetchImpl: gh.impl, nowMs: NOW, now: new Date(NOW), refreshScopes: false,
    });
    assert.equal(res.present, 1);
    assert.equal(res.unreached, 0);
    assert.equal(res.scan_truncated, null, "the caller said nothing, so nothing is known");
    assert.equal(res.complete, null, "finished what it was handed — not 'finished'");
  });

  it("a caller that confirms the list was whole, and nothing left over, is complete", async () => {
    const sr = fakeStore({ repositories: [staleRepo("r1")] });
    const gh = fakeGitHub({ hooks: [{ id: 901 }] });
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows,
      resolveConnection: async () => ({ connection: { id: "c-a", workspace_id: "ws-a", granted_scopes: [...GITHUB_SCOPES] }, token: "t" }),
      fetchImpl: gh.impl, nowMs: NOW, now: new Date(NOW), refreshScopes: false,
      scanTruncated: false,
    });
    assert.equal(res.complete, true);
  });

  it("what the budget could not reach is counted as unreached, and the run is not complete", async () => {
    const sr = fakeStore({ repositories: Array.from({ length: 6 }, (_, i) => staleRepo(`r${i}`)) });
    const gh = fakeGitHub({ hooks: [{ id: 901 }] });
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows,
      resolveConnection: async () => ({ connection: { id: "c-a", workspace_id: "ws-a", granted_scopes: [...GITHUB_SCOPES] }, token: "t" }),
      fetchImpl: gh.impl, nowMs: NOW, budget: 2, refreshScopes: false, scanTruncated: false,
    });
    assert.equal(res.skipped_budget, 4);
    assert.equal(res.unreached, 4);
    assert.equal(res.complete, false);
    assert.equal(res.absent, 0, "out of budget is never an absence");
  });

  it("an unreachable GitHub is unreached — it is not an answer, and it is not completion", async () => {
    const sr = fakeStore({ repositories: [staleRepo("r1")] });
    const gh = fakeGitHub({ hookGet: 500 });
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows,
      resolveConnection: async () => ({ connection: { id: "c-a", workspace_id: "ws-a", granted_scopes: [...GITHUB_SCOPES] }, token: "t" }),
      fetchImpl: gh.impl, nowMs: NOW, refreshScopes: false, scanTruncated: false,
    });
    assert.equal(res.unreachable, 1);
    assert.equal(res.unreached, 1);
    assert.equal(res.complete, false);
    assert.equal(sr.updates.length, 0, "nothing was written from a transport failure");
  });

  it("a refusal IS an answer — we asked, GitHub said no, and that does not make the run partial", async () => {
    // `refused` means the credential may not look. That is a fact about
    // permission, measured, and re-running the sweep will not improve it.
    const sr = fakeStore({ repositories: [staleRepo("r1")] });
    const gh = fakeGitHub();
    const res = await sweepRepoWebhooks(sr, {
      repositories: sr.repoRows,
      resolveConnection: async () => ({ connection: { id: "c-a", workspace_id: "ws-a" }, token: "t" }),
      fetchImpl: gh.impl, nowMs: NOW, refreshScopes: false, scanTruncated: false,
    });
    assert.equal(res.refused, 1);
    assert.equal(res.unreached, 0);
    assert.equal(res.complete, true);
    assert.equal(gh.calls.length, 0, "no scope, so nothing was spent finding out");
  });
});

/* ── the tick entry: its own scan, its own truncation, its own tenancy ────── */

describe("the sweep on the tick scans for itself, and says where its scan stopped", () => {
  it("re-measures a stale answer and leaves a fresh one alone", async () => {
    const conn = await connectionRow("c-a", "ws-a");
    const sr = fakeStore({
      repositories: [staleRepo("r1"), staleRepo("r2", { webhook_checked_at: ago(1 * HOUR) })],
      connections: [conn],
    });
    const gh = fakeGitHub({ hooks: [{ id: 901 }] });
    const res = await sweepDueRepoWebhooks(sr, {
      fetchImpl: gh.impl, now: new Date(NOW), nowMs: NOW,
    });

    assert.equal(res.available, true);
    assert.equal(res.scanned, 2);
    assert.equal(res.eligible, 1);
    assert.equal(res.present, 1);
    assert.equal(res.skipped_fresh, 1);
    assert.equal(res.scan_truncated, false);
    assert.equal(res.complete, true);
    assert.equal(sr.repoRows[0].webhook_checked_at, new Date(NOW).toISOString());
    assert.equal(sr.repoRows[1].webhook_checked_at, ago(1 * HOUR), "the fresh answer keeps ageing honestly");
  });

  it("A TICK WITH NOTHING STALE SPENDS NO GITHUB CALLS — the whole cadence rests on this", async () => {
    // If this ever stops being true, "run it on every tick" stops being a
    // defensible thing to do with the founder's rate limit.
    const conn = await connectionRow("c-a", "ws-a");
    const sr = fakeStore({
      repositories: [
        staleRepo("r1", { webhook_checked_at: ago(1 * HOUR) }),
        staleRepo("r2", { webhook_checked_at: ago(2 * HOUR) }),
      ],
      connections: [conn],
    });
    const gh = fakeGitHub({ hooks: [{ id: 901 }] });
    const res = await sweepDueRepoWebhooks(sr, { fetchImpl: gh.impl, now: new Date(NOW), nowMs: NOW });

    assert.equal(gh.calls.length, 0, "no probe, and no scope read either");
    assert.equal(res.eligible, 0);
    assert.equal(res.checked, 0);
    assert.equal(sr.updates.length, 0);
    assert.equal(res.complete, true, "nothing was due; that is a complete sweep, not an empty one");
  });

  it("a scan that hit its cap says so, and cannot report itself complete", async () => {
    const conn = await connectionRow("c-a", "ws-a");
    const sr = fakeStore({
      repositories: Array.from({ length: 4 }, (_, i) =>
        staleRepo(`r${i}`, { webhook_checked_at: ago(1 * HOUR) })),
      connections: [conn],
    });
    const res = await sweepDueRepoWebhooks(sr, { now: new Date(NOW), nowMs: NOW, scanCap: 2 });

    assert.equal(res.scanned, 2);
    assert.equal(res.scan_cap, 2);
    assert.equal(res.scan_truncated, true);
    assert.equal(res.complete, false, "nothing was due in what it saw, but it did not see everything");
    // cap + 1 is read on purpose: "there were more" must be observed, not guessed.
    assert.equal(sr.filters[0].limit, 3);
  });

  it("the default scan reads one past its cap, so truncation is a measurement", async () => {
    const sr = fakeStore({ repositories: [] });
    await sweepDueRepoWebhooks(sr, { now: new Date(NOW), nowMs: NOW });
    assert.equal(sr.filters[0].limit, WEBHOOK_SWEEP_SCAN_CAP + 1);
    assert.deepEqual(sr.filters[0].where, { status: "active" });
  });

  it("a credential belonging to another workspace is no credential at all", async () => {
    // `connection_id` is a stored string. A row that points across tenants must
    // read as "we cannot ask", never as a token worth trying.
    const foreign = await connectionRow("c-a", "ws-OTHER");
    const sr = fakeStore({ repositories: [staleRepo("r1")], connections: [foreign] });
    const gh = fakeGitHub({ hooks: [{ id: 901 }] });
    const res = await sweepDueRepoWebhooks(sr, { fetchImpl: gh.impl, now: new Date(NOW), nowMs: NOW });

    assert.equal(res.skipped_no_connection, 1);
    assert.equal(res.absent, 0);
    assert.equal(gh.calls.length, 0, "a cross-tenant token was never put on the wire");
    assert.equal(sr.updates.length, 0);
    assert.equal(res.complete, false, "we could not ask, so the run did not reach it");
  });

  it("a revoked connection is not used, and the repo is not declared absent for it", async () => {
    const revoked = { ...(await connectionRow("c-a", "ws-a")), status: "revoked" };
    const sr = fakeStore({ repositories: [staleRepo("r1")], connections: [revoked] });
    const gh = fakeGitHub({ hooks: [{ id: 901 }] });
    const res = await sweepDueRepoWebhooks(sr, { fetchImpl: gh.impl, now: new Date(NOW), nowMs: NOW });
    assert.equal(res.skipped_no_connection, 1);
    assert.equal(gh.calls.length, 0);
    assert.equal(sr.repoRows[0].webhook_present_on_github, "yes", "the last real measurement stands");
  });

  it("a repository scan that fails sweeps nothing and concludes nothing", async () => {
    const sr = fakeStore({ repositories: [] });
    sr.entities.Repository.filter = async () => { throw new Error("entity store down"); };
    const res = await sweepDueRepoWebhooks(sr, { now: new Date(NOW), nowMs: NOW });
    assert.equal(res.available, false);
    assert.match(res.reason, /nothing was swept/);
    assert.equal(res.complete, undefined, "no tally at all, rather than a tally full of zeroes");
  });

  it("a client with no Repository entity reports that it could not look", async () => {
    const res = await sweepDueRepoWebhooks({ entities: {} }, { now: new Date(NOW) });
    assert.equal(res.available, false);
    assert.match(res.reason, /nothing was swept/);
  });
});

/* ── one tenant must not eat the budget ───────────────────────────────────── */

describe("the budget is shared between tenants, not claimed by whoever is newest", () => {
  it("interleaves by workspace and drops nothing", () => {
    const rows = [
      { id: 1, workspace_id: "a" }, { id: 2, workspace_id: "a" }, { id: 3, workspace_id: "a" },
      { id: 4, workspace_id: "b" },
    ];
    const out = roundRobinByWorkspace(rows);
    assert.deepEqual(out.map((r) => r.id), [1, 4, 2, 3]);
    assert.equal(out.length, rows.length, "a reorder, never a filter");
  });

  it("a row with no workspace still comes out the other side", () => {
    const out = roundRobinByWorkspace([{ id: 1 }, { id: 2, workspace_id: "a" }]);
    assert.equal(out.length, 2);
  });

  it("a tenant holding the whole scan cannot starve the one behind it", async () => {
    // Ordered by -created_date, ws-a owns the first six. Without the round-robin
    // the budget of five is spent entirely on ws-a and ws-b's hook stays
    // unmeasured for as long as ws-a keeps creating repositories.
    const connA = await connectionRow("c-a", "ws-a");
    const connB = await connectionRow("c-b", "ws-b");
    const sr = fakeStore({
      repositories: [
        ...Array.from({ length: 6 }, (_, i) => staleRepo(`a${i}`)),
        staleRepo("b1", { workspace_id: "ws-b", connection_id: "c-b" }),
      ],
      connections: [connA, connB],
    });
    const gh = fakeGitHub({ hooks: [{ id: 901 }] });
    const res = await sweepDueRepoWebhooks(sr, {
      fetchImpl: gh.impl, now: new Date(NOW), nowMs: NOW, budget: 5,
    });

    const b1 = sr.repoRows.find((r) => r.id === "b1");
    assert.equal(b1.webhook_checked_at, new Date(NOW).toISOString(), "the second tenant was starved");
    assert.equal(res.skipped_budget, 2);
    assert.equal(res.complete, false, "and the run says it did not reach everything");
  });
});

/* ── the cadence itself: which ticks sweep, and which must not ────────────── */

describe("the sweep rides the tick that already exists, and only the unscoped one", () => {
  const world = (over = {}) => fakeStore({
    repositories: [staleRepo("r1")],
    objectives: [],
    ...over,
  });

  it("the cron tick sweeps, and spends the budget this clock declares", async () => {
    const conn = await connectionRow("c-a", "ws-a");
    const sr = world({ connections: [conn] });
    const out = await tickSuperAgents(sr, { now: NOW });

    assert.equal(out.available, true);
    assert.deepEqual(out.managed, []);
    assert.equal(out.webhook_sweep.available, true);
    assert.equal(out.webhook_sweep.budget, WEBHOOK_SWEEP_BUDGET_PER_TICK);
    assert.equal(out.webhook_sweep.eligible, 1);
  });

  it("A TARGETED TICK DOES NOT SWEEP — one objective is not a licence to scan the estate", async () => {
    const conn = await connectionRow("c-a", "ws-a");
    const sr = world({ connections: [conn] });
    const out = await tickSuperAgents(sr, { objectiveId: "obj-x", now: NOW });

    assert.equal(out.webhook_sweep, null);
    assert.equal(sr.filters.length, 0, "the founder's repositories were not even read");
  });

  it("a sweep that throws does not stop objectives from being managed", async () => {
    const sr = world();
    // Not a rejected promise — a property access that blows up, which is the
    // shape a wrap is easiest to get wrong for.
    sr.entities.Repository = new Proxy({}, {
      get() { throw new Error("the entity layer is on fire"); },
    });
    const out = await tickSuperAgents(sr, { now: NOW });

    assert.equal(out.available, true, "the manager still ran");
    assert.equal(out.webhook_sweep.available, false);
    assert.match(out.webhook_sweep.error, /on fire/);
  });

  it("a tick told not to sweep asks GitHub nothing, and says null rather than zero", async () => {
    const conn = await connectionRow("c-a", "ws-a");
    const sr = world({ connections: [conn] });
    const out = await tickSuperAgents(sr, { now: NOW, sweepWebhooks: false });
    assert.equal(out.webhook_sweep, null, "not a tally of zeroes that reads like a clean sweep");
    assert.equal(sr.filters.length, 0);
  });

  it("a client the manager cannot use reports no sweep either — never an empty success", async () => {
    const out = await tickSuperAgents({ entities: {} }, { now: NOW });
    assert.equal(out.available, false);
    assert.equal(out.webhook_sweep, null);
  });
});

/* ── the run log: a sweep nobody can see is the same defect one floor up ──── */

/**
 * Run the real `bin/tick.js` against a fake control plane.
 *
 * Same technique as `one-run-advances-the-company-more-than-once.test.js`: the
 * file is a Deno script with top-level `await` and no exports, so it is wrapped
 * in an async function with its globals injected. That executes the REAL source
 * — asserting over the file's text would pin the prose and not the behaviour.
 */
const TICK_SOURCE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "tick.js"),
  "utf8",
).replace(/^#![^\n]*\n/, "");

async function runTick(invokeResult) {
  const logs = [];
  const base44 = {
    entities: new Proxy({}, {
      get: (_t, entity) => ({
        filter: async (where) => (entity === "Mission" && where.status === "running"
          ? [{ id: "6a78b2c914cefe8cd104b6c8", status: "running" }]
          : []),
      }),
    }),
    functions: { invoke: async () => invokeResult },
  };
  const fn = new (Object.getPrototypeOf(async function () {}).constructor)(
    "base44", "Deno", "console",
    `return (async () => { ${TICK_SOURCE} })();`,
  );
  await fn(base44, { env: { get: () => undefined } }, { log: (...a) => logs.push(a.join(" ")) });
  return logs.join("\n");
}

describe("the run log says what the sweep spent, and whether it finished", () => {
  it("a sweep that ran is printed, with what it cost and whether it was complete", async () => {
    const log = await runTick({
      data: {
        advanced: [],
        super_agents: {
          webhook_sweep: {
            available: true, considered: 9, eligible: 3, checked: 3,
            present: 2, absent: 1, refused: 0, unreachable: 0, scopes_learned: 1,
            unreached: 0, scan_truncated: false, complete: true,
          },
        },
      },
    });
    assert.match(log, /webhook sweep\s+3\/3 stale re-measured of 9 repo\(s\)/);
    assert.match(log, /1 ABSENT/);
    assert.match(log, /complete: true/);
  });

  it("A SWEEP THAT DID NOT REACH EVERYTHING SAYS SO — a silent cap is the bug", async () => {
    const log = await runTick({
      data: {
        advanced: [],
        super_agents: {
          webhook_sweep: {
            available: true, considered: 40, eligible: 30, checked: 5,
            present: 5, absent: 0, refused: 0, unreachable: 0, scopes_learned: 0,
            unreached: 25, scan_truncated: true, scan_cap: 200, complete: false,
          },
        },
      },
    });
    assert.match(log, /25 NOT REACHED/);
    assert.match(log, /scan truncated at 200/);
    assert.match(log, /complete: false/);
  });

  it("a sweep with nothing due is still printed — 'found nothing' is not 'never ran'", async () => {
    const log = await runTick({
      data: {
        advanced: [],
        super_agents: {
          webhook_sweep: {
            available: true, considered: 4, eligible: 0, checked: 0,
            present: 0, absent: 0, refused: 0, unreachable: 0, scopes_learned: 0,
            unreached: 0, scan_truncated: false, complete: true,
          },
        },
      },
    });
    assert.match(log, /webhook sweep\s+0\/0 stale re-measured of 4 repo\(s\)/);
  });

  it("a sweep that could not run says why, rather than nothing", async () => {
    const log = await runTick({
      data: {
        advanced: [],
        super_agents: { webhook_sweep: { available: false, error: "the entity layer is on fire" } },
      },
    });
    assert.match(log, /webhook sweep\s+not run — the entity layer is on fire/);
  });

  it("a tick whose payload carries no sweep prints no sweep line", async () => {
    // Never a fabricated "0 repos swept" for a sweep that was never attempted —
    // that is the configuration-as-fact mistake this whole lane is about.
    const log = await runTick({ data: { advanced: [], super_agents: { managed: [] } } });
    assert.doesNotMatch(log, /webhook sweep/);
    assert.match(log, /tick status: worked/);
  });
});

/* ── the freshness band is what a skipped sweep leaves behind ─────────────── */

describe("what a sweep does not reach keeps saying it is stale", () => {
  it("the repo the budget missed still reads stale, not unknown and not absent", async () => {
    const conn = await connectionRow("c-a", "ws-a");
    const sr = fakeStore({
      repositories: [staleRepo("r1"), staleRepo("r2")],
      connections: [conn],
    });
    const gh = fakeGitHub({ hooks: [{ id: 901 }] });
    await sweepDueRepoWebhooks(sr, {
      fetchImpl: gh.impl, now: new Date(NOW), nowMs: NOW, budget: 1,
    });

    const missed = sr.repoRows.find((r) => r.id === "r2");
    const health = repoWebhookHealth(missed, NOW);
    assert.equal(health.hook_present_on_github, "yes", "the old measurement was not deleted");
    assert.equal(health.presence_freshness, "stale", "and it is labelled as no longer evidence about now");
  });
});
