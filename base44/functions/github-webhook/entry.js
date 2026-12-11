/**
 * GitHub webhook — public endpoint (no user auth). Wakes advance on CI events.
 *
 * The hook is installed for the founder by `register_repo`, signed with them
 * workspace's own secret. Set GITHUB_WEBHOOK_URL to this endpoint so the
 * installer knows where to point:
 *   https://app.base44.com/api/apps/6a67eb677d268c9b2fc9b23e/functions/github-webhook
 *
 * GITHUB_WEBHOOK_SECRET remains as the operator fallback, for repos allowed by
 * env (GITHUB_ALLOWED_REPOS / ALLOW_ANY_GITHUB_REPO) rather than registered,
 * and for hooks added by hand.
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import {
  applyGitHubEvent,
  verifyGitHubWebhookDelivery,
} from "./shared/github-webhook.js";

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return Response.json({ error: "method not allowed" }, { status: 405 });
  }

  const raw = await req.text();
  const sig = req.headers.get("X-Hub-Signature-256") || req.headers.get("x-hub-signature-256");

  /* Parse first, verify second — the only order that supports per-workspace
   * secrets, and safe because the parse is used for NOTHING but choosing which
   * secrets to try. A forged body naming another tenant's repository selects
   * that tenant's secret, which the forger does not hold, and fails. No
   * dispatch, no write, and no read of workspace data happens on an unverified
   * body: `applyGitHubEvent` is below the gate. */
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }

  const base44 = createClientFromRequest(req);
  const sr = base44.asServiceRole;

  const verdict = await verifyGitHubWebhookDelivery(sr, {
    rawBody: raw,
    signatureHeader: sig,
    repoFullName: event?.repository?.full_name,
  });
  if (!verdict.ok) {
    // No candidate secret existed at all is a different failure from "we had
    // secrets and none matched", and an operator debugging silence needs to
    // tell them apart. Neither leaks which, or whose, secret was tried.
    return verdict.candidates === 0
      ? Response.json({ error: "webhook not configured" }, { status: 503 })
      : Response.json({ error: "invalid signature" }, { status: 400 });
  }

  const eventType = req.headers.get("X-GitHub-Event") || req.headers.get("x-github-event") || "unknown";

  try {
    const result = await applyGitHubEvent(eventType, event, sr);
    return Response.json({ received: true, verified_by: verdict.source, ...result });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
