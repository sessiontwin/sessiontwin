# Official MCP Registry

## Catalog
https://registry.modelcontextprotocol.io — the registry GitHub's and VS Code's MCP galleries read from. Published with `mcp-publisher` from `mcp/server.json`.

## Install command
Clients that browse the registry show it once published; VS Code also takes the link in `mcp/README.md` ("Install in your client").

## Submission copy
`mcp/server.json` `description`: "Remote MCP server for SessionTwin."

## What is measured
`server.json` exists with the streamable-http remote (PASS, `mcp/test/the-registry-manifest-waits-for-a-namespace.test.js`); its `name` is `TODO_FOUNDER/sessiontwin` by design until a namespace is chosen.

## Done in the repo
`mcp/server.json`, its test, the VS Code link.

## Needs the maintainer
Choose the namespace: `ai.sessiontwin/sessiontwin` (a DNS TXT record on sessiontwin.ai) or `io.github.sessiontwin/sessiontwin` (sign in as the GitHub org). Then set `name`, redeploy production (a listed server that refuses every scanner call risks removal), and run `mcp-publisher publish`.
