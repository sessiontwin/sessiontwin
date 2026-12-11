#!/usr/bin/env node
/**
 * Live smoke for the v1 CLI path: mint token → report.start/step/close → dashboard row.
 *
 *   LIVE_SMOKE_REPORT_URL=https://<your-app>.base44.app/api/functions/report \
 *     npm run live-smoke:cli:base44-legacy
 *
 * 2026-10-24: the report endpoint is configuration. It used to be the hosted
 * product's own retired app, written here, while the workspace and the CLI token
 * came from whatever app the operator's `base44` CLI is linked to — so anyone
 * else's run minted a token on their app and POSTed it to the hosted one. With
 * LIVE_SMOKE_REPORT_URL unset this exits 3 (NOT MEASURED) before any call.
 * Guarded by test/a-retired-plane-script-names-no-hosted-app.test.js.
 */
const reportUrl = (globalThis.process?.env?.LIVE_SMOKE_REPORT_URL
  ?? globalThis.Deno?.env?.get?.("LIVE_SMOKE_REPORT_URL") ?? "").trim();
if (!/^https:\/\/[^/\s]+\/api\/functions\/report$/.test(reportUrl)) {
  console.error("live-smoke:cli NOT MEASURED: set LIVE_SMOKE_REPORT_URL to https://<your-app>.base44.app/api/functions/report (the app your base44 CLI is linked to). Nothing was called.");
  (globalThis.process?.exit ?? globalThis.Deno?.exit)?.(3);
  throw new Error("LIVE_SMOKE_REPORT_URL not configured");
}

console.log("\nlive-smoke:cli  morning → Mission Control\n");

// Fresh workspace so free-tier quota from prior smokes cannot block this path.
const created = await base44.functions.invoke("workspace", {
  action: "create",
  name: `live-smoke-cli ${new Date().toISOString().slice(0, 16)}`,
  slug: `smoke-cli-${Date.now().toString(36)}`,
});
const workspaceId = (created?.data ?? created)?.workspace?.id;
if (!workspaceId) {
  console.error(`  ✗ no workspace: ${JSON.stringify(created).slice(0, 200)}`);
  process.exit(1);
}
console.log(`  ✓ workspace ${workspaceId}`);

const tok = await base44.functions.invoke("workspace", {
  action: "create_cli_token",
  workspace_id: workspaceId,
});
const tokBody = tok?.data ?? tok;
if (!tokBody?.token) {
  console.error(`  ✗ mint token failed: ${tokBody?.error ?? JSON.stringify(tokBody).slice(0, 200)}`);
  process.exit(1);
}
console.log(`  ✓ CLI token ${String(tokBody.token).slice(0, 12)}…`);

const headers = {
  "content-type": "application/json",
  authorization: `Bearer ${tokBody.token}`,
};
const base = reportUrl;

async function report(body) {
  const res = await fetch(base, { method: "POST", headers, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  const data = j?.data && typeof j.data === "object" ? j.data : j;
  return { status: res.status, data };
}

const start = await report({
  action: "start",
  workspace_id: workspaceId,
  goal: "live-smoke:cli — overnight evidence path",
  executor: "cli://smoke",
  repo: "smoke/local",
});
if (!start.data?.mission_id) {
  console.error(`  ✗ start failed (${start.status}): ${start.data?.error ?? JSON.stringify(start.data).slice(0, 300)}`);
  process.exit(1);
}
const mid = start.data.mission_id;
console.log(`  ✓ start → ${mid}`);

const step = await report({
  action: "step",
  mission_id: mid,
  kind: "edit",
  title: "Applied local fix",
  detail: "smoke evidence",
});
if (!step.data?.ok) {
  console.error(`  ✗ step failed: ${step.data?.error}`);
  process.exit(1);
}
console.log("  ✓ step appended");

const close = await report({
  action: "close",
  mission_id: mid,
  passed: true,
  summary: "live-smoke:cli verified on the founder's machine (simulated).",
});
if (!close.data?.ok || close.data?.status !== "completed") {
  console.error(`  ✗ close failed: ${JSON.stringify(close.data).slice(0, 300)}`);
  process.exit(1);
}
console.log(`  ✓ close → ${close.data.status}`);

const mission = await base44.entities.Mission.get(mid);
const steps = await base44.entities.Step.filter({ mission_id: mid }, "seq", 20);
console.log(`  mission source=${mission.source} status=${mission.status} steps=${steps.length}`);

const ok = mission.source === "cli" && mission.status === "completed" && steps.length >= 2;
console.log(ok ? "\n  ✓ CLI Mission Control path is live\n" : "\n  ✗ unexpected mission state\n");
process.exit(ok ? 0 : 1);
