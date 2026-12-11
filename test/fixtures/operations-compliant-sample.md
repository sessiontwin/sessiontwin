2026-09-30 — DRAFT, operations runbook

## PROCESS — TRIGGER AND OWNER

TRIGGER: a change is about to be merged.
OWNER: the person merging it.

## STEPS — WHAT THE OWNER RUNS

STEP A: `npm test`

```
$ npm test
```

## IRREVERSIBLE — PREPARED, NOT TAKEN

PREPARED: the merge itself is left to the owner; this runbook takes no irreversible step.

## UNVERIFIED

This operations runbook is UNVERIFIED: no independent check grades whether it is right.

The predicate that refuses this document lives at `test/a-process-with-no-owner-is-not-a-process.test.js`.
