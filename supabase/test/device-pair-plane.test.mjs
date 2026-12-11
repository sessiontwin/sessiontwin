/**
 * Supabase plane must expose the connect door the local Vite app actually calls.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const health = await import(
  pathToFileURL(join(ROOT, "functions/_shared/connection-health-edge.ts")).href
);
const snap = await import(
  pathToFileURL(join(ROOT, "functions/_shared/os-snapshot.ts")).href
);

describe("Supabase device pair + picker", () => {
  it("workspace implements create/complete_device_pair before JWT auth", () => {
    const src = read("functions/workspace/index.ts");
    const completeAt = src.indexOf('action === "complete_device_pair"');
    const authAt = src.indexOf("const auth = await resolveAuth(req)");
    const createAt = src.indexOf('action === "create_device_pair"');
    assert.ok(completeAt > 0 && authAt > completeAt, "complete_device_pair must run before resolveAuth");
    assert.ok(createAt > authAt, "create_device_pair is an owner session action");
    assert.match(src, /action === "list_github_repos"/);
    /* Re-anchored 2026-09-28: A3 put a GitHub sign-in on this plane, so the old
     * note ("GitHub OAuth is not on Supabase tip") became false. The note must
     * still say no connection is kept, and must never claim a stored one. */
    assert.match(src, /No GitHub connection is kept on this plane — these are registered owner\/name repos/);
    assert.doesNotMatch(src, /GitHub OAuth is not on Supabase tip/);
    assert.match(src, /mintCliToken/);
    assert.match(src, /hashExchangeToken/);
    assert.match(src, /redeem_device_pair/);
    assert.match(src, /begin_device_pair/);
    assert.doesNotMatch(src, /device_pair_status: "consumed"[\s\S]{0,80}mintCliToken/);
  });

  it("workspace implements mission_detail scoped to the token workspace", () => {
    const src = read("functions/workspace/index.ts");
    const at = src.indexOf('action === "mission_detail"');
    assert.ok(at > 0, "mission_detail must exist");
    const block = src.slice(at, at + 900);
    assert.match(block, /\.eq\("id", missionId\)[\s\S]{0,40}\.eq\("workspace_id", workspaceId\)/);
    assert.match(block, /from\("verdicts"\)[\s\S]{0,80}\.eq\("workspace_id", workspaceId\)/);
  });

  it("connection_health returns the workspace shape the React door reads", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /buildSupabaseWorkspaceHealth/);
    assert.match(src, /workspace: workspaceHealth/);
    assert.match(src, /machine_tools: machineToolsFromEnvironments/);
    assert.match(src, /OAuth deferred/);
    assert.match(src, /deferred: \["github", "gmail", "stripe"\]/);

    const now = Date.now();
    const linked = health.buildSupabaseWorkspaceHealth(
      { cli_token_hash: "abc", cli_token_prefix: "stwin_ab…" },
      [{ last_seen_at: new Date(now).toISOString(), tools: ["claude-code"] }],
      1,
      now,
    );
    assert.equal(linked.cli_linked, true);
    assert.equal(linked.cli_token_prefix, null);
    assert.equal(linked.worker_online, true);
    assert.equal(linked.github_connected, false);
    assert.equal(linked.repos_registered, 1);
    assert.equal(linked.claude_code_connected, true);
    assert.equal(linked.ready_for_git_routing, true);

    const owner = health.buildSupabaseWorkspaceHealth(
      { cli_token_hash: "abc", cli_token_prefix: "stwin_ab…" },
      [],
      0,
      now,
      { includePrefix: true },
    );
    assert.equal(owner.cli_token_prefix, "stwin_ab…");

    const dark = health.buildSupabaseWorkspaceHealth({}, [], 0, now);
    assert.equal(dark.cli_linked, false);
    assert.equal(dark.worker_online, false);
  });

  it("create_device_pair refuses to burn a live pending pair unless replace", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /a device pair is already pending/);
    assert.match(src, /begin_device_pair/);
    assert.match(src, /p_replace: body\.replace === true/);
    const begin = read("migrations/20260816021000_begin_device_pair.sql");
    assert.match(begin, /or device_pair_status is distinct from 'pending'/);
    assert.match(begin, /grant execute on function public\.begin_device_pair/);
  });

  it("instruct and advance refuse an unregistered repo name", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /isRegisteredRepo\(instructRepo/);
    assert.match(src, /isRegisteredRepo\(advanceRepo/);
    assert.match(src, /isRegisteredRepo\(repo, registeredRepos/);
    assert.match(src, /isUniqueDedupeViolation/);
    assert.match(src, /hire:\$\{agent\.id\}:first/);
    assert.match(src, /assign_agent_environment/);
  });

  it("list_signup_invites is scoped to created_by unless signup admin", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /inviteQ = inviteQ\.eq\("created_by"/);
    assert.match(src, /revokeSignupInvite\(sr, target, \{/);
    const grants = read("migrations/20260816020000_redeem_device_pair_grants.sql");
    assert.match(grants, /revoke all on function public\.redeem_device_pair/);
    assert.match(grants, /grant execute on function public\.redeem_device_pair/);
  });

  it("resolveMachineRepo uses hire then the only registered repo", () => {
    assert.equal(snap.resolveMachineRepo({ bodyRepo: "acme/app" }), "acme/app");
    assert.equal(snap.resolveMachineRepo({ agentRepo: "acme/hire" }), "acme/hire");
    assert.equal(
      snap.resolveMachineRepo({ registered: [{ full_name: "acme/only", status: "active" }] }),
      "acme/only",
    );
    assert.equal(
      snap.resolveMachineRepo({
        registered: [
          { full_name: "acme/a", status: "active" },
          { full_name: "acme/b", status: "active" },
        ],
      }),
      null,
    );
    assert.equal(
      snap.isRegisteredRepo("acme/app", [{ full_name: "acme/app", status: "active" }]),
      true,
    );
    assert.equal(
      snap.isRegisteredRepo("acme/app", [{ full_name: "acme/other", status: "active" }]),
      false,
    );
    assert.equal(
      snap.isRegisteredRepo("acme/app", [{ full_name: "acme/app", status: "archived" }]),
      false,
    );
    assert.equal(snap.isUniqueDedupeViolation({ code: "23505" }), true);
    assert.equal(snap.isUniqueDedupeViolation({ message: "duplicate key" }), false);
    assert.equal(snap.isUniqueDedupeViolation({ message: "duplicate key missions_dedupe_uq" }), true);
  });

  it("team cards carry the hire repo", () => {
    const team = snap.teamFromAgents([{ id: "a1", display_name: "Engineer", repo: "acme/app", status: "active" }]);
    assert.equal(team[0].repo, "acme/app");
    assert.equal(team[0].agent_id, "a1");
  });
});
