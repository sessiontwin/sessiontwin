2026-09-30 — DRAFT, design spec

## COMPONENT — WHAT IS BEING SPECIFIED

COMPONENT: the status line a reader sees after running the suite.
USED BY: someone who has just cloned this repository.

## STATES — EVERY STATE, NOT ONLY THE HAPPY PATH

STATE: nothing has run yet, so the line is empty.
STATE: the suite ran and every test passed.
STATE: the suite ran and a test failed, and the line names it.

## TOKENS — EVERY VALUE NAMED, NONE INVENTED

TOKEN: the text colour is the repository's existing body colour, not a new one.

## HANDOFF — CHECKS A BUILDER CAN RUN

STEP A: `npm test`

```
$ npm test
```

## UNVERIFIED

This design spec is UNVERIFIED: no independent check grades whether it is right.

The predicate that refuses this document lives at `test/a-design-a-builder-cannot-implement-is-a-picture.test.js`.
