# SessionTwin MCP

MCP server for [SessionTwin](https://sessiontwin.ai) — oversight of unattended agent work: the Daily Brief, each mission's steps, approvals and verdict, and missions registered by a caller that reports its own steps. Approvals are answered in the SessionTwin office, not here.

**Runtime, not import.** BYOP brings a repo into a builder. SessionTwin records what an agent did, verifies it externally, and lets you approve from anywhere.

## Tools

`tools/list` lists only tools that can succeed on the configured plane, read
once when the server is built (per request over HTTP; once per process on
stdio, so re-pointing a stdio server with `morning link` takes a restart).

**On the Supabase plane (the default) and on any dev or loopback base: 12 tools.**
Each authenticates with the workspace's CLI token (`morning link`, or
`STWIN_TOKEN` + `STWIN_WORKSPACE_ID`). A user signed in through the OAuth door
gets nine of them (the member reads; not start_cli_mission, append_steps or
close_mission), called with their own Supabase session and limited to their own
workspace (see [docs/OAUTH-DOOR.md](./docs/OAUTH-DOOR.md)). Against the live
plane that is NOT_MEASURED.

| Tool | Annotations | Purpose (plane call) |
|------|-------------|----------------------|
| `sessiontwin_link_status` | read-only | Credential check: plan, usage, workspace (`report` `status`) |
| `sessiontwin_list_workspaces` | read-only | Workspaces this credential reads (`workspace` `list`) |
| `sessiontwin_list_missions` | read-only | The `missions` of the `os` snapshot, with its window and data limits; `missions: null` with `missions_status: UNKNOWN…` when the plane could not read them |
| `sessiontwin_get_mission` | read-only | Steps, approvals, verdict, contract (`mission_detail`) |
| `sessiontwin_get_brief` | read-only | Daily Brief, `sessiontwin.brief.v1` (`brief`) |
| `sessiontwin_get_os_snapshot` | read-only | Full Company OS rollup (`os`) |
| `sessiontwin_founder_query` | read-only | Plain-language question over mission evidence; answer + citations (`founder_query`) |
| `sessiontwin_gmail_status` | read-only | Every connection row (github, gmail, stripe) with its status (`list_connections`; the plane inserts a `not_configured` row for a provider with none) |
| `sessiontwin_list_repos` | read-only | Registered Git repos (`list_repos`) |
| `sessiontwin_start_cli_mission` | destructive | Register a mission for a caller that reports its own steps (`sessiontwin_append_steps`) and closes it (`sessiontwin_close_mission`); reserves a run (`report` `start`) — never for a local run, which registers its own |
| `sessiontwin_append_steps` | destructive | Add steps to that mission (`report` `steps`) |
| `sessiontwin_close_mission` | destructive | Close it with its verdict; irreversible (`report` `close`) |

**Only on an explicit base44 `STWIN_API_BASE` with the operator's own
`STWIN_ACCESS_TOKEN`** (never for an OAuth-door session): 5 more. Base44 is a
retired plane this repository cannot read, so whether it still serves these is
UNVERIFIED. On every other plane they have no success path, so they are not
listed (`BASE44_SESSION_ONLY_TOOLS` in `src/tools.js`):

| Tool | Annotations | Why not on the Supabase plane |
|------|-------------|-------------------------------|
| `sessiontwin_audit_ledger` | read-only | no `audit` function or signed ledger (`function_not_on_plane`) |
| `sessiontwin_start_cloud_mission` | destructive, open-world | no `chat` function (`function_not_on_plane`) |
| `sessiontwin_founder_instruct` | destructive, open-world | owner-only; the CLI token is not granted it (`cli_token_not_owner`, THE-COMPANY §19, `_shared/iam.ts`) — instruct from Employee Chat, or with a service token (`stsa_`) |
| `sessiontwin_register_repo` | destructive, open-world | owner-only (`cli_token_not_owner`) — register in Settings → Git |
| `sessiontwin_answer_approval` | destructive | a machine credential never answers its own approval (`cli_token_cannot_answer`, §19) — answer in the office, the Brief email or from the phone |

`sessiontwin_list_inbox` and `sessiontwin_route_mission` are gone: the plane
has neither action, so they were refused on every base.

**Inputs.** Every string and record a tool takes is bounded (`INPUT_LIMITS`,
`src/tools.js`): ids 128 characters, `claim_token` 120, a query 2,000, a goal,
instruction or summary 4,000, a step title 300 and detail 20,000, a payload or
`runtime_snapshot` 32,768 bytes of JSON, and 1 to 50 steps per
`sessiontwin_append_steps` call. A call over a limit is refused as an input
validation error that names the field and the limit, and nothing is sent.

**Results and errors.** Results are compact JSON, cut at 60,000 characters
with a `[TRUNCATED: …]` marker (`MAX_RESULT_CHARS`, `src/client.js`). A tool
error is `isError` with JSON `{ ok:false, reason, error, status, function,
plane }`; its text names no plane address, project ref or env var. What an
operator checks for each reason:

| `reason` | Operator check |
|----------|----------------|
| `cli_token_required` | `STWIN_TOKEN`, or `morning link` on the server's machine |
| `workspace_id_required` | `STWIN_WORKSPACE_ID` or `morning link --workspace` |
| `plane_not_configured` | `STWIN_SUPABASE_REF` or `STWIN_API_BASE` |
| `plane_unreachable` / `plane_timeout` | `STWIN_API_BASE` and the network to it |
| `session_token_required` | `STWIN_ACCESS_TOKEN` (base44 base only) |
| `supabase_session_not_sent_to_base44` | remove the base44 `STWIN_API_BASE` |

`test/every-tool-action-exists-on-the-plane.test.js` fails when a tool sends a
`workspace` action that `supabase/functions/workspace/index.ts` does not handle;
`test/tools-list-only-what-this-plane-can-call.test.js` pins the listing,
annotations and error text above.

## Auth

### CLI (morning / local runs)

```bash
morning link --token stwin_… --workspace <id>
# or
export STWIN_TOKEN=stwin_…
export STWIN_WORKSPACE_ID=…
```

`morning link` keeps the workspace id and API base in `~/.morning/cloud.json`
and the token itself out of that file: in the macOS login Keychain (service
`sessiontwin.morning.cli`, account = the workspace id), or in
`~/.morning/cli.token.<workspace id>` under the file store. This server reads
the token from the same place, the way morning does:

| Variable | Effect |
|----------|--------|
| `STWIN_TOKEN` | Wins over the link when set |
| `MORNING_HOME` | morning's state directory instead of `~/.morning` (absolute paths only; a relative one reads no link) |
| `MORNING_CREDENTIAL_STORE` | `file` or `keychain`, as morning reads it. Unset: the file store off macOS, and on macOS whenever `HOME` is not the account's own home or `MORNING_HOME` is under a temporary directory |
| `MORNING_TOKEN_TTL_MS` | `0` or `false` stops a locally expired link (`token_expires_at`) from being refused, as in morning |

A revoked or locally expired link resolves no token. A `token` field still
present in an older cloud.json is honoured first. The link is read on every
call, so a `morning link` or `morning unlink` made after the server started
takes effect on the next tool call, without a restart. A request that arrives
with its own OAuth sign-in never reads the operator's link.

### Which plane

The default API base is the live Supabase control plane
(`https://<ref>.supabase.co/functions/v1`, the same ref `morning` pins). Every
listed tool authenticates there with the CLI token above — the Supabase edge
functions resolve it as the workspace's machine principal. The five
base44-only tools ("Tools" above), among them `sessiontwin_start_cloud_mission`
and `sessiontwin_audit_ledger`, are not listed on that plane.

Until 2026-09-17 the default pointed at the retired Base44 plane
(`https://sessiontwin-ai.base44.app/api/functions`), and the session-token
calls went through a Base44 SDK that ignored the base entirely. A Base44
session token (`STWIN_ACCESS_TOKEN`) is now used only when `STWIN_API_BASE`
names a base44 base explicitly:

```bash
export STWIN_API_BASE=https://sessiontwin-ai.base44.app/api/functions   # legacy plane only
export STWIN_ACCESS_TOKEN=…
```

## Install

```bash
cd sessiontwin/mcp
npm install
npm link   # optional: sessiontwin-mcp globally
```

## Claude Desktop / Claude Code (stdio)

```json
{
  "mcpServers": {
    "sessiontwin": {
      "command": "node",
      "args": ["/absolute/path/to/sessiontwin/mcp/bin/sessiontwin-mcp.js"],
      "env": {
        "STWIN_TOKEN": "stwin_…",
        "STWIN_WORKSPACE_ID": "…"
      }
    }
  }
}
```

## Remote HTTP + OAuth (Claude Connectors)

```bash
export MCP_PUBLIC_URL=http://127.0.0.1:8787
export OAUTH_JWT_SECRET="$(openssl rand -base64 32)"   # >= 32 bytes; production refuses shorter. Unset outside production: a random per-process secret.
npm run start:http
```

| Route | Purpose |
|-------|---------|
| `POST /mcp` | Streamable HTTP MCP (Bearer JWT or `stwin_` token) |
| `GET /health` | Liveness |
| `GET /.well-known/oauth-protected-resource` | RFC 9728 metadata |
| `GET /.well-known/oauth-authorization-server` | OAuth AS metadata |
| `GET /oauth-client-metadata.json` | This server's own client document. CIMD is not advertised (`client_id_metadata_document_supported: false`): this server does not fetch client_id URLs, so clients use DCR |
| `GET /.well-known/openai-apps-challenge` | `OPENAI_APPS_CHALLENGE` as `text/plain`; 404 when unset |
| `POST /oauth/register` | Dynamic client registration |
| `GET /oauth/authorize` | Sign-in + consent |
| `POST /oauth/token` | Code + refresh grants |

Production:

```bash
export MCP_PUBLIC_URL=https://mcp.sessiontwin.ai
export OAUTH_JWT_SECRET=$(openssl rand -base64 32)
node bin/sessiontwin-mcp.js --http --port 8787
```

Deploy with Docker / Fly.io — see [docs/SUBMISSION.md](./docs/SUBMISSION.md) and [Claude Connectors submission](https://claude.com/docs/connectors/building/submission).

### OAuth env vars

| Variable | Required | Purpose |
|----------|----------|---------|
| `MCP_PUBLIC_URL` | prod | Public issuer URL (no trailing slash) |
| `OAUTH_JWT_SECRET` | prod | HS256 signing secret |
| `MCP_SUPABASE_ANON_KEY` | prod | The Supabase project's public anon key. Outside production, unset makes `/oauth/authorize` answer 503 `supabase_auth_not_configured` |
| `MCP_SUPABASE_PROVIDER` | prod | The Supabase Auth provider the door redirects to. No default; outside production, unset answers 503 |
| `MCP_SUPABASE_URL` | | Supabase Auth host (default `https://<project ref>.supabase.co`) |
| `MCP_PORT` | | HTTP port (default 8787) |
| `MCP_ALLOWED_ORIGINS` | | Extra allowed `Origin` values for `/mcp` (comma-separated). Default: `https://claude.ai`, `https://www.claude.ai`, `http://localhost`, `http://127.0.0.1`; a request with no `Origin` is allowed, any other gets 403 `origin_not_allowed` |
| `MCP_REDIRECT_URIS` | | Extra OAuth redirect URIs, comma-separated, matched exactly; https only (other entries are ignored). See "Redirect URIs" below |
| `OPENAI_APPS_CHALLENGE` | | The domain-verification token OpenAI issues for app submission, served as `text/plain` at `GET /.well-known/openai-apps-challenge`. Unset, that route answers 404 |
| `MCP_ALLOWED_HOSTS` | | Extra Host header names to admit, beyond `MCP_PUBLIC_URL`'s host and `sessiontwin-mcp.fly.dev` (comma-separated) |
| `STWIN_SUPABASE_REF` / `MORNING_SUPABASE_REF` | | Supabase project ref for the default plane and Auth host (first one set wins) |
| `STWIN_OFFICE_URL` | | Origin of the office the prompts link to (Needs You, the Daily Brief) and `/docs` redirects to. No default: unset, the prompts name the page by its path and say the address is not configured, and `/docs` answers 404 `office_url_not_configured` |

With `NODE_ENV=production`, `--http` refuses to start when any of the four `prod` rows is unset or blank, and names each one — a server that booted without them would answer `/health` 200 and fail every sign-in.

`node bin/ready.mjs` checks this table, `Dockerfile` and `fly.toml` against the code and names every disagreement.

Users authorize through Supabase Auth with the provider named in `MCP_SUPABASE_PROVIDER` (see [docs/OAUTH-DOOR.md](./docs/OAUTH-DOOR.md)); the door takes no password. Claude receives scoped JWTs — not your model API keys.

### What a restart keeps

- **Registered clients: kept.** A `/oauth/register` client_id is the registration itself (name, redirect URIs, auth method), HMAC-signed with a key derived from `OAUTH_JWT_SECRET`, and a `client_secret_post` secret is derived from it. Nothing is stored, so a restart, a deploy, or a second machine with the same secret still knows the client. Changing `OAUTH_JWT_SECRET` forgets every client.
- **Sign-ins: kept, through the refresh token** (2026-11-09). Grants still live in this process's memory (`STORE_SCOPE = "process"`), but the MCP refresh token is the grant sealed with AES-256-GCM under a key derived from `OAUTH_JWT_SECRET`. The Supabase refresh token inside it is encrypted, not readable. After a restart with the same `OAUTH_JWT_SECRET` and `MCP_PUBLIC_URL`, an access token answers 401 `grant_not_found`, the client refreshes, and the refresh opens the sealed token, renews the Supabase session and holds a new grant. A tampered, foreign or expired token, or one presented by another client, is refused `invalid_grant`. If Supabase refuses the sealed session, the user signs in again. Details: `docs/OAUTH-DOOR.md` "What a restart keeps".
- **Authorization codes and sign-ins in progress: lost.** They live 10 and 15 minutes; the user starts that sign-in again.
- **Rate limit:** there is no per-IP rate limit on `/oauth/register`. Registration stores nothing, so a flood no longer evicts clients.

### Redirect URIs

`/oauth/register` and `/oauth/authorize` admit:

- `https://claude.ai/api/mcp/auth_callback`, exactly;
- every URI in `MCP_REDIRECT_URIS`, exactly (https only);
- `http://127.0.0.1` and `http://localhost` on any port and any path (RFC 8252 §7.3). At authorize, a loopback redirect may differ from the one the client registered in its port only.

Other platforms' callbacks are not admitted by default. These candidates come from the 2026-11-08 directory research; each is UNVERIFIED against this server and some come from third-party reports. Add one to `MCP_REDIRECT_URIS` only after you confirm it:

| Platform | Candidate callback | Note |
|----------|--------------------|------|
| ChatGPT | `https://chatgpt.com/connector_platform_oauth_redirect` | UNVERIFIED here. OpenAI's docs say it needs RFC 9207 `iss`, which this server sends |
| ChatGPT | `https://chatgpt.com/connector/oauth/{callback_id}` | UNVERIFIED. Exact match only, so each callback id is its own entry |
| Grok | `https://grok.com/connectors-oauth-exchange-code/` | UNVERIFIED, third-party reports; a conflicting report says `https://grok.com/connectors/oauth/callback` |
| VS Code | `https://vscode.dev/redirect` | UNVERIFIED, third-party sources. Its loopback `http://127.0.0.1:33418/` is already admitted |
| Gemini CLI | loopback `/oauth/callback` | Already admitted as loopback. No Google https callback is known |

## Install in your client (Cursor, VS Code)

One-click install links for the remote server, printed by
`node bin/install-links.mjs` (for `MCP_PUBLIC_URL`/mcp, or
`https://mcp.sessiontwin.ai/mcp` when unset):

- **Cursor:** `cursor://anysphere.cursor-deeplink/mcp/install?name=sessiontwin&config=eyJ1cmwiOiJodHRwczovL21jcC5zZXNzaW9udHdpbi5haS9tY3AifQ%3D%3D`
- **VS Code (GitHub Copilot):** `vscode:mcp/install?%7B%22name%22%3A%22sessiontwin%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fmcp.sessiontwin.ai%2Fmcp%22%7D`

`test/the-install-links-point-at-the-server.test.js` decodes each link and
checks it names that URL. Production is paused (docs/SUBMISSION.md), so both
links install a server that does not answer until it is redeployed: that a
client installs and connects through them is NOT_MEASURED.

## Example prompts (directory)

1. **Overnight review** — `overnight_review` prompt → brief + pending approvals
2. **Approve from phone** — `approve_from_phone` → mission status + approval
3. **Register overnight run** — `register_overnight_run` → one local `morning run`, which registers its own mission; read it back with `sessiontwin_get_mission`

## Local agent flow

```
morning link …
sessiontwin_link_status                            → read-only: confirms the CLI token is linked
morning run "fix tests" --done-when "npm test"   → registers the mission, syncs its steps, closes it with its verdict; prints its mission id
sessiontwin_get_mission { mission_id }             → steps, approvals, verdict
```

One command registers, so one reserved run and one mission. The two MCP calls around it only read; nothing registers from the MCP.

Self-reporting callers — an agent that reports its own work instead of running under `morning` — register with `sessiontwin_start_cli_mission { goal }` → `{ mission_id, claim_token }`, push steps with `sessiontwin_append_steps { mission_id, claim_token, steps }`, and close with `sessiontwin_close_mission { mission_id, claim_token, status, passed }`. Never both for one task: each registration reserves a run, and the one nobody closes stays open.

Cloud missions: `sessiontwin_start_cloud_mission` is not listed on the Supabase plane; run the work locally as above. Approvals are answered in the office, the Brief email or from the phone — `sessiontwin_answer_approval` is not listed there either, and on a base44 base it refuses a CLI token (`cli_token_cannot_answer`).

## Test

```bash
npm test
```

## License

AGPL-3.0-only — see `../LICENSE`, `../NOTICE` and `package.json`.
