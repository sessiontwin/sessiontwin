/**
 * Operator readiness probe — internal auth only, no secret values returned.
 */
import { internalAuthorized } from "./shared/internal.js";
import { operatorSecretsHealth } from "./shared/connection-health.js";

Deno.serve(async (req) => {
  try {
    const body = await req.json().catch(() => ({}));
    if (!internalAuthorized(req, body)) {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }

    const operator = operatorSecretsHealth();
    const required = [
      "stwin_signing_jwk",
      "github_token",
      "git_token_encryption_secret",
      "internal_gate",
    ];
    const missing = required.filter((k) => !operator[k]);
    const ok = missing.length === 0;

    return Response.json({
      ok,
      operator,
      missing,
      hints: {
        stwin_signing_jwk: "npm run keygen && base44 secrets set STWIN_SIGNING_JWK '…'",
        github_token: "base44 secrets set GITHUB_TOKEN=github_pat_…",
        git_token_encryption_secret: "base44 secrets set GIT_TOKEN_ENCRYPTION_SECRET=$(openssl rand -base64 32)",
        github_webhook_secret: "base44 secrets set GITHUB_WEBHOOK_SECRET=… (for CI wake)",
        resend_api_key: "base44 secrets set RESEND_API_KEY=… (magic link email)",
      },
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
