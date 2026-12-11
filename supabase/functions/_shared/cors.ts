/**
 * The one CORS header set every Edge reply carries.
 *
 * It lives in a module with no imports so that `_shared/log.ts` — which node
 * imports directly in `supabase/test/` and which must never pull the
 * esm.sh client in — can answer a refusal of its own (413, `request-body.ts`)
 * with the same headers `_shared/auth.ts` `json()` uses. One set, two users;
 * a second copy would be the place the two drift apart.
 */
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
