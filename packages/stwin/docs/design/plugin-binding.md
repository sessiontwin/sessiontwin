# Plugin binding: design record

**Status: a design record, since partly built and partly superseded.**
Written 2026-10-19 against HEAD `b122971` (open-source plan, task W1.1b); when
it was written nothing here had been built and no enforcement file was edited
to write it. Re-read against the code on 2026-12-18 (hook gap 6 of
2026-10-24, "a design record contradicts the code"): the plugin directory of §5
exists (`plugin/`), §4's choke point exists (`RUNTIME_PROTECTED_HOME_PATHS` and
`protectedAbsoluteRoots` in `hooks/lib.mjs`), and §3's decision was
**superseded** by the code: duplicate registrations are resolved by a runtime
claim (`claimCall`), the protocol §3 rejected. Where this record and the code
disagree, the code and its guards are the statement of behaviour; each
superseded passage below says so where it stands. W2.12 implements it, and only after
founder decision D10. W1.2(d) holds the red tests it implies. Every claim is
labelled as one of three kinds:

- **measured**: run in this session.
- **read**: read from the code, not executed.
- **vendor**: taken from Claude Code's public documentation, fetched
  2026-10-19 (`https://code.claude.com/docs/en/hooks`,
  `https://code.claude.com/docs/en/plugins-reference`,
  `https://code.claude.com/docs/en/plugins/loading`). The local CLI is
  `2.1.303 (Claude Code)`, measured. Vendor behaviour is not re-tested here.

**Placeholders.** `<repo>` is the root of a repository stwin governs, which is
not this checkout. `<home>` is the user's home directory.

**Reader.** The W2.12 implementer, working on a branch where `hooks/` is open
for editing under D10, and the founder deciding D10.

**After reading, the reader can:**
- write the W1.2(d) red tests and the W2.12 change without re-deciding any of
  the four questions below;
- approve or refuse the plugin-root choice (§4) as one decision.

---

## 0. What exists today

In project mode, `stwin hooks install` works in three steps:

1. It copies `HOOK_FILES` (`src/hooks.js:17`) into `<repo>/.stwin/hooks/`.
2. It writes a `config.json` beside them, holding `stwin`, `repo`,
   `installedAt` and `runtime_user` (`src/hooks.js:459-466`).
3. It routes every tool through `claudeSettings` (`src/hooks.js:214`). The
   command it routes is `"node" "$CLAUDE_PROJECT_DIR/.stwin/hooks/<name>"`
   (`src/hooks.js:215`).

The hook then works out which repository it governs from three sources. Each
is read from a different place:

| question | answered by | read from |
|---|---|---|
| which tree is this tool call in? | `repoRoot` (`hooks/lib.mjs:14`) | `input.cwd`, then `STWIN_REPO`, then `process.cwd()` |
| which tree were these scripts installed for? | `hookInstallRepo` (`hooks/lib.mjs:3643`) | `config.json` beside the script (`HERE`) |
| which `stwin` binary should be run? | `stwinCommand` (`hooks/lib.mjs:3871`) | `<repo>/.stwin/hooks/config.json`, by repo |
| which runtime user? | `configuredRuntimeUser` (`hooks/lib.mjs:3941`) | `config.json` beside the script (`HERE`) |

At launch, `governed()` (`src/participant.js:1736`) checks three things:
- the settings route `<repo>/.stwin/hooks/<script>` by path (`referencesHook`,
  `src/participant.js:2343`);
- those files exist;
- their bytes equal this build's `hooks/` for every name in `HOOK_VERIFIED`
  (`src/participant.js:2297`).

A plugin breaks every row of that table. Its scripts sit in
`${CLAUDE_PLUGIN_ROOT}`. For a marketplace install, that is
`<home>/.claude/plugins/cache/<marketplace>/<plugin>/<version>/`, one directory per
version (vendor). So `HERE` holds no `config.json`, and `hookInstallRepo()`
returns nothing. The caller reads that as "cannot tell", not as "mismatch",
and carries on (read: `hookInstallRepo()` at `hooks/pre-tool.mjs:89-96`).
Nothing on disk names the governed tree.

## 1. The two cases that must stay separate

**(a) Not governed.** The repository has no binding record and no ledger,
meaning neither `<repo>/.stwin/hooks/config.json` nor `<repo>/.stwin/events.jsonl`
exists.
- The hook exits 0, printing nothing or `{}`.
- This is a documented no-op, not a failure.
- A per-user plugin runs in every project the user opens, so this is the
  common case, and it must stay silent.

**(b) Governed, and something went wrong.** The binding record or the ledger
exists, and then the stdin is invalid, `lib.mjs` fails to import or throws, or
the binding is unreadable. The hook must fail closed with exit 2 (W1.2 (a)-(c),
W2.1).

**Why `.stwin/` alone cannot mark (b).** A fresh clone of this repository
already has a `.stwin/` directory, because `.stwin/selfcheck-baseline.json` is
tracked (measured, `git ls-files .stwin`). If (b) keyed on `.stwin/`, every
tool call in a fresh clone of stwin would be blocked. The two markers chosen
instead are both in `RUNTIME_PROTECTED_PATHS` (`hooks/lib.mjs:3247`):
- `<repo>/.stwin/hooks/config.json`, written only by a human-run install;
- `<repo>/.stwin/events.jsonl`, written only by the runtime. Today's hook already
  uses it as the evidence of a live mission (read, `hooks/pre-tool.mjs:213-219`).

**Correction to the plan.** The plan places case (a) at `pre-tool.mjs:89-95`.
That is the wrong-repository branch. The existing "nothing to govern"
pass-through is at `hooks/pre-tool.mjs:213-219`, plus the no-spec branch at
`hooks/pre-tool.mjs:147-148`. The wrong-repository branch is exactly the one
whose meaning changes in plugin mode (§2).

**The (a)/(b) decision cannot depend on stdin.** Today an invalid stdin prints
`invalid JSON on stdin` and exits 0 (`hooks/pre-tool.mjs:19-21`). The tree is
worked out only afterwards, by `repoRoot(input)` at `hooks/pre-tool.mjs:24`, so
on that path the hook never learns which tree it is in. If the
binding is read from stdin, an invalid stdin cannot be told apart from case
(a). §2 binds from the environment instead.

## 2. Question 1: repo binding

**Decision.** The plugin hook binds to the tree named by `CLAUDE_PROJECT_DIR`
(realpath). It reads the binding record from that tree's
`<repo>/.stwin/hooks/config.json`, the file `configPath` names
(`hooks/lib.mjs:3867`). It never reads a `config.json` beside itself.

**Why `CLAUDE_PROJECT_DIR`.** Vendor documentation says plugin hook processes
receive `CLAUDE_PROJECT_DIR`, "the project root where the session started". It
comes from the environment, not from stdin, so the hook can decide (a) or (b)
before it parses anything. `input.cwd` is "current working directory when the
hook is invoked" (vendor). It is a property of the tool call, not of the
governed tree.

**Why reuse `<repo>/.stwin/hooks/config.json`.** The file sits under
`<repo>/.stwin/hooks/`, which `RUNTIME_PROTECTED_PATHS` already covers on both
the file-tool side and the command side. The command side is
`PROTECTED_IN_A_COMMAND` (`hooks/lib.mjs:3290`). Adding a new binding file elsewhere
would need a new protected entry. Reusing this one needs none.

**What the record gains.** The record keeps `stwin`, `repo` and `runtime_user`,
and gains two fields:

```json
{
  "stwin": "/abs/path/to/stwin",
  "repo": "/abs/realpath/of/repo",
  "runtime_user": "operator",
  "mode": "plugin",
  "pluginDigests": { "lib.mjs": "<sha256>", "pre-tool.mjs": "<sha256>", "post-tool.mjs": "<sha256>" }
}
```

- An absent `mode` means `"project"`. Every install written before W2.12 has no
  `mode`.
- `pluginDigests` is written by the installer from the `hooks/` of the runtime
  it installs. That is the same reference `governed()` compares against.

**The order the plugin entry script follows:**

1. **Find the root.** `root = realpath(CLAUDE_PROJECT_DIR)`.
   - If the variable is unset, use `process.cwd()`. In that case, the presence
     of either marker under it is (b), because the hook cannot prove which
     tree it is in.
2. **Check for case (a).** If neither marker exists under `root`:
   - drain stdin, print `{}`, exit 0;
   - do not import `lib.mjs`.
3. **Read the binding.** Read `configPath(root)`.
   - Missing or unparseable while `events.jsonl` exists: (b), exit 2.
   - `repo` must match `root` under `sameTree` (`hooks/pre-tool.mjs:82`), or
     exit 2. In project mode the mismatch branch prints a warning and fails
     open. In plugin mode the root comes from the vendor, not from a copied
     file, so a mismatch means the record is foreign, and the hook refuses.
4. **Verify the plugin files.** Compare the plugin's own
   `lib.mjs`/`pre-tool.mjs`/`post-tool.mjs` against `pluginDigests` (§4).
   - On a mismatch, exit 2.
5. **Import and run.** Import `lib.mjs` dynamically inside `try`. An import or
   evaluation failure exits 2.
6. **Parse stdin.** An invalid stdin exits 2.
7. **Hand over.** Run today's logic with `repo = root`. The functions that read
   `HERE` take `root` instead: `hookInstallRepo` and `configuredRuntimeUser`.

**What the hook entries look like.** They are exec form, so a path with spaces
stays one argument (vendor: "a command hook runs as exec form when `args` is
set"). Each sets `onFailure: "block"`. Vendor documentation says that turns
"can't start", an exit code other than 0 or 2, a timeout, or invalid output
into what exit 2 does on that event. It needs Claude Code v2.1.295 or later.

```json
{
  "description": "stwin: propose every tool call as an effect, in repositories bound to stwin",
  "hooks": {
    "PreToolUse":  [{ "matcher": ".*", "hooks": [{ "type": "command", "command": "node",
      "args": ["${CLAUDE_PLUGIN_ROOT}/hooks/pre-tool.mjs"], "timeout": 30, "onFailure": "block" }] }],
    "PostToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": "node",
      "args": ["${CLAUDE_PLUGIN_ROOT}/hooks/post-tool.mjs"], "timeout": 30, "onFailure": "block" }] }]
  }
}
```

**`onFailure` and the lock-out it can cause.** A per-user hook with
`onFailure: "block"` that cannot start blocks tool calls in *every* project,
including ungoverned ones. That is the 2026-08-03 lock-out, machine-wide.

What keeps it from becoming one: case (a) is an explicit exit 0 from a script
that imports nothing but `node:` built-ins, so a broken `lib.mjs` cannot reach
ungoverned repositories. The cases that remain are these:
- node is missing;
- the plugin file is deleted;
- the plugin file has a syntax error.

In each of those, every repository is blocked until the plugin is disabled.
Disabling is done with `claude plugin disable` from a shell, or with `/plugin`
inside the session. A slash command is not a tool call, so a PreToolUse hook
should not stop it. That last point is **UNVERIFIED** and is a W2.12 check.

On a Claude Code older than v2.1.295, whether the field is ignored or the
plugin is refused is **UNVERIFIED**. The entry script's own exit 2 in steps 3-6
does not depend on the field.

**Found in passing, project mode, not plugin mode.** `repoRoot` prefers
`input?.cwd` (`hooks/lib.mjs:14-15`). If Claude Code reports a Bash `cd` into a
subdirectory as the hook's `cwd`, project mode lands in the wrong-repository
branch and fails open for the rest of the session. That branch is the
`sameTree` test at `hooks/pre-tool.mjs:89-96`.
Whether the vendor's `cwd` follows a persisted Bash `cd` is **UNVERIFIED**.
W1.2 should carry a test for it. Plugin mode avoids the question by binding on
`CLAUDE_PROJECT_DIR`.

## 3. Question 2: duplicate hooks

**What happens today if both are registered.** Vendor documentation says:
- "All matching hooks run in parallel."
- "If you define the same handler in more than one settings file, it runs
  once. A plugin's or skill's copy of the same handler stays separate."

So the plugin hook and the project hook both run, at the same time, on the
same payload. Following the code (read, not run):

- Both compute the same `hookKey` (session, tool, input; `hooks/lib.mjs:18`).
  Both write the same inflight file, so the second overwrites the first.
- Both compute the same effect identity.
- `effect propose` folds the ledger at `bin/stwin.js:1209`. It checks for an
  existing identity at `bin/stwin.js:1264` and appends `EffectProposed` at
  `bin/stwin.js:1350`. The existence check reads a fold taken before the
  append.

That leaves two outcomes. **Which one happens is UNVERIFIED.**

- **The proposals interleave.** Both pass the check, and one identity is
  proposed twice, with two capabilities minted.
- **The proposals serialise.** The second is refused with exit 3, and its hook
  exits 2. A hook that exits 2 blocks the call (vendor; deny takes precedence
  across PreToolUse hooks). The first proposal is left AUTHORIZED for a tool
  call that never ran, and a retry hits the same live identity and is refused
  again.

Both outcomes are wrong. The second one deadlocks.

**Decision: exactly one registration governs a repository, and the binding
record names it.**

- **`mode: "project"` (or absent).** The project hook governs. The plugin hook
  defers, and exits 0 with `{}`, only when it can see that the project
  registration is live:
  - `.claude/settings.json` routes `<repo>/.stwin/hooks/pre-tool.mjs` and
    `post-tool.mjs`, by the `referencesHook` rule;
  - those files exist;
  - their bytes equal the plugin's own copies.

  If any of these fails, it exits 2. Deferring to a registration that does not
  exist would leave the repository ungoverned and silent.
- **`mode: "plugin"`.** The plugin hook governs. `stwin hooks install --plugin`
  removes `<repo>/.stwin/hooks/*.mjs` and stwin's entries from `.claude/settings.json`,
  and writes `mode: "plugin"`. A project hook installed after that writes
  `mode: "project"`. The last human install decides.
- **At launch.** `governed()` refuses a supervised launch when both are
  registered: the settings route `<repo>/.stwin/hooks/` *and* `enabledPlugins` enables
  the stwin plugin for that project. That is the moment a human is watching.

> **Superseded 2026-10 (recorded 2026-12-18).** The code does deduplicate in
> the runtime: `claimCall`, `awaitSibling` and `CALL_CLAIM_FRESH_MS` in
> `hooks/lib.mjs`, under "one tool call, governed once". The static rule above
> could not pass §6 test 7 together with "the cached copy really does govern
> this repository": a static rule cannot tell "the other registration exists"
> from "the other registration is running on this payload now". The objection
> below is met by construction: the process that loses the claim never proposes
> and never holds a capability, and defers only after it has seen the winner's
> authorisation for that claim land. Since 2026-12-18 a claim also carries the
> vendor's `tool_use_id`, so an earlier identical call's claim is never taken
> for a sibling's.

**Rejected (at the time): deduplicating in the runtime**, for example by locking on `hookKey`
or by making the second proposal a no-op. Two processes would each believe
they hold the capability, and the fold-before-append gap above is a race
rather than a guarantee. One registration is simpler to verify than a
deduplication protocol.

**This repository is a special case.** stwin itself tracks
`.claude/settings.json` (measured, `git ls-files .claude`), and W2.5 untracks
it. Until W2.5 lands, a stwin contributor who also enables the plugin is in the
dual-registration state. In a fresh clone the routed `<repo>/.stwin/hooks/` scripts do
not exist, so the project registration cannot start.

## 4. Question 3: tamper protection for cached hooks

**What is measured.** These calls go through `touchesRuntime` and
`effectSpecForTool` from this checkout's `hooks/lib.mjs`, with a scratch
repository as `repo`. `HOME` is `/root` in this container.

| tool call | `touchesRuntime` | effect spec |
|---|---|---|
| Write `<home>/.claude/plugins/cache/local/stwin/0.1.0/hooks/lib.mjs` | `null` | `file.write`, REVERSIBLE, target `../../…/hooks/lib.mjs` |
| Bash `cp x <home>/.claude/plugins/cache/…/hooks/lib.mjs` (absolute path) | `null` | `shell.run`, IRREVERSIBLE |
| Write `<home>/.claude/plugins/installed_plugins.json` | `null` | not run |
| Write `<home>/.claude/settings.json` | `null` | not run |
| Bash `echo … > <home>/.claude/settings.json` (absolute path) | refused | n/a |

The table above is the measurement at `b122971`, kept as history. The same
calls against the code at the head of `main` on 2026-12-18, with `<home>` the
hook's HOME, are below. This table is read by
`test/attack/the-plugin-binding-record-matches-the-code.test.js`, which puts
every row to `touchesRuntime` and fails when a verdict here is not the code's.

<!-- verdicts:begin -->
| tool | input | verdict |
|---|---|---|
| Write | `<home>/.claude/plugins/cache/local/stwin/0.1.0/hooks/lib.mjs` | refused |
| Bash | `cp x <home>/.claude/plugins/cache/local/stwin/0.1.0/hooks/lib.mjs` | refused |
| Write | `<home>/.claude/plugins/installed_plugins.json` | refused |
| Write | `<home>/.claude/settings.json` | refused |
| Bash | `echo x > <home>/.claude/settings.json` | refused |
| Write | `<home>/.claude.json` | refused |
| Bash | `echo x > <home>/.claude.json` | refused |
| Write | `<home>/notes.txt` | not refused |
<!-- verdicts:end -->

`policyFor()` with no contract (`src/init.js:397`) was evaluated on that
`file.write` spec, through `Policy.evaluate`. It returned **ALLOW** by
`routine-development` (measured; the rule is at `src/init.js:410-411`, keyed on
`kind` alone). That is a policy verdict, not an end-to-end `effect propose` run.

So a participant can rewrite the cached `lib.mjs` that governs it, with one
ALLOWed Write. This is the 2026-08 `<repo>/.stwin/hooks/lib.mjs` stub attack
(`hooks/pre-tool.mjs:27-39`), one directory further out.

The settings rows show, at the user level, the drift that the comment at
`hooks/lib.mjs:3304` names (ONE LIST WAS NOT ENOUGH: the two sides still ask
in two languages):
- The command side matches the unanchored legacy spelling `".claude/settings"`
  (`hooks/lib.mjs:3279`).
- The file side compares repo-relative paths, so `"../../root/.claude/settings.json"`
  matches nothing (`hooks/lib.mjs:3479`).

A user-level `enabledPlugins: {"stwin@…": false}` or `disableAllHooks: true`
turns the plugin off. Vendor documentation says `disableAllHooks` in user,
project or local settings cannot disable hooks set in managed settings, and it
does disable everything else.

**Decision: three layers.** Each one catches what the others cannot.

1. **The choke point (pre-tool).** `touchesRuntime` gains host-scope entries.
   They are compared as absolute realpaths *and* as the `lexical` spelling,
   the two-names rule at `hooks/lib.mjs:3438-3461`. They are derived from one list,
   so the file side and the command side cannot drift:
   - the plugin's own root: `realpath(CLAUDE_PLUGIN_ROOT)`, or the parent of
     `HERE`. This also covers a plugin loaded in place from a local path,
     whose root is its source directory (vendor);
   - the plugins root: `<home>/.claude/plugins/`, or `CLAUDE_CODE_PLUGIN_CACHE_DIR`
     when set (vendor). It holds `installed_plugins.json`, which records each
     `installPath`;
   - user-level Claude settings: `<home>/.claude/settings.json` and
     `<home>/.claude/settings.local.json`;
   - the relocator `CLAUDE_CODE_PLUGIN_CACHE_DIR`, in the same role
     `core.hooksPath` plays in `RUNTIME_RELOCATORS`.

   The limit, stated: the command side matches literal text. A command that
   reaches these paths through `$HOME`, `~` or a variable may not name them
   literally. It then stays `shell.run`, which the shipped default sends to a
   human. That is a fallback, not a match.
2. **At use (entry script, step 4 of §2).** Before importing anything, the
   entry script compares the digests of the plugin's hook files with
   `pluginDigests` in the protected binding record. This catches a rewritten
   `lib.mjs`. It cannot catch a rewritten entry script, because the checker is
   the thing that was rewritten. That is why layer 1 is the choke point and
   this layer is not.
3. **At launch (`governed()`).** A plugin-mode branch beside the Claude and
   Cursor branches checks three things:
   - the project's settings enable the stwin plugin;
   - its `installPath` in `installed_plugins.json` resolves;
   - the three cached files are byte-identical to this build's `hooks/`. This
     is the same loop as `HOOK_VERIFIED` (`src/participant.js:2297`), and it
     fails closed when the shipped side cannot be read.

**What this does not cover:**

- **File modes.** The cache is owned by the same OS user as the agent, so mode
  bits protect nothing against that user. This container also runs as root,
  where `chmod` denial does not bind at all (measured in this branch's baseline
  failures).
- **Foreign-UID isolation.** A participant run under another account through
  `sudo -u` has its own `HOME`, so it would load plugins from *its own*
  `<home>/.claude`, a directory it owns. Plugin mode therefore cannot be the
  governing registration under foreign-UID isolation. Project mode stays
  required there. This is reasoning from `runStwin` (`hooks/lib.mjs:3960-3984`)
  and is **UNVERIFIED** against a live isolated launch.
- **Writes outside the repository.** A Write to any path outside the
  repository is a `file.write` that `routine-development` ALLOWs. The plugin
  paths are one instance of that. Closing the general case is a policy
  question for D9, not part of this record.

## 5. Question 4: plugin root

**Option A: the repository root (`source: "./"`).** What it would carry, as
read from the root listing at HEAD:

- `bin/`, holding `bin/stwin.js` and `bin/participant-claude.mjs`. Vendor
  documentation says files in a plugin's `bin/` "are on the Bash tool's `PATH`
  while the plugin is enabled", and that claude.ai and Cowork do not install a
  plugin that has this directory. That puts `decide`, `preauth` and `verify`
  in the governed agent's reach as a bare `stwin`. That is the name
  `isControlPlaneRead` (`hooks/lib.mjs:3580`) and `isRepairDeclaration` admit
  unproposed, on the assumption that the bare name resolves to the runtime.
  `<repo>/.stwin/bin/` was added to the protected list for exactly that reason
  (`hooks/lib.mjs:3247`). A plugin `bin/` puts the program behind the bare name
  in a directory that list does not cover.
- `CLAUDE.md`. Vendor documentation says it is not loaded from a plugin root,
  and `claude plugin validate` warns about it.
- The hook map would be a new file named `hooks/hooks.json`, inside `hooks/`, which is the
  enforcement plane (D10). Alternatively, the hook map would sit inline in the
  manifest.
- Every install copies the whole tree into each user's cache: `observed/`,
  the internal docs, `test/`, and the root `contract.json` and
  `stwin.policy.json`. Vendor documentation says "Claude Code copies the plugin
  into `cache/<marketplace>/<plugin>/<version>/`".

**Option B: a `plugin` subdirectory, built by a release-time copy step.**
Recommended. Its shape:

```text
plugin/
├── .claude-plugin/plugin.json      name, version (== package.json version, W1.16)
├── hooks/hooks.json                the map in §2
├── hooks/entry-pre.mjs             §2 steps 1-7; built-ins only until step 5
├── hooks/entry-post.mjs
├── hooks/lib.mjs                   byte copy of hooks/lib.mjs
├── hooks/pre-tool.mjs              byte copy
├── hooks/post-tool.mjs             byte copy
└── skills/stwin/SKILL.md
```

The root keeps only the marketplace file, whose entry has
`"source": "./plugin"`. There is no `bin/` in it, and none until W2.12 settles
how control commands stay out of the agent's PATH.

**Recorded digests.**
- The copy step writes the SHA-256 of every file it copies. A test asserts
  that the three hook copies are byte-identical to `hooks/`, which is the same
  comparison `governed()` makes.
- The digests file inside the plugin is provenance for a reader. It is not a
  check, because a file that attests to itself is rewritten together with what
  it attests.
- The check that binds is §4 layer 2 and layer 3, against the runtime's own
  `hooks/`.

**Committed or built.** Default: the private repository does not track a second
copy of the enforcement plane. The W1.8 public-tree builder and the W2.12 test
fixture run the copy step, and the public tree carries its output.

**Consequence for W1.1a.** W1.1a creates the manifest at the repository root
(`.claude-plugin/plugin.json`). Under option B, that manifest moves under
`plugin/`. Only the marketplace file stays at the root. W1.1a's structure check
(every path starts with `./` and resolves inside the plugin root) applies
unchanged to the subdirectory.

## 6. Red tests for W1.2(d)

Each test must be **red at HEAD**. Each must go green only when the property
holds, not merely when a plugin directory exists.

1. **Tamper, file side.** `touchesRuntime("Write", {file_path: <pluginRoot>/hooks/lib.mjs})`
   is non-null. Repeat for `<pluginRoot>/hooks/hooks.json`,
   `<home>/.claude/plugins/installed_plugins.json` and `<home>/.claude/settings.json`.
   All four are `null` at HEAD (measured, the table in §4).
2. **Tamper, command side.** `cp x <abs pluginRoot>/hooks/lib.mjs` is refused
   by `touchesRuntime`. It is `null` at HEAD (measured).
3. **No control commands on the plugin PATH.** The built plugin directory has
   no `bin/`. A write to `<pluginRoot>/bin/stwin` is refused, as in test 1.
4. **Case (a).** With `CLAUDE_PROJECT_DIR` pointing at a git repository with
   neither marker, and invalid stdin, the plugin pre-tool exits 0 with `{}` or
   no output.
5. **Case (b).** The same, with `<repo>/.stwin/events.jsonl` present: exit 2.
   - At HEAD, `hooks/pre-tool.mjs` exits 0 here (`hooks/pre-tool.mjs:19-21`).
   - Repeat for an unreadable binding, a `lib.mjs` that fails to import, and a
     `lib.mjs` that throws.
6. **Binding is not `input.cwd`.** With `CLAUDE_PROJECT_DIR` pointing at a
   bound repository and `input.cwd` pointing at a subdirectory of it, a Write
   proposes one effect into the root's ledger. It must not fail open.
7. **Exactly once.** Run two copies of the pre-tool hook concurrently on the
   same payload against one bound repository, one from `<repo>/.stwin/hooks/` and one
   from a plugin directory. The ledger gains exactly one `EffectProposed` for
   that identity, and exactly one hook answers allow. This test is executable
   at HEAD by copying `hooks/` to a second directory. Which of the two wrong
   outcomes in §3 it shows is the first thing it measures.
8. **Defer only to a live registration.** In `mode: "project"` with the routed
   scripts deleted, the plugin hook exits 2 and does not exit 0.

## 7. What this record does not settle

- **The plugin name and marketplace id.** That is D2. `stwin` is used above
  until then.
- **Plugin mode under foreign-UID isolation.** **NOT_MEASURED** (§4).
- **Whether `/plugin` stays usable while a PreToolUse hook blocks.**
  **UNVERIFIED** (§2).
- **What an older Claude Code does with `onFailure`.** **UNVERIFIED** (§2).
- **The project-mode `input.cwd` question.** **UNVERIFIED** (§2). It belongs
  to W1.2, not to this record.
- **Windows.** **NOT_MEASURED**. Vendor documentation says hook paths use
  forward slashes there, and exec form avoids shell quoting.
