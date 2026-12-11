/**
 * Phase 1 — one Mac language. Linked-from-prefix is a lie.
 * Needs You is not derived here.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  companyMacState,
  executionWorkerStatus,
  canMintCliToken,
  claudeAdvertised,
  repoBound,
  watchedReposOf,
  watchingLine,
  isEngineeringClaudeEmployee,
  agentsFromSnapshot,
} from "../src/lib/company-mac-state.js";

const CLAIMABLE = {
  watched_repos: ["acme/app"],
  work_claimable: true,
};

describe("companyMacState", () => {
  it("unknown when health is missing", () => {
    assert.equal(companyMacState(null).id, "unknown");
    assert.equal(companyMacState({}).id, "unknown");
  });

  it("does not say Linked from a token prefix", () => {
    const state = companyMacState({
      workspace: { cli_linked: true, cli_token_prefix: "stwin_ab", worker_online: false },
    });
    assert.equal(state.id, "paused");
    assert.equal(state.label, "Paused");
    assert.match(state.detail, /Work paused — this machine is offline/);
    assert.notEqual(state.label, "Linked");
  });

  it("Operational only when online + Claude + repo + a measured watch", () => {
    const health = {
      workspace: {
        cli_linked: true,
        worker_online: true,
        claude_code_connected: true,
        repos_registered: 1,
        ...CLAIMABLE,
      },
    };
    const state = companyMacState(health);
    assert.equal(state.id, "operational");
    assert.equal(state.label, "Operational");
    assert.match(state.detail, /This machine is online/);
    assert.match(state.detail, /Watching acme\/app/);
    assert.match(state.detail, /Work can start/);
  });

  it("does not say Work can start when the worker sits on the wrong repo", () => {
    const health = {
      workspace: {
        cli_linked: true,
        worker_online: true,
        claude_code_connected: true,
        repos_registered: 1,
        watched_repos: ["sessiontwin/morning"],
        work_claimable: false,
        unclaimable_waiting: 2,
        blocking_failures: [{
          id: "worker_online_with_unclaimable_work",
          message: "Worker online but watching sessiontwin/morning — 2 mission(s) wait on sessiontwin/sessiontwin and no worker can claim them. Run `morning watch` in that repo.",
        }],
      },
    };
    const state = companyMacState(health);
    assert.equal(state.id, "degraded");
    assert.doesNotMatch(state.detail, /Work can start/);
    assert.match(state.detail, /sessiontwin\/morning/);
    assert.match(state.detail, /sessiontwin/);
  });

  it("does not say Work can start when which repo is unmeasured", () => {
    const state = companyMacState({
      workspace: {
        cli_linked: true,
        worker_online: true,
        claude_code_connected: true,
        repos_registered: 1,
      },
    });
    assert.equal(state.id, "degraded");
    assert.match(state.detail, /has not been measured/);
    assert.doesNotMatch(state.detail, /Work can start/);
    assert.equal(watchedReposOf({ workspace: { cli_linked: true } }), null);
    assert.equal(watchingLine({ workspace: { watched_repos: [] } }), "Watching no repo.");
  });

  it("Degraded when Claude is missing or repo unbound or stale", () => {
    assert.equal(companyMacState({
      workspace: {
        cli_linked: true,
        worker_online: true,
        claude_code_connected: false,
        repos_registered: 1,
      },
    }).id, "degraded");
    assert.equal(companyMacState({
      workspace: {
        cli_linked: true,
        worker_online: true,
        claude_code_connected: true,
        repos_registered: 0,
      },
    }).id, "degraded");
    assert.equal(companyMacState({
      workspace: {
        cli_linked: true,
        worker_online: false,
        worker_stale: true,
        claude_code_connected: true,
        repos_registered: 1,
      },
    }).id, "degraded");
  });

  it("not connected when no machine credential", () => {
    const state = companyMacState({ workspace: { cli_linked: false, cli_token_prefix: null } });
    assert.equal(state.id, "not_connected");
    assert.equal(state.label, "Not connected");
  });

  it("never invents Needs you from connection health", () => {
    for (const h of [
      null,
      { workspace: { cli_linked: false } },
      { workspace: { cli_linked: true, worker_online: false } },
    ]) {
      assert.notEqual(companyMacState(h).label, "Needs you");
      assert.notEqual(companyMacState(h).id, "needs_you");
    }
  });
});

describe("executionWorkerStatus", () => {
  it("dead watch is never Connected", () => {
    const dead = executionWorkerStatus({ cli_linked: true, worker_online: false });
    assert.equal(dead.connected, false);
    assert.notEqual(dead.statusLabel, "Connected");
    assert.notEqual(dead.statusLabel, "Linked");
    assert.equal(dead.statusLabel, "Paused");
  });

  it("environment stale maps to Degraded", () => {
    /* RESTATED, NOT WEAKENED. The fixture used to say `status: "stale"` — a
     * field NO producer sends: `public.environments` has no status column and
     * neither select asks for one, so this fixture was the only place that
     * value ever existed, and the assertion passed against a shape production
     * never produces. `last_seen_at` is what is really sent, and the one
     * derivation (`environmentPresence`) reads it: 6 minutes is between
     * ENV_ONLINE_MS (2 min) and ENV_STALE_MS (15 min), which is stale. The
     * old stamp, 2026-08-13, is eleven days gone — offline, not stale.
     * See test/connections-does-not-call-an-online-mac-offline.test.js. */
    const stale = executionWorkerStatus(
      { cli_linked: true },
      { last_seen_at: new Date(Date.now() - 6 * 60_000).toISOString() },
    );
    assert.equal(stale.statusLabel, "Degraded");
    assert.equal(stale.connected, false);
  });
});

describe("plane + hire helpers", () => {
  it("hides mint on Supabase", () => {
    assert.equal(canMintCliToken("supabase"), false);
    assert.equal(canMintCliToken("base44"), true);
    assert.equal(canMintCliToken(""), true);
  });

  it("detects a ready Engineering Claude employee", () => {
    assert.equal(isEngineeringClaudeEmployee({
      department_id: "engineering",
      executor_uri: "cli://claude-code",
      hire_phase: "ready",
    }), true);
    assert.equal(isEngineeringClaudeEmployee({
      department_id: "growth",
      executor_uri: "cli://claude-code",
    }), false);
    assert.equal(isEngineeringClaudeEmployee({}), false);
    assert.equal(isEngineeringClaudeEmployee({
      department_id: "engineering",
    }), false);
    assert.equal(isEngineeringClaudeEmployee({
      executor_uri: "cli://claude-code",
    }), false);
    assert.deepEqual(agentsFromSnapshot({ team: { agents: [{ id: "a1" }] } }), [{ id: "a1" }]);
  });

  it("claudeAdvertised and repoBound read existing health fields", () => {
    assert.equal(claudeAdvertised({
      machine_tools: [{ id: "claude-code", connected: true }],
    }), true);
    assert.equal(repoBound({ workspace: { repos_registered: 2 } }), true);
  });
});
