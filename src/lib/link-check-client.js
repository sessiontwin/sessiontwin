/**
 * WHOSE SIGN-IN LINK IS THIS — ASKED OF THE SERVER, KEPT OUT OF THEIR BROWSER
 * (security audit 2026-11-13, SEC-14 round 2).
 *
 * A link's own access token is unverified: anyone can write any address into
 * it. Before Login asks them "Continue as <email>?", the link's tokens are
 * handed to the server here, in a throwaway client that persists nothing and
 * refreshes nothing on its own — so the address on the button is the one the
 * server returned, and their browser's storage is untouched until the user agrees.
 *
 * Its own module so that what it does NOT store is graded on its own:
 * scripts/legal-check.mjs (L5) reads the storage each file that builds a
 * supabase client can write, file by file.
 *
 * @returns {Promise<{ session: object|null, error: Error|null }>} the session
 *   the server returned (its `user` and rotated tokens), or why not
 */
import { createClient } from "@supabase/supabase-js";

export async function linkSessionFromServer({ url, anonKey, fetch, access_token, refresh_token }) {
  const probe = createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: { fetch },
  });
  try {
    const { data, error } = await probe.auth.setSession({ access_token, refresh_token });
    return { session: error ? null : data?.session || null, error: error || null };
  } finally {
    try { await probe.auth.stopAutoRefresh?.(); } catch { /* nothing was started */ }
    probe.auth.broadcastChannel?.close?.();
  }
}
