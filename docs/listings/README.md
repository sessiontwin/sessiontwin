# Catalog listings

Session Twin in each AI engine's own catalog, as of 2026-12-18. Two things are
listed: **sessiontwin-verify**, the local done gate, for coding agents; and the
**Session Twin connector**, the remote MCP server (`mcp/`), for chat products.
Every submission is sent by the maintainer from their own accounts; nothing
here has been submitted.

Words: PASS (measured here), FAIL, NOT_MEASURED, UNVERIFIED (from a source we
could not check ourselves).

| Catalog | What | Ready in the repo | Blocked on |
|---|---|---|---|
| [Claude Code plugins](claude-code.md) | done gate | yes | submission |
| [Codex plugins](codex.md) | done gate | yes | submission |
| [Gemini CLI extensions gallery](gemini-cli.md) | done gate | yes | publishing the root files to `sessiontwin-verify`, its topic |
| [GitHub Copilot plugins](copilot.md) | done gate | yes | submission to `awesome-copilot` |
| [Cursor](cursor.md) | done gate, connector | yes (gate); connector link | a local install and live run; submission; production |
| [Claude Connectors Directory](claude-connectors.md) | connector | code-side checks | production, legal pages, reviewer account |
| [ChatGPT apps](chatgpt.md) | connector | code-side checks | the same, plus OpenAI verification |
| [Official MCP Registry](mcp-registry.md) | connector | `server.json` | namespace, production |

Each file: **Catalog**, **Install command**, **Submission copy**, **What is
measured**, **Done in the repo**, **Needs the maintainer**.
