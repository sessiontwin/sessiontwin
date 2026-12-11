# Security

`morning` is a local CLI. Almost everything it can do wrong, it does wrong on
your own machine — so this policy is about credentials, about what it spawns,
and about the runtime it carries inside itself.

The zero-telemetry property is stated in the README under "What leaves this
machine" and measured by
`test/an-unlinked-cli-says-nothing-to-anyone.test.js`. A claim about silence
with nothing watching it is worth nothing, which is why that test carries a
positive control that fails loudly if the instrument breaks.

## Reporting

**security@sessiontwin.ai**

Send a reproduction. A sequence of commands that makes this CLI do something its
documents say it cannot do is a complete report. Say so in the subject line if it
touches credentials, the verifier allowlist, or the vendored runtime.

## What you can expect

The same commitments the runtime makes, because a wrapper that promises less
than what it wraps is a hole:

- **Acknowledgment within 72 hours.**
- **Coordinated disclosure, 90 days.** If we need longer we will say why, in
  writing, before day 60. If we go silent, publish.
- **Fix SLAs by severity**, judged by what the defect lets someone do:
  - *Credential or command escape* (a token readable by something that should
    not have it, a verifier command executing that the operator never
    allowlisted, the vendored runtime bypassed): **7 days**.
  - *Integrity degradation* (a lock that does not hold, a refusal that does not
    reach a stream, evidence written where another user can edit it): **30
    days**.
  - *Everything else*: **90 days**, honestly triaged.

## The surface, named

- **Credentials.** Tokens live in the macOS keychain by default and in a
  `0600` file otherwise (`MORNING_CREDENTIAL_STORE=file|keychain`,
  `lib/credential-store.js`). `~/.morning/cloud.json` is written `0600` through a
  temp-then-rename. Findings that a same-uid process can read them are the
  documented boundary, not a vulnerability — see the note below.
- **The verifier allowlist.** A mission arriving over the network may only name a
  command from this machine's own vocabulary, plus whatever a human typed into
  the `0600` allowlist with `morning allow`. Nothing free-form off the wire is
  ever executed. A path that gets a network-supplied string executed IS a
  finding, and a serious one.
- **The vendored runtime.** This package ships `stwin` as a tarball under
  `vendor/`. **A defect in `stwin` is a defect in `morning` until it is
  re-vendored**, and the staleness test in
  `test/a-vendored-runtime-that-drifted-is-not-the-runtime.test.js` exists
  because `npm install morning` would otherwise hand a stranger an older runtime
  than the one this repo's tests prove. Report `stwin` findings against `stwin`;
  a `morning` release shipping a known-bad tarball is a `morning` finding.
- **Where credentials are sent.** morning has no default plane: a token goes
  only to the plane this machine's link names, or that `MORNING_API_BASE` /
  `MORNING_SUPABASE_REF` / a build's `plane.json` names (`lib/plane.js`), and a
  hosted worker's only to the plane in its own environment. A path that sends a
  credential to a plane nobody configured is a finding.
- **What the cloud plane does with linked data** is out of scope here — report it
  against `sessiontwin`.

## Scope notes

- **Same-uid is not a boundary and is never described as one.** Anything running
  as you can read your keychain items once unlocked, your `0600` files, and
  `~/.stwin/`. That is a property of the operating system, not a defect here.
  What IS a finding: a path that widens those permissions, writes a secret
  somewhere else, or logs one.
- The model provider is out of scope. So is your git host.
- A crash is not automatically a vulnerability — but a crash that leaves a lock
  held, a lease unreleased, or a mission in a state no verdict can be written
  for, is an integrity finding and we want it.

## Known and open

Findings we have and have not closed, written where the next person looks.

- **What the agent's environment filter still lets through** (audit v2 M8,
  third verifier round, 2026-10-21; `lib/stwin.js`). Closed and guarded this
  round: a token in a git key's URL, any `extraHeader`, an ssh command that
  carries a password (`sshpass`, `plink -pw`, a password flag), percent-encoded
  userinfo, and family names or values that carry a secret
  (`test/a-credential-in-a-git-key-or-an-ssh-command-never-reaches-the-agent.test.js`).
  `core.askPass` is dropped too (it now reads as a secret name, `ask_Pass`),
  like a credential helper. Still passed, not yet handled: `include.path` (a
  config FILE git reads, which may itself hold a credential); an scp-style remote with a colon in its user
  (`user:pw@host:path`); a credential with no shape and no
  name in an ordinary family value (`MORNING_FOO=<bare token>`). The close's
  masker reads `gitlabPat` as a secret name in an object key or argv flag, but
  not `gitlabPat=<secret>` inside free text.

  Fourth verifier round (same day), closed and guarded
  (`test/a-credential-past-the-first-at-or-before-a-qualifier-stays-out.test.js`):
  userinfo with a raw `@` (the agent got `ssh://me@corp:<pw>@host`, and the
  launch line and `morning doctor` printed the token of
  `url.https://me@corp:<tok>@host/.insteadOf`); a URL password containing `/`;
  `PASS`, `PAT` and `PWD` before a qualifier (`MORNING_DB_PASS_PROD`,
  `GIT_PASS_2`, `MORNING_GH_PAT2`) in the env filter; and in the close's
  masker, a secret word before a qualifier (`DB_PASS_PROD`, `GIT_PASS_2`,
  `secretValue`), `SSHPASS=<secret>`, and `{ label: "DB_PASSWORD", value }`.
  Changed in passing: `MORNING_BYPASS*` and `MORNING_COMPASS*` now reach the
  agent (they were withheld because the name ended in `PASS`). Still open:
  the masker's qualifiers are a closed list (index, environment, age,
  `value`), so `DB_PASS_EU=<secret>` in a close still crosses — the env
  filter withholds the same name, since there any `_` ends the word; and the
  masker still reads a URL password only to its first `/`, so
  `https://user:<pw/with/slash>@host` in free text crosses the close (the
  env filter drops it).

- **Git configuration reaches the agent by allowlist** (audit v2 M8, fifth
  round, 2026-10-21; CTO decision; `lib/stwin.js` `GIT_CONFIG_ALLOWED`,
  `GIT_ENV_ALLOWED`). The denylist above lost a race each round, so it is
  gone for git: a `GIT_CONFIG_COUNT` pair passes only when its key is on a
  short list (identity, line endings, `init.defaultBranch`, commit/pull/merge
  /rebase/push style keys that take no command, `safe.directory`) and its
  value has that key's shape, and git's own `GIT_*` variables follow the same
  list. Withheld names (never values) are printed on launch, shown by `morning
  doctor`, and recorded on the receipt as `observed.agent_git_config_withheld`.
  Closed by it and guarded
  (`test/git-configuration-reaches-the-agent-by-allowlist.test.js`): every
  input the earlier rounds used, plus `core.sshCommand=expect … send <pw>`,
  `credential.helper=store` and a helper with no `password=`, `include.path`
  and `includeIf`, and `GIT_SSH_COMMAND` whatever it holds.

  Sixth round (verifier, 2026-10-21): the config FILES were left open above
  with a stated reason ("withholding GIT_CONFIG_GLOBAL changes no exposure"),
  and the reason was measured false — a CI file named only by
  `GIT_CONFIG_GLOBAL` carried `credential.helper = "!f(){ echo password=…;
  }; f"` to the agent with an empty withheld list, and
  `$XDG_CONFIG_HOME/git/config` carried an `http.extraheader`, a route this
  note did not name. Closed now, by the same allowlist: every stwin child's
  git reads exactly one operator file, a copy morning writes (a private
  temporary directory, removed when morning exits normally — a killed morning
  leaves it, holding only allowlisted entries) of the allowlisted system
  and global entries git itself lists in that repository (`git config --list
  --show-scope --includes`, so `include.path` and `includeIf` are followed),
  with `GIT_CONFIG_NOSYSTEM=1`. Every route — the system file,
  `GIT_CONFIG_SYSTEM`, `GIT_CONFIG_GLOBAL`, `~/.gitconfig`,
  `$XDG_CONFIG_HOME/git/config`, an included file — is withheld key by key and
  named on the receipt; a file git cannot list hands the agent none of them,
  and says so. `SSH_ASKPASS`, `SSH_ASKPASS_REQUIRE`, `EDITOR`, `VISUAL` and
  `PAGER` are now on the receipt's list too, not only the launch line.
  Guarded by `test/an-operator-config-file-reaches-the-agent-only-through-the-allowlist.test.js`.
  What it costs, said: commit signing, a credential helper and git-lfs's
  filter configured in their files no longer reach the agent's git (each is
  named as withheld); in an LFS repository the agent's git runs no git-lfs
  filter (not measured: what that does to the agent's commits there). The planner (`lib/claude-print.js`, no tools) reads
  no operator config file at all. Not closed by this: the agent runs as the
  same user and can READ those files from disk; this governs what its git is
  configured with, not what it can open.

  The close's masker, sixth round: the fifth round's fix for `sshpass
  -Password: -p <secret>` was one more regex spelling, and `-P Password: -v -p
  <secret>`, `-P Password: -e -p`, and a password that starts with `-` still
  crossed (base c8c1d38 leaked the same). sshpass's options are now read as
  its getopt reads them (`+f:d:p:P:heVv`, clustered flags included) in the
  free-text and argv rows alike, and a run of one-letter flags after a
  password's name is no longer taken for the value
  (`test/sshpass-options-are-read-as-sshpass-reads-them.test.js`). A password
  handed to sshpass any other way — `$(cat file)` expanded by a shell, an
  alias, a wrapper script — has no shape the masker knows.

  The close's masker, seventh round: a shell line continuation between
  sshpass's flags (`sshpass -P Password: \` then a newline, then `-p <secret>`)
  hid the password from the sshpass row, which stopped at the newline. A
  backslash-newline is now read as the shell reads it — blank between words,
  a join inside one
  (`test/an-sshpass-password-after-a-line-continuation-is-masked.test.js`).

  Still open: a `GIT_*` variable outside git 2.43's vocabulary and its
  prefixes is judged by the family rule, so a variable a later git adds under
  a new prefix passes until the list learns it. `MORNING_PASSKEY` (PASS followed by a letter) still reaches the
  agent, the same class as `DB_PASS_EU`.

- **Repository-scope git configuration is not filtered** (audit v2 M8, CTO
  decision, 2026-10-21).
  Credentials stored in the project's own git configuration (.git/config, includes, submodules) are available to the employee's git and to the employee itself; morning does not filter them.
  Keep tokens out of repository config (use a credential helper in your global config, which morning withholds).

  What that covers: the repository's `.git/config` and `.git/config.worktree`,
  any file they include (`include.path`, `includeIf`, whatever its
  condition), a submodule's own config under `.git/modules/`, `.gitmodules`,
  and any repository nested in the work tree. What `actions/checkout`
  persists by default (an `http.<url>.extraheader` holding the token) and what
  a token clone leaves in `remote.origin.url` therefore reach the agent. Run
  `actions/checkout` with `persist-credentials: false`, and take a token out
  of a remote URL with `git remote set-url origin https://github.com/o/r.git`.
  The launch line, `morning doctor` and the receipt name what morning
  withholds from your own config files and environment; they name no
  repository-scope key and claim nothing about one.

  Why it is not filtered: two rounds tried to override those keys for the
  agent's git at command scope and to name each one on the launch line and
  the receipt. The verifier found those names claiming a protection that did
  not hold under realistic inputs — a `transport::address` remote URL, a
  symlinked `.git`, an extra-header key whose URL differs only in case, `ext::`
  with `protocol.ext.allow` — and the agent runs as the same OS user and can
  read those files anyway. A claim that is false some of the time is worse
  than none, so that machinery is removed and the exposure is stated instead
  (`test/repository-git-config-is-disclosed-not-claimed.test.js`).

- **The vendored pre-tool hook stops governing when the agent's cwd is a
  subdirectory** (audit v2 M8, found by the verifier on 2026-10-21; a `stwin`
  defect, so a `morning` finding while this tarball ships). `morning` refuses a
  launch whose hook config names another tree (`ensureHooks`,
  `test/hooks-installed-for-another-tree-never-govern-a-mission.test.js`). At
  run time the hook decides alone: `node_modules/stwin/hooks/pre-tool.mjs`
  takes the tree from the `cwd` Claude Code reports (`repoRoot` in
  `hooks/lib.mjs`). When that differs from the tree the hooks were installed
  for, the hook prints `{}` and exits 0, which lets the tool call through
  without a check. That fail-open is deliberate. A Bash tool that has run
  `cd sub` reports `<repo>/sub`, which is a different string from the
  installed tree. The verifier measured this under an EXECUTING mission: with
  cwd `<repo>/sub`, `curl … | sh` returned `{}` with exit 0, and at the repo
  root the same command was queued with exit 2. Not re-measured since. The fix
  belongs in `stwin`: a cwd *inside* the governed tree is that tree. Then the
  tarball needs re-vendoring. `morning` must not edit the vendored hook in
  place.
