# A morning worker that stays on

**Status: UNVERIFIED.** This image has not been built or run on the machine
where it was written (2026-10-07). Building it downloads a base image and
installs npm packages, and neither step was taken there. The hosted-mode image
was never built or run on the machine where this recipe was moved to hosted
mode either (2026-10-12; no Docker there), so every step below is a recipe and
not a measurement. What *is* checked is the recipe:
`test/an-always-on-worker-carries-no-secret.test.js` refuses a Dockerfile that
holds a credential, runs as root, or does not pin a Node major, and
`test/the-container-runs-the-hosted-worker.test.js` refuses a recipe that does
not run the hosted worker, or that names a flag or variable morning does not
read.

**What was run, 2026-10-20 (audit v2, M8):** an image built from this recipe
with two substitutions, because that machine's proxy refused Debian's
mirrors — the full `node:22-bookworm` base (which already has git and
ca-certificates) in place of `-slim` plus `apt-get`, and tini from its GitHub
release (v0.19.0). Everything after that line was this file. It built,
installed Claude Code 2.1.304 from the pin, passed step 3's doctor against a
stub plane with a named `morning-state` volume (exit 0, no ✗ row, with the
same-uid opt-in from step 3), and stayed up as the worker of step 4. The slim base,
its `apt-get` line and a real plane were not run, so the status stays
UNVERIFIED.

**Who this is for:** an operator with a Linux box (or any host that runs Docker)
that does not sleep, who wants a worker on shift when every Mac is closed, or
who has no Mac at all.

**What you can do at the end:** a container that claims your company's missions
as a hosted machine, restarts when it dies, and is the same machine after a
restart.

There are two supported shapes. Pick one:

| shape | when | how |
|---|---|---|
| systemd user unit | Linux, morning installed with npm | `morning watch install --systemd --repo <path>` |
| container | any always-on host with Docker | this directory |

The container runs morning's hosted mode, `morning watch --hosted`: headless,
no companion, no launchd or systemd (Docker is the supervisor), no Keychain,
and no link step. Its plane credential comes from the environment and is never
written to disk.

## 1. Build

From the `morning/` directory:

```sh
npm ci && npm pack                   # leaves sessiontwin-morning-<version>.tgz here
docker build -f deploy/Dockerfile -t morning-worker .
```

`npm pack` packs the runtime vendored in `vendor/`, as committed, so it works in
a fresh clone of this repository alone. With a `stwin` source checkout beside
this one (`../stwin`), `npm run pack:release` re-vendors from that source
first; without one it stops with `stwin source not found`. Either leaves the
same file name, which is the one `deploy/Dockerfile` copies.

The image installs one pinned Claude Code: the `ARG CLAUDE_CODE_VERSION`
default in `deploy/Dockerfile`. The build refuses anything but an exact
`x.y.z` there, so `latest`, `next`, a range or an empty value stops the build
before npm runs. A one-off `--build-arg CLAUDE_CODE_VERSION=<x.y.z>` overrides
it for one build; to move the pin for everyone, see
[Updating the pinned Claude Code](#updating-the-pinned-claude-code).

## 2. Mint a hosted worker token

As the workspace owner, in your own browser, mint a hosted worker token in
Settings. Copy it once: the plane puts the token in its reply once and keeps
only a digest and a twelve-character prefix. It starts `stsa_`.

On sessiontwin main as of 2026-10-12 (682f675) the plane mints this token
through the owner's `workspace` action `mint_hosted_worker_token`, which only a
signed-in owner can call, and no Settings screen offers that door yet
(`src/lib/team-and-workers.js` says so). Until one does, this step is not
self-serve.

Put the token in your shell's environment, for example with
`read -rs SESSIONTWIN_WORKER_TOKEN && export SESSIONTWIN_WORKER_TOKEN`, and
pass it at run time as `-e SESSIONTWIN_WORKER_TOKEN \`. With no `=value`,
Docker copies it from your shell, so the token is never typed on a command
line or kept in your shell history. (It is still visible to anyone who can run
`docker inspect` on the container, and to every `docker exec` you start in it,
as every container environment is.) morning takes it out of its own
environment at start, so no mission's participant inherits it.

### Who can read the plane token

Deleting a variable does not remove it from a process's initial environment:
`/proc/<pid>/environ` keeps it for the life of the process, and every process
of the same user may read that file. Docker puts the token in the initial
environment of PID 1 (tini) and of morning, and the participant runs as the
same user (`node`). Measured on Linux on 2026-10-20 (audit v2, F11): a child
of a morning process read the token from its parent's environ. A token file or
a descriptor would not close that, because the same user can read the file.

The image closes it with a kernel rule instead. A process started from a
binary its user may execute but not read is **non-dumpable**: its `/proc`
entries belong to root, and no process of the same user can open its environ,
memory or descriptors. So tini and a copy of node that runs morning (and,
through it, the stwin runtime) are installed execute-only (`0711`, owned by
root), and the ENTRYPOINT starts them through `env`: the container runtime's
own first exec can read any file, so the kernel does not judge that one, and
tini started directly kept a readable `/proc/1/environ`. The participant and
the repository's commands run on the ordinary `/usr/local/bin/node`.

Measured in this image on 2026-10-20 (built from this recipe on the full
`node:22-bookworm` base, because the machine's proxy refused Debian's
mirrors; tini from its GitHub release), with a token in the environment and a
process of the `node` user reading every `/proc/<pid>/environ`:

| process | the recipe at d8a9f9b (tini started directly, morning through its shim) | this recipe |
|---|---|---|
| PID 1, tini | readable, holds the token | `Permission denied` |
| morning | readable, holds the token | `Permission denied` |
| a child of morning reading its parent | reads the token | `Permission denied` |

**One condition the image cannot set:** the host kernel's `fs.suid_dumpable`
sysctl, which every container shares. The rule above holds at `0` (the usual
default) and at `2`; at `1` the kernel leaves an execute-only program dumpable
and the participant can read the token again. Check it on the host with
`sysctl fs.suid_dumpable`. You do not have to trust either the recipe or the
sysctl: `morning doctor --hosted` (step 3) has a row, **Plane token in
/proc**, that reads the owner of the running process's own
`/proc/self/environ` — root's only when the process is non-dumpable — and is
✓ only then. ⚠ means the participant can read the token on this host, and says
why. The table above was measured with `fs.suid_dumpable=0`; `1` and `2`
were reasoned from the kernel source, not measured.

**Where the token is sent.** Only to the plane pinned in the worker's own
environment: `MORNING_API_BASE` if you pass it, else the plane
`MORNING_SUPABASE_REF` names. There is no default plane: with neither set the
worker refuses to start (exit 2, `no_plane`) and sends nothing anywhere.
The worker takes that address once, when it starts, before it reads any file
or starts any child, and a later change to its environment does not move it.
A hosted worker also reads no `sessiontwin-service.env`: that file fills a
launchd worker's environment, and in the state volume the participant can
write it. Until the second review of 2026-10-21 a hosted worker read it, and a
`MORNING_API_BASE` planted there moved the address on the next tick. The worker's state
volume is a different matter: it is the `node` user's, and so is the
participant, so the participant can rewrite `hosted.json`. Until 2026-10-21 the
worker took the plane's address from that file on every call, and a participant
that rewrote it received the token on the next one (audit v2 M8, attack A2).
Now `hosted.json`'s `api_base` is only a record of which plane confirmed the
workspace. A record that names any other plane is refused, nothing is sent to
the plane it names, and the worker says so instead of reporting. `morning doctor
--hosted` has a row for this, **Plane address**. It names the plane the token
goes to and is ⚠ when `hosted.json` named another one. The participant can
still corrupt or delete the volume's records, which stops the worker; it cannot
point the token anywhere.

What is still true: `docker inspect`, `docker exec` and root on the host see
the token, as they see every container's environment. A hosted worker started
any other way than this image (`MORNING_HOSTED=1 morning watch` on a plain
Linux host) has a readable environ again, and the participant can read the
token there. The kernel rule was measured on this machine's kernel only.

The worker's state lives in a named volume, never in the image:

```sh
docker volume create morning-state
```

That volume is the worker's own MORNING_HOME. It holds `machine-id`,
`hosted.json` (the workspace, the plane address and the token's prefix, never
the token) and the claims. Give each worker its own volume. A volume that once
held a `connect` link (a `cloud.json`) is refused with exit 2, because a
hosted worker there would share that link: use a fresh volume.

## 3. Ask doctor before you leave it alone

The executor credential is passed the same way. `-e ANTHROPIC_API_KEY` with no
`=value` copies it from your shell; Bedrock or Vertex (`-e CLAUDE_CODE_USE_BEDROCK=1`
or `-e CLAUDE_CODE_USE_VERTEX=1` plus that provider's own credentials) is the
other default. A hosted worker does not run on a consumer Claude subscription
token (`CLAUDE_CODE_OAUTH_TOKEN`, from `claude setup-token`) unless you also pass
`-e MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN=1`; it then prints a notice that
consumer plan limits assume ordinary, individual usage, which an always-on worker
may not be. Without that flag the token is ignored and the worker says so. Name the plane
too: add `-e MORNING_API_BASE \` with that plane's functions URL in your shell
(or `-e MORNING_SUPABASE_REF \` with its project ref). There is no default
plane, and a worker started without one refuses by name.

```sh
docker run --rm \
  -e SESSIONTWIN_WORKER_TOKEN \
  -e MORNING_API_BASE \
  -e ANTHROPIC_API_KEY \
  -v morning-state:/home/node/.morning \
  -v /srv/your-repo:/work \
  morning-worker doctor --hosted --repo /work
```

Read three rows first. `Plane credential` names the token by its prefix only.
`Hosted bootstrap` asks the plane which workspace the token belongs to and
records the answer in `hosted.json`. `Executor credential` says which
credential is present, by name; its value is not read.

Then read the `Executor start · cli://claude-code` row. It runs the same probe
the worker runs before every claim (`claude --version`, then
`claude auth status`). **Whether `claude auth status` accepts an
`ANTHROPIC_API_KEY` alone has not been measured.** If that row is ✗, the worker
will refuse Claude Code missions before claiming them, so no mission loses a
claim to it, but nothing gets done either. Fix the credential until the row
is ✓.

The `Participant isolation` row will tell you that the participant runs as the
container's own user. Inside a container that is the only user there is. If you
accept that, say so explicitly at run time with
`-e STWIN_ALLOW_SAME_UID_PARTICIPANT=1 -e STWIN_PARTICIPANT_SAME_UID=1`. The
image does not set these for you.

`Plane token in /proc` says whether the participant can read the plane token
from the worker's own `/proc` entries (see
[Who can read the plane token](#who-can-read-the-plane-token)). It is ✓ only
when it measured that it cannot.
`Plane address` names the one plane the token is sent to, and where that came
from (`MORNING_API_BASE` or `MORNING_SUPABASE_REF`; ✗ when neither is set). It is ⚠ when `hosted.json` named a
different plane: the record was refused, and the token was not sent there. If
you did not change `MORNING_API_BASE`, something in the container wrote the
state volume. These two rows cover the two routes to the token this recipe
closes. Neither row covers `docker inspect`, `docker exec` or root on the host.

`Agent environment` names every variable of the container's environment that
the agent will **not** be given — names only, never a value. The agent gets an
allowlist, not morning's whole environment (see "What reaches the agent" in
the top-level README). A variable you pass with `-e` that a repository's tests
or the agent need — a `DATABASE_URL`, `DOCKER_HOST`, the AWS keys of Claude
Code on Bedrock — reaches it only when you also pass
`-e MORNING_PASS_ENV=NAME1,NAME2`. The same names are printed in the worker's
log at every launch of an agent.

## 4. Put it on shift

```sh
docker run -d --name morning-worker \
  --restart unless-stopped \
  --stop-timeout 60 \
  -e SESSIONTWIN_WORKER_TOKEN \
  -e MORNING_API_BASE \
  -e ANTHROPIC_API_KEY \
  -v morning-state:/home/node/.morning \
  -v /srv/your-repo:/work \
  morning-worker
```

The image's default command is `watch --hosted --repo /work`. Only if you
deliberately run it on a subscription token, add `-e CLAUDE_CODE_OAUTH_TOKEN \`
together with `-e MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN=1 \` (see above).
`-e MORNING_API_BASE \` copies that plane's functions URL from your shell (or
pass `-e MORNING_SUPABASE_REF \` instead): the worker has no default plane.

- `--restart unless-stopped` matches the launchd agent's `KeepAlive` and the
  systemd unit's `Restart=always`.
- A restart is the same machine. `machine-id` lives in the `morning-state`
  volume, so Mission Control keeps one hosted worker, not a new one per
  restart. A new volume is a new machine.
- `--stop-timeout 60` gives the worker the same 60 seconds to hand back a held
  claim on `docker stop` that launchd (`ExitTimeOut`) and systemd
  (`TimeoutStopSec`) give it. Docker's default is 10.
- A token the plane refuses twice stops the worker with exit 78. Docker will
  restart it, and a restart with the same token inside ten minutes stops at
  once without asking the plane. Mint a new hosted worker token, revoke the
  old one, and run the container again with the new token in your shell.
- The repository at `/work` is written to: missions put `contract.json`,
  `stwin.policy.json`, `.claude/settings.json` and `.stwin/` there.

### If git says "detected dubious ownership"

The worker runs as `node` (uid 1000 in this base image). A repository mounted
at `/work` that a different host user owns makes git refuse it:
`fatal: detected dubious ownership in repository at '/work'`. Every mission in
that repository then fails at its first git command. Two remedies, pick one:

- Give the checkout to uid 1000 on the host: `sudo chown -R 1000:1000 /srv/your-repo`.
- Or tell git, for this container only, that `/work` is safe. Add these to
  both `docker run` commands above (`doctor` and the worker):

  ```sh
  -e GIT_CONFIG_COUNT=1 \
  -e GIT_CONFIG_KEY_0=safe.directory \
  -e GIT_CONFIG_VALUE_0=/work \
  ```

  `git config --global --add safe.directory /work` inside the container
  writes `/home/node/.gitconfig`, which is in the container's own writable
  layer and not in the `morning-state` volume. `docker restart` and
  `docker stop` / `docker start` keep that layer, so the setting survives
  them; recreating the container (`docker rm` and `docker run` again, as an
  image upgrade does) loses it, and the `doctor` command above runs with
  `--rm`, so it never has it. (That is Docker's documented container
  lifecycle; no container was run to check it.) The environment form above is
  part of the `docker run` command, so every container made from it carries
  it.

How far the second remedy was checked: on the machine this was written on
(git 2.50.1, with git's `GIT_TEST_ASSUME_DIFFERENT_OWNER=1` standing in for a
foreign owner), git refused the repository without these variables and
accepted it with them. It has not been run inside this image, which ships
Debian bookworm's git. `morning doctor`'s `git` row checks only that git is on
PATH, not that it accepts `/work`, so ask git itself, with the same `-v` and
`-e` flags you will run the worker with:

```sh
docker run --rm --entrypoint git \
  -v /srv/your-repo:/work \
  morning-worker -C /work status
```

A branch line means git accepts the repository; `dubious ownership` means it does not.

Logs: `docker logs -f morning-worker`. Off shift: `docker stop morning-worker`.

## Updating the pinned Claude Code

The worker runs the Claude Code version pinned in `deploy/Dockerfile`, and
nothing else, until someone moves the pin. To move it:

1. Find the release you want and when it was published:
   `npm view @anthropic-ai/claude-code dist-tags` and
   `npm view @anthropic-ai/claude-code time --json`. Read that release's
   changelog before you move.
2. Change the one line `ARG CLAUDE_CODE_VERSION=<x.y.z>` in `deploy/Dockerfile`
   to that exact version, and the date in the comment above it. An exact
   `x.y.z` only: the build refuses anything else.
3. Rebuild (`docker build -f deploy/Dockerfile -t morning-worker .`) and check
   what the image holds:
   `docker run --rm --entrypoint claude morning-worker --version`.
4. Run the `doctor --hosted` command from step 3 with the new image. The
   `Executor start · cli://claude-code` row must be ✓ before you replace the
   running worker with `docker stop`, `docker rm` and the `docker run -d` from
   step 4.
5. Commit the one-line change, so the next build makes the same image.

To go back, set the line to the version before and rebuild.

## What this does not do

- It does not keep a secret in the image. If you need one there, the recipe is
  wrong, not the rule.
- It does not choose an executor credential for you, or confirm that one works.
  `morning doctor --hosted` does that, and only that row counts.
- It does not mint the plane token. The owner does, and only the owner can.
- It has not been run. Read this file's status line again before you trust it.
