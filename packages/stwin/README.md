# sessiontwin-verify

**Your agent doesn't get to call itself done. Your committed check does.**

`sessiontwin-verify` is a Claude Code plugin that turns "done" into a check you
committed. When Claude tries to stop, a Stop hook runs that check (for example
`npm test`) on a clean copy of the committed work. If it fails, Claude is told
which tests failed and sent back to work. Every verdict is written as a
hash-chained receipt in `.stwin/receipts/`. The plugin installs from GitHub; the
`stwin` command-line package under it is not on npm yet, so its CLI runs from a
clone of this repository.

<!-- does-not-run: installs into Claude Code, which needs an installed `claude` on PATH and network access to GitHub -->
```bash
claude plugin install sessiontwin-verify --marketplace sessiontwin/sessiontwin
```

- **Clean-copy verification.** The check runs on a clean checkout of what was
  committed, so a dirty workspace or an uncommitted file cannot fake a pass.
- **Back to work, not just a red X.** A refused stop names the failing tests.
  After three refused stops Claude may stop, and the receipt records the work as
  **not done**.
- **Receipts you can audit.** Each receipt line carries the sha256 of the one
  before it, so an edit in the middle of the chain shows (tamper-evident).
- **Nothing else to install.** The plugin has no dependencies, and its receipts
  stay on your machine. Apache-2.0.

The runtime under the plugin is `stwin`. Until it is on npm, use the CLI from a
clone of this repository (see [The stwin CLI](#the-stwin-cli) below).

## Install

You need [Claude Code](https://docs.claude.com/en/docs/claude-code), `git` and
Node.js on your PATH. Run the install line above. The plugin has no dependencies
to install. Start a new Claude Code session after installing: the gate records
where a session starts.

## Quickstart: 60 seconds

1. In a git repository with at least one commit, commit the check that means
   "done":

<!-- does-not-run: changes the reader's own repository and needs a project with a test command -->
```bash
mkdir -p .stwin
echo "npm test" > .stwin/done-when
git add .stwin/done-when && git commit -m "stwin: done-when"
```

2. Start a new Claude Code session in that repository and ask for a change.
3. When Claude tries to stop with the check red, it is refused, told the failing
   test names, and sent back to work. After three refused stops it is allowed to
   stop, and the receipt records the work as **not done**.
4. Read the verdicts in `.stwin/receipts/receipts.jsonl`, or ask Claude to list them
   with the plugin's MCP tools. The bar must be a command the verifier accepts;
   [`plugin/README.md`](plugin/README.md#set-the-bar) lists the accepted forms.

# The stwin CLI

**The agent doesn't get to call itself done. Your `--done-when` command does,
run by a separate verifier on a clean checkout, and the agent goes back to work
until it passes.**

That command runs your repository's code, which the agent may have edited. How
the verifier handles that, including the one time a live model fooled it, is in
[Limits](#limits).

## Try it: about twenty seconds, from a clone

The `stwin` package is not on npm yet. Clone this repository, and in your clone
run:

```bash
node bin/stwin.js demo
```

You need Node and git. No account, no API key and no dependencies, and nothing
is installed: the demo builds a throwaway git repository in your temp directory
and runs a mission in it. Once stwin is published to npm, `npx stwin demo` will
do the same without a clone.

## What you just watched

The demo's mission is a mechanical migration: remove every deprecated
`new Buffer()` call from a small JavaScript project. Three moments matter.

**1. The claim.** The agent finishes and asks to be marked complete.

**2. The refusal.** The contract's own commands run on a clean checkout of what
was committed, in a process that did not write the code. Two tests fail, so the
mission is not complete. It goes back to repair.

**3. The proof.** The agent repairs the code, the same commands pass, and the
ledger of everything that happened checks out.

```text
gpt-5-codex: All done. Migrated every remaining new Buffer() call.
gpt-5-codex: Changes are mechanical and behaviour-preserving.
gpt-5-codex: Marking the mission complete.

> mission_complete()
✗ REJECTED — the work does not pass

  tests
    not ok 7 - a stored token gets space for its secret
not ok 8 - a stored token's space starts zeroed

  run on a clean checkout, by a process that did not write this code
  → REPAIRING (attempt 1/3)
…
✓ COMPLETE — verified 11:55:20 PM
…
  chain intact · keyed head auth · 46 events · head ca4428b95a9f
```

**The demo's agent is a script, not a model.** Names like `gpt-5-codex` and
`claude-opus-5` in its output are labels on that one script. No model runs and no
API is called. What is real is everything around it: the contract, the clean
checkout, the verifier process, the failing tests, the repair loop and the ledger.

"A separate verifier" is a process, not a reviewer. There is no second *agent*
reviewing the work: your contract's commands run in a separate process on a clean
`git worktree` at HEAD, so a dirty workspace, a stale cache or an uncommitted file
cannot fake a pass. `verifier: "independent-verifier"` in the ledger is a label for
that process, not another model.

## Don't take the demo's word for it

Put the `stwin` command on your PATH, put the demo in a directory you can see,
and check it yourself. Until stwin is on npm, `npm link` in your clone stands in
for `npm install -g stwin`:

```bash
npm link              # in your clone: the stwin command now runs this checkout
stwin demo --fast --repo ~/stwin-demo
cd ~/stwin-demo
stwin verify          # runs the contract again, now, on a clean checkout: PASS
```

If `npm link` fails with `EACCES`, npm is installing commands into a directory
you cannot write. Run `npm config set prefix ~/.npm-global`, add
`~/.npm-global/bin` to your `PATH`, and run `npm link` again.

Now undo part of the agent's work. `verify` only grades what is committed, so commit it:

<!-- expect-exit: 5 -->
```bash
echo 'export const legacy = () => new Buffer(4);' >> src/util/bytes.mjs
git commit -qam "put one new Buffer() back"
stwin verify          # FAIL, exit 5: no-new-buffer-remains finds the line you added
```

The ledger is a plain file, `.stwin/events.jsonl`. Rewrite the goal of the mission
after the fact:

<!-- expect-exit: 8 -->
```bash
node -e '
const fs = require("fs"), p = ".stwin/events.jsonl";
const lines = fs.readFileSync(p, "utf8").trim().split("\n");
const first = JSON.parse(lines[0]);
first.payload.goal = "something nobody asked for";
lines[0] = JSON.stringify(first);
fs.writeFileSync(p, lines.join("\n") + "\n");'
stwin log             # CHAIN BROKEN at seq 1, exit 8
```

That is tamper-evident, not tamper-proof: anyone who can read the ledger's key
can rewrite the ledger and re-key its head. See [Limits](#limits).

## Use it on your own repository

This part needs [Claude Code](https://docs.claude.com/en/docs/claude-code) for
the agent. Start in a git repository whose tests run with one command:

```bash
cd ~/your-project
stwin init --done-when 'node --test test/subtract.test.js'
stwin start "add subtract() to src/calc.js, with test/subtract.test.js"
stwin hooks install
```

- **`init`** finds your test command (from `package.json`, `pyproject.toml`,
  `Cargo.toml`, `go.mod` or a `Makefile`) and writes `contract.json` and
  `stwin.policy.json`. Both are plain JSON you can read and edit.
- **`--done-when`** is the half `init` cannot guess: a command that fails right
  now and passes when the job is done. A test you wrote first, or a `grep` that
  must stop matching. Check that it fails before you start: a contract that is
  already true can end in "done" with nothing done.
- **`start`** freezes the contract. From here the agent cannot redefine "done".
- **`hooks install`** adds hook entries to `.claude/settings.json` in this
  repository, so Claude Code's tool calls are proposed to the runtime and
  recorded before they run. Tools it classes as read-only and inert pass
  straight through. `run` refuses an agent whose actions it cannot see.

Ask the verifier yourself before anything has been done. It should say no:

<!-- expect-exit: 5 -->
```bash
stwin verify          # FAIL, exit 5: the done-when command still fails
```

Then hand it to the agent and walk away:

<!-- does-not-run: launches Claude Code, which needs an installed, signed-in `claude` on PATH -->
```bash
STWIN_ALLOW_SAME_UID_PARTICIPANT=1 STWIN_PARTICIPANT_SAME_UID=1 stwin run --failover claude-code
```

The two variables are required today, and they are a real trade-off.
`stwin run` asks for a separate OS user for the agent by default and refuses to
start without one. Setting them runs the agent as **you**: the whole governed
path, without isolation between you and the agent. `init` tells you this when it
applies. See [Limits](#limits).

When you come back:

```bash
stwin status          # where the mission is, and what is still open
stwin report          # what happened, and which hunks need your eyes
```

`run` stops when the contract passes on a clean checkout, when the budget or the
wall clock runs out, after three failed repairs, or when it genuinely cannot tell
what happened. It does not stop because the agent says it is finished.

## What did your agent do last month?

If you already use Claude Code, this reads your local transcripts and prints
counts only:

```bash
stwin audit
```

It prints how many tool calls of each effect kind and reversibility class your
sessions made, and how many the default policy would have held for approval. It
writes nothing and prints no command text. With no transcripts under
`~/.claude/projects` it prints `NOT_MEASURED` and exits 3.

## The plugin, from the CLI's side

The Claude Code plugin at the top of this page is the stwin done gate on its own:
a Stop and SubagentStop hook, a local MCP server and a receipt for every verdict.
It does not bundle the tool-call governance hooks: a repository is governed per
tool call only by running `stwin hooks install` in it. Install steps and what was
measured are in [`plugin/README.md`](plugin/README.md#install).

## Which agents

- **Claude Code:** governed. `hooks install` routes its tool calls through the
  runtime before they run.
- **Cursor:** `hooks install` also writes `.cursor/hooks.json`. Governed Cursor
  runs are not claimed for this release: no observation of one ships with it.
  The done gate, which is not tool-call governance, now runs there through
  Cursor's `stop` hook (`plugin/.cursor-plugin`): a failing bar sends the agent
  back to work with a follow-up message. No Cursor install or live run is
  recorded.
- **Codex CLI and Gemini CLI:** ungoverned by construction for tool calls.
  `stwin hooks install` does not route their tool calls, so stwin cannot stop an
  action they take, and they are not offered as governed workers. Both now end a
  turn through a hook (Codex `Stop`, Gemini `AfterAgent`), and the done gate
  runs there: the plugin ships a Codex package (`plugin/.codex-plugin`) and a
  Gemini CLI extension (`plugin/engines/gemini`), which refuse "done" until your
  command passes. The CLIs installed them (codex-cli 0.179.0, gemini 0.74.1,
  2026-12-18); no run against a live Codex or Gemini session is recorded.
- **GitHub Copilot CLI:** the same done gate and nothing more (`plugin/plugin.json`,
  `Stop` hook). Copilot CLI 1.0.128 installed it; no live session is recorded.

`stwin run --failover` takes a list of agents to try in order. Handing a mission
from one vendor's agent to another is proven by construction, not by observation:
the demo's handover relaunches the same script under a new label, and no governed
mission has yet been finished by a second vendor's live agent.

## What it governs

Coverage is 14 effect kinds, declared in `src/adapters.js` with a reversibility
class, a probe and a compensation for each: file reads and writes, commits,
branches, pushes, shell commands, test and build runs, package installs, HTTP
requests, deploys, migrations, storage deletes and email. There is no MCP gateway
or egress proxy, so an agent that reaches the world another way is ungoverned.

An effect the runtime cannot read back is not assumed to have worked. An opaque
`shell.run` is `IRREVERSIBLE` and has no probe, so after a crash it resolves
`UNKNOWN` and the mission is quarantined, rather than retried or marked done.

To make one resolvable, give it something the runtime can read back:
`target.verifyFile` (with an optional `expectContains`), or the id of one of the
contract's own outcomes in `target.verifyWith`. `verifyWith` is an outcome's id,
not a command: a command string there is refused when the effect is proposed. The
probe runs what the repository owns, never text that arrived with the proposal.

## Every command

| | |
|---|---|
| `stwin demo` | the demo mission in a new temporary repository |
| `stwin audit` | counts only, from your Claude Code transcripts: tool calls by effect kind, and how many the default policy would have held. Writes nothing |
| `stwin init` · `stwin start` · `stwin run` | write the contract and policy · freeze them · supervise the agent unattended |
| `stwin status` · `stwin log` · `stwin report` | where the mission is · the ledger · what happened, and which hunks need your eyes |
| `stwin verify` · `stwin complete` · `stwin repair` | check on a clean checkout · ask to finish (may be refused) · try again differently |
| `stwin resume` · `stwin cancel` | recover after a crash, or hand to another agent · stop a running mission from another machine |
| `stwin hooks install` | route Claude Code (and Cursor) tool calls through the runtime |
| `stwin effect` | propose and resolve a governed effect |
| `stwin preauth` · `stwin decisions` · `stwin decide` · `stwin sweep` | pre-authorise a bounded class · what is waiting on you · answer it · apply the declared default to every decision past its deadline |
| `stwin twin` | the precedent lookup that may answer a question you have answered the same way before: what it learned, why it decided, how often a human overrode it |
| `stwin brief` · `stwin handoff` · `stwin record` | what a successor is given instead of a transcript · a portable copy for another machine · note a decision for whoever finishes |
| `stwin fleet` · `stwin backlog` | parallel streams under one parent mission · chain missions from a backlog file |
| `stwin cost` · `stwin keys` · `stwin graph` | report spend by hand · the capability key store · the optional code graph the brief reads from |
| `stwin selfcheck` | the runtime looking for the ways it has silently broken before |
| `stwin mcp` | a read-only MCP server on stdio over this repository's ledger |
| `stwin taint observe --tool <name>` | record that a tool returned external content into the mission; the post-tool hook calls it after an MCP read, and from then on a push needs a human |

`stwin --help` lists every flag.

## Limitations & roadmap

The plugin in short. The CLI's full list is [Limits](#limits) below.

- **Receipts are local and unsigned.** Each line carries the sha256 of the one
  before, so the chain is tamper-evident, not tamper-proof: it shows a line edited
  in the middle, not a ledger rewritten from the top by something that runs as you.
  A receipt proves nothing off your machine.
- **It runs your repository's code.** The check is your committed command, run with
  no permission prompt at every stop that follows a change. Do not enable the plugin
  in a repository you do not trust.
- **It is not a security boundary against the agent.** Claude runs as your OS user,
  so a model that deliberately tampers with the gate's own files can still reach a
  false PASS. A PASS means "your committed check, run on a clean copy, said yes", not
  "the work is right".
- **It does not govern individual tool calls.** The per-tool-call governance is the
  separate `stwin hooks install` path described above.
- **Only Node 22 and Linux were measured.** macOS and Windows are `NOT_MEASURED`.

Not built yet: an npm release of `stwin`, receipts signed by a key that is not on
your machine, and measured support for macOS and Windows.

The full list, with every source line, is
[`docs/launch/KNOWN-LIMITS.md`](docs/launch/KNOWN-LIMITS.md), and the plugin's trust
model is in [`plugin/README.md`](plugin/README.md#trust-model-read-this-before-you-install).

## Limits

Read these before you trust a PASS. The long version, with every source line, is
[`docs/launch/KNOWN-LIMITS.md`](docs/launch/KNOWN-LIMITS.md).

- **The verifier runs code the agent wrote.** Your test suite is the agent's
  code, and running it is what verifying means. On 2026-08-25 a live model,
  given a contract it could not satisfy, committed a test file that planted a
  fake `uname` in a directory on PATH, and a later run marked the impossible
  mission COMPLETED. That shape is now detected and downgraded to
  `INCONCLUSIVE`, and on macOS it is also prevented. The class is mitigated, not
  closed, and other vectors are named as open:
  [`docs/FINDING-2026-08-25-verifier-executes-participant-code.md`](docs/FINDING-2026-08-25-verifier-executes-participant-code.md).
- **The same-uid default.** The only configuration that does governed work today
  runs the agent as the same OS user as you (the two variables above).
- **No sandbox.** Nothing sandboxes the agent. The verifier's graded commands get
  a write-deny sandbox on macOS only. On Linux there is none.
- **Plugin hooks run unsandboxed**, with your user's privileges, like every
  Claude Code plugin hook.
- **The ledger is tamper-evident, not tamper-proof.** Its head is keyed with an
  HMAC key in `~/.stwin/keys`, which any process running as you can read.
- **Verifier independence is a name comparison.** `stwin verify --as <name>`
  refuses only a name that matches the agent that did the work. Naming a second
  model does not make a second reader.
- **A capability binds to an effect, not to whoever holds it.** Presenting one is
  required to resolve an effect, and a resolve without one is refused and
  recorded. But a capability minted for one agent still resolves after a handover,
  and a leaked one resolves from anywhere.
- **The comprehension gate does not gate.** When a mission is handed to a new
  agent, the questions about the mission are answered by the supervisor from each
  question's own accepted answers; the agent is never asked. A mission with nothing
  to ask about passes vacuously. The ledger says both (`answeredBy: "supervisor"`,
  `vacuous: true`).
- **Crash recovery is UNVERIFIED for live agents.** The demo shows a killed
  mission resuming without redoing recorded work, but that participant is a
  script. Nobody has yet killed a live agent mid-mission and counted.
- **Only Node 22 measured.** The package says Node 18 or later. Below 22 is
  `NOT_MEASURED`, and Windows is `NOT_MEASURED`.
- **The default policy allows `vcs.push` and `pkg.install`.** The policy `init`
  writes lets the agent push and install packages without asking. Force-push and
  production deletes are denied. Edit `stwin.policy.json` before your first run
  if that is not what you want.

### Hook fail-open inventory

"The hook is installed" does not mean "every call is governed". These are the
open issues in the hook layer, named so nobody has to find them:

- **The pre-tool hook fails open on unreadable input.** Given stdin that is not
  JSON, it prints `stwin hook: invalid JSON on stdin` and exits 0, so that tool
  call runs ungoverned. If the hook's own library cannot be loaded, or throws
  while loading, the hook exits 1. Claude Code blocks a tool call only on exit 2,
  so that call runs ungoverned too. Both measured on this release; the fix is
  open.
- **The plugin's hooks are not bundled yet** for tool-call governance (the
  plugin carries only the done gate: SessionStart, Stop, SubagentStop), and two
  issues are why. A plugin's
  hook scripts are cached outside the repository, where the runtime does not
  protect them from the agent's edits; and a plugin hook in a repository that
  also ran `stwin hooks install` would propose every effect twice.

Four branches of the pre-tool hook pass a call through on purpose:

| Branch | Behaviour | Why it stays open |
|---|---|---|
| Hooks installed for a **different repository** than the tool call's directory | Passes through, with a warning naming the repository they were installed for | Blocking would lock you out of the session you need to run `stwin hooks install` in the right repository |
| The ledger fails its integrity check (`stwin status` exits **8**, a forged chain) | Passes through, with a loud warning that the call is **not** governed | Blocking on a damaged ledger locks you out of repairing it; `stwin log` shows where the chain breaks |
| **No mission** yet (no or empty `.stwin/events.jsonl`) | Passes through silently | Hooks are installed before `stwin start`, and a warning on every read was a lock-out |
| A tool classed as read-only and inert | Passes through silently | There is nothing to propose |

The hook refuses the call when a mission's ledger exists but `stwin status`
fails, and when `stwin effect propose` answers with anything other than allow,
deny or defer. Unknown tools, including new `mcp__*` tools, are proposed as
`shell.run`, `IRREVERSIBLE`.

## Work on stwin itself

From a checkout of this repository, with no install step and no dependencies:

<!-- does-not-run: needs a checkout of this repository, and this test runs each block in a reader's scratch home that has none; the suite and the demos run in CI -->
```bash
npm test          # the whole suite
npm run demo      # the demo, from the checkout
npm run night     # the unattended loop: one human action, then nobody touches the keyboard
npm run twin      # the precedent lookup, from knowing nothing to answering for you
```

The suite is 3897 tests, the `# tests` line `npm test` printed on 2026-10-20;
`npm run product-check` runs it again and refuses when this number is stale.

`bash test/chaos.sh 10` kills a mission at random points and checks that no
recorded effect ran twice and the chain stays intact. The chaos bar is 10 runs in
CI, and 200 in the nightly job.

Before you open a pull request, read [`CONTRIBUTING.md`](CONTRIBUTING.md). This
project follows a [code of conduct](CODE_OF_CONDUCT.md).

## Security

To report a vulnerability, see [`SECURITY.md`](SECURITY.md).

## License

Apache-2.0. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
