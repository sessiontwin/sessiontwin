#!/usr/bin/env node
/**
 * Product heartbeat — NOT GitHub Actions, NOT the retired `tick:base44-legacy`.
 *
 * Session A (D1.1): a machine principal POSTs workspace action `advance`
 * with no mission_id. That is a workspace-scoped tick (this tenant's missions
 * + Super Agents). Session C should call the same door from morning watch.
 *
 * Until one of those clocks is live in production, Company OS shows a stale
 * Super Agent (BLOCKED-ON-OPS) — never a patient one.
 *
 * F0 / operator:
 *   1. Deploy this SHA.
 *   2. Mint a service-account token (workspace action create_service_token;
 *      default scopes already include mission:enqueue). Keep the defaults:
 *      this clock needs nothing more. Never add `mission:answer` to a token
 *      that lives on the worker machine: a purpose-less `stsa_` token holding
 *      `mission:answer` and not `mission:claim_lease` is the one credential
 *      whose verify step the plane records as `distinct_credential`, so a
 *      participant that reads it from the environment could vouch for its own
 *      PASS. (A token that can claim a lease never vouches — that half is
 *      enforced; this half cannot be, because the plane cannot see where a
 *      token lives. Audit v2 2026-10-20, F4; `credentialRoleForAuth` in
 *      supabase/functions/_shared/hosted-worker-token.ts.)
 *   3. Set:
 *        SESSIONTWIN_API_BASE        e.g. https://sessiontwin-ai.base44.app/api/functions
 *        SESSIONTWIN_WORKSPACE_ID
 *        SESSIONTWIN_SERVICE_TOKEN   stsa_…  (Authorization header only)
 *   4. Run this on a cadence (launchd / systemd / cron on the worker machine)
 *      OR wait for Session C to invoke the same POST from morning watch.
 *
 * This file is the smallest durable scheduler the product can hold. Base44
 * refuses automations on this app; repo GitHub Actions is not a product clock.
 */
const base = String(process.env.SESSIONTWIN_API_BASE || "").replace(/\/$/, "");
const workspaceId = String(process.env.SESSIONTWIN_WORKSPACE_ID || "").trim();
const token = String(process.env.SESSIONTWIN_SERVICE_TOKEN || "").trim();

if (!base || !workspaceId || !token) {
  console.error("BLOCKED-ON-OPS: set SESSIONTWIN_API_BASE, SESSIONTWIN_WORKSPACE_ID, SESSIONTWIN_SERVICE_TOKEN");
  process.exit(2);
}

const url = `${base}/workspace`;
const res = await fetch(url, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
  },
  body: JSON.stringify({ action: "advance", workspace_id: workspaceId }),
});
const body = await res.json().catch(() => ({}));
if (!res.ok || body.ok === false) {
  console.error(JSON.stringify({ status: res.status, body }));
  process.exit(1);
}
console.log(JSON.stringify({
  ok: true,
  heartbeat: body.heartbeat === true,
  workspace_id: body.workspace_id || workspaceId,
  advanced: Array.isArray(body.advanced) ? body.advanced.length : 0,
  super_agents: body.super_agents?.managed?.length ?? null,
}));
