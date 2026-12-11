/**
 * THE SITE THIS PLANE SENDS PEOPLE TO — OR A REFUSAL THAT NAMES SITE_URL.
 *
 * Four links leave this plane carrying the site's origin: the Mac-pairing
 * approval page (`device-code.ts`), the GitHub sign-in callback
 * (`github-oauth-edge.ts`), the Stripe checkout return URLs
 * (`stripe-checkout.ts`) and the invite email's landing page
 * (`invite-redirect.ts`). Until 2026-10-24 each of them fell back to the hosted
 * product's own origin when SITE_URL was unset or unparseable. On the hosted
 * plane that was harmless; on anybody else's plane it was a silent default
 * that sent their founder, their customer or their invitee to someone else's
 * office — with a pairing code, a paid checkout session or an auth token in
 * the URL. The code is open source now, so the default is gone.
 *
 * `configuredSiteOrigin` answers the origin, or `null` when SITE_URL is unset,
 * blank, unparseable or not http(s). Every caller turns `null` into
 * SITE_URL_NOT_CONFIGURED before it writes anything. There is no fallback
 * origin anywhere in `supabase/functions/`, and
 * `supabase/test/a-plane-with-no-site-sends-nobody-to-another.test.mjs`
 * fails if one comes back.
 */

/** The origin of SITE_URL (a full `…/login` URL is fine; only its origin is used), or null. */
export function configuredSiteOrigin(siteUrl: unknown): string | null {
  const raw = String(siteUrl ?? "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** The one refusal every SITE_URL-derived link gives when there is no site. */
export const SITE_URL_NOT_CONFIGURED = Object.freeze({
  status: 503 as const,
  reason: "site_url_not_configured" as const,
  error:
    "SITE_URL is not set on this plane (or is not an http(s) URL), so there is no site to send this link to. " +
    "Set SITE_URL in Supabase → Project → Edge Functions → Secrets to your office's origin, then retry.",
  do: "Set SITE_URL in Supabase → Project → Edge Functions → Secrets to your office's origin (for example https://office.example.com). No code change is required.",
});

/**
 * The refusal as a response body (status split out for `json(body, status)`).
 * `outcome` is one authored sentence about what this door did not do
 * ("Nothing was paired."), appended to the error.
 */
export function siteUrlRefusal(outcome = ""): {
  body: { error: string; reason: "site_url_not_configured"; do: string };
  status: 503;
} {
  const { status, error, reason, do: remedy } = SITE_URL_NOT_CONFIGURED;
  return { body: { error: outcome ? `${error} ${outcome}` : error, reason, do: remedy }, status };
}
