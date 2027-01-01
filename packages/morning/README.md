# Morning — the SessionTwin worker: runs missions on your machine, graded by stwin's verifier

**Models bill to your Anthropic/Cursor account. SessionTwin records the evidence.** morning is the worker of the SessionTwin Company OS: the office queues missions, and morning runs each one on your machine with your own Claude Code login, under the bundled runtime `stwin`, whose verifier decides whether the work counts. It also runs on its own (`morning demo`).

## Install

**From the built tarball — the only path that works on a machine that has never
seen this monorepo:**

```bash
npm install -g /path/to/sessiontwin-morning-0.1.0.tgz   # or: npm install <path>
morning --version                            # morning 0.1.0 (stwin 0.1.0, node 22.x)
morning demo
```

The runtime it drives (`stwin`) is bundled INSIDE that tarball — the package
carries its own copy and resolves nothing from outside itself. Nothing is
published to any registry. Both are open source: morning under the GNU AGPL v3
(AGPL-3.0-only), the bundled stwin under the Apache License, Version 2.0 (see
`LICENSE` and `NOTICE`).

Build the tarball from this checkout:

```bash
cd morning
npm ci && npm pack        # with the runtime vendored in vendor/, as committed
```

With a `stwin` source checkout beside this one (`../stwin`), use
`npm run pack:release` instead: it re-vendors `stwin` from that source,
reinstalls and packs, and it stops with `stwin source not found` when there is
no `../stwin`. `npm pack` on its own refuses when the vendored copy has drifted
from `../stwin` (`prepack` runs `npm run vendor:check`); with no `../stwin` that
check says the vendored runtime was NOT compared with a source, and packs it as
committed. `test/a-vendored-runtime-that-drifted-is-not-the-runtime.test.js`
fails on the same drift, so a stale artifact cannot be built or shipped quietly
where the source is there to compare.

**From this checkout, for development:**

```bash
cd morning && npm install && npm link
morning demo
```

After changing anything in `../stwin`, re-vendor before trusting a test run:

```bash
npm run vendor:stwin && npm install
```

**Running the tests.** Some test files read two sibling checkouts beside this
one, `../sessiontwin` and `../stwin` — the plane's own rules and the runtime's
source. Where a sibling is missing, those tests fail with a `HARNESS:` error that
names the file and every place it looked; they never pass quietly. With morning
alone (a fresh clone, or CI), declare the absence:

```bash
MORNING_TEST_SIBLINGS=absent npm test
```

The tests that read a sibling then skip, each naming the file it needed, and
every other test runs. A sibling that IS present is still read, and any other
value of the variable is refused (`test/helpers/sibling.mjs`).

## What leaves this machine

**Nothing, until you run `morning link`** (or `morning connect`, whose first call asks the plane for a code).
Unlinked, the CLI makes no outbound call at all — no usage ping, no version check, no crash report, no analytics.
`--help`, `doctor`, `usage` and `report` are silent, and so is a full governed
`demo` run across every process it spawns.

That is a measured property, not a good intention:
`test/an-unlinked-cli-says-nothing-to-anyone.test.js` runs those commands under a
spy that watches `fetch`, `http`/`https`, raw sockets and DNS, and fails if any
of them says anything. It carries a positive control that deliberately links the
CLI to a dead endpoint and requires the spy to catch it — because a broken spy
and a quiet CLI look identical, and only one of them is good news.

**Once you link, mission data goes to Mission Control**: the goal, the repo, the
done-when, the steps and a runtime snapshot. Not your transcript and not your
prompts. Neither this package nor the `stwin` runtime it vendors has an install
hook.

**`MORNING_LEARNINGS=1` sends model prose.** It is off by default: unset, or
any value other than `1`, and morning reads no session for it
(`test/a-session-does-not-become-knowledge-by-default.test.js`). With it set to
`1`, two things happen after a mission:

- **The agent's own words become mission steps.** morning reads the
  assistant's `text` blocks from the mission's transcript (never tool inputs,
  never tool results, never its private reasoning), drops any paragraph that
  quotes a fenced code span, a diff hunk or a credential-shaped line, and posts
  up to 40 of them, each capped at 2000 bytes, to the plane as steps of kind
  `assistant` (`lib/session-learnings.js`, `transcriptProseSteps`;
  `test/an-assistants-own-sentences-become-mission-steps.test.js`). That
  denylist cannot be complete: a paragraph can still carry what the agent read.
- **Typed learnings are extracted.** morning runs `claude` in print mode on
  this machine over the start of the session's output, so that text goes to
  the model under your Claude login. It keeps at most three short typed
  statements, and only those go to the plane.

## What reaches the agent

The agent, the verifier and your repository's own test commands run with an
**allowlist** of morning's environment, not the whole of it — so a key in
your shell that nobody thought to name (`AWS_SECRET_ACCESS_KEY`,
`OPENAI_API_KEY`, a `DATABASE_URL`) is not handed to code an agent may have
written. What passes: what a process needs to run (`PATH`, `HOME`, locale,
temp dir, terminal, proxies and CA bundles, `SSH_AUTH_SOCK`), the executor's
credential and routing (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, and
for Bedrock or Vertex the region, `AWS_PROFILE`, the project and
`GOOGLE_APPLICATION_CREDENTIALS` — not the AWS keys), stwin's own
`STWIN_*` switches, and configuration families (`LC_*`, `XDG_*`, `CLAUDE_*`,
`ANTHROPIC_*`, `GIT_*`, `NODE_*`, `npm_config_*`, toolchain `*_HOME`, `*_ROOT`,
`*_DIR`, `*_PATH`) whose names do not say they hold a secret and whose values
carry none (a URL with a password, an ssh command with one), so the git
identity you set in the environment (`GIT_AUTHOR_*`, `GIT_COMMITTER_*`) reaches
the agent's commits and a `GIT_PAT` or `npm_config__auth` does not.

Git configuration in the environment is an allowlist of its own, by key, not
a search for credentials. A `GIT_CONFIG_COUNT` pair reaches the agent only
when its key is one an agent's git needs — `user.name`, `user.email`, line
endings and file-system keys (`core.autocrlf`, `core.eol`, `core.filemode`,
`core.ignorecase`, …), `init.defaultBranch`, commit, pull, merge, rebase and
push style keys that take no command, and `safe.directory` — and its value
has that key's shape. Everything else is withheld whatever it holds:
`credential.*`, `url.*`, `http.*`, `remote.*`, `core.sshCommand`,
`core.askPass`, editors, pagers, hooks, diff and merge drivers, filters,
aliases, `include.*`. git's own variables follow the same rule:
`GIT_SSH_COMMAND`, `GIT_ASKPASS`, `GIT_EDITOR`, `GIT_DIR` and the rest are
withheld; identity and `GIT_TERMINAL_PROMPT` pass. Your config FILES get
the same allowlist: the agent's git reads none of them — not `~/.gitconfig`,
not `$XDG_CONFIG_HOME/git/config`, not what `GIT_CONFIG_GLOBAL` or
`GIT_CONFIG_SYSTEM` names, not the system file — but a copy morning writes of
their allowlisted entries (so your `user.email` and a system `safe.directory`
still apply, and a repository's own `user.email` still outranks yours). A
credential helper, an extra header, commit signing and a git-lfs filter in
those files are withheld and named like the rest.
Credentials stored in the project's own git configuration (.git/config, includes, submodules) are available to the employee's git and to the employee itself; morning does not filter them.
Keep tokens out of repository config (use a credential helper in your global config, which morning withholds).
Never passed,
whatever lists them: `MORNING_LICENSE`, `GIT_CONFIG_PARAMETERS`, and the
supervisor channel and lease token of whatever launched morning.

Nothing is dropped silently. Every launch of an agent prints the names it
withheld — names only, never a value — and `morning doctor` shows them in its
`Agent environment` row. The git configuration a mission's agent did not get
is on that mission's receipt too, by name. To give the agent one of them, knowingly, list it:

```bash
export MORNING_PASS_ENV="DATABASE_URL DOCKER_HOST"   # comma- or space-separated
```

## Link Mission Control (sessiontwin.ai)

**Which worker, by where your office runs.**

- **Hosted (sessiontwin.ai):** install the worker from the **Connect download**
  in your office's **Settings** (Connect this machine → Install). That download
  carries a `plane.json` naming its plane (and its office), so `morning connect`
  below needs no flag and nothing needs setting.
- **Self-hosted** (your own plane, e.g. `npm run selfhost` in the sessiontwin
  repository): name your plane once, `morning connect --api <functions URL>`,
  with your plane's functions URL.

Either way there is no token to copy. Link this Mac with a code you approve:

1. In Terminal on the Mac that will do the work:

```bash
morning connect
```

   It prints an approval address on the product site, ending
   `/settings?pair=`, and the code itself, and opens the browser when it can
   (`--no-browser` only prints). The address does not carry the code: the plane
   no longer hands out a link with the code filled in, and the page never fills
   it from the URL (SEC-12). The code expires; if it does, run `morning connect`
   again.
2. Open that address signed in as the workspace **owner**, type the code
   Terminal shows into the page, check the machine name it names, and approve.
3. Leave `morning connect` running until it says `✓ Linked to workspace …`. The
   credential arrives on this Mac only then, and the next line names the
   credential store it went to. Nothing is handed over before that line.

`morning connect` does not need a terminal: in a pipe, a script or CI it
prints the code and the link to the redirected output anyway, with a warning
that they are written there. `--no-tty` is still accepted and no longer
needed. The credential itself is never printed, terminal or not.

**Which plane.** morning has no default plane. It talks to the plane this
machine is linked to (`~/.morning/cloud.json`, written by `connect` and
`link`); before the first link, to the one you name: `morning connect --api
<functions URL>`, or `MORNING_SUPABASE_REF=<project-ref>` (giving
`https://<project-ref>.supabase.co/functions/v1`), or `MORNING_API_BASE=<functions
URL>`. A distribution can name its plane in a `plane.json` beside
`package.json` (`{"api_base": "<functions URL>"}`), written by whoever builds
that distribution, so the plane lives in that build's configuration and not in
this source; it is never read in hosted mode. With none of these,
`connect`, `link` and `companion` refuse and name both ways in: the Connect
download for a hosted office, `morning connect --api <functions URL>` (or the
two settings) for a self-hosted one. Office addresses
morning prints (billing, Settings, a mission's page) are the office of that
plane: the one recorded with the link (`connect` takes it from its approval
page, the companion's `/connect` from the same approval page (`/pair` was
removed in SEC-05), `link` from
`MORNING_OFFICE_URL` or `plane.json`), else `MORNING_OFFICE_URL`, else the
`office_url` a distribution's `plane.json` names beside that same plane. With
none, morning prints no address: `upgrade` refuses and names
`MORNING_OFFICE_URL`, and the mission line says which plane's office to open.

**A Mac linked before 2026-10-24.** No link recorded its office then, so
`cloud.json` names the plane alone. After upgrading, such a Mac knows its office
only if the worker it upgraded to carries a `plane.json` that names
`office_url` for that plane (the SessionTwin Connect download does once the
office build that writes it is deployed; until then it does not). Otherwise
`morning upgrade` refuses with `no office is known for the plane …`, and the
line after a mission names the plane instead of the dashboard. Run
`morning upgrade` once from a worker whose `plane.json` names the office for
that same plane: it records that office in `cloud.json` (`office_url`), so the
link keeps it after that worker is replaced. It never records
`MORNING_OFFICE_URL` and never replaces an office already recorded.
`morning connect` again also records the office with the link (a watch
started by launchd reads no shell profile). For one shell,
`MORNING_OFFICE_URL=<your office>` is enough.

The classic path, `morning link --token stwin_… --workspace <id>`, is for a
plane that can mint a CLI token from its Settings page. The live sessiontwin.ai
plane cannot: it serves no `create_cli_token` action and Settings does not render
the button, so on it `morning connect` is the only way in.

Then run overnight:

```bash
cd your-repo
morning doctor
morning run "fix the failing tests" --done-when "npm test"
```

Progress appears on the dashboard. Work never leaves your machine for inference.

## Always-on worker (Company OS Start → claim)

Keep a linked machine online so `/os` Hire/Start is claimed without typing `morning run`:

```bash
cd your-repo
morning watch                 # loop (Ctrl+C to stop)
# or install a launchd agent (macOS) — the ONE installer that carries the posture:
STWIN_ALLOW_SAME_UID_PARTICIPANT=1 STWIN_PARTICIPANT_SAME_UID=1 \
  morning watch install --repo "$(pwd)"
```

`morning watch install` renders the plist itself (label `ai.sessiontwin.morning.watch.<repoLockKey>`)
and forwards the operator's credential-store and same-uid posture into the agent's environment.
An agent installed without that posture claims real missions and abandons every one on the
ledger-key EACCES (see `test/an-installed-worker-keeps-the-posture-that-works.test.js`).
Do not use ad-hoc plist scripts.

Connections in Company OS shows **Worker online** when `morning watch` heartbeats (Environment `last_seen_at`).

## Company clock (do not run `npm run tick`)

When `morning watch` is on shift and linked, it POSTs the plane's workspace heartbeat — the same request the plane operator's own heartbeat script sends:

```http
POST {API}/workspace
Authorization: Bearer stsa_…
{"action":"advance","workspace_id":"<this tenant>"}
```

No `mission_id`. That is this-tenant heartbeat, not a second scheduler and not `npm run tick`.

**F0 must still set:**

| What | Where |
|---|---|
| Workspace id | `morning connect` (classic plane: `morning link --token stwin_… --workspace <id>`) |
| API base | optional `--api` on link, or `SESSIONTWIN_API_BASE` |
| Machine token | `SESSIONTWIN_SERVICE_TOKEN=stsa_…` — operator-only: no product page or workspace action mints one; the only mint is `sessiontwin/supabase/scripts/cutover-morning.mjs`, run by the operator with the plane's service-role env. Scopes must include both `workspace:read` and `mission:enqueue` |

If those are missing, `morning doctor` / `morning tick` say **BLOCKED-ON-OPS**. They never say the company is ticking. `morning tick` drives one advance and prints what actually happened (`last_tick_at` is the only witness).

## Parallel live fleet (2 streams)

```bash
morning fleet --streams-file streams.json --failover claude-code --concurrency 2
# CI / no credits: omit --failover (defaults to script) or pass --demo
```

`stwin fleet run --failover claude-code` is the same path without cloud sync.

## Commands

| Command | Purpose |
|---|---|
| `morning demo` | 60s scripted proof, no API key |
| `morning run "…"` | Supervise Claude Code until verified |
| `morning fleet --streams-file <path>` | Parallel streams under one parent mission (scripted workers unless `--failover claude-code`) |
| `morning fleet status` | Parent + per-stream fleet status |
| `morning fleet report` | Fleet morning rollup |
| `morning report` | Morning report + hunks to review |
| `morning connect` | Link this Mac with a code the owner approves (no token to paste) |
| `morning link` | Classic link with a pasted CLI token, for a plane that can mint one |
| `morning unlink` | Clear cloud credentials |
| `morning watch` | Claim Company OS Start missions (POSTs workspace `advance` while on shift) |
| `morning tick` | Drive one workspace `advance` (no `mission_id`); unlinked = BLOCKED-ON-OPS |
| `morning doctor` | Check node / git / claude / code graph / company clock |
| `morning usage` | Free runs left |

Free: 3 runs a month (counted when a run starts, whatever its verdict) · Pro: unlimited · $29/mo (license or sessiontwin billing). The verifier runs the project's own tests, so a verdict is only as honest as those tests (see `KNOWN-LIMITS.md` at the root of the SessionTwin repository).

## License

GNU Affero General Public License, version 3 only (AGPL-3.0-only) — see
`LICENSE`, and `NOTICE` for the copyright holder. The bundled `stwin` runtime
(`vendor/`) keeps its own licence, the Apache License, Version 2.0.
