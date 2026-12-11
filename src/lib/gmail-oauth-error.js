/**
 * What /gmail/callback says when Google sends them back with `?error=`.
 *
 * The Gmail half of AUDIT F228 (the GitHub half is `githubAuthorizeError` in
 * github-oauth-picker.js). The error branch runs before any sign-in check, on
 * the first-party domain, under a sessiontwin heading — so the URL's own text
 * is never shown. The code only SELECTS one of our sentences: `access_denied`
 * is a cancel; every other value, whatever it says, gets one fixed sentence.
 *
 * The retry pointer depends on the plane. On the Supabase plane Gmail sign-in
 * does not exist (Settings → Mail says "Not on tip yet"; OnboardingSetup says
 * "Gmail sign-in is not on this control plane"), so pointing them at Settings →
 * Mail would send them to a door that is not there. Until the page knows the
 * plane (`supabase` undefined) it names no door at all.
 *
 * @param {unknown} code — the URL's `error` parameter; never rendered
 * @param {{ supabase?: boolean }} [plane]
 * @returns {{ title: string, sentence: string }}
 */
export function gmailAuthorizeError(code, { supabase } = {}) {
  const retry = supabase === true
    ? " Gmail sign-in is not on this control plane — Customer Ops stays Not staffed."
    : supabase === false
      ? " You can try again from Settings → Mail."
      : "";
  if (code === "access_denied") {
    return {
      title: "Google authorization cancelled",
      sentence: `You cancelled at Google, so Gmail is not connected.${retry}`,
    };
  }
  return {
    title: "Google sign-in not finished",
    sentence: `Google did not finish the sign-in, so Gmail is not connected.${retry}`,
  };
}
