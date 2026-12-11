# The OAuth door: operator notes

Written 2026-09-24, when the door moved from Base44 to Supabase Auth. The code is
`src/oauth/handlers.js`, `src/oauth/supabase-auth.js`, `src/oauth/store.js` and
`src/oauth/middleware.js`. The tests are
`test/the-door-signs-in-through-supabase.test.js`, which runs against a fake
Supabase Auth in `test/fake-supabase-auth.js`.

## The flow

1. Claude calls `GET /oauth/authorize` with its PKCE S256 challenge. This server
   checks the client and the redirect URI, as it did before. It then generates
   **its own** PKCE verifier and 302s the browser to
   `{MCP_SUPABASE_URL}/auth/v1/authorize?provider=…&redirect_to={MCP_PUBLIC_URL}/oauth/callback?ticket=…&code_challenge=…&code_challenge_method=s256`.
   This server serves no form and never sees a password.
2. Supabase Auth returns to `/oauth/callback?ticket=…&code=…`. The code is
   exchanged at `/auth/v1/token?grant_type=pkce` using this server's verifier.
   The plane's `workspace` function is then called with `{ action: "ensure" }`
   and the user's own JWT. The plane applies its invite-only admission here;
   this server does not.
3. **Consent (SEC-13, 2026-11-15).** The callback does not issue a code. It
   renders a page naming the client (its registered `client_name`, which the
   client chose and this server has not verified, or `unregistered client <id>`)
   and the redirect host, with Approve and Deny. `POST /oauth/consent` answers it
   and is bound to this one pending authorization: single use, five minutes, a
   CSRF token from the page, an HttpOnly SameSite=Strict cookie the page set on
   their browser, and this server's Origin (or Referer). Anything unbound is
   `consent_not_bound` and mints nothing. Deny sends `error=access_denied` (with
   `state` and `iss`) to the redirect URI and holds no grant. The page cannot be
   framed. Test: `test/a-code-waits-for-their-consent.test.js`.
4. On Approve the Supabase session is stored **in this process**, under an opaque grant id.
   Claude gets an MCP authorization code, and `POST /oauth/token` issues a JWT
   whose claims are `sub`, `workspace_id`, `scope` and `gid`, plus `iss`
   (`MCP_PUBLIC_URL`) and `aud` (`${MCP_PUBLIC_URL}/mcp`); `/mcp` verifies it under
   HS256 only, against that issuer and audience (SEC-38). No claim holds the
   Supabase token.
5. `refresh_token` also refreshes the Supabase session. If Supabase refuses, the
   MCP refresh is refused with `upstream_refresh_failed` and the grant is dropped.
   A tool request whose grant's Supabase session has expired renews it too,
   before the call (see "What a door-issued token can do today").

## Configuration

| variable | required | what it is |
|---|---|---|
| `MCP_PUBLIC_URL` | yes, in production | the public origin, e.g. `https://mcp.sessiontwin.ai`. The callback is `${MCP_PUBLIC_URL}/oauth/callback` |
| `OAUTH_JWT_SECRET` | yes, in production | signs the MCP JWT |
| `MCP_SUPABASE_ANON_KEY` | yes | the project's public anon key. Supabase Auth refuses requests that lack it |
| `MCP_SUPABASE_PROVIDER` | yes | the Supabase Auth provider to redirect to (`google`, `github`, …). This has no default on purpose, see below |
| `STWIN_SUPABASE_REF` | yes, in production | the Supabase project ref. It names the plane the tools call (`DEFAULT_API_BASE`) and, unless `MCP_SUPABASE_URL` is set, the Auth host. There is no built-in project: unset, every tool call is refused `plane_not_configured` |
| `MCP_SUPABASE_URL` | no | defaults to `https://${STWIN_SUPABASE_REF}.supabase.co`, which is the same project as `DEFAULT_API_BASE`; with neither set `STWIN_SUPABASE_REF` is listed as missing |

If either required Supabase variable is unset, `/oauth/authorize` answers 503
`supabase_auth_not_configured` and names the missing variables. In that case it
holds no ticket.

With `NODE_ENV=production` the 503 is never reached: `bin/sessiontwin-mcp.js
--http` refuses to start without both variables (`assertServableInProduction`
in `src/config.js`), so a deploy missing either one fails its boot instead of
reporting healthy while no one can sign in.

## What must be true in the hosted Supabase project (NOT_MEASURED here)

Two settings live in the Supabase dashboard. They are not in this repository,
and nothing here can read them:

- the provider named in `MCP_SUPABASE_PROVIDER` is enabled;
- the Auth redirect allowlist admits `${MCP_PUBLIC_URL}/oauth/callback`
  (with its `?ticket=` query, so use a `**` wildcard entry).

Supabase Auth hosts no email+password page, so an account that only has a
password cannot use this door. The alternative the rebuild brief named has **not
been built**: accept a Supabase session the product's own `/login` obtained.
Building it needs a change on the SPA side.

## Named refusals

| reason | where | status |
|---|---|---|
| `supabase_auth_not_configured` | `/oauth/authorize`, `/oauth/callback` | 503 |
| `authorization_session_lost` | `/oauth/callback`: ticket expired (15 min), already used, or lost on restart | 400 |
| `supabase_sign_in_refused` | `/oauth/callback`: Supabase returned an error, or the PKCE exchange failed | 401 |
| `supabase_unreachable` | `/oauth/callback` | 401 |
| `workspace_refused` | `/oauth/callback`: the plane's `ensure` refused (invite-only, among others) | 403 |
| `authorization_session_lost` | `POST /oauth/consent`: consent unknown, expired (5 min), or already answered | 400 |
| `consent_not_bound` | `POST /oauth/consent`: wrong or missing CSRF token, missing or wrong consent cookie, or not from this origin. The consent is spent | 403 |
| `base44_login_retired` | `POST /oauth/login`, the old password post. Its body is never read | 410 |
| `supabase_session_not_sent_to_base44` | a tool call, when the operator set an explicit base44 `STWIN_API_BASE` and the caller came through the door. Nothing is sent | thrown before any request |
| `base44_token_retired` | `/mcp`: a JWT minted by the old door (it carries `b44`) | 401 |
| `grant_not_found` | `/mcp` and `/oauth/token`: the grant is gone | 401 / `invalid_grant` |
| `refresh_token_not_found` | `/oauth/token` refresh leg | `invalid_grant` |
| `upstream_refresh_failed` | `/oauth/token` refresh leg; `/mcp` when an expired Supabase session could not be renewed (grant dropped) | `invalid_grant` / 401 |
| `grant_mismatch` | `/mcp`: the token's `sub` or `workspace_id` is not its grant's | 401 |
| `supabase_unreachable`, `supabase_auth_not_configured` | `/mcp`: an expired Supabase session could not be renewed for a server-side reason; the grant is kept | 503 |
| `not_a_workspace_member` | a tool call naming a workspace other than the sign-in's, or the plane's 403 for one | before any request / 403 |
| `machine_only_action` | a signed-in call to `report` `start`/`steps`/`close` | before any request |
| `not_available_when_signed_in` | a signed-in call to any action outside the member-read allowlist | before any request |
| `signed_in_plane_mismatch` | `STWIN_API_BASE` is not the project that signed them in | before any request |
| `signed_in_session_refused` | the plane answered 401 to their token | 401 |

Refusal pages carry the reason in an `X-SessionTwin-Refusal` header. A 401 at
`/mcp` puts it in `WWW-Authenticate` `error_description` and in the JSON body
`reason`.

## What a restart keeps

`fly.toml` scales to zero. The store is still process memory
(`STORE_SCOPE = "process"`), but since 2026-11-09 a restart or deploy with the
same `OAUTH_JWT_SECRET` and `MCP_PUBLIC_URL` keeps the user signed in:

- **Registered clients: kept.** A DCR client_id is the signed registration
  itself (`signClientId`, `src/oauth/crypto.js`).
- **Sign-ins: kept, through the refresh token.** The MCP refresh token is the
  grant sealed (`sealRefreshToken`, `src/oauth/crypto.js`): AES-256-GCM, key
  from HKDF over `OAUTH_JWT_SECRET` under its own label (not the JWT key, not
  the client_id key), a random 96-bit IV, and AAD naming this issuer and the
  token type. It holds the family id, email, workspace, client_id, scope, the
  user's Supabase refresh token, `iat` and `exp`. Encrypted, not only signed:
  the Supabase refresh token is not readable from it. After a restart,
  `/oauth/token` `refresh_token` opens it (`refreshFromSealed`,
  `src/oauth/handlers.js`), checks `exp` and that the presenting client is the
  one it was issued to, records it spent, asks Supabase to refresh the session,
  and holds a new grant under a new grant id.
- **Access tokens: not kept.** One issued before the restart names a grant
  this process does not hold: 401 `grant_not_found`. The client refreshes, as
  OAuth clients do on 401.
- **Tickets and authorization codes: lost.** A sign-in in progress (15 min) or
  a code not yet exchanged (10 min) starts again.

Refused after a restart, as `invalid_grant`:

- a tampered token, one sealed under another secret or for another issuer, or
  one past `exp`: `refresh_token_not_found`, and Supabase is not asked;
- a token presented by a client other than the one it was issued to;
- Supabase refusing the sealed refresh token: `upstream_refresh_failed`; no
  grant is held and the family is revoked;
- a second presentation of a sealed token, or any token of a family this
  process already holds other than its live one: the family is revoked, the
  live token and its grant included.

Supabase rotates refresh tokens and detects reuse, so the sealed copy must be
the current one. The access token's lifetime ends 60 s before the upstream
session's (`issueTokens`), so a client that refreshes on expiry renews both at
`/oauth/token` and the sealed copy stays current. If a tool call renews the
upstream session first (`resolveBearer`, clock drift or a shorter upstream
lifetime) and the server restarts before the next MCP refresh, Supabase
refuses the stale copy and the user signs in again.

Rotating `OAUTH_JWT_SECRET` or changing `MCP_PUBLIC_URL` signs everyone out.
Grants are capped at `GRANT_MAX` (2000), and when the cap is hit the oldest is
evicted.

Tests: `test/a-sign-in-outlives-the-process.test.js` (a restart is the store
emptied and a new app in the same process, against the fake Supabase). Not
measured: a real second process, a real Fly deploy, and hosted GoTrue's reuse
handling of a stale sealed copy.

## What a door-issued token can do today (routing, decided 2026-11-08)

Maintainer decision 2026-11-08: a user signed in through this door (Claude,
ChatGPT, ...) reaches only the workspaces the user is a member of on the plane,
under the plane's existing invite-only admission. A reviewer gets their own
demo workspace the same way: their email is admitted through the signup-invite
gate, and their first sign-in's `ensure` creates it.

How a call is made for them, on the Supabase plane (`src/client.js`, `signedIn`):

- **Their token, from their grant.** `resolveBearer` loads the grant the MCP token
  names (`gid`) and checks its `email` and `workspace_id` equal the token's
  `sub` and `workspace_id`, or answers 401 `grant_mismatch`. The call carries
  `Authorization: Bearer <their Supabase access token>` plus the project's anon
  key as `apikey`. The operator's `STWIN_TOKEN`, `STWIN_ACCESS_TOKEN` and
  `cloud.json` are never used for them, and no other grant's token is.
- **Renewed when expired.** If the grant's `upstream_expires_at` is past (or
  within 60 s), the request renews it from that grant's refresh token first
  (`src/oauth/upstream.js`), one refresh per grant at a time, shared with the
  `/oauth/token` refresh leg. Supabase refusing drops the grant and answers 401
  `upstream_refresh_failed`. Supabase unreachable, or no Supabase config here,
  answers 503 and keeps the grant.
- **Same project only.** Their token is sent only when `STWIN_API_BASE`'s host is
  the host of `MCP_SUPABASE_URL`, the project that signed them in. Otherwise
  every tool refuses `signed_in_plane_mismatch` before any request.
- **Their workspace only.** The body's `workspace_id` is always their token's
  claim. A tool call naming any other workspace is refused before any request:
  `not_a_workspace_member`, "Not a member of that workspace — this sign-in
  reaches only workspace <id>." The plane enforces it again on its side:
  `resolveAuth` resolves their JWT to `workspacesForEmail(email)[0]`,
  `workspace/index.ts` refuses another body `workspace_id` with 403, and
  `report/index.ts` now does the same for a user session
  (`_shared/session-workspace-scope.ts`, 403 `not_a_workspace_member`). A plane
  403 of that kind reaches them as "Not a member of that workspace."
- **Member reads only.** Allowed actions: `workspace` `list`, `os`,
  `mission_detail`, `brief`, `founder_query`, `list_connections`, `list_repos`;
  `report` `status`. `report` `start`/`steps`/`close` are refused
  `machine_only_action` (the plane gives them to a machine credential only).
  Any other action, including owner-only ones and anything touching billing, is
  refused `not_available_when_signed_in`. `answer` stays refused
  (`cli_token_cannot_answer`): Claude does not answer approvals as them.
- **tools/list** for their names exactly those nine tools: link_status,
  list_workspaces, list_missions, get_mission, get_brief, get_os_snapshot,
  founder_query, gmail_status, list_repos. On any plane other than Supabase
  nothing is listed to them, because nothing would succeed.

Limits, said plainly:

- A member of several workspaces reaches only the first (owned first, then
  oldest membership). `sessiontwin_list_workspaces` lists all of them; the
  others are refused. Reaching them needs a plane change (accept any
  `workspacesForEmail` row at `workspace/index.ts`) and a per-call claim here;
  not done.
- NOT_MEASURED until the live plane: that the hosted gateway accepts their JWT
  for these functions with `verify_jwt = false` (`supabase/config.toml`), that
  `apikey` is or is not required, that each of the nine actions answers 200 for
  a member's JWT, and the model cost of `founder_query` per call. Every result
  above comes from `test/a-signed-in-user-reaches-only-their-workspace.test.js`
  against a fake GoTrue and a fake plane on 127.0.0.1.

## The Base44 branch that remains

`src/client.js` still builds `@base44/sdk`, but only when an operator sets an
explicit base44 `STWIN_API_BASE`. The test that exercises that branch is `an
explicit base44 base keeps the SDK session path` in
`test/the-default-plane-is-not-a-corpse.test.js`. It reads the
`sessionConfigured` flag and does not construct the SDK. `@base44/sdk` stays in
`package.json` for that branch. The OAuth door no longer imports it.

That branch takes only the operator's own `STWIN_ACCESS_TOKEN`. A founder who
came through the door holds a Supabase JWT, and `loadConfig` marks their config
`principal: "oauth"`. On an explicit base44 base the client does not build the
SDK for them and refuses by name, `supabase_session_not_sent_to_base44`, before
any request. Their Supabase token is never posted to `base44.app`.
