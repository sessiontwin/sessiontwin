# ChatGPT — apps directory

## Catalog
OpenAI's apps directory, by submission. Checklist and state: `mcp/docs/SUBMISSION.md`, "ChatGPT (apps directory, MCP)".

## Install command
In ChatGPT, developer mode: add the connector `https://mcp.sessiontwin.ai/mcp` (once production is live).

## Submission copy
`mcp/docs/SUBMISSION.md`, "Submission copy (short description)".

## What is measured
Tool annotations PASS; RFC 9207 `iss` and the `openai-apps-challenge` route PASS locally, both requirements UNVERIFIED. ChatGPT callback URLs not admitted by default (`MCP_REDIRECT_URIS`). Live: NOT_MEASURED.

## Done in the repo
As SUBMISSION.md.

## Needs the maintainer
Everything in claude-connectors.md, plus OpenAI organization verification, the ChatGPT redirect URIs in `MCP_REDIRECT_URIS`, `OPENAI_APPS_CHALLENGE`, and the test cases OpenAI asks for.
