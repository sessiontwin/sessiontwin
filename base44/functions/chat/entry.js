/**
 * You type one sentence. A mission starts.
 *
 * This function returns as soon as the mission and its contract exist — it does
 * not wait for any work. That is not an optimisation, it is the product: the
 * work has to be something that continues without your browser, so the browser
 * must never be the thing driving it. Closing the tab here is indistinguishable
 * from never having opened it.
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { ensureIdentityRegistered } from "./shared/identity.js";
import { appendStep } from "./shared/steps.js";
import { draftContract, repoContract } from "./contract.js";
import { reserveMissionRun, releaseMissionRun } from "./shared/billing.js";
import { isWorkspaceMember, can, sessionPrincipal } from "./shared/access.js";
import { repoDeniedMessage } from "./shared/github-allow.js";
import { buildMissionRoute, missionFieldsFromRoute } from "./shared/mission-router.js";

function memberEmails(workspace, userEmail) {
  const members = new Set(workspace.member_emails || []);
  members.add(userEmail);
  if (workspace.owner_email) members.add(workspace.owner_email);
  return [...members];
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const { goal, repo, path, workspace_id } = await req.json();
    if (!goal || !String(goal).trim()) {
      return Response.json({ error: "say what you want done" }, { status: 400 });
    }
    if (!workspace_id) {
      return Response.json({ error: "workspace_id is required — pick a workspace first" }, { status: 400 });
    }

    const sr = base44.asServiceRole;
    const workspace = await sr.entities.Workspace.get(workspace_id).catch(() => null);
    if (!workspace || !isWorkspaceMember(workspace, user.email)) {
      return Response.json({ error: "workspace not found" }, { status: 404 });
    }
    // Starting a mission is a mutate (IAM §3 "Enqueue / start machine mission").
    // An auditor is on the ACL and still may not start work.
    if (
      user.role !== "admin"
      && !can(sessionPrincipal(user, workspace), "mission:enqueue", { workspace })
    ) {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }

    /* TWO DIFFERENT QUESTIONS, and conflating them opened a hole.
     *
     * `namedRepo` — did the caller name a repository at all? That is what
     *   decides whether the allowlist has an opinion, and therefore what decides
     *   the refusal.
     * `wantsRepo` — did the caller name a repository AND a path? That is what
     *   decides the CONTRACT shape: a repo mission's bar is the repository's own
     *   CI, anything else would be a second bar next to the one people merge on.
     *
     * The refusal used to key off `wantsRepo`. So `{goal, repo}` with `path`
     * omitted made the 403 unreachable — and inside the router the
     * "path is required for cloud repo missions" early return fires BEFORE the
     * allowlist check runs, so the mission was created naming a repository that
     * neither gate ever saw. The guard's precondition and the caller's
     * precondition were different predicates over the same two variables.
     */
    const namedRepo = Boolean(repo && String(repo).trim());
    const wantsRepo = namedRepo && Boolean(path);
    const route = await buildMissionRoute(sr, {
      goal: String(goal).trim(),
      workspace_id: workspace.id,
      repo,
      path,
      executor: "agent://worker",
    });
    if (namedRepo && (route.ok !== true || route.repo_allowed === false)) {
      return Response.json({
        error: route.error || repoDeniedMessage(),
        repo_allowed: route.repo_allowed === true,
      }, { status: 403 });
    }

    // Reserve the free-tier slot before writing mission rows (closes TOCTOU).
    const reserved = await reserveMissionRun(sr, workspace);
    if (!reserved.ok) {
      return Response.json({
        error: reserved.gate?.reason || "Free plan limit reached",
        usage: reserved.gate?.usage,
        upgrade: true,
      }, { status: 402 });
    }
    const reservedSlot = (reserved.workspace || workspace).plan !== "pro";

    const identity = await ensureIdentityRegistered(sr);

    // Drafted BEFORE the mission row exists. The other order looks harmless and
    // is not: a mission committed as `running` with no contract can never be
    // verified, never completed, and never closed — and the scheduler would pick
    // it up on every tick forever, crowding out real work with a permanent
    // zombie. Nothing is written until there is something to be judged against.
    // A repository mission's bar is the repository's own CI. Anything else here
    // would be a second bar, invented next to the one people actually merge on.
    try {
    const drafted = wantsRepo
      ? repoContract(repo)
      : await draftContract(base44, String(goal).trim());

    const members = memberEmails(workspace, user.email);

    const mission = await sr.entities.Mission.create({
      goal: String(goal).trim(),
      title: String(goal).trim().slice(0, 120),
      status: "running",
      owner_email: user.email,
      workspace_id: workspace.id,
      workspace_member_emails: members,
      ...missionFieldsFromRoute(route),
      cursor: 0,
      attempts: 0,
      leased_at: new Date().toISOString(),
      lease_holder: `chat-bootstrap-${Date.now().toString(36)}`,
    });

    // From this point "done" has a fixed meaning that the worker has no
    // permission to edit — `Contract` declares `update: false`, so it is the
    // platform enforcing it rather than everyone remembering not to.
    const contract = await sr.entities.Contract.create({
      mission_id: mission.id,
      owner_email: user.email,
      workspace_member_emails: members,
      workspace_id: workspace.id,
      acl_epoch: Number(workspace.acl_epoch) || 0,
      checks: drafted.checks,
      budget: drafted.budget,
      frozen_at: new Date().toISOString(),
    });

    await sr.entities.Mission.update(mission.id, {
      contract_id: contract.id,
      leased_at: null,
      lease_holder: null,
    });

    await appendStep(sr, {
      mission_id: mission.id,
      kind: "plan",
      owner_email: user.email,
      workspace_member_emails: members,
      workspace_id: workspace.id,
      acl_epoch: Number(workspace.acl_epoch) || 0,
      title: "Contract frozen",
      detail: drafted.checks.map((c) => `• ${c.description}`).join("\n"),
      payload: { checks: drafted.checks.length, budget: drafted.budget },
    }, identity);

    return Response.json({
      ok: true,
      mission_id: mission.id,
      contract_id: contract.id,
      checks: drafted.checks,
      route: {
        source: route.source,
        executor: route.executor,
        verifier: route.verifier,
        repo: route.repo,
        repository_id: route.repository_id,
      },
    });
    } catch (createErr) {
      if (reservedSlot) {
        await releaseMissionRun(sr, workspace).catch(() => null);
      }
      throw createErr;
    }
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
