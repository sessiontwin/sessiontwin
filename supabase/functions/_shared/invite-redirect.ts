/**
 * WHERE AN INVITE EMAIL MAY SEND THE PERSON WHO CLICKS IT.
 *
 * `invite` and `invite_signup` hand Supabase Auth a `redirectTo` for the
 * invite email, and until 2026-09-28 that was `body.redirect_to` verbatim when
 * the caller sent one. So the owner's session — or anything that could post as
 * it — could mail a real Supabase invite, from the product's own sender, whose
 * link lands the invitee (with the auth tokens Supabase appends to it) on any
 * origin at all. The allowlist Supabase keeps in its dashboard is the second
 * line; this is the first, and it is the only one this repository can test.
 *
 * The rule: a `redirect_to` is accepted only when it resolves to the SITE's
 * origin — the origin of SITE_URL, the same value billing builds its Stripe
 * return URLs from (`siteOrigin` in stripe-checkout.ts, reused rather than
 * re-derived). When SITE_URL is unset there is no site, and every invite is
 * refused as `site_url_not_configured` (`site-origin.ts`) — it used to fall
 * back to the hosted product's origin, which on a self-hosted plane mailed
 * the invitee's auth tokens to somebody else's office. A same-site
 * path ("/login") is resolved against that origin. Anything else is REFUSED by
 * name, before the handler writes a member or an invite row: a request that
 * asked for another origin is told so, not quietly sent somewhere else.
 *
 * No caller in this repository sends `redirect_to` today (Settings.jsx and
 * live-smoke both omit it), so the refusal strands nobody. When it is absent
 * the target is exactly what it always was.
 */
import { siteOrigin } from "./stripe-checkout.ts";
import { SITE_URL_NOT_CONFIGURED } from "./site-origin.ts";

export type InviteRedirect =
  | { ok: true; redirectTo: string }
  | { ok: false; status: 400; error: string; reason: "redirect_not_allowed" }
  | { ok: false; status: 503; error: string; reason: "site_url_not_configured" };

/**
 * The target when the caller names none: /login on the site's origin, whatever
 * path SITE_URL carries. It was SITE_URL verbatim, and the documented value is
 * a bare origin (docs/STRIPE.md), so an invite landed on `/` — the static
 * landing, which runs no script — and the session GoTrue appends as a fragment
 * was never adopted. /login is the SPA route whose client reads it.
 */
export function defaultInviteRedirect(siteUrl: string | undefined): string | null {
  const origin = siteOrigin({ siteUrl });
  return origin === null ? null : `${origin}/login`;
}

export function inviteRedirect(requested: unknown, siteUrl: string | undefined): InviteRedirect {
  const origin = siteOrigin({ siteUrl });
  if (origin === null) {
    return {
      ok: false,
      status: SITE_URL_NOT_CONFIGURED.status,
      error: `${SITE_URL_NOT_CONFIGURED.error} No invite was sent.`,
      reason: SITE_URL_NOT_CONFIGURED.reason,
    };
  }
  const raw = typeof requested === "string" ? requested.trim() : requested == null ? "" : String(requested).trim();
  if (!raw) return { ok: true, redirectTo: `${origin}/login` };

  const refuse = (): InviteRedirect => ({
    ok: false,
    status: 400,
    error: `redirect_to must be a page on ${origin} — an invite link may not send someone to another site`,
    reason: "redirect_not_allowed",
  });

  /* Backslashes and control characters never pass: a browser reads `/\` as
   * `//`, and `//evil` is another origin (the site gate's own S8 finding). */
  if (/[\\\u0000-\u001f\u007f\s]/.test(raw)) return refuse();
  if (raw.startsWith("//")) return refuse();

  let url: URL;
  try {
    url = new URL(raw, `${origin}/`);
  } catch {
    return refuse();
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return refuse();
  if (url.username || url.password) return refuse();
  if (url.origin !== origin) return refuse();
  return { ok: true, redirectTo: url.href };
}
