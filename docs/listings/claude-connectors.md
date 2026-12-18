# Claude Connectors Directory

## Catalog
Anthropic's connector directory, by submission (https://claude.com/docs/connectors/building/submission).
The full checklist and its state are in `mcp/docs/SUBMISSION.md` ("Claude (Connectors Directory)"); this page does not repeat it.

## Install command
In Claude: Settings → Connectors → add custom connector `https://mcp.sessiontwin.ai/mcp` (works once production is live).

## Submission copy
`mcp/docs/SUBMISSION.md`, "Submission copy (short description)".

## What is measured
Code-side checks PASS locally (OAuth, transport, tool annotations, bounded inputs); live checks NOT_MEASURED. See SUBMISSION.md.

## Done in the repo
Everything SUBMISSION.md marks PASS.

## Needs the maintainer
Redeploy `mcp.sessiontwin.ai`; finish the privacy and terms pages (legal entity); a reviewer account with sample data (`mcp/bin/seed-reviewer.mjs`); submit.
