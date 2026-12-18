# Claude Code — plugin directory

## Catalog
Our own marketplace already works: the repository root is a Claude Code
marketplace (`.claude-plugin/marketplace.json`). A listing in Anthropic's
official plugin directory is by the maintainer's submission (UNVERIFIED: the
submission route was not read for this page).

## Install command
`claude plugin install sessiontwin-verify --marketplace sessiontwin/sessiontwin`

## Submission copy
**Short:** Done gate for Claude Code: Claude can't stop as "done" until your committed check passes.
**Long:** sessiontwin-verify adds a Stop and SubagentStop hook. When Claude tries to stop, the check you committed in `.stwin/done-when` (for example `npm test`) runs on a clean copy of the work, with committed tests put back first. Red sends Claude back to work with the failing test names; after a bounded number of blocks it lets Claude stop and records the work as NOT done. Every verdict leaves a hash-chained receipt in `.stwin/receipts`. It runs your project's own check with no permission prompt, so enable it only in repositories you trust. Limits: KNOWN-LIMITS.md.

## What is measured
- PASS — install from a clone and from GitHub (packages/stwin/plugin/README.md, "Install").
- PASS — the gate's behavior, driven as Claude Code drives it (`packages/stwin/test/the-plugin-*.test.js`).
- NOT_MEASURED — the in-session `/plugin` form.

## Done in the repo
Manifest, hooks, MCP server, skill, README, KNOWN-LIMITS.

## Needs the maintainer
Submit to Anthropic's plugin directory.
