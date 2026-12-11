# Claude Connectors Directory — SessionTwin MCP

Checklist for [Anthropic connector submission](https://claude.com/docs/connectors/building/submission),
and the state of the ChatGPT and official MCP Registry listings.

**Status 2026-11-08: not ready to submit anywhere.** Production
(`mcp.sessiontwin.ai`) is paused; the code at HEAD runs locally. A reviewer who connects through OAuth is now routed to the plane with
their own session, limited to their own workspace (nine tools; see "Routing a
signed-in reviewer" below); that is NOT_MEASURED against the live plane. The per-platform sections at the end say what is ready and what
needs the founder or production. Findings cited there come from the 2026-11-08
connector review (Anthropic docs, local runs on 127.0.0.1 with a fake Supabase;
nothing was sent to sessiontwin.ai, mcp.sessiontwin.ai or Supabase) and the
2026-11-08 listing research.

## Production URL

| Endpoint | URL |
|----------|-----|
| MCP | `https://mcp.sessiontwin.ai/mcp` |
| Health | `https://mcp.sessiontwin.ai/health` |
| OAuth protected resource | `https://mcp.sessiontwin.ai/.well-known/oauth-protected-resource` |
| OAuth authorization server | `https://mcp.sessiontwin.ai/.well-known/oauth-authorization-server` |
| Own client document (not CIMD) | `https://mcp.sessiontwin.ai/oauth-client-metadata.json` — served, but CIMD is not advertised (`client_id_metadata_document_supported: false`, `src/oauth/metadata.js`); clients register through DCR |
| Docs | `https://sessiontwin.ai` — behind the site-wide password gate |
| Privacy | `https://sessiontwin.ai/privacy`, a 302 to `/legal/privacy-policy.html`; `/legal/*` is exempt from the site password (`functions/_middleware.js`, `LEGAL_SHORT_URLS`, `test/the-legal-pages-open-without-the-site-password.test.js`). In code at HEAD; on the deployed site NOT_MEASURED. The page is a draft (below). |
| Terms | `https://sessiontwin.ai/terms`, a 302 to `/legal/terms.html`; same exemption, same NOT_MEASURED |

## Deploy (Fly.io)

From the repo root:

```bash
npm run deploy:mcp
```

Or manually:

```bash
cd sessiontwin/mcp
node bin/ready.mjs
fly apps create sessiontwin-mcp
fly secrets set OAUTH_JWT_SECRET="$(openssl rand -base64 32)"
fly secrets set MCP_PUBLIC_URL="https://mcp.sessiontwin.ai"
fly secrets set MCP_SUPABASE_ANON_KEY="<the project's anon key>"
fly secrets set MCP_SUPABASE_PROVIDER="<a provider enabled in the Supabase dashboard>"
fly secrets set STWIN_SUPABASE_REF="<the Supabase project ref>"
fly secrets set STWIN_OFFICE_URL="<the office's origin>"
fly deploy --ha=false
```

`--ha=false` keeps one machine. The OAuth store lives in one process's memory
(`STORE_SCOPE` in `src/oauth/store.js`), so a second machine would answer
`invalid_client` to a client registered on the first.

The OAuth door signs in through Supabase Auth, and the two `MCP_SUPABASE_*`
values are required. See [OAUTH-DOOR.md](OAUTH-DOOR.md), which also covers the
redirect allowlist entry the hosted project needs. That entry is NOT_MEASURED
from this repository.

Optional: `MCP_ALLOWED_ORIGINS` for extra OAuth client origins (comma-separated).

## Test account for reviewers

Superseded 2026-09-24: this section used to ask for an email/password reviewer
account. The MCP door no longer takes a password. It sends the reviewer to
Supabase Auth's `MCP_SUPABASE_PROVIDER` sign-in, so the reviewer account has to
be able to sign in with that provider. It also has to be admitted by the plane's
invite-only gate.

A reviewer's demo workspace needs no code: admit the reviewer's email through
the plane's signup-invite gate, and their first sign-in through the door runs
`ensure`, which creates a workspace they own. It is empty until missions are
run into it. The script below writes sample missions into it; it has not been
run against a real plane, so no reviewer account holds sample data yet.

### Sample missions for the reviewer's workspace

`mcp/bin/seed-reviewer.mjs` writes three missions into ONE workspace, through
the `report` start/steps/close actions `morning run` uses. Each goal starts
"Sample mission for the connector review" and every step says no work was run:

- one closed `completed` (a mission status, not a PASS verdict: `report` never
  writes a verdict; only the independent verifier does),
- one closed `failed`,
- one left `running`.

```sh
STWIN_API_BASE=https://<ref>.supabase.co/functions/v1 \
STWIN_TOKEN=<CLI token for the reviewer's workspace> \
  node mcp/bin/seed-reviewer.mjs [--dry-run]
```

It refuses to run without both variables, and refuses a base on
`sessiontwin.ai` unless `--i-am-the-founder` is passed. Each goal carries a
`[connector-review-sample:<key>]` tag; a re-run reads the workspace's `os`
snapshot and skips a tag that is there. When that list is truncated or missing,
it creates nothing (exit 1). Each `start` uses one run of the workspace's plan.

- PASS (fake plane, `test/the-reviewer-sample-is-labelled-and-written-once.test.js`)
  — three missions with those statuses; a second run makes no `report` call;
  a truncated or missing list starts nothing; the sessiontwin.ai base and the
  missing variables exit 2 before any request.
- NOT_MEASURED — a run against a real plane. It needs a CLI token for the
  reviewer's workspace; how one is issued for that workspace is not covered
  here. Whether a stall sweep later changes the `running` sample's status is
  UNVERIFIED.

## Routing a signed-in reviewer

Maintainer decision 2026-11-08: a user signed in through OAuth reaches only the
workspaces they are a member of. Implemented in `src/client.js` (`signedIn`),
`src/oauth/middleware.js`, `src/oauth/upstream.js`, `src/tools.js`
(`SIGNED_IN_TOOLS`) and `supabase/functions/report/index.ts`; details in
[OAUTH-DOOR.md](OAUTH-DOOR.md), "What a door-issued token can do today".

- PASS (fake plane, `test/a-signed-in-user-reaches-only-their-workspace.test.js`)
  — each call carries the reviewer's own Supabase access token from their
  grant, renewed when expired; never the operator's CLI token.
- PASS (fake plane) — tools/list for a signed-in reviewer is the nine member
  reads, and each returns a successful response: link_status, list_workspaces,
  list_missions, get_mission, get_brief, get_os_snapshot, founder_query,
  gmail_status, list_repos.
- PASS (fake plane) — another workspace is refused, "Not a member of that
  workspace"; machine-only and owner-only actions are refused by name.
- PASS (Node, source + module) — `report/index.ts` refuses a user session that
  names another workspace (`supabase/test/a-signed-in-session-names-only-its-own-workspace.test.mjs`).
- NOT_MEASURED — all of the above against the live plane: the hosted gateway
  accepting a user JWT for `workspace` and `report`, each of the nine actions
  answering 200 for a member, the deployed `report` refusal. No deno or local
  stack here.
- Limit — a member of several workspaces reaches only the first.

## Example prompts

1. **Overnight review** — Use the `overnight_review` prompt. Claude loads the Daily Brief, lists missions still running or awaiting approval, and recommends approve or deny for each open approval; the user answers it in the office.
2. **Check a mission from your phone** — Use `approve_from_phone` with a mission ID. Claude shows the mission's status, last steps and any open approval, explains what the approval asks, and says where in the office to answer it. Claude does not answer it (`src/resources.js`, prompt text).
3. **Register overnight run** — Use `register_overnight_run` with a goal. The user runs `morning run` once, locally; that one command registers the mission, syncs its steps and closes it with its verdict. Claude then reads it back with `sessiontwin_get_mission`.

## What Claude can do

On the Supabase plane, with a linked CLI token, `tools/list` holds 12 tools
(`test/tools-list-only-what-this-plane-can-call.test.js`):

- List workspaces, missions, registered repos and connection status
- Read the Daily Brief, the full workspace snapshot, and one mission's steps, approvals and verdict
- Ask a plain-language question over recent mission records (answer with citations)
- Register, append steps to, and close a mission for a caller that reports its own steps; a local `morning run` registers its own mission and needs none of these

Claude cannot, on this plane: read Gmail, audit a signed ledger, start a cloud
mission, instruct the company, register a repo, or answer an approval. Those
tools are not listed there (README "Tools").

## What Claude cannot do

- Access the user's model API keys (SessionTwin is oversight, not inference)
- Modify source code in the user's repo directly (use BYOP/builder tools for that)
- Answer or bypass a human approval

## OAuth compliance

- Authorization code + PKCE S256
- Dynamic client registration (`POST /oauth/register`)
- Refresh tokens with rotation
- `WWW-Authenticate` on 401 with protected-resource metadata
- Origin check on `/mcp`: a request with no `Origin` passes; one with an
  `Origin` passes only if it is `https://claude.ai`, `https://www.claude.ai`,
  `http://localhost` or `http://127.0.0.1` (any port), or is listed in
  `MCP_ALLOWED_ORIGINS`; any other gets 403 `origin_not_allowed` before the
  bearer is read (`src/oauth/middleware.js`, `validateOrigin`)
- Tool inputs are bounded: every string and record has a limit, and an
  oversized call is refused with the field and the limit before any request
  (`INPUT_LIMITS`, `src/tools.js`; `test/every-tool-input-is-bounded.test.js`)

## Local smoke test

```bash
npm run start:http
curl -s http://127.0.0.1:8787/.well-known/oauth-protected-resource | jq
curl -s http://127.0.0.1:8787/health | jq
```

## Submission copy (short description)

**SessionTwin** — Read what your unattended AI agents did. Get the Daily Brief, list missions, and open any mission's steps, approvals and verdict from Claude; agents that report their own work can register and close missions. Approvals stay with you, in the SessionTwin office.

Holds only while the tools answer for the connecting user. A linked CLI token
gets all 12 tools; a reviewer signed in through OAuth gets the nine reads and
cannot register or close missions ("Routing a signed-in reviewer"; against the
live plane NOT_MEASURED).

## Per platform: what is ready, what is not

Words: PASS (measured here), FAIL (measured or read, does not meet it),
NOT_MEASURED, UNVERIFIED (from a secondary source).

### Claude (Connectors Directory)

Sources: https://claude.com/docs/connectors/building/submission ,
https://claude.com/docs/connectors/building/review-criteria.md ,
https://claude.com/docs/connectors/building/authentication.md (all accessed 2026-11-08).

Ready in code:

- PASS — 401 with `WWW-Authenticate: Bearer resource_metadata=…`; protected-resource `resource` ends in `/mcp`; PKCE S256 enforced; exact claude.ai callback accepted; refresh tokens rotate, a bad one gets `invalid_grant` (local run, 127.0.0.1).
- PASS — Streamable HTTP `initialize` and `tools/list`; every tool has a title and both hints; names are 31 characters or fewer; no prompt-injection patterns.
- PASS — every tool input is bounded and an oversized call is refused, naming the field and the limit, before any request (`test/every-tool-input-is-bounded.test.js`).
- PASS — `tools/list` holds only tools that can succeed on the configured plane; every state-changing tool is `destructiveHint: true`; descriptions and server instructions carry no operator setup; tool errors name no plane address, project ref or env var; results are compact and capped at 60,000 characters with a `[TRUNCATED: …]` marker (`test/tools-list-only-what-this-plane-can-call.test.js`).

Not ready, fixable in code (other work items):

- PASS (local) — CIMD is not advertised (`client_id_metadata_document_supported: false`, `src/oauth/metadata.js`), so Claude registers through DCR; `/oauth/authorize` still resolves no client_id URL but the server's own.
- PASS (local) — a DCR client_id is signed and stateless, so a restart or deploy with the same `OAUTH_JWT_SECRET` keeps registered clients (`test/a-client-outlives-the-process.test.js`).
- PASS (local) — a restart or deploy with the same `OAUTH_JWT_SECRET` and `MCP_PUBLIC_URL` keeps the user signed in: the refresh token is the grant sealed (AES-256-GCM), and after a restart the refresh leg renews the Supabase session from it and holds a new grant; tampered, foreign, expired and other-client tokens are refused (`test/a-sign-in-outlives-the-process.test.js`, fake Supabase, restart simulated in one process). NOT_MEASURED — a real redeploy on Fly, and hosted GoTrue refusing a stale sealed copy. Pre-restart access tokens get 401 and the client refreshes; codes and in-progress sign-ins are still lost (`docs/OAUTH-DOOR.md` "What a restart keeps").
- PASS (local) — a loopback redirect matches on any port (`test/a-redirect-is-exact-or-loopback.test.js`).
- UNVERIFIED — `Origin: https://claude.com` gets 403 before auth (`src/oauth/middleware.js`, `DEFAULT_ORIGINS`); no source read for this work says Claude sends it, so it is not added. `MCP_ALLOWED_ORIGINS` adds it without a code change.

Needs the founder or production:

- NOT_MEASURED — "every tool returns a successful response" for an OAuth-connected reviewer: routed since 2026-11-08 and PASS against a fake plane, but needs the redeployed `report` function and a live run (see "Routing a signed-in reviewer").
- FAIL — no live https URL: production is paused. Deploy with `MCP_PUBLIC_URL`, `OAUTH_JWT_SECRET` and the Supabase redirect allowlist entry.
- FAIL — both legal pages are drafts with the legal entity unset (`legal/privacy-policy.html:27-35,72`, `legal/terms.html:27-31`). `/privacy`, `/terms` and `/legal/*` open without the site password in code at HEAD (above); the deployed site is NOT_MEASURED. Docs are still behind the gate.
- FAIL — no reviewer account with sample data, and the identity provider is unnamed.
- NOT_MEASURED — that the submitter is on a paid plan; that security@sessiontwin.ai is monitored; OAuth latency on Fly (10 s / 30 s limits); reachability from 160.79.104.0/21.

### ChatGPT (apps directory, MCP)

Sources: https://openai.com/index/developers-can-now-submit-apps-to-chatgpt/ ;
https://developers.openai.com/plugins/deploy/submission and
https://developers.openai.com/plugins/deploy/app-review were blocked to the
research session, so every requirement below is UNVERIFIED (search summaries only).

Ready in code:

- PASS — tool annotations now match behaviour (read-only or destructive; `openWorldHint: true` only on the three base44-only tools that act outside the plane). UNVERIFIED that this is what OpenAI review checks.

Not ready, fixable in code (other work items):

- NOT_MEASURED — the ChatGPT callbacks (`https://chatgpt.com/connector_platform_oauth_redirect`, `https://chatgpt.com/connector/oauth/{callback_id}`; UNVERIFIED) are not admitted by default. Each can be added, exactly, with `MCP_REDIRECT_URIS` (README "Redirect URIs"); none has been tried against this server.
- PASS (local) — RFC 9207 `iss` on the authorization response; `/.well-known/openai-apps-challenge` serves `OPENAI_APPS_CHALLENGE` (404 when unset). Both requirements are UNVERIFIED.

Needs the founder or production:

- FAIL — the same live URL, OAuth routing, reviewer account (no MFA) and live website, support, privacy and terms URLs as Claude; the privacy and terms pages are drafts, and no support page exists.
- NOT_MEASURED — OpenAI organization verification, test cases (reported as 5 positive and 3 negative; UNVERIFIED), countries, demo.

### Official MCP Registry (registry.modelcontextprotocol.io)

Source: https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx
(read directly). Metadata only, in preview, no review before listing; servers
that do not work are removed (the registry's moderation policy).

Ready in code:

- PASS — Streamable HTTP transport at `/mcp`.

Not ready:

- PASS (local) — `server.json` exists with `remotes: [{ type: "streamable-http", url: "https://mcp.sessiontwin.ai/mcp" }]`; its `name` is `TODO_FOUNDER/sessiontwin` until a namespace is chosen (`test/the-registry-manifest-waits-for-a-namespace.test.js`).
- FAIL (founder) — no namespace proof: `ai.sessiontwin/*` needs a DNS TXT record or `/.well-known/mcp-registry-auth` on sessiontwin.ai; `io.github.<org>/*` needs the GitHub org owner.
- FAIL (production) — the remote must be publicly reachable; production is paused. A listed server that refuses every scanner call risks removal.
