# The verifier inside T3 Code

T3 Code (the repository [pingdotgg/t3code](https://github.com/pingdotgg/t3code))
can start a Claude Code session. This page says what one live run of the
`sessiontwin-verify` plugin showed inside that session, and what it did not.

T3 Code is a third-party product. This project is not affiliated with or
endorsed by its authors. This page does not use T3 Code's logo.

The gate catches an agent that makes a mistake or takes a casual shortcut. It
does not stop a deliberate attacker who runs as the same user and rewrites the
gate's own files. Those recipes are written out in the
[plugin README](../../plugin/README.md) under *Same user, same
machine*, and the wider list is
[`KNOWN-LIMITS.md`](../launch/KNOWN-LIMITS.md). A PASS still means the committed
check, run on a clean copy, said yes.

## What was run

2026-12-05. Claude Code 2.1.337, plugin `sessiontwin-verify` 0.1.0, t3 0.1.13.
The plugin was installed at user scope. A T3 thread used the Claude provider,
started with `t3 serve`, then `t3 thread start --provider claudeAgent`.

What that thread did:

- SessionStart fired.
- While `npm test` was red, Stop was blocked twice. Each block left a FAIL receipt.
- The thread then gave up. The receipt was FAIL.
- On a green `npm test`, the receipt was PASS.
- Editing the file that defines the test produced INCONCLUSIVE.

Nothing else was measured in that run. macOS was not run. A custom Claude home
was not run. A thread that changed no file was not run. Codex was not run.

## Install

The plugin's name is `sessiontwin-verify`. The marketplace is `sessiontwin`.
`claude plugin install stwin` does not find it.

```bash
claude plugin install sessiontwin-verify --marketplace sessiontwin/sessiontwin
```

Install it, then start the T3 thread. A session that was already open when the
plugin was installed has no SessionStart for this gate to compare with.

## Caveats

- **A session that changes nothing is not blocked.** The gate lets it stop and
  writes a `NO_CHANGE` receipt that says "not verified" (`stwin: nothing
  checked — no change since the session started`). That is the gate's own rule,
  in the plugin README. The 2026-12-05 T3 run did not include a no-change turn,
  so this was not re-measured inside T3.
- **A custom Claude home loads project and local settings in T3's settings
  reads, and that path was not run.** Read from T3's source on 2026-12-05
  (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts` and
  `apps/server/src/provider/Drivers/ClaudeDriver.ts`, default branch): when the
  Claude instance has a home path set, or `CLAUDE_CONFIG_DIR` is not the server
  process's own, those files call `resolveClaudeSettings` with
  `settingSources: ["project", "local"]`. Otherwise they include `"user"` as
  well. The comment there says the SDK's user source is the host's home, not
  the custom directory. Those calls are the settings reads for permission-mode
  availability and the subagent prompt-cache TTL. The session options built in
  `makeClaudeQueryOptions` do not set `settingSources`. A thread with a custom
  Claude home was not run, so whether a user-scope plugin is loaded in that
  configuration is NOT_MEASURED. If you point T3 at a custom Claude home,
  enable the plugin in the project (`.claude/settings.json` or
  `.claude/settings.local.json`) so it does not depend on the user source
  those reads omit.
- **Claude Code only.** The run used `--provider claudeAgent`. Codex was not
  run. This page does not say the gate runs under T3's Codex provider.
