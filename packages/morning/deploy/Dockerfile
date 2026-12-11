# syntax=docker/dockerfile:1
#
# A morning worker for a box that stays on.
#
# Build context: the morning/ directory, AFTER `npm ci && npm pack` (or, with a
# stwin source beside it, `npm run pack:release`) has left
# sessiontwin-morning-<version>.tgz there (the same tarball every other install
# uses — stwin travels inside it as a bundled dependency):
#
#     docker build -f deploy/Dockerfile -t morning-worker .
#
# It runs morning's HOSTED mode (`watch --hosted`): headless, no companion,
# no launchd or systemd (Docker supervises), no Keychain, and no link step.
#
# NOTHING SECRET IS IN THIS IMAGE, and nothing here may add one:
#   - the plane credential is a hosted worker token minted in Settings and
#     passed at run time with `-e SESSIONTWIN_WORKER_TOKEN` (copied from the
#     operator's shell, never typed as a value). morning takes it out of its
#     own environment at start, so no participant inherits it, and never
#     writes it anywhere; and the two processes whose initial environment
#     still holds it (tini and morning) are started non-dumpable, so the
#     participant, which runs as this same user, cannot read it from /proc
#     either (see "PID 1 and morning are execute-only" below);
#   - the executor credential (ANTHROPIC_API_KEY, or CLAUDE_CODE_OAUTH_TOKEN)
#     is passed the same way, with `docker run -e …`, never as ENV or ARG;
#   - there is no `connect` step any more: a hosted worker refuses a state
#     directory that holds a Mac's link (exit 2);
#   - deploy/Dockerfile.dockerignore admits the morning tarball and nothing else
#     into the build context, so no ~/.morning, .env or key file can be copied.
# test/an-always-on-worker-carries-no-secret.test.js and
# test/the-container-runs-the-hosted-worker.test.js read this file.
#
# Node is pinned to one major: the worker must run on the Node `morning doctor`
# reports, and a floating tag changes it underneath a running company.
FROM node:22-bookworm-slim

# git: the worker's doctor gate requires it. tini: PID 1 that forwards SIGTERM
# to morning (whose handler releases a held claim) and reaps the participant's
# children.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

# The executor CLI the worker will advertise, PINNED: every build of this
# recipe installs the same Claude Code, so a worker that passed `doctor --hosted`
# is not rebuilt onto a release nobody checked. A floating `latest` would change
# the agent underneath a running company on any rebuild (audit v2, roadmap item 8).
# The default is the npm `stable` and `latest` dist-tag on 2026-10-20. To move
# it, follow "Updating the pinned Claude Code" in deploy/README.md; a one-off
# `--build-arg CLAUDE_CODE_VERSION=<x.y.z>` must also be an exact version.
ARG CLAUDE_CODE_VERSION=2.1.304
# Refuse anything but an exact x.y.z — `latest`, `next`, a range, or an empty
# value (npm reads `@anthropic-ai/claude-code@` as the range `*`, the newest
# release) — before npm runs.
RUN case "${CLAUDE_CODE_VERSION}" in \
      *[!0-9.]* | .* | *. | *..* | *.*.*.* ) ;; \
      *.*.* ) exit 0 ;; \
    esac; \
    echo "CLAUDE_CODE_VERSION must be an exact x.y.z version, not '${CLAUDE_CODE_VERSION}'" >&2; exit 1
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"

COPY sessiontwin-morning-*.tgz /tmp/morning/
RUN npm install -g /tmp/morning/sessiontwin-morning-*.tgz \
 && rm -rf /tmp/morning

# PID 1 AND MORNING ARE EXECUTE-ONLY, so the plane token in their environment
# stays theirs (audit v2 F11, roadmap item 8).
#
# Docker puts SESSIONTWIN_WORKER_TOKEN in the initial environment of PID 1
# (tini) and of morning. morning deletes it from process.env before any child
# exists, but a deleted variable is still in /proc/<pid>/environ, and every
# process of the same user can read that file: measured, a participant read
# the token from its parent's environ. A token file or descriptor would not
# help — that user could read the file too, and the participant IS that user.
#
# Linux makes a process NON-DUMPABLE when it starts from a binary its user may
# execute but not read. A non-dumpable process's /proc entries (environ, mem,
# fd) belong to root, and only a process with CAP_SYS_PTRACE may open them —
# no process here has it. So tini, and a copy of node that runs morning (and,
# through process.execPath, the stwin runtime), are made 0711, owned by root:
# `node` may run them and may not read them. The participant and the
# repository's own commands start from /usr/local/bin/node and /usr/local/bin/claude,
# which are unchanged — a non-dumpable participant would gain nothing and
# could no longer be inspected by its supervisor.
#
# ONE CONDITION THIS RECIPE CANNOT SET: the host's fs.suid_dumpable sysctl
# (global to the kernel, shared by every container). At 0 (the default) or 2
# the rule above holds; at 1 the kernel leaves these processes dumpable and the
# participant can read the token again. `morning doctor --hosted` measures the
# result on the running process ("Plane token in /proc") rather than trusting
# either.
RUN mkdir -p /usr/local/libexec/morning \
 && cp /usr/local/bin/node /usr/local/libexec/morning/node \
 && chmod 0711 /usr/local/libexec/morning/node /usr/bin/tini

ENV MORNING_CREDENTIAL_STORE=file \
    NO_COLOR=1

# The state directory exists in the image, owned by the worker, BEFORE the
# VOLUME below: Docker creates a new volume from the image's directory, owner
# included. Without this line the volume is created root-owned and the worker
# cannot write machine-id or hosted.json — measured on 2026-10-20 with a named
# volume: `doctor --hosted` crashed with EACCES on /home/node/.morning, and
# `watch --hosted` stopped with "could not write /home/node/.morning/hosted.json".
RUN install -d -o node -g node -m 0700 /home/node/.morning

# Never root: the participant runs as this user, and a root participant can
# read and write everything in the container.
USER node
WORKDIR /home/node

# The worker's isolated MORNING_HOME: machine-id (the identity Mission Control
# lists, so a restart is the same machine), hosted.json (workspace and token
# prefix, never the token) and claims. Never a token. Mount a named volume
# here, or every restart is a new machine.
VOLUME ["/home/node/.morning"]

# How docker stops us. Give it time: `docker run --stop-timeout 60`, the same
# 60s the launchd agent (ExitTimeOut) and the systemd unit (TimeoutStopSec) give.
STOPSIGNAL SIGTERM

# The chain that keeps the token's holders non-dumpable, measured in this
# image on 2026-10-20 (deploy/README.md, "Who can read the plane token"):
#   env    the container runtime's own exec of the first program happens with
#          privileges that can read any file, so Linux does NOT mark that
#          program non-dumpable: tini started directly as PID 1 kept a /proc/1/
#          environ that `node` could read, token and all. env, a plain program,
#          re-execs tini as the plain user, and that exec is the one the kernel
#          judges.
#   node   morning.js is started by the execute-only node directly: the
#          `morning` shim on PATH would start it on /usr/local/bin/node, which
#          is readable.
ENTRYPOINT ["/usr/bin/env", "/usr/bin/tini", "--", "/usr/local/libexec/morning/node", "/usr/local/lib/node_modules/@sessiontwin/morning/bin/morning.js"]
# The repository the worker watches is mounted at /work.
CMD ["watch", "--hosted", "--repo", "/work"]
