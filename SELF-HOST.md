# Run your own Company OS

**Who this is for:** someone with a computer, Node, Docker and Claude Code, who
wants the SessionTwin Company OS — the office, the control plane and the worker
— running on their own machine, with their own Claude subscription, and nothing
hosted by anyone else.

**What you can do after reading it:** start the office, the control plane and
the worker on this machine, sign in as the founder, connect the worker, hire an
employee, give it a mission, and see the verdict in the office; then stop it,
or wipe it and start over.

**What to expect, honestly.**

- **Platform: Linux-tested.** Every run recorded on this page was on Linux.
  macOS: NOT_MEASURED. Windows: not supported.
- **About 11 steps**, after the prerequisites below: `npm install`, install the
  worker's dependencies, `npm run selfhost`, sign in, connect the worker,
  approve it, register the repository, hire, give a mission, start the worker,
  read the verdict. No time is promised: the first `npm run selfhost` downloads
  the Docker images (about 4 GB of disk), and how long that takes depends on
  your network.
- **Docker is required.** There is no path without it.
- **A stranger walking this page from start to verdict: NOT_MEASURED.** The
  path closed on a maintainer's Linux machine ([What was proven](#what-was-proven-and-how));
  no one outside has yet gone from a fresh machine to a verdict with it.

---

## What you need

| | why | check |
|---|---|---|
| **Node 22+** (with npm) | the office and the command itself | `node --version` |
| **Docker**, running | the control plane is a local Supabase stack, which runs in Docker | `docker info` |
| **Claude Code**, signed in (`claude auth login`) | your employees *are* Claude Code, running on this machine on your subscription | `claude auth status` |
| **git** | missions run in a git checkout of your repository | `git --version` |
| **the worker, `morning`** | it runs the missions; it is `packages/morning` in this repository — see [Get the worker](#get-the-worker) | `morning --help` |
| about **4 GB of disk** | the Docker images (Postgres alone is ~1.7 GB) | |

The command checks each of the rows that have a check, before it starts
anything, and stops with the missing piece named (exit code 3) if one is
absent: Node's version, npm, git, Docker and that its daemon answers, that
`claude --version` runs, that `morning --help` runs (on PATH, or from
`packages/morning` in this checkout), and that Claude Code is signed in.

The sign-in check runs `claude auth status --json`, which reads local state and
runs no model. If it says `loggedIn: false`, the command stops (exit 3) and
names the fix, `claude auth login`. If its output cannot be read, the command
goes on and prints `claude sign-in: NOT checked`; then check it yourself with
`claude auth status`. The command does **not** check how much disk is free:

```
npm run selfhost -- --preflight-only     # check this machine, start nothing
```

## One-command quickstart

Run a single command to check prerequisites, clone the repository (into `~/.sessiontwin/app` if you are not already in a checkout), install dependencies, start the local Supabase stack and office, create the founder account, pair the local `morning` worker on loopback, and run a bundled demo mission to a first verified receipt:

```bash
curl -fsSL https://raw.githubusercontent.com/sessiontwin/sessiontwin/main/install.sh | sh
```

<!-- npx sessiontwin: re-enable once the `sessiontwin` package is published to npm. -->

If Claude Code is not signed in yet and you want to verify the local office, control plane, worker link, and hash-chained, tamper-evident (not tamper-proof) receipt ledger first, pass `--demo`. That runs the bundled scripted demo participant (`packages/morning/demo/participant.js`, `cli://script`) instead of Claude Code:

```bash
curl -fsSL https://raw.githubusercontent.com/sessiontwin/sessiontwin/main/install.sh | sh -s -- --demo
```

From an existing checkout, the same one-command quickstart is:

```bash
npm run selfhost:quickstart
# or with the bundled scripted demo participant:
npm run selfhost:quickstart -- --demo
```

Auto-pairing runs **only** against loopback URLs (`127.0.0.1` / `localhost` / `::1`). To skip the bundled demo mission and only start the office + pair the worker, add `--no-demo-mission`.

## Start it (manual path)

From a checkout of this repository:

```
npm install
npm ci --prefix packages/morning    # the worker's dependencies (Get the worker)
npm run selfhost
```

The first run downloads the Docker images and takes several minutes; later runs
take well under a minute. To choose the founder's email (the default is
`founder@example.com`):

```
npm run selfhost -- --founder-email you@yourcompany.com
```

When it finishes it prints what to do next. In short:

1. **Open the office** at <http://localhost:8787/login>. Tick the Terms
   checkbox (sign-in does not continue without it), choose *Use password
   instead*, and sign in with the founder email. The password is in
   `.selfhost/founder-password` (readable only by you). If the page then asks
   you to agree to the Terms, press **Agree and continue**.
   The first sign-in lands on a setup page (`/onboarding/setup`, "Connect")
   that offers a macOS helper download, even when the page is running on Linux.
   You do not need that helper here: skip it and open <http://localhost:8787/os>,
   then continue with the terminal steps below.
2. **Connect the worker.** The worker is `morning`, `packages/morning` in this
   repository; it runs the missions on this machine. If it is not on your PATH,
   use the alias from [Get the worker](#get-the-worker). In a git checkout of
   the repository your employees will work on:

   ```
   morning connect --api http://127.0.0.1:54321/functions/v1
   ```

   `morning connect` does not need a terminal. Run outside one (a script, CI,
   or output redirected to a file), it prints the code and the link to that
   redirected output anyway, and warns that they are written there — so treat
   that output as you would the terminal: anyone who can read it can see the
   code. (`--no-tty` is still accepted, and no longer needed.) The credential
   itself is never printed; it arrives only after you approve the code.

   It prints a code and a link to the office. Open the link, type the code it
   printed into the page (the link does not fill it in), press **Check code**,
   then **Approve this machine**. The worker is now linked to *your* local
   plane, not to any hosted one.
3. **Register the repository.** In the office, open **Setup** and, under
   *Repositories*, register it by `owner/name`: the owner and name at the end of
   that checkout's `origin` URL (`git remote get-url origin`; for
   `https://github.com/acme/ledger.git` it is `acme/ledger`). The office refuses
   a hire on a repository it has not registered ("Not hired — repository not
   registered for this workspace"), and the worker claims only missions
   registered under its own checkout's `owner/name` — from a checkout whose
   `origin` names another, `morning watch` says "nothing to claim" and exits 0.
4. **Hire and assign.** Hire an employee in the office. The hire dialog offers
   18 departments: 19 roles to choose from in 17 of them, and Social, which
   hires its one role directly (the list is `DEPARTMENT_IDENTITY` in
   `supabase/functions/_shared/os-brief-edge.ts`). The plane maps the role to
   one of the role files in morning's `employees/agents/`, or records that it
   has none (`supabase/functions/_shared/roster-map.ts`); the dialog does not
   offer the other role files. Give the employee a mission on that repository:
   open the employee in **Chat** (from **People**, click the employee), write
   the mission in the *Instruct …* field, choose how it will be known to be
   done under *How will we know it is done?* (for example *The repo's own tests
   pass*), and press **Send**. The thread then says the mission is queued for
   Claude Code on this machine. Then start the worker:

   ```
   STWIN_ALLOW_SAME_UID_PARTICIPANT=1 STWIN_PARTICIPANT_SAME_UID=1 morning watch
   ```

   It claims the mission, runs it with Claude Code, has an independent verifier
   check the result, and reports the verdict and its evidence to the office.

   **Those two variables are a decision, not boilerplate.** Without them the
   runtime refuses to start the employee unless it can run as a separate,
   isolated OS user — and an isolated employee cannot write to the mission's
   ledger, so it cannot do governed work at all (the runtime says so in its own
   refusal). Setting them chooses the posture that works: Claude Code runs as
   *you*. Read [Security, in plain words](#security-in-plain-words) first.

## What happens when you run it

`npm run selfhost` (`bin/selfhost.mjs`) does these in order, and checks each
before the next. If a check fails it stops and says which, and whatever already
started keeps running until you run `npm run selfhost:down`.

1. **Preflight** — Node, npm, git, Docker and its daemon, Claude Code and its
   sign-in, the worker.
2. **A generated Supabase project in `.selfhost/project/`.** Its `config.toml` is
   written from this repository's `supabase/` tree; the migrations are linked,
   the edge functions are copied. Your checkout's own files are not edited.
3. **`supabase start`** (the Supabase CLI through `npx`, pinned to the version
   this was tested with). This starts Postgres, Auth, the REST API, Storage, the
   API gateway and the edge runtime in Docker. The dashboard (Studio), Realtime
   and the mail catcher are not started — the office does not use them.
   Right after the start it reads the published ports with `docker ps`. If any
   is on all interfaces (`0.0.0.0` or `[::]`), or `docker ps` fails, it stops
   the stack (the data is kept) and exits 3, unless you passed `--allow-lan`
   ([Security, in plain words](#security-in-plain-words)).
4. **Every migration applied.** It reads the database's own migration table and
   checks it lists exactly the files in `supabase/migrations/`.
5. **The edge functions answer.** `/functions/v1/health` must report a reachable
   database.
6. **The founder account.** Created through the Auth admin API. Then it checks
   that nobody else can create an account: it tries a public sign-up and stops if
   that succeeds. The founder's first sign-in opens their company.
7. **The office** (the React app, served by vite) pointed at the local stack.
   It must answer `/login`. The office is started with
   `SESSIONTWIN_SELFHOST_OFFICE=1`. With that set, its dev server never puts a service credential
   into a browser: `/__local_live` is not served, even if your shell exports
   `SESSIONTWIN_LOCAL_LIVE=1`. A signed-out `/os` goes to `/login`, as it does
   in the hosted build. "Continue with Google" appears only when this plane's
   Auth says Google is enabled. `npm run selfhost` does not configure Google,
   so the button does not appear here.

### Where everything lives

| what | where |
|---|---|
| the office | <http://localhost:8787> |
| the control plane (API, Auth, functions) | <http://127.0.0.1:54321> |
| the database | `postgresql://postgres:postgres@127.0.0.1:54322/postgres` (local only) |
| the founder password, generated secrets, logs, the generated project | `.selfhost/` (git-ignored) |
| the Docker containers and volumes | names ending in `_sessiontwin-selfhost` |

`npm run selfhost:status` shows what is running and whether it answers.

## Stop, start again, reset

```
npm run selfhost:down     # stop the office and the stack; your company's data is kept
npm run selfhost          # start again — same company, same founder, same password
npm run selfhost:reset    # stop everything, delete the database volume and .selfhost/
```

`down` stops only the office process the command started (by the process id it
recorded) and the containers of this project. It does not touch other Docker
containers or other Supabase projects on your machine.

## If something goes wrong

| what you see | what it means | what to do |
|---|---|---|
| `✗ docker — Docker is installed but its daemon is not answering` | Docker Desktop / dockerd is not running | start it, run again |
| `` `supabase start` failed … Docker could not pull an image from the default registry, public.ecr.aws `` | the default image registry is blocked or rate-limited here | `SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io npm run selfhost` |
| `` … could not pull an image from docker.io (SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io was set) `` | Docker Hub refused too (for example `429 Too Many Requests`) | the mirror path below |
| `the edge functions could not boot: the runtime could not download https://esm.sh/…` | the Docker containers cannot reach esm.sh (a proxy, a firewall, no network) | `npm run selfhost -- --vendor-deps` (below) |
| `` `supabase start` could not use port 54322: something else on this machine already holds it `` | another program (or another Supabase project) uses that port | `npm run selfhost -- --db-port 55322` (or `--api-port` for 54321); the office's 8787 is fixed |

**The mirror path, when public.ecr.aws and Docker Hub both refuse.** This is
what got a non-root stranger through on 2026-10-29 (Linux, Docker Engine
29.9.1, Supabase CLI 2.122.0), when public.ecr.aws answered "Data limit
exceeded" and Docker Hub answered `429 Too Many Requests`. `mirror.gcr.io` is
Google's cache of Docker Hub. Two images had to be pulled under their upstream
names and given the name the CLI asks for, first:

```sh
docker pull mirror.gcr.io/library/kong:2.8.1
docker tag mirror.gcr.io/library/kong:2.8.1 mirror.gcr.io/supabase/kong:2.8.1
docker pull mirror.gcr.io/postgrest/postgrest:v16.5
docker tag mirror.gcr.io/postgrest/postgrest:v16.5 mirror.gcr.io/supabase/postgrest:v16.5
SUPABASE_INTERNAL_IMAGE_REGISTRY=mirror.gcr.io npm run selfhost
```

The tags are the ones that CLI version pinned that day; another CLI version can
pin others. Whether these images are byte-identical to Supabase's own copies on
public.ecr.aws is **UNVERIFIED**: nobody compared their digests. Compare them
yourself (`docker image inspect`) if that matters to you.

**`--vendor-deps`.** The edge functions import `supabase-js` from esm.sh, exactly
as they do when deployed. If your containers cannot reach esm.sh, this flag
installs the same pinned version from npm on your machine, bundles it into one
file, and points the functions at that file. The bundle is built from the same
npm package but is not byte-for-byte what esm.sh serves.

## Get the worker

`morning` is `packages/morning` in this repository, licensed like the office
(AGPL-3.0-only). `npm run selfhost` does not install its dependencies: that is
the one piece you set up yourself. From this checkout, no `npm link` needed:

```
npm ci --prefix packages/morning
node packages/morning/bin/morning.js --help    # exit 0, and the first line names morning
alias morning="node $PWD/packages/morning/bin/morning.js"   # so `morning …` below works from any directory
```

The preflight finds the worker there by itself and runs
`node packages/morning/bin/morning.js --help` (`SESSIONTWIN_MORNING_DIR` names
another place). The alias lasts for this shell; add it to your shell's profile
to keep it.

Measured 2026-11-08 on Linux, as root, with npm's cache already filled: the
three lines above exit 0, `morning --help` through the alias exit 0 from
another directory, and `npm run selfhost -- --preflight-only` then named only
Docker as missing. As a non-root user, and on a fresh machine with an empty npm
cache: NOT_MEASURED.

**`npm link` instead.** It puts `morning` on your PATH, but for a non-root user
on Linux it usually stops with `EACCES` (exit 243, measured 2026-10-25), because
npm's global folder belongs to root. If you want it anyway, give npm a folder
of your own first:

```
npm config set prefix ~/.npm-global
export PATH="$HOME/.npm-global/bin:$PATH"     # add this line to your shell's profile too
cd packages/morning && npm ci && npm link
```

## Security, in plain words

**This runs AI agents on your machine, as you, with your Claude subscription.**
Read this before you connect the worker to a repository you care about.

What is true:

- **Nothing is hosted by anyone else.** The office, the control plane and the
  database run on this machine. The office and the worker are pointed at
  `localhost` / `127.0.0.1`; the command refuses to start if any address it
  hands them is not this machine. The one outside service a mission uses is the
  one Claude Code itself calls: Anthropic's model API, under your login. (The
  first run also downloads Docker images and npm packages.)
- **No one can create an account by themselves.** Public sign-up is off, and the
  command proves it on every start by trying it. The founder account is created
  by the command; anyone else gets in only through an invite the user sends. The founder's password is
  generated, stored only in `.selfhost/founder-password` (mode 0600), and never
  printed.
- **The worker needs your approval.** `morning connect` gets a credential only
  after you approve its code in the office, signed in as the founder.
- **The check at a mission's end runs apart from the employee.** A verifier
  process runs the check the mission names (for example your repository's
  tests, with the test files guarded against edits) and the verdict records
  what it checked. The office labels such a PASS *worker-attested*: it was
  checked on your machine, not re-run by anyone else. It is built so that an
  employee cannot mark its own work done, but the check runs the employee's own
  tests, and known ways to forge a PASS are open: read
  [`KNOWN-LIMITS.md`](KNOWN-LIMITS.md) before you trust a verdict. By design,
  a check the verifier cannot read by construction (a runner or command form
  it does not read, a skip whose own option or decorator is conditional or
  that is called in a test body, every base test skipped, no recorded base
  commit) grades INCONCLUSIVE even when the work is honest; that page lists
  every case under "INCONCLUSIVE by design", and what is still OPEN.

What is **not** isolated:

- **The employee runs as your user account** (that is what
  `STWIN_ALLOW_SAME_UID_PARTICIPANT=1` chooses). Claude Code, started by the
  worker, can read any file your user can by its absolute path — not only the
  repository it was given. The runtime scrubs secrets from its environment and
  keeps its own keys in 0700 directories, but it is not a container or a sandbox. Do not run it on a machine holding
  secrets you would not hand to a capable assistant with your login.
- **It can use the network** the way Claude Code can.
- **Model usage is billed to your Claude subscription** (or API key), not to
  SessionTwin. The office shows a run's spend as *not measured* when the
  subscription reports no dollar figure.
- **The local plane uses Supabase's well-known development keys and the database
  password `postgres`.** That is acceptable only while nothing but this machine
  can reach it. **On Docker's default settings it is reachable from your
  network:** the Supabase CLI has no bind-address option, and Docker publishes
  the API (54321) and the database (54322) on all interfaces (`0.0.0.0`) —
  measured on the proof run below. `npm run selfhost` checks the bindings on
  every start, right after `supabase start`. If a port is on all interfaces it
  prints a ⚠ naming the ports, stops the stack (the data is kept) and exits 3.
  It does the same when `docker ps` fails, because then the bindings are
  unknown. To accept other machines on your network reaching the stack, run
  `npm run selfhost -- --allow-lan`: it prints the ⚠ and goes on. The ports
  are open for the few seconds between `supabase start` and that check; the
  Supabase CLI cannot be told to bind 127.0.0.1 before it starts. This
  refusal against a real Docker stack: NOT_MEASURED (it is tested with the
  `docker ps` output as input). To keep the ports on this machine, add this to Docker's
  `daemon.json` (Docker Desktop: Settings → Docker Engine), restart Docker, then
  run `npm run selfhost:down` and `npm run selfhost`, so that the stack's network
  is made again with it:

  ```json
  "default-network-opts": { "bridge": { "com.docker.network.bridge.host_binding_ipv4": "127.0.0.1" } }
  ```

  `"ip": "127.0.0.1"` alone is not enough: it covers only Docker's default
  bridge, and the Supabase CLI puts its containers on a network of its own.
  Measured 2026-10-29 on Linux (Docker Engine 29.9.1): with `"ip"` alone the ⚠
  stayed and `docker ps` showed `0.0.0.0:54322`; with the line above the command
  printed `✓ every published port is bound to this machine's loopback only` and
  `docker ps` showed `127.0.0.1:54322`. Docker Desktop was not run. Or make sure
  a firewall blocks those ports. The office (vite) listens on `localhost` only.
- This setup is for one person on one machine. It is not a production
  deployment.

## What was proven, and how

On 2026-10-24, on one Linux machine, after `npm run selfhost:reset` (an empty
database and no `.selfhost/`):

- `npm run selfhost -- --vendor-deps --db-port 55322` started the stack, applied
  all 109 migrations (the database's table and the files compared as sets),
  served the 8 edge functions, created the founder, proved public sign-up closed
  (GoTrue answered `422 signup_disabled`), opened their company and started the
  office. It also printed the ⚠ that ports 54321 and 55322 were published on
  `0.0.0.0` — that machine runs Docker on its default settings.
- `node scripts/selfhost/prove-e2e.mjs --repo <checkout> --morning <morning>/bin/morning.js`
  then, against that plane: signed the founder in through the office's `/login`
  form (Chromium); registered a repository — a fresh copy of the fictional
  Tallymoth sample company, with a failing test written from its support ticket
  T-1042 (the late fee starts a day early); ran
  `morning connect --api http://127.0.0.1:54321/functions/v1` and approved the
  code on the office's approval page; hired *Noa* with
  `roster_slug: backend-engineer`; started a mission with the bar
  `{"verifier": "repo-tests"}`; and ran `morning watch --once` with the real
  `claude` CLI (same-UID, with the two variables above). Claude Code
  (claude-sonnet-5-5, session `b3f9dd99`) changed `<` to `<=` in
  `app/src/dueDates.js` in 20 seconds and committed it; the verifier passed it
  (the tests green, no test file changed); the worker printed
  `Office: http://localhost:8787/os?view=mission&id=cbfe8ee8-…`; and the verdict
  was read three ways — the `verdicts` table with `psql` (passed, bound), the
  plane's `mission_detail` (PASS, from the verdict row), and the office's
  mission page. All 22 checks of the script held (exit 0).

The screenshots of that run (the office's mission page showing PASS, and the
verdict evidence it shows) are not included in this repository.

The same path also closed twice earlier that day, before the final changes
(mission `5abba715`). One run is one run: these show the path can close, not
how often it does.

What that machine needed, and a machine with ordinary internet access should
not: its Docker containers could not reach esm.sh, so `--vendor-deps` was used
(without it, `up` stopped at step 5 with the refusal in the table above); the
default image registry's downloads were refused by its proxy, so images came
from Docker Hub (`SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io`); and a
long-lived outbound connection happened to hold local port 54322, so the
database ran on 55322. macOS has not been run (NOT_MEASURED); Windows is not
supported.

### Not done yet

- **A stranger's walk from a fresh machine to a verdict: NOT_MEASURED.** The
  proof above is a maintainer's run. macOS: NOT_MEASURED. Windows: not supported.
- **The worker is not published to npm.** It is `packages/morning` in this
  repository; [Get the worker](#get-the-worker) installs its dependencies from
  this checkout.
- **The ports refusal works after the start, not before it.** The API and the
  database are open on `0.0.0.0` for the seconds between `supabase start` and
  the refusal. The refusal itself has not been run against a real Docker stack
  (NOT_MEASURED).
- **The signed-out case of the sign-in check** was tested with a stand-in
  `claude` that prints `{"loggedIn": false}`; what a real signed-out Claude Code
  prints is UNVERIFIED.
- **Billing, GitHub sign-in, Gmail, social posting and push notifications** need
  keys this command does not set up. What those parts of the office do without
  them was not tested in this run.
- **The background clock.** The migrations create the pg_cron jobs
  (`sessiontwin-advance-all` every 5 minutes, and two nightly ones), and they are
  active on the local database. Whether `advance` succeeds when they fire on the
  local plane (production gives them a Vault-held token) was not checked.
- **The mission page's header read "UNASSIGNED"** on the proof run although the
  mission was started with Noa's `agent_id` and the page links to Noa further
  down. The office's `deptLabel` (`src/lib/os-presentation.js`) returns
  "Unassigned" when there is no department id; that this is where the header's
  word comes from is UNVERIFIED. Not fixed.
- **The machine image registry and esm.sh workarounds** above were needed on the
  proof machine; a run on a machine with ordinary internet access has not been
  done.

### Fixed since the last version of this list

- **Worker messages that named the hosted product.** With a loopback plane,
  `morning`'s upgrade link, `morning link`'s token hint and `morning doctor`'s
  fix name the local office (`http://127.0.0.1:8787/settings`). Test:
  `packages/morning/test/an-office-address-is-the-office-this-machine-is-linked-to.test.js`,
  "a loopback (npm run selfhost) office: upgrade, link and doctor's fix name it,
  and no hosted one".
- **Ports on `0.0.0.0` only warned.** `up` now refuses them without
  `--allow-lan`. Tests: `test/a-self-hosted-plane-is-loopback-or-it-is-not-started.test.js`,
  "ports on 0.0.0.0 stop `up` unless --allow-lan…" and "bin/selfhost.mjs takes
  --allow-lan and stops the stack…".
- **The Claude sign-in was not checked.** Preflight now checks it. Tests:
  `test/a-self-hosted-office-refuses-what-the-machine-lacks.test.js`, "claude
  installed but signed out…" and "a sign-in that cannot be read is said to be
  NOT checked…".
- **The worker hints led with `npm link`** (EACCES, exit 243, for a non-root
  user). They now lead with `npm ci --prefix packages/morning`. Tests: same
  file, "no morning on PATH and no morning checkout…" and "unit: the next
  steps, without a worker in the checkout, lead with the no-link path".
