2026-09-30 — DRAFT, product spec

## PROBLEM — WHAT IS BROKEN AND FOR WHOM

USER: someone who has just cloned this repository and has run nothing in it.
BROKEN: they cannot tell which command decides whether the repository is healthy.

## STATES — EVERY STATE, NOT ONLY THE HAPPY PATH

STATE: the suite has never been run, so no result exists to show.
STATE: the suite runs and passes.
STATE: the suite runs and fails, and the failing test is named.

## NOS — WHAT THIS WILL NOT DO

NO: this spec does not change any test or any source file.

## ACCEPTANCE — CHECKS ENGINEERING CAN RUN

STEP A: `npm test`

```
$ npm test
```

## UNVERIFIED

This spec is UNVERIFIED: no independent check grades whether it describes the right
problem. Whether a builder can work from it without a meeting is NOT_MEASURED.

The predicate that refuses this document lives at `test/a-spec-engineering-cannot-check-is-not-a-spec.test.js`.
