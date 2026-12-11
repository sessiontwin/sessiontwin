/**
 * THE THREE CALLS THIS SERVER MAKES TO SUPABASE AUTH, and nothing else.
 *
 * The OAuth door signed founders in against Base44 until 2026-09-24: it served
 * its own email+password form, posted the password to `base44.app`, and put the
 * Base44 session into the token it issued. The product left that plane on
 * 2026-08-21. These are the Supabase replacements, in the wire shape
 * `@supabase/supabase-js` itself uses (`GoTrueClient.exchangeCodeForSession`,
 * `_refreshAccessToken`), written as plain `fetch` so this package takes no new
 * dependency:
 *
 *   exchangePkceCode  POST {url}/auth/v1/token?grant_type=pkce
 *                     { auth_code, code_verifier }
 *   refreshSession    POST {url}/auth/v1/token?grant_type=refresh_token
 *                     { refresh_token }
 *   ensureWorkspace   POST {url}/functions/v1/workspace { action: "ensure" }
 *                     with the user's own JWT — the plane's `user_jwt` mode
 *                     (`supabase/functions/_shared/auth.ts`), which also
 *                     applies the plane's invite-only admission. This server
 *                     does not decide who is admitted; the plane does.
 *
 * NOTHING FROM A REPOSITORY IS SENT. The bodies above are an auth code, a
 * verifier, a refresh token and `{ action: "ensure" }`.
 *
 * Every failure is thrown as an Error with a machine-readable `reason`, so the
 * handler can name it to the founder instead of printing a stack.
 */

function upstreamError(reason, message, extra = {}) {
  const err = new Error(message);
  err.reason = reason;
  Object.assign(err, extra);
  return err;
}

function authHeaders(cfg) {
  return {
    "Content-Type": "application/json",
    apikey: cfg.anonKey,
    Authorization: `Bearer ${cfg.anonKey}`,
  };
}

/** @param {any} data */
function sessionFrom(data) {
  const access_token = String(data?.access_token || "");
  const refresh_token = String(data?.refresh_token || "");
  const email = String(data?.user?.email || "").trim().toLowerCase();
  if (!access_token || !refresh_token) return null;
  const expiresIn = Number(data?.expires_in);
  const expires_at = Number.isFinite(Number(data?.expires_at)) && Number(data.expires_at) > 0
    ? Number(data.expires_at) * 1000
    : Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000;
  return { access_token, refresh_token, email, expires_at };
}

async function postJson(url, headers, body) {
  let res;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  } catch (err) {
    throw upstreamError("supabase_unreachable", `Supabase could not be reached: ${err?.message || err}`);
  }
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

/**
 * @param {{ url: string, anonKey: string }} cfg
 * @param {string} authCode
 * @param {string} codeVerifier
 */
export async function exchangePkceCode(cfg, authCode, codeVerifier) {
  const { res, data } = await postJson(
    `${cfg.url}/auth/v1/token?grant_type=pkce`,
    authHeaders(cfg),
    { auth_code: authCode, code_verifier: codeVerifier },
  );
  if (!res.ok) {
    throw upstreamError(
      "supabase_sign_in_refused",
      String(data?.error_description || data?.msg || data?.message || data?.error || `Supabase Auth answered ${res.status}`),
      { status: res.status },
    );
  }
  const session = sessionFrom(data);
  if (!session || !session.email) {
    throw upstreamError("supabase_sign_in_refused", "Supabase Auth returned no session with an email address");
  }
  return session;
}

/**
 * @param {{ url: string, anonKey: string }} cfg
 * @param {string} refreshToken
 */
export async function refreshSession(cfg, refreshToken) {
  const { res, data } = await postJson(
    `${cfg.url}/auth/v1/token?grant_type=refresh_token`,
    authHeaders(cfg),
    { refresh_token: refreshToken },
  );
  if (!res.ok) {
    throw upstreamError(
      "upstream_refresh_failed",
      String(data?.error_description || data?.msg || data?.message || data?.error || `Supabase Auth answered ${res.status}`),
      { status: res.status },
    );
  }
  const session = sessionFrom(data);
  if (!session) throw upstreamError("upstream_refresh_failed", "Supabase Auth returned no session");
  return session;
}

/**
 * @param {{ functionsBase: string, anonKey: string }} cfg
 * @param {string} accessToken the user's Supabase JWT
 * @returns {Promise<string>} workspace id
 */
export async function ensureWorkspace(cfg, accessToken) {
  const { res, data } = await postJson(
    `${cfg.functionsBase}/workspace`,
    {
      "Content-Type": "application/json",
      apikey: cfg.anonKey,
      Authorization: `Bearer ${accessToken}`,
    },
    { action: "ensure" },
  );
  if (!res.ok) {
    throw upstreamError(
      "workspace_refused",
      String(data?.error || data?.message || `the workspace function answered ${res.status}`),
      { status: res.status },
    );
  }
  const id = data?.workspace?.id;
  if (!id) throw upstreamError("workspace_refused", "the workspace function returned no workspace id");
  return String(id);
}
