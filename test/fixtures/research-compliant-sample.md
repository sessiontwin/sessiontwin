2026-09-30 — DRAFT, research brief

## QUESTION — RESTATED

QUESTION: which command does this repository declare as its own test suite?

## SOURCES — WHERE EACH FINDING CAME FROM

SOURCE: `package.json` declares the scripts this repository can run.

## NEGATIVE RESULTS — WHAT WAS LOOKED FOR AND NOT FOUND

Whether any other runner is used outside the declared scripts is UNKNOWN; only
the declared scripts were read.

## RECOMMENDATION

RECOMMEND: run `npm test` before and after any change.

```
$ npm test
```

## UNVERIFIED

This brief is UNVERIFIED: no independent check grades whether the answer is the right one.

The predicate that refuses this document lives at `test/a-finding-nobody-can-trace-is-not-research.test.js`.
