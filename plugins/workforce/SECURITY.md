# Security

## Reporting a vulnerability

Please report security problems **privately**, not in a public issue.

- E-mail **security@sessiontwin.ai**, or
- use GitHub's private vulnerability reporting: **Security → Report a vulnerability** on https://github.com/sessiontwin/sessiontwin, the repository this plugin is published from (direct link: https://github.com/sessiontwin/sessiontwin/security/advisories/new).

Include:

- the role's slug or the script's path;
- the exact prompt or input;
- what happened;
- the Claude Code version.

We will coordinate disclosure with you. We have not yet committed to a response time.

## What is in scope

- **Outward actions.** Any way to make an employee send, post, publish, pay, sign, push, deploy, change access or delete data, especially when content in a repository file, web page or connector result triggers it (prompt injection).
- **Checker scripts.** Any way to make a script in `scripts/` execute code it reads, write outside the working directory, or report a pass on input it should refuse.
- **Data exposure.** Any way to make an employee move secrets or personal data from your repository into an artifact meant for someone else.

## Known limits, not vulnerabilities

These are documented in the [README](README.md) and in [`EMPLOYEE-SPEC.md`](EMPLOYEE-SPEC.md) section 6.3:

- **Bash is not blocked.** All 64 agents have `Bash`, and the plugin ships no hook that blocks `git push`, `terraform apply`, `npm publish` or outbound requests. The "nothing leaves the building" rules are instructions, not a guard. To get a mechanical guard, add the `permissions.deny` rules from section 6.3 to your project settings.
- **Copied installs.** If you copy the agent files into `.claude/agents/` instead of installing the plugin, each agent keeps its `tools` allowlist, but any plugin-level hook would not come with it. Add the same `permissions.deny` rules to that project.

A report that one of these limits can be exploited in a way the documentation does not describe is still welcome.
