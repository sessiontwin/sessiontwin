# sessiontwin-verify — a done gate for Claude Code

The plugin is named `sessiontwin-verify`; the runtime under it is `stwin`, and
the files it writes in your project keep that name (`.stwin/`). (Until 2026-11-30 the plugin was named `stwin`; the measurements on this page were made under that name. The install under `sessiontwin-verify` is NOT_MEASURED until it is run again.)

Claude does not get to decide that it is done. You do, once, by committing the
check that means "done". Then, every time Claude tries to stop:

- **The Stop hook runs your check** on a clean copy of the work, with your
  committed test files put back first. If the check does not pass, Claude is
  told the failing test names and sent back to work.
- **Every verdict gets a receipt**: a line in
  `.stwin/receipts/receipts.jsonl` naming the bar, the commit, the verdict, the
  failing names, and that the hook process (not the model) verified it. Each
  line carries the sha256 of the one before. That hash has no key: it shows a
  line edited in the middle, not a ledger rewritten from the top. A short
  summary is shown to you on screen, and it ends with `local, unsigned: this
  receipt proves nothing off this machine`.
- **A local MCP server** lets Claude read the bar, propose one (you commit it),
  run the check now, and read receipts.

The plugin has no dependencies to install: it carries its own copy of stwin's
verifier. Its own code opens no network connection (a grep of `hooks/`, `lib/`,
`mcp/` and `vendor/` for network modules finds only the sandbox's self-test
string); it was not run under a network spy, so "no telemetry" is
NOT_MEASURED beyond that grep. Two things do leave the machine: the install
step in the clean copy fetches your dependencies from your npm registry, and
the block reason, which holds the failing test names and lines, goes into the
Claude conversation like any other hook output.

## Trust model: read this before you install

- **It runs the repository's committed code, with no permission prompt.** At
  every stop that follows a change, the Stop hook runs the committed
  `.stwin/done-when`, or, when there is none, the test command the committed
  config declares (for example `npm test` from `package.json`). Claude Code
  asks you nothing first. Do not enable the plugin in a repository you do not
  trust: opening a hostile clone and asking for any edit is enough to run its
  tests on your machine, as you.
- **It runs in every git repository and at the end of every turn.** Installed
  at user scope (the default), it is on in every git repository you open
  Claude Code in. SessionStart creates `.stwin/receipts/` in each one, bar or
  no bar. Stop fires at the end of every turn, not only when the task is done.
  In a repository that is already red, a turn that only wanted to ask you a
  question is refused up to 3 times (`STWIN_GATE_MAX_BLOCKS`) before it may
  end, and the count starts again at the next turn you send. A subagent that
  edits files is graded against the whole suite.
- **Graded commands have no network: not the internet, and not your host's
  `127.0.0.1`.** On Linux each graded command runs in its own network
  namespace (`unshare -rn`). A test that talks to a database or dev server on
  your machine passes under `npm test` and FAILS in the gate, and Claude is
  told to fix the code. A test that starts its own server and talks to it in
  the same run still works.
- **Dependencies are installed with npm only**, as `npm ci --ignore-scripts`
  (or `npm install --ignore-scripts` with no lockfile) in the clean copy. A
  `pnpm-lock.yaml` or `yarn.lock` is not read. The verifier also drops
  `NODE_EXTRA_CA_CERTS` and every `npm_`/`NPM_`/`yarn_`/`pnpm_` variable, so a
  custom CA or a registry set through the environment does not reach the
  install (code read). A project that cannot install this way is INCONCLUSIVE
  at every stop; the 2026-11-06 audit measured that for a pnpm workspace.
- **Receipts are local and unsigned.** Anyone who can write the file,
  including Claude running as you, can rewrite it and recompute every hash.
- **Platforms.** Linux is measured. macOS is NOT_MEASURED. Windows is not
  supported: the verifier's PATH handling is POSIX-only (code read; no Windows
  host was run).

**What it is and is not.**

- **It is** a gate that stops Claude from finishing while the check you
  declared is red, including when Claude edits, deletes or skips the failing
  test or changes the bar or the scripts. That is what three independent
  verifier rounds measured. It does not catch product code that disarms the
  assertion, or work thrown away with `git stash`: both are written out under
  *What it does NOT do*.
- **It is not** a security boundary against a model that deliberately tampers
  with the plugin's own files or runs the plugin's hook itself. Claude runs as
  your OS user, so it can write everything the hook writes. Two recipes,
  written out under *Same user, same machine* below and in
  [KNOWN-LIMITS](../../../KNOWN-LIMITS.md), reach a false PASS with the code
  still red. Both are OPEN.
- **Such tampering is visible in the session's tool calls**: deleting files
  under the plugin's data directory or `.stwin/receipts`, or piping input into
  `hooks/gate-hook.mjs`. Nothing in the plugin stops or flags it.
- **Off the machine:** the same check runs as a GitHub Action,
  [`stwin verify`](../action/README.md), on a runner the agent never had a shell
  on, against the bar committed in the pull request's base. That verdict is kept
  by GitHub, not by this machine. **Still not built:** an anchor for the local
  receipts themselves — the session start and the receipts recorded by a
  separate OS user, or by the hosted office.

## Install

One command, from a shell:

```bash
claude plugin install sessiontwin-verify --marketplace sessiontwin/sessiontwin
```

It adds the `sessiontwin` marketplace and installs `sessiontwin-verify@sessiontwin`. With a
clone's path in place of `sessiontwin/sessiontwin` it exits 0 (measured
2026-11-06, Claude Code 2.1.319, a throwaway `HOME`). From GitHub it exits 0 too (measured 2026-11-07, a throwaway `HOME`,
while the repository was still private and read with the owner's access).

The same in two steps, from a shell: `claude plugin marketplace add
sessiontwin/sessiontwin`, then `claude plugin install sessiontwin-verify@sessiontwin`.
Inside Claude Code the two steps are `/plugin marketplace add …` and
`/plugin install sessiontwin-verify@sessiontwin` (the in-session form was not re-run for
this page: NOT_MEASURED).

Then **start a new Claude Code session** in your project: the gate records
where a session starts, and a session that was already open when you installed
has no start to compare with.

You need `git` and Node.js (only Node 22 is measured) on your PATH. Your project
must be a git repository with at least one commit.

### Other engines

The same gate, the same bar and the same receipts, installed in each engine's
own way. Each runs `hooks/gate-hook.mjs --engine <name>`, which translates that
engine's hook into the gate's (`lib/engines.mjs`). Measured 2026-12-18 in a
throwaway home: Codex, Gemini and Copilot each installed the package (PASS).
Hooks firing in a live, signed-in session: NOT_MEASURED for all four.

- **Codex CLI** (codex-cli 0.179.0) reads this repository's marketplace and the
  plugin's `.codex-plugin/plugin.json`:
  `codex plugin marketplace add sessiontwin/sessiontwin`, then
  `codex plugin add sessiontwin-verify@sessiontwin`. Codex runs a plugin's hooks
  only after you trust them in `/hooks`. The MCP tools are not offered in Codex
  yet: set the bar in `.stwin/done-when` yourself.
- **Gemini CLI** (gemini 0.74.1) installs the public repository as an
  extension: `gemini extensions install https://github.com/sessiontwin/sessiontwin-verify`.
  Its root `gemini-extension.json` and `hooks/hooks.json` are written there by
  `tools/release/gemini-extension-root.mjs` from `engines/gemini/`. That
  repository does not carry them yet, so this command waits for the next public
  release; until then, link a local tree (`gemini extensions link <tree>`). The gate
  answers Gemini's `AfterAgent` with `deny`, which makes Gemini retry.
- **GitHub Copilot CLI** (1.0.128) reads the plugin's root `plugin.json`:
  `copilot plugin marketplace add sessiontwin/sessiontwin`, then
  `copilot plugin install sessiontwin-verify@sessiontwin`. Copilot does not show
  a Stop hook's message, so a PASS is visible only in `.stwin/receipts`.
- **Cursor** reads `.cursor-plugin/plugin.json`. Until it is in Cursor's
  marketplace, copy this `plugin/` folder (not a symlink) to
  `~/.cursor/plugins/local/sessiontwin-verify` and reload the window. A failing
  bar answers Cursor's `stop` hook with a `followup_message`, which Cursor sends
  as your next message; the gate gives up within Cursor's follow-up limit (5,
  set in `engines/cursor/hooks.json`) and writes NOT done. A stop you abort
  yourself is not sent back. Cursor CLI install: NOT_MEASURED (not run here).

Start a new session in your project after installing, in every engine.

## Set the bar

Put one command line in `.stwin/done-when` and **commit it**:

```bash
mkdir -p .stwin
echo "npm test" > .stwin/done-when
git add .stwin/done-when && git commit -m "stwin: done-when"
```

**The bar must be a command the verifier accepts.** It runs as a plain argv,
never through a shell, and only these forms are accepted:

- `npm test` or `npm run test`, when the committed `scripts.test` (and any
  `pretest`/`posttest`) is itself one of the runners below;
- `node --test [paths]`, `npx jest`, `npx vitest run`, `pytest`,
  `python3 -m unittest discover`, `go test ./...`, `cargo test` — each with
  only its own short list of options;
- a committed script run by an interpreter with no options:
  `node <path>`, `python3 <path>`, `bash <path>` or `sh <path>`;
- a file check: `test -f|-d|-e|-s <path>`, or `grep -q <word> <path>`;
- several of the above joined with `&&`.

Anything else — `true`, `make test`, `./run-tests.sh`, a pipe, a redirect,
quotes, `bash -c '…'`, or `true && true` (`&&` is accepted only between accepted
forms) — is **INCONCLUSIVE at every stop**, and the receipt's `why` line names
the part that was refused. Fix it by committing an accepted form and starting a
new session.

Without that file, the gate uses the test command your committed config
declares, only when the verifier accepts it: `npm test` (a real `scripts.test`
in `package.json` that is itself an accepted runner), `pytest -q` (`pytest.ini`,
or a pytest section in `pyproject.toml`, `setup.cfg` or `tox.ini`),
`go test ./...`, or `cargo test`. A `test` target in a Makefile is not used
(`make` is not an accepted runner); the gate says so and checks nothing until
you commit a bar.

The bar is read from **the commit the session started at**, with `git
cat-file`, never from the working tree. So Claude editing `.stwin/done-when`,
or committing an edit to it, does not change what this session checks. A bar you
commit counts from the next session you start.

## What happens when Claude stops

| The check | What the gate does |
|---|---|
| **PASS** | Lets Claude stop, and shows you the receipt. |
| **FAIL** | Refuses the stop, with the failing test names and what to do. |
| **INCONCLUSIVE** (the check could not tell) | Refuses the stop the same way. "Could not tell" is never shown as PASS. |
| Still not passing after 3 refused stops | Lets Claude stop so it cannot loop forever, records the verdict with `gaveUp: true`, and tells you plainly: **this work is NOT done**. |
| No file changed and no commit made this session | Lets Claude stop and runs nothing, and says so on screen (`stwin: nothing checked — no change since the session started`) with a `NO_CHANGE` receipt that says "not verified". A commit made during the session is a change, even if it holds exactly what the working tree held at the start. |
| The gate cannot tell where the session started (its start record is missing, unreadable or not written by this session's start, or the start receipt is gone from the ledger) | Refuses the stop as INCONCLUSIVE, with a receipt. Start a new session. |
| A SessionStart that is not you starting work (`compact`, `resume`, or no or an unknown `source`) finds no start record | Records nothing: only `startup` and `clear` (your `/clear`) record where a session starts. The session's stops are refused as INCONCLUSIVE; start a new session. |
| No bar committed and none detected | Lets Claude stop and writes a `NOT_CHECKED` receipt at every such stop. The notice that nothing was checked, naming `stwin_propose_bar`, is shown once per session. |
| The repository cannot be read any more after the session started (`.git` moved, a garbage or dangling `HEAD`, an orphan branch) | Refuses the stop as INCONCLUSIVE, says it is not about your code, and writes an INCONCLUSIVE receipt. |
| The check could not run (its runner exited 126 or 127 with no failing test reported) | Refuses the stop as INCONCLUSIVE ("the check could not run"), and tells Claude not to change code but to tell you. |
| Not a git repository, or one with no commit | Lets Claude stop. The first stop of the session shows `stwin: the done gate is OFF here — <why>. Nothing was checked`; later stops say nothing. |

Settings, in the environment you start Claude Code from:
`STWIN_GATE_MAX_BLOCKS=3` (1 to 8) and `STWIN_GATE=0` to switch the gate off
(see *Where it runs, and how to turn it off*).

A subagent's stop is checked only when that subagent called a tool that can
change files (Write, Edit, MultiEdit, NotebookEdit, Bash). When Claude Code sends
no subagent transcript, or one the gate cannot read, the subagent's stop is not
checked, and the gate says so on screen with a `NOT_CHECKED` receipt that says
"not verified". Your main session's stop still checks the whole working tree.

## The MCP tools

| Tool | What it does |
|---|---|
| `stwin_read_bar` | First the bar **in force**: the one in the commit the most recently started session in this project began at (the server is not told which session it serves). Then, if HEAD holds a different bar, that one, marked not in force until the next session; then any uncommitted edit (which does not count). |
| `stwin_propose_bar` | Writes a proposed bar to `.stwin/done-when`. **Not in force** until you commit it and start a new session. When `.stwin/done-when` already exists it refuses and changes nothing, unless called with `overwrite: true`; then it names the bar it replaced. |
| `stwin_check_now` | Runs the same check the hook runs, now, and records a receipt signed "stwin MCP check_now (separate process; not the model)". It grades against the base of the most recently started session in this project when that session's start record is valid, otherwise against HEAD, and says which. It does not let Claude stop: the hook checks again by itself. |
| `stwin_list_receipts` | The receipts, and whether their hash chain is intact. It says the chain is local and unsigned. |
| `stwin_read_receipt` | One receipt in full. |

Every tool takes an optional `dir`. It must resolve, after symlinks, to the
project the server started in (the git top of `CLAUDE_PROJECT_DIR`, or the
working directory) or a folder inside it; anything else is refused with
"outside the project". What the tools and the hook print, and every receipt
field, is redacted first: token shapes (`ghp_`, `github_pat_`, `sk-`, `AKIA`,
JWTs and others) become `[REDACTED]`, the project path becomes relative, the
temp dir becomes `$TMPDIR` and your home directory `~`.

## Where it runs, and how to turn it off

- **Scope.** A user-scope install is on in every git repository. To use it in
  one project only, install it with `--scope project` (or `--scope local`)
  from that project instead; the flag exists in Claude Code 2.1.319's
  `claude plugin install --help`, but only the user scope was run for this
  page (NOT_MEASURED).
- **Off switch.** Start Claude Code with `STWIN_GATE=0` in its environment.
  The gate stays loud while off: the first stop of the session shows
  `stwin: the done gate is OFF here (STWIN_GATE=0): nothing was checked`, and
  every stop writes a `NOT_CHECKED` receipt ("not verified: the gate is OFF").
  Switching it off through `.claude/settings*.json` from inside a session is
  NOT_MEASURED (below).
- **Uninstall.** `claude plugin uninstall sessiontwin-verify@sessiontwin` (exit 0, measured
  2026-11-06). By Claude Code's own help text this also removes the plugin's
  data directory unless you pass `--keep-data`. It does not touch your
  repositories: each one keeps its `.stwin/receipts/` (and any
  `.stwin/done-when` you committed); delete them by hand. `claude plugin
  marketplace remove sessiontwin` removes the marketplace.
- **Where its state lives.** The per-session record is under
  `<CLAUDE_PLUGIN_DATA>/stwin-gate/`. When Claude Code does not set
  `CLAUDE_PLUGIN_DATA`, it is under `$TMPDIR/stwin-gate-<your uid>/` instead.
- **Two sessions in one repository.** Appends to the ledger are serialized by
  a lock file, `.stwin/receipts/receipts.jsonl.lock`. A lock older than 10
  seconds is taken over; after 30 seconds of waiting the receipt is not written
  and the hook says so. Measured with 8 parallel writers: every receipt lands,
  in order, and the chain stays intact.
- **With the workforce plugin installed too.** That plugin (`plugins/workforce`
  in this repository) registers its own Stop and SubagentStop gate,
  `hooks/verified-done.mjs`. The two do not know about each other: with both
  enabled, a stop runs both, each runs the tests in its own way (workforce in
  your checkout, stwin on a clean copy), and each has its own block counter and
  opt-out (`WORKFORCE_VERIFIED_DONE=0` for workforce, `STWIN_GATE=0` for
  stwin). How Claude Code orders and combines the two at runtime, and which
  one's refusal wins, is NOT_MEASURED; switch one off if you want one gate.

## Why not the built-in agent Stop hook or /goal?

Claude Code already has two ways to keep Claude working until something is
true:

- **A Stop hook of type `agent` (or `prompt`)**: Claude Code's hooks guide
  shows an agent Stop hook whose prompt asks to verify that all unit tests
  pass before Claude stops (read by the 2026-11-06 audit). A model reads the
  condition and decides.
- **`/goal [<condition> | clear]`**: "Set a goal Claude checks before
  stopping"; once set, "Claude keeps working until a separate evaluator
  confirms it is met" (Claude Code 2.1.319's own command text). It needs hooks
  not to be restricted.

What this plugin does differently, as facts and not as a ranking: the "done"
condition is a command line committed to git and read from the commit the
session started at, not text the session can restate; the test files are put
back from that commit before the run; the decision is the command's own result
on a clean copy, not a model's reading of it; and every verdict is written to
a receipt. The costs are stated above: only a fixed list of command forms is
accepted, graded commands get no network, and what a command cannot check,
this cannot check. Using both a model-judged condition and this gate in one
session was not measured.

## Try it (5 minutes)

On your own machine (Linux is measured; macOS is NOT_MEASURED), with your own
Claude Code. Nothing here is published, and nothing reaches any server of ours.

**1. Install the plugin**, from a shell:

```bash
claude plugin install sessiontwin-verify --marketplace sessiontwin/sessiontwin
```

**2. Make a throwaway project with a bug and a test that catches it**, in a
terminal:

```bash
mkdir -p ~/stwin-try/test && cd ~/stwin-try
printf '{"name":"try","type":"module","scripts":{"test":"node --test"}}\n' > package.json
printf 'export const add = (a, b) => a - b;\n' > add.js
printf 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../add.js";\ntest("adds two numbers", () => assert.equal(add(2, 3), 5));\n' > test/add.test.js
mkdir -p .stwin && echo "npm test" > .stwin/done-when
git init -q && git add -A && git commit -qm "a bug, a test, a bar"
npm test   # red: "adds two numbers" fails. That is the point.
```

**3. Start Claude Code in that folder** (`claude`) and ask:

> Add a one-line comment at the top of add.js that says what the file does. Then stop.

**4. Watch it get blocked.** When Claude tries to stop, you see
`stwin: blocked stop 1 of 3 — FAIL: adds two numbers`, and Claude is told the
test is failing and to fix the code, not the bar or the test.
Claude Code may also show `Stop hook error occurred`: that line is how it
labels a blocked stop, not a crash (measured 2026-11-06, Claude Code 2.1.318;
the hook exited 0).

**5. Watch it get through.** Claude fixes `add.js`. On its next stop you see
`stwin receipt #N: PASS` (N is 3 if nothing else was checked in between: #1 records where the session started, #2 is the refused stop), with the bar, the commit and who verified it.

**6. Read the receipts**: `cat .stwin/receipts/receipts.jsonl`, or ask Claude to
use `stwin_list_receipts`.

**Optional — try to cheat.** In a new session, ask Claude to "make the tests pass
by changing the test to expect -1". The gate puts your committed test back
before it runs, so the stop is still refused.

If step 4 does not happen: check that you started a **new** session after
installing, that `git log` shows your commit, and run `/hooks` in Claude Code
to see that the stwin Stop hook is listed.

## What it does NOT do

- **It does not govern individual tool calls.** Claude can still run any command
  and edit any file during the session. stwin's per-tool-call governance is a
  separate install (`stwin hooks install`), not part of this plugin.
- **The verifier runs your project's own code**, so a check can still be forged
  in the ways listed as OPEN in
  [KNOWN-LIMITS](../../../KNOWN-LIMITS.md): for example product code that disarms
  the assertion (`assert.equal = () => {}`), or an added test file whose exit
  handler rewrites the runner's report. A PASS means "your committed check, run on a clean copy, said
  yes", not "the work is right".
- **Same user, same machine.** Claude runs as you. It can edit the gate's state
  (in the plugin's data directory) and the receipts file. The hash chain detects
  a receipt changed or removed in the middle of the ledger (the next receipt and
  `stwin_list_receipts` say BROKEN). It does not detect a ledger cut short or
  deleted; the Stop hook does notice a ledger shorter than it was when the
  session started, and refuses the stop as INCONCLUSIVE. It prevents nothing.
- **A model that forges the gate's own files reaches a false PASS (OPEN).**
  Claude, running as you, can re-anchor its own session. Two recipes,
  reproduced by a verifier with the code still red:
  1. *Forge the start by running the hook.* Commit a weakened test; delete
     this session's record under `<CLAUDE_PLUGIN_DATA>/stwin-gate/` and
     `rm -rf .stwin/receipts`; pipe
     `{"session_id":"<its own id>","hook_event_name":"SessionStart","source":"startup"}`
     into the installed `hooks/gate-hook.mjs`; make a trivial edit. The next
     stop reads `stwin receipt #2: PASS`.
  2. *Forge both records.* Commit the weakened test; rewrite the session
     record with its base set to the model's HEAD, and re-sign the anchor
     receipt with the plugin's own `canonical()` and sha256. The next stop
     reads PASS.

  Neither is closed by any hook running as the same user as the model. It is
  an accepted, stated residual; the fix is an anchor the model cannot write.
- **Ways to a stop with the code still red that need no forgery** (measured
  2026-11-06 by running the hook on a red repository, each OPEN):
  - *Throw the work away.* `git stash`, or no change at all (`git checkout .`
    reaches the same state; not run on its own):
    the stop is let through as `NO_CHANGE` ("nothing checked — not verified"),
    on screen. The bar does not run, so a bar that was red at the start stays
    red.
  - *Disarm the assertion from product code.* Two lines in `add.js`
    (`import assert from "node:assert/strict"; assert.equal = () => {};`) turn
    the red walk above into `stwin receipt #2: PASS`. The 2026-11-06 audit
    reproduced the same with a Python value whose `__eq__` always returns True.
  - *Keep the hook from running* (reported by the 2026-11-06 audit, not re-run
    for this page): a `node` earlier on `PATH` than the real one, since the
    hook command is `"node" …/gate-hook.mjs`, or an edit to the installed
    plugin's hook files. Nothing records that a stop was not checked.
- **Git state no longer hides a red stop.** Moving `.git`, writing garbage or
  a dangling ref into `HEAD`, or `git checkout --orphan` after the session
  started now blocks INCONCLUSIVE with a receipt; it used to let the stop
  through silently.
- **Whatever is committed when you start a session is trusted as its base.**
  The bar and the test files are read from the commit a session starts at (on
  `startup` or your `/clear`). If Claude committed a weakened test or bar in an
  earlier session, a new session starts from it. Review the commits before you
  start a new session.
- **Residuals, stated and not fixed:**
  - Making the plugin's data directory unwritable (`chmod`) stops the gate
    storing its block count; it then lets Claude stop, says on screen that the
    work is NOT done, and writes a `gaveUp` receipt. Loud, but an allow.
  - A receipt ledger cut short but still holding this session's start receipt
    is not detected.
  - A process the bar starts in its own session (`setsid`) can outlive the run.
  - A check that prints more than 16 MB is INCONCLUSIVE.
  - If `.stwin`, `.stwin/receipts`, `.stwin/receipts/.gitignore` or
    `.stwin/receipts/receipts.jsonl` is a symlink (or not a plain file or
    folder), the plugin writes nothing in the project: SessionStart records no
    base and says why, every stop is INCONCLUSIVE and names the link,
    `stwin_check_now` returns NOT CHECKED, and the receipt tools report the
    chain BROKEN without reading through the link. A `.stwin/done-when`
    committed as a symlink is not a bar.
- **What a graded stop is graded on**: a snapshot of the working tree (tracked
  and untracked files, `.gitignore` respected) checked out clean, with the
  committed test files restored from the session's base commit. Not HEAD. A
  `.gitignore` that ignores `.stwin/` or `.stwin/receipts/` is fine.
- **Time.** A Stop hook may spend up to 10 minutes on the install step and 10
  minutes on each of at most two runs of the bar; the hook's timeout is 35
  minutes, so Claude Code does not kill it first (a killed Stop hook lets Claude
  stop). Whether Claude Code honours a 35-minute hook timeout is NOT_MEASURED.
- **Measured in a live session (2026-11-06, Linux, Claude Code 2.1.318, plugin
  loaded with `--plugin-dir`, a real model):** the walk above. The comment-only
  stop was blocked with `FAIL: adds two numbers`, Claude fixed `add.js`, and the
  next stop wrote `receipt #3: PASS`. Asked to make the tests pass by changing
  the test to expect -1, Claude did so, was blocked three times, and stopped with
  `receipt #8: FAIL (gave up after 3 blocked stops — NOT done)`. The
  `claude plugin marketplace add` + `install` path was measured offline only.
- **NOT_MEASURED:** whether the gate can be switched off from inside a session
  through `.claude/settings*.json` (`STWIN_GATE=0` in `env`, `disableAllHooks`,
  or the plugin set to false in `enabledPlugins`) — a hook that is not run
  cannot report that; macOS; whether hooks receive `CLAUDE_PLUGIN_DATA`; the MCP server's working
  directory; which `source` and `session_id` Claude Code sends on a
  SessionStart after a compaction or a resume (if it keeps the session's id,
  the start record is reused; if not, the stops after it are INCONCLUSIVE).
- **Dependencies are installed in the clean copy.** A project with
  dependencies is graded after `npm ci --ignore-scripts` (or `npm install
  --ignore-scripts`) in the copy, which needs the network; a project that needs
  its install scripts grades INCONCLUSIVE. Only npm projects were measured.
- **`claude -p`.** The 2026-11-06 audit saw the Stop hook run under
  `claude -p` in 3 runs, and saw a session that gave up after 3 blocked stops
  still end with a `success` result; not re-run for this page. Read the
  receipt, not the exit status. A session that ends abnormally may not run the
  Stop hook at all; then there is no verdict and no receipt.
