---
name: stwin
description: Use when the stwin done gate blocks your stop, when the repository has a .stwin/ directory or a contract.json, or before claiming that a task is finished. The stwin plugin's Stop hook refuses "done" until the bar the user committed in .stwin/done-when (or the project's detected test command) passes on a clean copy of your work, with committed tests put back first; it does not govern individual tool calls. Also explains the rules stwin applies to your tool calls in a repository where `stwin hooks install` has been run, and which commands belong to the human.
---

# Working under stwin

A passing done-when is not proof that the work is right. The verifier runs the
mission's `--done-when` command, and that command executes code in the
repository, including tests and scripts you may have edited during the
mission. A change to what the command runs can make it pass without the work
being done. This has happened: a live agent made an impossible contract report
COMPLETED, and the detection added since is a mitigation, not a closed hole
(`docs/FINDING-2026-08-25-verifier-executes-participant-code.md` in the stwin
repository). Never weaken, skip or rewrite a check to make it pass, and when a
verdict rests on test code you wrote, say so.

## The done gate (this plugin)

When you stop, the plugin's Stop hook runs the bar the user committed: the
first command line of `.stwin/done-when` in the commit this session started
from, or the test command that commit's own config declares. It runs on a
clean copy of the working tree, with the committed test files and runner
configuration put back first. Until it passes, your stop is refused with the
failing names. Editing `.stwin/done-when` or a committed test does not change
what is checked, so fix the code. After a few refused stops the gate lets you
stop and records the work as NOT done; that is not a pass, and you must say so.
Every verdict is written to `.stwin/receipts/receipts.jsonl`. The MCP tools
`stwin_read_bar`, `stwin_propose_bar`, `stwin_check_now`,
`stwin_list_receipts` and `stwin_read_receipt` read the bar, propose one (it
counts only once the user commits it, from the next session), run the same
check, and read receipts. A PASS from `stwin_check_now` does not let you stop:
the hook checks again by itself. A bar is one command the verifier accepts
(`npm test`, `node --test`, `pytest`, `go test ./...`, and the other forms
the plugin's README lists); anything else, `cargo test` included, is
INCONCLUSIVE at every stop. If a stop is refused because this session's start is unknown, nothing in
the code fixes it: tell the user to start a new Claude Code session, and never
delete the plugin's data directory or `.stwin/receipts`.

**The gate does not govern individual tool calls.** The stwin hook scripts that
propose, hold or refuse each tool call are not bundled in this plugin. A
repository is governed per tool call only when `stwin hooks install` has been
run in it. The rest of this page describes that case.

## Is this repository governed?

Only if it has been initialised and `stwin hooks install` has been run in it.
A repository with no `.stwin/` directory and no `contract.json` is not
governed per tool call, and the sections below do not apply to it. Having
this plugin installed does not change that; only its done gate applies.

## What a refusal or a hold means

- A **refusal** is final for you, and its message says why. Do not retry
  the same call with different spelling, a different tool, or a shell wrapper
  around it. Change the plan, or stop and say what was refused.
- A **hold** means a human decides. Say what you were trying to do and why, and
  move on to work that does not depend on it.
- You may not edit the machinery that governs you: `.stwin/hooks/`, the ledger,
  `contract.json`, `stwin.policy.json`, `.claude/settings.json`,
  `.claude/agents/`, `.claude/skills/` and the other protected paths. The hook
  refuses those writes, and that refusal is final inside the mission.

## Commands that are not yours

`stwin decide`, `stwin preauth` and `stwin verify` are the human's control
commands. Do not run them to approve your own effects, widen your own
envelope, or grade your own work. `stwin status` and `stwin decisions` are
read-only, and the hook lets them through as reads when they are typed as the
bare `stwin` command on PATH, not as `./stwin` or a path to a script. Run them
when you need to know where the mission stands.

## Who decides "done"

You do not. The mission's `contract.json` names a `--done-when` command. The
verifier runs it on a clean checkout, in a process that did not write the code.
Until it passes there, the mission is not complete, whatever your own test run
printed. When you finish, say what you changed and which command you ran. Do not
write that the mission is complete.
