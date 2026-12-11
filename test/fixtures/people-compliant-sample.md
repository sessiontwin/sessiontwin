2026-09-30 — DRAFT, role spec

## ROLE — WHAT THE WORK IS

ROLE: keep the declared suite running on every change.

## EVIDENCE — WHY THE ROLE EXISTS

SOURCE: `package.json` declares the suite this role keeps running.

## REJECTION CRITERIA — WRITTEN FIRST

REJECT: a candidate who cannot run the declared suite and read what it prints.

## ONBOARDING — WHAT A NEW HIRE RUNS

STEP A: `npm test`

```
$ npm test
```

## UNVERIFIED

This role spec is UNVERIFIED: no independent check grades whether it is right.

The predicate that refuses this document lives at `test/a-role-with-no-rejection-rule-is-a-wish-list.test.js`.
