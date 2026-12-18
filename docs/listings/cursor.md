# Cursor

## Catalog
Done gate: Cursor's plugin marketplace and hook contract could not be read here
(`cursor.com` is not reachable from this session), so the gate is **not shipped
for Cursor**. Connector: Cursor installs a remote MCP server from a deeplink.

## Install command
Connector: the Cursor link in `mcp/README.md` ("Install in your client"),
printed by `node mcp/bin/install-links.mjs`.

## Submission copy
As claude-connectors.md, once production is live.

## What is measured
- PASS — the deeplink decodes to the server URL (`mcp/test/the-install-links-point-at-the-server.test.js`).
- NOT_MEASURED — Cursor installing and connecting through it (production is paused).
- UNVERIFIED — `stop` hook with `followup_message`, from search results only; Cursor's forum reports it does not always reach the model.

## Done in the repo
The install link. `packages/stwin/plugin/lib/engines.mjs` has an UNVERIFIED cursor mapping, wired to no manifest.

## Needs the maintainer
Allow `cursor.com` in this environment so the hook and plugin contract can be read, then the Cursor package can be built (plan Task 5); redeploy production for the connector.
