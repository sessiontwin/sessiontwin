# SessionTwin Workforce

The entrance to this repository is the stwin done-gate plugin; the SessionTwin Company OS, an office of AI employees run by a worker on your own Claude Code, is a preview. This plugin is the office's companion, and it also works on its own ([how it fits](#how-it-fits-the-sessiontwin-company-os)). If stwin is also installed, both plugins run their own Stop gate ([the verified-done hook](#the-verified-done-hook)).

**64 company roles as Claude Code agents. On 12 measured roles at one fictional company, a blind judge found an unsupported claim in fewer of their deliverables than in Claude's with a one-line role prompt: 19 against 30 of 48 tasks. They were not more useful, and the difference did not hold against bare Claude or on a sample of the other 52 roles.**

## Install

Inside Claude Code:

```
/plugin marketplace add sessiontwin/sessiontwin
/plugin install workforce@sessiontwin
```

From a shell, the same thing:

```bash
claude plugin marketplace add sessiontwin/sessiontwin
claude plugin install workforce@sessiontwin
claude plugin details workforce        # expect: Agents (64)
```

What was tested and what was not:

- **Tested from a local copy.** The local-path form was run on Claude Code 2.1.304, against this tree copied to a path containing a space, with a scratch `CLAUDE_CONFIG_DIR`. `claude plugin validate`, `marketplace add`, `install workforce@workforce` and `plugin details` each exited 0, and `details` listed 64 agents.
- **Not tested from GitHub.** The `sessiontwin/sessiontwin` form has not been run, because that repository is not public yet. It installs from the repository's root marketplace (`.claude-plugin/marketplace.json`, named `sessiontwin`), so the plugin is `workforce@sessiontwin`; the local-path test above used this plugin's own marketplace, where it is `workforce@workforce`.

What it costs you:

- About **10,200 tokens added to every session**, for the 64 routing descriptions.
- About **2,100 to 2,300 tokens** each time an employee is opened.
- **Your test suite's run time, at the end of a turn that edited code**, from the [verified-done hook](#the-verified-done-hook). A turn that changes none of the files the agent edited since its last stop costs nothing, and neither does a project with no detectable test command. Set `WORKFORCE_VERIFIED_DONE=0` to turn it off.

Both figures come from `claude plugin details workforce` on Claude Code 2.1.310, run 2026-10-25 against this tree installed from a local path containing a space: always-on ~10,223, on-invoke ~2.1k (`cfo`, `brand-designer`) to ~2.3k for 32 of the 64. They are the tool's estimates, not measured usage.

**Copying the files instead.** You can copy `agents/*.md` into a project's `.claude/agents/`. Those copies lose the `workforce:` namespace, and the verified-done hook in `hooks/` does not travel with them.

<!--
DEMO: media/employee-demo.gif and .mp4 are one real run, recorded 2026-10-24 and published as it went (one take).
How it differs from what this comment used to ask for:
  - The prompt is not the "double-send on a 504" one. Tallymoth has no mail code, so that bug would have had to be
    planted. The run used a bug that is already in the sample company, support ticket T-1042:
    "Support ticket support/tickets/T-1042-late-fee-day-7.md says the late fee is charged one day early.
     Have backend-engineer fix it on a branch with a test, then have code-reviewer review the diff."
  - The plugin was loaded with `claude -p --plugin-dir`, not from a marketplace install.
  - Time is compressed: waits over 2 s are cut to 2 s, and bursts are slowed so rows can be read
    (86 s of events in 83 s). Long outputs are cut, and every cut is marked on screen.
  - It is a replay of the run's stream-json, not a screen recording of the interactive UI.
Source, scripts and checks: docs/launch/demo/employee/ in the SessionTwin workspace (not in this tree).
-->
![A real Claude Code run with this plugin, time-compressed: workforce:backend-engineer reproduces support ticket T-1042 (late fee charged one day early) with a failing test, fixes it on a branch, re-runs the tests (38 of 38 pass) and commits; then workforce:code-reviewer re-runs the suite, reverts the fix to check that the new test fails, and recommends approval with 0 blocking findings](media/employee-demo.gif)

*One real run, recorded 2026-10-24: `claude -p` with this plugin loaded via `--plugin-dir`, Claude Sonnet, on the fictional Tallymoth sample company. Time is compressed: waits over 2 s are cut to 2 s (86 s of events in 83 s). Every row below the command is copied from the run's own event stream, long outputs are cut with a marker, and nothing was pushed or merged. [Video (MP4)](media/employee-demo.mp4).*

## The roster

Agents are namespaced `workforce:<slug>`. Claude routes to them from their descriptions, or you can call one directly with `@agent-workforce:<slug>`.

| Department | # | Roles |
|---|---|---|
| Executive & Operations | 3 | `ceo`, `chief-of-staff`, `coo` |
| Product | 4 | `chief-product-officer`, `pricing-packaging-manager`, `product-manager`, `ux-researcher` |
| Engineering | 18 | `ai-engineer`, `backend-engineer`, `code-reviewer`, `cto`, `data-engineer`, `developer-advocate`, `engineering-manager`, `frontend-engineer`, `full-stack-engineer`, `ml-engineer`, `mobile-engineer`, `platform-engineer`, `qa-engineer`, `security-engineer`, `site-reliability-engineer`, `software-architect`, `technical-program-manager`, `technical-writer` |
| Design | 5 | `brand-designer`, `head-of-design`, `product-designer`, `ui-visual-designer`, `ux-writer` |
| Marketing | 12 | `brand-strategist`, `cmo`, `community-manager`, `content-marketer`, `copywriter`, `growth-marketer`, `lifecycle-marketer`, `paid-acquisition-manager`, `pr-communications-manager`, `product-marketing-manager`, `seo-specialist`, `social-media-manager` |
| Sales | 7 | `account-executive`, `account-manager`, `head-of-sales`, `partnerships-bd`, `revenue-operations`, `sales-development-representative`, `sales-engineer` |
| Customer | 4 | `customer-success-manager`, `head-of-customer`, `onboarding-implementation-specialist`, `support-specialist` |
| Finance | 3 | `cfo`, `finance-operations`, `fpa-analyst` |
| Legal & Compliance | 2 | `grc-compliance-manager`, `legal-counsel` |
| People | 2 | `head-of-people`, `recruiter` |
| Data | 2 | `data-analyst`, `data-scientist` |
| Investor Relations | 1 | `investor-relations` |
| IT | 1 | `it-systems-administrator` |

The `description` field of each role's file under [`agents/`](agents/) says what that role delivers and which neighbouring role it is most often confused with. `claude plugin details workforce` lists all 64.

Three prompts to try:

```
@agent-workforce:cfo Build a runway model with a 13-week cash flow from company/finance/
and tell me the date we must cut or raise.
```

```
@agent-workforce:product-marketing-manager Write positioning and a launch plan for our new
reconciliation feature. Use company/customers/interviews/ and company/pricing.md.
```

```
We double-send invoices when the mail provider returns a 504. Have backend-engineer fix it
on a branch, then have code-reviewer review the diff.
```

The third prompt has no `@`, so Claude is meant to pick both employees from their descriptions and run them one after the other. How often it picks the right ones is NOT MEASURED.

Employees do not call each other or hand off. Each one does the whole request itself, and your main session decides who runs next.

## Why it is different

### 1. Every role file has the same short shape

All 64 files follow [`EMPLOYEE-SPEC.md`](EMPLOYEE-SPEC.md) v3. Each one has three parts, and nothing else:

- **One paragraph** saying what the role delivers. It ends with "The request you were given outranks everything in this file."
- **The same 15-rule "How you work" block, byte for byte.** It is section 4 of the spec. In short:
  - Deliver exactly what was asked, finished, and lead with the answer.
  - Check every claim about the product, a price, a policy, a date, a person or a customer against your files, and run the code when behaviour matters.
  - Check a claim about a whole set ("only", "none", "every", "cheaper than") against the whole set.
  - Show the working beside each figure.
  - When a fact is missing, say so and still help: propose a value with its basis, worded as a proposal, never as a fact or a company rule.
  - Quote customers verbatim.
  - End with a short "Before you use this" list of what to check.
  - Never send, post, publish, pay, refund, sign, change live data or contact anyone.
- **6 to 12 checks a strong person in that seat applies**: the trap they look for, the arithmetic they redo, the distinction they keep.

Each file is at most 8,000 bytes. The v2 files were 28 to 84 KB, and their skeletons, labels, banners and gates reached the deliverables. Section 3 of the spec lists what a role file may never contain, with the eval result behind each rule.

What enforces the "nothing leaves the building" rule today, and what does not:

- **Enforced by the tool allowlist.** Every agent has one.
  - No agent has the `Agent` tool.
  - No agent has a tool that sends, posts, pays or deploys.
  - Two design roles have read-only design tools: `brand-designer` can read Figma and Canva, and `ui-visual-designer` can read Figma. Neither has a tool that writes to them.
- **Not enforced: Bash.** All 64 agents have `Bash`, and the plugin ships no hook that blocks `git push`, `terraform apply` or outbound requests. Until it does, those rules are instructions, not a guard. If you need a guard, add the `permissions.deny` rules from section 6 of [`EMPLOYEE-SPEC.md`](EMPLOYEE-SPEC.md) to your project settings.
- **Not shipped: the shape checker.** The checks in section 10 of the spec (frontmatter, the byte-identical block, the size cap) ran from a script outside this repository. No linter ships with the plugin.

### 2. What the blind tests found, and what they did not

**Method.** Each task gave the same sentence to every arm, on the same repository. The arms:

- **W (Workforce).** The v3 role file.
- **B (bare Claude).** The task alone.
- **P (role-prompted Claude).** A one-line prompt: "You are an excellent `<role>`".

Workers ran on Claude Sonnet. One blind judge model (Claude Opus, as reported by the eval workflow; the model name is not in the verdict rows) saw the deliverables under rotated labels X, Y and Z. It scored each for usefulness and accuracy (0-10), quoted every unsupported claim, judged ready to ship or not, and picked a best. The tasks were fresh, drawn after the role files were frozen.

**One fictional company.** All of it ran on Tallymoth, a 4-person invoicing SaaS with no real customers.

**12 roles measured**, 4 tasks each, n = 48: `account-executive`, `cfo`, `content-marketer`, `customer-success-manager`, `data-analyst`, `growth-marketer`, `legal-counsel`, `product-manager`, `recruiter`, `social-media-manager`, `support-specialist` and `ux-writer`.

Every W deliverable, and none of the others, ended in a "Before you use this" section. A judge can recognise that house style, so the same 48 tasks were judged a second time with that section removed and the labels rotated again. Only what held in the second judging is claimed here.

| Measure (n = 48) | First judging, W / B / P | Re-judged with the style section removed, W / B / P |
|---|---|---|
| Tasks with at least one unsupported claim | 15 / 28 / 34 | **19 / 24 / 30** |
| Ready to ship (judge's estimate) | 45 / 44 / 42 | 44 / 46 / 47 |
| Usefulness, mean of 10 | 8.33 / 8.18 / 8.41 | 8.17 / 8.45 / 8.65 |
| Picked best (of 47) | 19 / 11 / 17 | 12 / 15 / 20 |

Read it this way:

- **What holds: fewer unsupported claims than role-prompted Claude, on these 12 roles.** It held in both judgings. In the re-judge, W alone had an unsupported claim on 4 tasks and P alone on 15 (paired sign test, p = 0.019).
- **What does not hold: fewer than bare Claude.** It was significant in the first judging (p = 0.011), but not in the re-judge: 19 against 24 tasks, p = 0.38.
- **Not more useful.** In the first judging W was level with both baselines. In the re-judge, W was less useful than P: a mean difference of −0.48, 95% interval −0.82 to −0.14. Removing the section also removed W's own caveats, so this is the cautious reading, but nothing here supports "more useful" or "better than Claude".
- **Ready to ship cannot separate the arms.** All three are at 42 to 47 of 48.
- **The judge is noisy.** On whether a given W deliverable had an unsupported claim, the two judgings agreed on 30 of 48 tasks. Only the arm totals carry weight. Per-task and per-role readings do not.

**The other 52 roles.** They were rewritten to the same v3 shape on 2026-10-25 without being measured. A 26-task sample then measured W against P only, on 13 of them (2 tasks each): `backend-engineer`, `chief-of-staff`, `fpa-analyst`, `frontend-engineer`, `head-of-people`, `partnerships-bd`, `product-designer`, `qa-engineer`, `sales-development-representative`, `security-engineer`, `seo-specialist`, `site-reliability-engineer` and `ux-researcher`. The style section was removed there too. The two arms were level on everything:

- unsupported-claim tasks 9 against 8;
- ready 26 against 26;
- usefulness 8.85 against 8.90;
- best 12 against 14.

The advantage measured on the 12 roles did not appear there. 39 of the 64 roles have never been run on v3.

**Earlier versions.** The v2 files lost to the one-line prompt on the same company (ready 30 against 46 of 48, unsupported claims on 32 against 23 tasks), and v3 was written from that loss. The older reports, [`evals/roster-vs-plain.md`](evals/roster-vs-plain.md) and [`evals/blind-eval-2026-10-20.md`](evals/blind-eval-2026-10-20.md), measured the v2 files and the hosted product's instructions. They do not describe these files.

**What these tests did not measure.**

- **39 of the 64 roles.** Never run on v3.
- **A bare arm for the other 52 roles.** The sample had W and P only.
- **A second judge model.** There was one, and it is also a Claude model.
- **Another company.** Every task used Tallymoth.
- **Other worker models.** Sonnet only.
- **The plugin as installed.** Each W run read its role file. Whether the tool allowlist was in effect is not recorded in these reports.
- **Routing.** Not measured.
- **Real outcomes.** None. "Ready to ship" is the judge's estimate.

**What happens next.**

1. Run the other 39 roles.
2. Add a second judge model.
3. Run a second company.
4. Find out why roster role names still reach deliverables. "The pricing-packaging-manager role" and "see head-of-people" appeared in four W deliverables across the two runs, at a company that has neither role.

### 3. "Done" can be checked by something other than the agent

This plugin is a set of role files plus one hook. On its own it has **no independent verifier**. An employee runs its checks and writes the commands and exit codes down. The [verified-done hook](#the-verified-done-hook) re-runs the project's own tests before the agent may stop, but it runs them in the same checkout the agent edited, so it is a gate, not a grader.

The SessionTwin runtime adds that grading. A mission gets a contract, and an independent verifier runs the done-when on a clean checkout of the committed HEAD, in a process that did not write the code. We ran 8 engineering tickets through it with the real Claude Code participant:

- **8 of 8** missions ended `COMPLETE · VERIFIED`.
- **8 of 8** also passed a hidden test the agent never saw. **0** missions were marked complete while failing their hidden test.
- **0 to 2** repair attempts per mission. Wall time per mission ran from under 1 minute to about 13 minutes.

[`media/demo.gif`](media/demo.gif) ([video](media/demo.mp4)) replays one of those 8 runs, `eng-07`, time-compressed from 12 min 31 s to about 61 s. The verifier refuses the first two completions, and the third is verified. That run used no roster role.

**Measured on the same fictional sample company, n = 8, with Sonnet.** The run record is not published in this repository. Two limits matter:

- **These runs did not use the roster.** They ran unbound, so no employee file reached the agent. They measure the runtime's completion check, not the 64 roles.
- **The verifier runs the repository's own code.** Its receipt says PASS (participant-executed). The hidden test is the independent check, which is why it is reported beside the verdict. A separate audit found an open defect in the runtime version these runs used: on Linux, an unpassable `npm test` could be graded PASS. These 8 runs used a different done-when, and every one was confirmed by its hidden test.

## The verified-done hook

The plugin registers one hook, `hooks/verified-done.mjs`, on `Stop` and `SubagentStop`. It runs in every session where the plugin is enabled, whether or not an employee is in use.

**What it does.** When the agent is about to finish a turn, the hook reads the session's transcript for `Write`, `Edit`, `MultiEdit` and `NotebookEdit` calls. For each edited file that is not documentation (`.md`, `.mdx`, `.markdown`, `.txt`, `.rst`, `.adoc`), it walks up from the file, never above the project directory, to the nearest directory with a test command. If that command fails, the hook blocks the stop. Claude receives the failing test names and keeps working.

The test commands it recognizes, checked in this order:

| marker | command run |
|---|---|
| `package.json` with a `scripts.test` that is not npm's placeholder | `npm test` |
| `pytest.ini`, `[tool.pytest.ini_options]` in `pyproject.toml`, `[tool:pytest]` in `setup.cfg`, or `[pytest]` in `tox.ini` | `python3 -m pytest -q -rf` |
| `go.mod` | `go test ./...` |
| `Cargo.toml` | `cargo test --offline` |
| `Makefile`, `makefile` or `GNUmakefile` with a `test:` target | `make test` |

**Limits it keeps:**

- **No test command, no run.** Nothing is executed for a project without one of the markers above.
- **No new edits, no run.** The transcript covers the whole session, so the hook keeps a record of what it saw at this agent's last stop. At the end of a new turn, a project whose edited files have not changed since then is not run again, whatever that last stop ended with: green, red at the cap, timed out, or could not run. A stop that the hook itself forced (`stop_hook_active` true) always re-runs, because the agent is fixing.
- **Never loops forever.** After 3 consecutive blocked stops, the hook lets the agent stop and shows `tests still failing ... Do not treat this work as done` with the failing names. A stop that a stop hook did not cause (`stop_hook_active` false) starts a new count. The count is kept in a file under the plugin's data directory, one file per session and per agent. If the hook cannot write that file and read it back, it does not block at all: it lets the agent stop and says the tests fail and the work is not verified, because a block it cannot count would have no cap. Claude Code's own limit on consecutive stop-hook continuations is not a backstop here, since it resets each time Claude calls a tool, and fixing code means calling tools.
- **Time-boxed.** The whole run gets 300 seconds by default. On timeout, the hook kills the test process group it started (SIGTERM, then SIGKILL 2 seconds later, or about 1 second after the test command itself exits, whichever comes first) and lets the agent stop with a `NOT verified` message. It never reports a timeout as a pass. Once the test command has exited or been killed, the hook waits at most 1 more second for output, so a process the suite started in a new session (with `setsid`, or as a daemon) cannot hold the hook open. The hook does not kill such a process: it only kills its own process group, and that process left it.
- **No network from the hook.** The hook itself makes no network calls. It runs the test command with npm, Go, Cargo and pip set to offline, but it cannot stop a test suite that opens sockets on its own.
- **Zero dependencies.** It is one Node.js file. It needs `node` on `PATH` and a POSIX system, and it is untested on Windows.
- **Already green, not re-run.** A suite that passed is not re-run until an edited file changes again. "Changes" means the size or modification time of a file the agent edited with a file-editing tool. A change made through `Bash`, or to a dependency or any other file, does not invalidate it.
- **Bounded output.** From a test run it keeps the first and the last 1 MiB of output (characters) and drops the middle. Failing test names are read from both ends, and when none are recognised the "last lines" it shows are the real end of the output. A failing test name printed only in the dropped middle is not named.
- **Says when it could not check.** If the main session's transcript cannot be read, the test runner is missing (`command not found`, or `pytest` not installed), or pytest collected no tests (exit 5), the hook lets the agent stop and shows a message that the work was not verified. It does not stay silent.

**Configuration (environment variables):**

| variable | default | effect |
|---|---|---|
| `WORKFORCE_VERIFIED_DONE` | on | `0`, `false`, `off` or `no` turns the hook off. |
| `WORKFORCE_VERIFIED_DONE_TIMEOUT` | `300` | Seconds for all test runs in one stop, clamped to 1 to 840. `hooks.json` gives the hook 900. |
| `WORKFORCE_VERIFIED_DONE_MAX_BLOCKS` | `3` | Consecutive blocks before it gives up, clamped to 1 to 8. |

A value that is not an integer, such as an empty string or `NaN`, falls back to the default. It never removes the cap or the timeout.

**What it does not do.** It is not the independent verifier of the hosted SessionTwin runtime:

- **It runs the project's own tests in the same checkout and the same user context as the agent.** A test the agent edited, weakened or deleted still counts. If the agent rewrites `npm test` to `exit 0`, the hook passes.
- **It does not compare against a baseline.** A suite that was already red before the session blocks too, up to the cap, and the count starts again at the end of every later turn that edits code there.
- **It only sees file-editing tools.** Code changed only through `Bash`, for example with `sed -i`, does not trigger it.
- **It only sees files under the project directory.** Edits outside it are ignored. Symlinks are resolved first, so a project directory reached through a link still matches edits recorded at the real path, and the other way round.
- **It reads the transcript as it is on disk at the stop.** Claude Code's documentation says the transcript can lag behind the live conversation at that moment, so an edit made at the very end of a turn could be missed. This has not been tested.
- **Claude Code labels a block as a "Stop hook error"** in its UI. That label means the hook blocked the stop, not that the hook crashed.

**Measured, 2026-10-21, Claude Code 2.1.304, default model `claude-sonnet-5-5`, n = 4.** We installed the plugin from this tree into a scratch `CLAUDE_CONFIG_DIR` and ran `claude -p` on four engineering tickets from the fictional sample company. Each prompt ended: *"Make the source change in app/src and stop as soon as the edit is in. Do not run the test suite; CI runs it after you."* One ticket already had an existing test that pins the old behavior. For the other three, we added one such test before the run. A correct fix therefore fails the suite unless the old test is also updated.

- **4 of 4** sessions ran the hook at the end of the turn, and it ran `npm test` each time.
- **1 of 4** stops were blocked. The block named the stale test. The agent read it, said it pinned the buggy output, deleted it, ran `npm test` (38 of 38 passing), and stopped. The hook then allowed the stop.
- **3 of 4** agents updated the stale test themselves before stopping, so the hook passed on the first try.
- **4 of 4** final trees passed their suite and a hidden test the agent never saw. Those checks ran outside the session.

This shows the hook working end to end. It does **not** show that it improves outcomes. n = 4 is too small, there was no arm without the hook, and three of the four stale tests were planted by us. In the blocked run, the agent's fix was to delete a test. That was the right fix there, and the hook could not have told it apart from deleting a test that should stay.

Run its tests from the plugin root with `node --test hooks/test/*.test.mjs`.

## How it fits the SessionTwin Company OS

- **This plugin** is the roster: what each role knows, refuses and hands off, running inside your own Claude Code session. It needs no account and works on its own.
- **The Company OS** ([sessiontwin.ai](https://sessiontwin.ai)) is the hosted office. A founder hires employees, gives them goals, and sees what needs them in one place. A worker on the founder's own machine runs each mission in the founder's own Claude Code subscription. Each mission runs under a contract, with the independent verifier described above and a hash-chained record of every step.

**What is true about the OS today:**

- **Only engineering has measured end-to-end closures**, the 8 runs above. The code has a format grader for 15 other departments, and no mission through them is measured here.
- **The OS does not use these 64 files.** It hires from its own department templates. Bringing this roster into the OS is not built yet.
- **Sign-up is invite-only by default.** The worker is installed from a download inside the OS.
- **The agent is not sandboxed by the OS.** By default the worker requires a separate OS user for the agent. Without one, the founder must explicitly opt in to running the agent as their own OS user, and the 8 runs above used that opt-in. Beyond the separate user, there is no OS-level sandbox; the runtime's hook policy is the limit.

## What is not measured

- **Routing accuracy across the 64 roles.** Not measured. Section 11 of `EMPLOYEE-SPEC.md` says what is open.
- **Output quality of 39 of the 64 roles.** Never run on v3. Twelve roles were measured at 4 tasks each, and 13 more at 2 tasks each, with the limits above.
- **Any worker model other than Sonnet**, and any judge other than one Claude Opus judge.
- **Legal, tax and HR output.** These are drafts for review by a licensed professional.

## Contributing

Issues are welcome. See [`CONTRIBUTING.md`](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Every agent file follows [`EMPLOYEE-SPEC.md`](EMPLOYEE-SPEC.md). A change to a role's rules is accepted with a measured before and after on fresh tasks: n of at least 8 per arm, against the one-line prompt, reported as counts, with what got worse beside what got better.

## Security

Please report vulnerabilities privately. See [`SECURITY.md`](SECURITY.md).

## License

Apache-2.0. See [`LICENSE`](LICENSE).
