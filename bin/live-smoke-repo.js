#!/usr/bin/env node
/**
 * Live round trip for the repository mission path: chat → advance → CI pending.
 *
 *   GITHUB_TOKEN must be set on the Base44 app (base44 secrets set).
 *   npm run live-smoke:repo:base44-legacy
 */
const REPO = process.env.DEMO_REPO ?? "sessiontwin/sessiontwin-demo";
const PATH = "src/tax.js";
const goal = `In ${REPO}, invoiceTotal rounds every line before summing. Round once at the total instead.`;

console.log(`\nlive-smoke:repo  ${REPO}/${PATH}\n`);

// chat now bills to a workspace, so a repo mission needs one too — the same
// requirement the non-repo smoke already satisfies.
const wsRes = await base44.functions.invoke("workspace", { action: "ensure" });
const wsBody = wsRes?.data ?? wsRes;
let workspaceId = wsBody?.workspace?.id;
if (!workspaceId) {
  const created = await base44.functions.invoke("workspace", {
    action: "create",
    name: "live-smoke-repo",
    slug: `smoke-repo-${Date.now().toString(36)}`,
  });
  workspaceId = (created?.data ?? created)?.workspace?.id;
}
if (!workspaceId) {
  console.error(`  ✗ no workspace: ${JSON.stringify(wsBody).slice(0, 200)}`);
  process.exit(1);
}
console.log(`  ✓ workspace ${workspaceId}`);

const chat = await base44.functions.invoke("chat", { goal, repo: REPO, path: PATH, workspace_id: workspaceId });
const chatBody = chat?.data ?? chat;
if (!chatBody?.mission_id) {
  console.error(`  ✗ chat failed: ${chat?.error ?? chatBody?.error ?? "no mission_id"}`);
  process.exit(1);
}

const id = chatBody.mission_id;
console.log(`  ✓ chat → ${id}`);

const adv = await base44.functions.invoke("advance", { mission_id: id });
const body = adv?.data ?? adv;
const row = body?.advanced?.[0] ?? {};
console.log(`  advance → ${JSON.stringify(row)}`);

const mission = await base44.entities.Mission.get(id);
console.log(`  status: ${mission.status} · pr: ${mission.pr_url ?? "none"} · head: ${mission.head_sha?.slice(0, 7) ?? "none"}`);

const ok = mission.pr_url || mission.status === "verifying" || mission.status === "completed" || row.waiting === "ci";
console.log(ok ? "\n  ✓ repo path reached CI or PR\n" : "\n  ✗ repo path did not reach PR/CI\n");
process.exit(ok ? 0 : 1);
