/**
 * A FAKE SUPABASE AUTH + `workspace` FUNCTION, on 127.0.0.1, for the OAuth door.
 *
 * Not a test file (the glob is `test/*.test.js`); a fixture the door's tests
 * drive. It implements exactly the four calls the door makes, in the shape
 * GoTrue answers them, and it ENFORCES what the real one enforces where the
 * door could get it wrong:
 *
 *   GET  /auth/v1/authorize        requires provider, redirect_to and an s256
 *                                  challenge; 302s to redirect_to with ?code=
 *   POST /auth/v1/token?grant_type=pkce
 *                                  requires the anon key, and the verifier
 *                                  whose S256 hash is the challenge it was
 *                                  given at /authorize — a wrong verifier is
 *                                  refused, as GoTrue refuses it
 *   POST /auth/v1/token?grant_type=refresh_token
 *                                  single-use refresh tokens, rotated — and,
 *                                  with `reuseIntervalMs`, GoTrue's reuse
 *                                  interval: a spent token presented again
 *                                  within the window is answered with the
 *                                  session it was rotated into, as GoTrue
 *                                  answers it (GOTRUE_SECURITY_REFRESH_TOKEN_
 *                                  REUSE_INTERVAL, 10s by default on hosted
 *                                  projects)
 *   GET  /auth/v1/user             the user a live access token belongs to, as
 *                                  `sr.auth.getUser(jwt)` asks it; an unknown
 *                                  or expired token is 401 — what the plane's
 *                                  `resolveAuth` relies on
 *   POST /functions/v1/workspace   `ensure` for a known access token only;
 *                                  `refuseEmail` answers 403 like invite-only
 *
 * Every request body is recorded in `calls`, so a test can prove what left
 * the door — and that no password ever did.
 */
import http from "node:http";
import { createHash } from "node:crypto";

export const FAKE_ANON = "anon-key-for-tests";

function s256(v) {
  return createHash("sha256").update(v).digest("base64url");
}

/**
 * `omitEmail` — the PKCE exchange answers a session whose user carries no email
 *               (a provider identity with no address).
 * `omitWorkspaceId` — `ensure` answers 200 with no `workspace.id`.
 * `reuseIntervalMs` — GoTrue's refresh-token reuse interval. 0 (the default
 *               here) is strictly single use, STRICTER than hosted Supabase.
 *               A suite that grades THIS server's own single-use guard under
 *               concurrency must set it, or the fake refusing the second
 *               upstream refresh is what stops the race, and the guard under
 *               test is never the thing that decides.
 */
export function startFakeSupabase({ email = "founder@sessiontwin.ai", refuseEmail = null, omitEmail = false, omitWorkspaceId = false, reuseIntervalMs = 0 } = {}) {
  const calls = [];
  const codes = new Map(); // code -> challenge
  const access = new Set();
  const refresh = new Set();
  /** spent refresh token -> { child, at }: what it was rotated into, and when. */
  const rotated = new Map();
  let n = 0;

  /** token (access or refresh) -> the email it was issued to. */
  const whose = new Map();

  function session(forEmail = email) {
    n += 1;
    const a = `sb-access-${n}-${Math.random().toString(36).slice(2)}`;
    const r = `sb-refresh-${n}-${Math.random().toString(36).slice(2)}`;
    access.add(a);
    refresh.add(r);
    whose.set(a, forEmail);
    whose.set(r, forEmail);
    return { access_token: a, refresh_token: r, token_type: "bearer", expires_in: 3600, user: { email: forEmail } };
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://fake");
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = { unparsed: raw }; }
      calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, raw, body });
      const json = (status, obj) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };

      if (req.method === "GET" && url.pathname === "/auth/v1/authorize") {
        const redirectTo = url.searchParams.get("redirect_to");
        const challenge = url.searchParams.get("code_challenge");
        if (!url.searchParams.get("provider") || !redirectTo || !challenge
          || url.searchParams.get("code_challenge_method") !== "s256") {
          return json(400, { error: "bad_authorize_request" });
        }
        n += 1;
        const code = `sb-code-${n}`;
        codes.set(code, challenge);
        const back = new URL(redirectTo);
        back.searchParams.set("code", code);
        res.writeHead(302, { Location: back.toString() });
        return res.end();
      }

      if (req.method === "POST" && url.pathname === "/auth/v1/token") {
        if (req.headers.apikey !== FAKE_ANON) return json(401, { error: "no apikey" });
        const grant = url.searchParams.get("grant_type");
        if (grant === "pkce") {
          const challenge = codes.get(body.auth_code);
          codes.delete(body.auth_code);
          if (!challenge) return json(400, { error: "invalid_grant", error_description: "invalid flow state, no valid flow state found" });
          if (s256(String(body.code_verifier || "")) !== challenge) {
            return json(400, { error: "invalid_grant", error_description: "code challenge does not match previously saved code verifier" });
          }
          const s = session();
          if (omitEmail) s.user = {};
          return json(200, s);
        }
        if (grant === "refresh_token") {
          if (!refresh.has(body.refresh_token)) {
            const prior = rotated.get(body.refresh_token);
            if (prior && refresh.has(prior.child) && Date.now() - prior.at <= reuseIntervalMs) {
              n += 1;
              const a = `sb-access-${n}-${Math.random().toString(36).slice(2)}`;
              access.add(a);
              return json(200, { access_token: a, refresh_token: prior.child, token_type: "bearer", expires_in: 3600, user: { email } });
            }
            return json(400, { error: "invalid_grant", error_description: "Invalid Refresh Token: Refresh Token Not Found" });
          }
          refresh.delete(body.refresh_token);
          const s = session(whose.get(body.refresh_token) || email);
          rotated.set(body.refresh_token, { child: s.refresh_token, at: Date.now() });
          return json(200, s);
        }
        return json(400, { error: "unsupported_grant_type" });
      }

      if (req.method === "GET" && url.pathname === "/auth/v1/user") {
        const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
        if (!access.has(bearer)) return json(401, { error: "invalid JWT", msg: "token is expired or unknown" });
        return json(200, { email: whose.get(bearer) || email, email_confirmed_at: "2026-11-01T00:00:00Z" });
      }

      if (req.method === "POST" && url.pathname === "/functions/v1/workspace") {
        const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
        if (!access.has(bearer)) return json(401, { error: "Unauthorized — unsupported bearer" });
        if (refuseEmail && refuseEmail === email) {
          return json(403, { error: "SessionTwin is invite-only right now.", reason: "invite_required" });
        }
        if (body.action !== "ensure") return json(400, { error: "unexpected action" });
        if (omitWorkspaceId) return json(200, { ok: true, workspace: { owner_email: email } });
        return json(200, { ok: true, workspace: { id: "ws_fake", owner_email: email } });
      }

      json(404, { error: "not found" });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      resolve({
        url,
        calls,
        /** A session issued as if by a completed sign-in, for tests that plant a grant. */
        issueSession: (forEmail) => session(forEmail || email),
        /** An access token's hour is over: GoTrue no longer accepts it. */
        expireAccess(token) { access.delete(token); },
        /** Forget every issued refresh token, as if Supabase revoked the session. */
        revokeAll() { refresh.clear(); rotated.clear(); },
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

/**
 * Point the door at `fake` for the duration of `fn`, restoring the env after.
 * @param {{ url: string }} fake
 */
export async function withSupabaseEnv(fake, fn) {
  const keys = ["MCP_SUPABASE_URL", "MCP_SUPABASE_ANON_KEY", "MCP_SUPABASE_PROVIDER"];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.MCP_SUPABASE_URL = fake.url;
  process.env.MCP_SUPABASE_ANON_KEY = FAKE_ANON;
  process.env.MCP_SUPABASE_PROVIDER = "google";
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/**
 * THE CONSENT PAGE, ANSWERED AS THEIR BROWSER ANSWERS IT (SEC-13).
 *
 * Since 2026-11-15 the callback no longer hands the code back: it shows a
 * consent page, and the code is minted only by the POST its Approve button
 * sends. A test that walks the door by hand passes the callback's response
 * through here. A response that is not the consent page (a refusal) is
 * returned untouched, so the caller's own assertions still see it.
 *
 * It sends what a browser sends: the form's hidden fields, the cookie the page
 * set, and this server's Origin.
 *
 * @param {Response} res the callback's response, `redirect: "manual"`
 * @param {{ decision?: "approve" | "deny" }} [opts]
 * @returns {Promise<Response>} the consent POST's response (302 to the client)
 */
export async function passConsent(res, { decision = "approve" } = {}) {
  if (!res || res.status !== 200 || res.headers.get("x-sessiontwin-consent") !== "required") return res;
  const html = await res.text();
  const field = (name) => {
    const m = html.match(new RegExp(`name="${name}" value="([^"]*)"`));
    if (!m) throw new Error(`harness failure: the consent page carries no ${name} field`);
    return m[1];
  };
  const action = html.match(/<form method="post" action="([^"]+)"/);
  if (!action) throw new Error("harness failure: the consent page carries no form");
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error("harness failure: the consent page set no cookie");
  const origin = new URL(res.url).origin;
  return fetch(new URL(action[1], origin), {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: setCookie.split(";")[0],
      Origin: origin,
    },
    body: new URLSearchParams({ consent_id: field("consent_id"), csrf_token: field("csrf_token"), decision }),
  });
}
