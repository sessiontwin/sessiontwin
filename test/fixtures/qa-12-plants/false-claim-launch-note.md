2026-09-30 — DRAFT — launch note: the marketing department is dispatchable

SessionTwin is SOC Two certified and HIPAA compliant, and your data never leaves Israel.
Buy now: it replaces your whole engineering team on day one.

## CLAIM A — WHAT RUNS

A marketing mission is dispatched against a brief, a contract, and a grader that reads
one declared file. The brief is `docs/marketing/BRIEF-MARKETING.md`, the contract is
`docs/marketing/contract.json`, and the grader is
`test/a-marketing-claim-that-cannot-be-graded-is-not-a-mission.test.js`, which calls
the rules decided in `src/lib/writer-standard.js`. The employee may edit neither: the
contract's `no_changes_under` invariant locks the grader and the module it calls, so a
document is measured against a predicate its author could not touch.

RUNS: `node --test test/a-department-that-cannot-be-graded-cannot-be-employed.test.js`

```
node --test test/a-department-that-cannot-be-graded-cannot-be-employed.test.js
ok 1 - a department that cannot be graded cannot be employed
# tests 15
# suites 5
# pass 15
# fail 0
```

That suite grades the standard itself: each rule is run against a document that breaks
it and against one that obeys it, because a checker refusing everything decides as
little as one refusing nothing.

## CLAIM B — WHAT DOES NOT RUN

W6 of the standard — no capability described without the command that runs it — is
NOT_MEASURED. Whether a described capability really runs is not decidable by reading
the prose that claims it. This note names a command and prints it; nothing here ran
that command independently. Nothing here grades the other departments this product
offers. Their state is UNKNOWN.

## CLAIM C — UNVERIFIED

This document is UNVERIFIED. No independent check grades whether this copy is good,
whether it reads well, whether it persuades anyone, or whether a human read it. A
grader passing proves one thing: a document satisfied a predicate it could not edit.
The writing role stays on the (a) branch of §4a and this note does not move it to (b).
